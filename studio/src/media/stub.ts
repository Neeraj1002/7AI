import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../config/env';
import { ensureSfxAssetFile, findSfxAsset } from '../audio-bed/sfx-manifest';
import { resolveMediaPurpose, resolveTranscriptionPricing, resolveTtsPricing } from './registry';
import type {
  SfxGenerateParams,
  SfxGenerateResult,
  SynthesizeSpeechResult,
  TranscribeOptions,
  TranscribeResult,
  TranscriptSegment,
  VoiceConfig,
} from './types';
import { DATA_DIR } from '../config/paths';

// Testing-only stand-ins for the real provider-backed calls, used only when
// MEDIA_STUB=1.

const execFileAsync = promisify(execFile);
const MEDIA_TMP_DIR = path.resolve(DATA_DIR, 'media-tmp');
const SFX_STUB_CACHE_DIR = path.resolve(DATA_DIR, 'sfx-cache');

const CHARS_PER_SECOND = 12.5;
const MIN_DURATION_SECONDS = 1;

async function ensureTmpDir(): Promise<void> {
  await fs.mkdir(MEDIA_TMP_DIR, { recursive: true });
}

export async function stubSynthesizeSpeech(
  text: string,
  voiceConfig: VoiceConfig,
): Promise<SynthesizeSpeechResult> {
  await ensureTmpDir();
  const durationSeconds = Math.max(MIN_DURATION_SECONDS, Math.round((text.length / CHARS_PER_SECOND) * 10) / 10);
  const audioPath = path.join(MEDIA_TMP_DIR, `${randomUUID()}.mp3`);

  await execFileAsync(env.FFMPEG_PATH, [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${durationSeconds}`,
    '-af',
    'volume=0.1',
    audioPath,
  ]);

  await fs.writeFile(`${audioPath}.stub-text.txt`, text, 'utf-8');

  const resolved = resolveMediaPurpose('tts', voiceConfig.voice, voiceConfig.provider);
  const model = voiceConfig.model ?? resolved.model;
  const ttsPricing = resolveTtsPricing(model);
  return {
    audioPath,
    characterCount: text.length,
    costUsd: (text.length * ttsPricing.perCharacterUsd).toFixed(6),
    costBasis: 'characters',
    provider: resolved.provider,
    model,
  };
}

export async function stubTranscribe(
  audioPath: string,
  options: TranscribeOptions = {},
): Promise<TranscribeResult> {
  const audioDurationSeconds = await probeDurationSeconds(audioPath);

  let sourceText: string;
  try {
    sourceText = await fs.readFile(`${audioPath}.stub-text.txt`, 'utf-8');
  } catch {
    sourceText = 'stub transcription placeholder text no original script was available for';
  }

  const words = sourceText.split(/\s+/).filter(Boolean);
  const segments = words.length > 0 ? spaceWordsOverDuration(words, audioDurationSeconds) : [];
  const resolved = resolveMediaPurpose('transcription', options.provider, options.provider);
  const model = options.model ?? resolved.model;
  const transcriptionPricing = resolveTranscriptionPricing(model);

  return {
    segments,
    audioDurationSeconds,
    costUsd: (audioDurationSeconds * transcriptionPricing.perSecondUsd).toFixed(6),
    provider: resolved.provider,
    model,
  };
}

export async function stubGenerateSfx(params: SfxGenerateParams): Promise<SfxGenerateResult> {
  const mappedKind =
    params.kind === 'chapter-slate' || params.kind === 'ambient-transition'
      ? 'chapter-slate'
      : params.kind === 'reveal-swell' || params.kind === 'mechanism'
        ? 'reveal-swell'
        : 'card-tick';
  const asset = findSfxAsset(mappedKind) ?? findSfxAsset('card-tick')!;
  const audioPath = await ensureSfxAssetFile(asset, SFX_STUB_CACHE_DIR);
  const contentHash = crypto.createHash('sha256').update(`stub-sfx|${params.prompt}|${asset.id}`).digest('hex');
  return {
    audioPath,
    durationSeconds: asset.durationSec,
    costUsd: '0.000000',
    provider: 'procedural',
    cached: true,
    contentHash,
    fallbackUsed: true,
  };
}

function spaceWordsOverDuration(words: string[], durationSeconds: number): TranscriptSegment[] {
  const totalMs = durationSeconds * 1000;
  const perWordMs = totalMs / words.length;
  return words.map((word, i) => ({
    text: word,
    startMs: Math.round(i * perWordMs),
    endMs: Math.round((i + 1) * perWordMs),
  }));
}

async function probeDurationSeconds(audioPath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    audioPath,
  ]);
  return parseFloat(stdout.trim());
}
