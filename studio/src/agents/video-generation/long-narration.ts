import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  DEFAULT_TTS_VOICE,
  synthesizeSpeech,
  transcribe,
  resolveMediaPurpose,
  resolveNarrationDirection,
  validateAndNormalizeWordTimestamps,
  type ElevenLabsVoiceSettings,
  type MediaProvider,
  type TranscriptSegment,
  type TtsModelTier,
} from '../../media';
import { resolvePairedQuoteVoice, type VoiceGender } from '../../media/voice-catalog.config';
import { env } from '../../config/env';
import { execFileWithAbort } from '../../run-pipeline/abort-exec';
import { NonTransientStageError, TransientStageError } from '../../run-pipeline/retry-with-backoff';
import type { ScriptChapter } from '../script-generation/long-form';
import { expandCommaGroupedNumbersForTts } from './spoken-numbers';
import {
  computeSilenceTrimEdits,
  detectSilences,
  remapNativeWordsThroughSilenceTrim,
} from './native-alignment-remap';

const execFileAsync = promisify(execFile);

// Sprint 4 Task 9 (R3): narration for a long-form video, one TTS request per chapter (a chapter
// over the provider's 4,096-character limit is split at sentence boundaries), joined with short
// silences, with Whisper run per chunk so its 25 MB upload limit is never an issue. Every chunk
// is cached on disk by a hash of (voice, model, text), so a retry or a restart after a crash
// never pays for a finished chunk twice.

export const TTS_CHUNK_MAX_CHARS = 4_000;
export const TTS_TARGET_LUFS = -16;
export const TTS_TRUE_PEAK_DB = -1.5;
export const TTS_LRA = 11;
export const SILENCE_TRIM_VERSION = 'siltrim-v1';
export const TTS_SILENCE_TRIM_THRESHOLD_DB = -45;
export const TTS_MAX_INTERNAL_PAUSE_SEC = 0.55;
export const TTS_CLAMPED_INTERNAL_PAUSE_SEC = 0.35;
export const CHAPTER_GAP_SECONDS = 0.5;
export const CLUE_REVEAL_GAP_SECONDS = 1.1;
export const CHUNK_GAP_SECONDS = 0.08;

export function chapterGapSecondsFor(params: {
  chapterIndex: number;
  prevChapterHasClue?: boolean;
  nextChapterIsReveal?: boolean;
  presetKey?: string | null;
}): number {
  if (params.chapterIndex <= 0) return 0;
  if (params.prevChapterHasClue || params.nextChapterIsReveal) return CLUE_REVEAL_GAP_SECONDS;
  if (params.presetKey === 'puzzle-reveal') return 0.65;
  return CHAPTER_GAP_SECONDS;
}
// The transcription endpoint rejects uploads over 25 MB.
export const WHISPER_MAX_BYTES = 25 * 1024 * 1024;
const CHUNK_MAX_ATTEMPTS = 3;
const CHUNK_RETRY_BASE_MS = 2_000;

// Splits at sentence ends, packing whole sentences into chunks under maxChars. A single sentence
// longer than maxChars is split at the last space before the limit (then, failing that, hard).
export function splitIntoChunks(text: string, maxChars = TTS_CHUNK_MAX_CHARS): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed ? [trimmed] : [];
  const sentences = trimmed.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) ?? [trimmed];
  const chunks: string[] = [];
  let current = '';
  const push = () => {
    if (current.trim()) chunks.push(current.trim());
    current = '';
  };
  for (const raw of sentences) {
    let sentence = raw;
    while (sentence.length > maxChars) {
      const cut = sentence.lastIndexOf(' ', maxChars);
      const at = cut > 0 ? cut : maxChars;
      if (current.length + at > maxChars) push();
      current += sentence.slice(0, at);
      push();
      sentence = sentence.slice(at);
    }
    if (current.length + sentence.length > maxChars) push();
    current += sentence;
  }
  push();
  return chunks;
}

export type SpeakerRole = 'narrator' | 'quote';

const MALE_ATTRIBUTION_RE = /\b(?:he|him|his|himself|man|men|boy|gentleman|gentlemen|king|emperor|prince|duke|father|brother|husband|son|lord|sir|mr)\b/gi;
const FEMALE_ATTRIBUTION_RE = /\b(?:she|her|hers|herself|woman|women|girl|lady|ladies|queen|empress|princess|duchess|mother|sister|wife|daughter|mrs|ms|miss|madam)\b/gi;

function scoreAttributionGender(snippet: string): { gender: VoiceGender; delta: number } {
  const maleMatches = [...snippet.matchAll(MALE_ATTRIBUTION_RE)];
  const femaleMatches = [...snippet.matchAll(FEMALE_ATTRIBUTION_RE)];
  if (maleMatches.length > 0 && femaleMatches.length === 0) {
    return { gender: 'male', delta: maleMatches.length };
  }
  if (femaleMatches.length > 0 && maleMatches.length === 0) {
    return { gender: 'female', delta: femaleMatches.length };
  }
  if (maleMatches.length > 0 && femaleMatches.length > 0) {
    const lastMale = maleMatches[maleMatches.length - 1].index ?? -1;
    const lastFemale = femaleMatches[femaleMatches.length - 1].index ?? -1;
    return lastMale >= lastFemale
      ? { gender: 'male', delta: maleMatches.length }
      : { gender: 'female', delta: femaleMatches.length };
  }
  return { gender: 'neutral', delta: 0 };
}

export function inferQuoteSpeakerGender(text: string, quoteStartIndex: number, quoteEndIndex: number): VoiceGender {
  const beforeWindow = text.slice(Math.max(0, quoteStartIndex - 180), quoteStartIndex);
  const afterWindow = text.slice(quoteEndIndex, Math.min(text.length, quoteEndIndex + 80));
  const immediate = scoreAttributionGender(`${beforeWindow} ${afterWindow}`);
  if (immediate.gender !== 'neutral') return immediate.gender;

  // Fall back to non-quoted narrative context in the same chapter/script when the immediate lead-in is unmarked.
  const narrativeOnly = text.replace(/(\[quote\][\s\S]*?\[\/quote\]|["“][^"”]{20,}["”])/g, ' ');
  return scoreAttributionGender(narrativeOnly).gender;
}

export function segmentChapterQuotes(
  text: string,
): Array<{ speakerRole: SpeakerRole; text: string; speakerGender?: VoiceGender }> {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const pattern = /(\[quote\][\s\S]*?\[\/quote\]|["“][^"”]{20,}["”])/g;
  const segments: Array<{ speakerRole: SpeakerRole; text: string; speakerGender?: VoiceGender }> = [];
  let lastIndex = 0;
  for (const match of trimmed.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      const before = trimmed.slice(lastIndex, idx).trim();
      if (before) segments.push({ speakerRole: 'narrator', text: before });
    }
    const rawQuote = match[0].replace(/^\[quote\]|\[\/quote\]$/g, '').trim();
    if (rawQuote) {
      segments.push({
        speakerRole: 'quote',
        text: rawQuote,
        speakerGender: inferQuoteSpeakerGender(trimmed, idx, idx + match[0].length),
      });
    }
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < trimmed.length) {
    const tail = trimmed.slice(lastIndex).trim();
    if (tail) segments.push({ speakerRole: 'narrator', text: tail });
  }
  return segments.length > 0 ? segments : [{ speakerRole: 'narrator', text: trimmed }];
}

export type NarrationChunk = {
  chapterIndex: number;
  chunkIndex: number;
  text: string;
  audioPath: string;
  characterCount: number;
  startSec: number;
  endSec: number;
  speakerRole?: SpeakerRole;
  voice?: string;
};

export type ChapterTiming = { title: string; startSec: number; endSec: number };

export type NarrationPaid = {
  chapterIndex: number;
  chunkIndex: number;
  ttsCharacters: number;
  ttsCostUsd: number;
  transcriptionSeconds: number;
  transcriptionCostUsd: number;
};

export type LongNarration = {
  audioPath: string;
  durationSeconds: number;
  chapterTimings: ChapterTiming[];
  chunks: NarrationChunk[];
  // Whisper words for the whole narration, each chunk's times offset to its place on the timeline.
  words: TranscriptSegment[];
  ttsCharacters: number;
  ttsCostUsd: number;
  transcriptionSeconds: number;
  transcriptionCostUsd: number;
  cachedChunks: number;
  // P4-T4: freshly synthesized chunks aligned by the TTS provider's own timings vs. by transcription.
  nativeAlignedChunks?: number;
  sttAlignedChunks?: number;
};

export async function probeAudioDurationSeconds(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  const seconds = parseFloat(stdout.trim());
  if (!Number.isFinite(seconds)) throw new NonTransientStageError(`ffprobe could not read the duration of ${filePath}`);
  return seconds;
}

type CachedChunk = {
  characterCount: number;
  ttsCostUsd: number;
  words: TranscriptSegment[];
  transcriptionSeconds: number;
  transcriptionCostUsd: number;
  // P4-T4: where the word timings came from ('stt' when absent, for chunks cached before P4-T4).
  alignmentSource?: 'elevenlabs-native' | 'stt';
};

// The effective vocal direction is part of the key: editing a voice's direction or preset
// changes how it sounds, so cached chunks must not be reused.
export function chunkKey(
  voice: string | undefined,
  ttsModel: string,
  effectiveDirection: string | null | undefined,
  text: string,
  speakerRole: SpeakerRole = 'narrator',
  extraParts?: Array<string | undefined>,
): string {
  const parts = [voice ?? '', ttsModel, effectiveDirection ?? '', text];
  if (speakerRole !== 'narrator') parts.push(speakerRole);
  if (extraParts) {
    for (const p of extraParts) {
      if (p) parts.push(p);
    }
  }
  return crypto
    .createHash('sha256')
    .update(parts.join('\u0000'))
    .digest('hex')
    .slice(0, 32);
}

async function withChunkRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof TransientStageError) || attempt >= CHUNK_MAX_ATTEMPTS) throw error;
      const waitMs = CHUNK_RETRY_BASE_MS * 2 ** (attempt - 1);
      console.warn(`[long-narration] ${label} failed (${error.message}); retrying this chunk only in ${waitMs}ms (attempt ${attempt}/${CHUNK_MAX_ATTEMPTS})`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

async function silenceFile(dir: string, seconds: number): Promise<string> {
  const file = path.join(dir, `silence-${Math.round(seconds * 1000)}ms.mp3`);
  try {
    await fs.access(file);
  } catch {
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', seconds.toFixed(3), '-c:a', 'libmp3lame', '-b:a', '64k', file,
    ]);
  }
  return file;
}

// Joins the pieces in order into one mp3 at a common format (so a stub or a differently-encoded
// chunk cannot desync the concat), normalizing non-silence narration to -16 LUFS.
async function joinAudio(inputs: string[], outputPath: string, signal?: AbortSignal, normalizeSegments = false): Promise<void> {
  const labels = inputs.map((p, i) => {
    const isSilence = path.basename(p).startsWith('silence-');
    const norm = normalizeSegments && !isSilence ? `loudnorm=I=${TTS_TARGET_LUFS}:TP=${TTS_TRUE_PEAK_DB}:LRA=${TTS_LRA},` : '';
    return `[${i}:a]${norm}aresample=24000,aformat=sample_fmts=fltp:channel_layouts=mono[a${i}]`;
  });
  const filter = `${labels.join(';')};${inputs.map((_, i) => `[a${i}]`).join('')}concat=n=${inputs.length}:v=0:a=1[out]`;
  await execFileWithAbort(env.FFMPEG_PATH, [
    '-y', ...inputs.flatMap((p) => ['-i', p]), '-filter_complex', filter, '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '128k', outputPath,
  ], { maxBuffer: 16 * 1024 * 1024, signal });
}

export function buildTtsSilenceTrimFilter(): string {
  const th = `${TTS_SILENCE_TRIM_THRESHOLD_DB}dB`;
  return (
    `silenceremove=start_periods=1:start_duration=0.04:start_threshold=${th}` +
    `:stop_periods=-1:stop_duration=${TTS_MAX_INTERNAL_PAUSE_SEC}:stop_threshold=${th}` +
    `:stop_silence=${TTS_CLAMPED_INTERNAL_PAUSE_SEC}:detection=rms,` +
    `areverse,silenceremove=start_periods=1:start_duration=0.04:start_threshold=${th},areverse`
  );
}

export async function normalizeSpeechAudio(
  inputPath: string,
  outputPath: string,
  signal?: AbortSignal,
  options?: { trimSilence?: boolean },
): Promise<void> {
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const inPlace = path.resolve(inputPath) === path.resolve(outputPath);
  const target = inPlace ? `${outputPath}.norm.mp3` : outputPath;
  const trimPrefix = options?.trimSilence ? `${buildTtsSilenceTrimFilter()},` : '';
  await execFileWithAbort(
    env.FFMPEG_PATH,
    [
      '-y',
      '-i',
      inputPath,
      '-af',
      `${trimPrefix}loudnorm=I=${TTS_TARGET_LUFS}:TP=${TTS_TRUE_PEAK_DB}:LRA=${TTS_LRA},aresample=24000,aformat=sample_fmts=fltp:channel_layouts=mono`,
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      target,
    ],
    { maxBuffer: 16 * 1024 * 1024, signal },
  );
  if (options?.trimSilence) {
    const dur = await probeAudioDurationSeconds(target).catch(() => 0);
    if (!(dur > 0.05)) {
      await fs.unlink(target).catch(() => undefined);
      await normalizeSpeechAudio(inputPath, outputPath, signal, { trimSilence: false });
      return;
    }
  }
  if (inPlace) {
    await fs.rename(target, outputPath);
  }
}

export type ChapterSceneRoleSummary = {
  hasClue?: boolean;
  opensReveal?: boolean;
  purposes?: string[];
};

export type SynthesizedSegment = {
  speakerRole: SpeakerRole;
  text: string;
  voice: string | undefined;
  audioPath: string;
  characterCount: number;
  ttsCostUsd: number;
};

export type SegmentedNarrationResult = {
  audioPath: string;
  characterCount: number;
  costUsd: string;
  paidCharacters?: number;
  paidCostUsd?: number;
  cachedChunks?: number;
  primaryVoice: string | undefined;
  quoteVoice: string | undefined;
  usedQuoteVoice: boolean;
  segments: SynthesizedSegment[];
};

async function synthesizeSegmentAudioChunk(params: {
  label: string;
  text: string;
  voice: string | undefined;
  direction: string | null | undefined;
  speakerRole: SpeakerRole;
  workDir: string;
  provider?: MediaProvider;
  voiceSettings?: ElevenLabsVoiceSettings;
  previousText?: string;
  nextText?: string;
  repairNonce?: string;
  allowFallbackToOpenAi?: boolean;
  normalizeToTargetLufs?: boolean;
  trimSilence?: boolean;
  /** P4-T4: explicit TTS model (ElevenLabs tier); defaults to the registry's model for the provider. */
  ttsModel?: string;
  signal?: AbortSignal;
  onTtsPaid?: (info: { characterCount: number; ttsCostUsd: number }) => Promise<void> | void;
}): Promise<{
  audioPath: string;
  characterCount: number;
  ttsCostUsd: number;
  key: string;
  cached: boolean;
  /** P4-T4: provider-native word timings remapped onto the processed chunk at `audioPath`, when validated. */
  nativeWords?: TranscriptSegment[];
}> {
  const segTts = resolveMediaPurpose('tts', params.voice, params.provider);
  const segTtsModel = params.ttsModel ?? segTts.model;
  const shouldTrim = params.trimSilence !== false;
  const settingsSig = params.voiceSettings ? JSON.stringify(params.voiceSettings) : undefined;
  const extraParts: Array<string | undefined> = [
    params.provider,
    settingsSig,
    params.previousText ? params.previousText.slice(-160) : undefined,
    params.nextText ? params.nextText.slice(0, 160) : undefined,
    shouldTrim ? SILENCE_TRIM_VERSION : undefined,
    params.repairNonce ? `repair:${params.repairNonce}` : undefined,
  ];
  const key = chunkKey(
    params.voice,
    segTtsModel,
    params.direction,
    params.text,
    params.speakerRole,
    extraParts.some(Boolean) ? extraParts : undefined,
  );
  const audioPath = path.join(params.workDir, `${key}.mp3`);
  const ttsMetaPath = path.join(params.workDir, `${key}.tts.json`);
  type TtsMeta = { characterCount: number; ttsCostUsd: number; nativeWords?: TranscriptSegment[] };
  let ttsMeta: TtsMeta | undefined;
  try {
    ttsMeta = JSON.parse(await fs.readFile(ttsMetaPath, 'utf-8')) as TtsMeta;
    await fs.access(audioPath);
  } catch {
    ttsMeta = undefined;
  }
  const cached = Boolean(ttsMeta);
  if (!ttsMeta) {
    const tts = await withChunkRetry(`${params.label} TTS`, () =>
      synthesizeSpeech(params.text, {
        voice: params.voice,
        ...(params.direction ? { direction: params.direction } : {}),
        ...(params.provider ? { provider: params.provider } : {}),
        ...(params.ttsModel ? { model: params.ttsModel } : {}),
        ...(params.voiceSettings ? { voiceSettings: params.voiceSettings } : {}),
        ...(params.previousText ? { previousText: params.previousText } : {}),
        ...(params.nextText ? { nextText: params.nextText } : {}),
        ...(params.allowFallbackToOpenAi ? { allowFallbackToOpenAi: true } : {}),
      }),
    );
    let processedAs: 'trimmed' | 'normalized' | 'raw' = 'raw';
    if (params.normalizeToTargetLufs !== false) {
      processedAs = shouldTrim ? 'trimmed' : 'normalized';
      await normalizeSpeechAudio(tts.audioPath, audioPath, params.signal, { trimSilence: shouldTrim }).catch(async () => {
        processedAs = 'raw';
        await fs.copyFile(tts.audioPath, audioPath);
      });
    } else {
      await fs.copyFile(tts.audioPath, audioPath);
    }
    // MEDIA_STUB keeps the spoken text beside its audio; carry it along so the stub transcription still works.
    await fs.copyFile(`${tts.audioPath}.stub-text.txt`, `${audioPath}.stub-text.txt`).catch(() => undefined);
    const nativeWords = tts.wordTimestamps?.length
      ? await remapNativeWordsOntoChunk({
          rawAudioPath: tts.audioPath,
          processedAudioPath: audioPath,
          words: tts.wordTimestamps,
          trimmed: processedAs === 'trimmed',
        }).catch(() => null)
      : null;
    ttsMeta = {
      characterCount: tts.characterCount,
      ttsCostUsd: Number(tts.costUsd),
      ...(nativeWords && { nativeWords }),
    };
    await fs.writeFile(ttsMetaPath, JSON.stringify(ttsMeta), 'utf-8');
    await params.onTtsPaid?.({ characterCount: ttsMeta.characterCount, ttsCostUsd: ttsMeta.ttsCostUsd });
  }
  return {
    audioPath,
    characterCount: ttsMeta.characterCount,
    ttsCostUsd: ttsMeta.ttsCostUsd,
    key,
    cached,
    ...(ttsMeta.nativeWords?.length && { nativeWords: ttsMeta.nativeWords }),
  };
}

// P4-T4: puts provider-native word timings (raw TTS audio) onto the processed chunk. Untrimmed processing
// (loudnorm + resample only) keeps the timeline, so only the duration check applies; a silence-trimmed chunk
// is remapped through the predicted trim edits. Null on any doubt -> the caller transcribes instead.
async function remapNativeWordsOntoChunk(params: {
  rawAudioPath: string;
  processedAudioPath: string;
  words: TranscriptSegment[];
  trimmed: boolean;
}): Promise<TranscriptSegment[] | null> {
  const processedSec = await probeAudioDurationSeconds(params.processedAudioPath);
  if (!params.trimmed) {
    return remapNativeWordsThroughSilenceTrim({
      words: params.words,
      edits: [],
      rawDurationSec: await probeAudioDurationSeconds(params.rawAudioPath),
      trimmedDurationSec: processedSec,
    });
  }
  const rawSec = await probeAudioDurationSeconds(params.rawAudioPath);
  const silences = await detectSilences({
    audioPath: params.rawAudioPath,
    thresholdDb: TTS_SILENCE_TRIM_THRESHOLD_DB,
    minSilenceSec: 0.04,
    rawDurationSec: rawSec,
  });
  const edits = computeSilenceTrimEdits({
    silences,
    rawDurationSec: rawSec,
    trimmedDurationSec: processedSec,
    maxInternalPauseSec: TTS_MAX_INTERNAL_PAUSE_SEC,
    clampedPauseSec: TTS_CLAMPED_INTERNAL_PAUSE_SEC,
  });
  if (!edits) return null;
  return remapNativeWordsThroughSilenceTrim({
    words: params.words,
    edits,
    rawDurationSec: rawSec,
    trimmedDurationSec: processedSec,
  });
}

export async function synthesizeSegmentedNarration(params: {
  text: string;
  voice?: string;
  quoteVoice?: string;
  multiVoice?: boolean;
  direction?: string | null;
  workDir: string;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<SegmentedNarrationResult> {
  const multiVoice = params.multiVoice ?? true;
  const primaryForPairing = params.voice ?? DEFAULT_TTS_VOICE;
  const explicitQuoteVoice =
    multiVoice && params.quoteVoice && params.quoteVoice !== primaryForPairing ? params.quoteVoice : undefined;
  const spokenText = expandCommaGroupedNumbersForTts(params.text);
  const rawSegments = multiVoice
    ? segmentChapterQuotes(spokenText)
    : [{ speakerRole: 'narrator' as const, text: spokenText }];
  const segmentVoiceFor = (seg: { speakerRole: SpeakerRole; speakerGender?: VoiceGender }): string | undefined => {
    if (seg.speakerRole !== 'quote') return params.voice;
    if (explicitQuoteVoice) return explicitQuoteVoice;
    const candidate = resolvePairedQuoteVoice(primaryForPairing, { speakerGender: seg.speakerGender });
    return candidate !== primaryForPairing ? candidate : undefined;
  };
  const resolvedQuoteVoices = rawSegments
    .filter((s) => s.speakerRole === 'quote')
    .map((s) => segmentVoiceFor(s))
    .filter((v): v is string => Boolean(v));
  const quoteVoice = resolvedQuoteVoices[0];
  const hasQuote = resolvedQuoteVoices.length > 0;

  if (!hasQuote) {
    await fs.mkdir(params.workDir, { recursive: true });
    await fs.mkdir(path.dirname(params.outputPath), { recursive: true });
    const ttsModel = resolveMediaPurpose('tts', params.voice).model;
    const key = chunkKey(params.voice, ttsModel, params.direction, spokenText, 'narrator');
    const cachedAudioPath = path.join(params.workDir, `${key}.mp3`);
    const cachedMetaPath = path.join(params.workDir, `${key}.tts.json`);
    let cachedMeta: { characterCount: number; ttsCostUsd: number } | undefined;
    try {
      cachedMeta = JSON.parse(await fs.readFile(cachedMetaPath, 'utf-8')) as { characterCount: number; ttsCostUsd: number };
      await fs.access(cachedAudioPath);
    } catch {
      cachedMeta = undefined;
    }
    if (cachedMeta) {
      await normalizeSpeechAudio(cachedAudioPath, params.outputPath, params.signal);
      if (env.MEDIA_STUB === '1') {
        await fs.copyFile(`${cachedAudioPath}.stub-text.txt`, `${params.outputPath}.stub-text.txt`).catch(async () => {
          await fs.writeFile(`${params.outputPath}.stub-text.txt`, spokenText, 'utf-8');
        });
      }
      return {
        audioPath: params.outputPath,
        characterCount: cachedMeta.characterCount,
        costUsd: cachedMeta.ttsCostUsd.toFixed(6),
        paidCharacters: 0,
        paidCostUsd: 0,
        cachedChunks: 1,
        primaryVoice: params.voice,
        quoteVoice: undefined,
        usedQuoteVoice: false,
        segments: [
          {
            speakerRole: 'narrator',
            text: spokenText,
            voice: params.voice,
            audioPath: params.outputPath,
            characterCount: cachedMeta.characterCount,
            ttsCostUsd: cachedMeta.ttsCostUsd,
          },
        ],
      };
    }

    const tts = await synthesizeSpeech(spokenText, {
      voice: params.voice,
      ...(params.direction ? { direction: params.direction } : {}),
    });
    const hasFile = await fs.access(tts.audioPath).then(() => true, () => false);
    const outPath = hasFile ? params.outputPath : tts.audioPath;
    if (hasFile) {
      await fs.copyFile(tts.audioPath, cachedAudioPath).catch(() => undefined);
      await fs.copyFile(`${tts.audioPath}.stub-text.txt`, `${cachedAudioPath}.stub-text.txt`).catch(() => undefined);
      await fs.writeFile(
        cachedMetaPath,
        JSON.stringify({ characterCount: tts.characterCount, ttsCostUsd: Number(tts.costUsd) }),
        'utf-8',
      ).catch(() => undefined);
      await normalizeSpeechAudio(tts.audioPath, params.outputPath, params.signal);
      if (env.MEDIA_STUB === '1') {
        await fs.writeFile(`${params.outputPath}.stub-text.txt`, spokenText, 'utf-8');
      }
    }
    return {
      audioPath: outPath,
      characterCount: tts.characterCount,
      costUsd: tts.costUsd,
      paidCharacters: tts.characterCount,
      paidCostUsd: Number(tts.costUsd),
      cachedChunks: 0,
      primaryVoice: params.voice,
      quoteVoice: undefined,
      usedQuoteVoice: false,
      segments: [
        {
          speakerRole: 'narrator',
          text: spokenText,
          voice: params.voice,
          audioPath: outPath,
          characterCount: tts.characterCount,
          ttsCostUsd: Number(tts.costUsd),
        },
      ],
    };
  }

  await fs.mkdir(params.workDir, { recursive: true });
  await fs.mkdir(path.dirname(params.outputPath), { recursive: true });

  const segmentChunks: Array<{ speakerRole: SpeakerRole; text: string; voice: string | undefined }> = [];
  for (const seg of rawSegments) {
    const segVoice = segmentVoiceFor(seg);
    for (const piece of splitIntoChunks(seg.text)) {
      segmentChunks.push({ speakerRole: seg.speakerRole, text: piece, voice: segVoice });
    }
  }

  const pieces: string[] = [];
  const synthesized: SynthesizedSegment[] = [];
  let totalCharacters = 0;
  let totalCostUsd = 0;
  let paidCharacters = 0;
  let paidCostUsd = 0;
  let cachedChunks = 0;

  for (let i = 0; i < segmentChunks.length; i += 1) {
    params.signal?.throwIfAborted();
    if (i > 0) pieces.push(await silenceFile(params.workDir, CHUNK_GAP_SECONDS));
    const { speakerRole, text, voice: segVoice } = segmentChunks[i];
    const chunk = await synthesizeSegmentAudioChunk({
      label: `segment ${i + 1}`,
      text,
      voice: segVoice,
      direction: params.direction,
      speakerRole,
      workDir: params.workDir,
    });
    pieces.push(chunk.audioPath);
    totalCharacters += chunk.characterCount;
    totalCostUsd += chunk.ttsCostUsd;
    if (chunk.cached) {
      cachedChunks += 1;
    } else {
      paidCharacters += chunk.characterCount;
      paidCostUsd += chunk.ttsCostUsd;
    }
    synthesized.push({
      speakerRole,
      text,
      voice: segVoice,
      audioPath: chunk.audioPath,
      characterCount: chunk.characterCount,
      ttsCostUsd: chunk.ttsCostUsd,
    });
  }

  await joinAudio(pieces, params.outputPath, params.signal, true);
  if (env.MEDIA_STUB === '1') {
    await fs.writeFile(`${params.outputPath}.stub-text.txt`, segmentChunks.map((c) => c.text).join(' '), 'utf-8');
  }

  return {
    audioPath: params.outputPath,
    characterCount: totalCharacters,
    costUsd: totalCostUsd.toFixed(6),
    paidCharacters,
    paidCostUsd,
    cachedChunks,
    primaryVoice: params.voice,
    quoteVoice,
    usedQuoteVoice: true,
    segments: synthesized,
  };
}

export type ChapterNarrationDirectionOverride = {
  direction?: string | null;
  voice?: string;
  voiceSettings?: ElevenLabsVoiceSettings;
  gapBeforeSec?: number;
  /** Optional cache-bypass nonce used during surgical audio repair of a single chapter. */
  repairNonce?: string;
};

export async function narrateChapters(params: {
  chapters: ScriptChapter[];
  voice?: string;
  quoteVoice?: string;
  multiVoice?: boolean;
  direction?: string | null;
  presetKey?: string | null;
  chapterSceneRoles?: ChapterSceneRoleSummary[];
  chapterDirections?: ChapterNarrationDirectionOverride[];
  ttsProvider?: MediaProvider;
  /** P4-T4: ElevenLabs model tier ('multilingual' default, 'flash' half price). Ignored for OpenAI. */
  ttsModelTier?: TtsModelTier | null;
  transcriptionProvider?: MediaProvider;
  transcriptionModel?: string;
  /**
   * P4-T4: use the TTS provider's own word timings (ElevenLabs /with-timestamps) when they validate, and
   * transcribe only as the fallback. Default true. Audio-only repair passes false to re-verify by STT.
   */
  preferNativeAlignment?: boolean;
  passChunkContext?: boolean;
  allowOpenAiFallback?: boolean;
  // A folder under the run's own video folder; chunk audio and word timings are cached here.
  workDir: string;
  outputPath: string;
  // Called as soon as each chunk's TTS and STT calls are paid for (never for a cache hit).
  onPaid?: (paid: NarrationPaid) => Promise<void> | void;
  signal?: AbortSignal;
}): Promise<LongNarration> {
  await fs.mkdir(params.workDir, { recursive: true });
  const primaryForPairing = params.voice ?? DEFAULT_TTS_VOICE;
  const explicitQuoteVoice =
    params.multiVoice && params.quoteVoice && params.quoteVoice !== primaryForPairing ? params.quoteVoice : undefined;
  const chunks: NarrationChunk[] = [];
  const words: TranscriptSegment[] = [];
  const pieces: string[] = [];
  const chapterTimings: ChapterTiming[] = [];
  const totals = {
    ttsCharacters: 0,
    ttsCostUsd: 0,
    transcriptionSeconds: 0,
    transcriptionCostUsd: 0,
    cachedChunks: 0,
    nativeAlignedChunks: 0,
    sttAlignedChunks: 0,
  };
  let cursor = 0;
  const spokenChapters = params.chapters.map((c) => expandCommaGroupedNumbersForTts(c.text));

  for (let ci = 0; ci < params.chapters.length; ci += 1) {
    const chapter = params.chapters[ci];
    const spokenChapterText = spokenChapters[ci];
    const chOverride = params.chapterDirections?.[ci];
    if (ci > 0) {
      const gapSec =
        chOverride?.gapBeforeSec !== undefined
          ? Math.max(0, chOverride.gapBeforeSec)
          : chapterGapSecondsFor({
              chapterIndex: ci,
              prevChapterHasClue: params.chapterSceneRoles?.[ci - 1]?.hasClue,
              nextChapterIsReveal: params.chapterSceneRoles?.[ci]?.opensReveal,
              presetKey: params.presetKey,
            });
      if (gapSec > 0) {
        pieces.push(await silenceFile(params.workDir, gapSec));
        cursor += gapSec;
      }
    }
    const chapterStart = cursor;
    const chapterVoice = chOverride?.voice ?? params.voice;
    const effectiveDirection = resolveNarrationDirection({
      explicitDirection: chOverride?.direction ?? params.direction,
      voice: chapterVoice,
      presetKey: params.presetKey,
      chapterIndex: ci,
      chapterCount: params.chapters.length,
      scenePurposes: params.chapterSceneRoles?.[ci]?.purposes,
    });
    const rawSegments = params.multiVoice
      ? segmentChapterQuotes(spokenChapterText)
      : [{ speakerRole: 'narrator' as const, text: spokenChapterText }];
    const segmentChunks: Array<{ speakerRole: SpeakerRole; text: string; voice: string | undefined }> = [];
    for (const seg of rawSegments) {
      const segVoice =
        seg.speakerRole === 'quote'
          ? (explicitQuoteVoice ??
            (() => {
              const candidate = resolvePairedQuoteVoice(primaryForPairing, { speakerGender: seg.speakerGender });
              return candidate !== primaryForPairing ? candidate : chapterVoice;
            })())
          : chapterVoice;
      for (const piece of splitIntoChunks(seg.text)) {
        segmentChunks.push({ speakerRole: seg.speakerRole, text: piece, voice: segVoice });
      }
    }
    if (segmentChunks.length === 0) throw new NonTransientStageError(`Chapter ${ci + 1} ("${chapter.title}") has no text to narrate`);

    for (let ki = 0; ki < segmentChunks.length; ki += 1) {
      params.signal?.throwIfAborted();
      const { text, speakerRole, voice: segVoice } = segmentChunks[ki];
      const segTtsModel = resolveMediaPurpose('tts', segVoice, params.ttsProvider, params.ttsModelTier).model;
      const previousText = params.passChunkContext
        ? ki > 0
          ? segmentChunks[ki - 1].text
          : ci > 0
            ? spokenChapters[ci - 1].slice(-400)
            : undefined
        : undefined;
      const nextText = params.passChunkContext
        ? ki + 1 < segmentChunks.length
          ? segmentChunks[ki + 1].text
          : ci + 1 < params.chapters.length
            ? spokenChapters[ci + 1].slice(0, 400)
            : undefined
        : undefined;
      const settingsSig = chOverride?.voiceSettings ? JSON.stringify(chOverride.voiceSettings) : undefined;
      const extraParts: Array<string | undefined> = [
        params.ttsProvider,
        settingsSig,
        previousText ? previousText.slice(-160) : undefined,
        nextText ? nextText.slice(0, 160) : undefined,
        SILENCE_TRIM_VERSION,
        chOverride?.repairNonce ? `repair:${chOverride.repairNonce}` : undefined,
      ];
      if (ki > 0) {
        pieces.push(await silenceFile(params.workDir, CHUNK_GAP_SECONDS));
        cursor += CHUNK_GAP_SECONDS;
      }
      const key = chunkKey(
        segVoice,
        segTtsModel,
        effectiveDirection,
        text,
        speakerRole,
        extraParts.some(Boolean) ? extraParts : undefined,
      );
      const audioPath = path.join(params.workDir, `${key}.mp3`);
      const metaPath = path.join(params.workDir, `${key}.json`);
      let meta: CachedChunk | undefined;
      try {
        meta = JSON.parse(await fs.readFile(metaPath, 'utf-8')) as CachedChunk;
        await fs.access(audioPath);
        totals.cachedChunks += 1;
      } catch {
        meta = undefined;
      }
      if (!meta) {
        const label = `chapter ${ci + 1} chunk ${ki + 1}`;
        const ttsChunk = await synthesizeSegmentAudioChunk({
          label,
          text,
          voice: segVoice,
          direction: effectiveDirection,
          speakerRole,
          workDir: params.workDir,
          provider: params.ttsProvider,
          voiceSettings: chOverride?.voiceSettings,
          previousText,
          nextText,
          repairNonce: chOverride?.repairNonce,
          trimSilence: true,
          ttsModel: segTtsModel,
          allowFallbackToOpenAi: params.allowOpenAiFallback,
          signal: params.signal,
          onTtsPaid: async (ttsMeta) => {
            totals.ttsCharacters += ttsMeta.characterCount;
            totals.ttsCostUsd += ttsMeta.ttsCostUsd;
            await params.onPaid?.({
              chapterIndex: ci,
              chunkIndex: ki,
              ttsCharacters: ttsMeta.characterCount,
              ttsCostUsd: ttsMeta.ttsCostUsd,
              transcriptionSeconds: 0,
              transcriptionCostUsd: 0,
            });
          },
        });
        const size = (await fs.stat(audioPath)).size;
        if (size > WHISPER_MAX_BYTES) {
          throw new NonTransientStageError(
            `Narration for chapter ${ci + 1} ("${chapter.title}") chunk ${ki + 1} is ${(size / 1024 / 1024).toFixed(1)} MB, over the 25 MB transcription limit. Shorten the chapter.`,
          );
        }
        const nativeWords = params.preferNativeAlignment !== false ? ttsChunk.nativeWords : undefined;
        if (nativeWords && nativeWords.length > 0) {
          // P4-T4: the TTS call already returned validated word timings for this exact chunk audio —
          // no Scribe call, $0.00 alignment.
          const chunkSec = await probeAudioDurationSeconds(audioPath);
          meta = {
            characterCount: ttsChunk.characterCount,
            ttsCostUsd: ttsChunk.ttsCostUsd,
            words: validateAndNormalizeWordTimestamps(nativeWords, chunkSec),
            transcriptionSeconds: 0,
            transcriptionCostUsd: 0,
            alignmentSource: 'elevenlabs-native',
          };
          await fs.writeFile(metaPath, JSON.stringify(meta), 'utf-8');
          totals.nativeAlignedChunks += 1;
        } else {
          const asr = await withChunkRetry(`${label} transcription`, () =>
            transcribe(audioPath, {
              ...(params.transcriptionProvider ? { provider: params.transcriptionProvider } : {}),
              ...(params.transcriptionModel ? { model: params.transcriptionModel } : {}),
              ...(params.allowOpenAiFallback ? { allowFallbackToOpenAi: true } : {}),
            }),
          );
          const validatedWords = validateAndNormalizeWordTimestamps(asr.segments, asr.audioDurationSeconds);
          meta = {
            characterCount: ttsChunk.characterCount,
            ttsCostUsd: ttsChunk.ttsCostUsd,
            words: validatedWords,
            transcriptionSeconds: asr.audioDurationSeconds,
            transcriptionCostUsd: Number(asr.costUsd),
            alignmentSource: 'stt',
          };
          await fs.writeFile(metaPath, JSON.stringify(meta), 'utf-8');
          totals.transcriptionSeconds += meta.transcriptionSeconds;
          totals.transcriptionCostUsd += meta.transcriptionCostUsd;
          totals.sttAlignedChunks += 1;
          await params.onPaid?.({
            chapterIndex: ci,
            chunkIndex: ki,
            ttsCharacters: 0,
            ttsCostUsd: 0,
            transcriptionSeconds: meta.transcriptionSeconds,
            transcriptionCostUsd: meta.transcriptionCostUsd,
          });
        }
      }

      const duration = await probeAudioDurationSeconds(audioPath);
      const offsetMs = Math.round(cursor * 1000);
      for (const w of meta.words) words.push({ text: w.text, startMs: w.startMs + offsetMs, endMs: w.endMs + offsetMs });
      pieces.push(audioPath);
      chunks.push({ chapterIndex: ci, chunkIndex: ki, text, audioPath, characterCount: meta.characterCount, startSec: cursor, endSec: cursor + duration, speakerRole, voice: segVoice });
      cursor += duration;
    }
    chapterTimings.push({ title: chapter.title, startSec: chapterStart, endSec: cursor });
  }

  await joinAudio(pieces, params.outputPath, params.signal, true);
  const durationSeconds = await probeAudioDurationSeconds(params.outputPath);
  const normalizedAllWords = validateAndNormalizeWordTimestamps(words, durationSeconds);
  return { audioPath: params.outputPath, durationSeconds, chapterTimings, chunks, words: normalizedAllWords, ...totals };
}
