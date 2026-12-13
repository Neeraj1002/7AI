import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { DATA_DIR } from '../config/paths';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { probeAudioSeconds } from './probe';
import {
  DEFAULT_ELEVENLABS_VOICE_ID,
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

  if (status === 402 || (status === 400 && isQuotaMessage(snippet)) || (status === 429 && isQuotaMessage(snippet))) {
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

  let res: Response;
  try {
    res = await fetchFn(
      `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          Accept: 'audio/mpeg',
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

  const audioBuffer = Buffer.from(await res.arrayBuffer());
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

  return {
    audioPath,
    characterCount,
    costUsd,
    costBasis: 'characters',
    provider: 'elevenlabs',
    model,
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
      const meta = JSON.parse(await fsPromises.readFile(metaPath, 'utf8')) as { durationSeconds?: number };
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
    JSON.stringify({ prompt: params.prompt, model, durationSeconds: measuredSec, contentHash }, null, 2),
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

  if (res.ok) return;

  const errText = await res.text().catch(() => '');
  // Scoped ElevenLabs API keys may omit `user_read` while having `text_to_speech` enabled;
  // fall back to a minimal 1-character TTS probe in that case, matching OpenAI's probeSpeechProvider.
  if (res.status === 401 && /missing_permissions|user_read/i.test(errText)) {
    let ttsRes: Response;
    try {
      ttsRes = await fetchFn(
        `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(DEFAULT_ELEVENLABS_VOICE_ID)}?output_format=mp3_44100_128`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({ text: '.', model_id: ELEVENLABS_TTS_MODEL }),
          signal: AbortSignal.timeout(15_000),
        },
      );
    } catch (error) {
      throw new TransientStageError('ElevenLabs TTS probe failed due to network error', error, {
        provider: 'elevenlabs',
      });
    }
    if (ttsRes.ok) return;
    const ttsErrText = await ttsRes.text().catch(() => '');
    throw mapElevenLabsHttpError(ttsRes.status, ttsErrText, { provider: 'elevenlabs', model: ELEVENLABS_TTS_MODEL });
  }

  throw mapElevenLabsHttpError(res.status, errText, { provider: 'elevenlabs' });
}
