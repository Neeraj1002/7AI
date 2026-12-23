import crypto, { randomUUID } from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../config/env';
import { DATA_DIR } from '../config/paths';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { probeAudioSeconds } from './probe';
import {
  ELEVENLABS_SCRIBE_MODEL,
  ELEVENLABS_SFX_MODEL,
  ELEVENLABS_TTS_MODEL,
  resolveElevenLabsVoiceId,
  resolveSfxPricing,
  resolveTranscriptionCapabilities,
  resolveTranscriptionPricing,
  resolveTtsPricing,
} from './registry';
import type {
  ElevenLabsVoiceSettings,
  SfxGenerateResult,
  SynthesizeSpeechResult,
  TranscribeResult,
  TranscriptSegment,
} from './types';

// Isolated ElevenLabs HTTP client — MUST ONLY be imported by studio/src/media/client.ts.

const ELEVENLABS_API_BASE = 'https://api.elevenlabs.io/v1';
const DEFAULT_MEDIA_TMP_DIR = path.resolve(DATA_DIR, 'media-tmp');
export const DEFAULT_SFX_CACHE_DIR = path.resolve(DATA_DIR, 'sfx-cache');
const REQUEST_TIMEOUT_MS = 90_000;
const SFX_NORM_VERSION = 3;
const execFileAsync = promisify(execFile);

/**
 * High-passes (<120 Hz) and normalizes an ElevenLabs SFX MP3 to -16 LUFS so loudness budget
 * sits in the audible 120 Hz–6 kHz range on laptop/phone speakers instead of wasted sub-bass rumble.
 */
async function normalizeSfxMp3InPlace(audioPath: string): Promise<boolean> {
  const tmpNorm = `${audioPath}.${process.pid}.${Date.now()}.norm.mp3`;
  try {
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      audioPath,
      '-af',
      'highpass=f=120,loudnorm=I=-16:TP=-1.5:LRA=7',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      tmpNorm,
    ]);
    const st = await fsPromises.stat(tmpNorm);
    if (st.size > 0) {
      await fsPromises.rename(tmpNorm, audioPath);
      return true;
    }
    return false;
  } catch {
    await fsPromises.unlink(tmpNorm).catch(() => undefined);
    return false;
  }
}

export type ElevenLabsClientOptions = {
  apiKey?: string;
  fetchFn?: typeof fetch;
  tmpDir?: string;
  sfxCacheDir?: string;
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function resolveApiKey(explicit?: string): string {
  const key = (explicit ?? env.ELEVENLABS_API_KEY ?? '').trim();
  if (!key) {
    throw new NonTransientStageError(
      'ELEVENLABS_API_KEY is missing; set it in studio/.env.local or pass provider: "openai".',
      undefined,
      { provider: 'elevenlabs', recoveryKind: 'missing_api_key' },
    );
  }
  return key;
}

function isQuotaMessage(text: string): boolean {
  return /\b(quota_exceeded|character_limit|insufficient|credit|balance|exceeds\s+your\s+quota|limit_reached)\b/i.test(
    text,
  );
}

export function mapElevenLabsHttpError(
  status: number,
  bodyText: string,
  context: Record<string, unknown>,
): Error {
  const snippet = bodyText.trim().slice(0, 400);
  context.statusCode = status;
  context.providerErrorMessage = snippet;

  if (
    status === 402 ||
    ((status === 400 || status === 401 || status === 429) && isQuotaMessage(snippet))
  ) {
    context.recoveryKind = 'provider_capacity';
    context.providerErrorCode = 'insufficient_quota';
    return new NonTransientStageError(
      `ElevenLabs API quota/credits exhausted (HTTP ${status}): ${snippet || 'quota exceeded'}`,
      undefined,
      context,
    );
  }
  if (status === 401 || status === 403) {
    context.recoveryKind = 'auth_failed';
    return new NonTransientStageError(
      `ElevenLabs API authentication/permission failed (HTTP ${status}): ${snippet || 'unauthorized'}`,
      undefined,
      context,
    );
  }
  if (status === 429 || status >= 500) {
    if (status === 429) {
      context.recoveryKind = 'rate_limit_exhausted';
      context.providerErrorCode = 'rate_limit';
    }
    return new TransientStageError(
      `ElevenLabs API call failed (retryable HTTP ${status}): ${snippet || 'temporary error'}`,
      undefined,
      context,
    );
  }
  return new NonTransientStageError(
    `ElevenLabs API call failed (HTTP ${status}): ${snippet || 'bad request'}`,
    undefined,
    context,
  );
}

export function validateAndNormalizeWordTimestamps(
  rawSegments: ReadonlyArray<TranscriptSegment>,
  audioDurationSeconds?: number,
): TranscriptSegment[] {
  const normalized: TranscriptSegment[] = [];
  let prevStartMs = 0;

  for (const seg of rawSegments) {
    const text = seg.text.trim();
    if (!text) continue;
    if (!Number.isFinite(seg.startMs) || !Number.isFinite(seg.endMs)) {
      throw new NonTransientStageError(`Invalid non-finite word timestamp for token '${text}'.`);
    }
    if (seg.startMs < -5 || seg.endMs < -5) {
      throw new NonTransientStageError(
        `Negative word timestamp detected for token '${text}': [${seg.startMs}, ${seg.endMs}].`,
      );
    }
    if (seg.endMs < seg.startMs - 5) {
      throw new NonTransientStageError(
        `Inverted word timestamp boundary for token '${text}': startMs=${seg.startMs} > endMs=${seg.endMs}.`,
      );
    }
    const clampedStart = Math.max(prevStartMs, Math.max(0, Math.round(seg.startMs)));
    const clampedEnd = Math.max(clampedStart, Math.round(seg.endMs));
    const maxMs =
      audioDurationSeconds !== undefined && Number.isFinite(audioDurationSeconds) && audioDurationSeconds > 0
        ? Math.round(audioDurationSeconds * 1000) + 250
        : undefined;
    const boundedStart = maxMs !== undefined ? Math.min(clampedStart, maxMs) : clampedStart;
    const boundedEnd = maxMs !== undefined ? Math.min(Math.max(boundedStart, clampedEnd), maxMs) : clampedEnd;

    normalized.push({
      text,
      startMs: boundedStart,
      endMs: boundedEnd,
    });
    prevStartMs = boundedStart;
  }

  return normalized;
}

// P4-T4: ElevenLabs `/with-timestamps` character alignment. Every field is optional on purpose: a missing or
// malformed array makes the converter return null, and the caller transcribes instead (Scribe fallback).
export type ElevenLabsCharacterAlignment = {
  characters?: unknown;
  character_start_times_seconds?: unknown;
  character_end_times_seconds?: unknown;
};

// Share of the text's spoken words that must come back with timings before native alignment is trusted.
export const NATIVE_ALIGNMENT_MIN_WORD_COVERAGE = 0.98;

const HAS_SPOKEN_CHAR_RE = /[\p{L}\p{N}]/u;

/** The words a TTS request will speak: whitespace-separated tokens carrying at least one letter or digit. */
export function countSpokenWords(text: string): number {
  return text
    .split(/\s+/)
    .filter((t) => HAS_SPOKEN_CHAR_RE.test(t)).length;
}

/**
 * Converts ElevenLabs character-level alignment into word timestamps (ms, relative to the returned audio).
 * A word is a maximal run of non-whitespace characters; punctuation stays attached to its word (as Scribe
 * returns it) and a hyphenated number ("twenty-five") stays one word. Tokens with no letter/digit (a lone
 * dash or ellipsis) carry no speech and are dropped. Returns null when the arrays are missing, of unequal
 * length, or carry non-finite times, so the caller can fall back to transcription.
 */
export function elevenlabsAlignmentToWordSegments(
  alignment: ElevenLabsCharacterAlignment | null | undefined,
): TranscriptSegment[] | null {
  if (!alignment) return null;
  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds;
  const ends = alignment.character_end_times_seconds;
  if (!Array.isArray(chars) || !Array.isArray(starts) || !Array.isArray(ends)) return null;
  if (chars.length === 0 || chars.length !== starts.length || chars.length !== ends.length) return null;

  const words: TranscriptSegment[] = [];
  let text = '';
  let startSec: number | undefined;
  let endSec: number | undefined;
  const flush = () => {
    if (text && HAS_SPOKEN_CHAR_RE.test(text) && startSec !== undefined && endSec !== undefined) {
      words.push({ text, startMs: startSec * 1000, endMs: Math.max(startSec, endSec) * 1000 });
    }
    text = '';
    startSec = undefined;
    endSec = undefined;
  };
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const s = Number(starts[i]);
    const e = Number(ends[i]);
    if (typeof ch !== 'string' || !Number.isFinite(s) || !Number.isFinite(e)) return null;
    if (/^\s*$/.test(ch)) {
      flush();
      continue;
    }
    if (startSec === undefined) startSec = s;
    endSec = e;
    text += ch;
  }
  flush();
  return words;
}

/**
 * Native alignment is trusted only when it times (almost) every spoken word of the requested text and stays
 * inside the audio. Returns validated, normalized segments, or null (caller transcribes instead).
 */
export function validateNativeWordAlignment(params: {
  requestText: string;
  segments: TranscriptSegment[] | null;
  audioDurationSeconds?: number;
}): TranscriptSegment[] | null {
  if (!params.segments || params.segments.length === 0) return null;
  const expected = countSpokenWords(params.requestText);
  if (expected === 0) return null;
  const coverage = params.segments.length / expected;
  if (coverage < NATIVE_ALIGNMENT_MIN_WORD_COVERAGE || coverage > 1 + (1 - NATIVE_ALIGNMENT_MIN_WORD_COVERAGE)) {
    return null;
  }
  const dur = params.audioDurationSeconds;
  if (dur !== undefined && Number.isFinite(dur) && dur > 0) {
    const lastEndMs = params.segments[params.segments.length - 1].endMs;
    if (lastEndMs > dur * 1000 + 250) return null;
  }
  try {
    const normalized = validateAndNormalizeWordTimestamps(params.segments, dur);
    return normalized.length > 0 ? normalized : null;
  } catch {
    return null;
  }
}

type ElevenLabsWithTimestampsResponse = {
  audio_base64?: unknown;
  alignment?: ElevenLabsCharacterAlignment | null;
  normalized_alignment?: ElevenLabsCharacterAlignment | null;
};

function buildElevenLabsVoiceSettingsPayload(settings?: ElevenLabsVoiceSettings): Record<string, unknown> | undefined {
  if (!settings) return undefined;
  const out: Record<string, unknown> = {};
  if (settings.stability !== undefined) out.stability = clamp(settings.stability, 0, 1);
  if (settings.similarityBoost !== undefined) out.similarity_boost = clamp(settings.similarityBoost, 0, 1);
  if (settings.style !== undefined) out.style = clamp(settings.style, 0, 1);
  if (settings.useSpeakerBoost !== undefined) out.use_speaker_boost = settings.useSpeakerBoost;
  if (settings.speed !== undefined) out.speed = clamp(settings.speed, 0.7, 1.2);
  return Object.keys(out).length > 0 ? out : undefined;
}

export async function synthesizeElevenLabsSpeech(
  params: {
    text: string;
    voice?: string;
    model?: string;
    previousText?: string;
    nextText?: string;
    voiceSettings?: ElevenLabsVoiceSettings;
    seed?: number;
  },
  options: ElevenLabsClientOptions = {},
): Promise<SynthesizeSpeechResult> {
  const apiKey = resolveApiKey(options.apiKey);
  const fetchFn = options.fetchFn ?? fetch;
  const tmpDir = options.tmpDir ?? DEFAULT_MEDIA_TMP_DIR;
  const model = params.model ?? ELEVENLABS_TTS_MODEL;
  const voiceId = resolveElevenLabsVoiceId(params.voice);

  await fsPromises.mkdir(tmpDir, { recursive: true });

  const voiceSettingsPayload = buildElevenLabsVoiceSettingsPayload(params.voiceSettings);
  const body: Record<string, unknown> = {
    text: params.text,
    model_id: model,
    ...(params.previousText?.trim() ? { previous_text: params.previousText.trim().slice(-500) } : {}),
    ...(params.nextText?.trim() ? { next_text: params.nextText.trim().slice(0, 500) } : {}),
    ...(voiceSettingsPayload ? { voice_settings: voiceSettingsPayload } : {}),
    ...(params.seed !== undefined && Number.isInteger(params.seed) ? { seed: params.seed } : {}),
  };

  // P4-T4: one call returns the audio AND its character alignment, so a clean run needs no Scribe pass.
  let res: Response;
  try {
    res = await fetchFn(
      `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  } catch (error) {
    throw new TransientStageError('ElevenLabs TTS request failed due to network/timeout error', error, {
      provider: 'elevenlabs',
      model,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw mapElevenLabsHttpError(res.status, errText, { provider: 'elevenlabs', model, voiceId });
  }

  let payload: ElevenLabsWithTimestampsResponse;
  try {
    payload = (await res.json()) as ElevenLabsWithTimestampsResponse;
  } catch (error) {
    throw new NonTransientStageError('ElevenLabs TTS /with-timestamps returned a non-JSON body', error, {
      provider: 'elevenlabs',
      model,
      voiceId,
    });
  }
  const audioBuffer =
    typeof payload.audio_base64 === 'string' ? Buffer.from(payload.audio_base64, 'base64') : Buffer.alloc(0);
  if (audioBuffer.length === 0) {
    throw new NonTransientStageError('ElevenLabs TTS returned an empty audio buffer', undefined, {
      provider: 'elevenlabs',
      model,
      voiceId,
    });
  }

  const audioPath = path.join(tmpDir, `${randomUUID()}.mp3`);
  await fsPromises.writeFile(audioPath, audioBuffer);

  const characterCount = params.text.length;
  const pricing = resolveTtsPricing(model);
  const costUsd = (characterCount * pricing.perCharacterUsd).toFixed(6);

  // `alignment` follows the text we sent (so word text matches the script); `normalized_alignment` follows the
  // provider's normalized text and is used only when `alignment` is absent. Either failing validation -> no
  // native timings, and the caller transcribes (Scribe) exactly as before.
  let audioDurationSeconds: number | undefined;
  try {
    audioDurationSeconds = await probeAudioSeconds(audioPath);
  } catch {
    audioDurationSeconds = undefined;
  }
  const wordTimestamps =
    validateNativeWordAlignment({
      requestText: params.text,
      segments: elevenlabsAlignmentToWordSegments(payload.alignment),
      audioDurationSeconds,
    }) ??
    validateNativeWordAlignment({
      requestText: params.text,
      segments: elevenlabsAlignmentToWordSegments(payload.normalized_alignment),
      audioDurationSeconds,
    }) ??
    undefined;

  return {
    audioPath,
    characterCount,
    costUsd,
    costBasis: 'characters',
    provider: 'elevenlabs',
    model,
    ...(wordTimestamps && { wordTimestamps, alignmentSource: 'elevenlabs-native' as const }),
  };
}

export function buildSfxCacheKey(params: {
  prompt: string;
  durationSeconds?: number;
  promptInfluence?: number;
  model: string;
}): string {
  const dur = params.durationSeconds !== undefined ? Number(params.durationSeconds.toFixed(2)) : 'auto';
  const infl = Number((params.promptInfluence ?? 0.35).toFixed(2));
  return crypto
    .createHash('sha256')
    .update(['elevenlabs-sfx', params.model, params.prompt.trim(), String(dur), String(infl)].join('\u0000'))
    .digest('hex');
}

export async function generateElevenLabsSfx(
  params: {
    prompt: string;
    durationSeconds?: number;
    promptInfluence?: number;
    model?: string;
    cacheOnly?: boolean;
  },
  options: ElevenLabsClientOptions = {},
): Promise<SfxGenerateResult> {
  const model = params.model ?? ELEVENLABS_SFX_MODEL;
  const cacheDir = options.sfxCacheDir ?? DEFAULT_SFX_CACHE_DIR;
  const contentHash = buildSfxCacheKey({
    prompt: params.prompt,
    durationSeconds: params.durationSeconds,
    promptInfluence: params.promptInfluence,
    model,
  });

  const audioPath = path.join(cacheDir, `${contentHash}.mp3`);
  const metaPath = path.join(cacheDir, `${contentHash}.json`);

  try {
    const stat = await fsPromises.stat(audioPath);
    if (stat.size > 0) {
      const meta = JSON.parse(await fsPromises.readFile(metaPath, 'utf8')) as {
        prompt?: string;
        model?: string;
        durationSeconds?: number;
        contentHash?: string;
        normVersion?: number;
      };
      if (meta.normVersion !== SFX_NORM_VERSION) {
        const normalized = await normalizeSfxMp3InPlace(audioPath);
        let refreshedDur = meta.durationSeconds;
        if (normalized) {
          refreshedDur = await probeAudioSeconds(audioPath).catch(() => meta.durationSeconds);
        }
        await fsPromises
          .writeFile(
            metaPath,
            JSON.stringify(
              {
                ...meta,
                prompt: meta.prompt ?? params.prompt,
                model: meta.model ?? model,
                durationSeconds: refreshedDur ?? params.durationSeconds ?? 1.5,
                contentHash,
                normVersion: SFX_NORM_VERSION,
              },
              null,
              2,
            ),
            'utf8',
          )
          .catch(() => undefined);
        return {
          audioPath,
          durationSeconds: refreshedDur ?? params.durationSeconds ?? 1.5,
          costUsd: '0.000000',
          provider: 'elevenlabs',
          cached: true,
          contentHash,
        };
      }
      return {
        audioPath,
        durationSeconds: meta.durationSeconds ?? params.durationSeconds ?? 1.5,
        costUsd: '0.000000',
        provider: 'elevenlabs',
        cached: true,
        contentHash,
      };
    }
  } catch {
    // Cache miss; generate below.
  }

  if (params.cacheOnly) {
    throw new NonTransientStageError('ElevenLabs SFX cache miss in cacheOnly replay mode', undefined, {
      provider: 'elevenlabs',
      model,
      cacheMissOnly: true,
    });
  }

  const apiKey = resolveApiKey(options.apiKey);
  const fetchFn = options.fetchFn ?? fetch;

  await fsPromises.mkdir(cacheDir, { recursive: true });
  const durationSeconds =
    params.durationSeconds !== undefined ? clamp(params.durationSeconds, 0.5, 22) : undefined;
  const promptInfluence = clamp(params.promptInfluence ?? 0.35, 0, 1);

  const body: Record<string, unknown> = {
    text: params.prompt,
    model_id: model,
    prompt_influence: promptInfluence,
    ...(durationSeconds !== undefined ? { duration_seconds: durationSeconds } : {}),
  };

  let res: Response;
  try {
    res = await fetchFn(`${ELEVENLABS_API_BASE}/sound-generation?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new TransientStageError('ElevenLabs SFX request failed due to network/timeout error', error, {
      provider: 'elevenlabs',
      model,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw mapElevenLabsHttpError(res.status, errText, { provider: 'elevenlabs', model });
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) {
    throw new NonTransientStageError('ElevenLabs SFX returned an empty audio buffer', undefined, {
      provider: 'elevenlabs',
      model,
    });
  }

  const tmpAudio = `${audioPath}.${process.pid}.${Date.now()}.tmp`;
  await fsPromises.writeFile(tmpAudio, buffer);
  await normalizeSfxMp3InPlace(tmpAudio);
  await fsPromises.rename(tmpAudio, audioPath);

  let measuredSec = durationSeconds ?? 1.5;
  try {
    measuredSec = await probeAudioSeconds(audioPath);
  } catch {
    // Keep planned/fallback duration if ffprobe is unavailable in isolated unit tests.
  }

  const pricing = resolveSfxPricing(model);
  const costUsd = (measuredSec * pricing.perSecondUsd).toFixed(6);
  await fsPromises.writeFile(
    metaPath,
    JSON.stringify(
      { prompt: params.prompt, model, durationSeconds: measuredSec, contentHash, normVersion: SFX_NORM_VERSION },
      null,
      2,
    ),
    'utf8',
  );

  return {
    audioPath,
    durationSeconds: measuredSec,
    costUsd,
    provider: 'elevenlabs',
    cached: false,
    contentHash,
  };
}

type ScribeWord = {
  text?: string;
  word?: string;
  start?: number;
  end?: number;
  type?: string;
};

type ScribeResponse = {
  text?: string;
  language_code?: string;
  words?: ScribeWord[];
};

export async function transcribeElevenLabsScribe(
  params: {
    audioPath: string;
    model?: string;
    languageCode?: string;
  },
  options: ElevenLabsClientOptions = {},
): Promise<TranscribeResult> {
  const model = params.model ?? ELEVENLABS_SCRIBE_MODEL;
  const caps = resolveTranscriptionCapabilities(model);
  if (!caps.supportsWordTimestamps) {
    throw new NonTransientStageError(
      `Transcription model '${model}' does not support word-level timestamps.`,
      undefined,
      { provider: 'elevenlabs', model },
    );
  }

  const apiKey = resolveApiKey(options.apiKey);
  const fetchFn = options.fetchFn ?? fetch;

  const fileBytes = await fsPromises.readFile(params.audioPath);
  const ext = path.extname(params.audioPath).toLowerCase();
  const mime = ext === '.wav' ? 'audio/wav' : ext === '.m4a' ? 'audio/mp4' : 'audio/mpeg';
  const form = new FormData();
  form.append('file', new Blob([fileBytes], { type: mime }), path.basename(params.audioPath));
  form.append('model_id', model);
  form.append('timestamps_granularity', 'word');
  if (params.languageCode) {
    form.append('language_code', params.languageCode);
  }

  let res: Response;
  try {
    res = await fetchFn(`${ELEVENLABS_API_BASE}/speech-to-text`, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
      },
      body: form,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new TransientStageError('ElevenLabs Scribe STT request failed due to network/timeout error', error, {
      provider: 'elevenlabs',
      model,
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw mapElevenLabsHttpError(res.status, errText, { provider: 'elevenlabs', model });
  }

  const payload = (await res.json()) as ScribeResponse;
  let audioDurationSeconds: number;
  try {
    audioDurationSeconds = await probeAudioSeconds(params.audioPath);
  } catch {
    const lastWord = (payload.words ?? []).reduce((m, w) => Math.max(m, Number(w.end ?? 0)), 0);
    audioDurationSeconds = lastWord;
  }

  const rawWords = (payload.words ?? [])
    .filter((w) => w.type === undefined || w.type === 'word')
    .map((w) => ({
      text: (w.text ?? w.word ?? '').trim(),
      startMs: Number(w.start ?? 0) * 1000,
      endMs: Number(w.end ?? 0) * 1000,
    }));

  const segments = validateAndNormalizeWordTimestamps(rawWords, audioDurationSeconds > 0 ? audioDurationSeconds : undefined);

  if (audioDurationSeconds > 0 && segments.length === 0) {
    throw new NonTransientStageError(
      `ElevenLabs Scribe ('${model}') returned no word-level timestamps for non-empty audio (${audioDurationSeconds.toFixed(2)}s).`,
      undefined,
      { provider: 'elevenlabs', model },
    );
  }

  const pricing = resolveTranscriptionPricing(model);
  const costUsd = (audioDurationSeconds * pricing.perSecondUsd).toFixed(6);

  return {
    segments,
    audioDurationSeconds,
    costUsd,
    provider: 'elevenlabs',
    model,
  };
}

export async function probeElevenLabsProvider(options: ElevenLabsClientOptions = {}): Promise<void> {
  const apiKey = resolveApiKey(options.apiKey);
  const fetchFn = options.fetchFn ?? fetch;

  let res: Response;
  try {
    res = await fetchFn(`${ELEVENLABS_API_BASE}/user`, {
      method: 'GET',
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new TransientStageError('ElevenLabs probe failed due to network error', error, {
      provider: 'elevenlabs',
    });
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw mapElevenLabsHttpError(res.status, errText, { provider: 'elevenlabs' });
  }
}
