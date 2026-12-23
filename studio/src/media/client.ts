import OpenAI from 'openai';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { ensureSfxAssetFile, findSfxAsset } from '../audio-bed/sfx-manifest';
import { probeAudioSeconds } from './probe';
import {
  resolveTranscriptionCapabilities,
  resolveTranscriptionPricing,
  resolveTtsPricing,
  DEFAULT_TTS_VOICE,
  providerVoiceFor,
  voiceDirection,
  TTS_NEWER_MODEL,
  ELEVENLABS_SFX_MODEL,
} from './registry';
import {
  DEFAULT_SFX_CACHE_DIR,
  countSpokenWords,
  elevenlabsAlignmentToWordSegments,
  generateElevenLabsSfx,
  probeElevenLabsProvider,
  synthesizeElevenLabsSpeech,
  transcribeElevenLabsScribe,
  validateAndNormalizeWordTimestamps,
  validateNativeWordAlignment,
} from './elevenlabs-client';
import type {
  MediaProvider,
  SfxGenerateParams,
  SfxGenerateResult,
  SfxPromptKind,
  SynthesizeSpeechResult,
  TranscribeResult,
  VoiceConfig,
} from './types';
import { DATA_DIR } from '../config/paths';

// The only file allowed to import the `openai` SDK or `./elevenlabs-client` — see
// docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md's boundary
// pattern, replicated here per Week 3 Task 1 and Path B P2-T3. Everything this
// module returns is this project's own shape (types.ts); everything it catches
// is translated to TransientStageError/NonTransientStageError before leaving.

export { validateAndNormalizeWordTimestamps, countSpokenWords, elevenlabsAlignmentToWordSegments, validateNativeWordAlignment };

let client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 });
  }
  return client;
}

const MEDIA_TMP_DIR = path.resolve(DATA_DIR, 'media-tmp');

async function ensureTmpDir(): Promise<void> {
  await fsPromises.mkdir(MEDIA_TMP_DIR, { recursive: true });
}

function mapOpenAiError(error: unknown, context: Record<string, unknown>): Error {
  if (error instanceof OpenAI.APIError) {
    context.statusCode = error.status;
    context.providerErrorMessage = error.message;
    if (typeof error.code === 'string') context.providerErrorCode = error.code;
    if (error.code === 'insufficient_quota') {
      context.recoveryKind = 'provider_capacity';
      return new NonTransientStageError(`OpenAI API capacity exhausted: ${error.message}`, error, context);
    }
    if (error.status !== undefined && (error.status === 429 || error.status >= 500)) {
      if (error.status === 429) context.recoveryKind = 'rate_limit_exhausted';
      return new TransientStageError(`OpenAI API call failed (retryable): ${error.message}`, error, context);
    }
    return new NonTransientStageError(`OpenAI API call failed: ${error.message}`, error, context);
  }
  return new NonTransientStageError('OpenAI API call failed with an unrecognized error', error, context);
}

export async function synthesizeSpeechViaProvider(params: {
  text: string;
  voiceConfig: VoiceConfig;
  model: string;
  provider?: MediaProvider;
}): Promise<SynthesizeSpeechResult> {
  const provider: MediaProvider = params.provider ?? params.voiceConfig.provider ?? 'openai';
  if (provider === 'elevenlabs') {
    return synthesizeElevenLabsSpeech({
      text: params.text,
      voice: params.voiceConfig.voice,
      model: params.model,
      previousText: params.voiceConfig.previousText,
      nextText: params.voiceConfig.nextText,
      voiceSettings: params.voiceConfig.voiceSettings,
      seed: params.voiceConfig.seed,
    });
  }

  await ensureTmpDir();
  // A catalog voice may carry a spoken-style direction (gpt-4o-mini-tts only; the catalog refuses it elsewhere).
  const direction =
    params.model === TTS_NEWER_MODEL ? params.voiceConfig.direction ?? voiceDirection(params.voiceConfig.voice) : null;
  try {
    const response = await getClient().audio.speech.create({
      model: params.model,
      voice: (providerVoiceFor(params.voiceConfig.voice) ?? DEFAULT_TTS_VOICE) as never,
      input: params.text,
      response_format: 'mp3',
      ...(direction && { instructions: direction }),
    });
    const arrayBuffer = await response.arrayBuffer();
    const audioPath = path.join(MEDIA_TMP_DIR, `${randomUUID()}.mp3`);
    await fsPromises.writeFile(audioPath, Buffer.from(arrayBuffer));

    const characterCount = params.text.length;
    const pricing = resolveTtsPricing(params.model);
    let costUsd = (characterCount * pricing.perCharacterUsd).toFixed(6);
    let costBasis: 'duration' | 'characters' = 'characters';
    if (pricing.perMinuteUsd !== undefined) {
      try {
        costUsd = (((await probeAudioSeconds(audioPath)) / 60) * pricing.perMinuteUsd).toFixed(6);
        costBasis = 'duration';
      } catch {
        // Keep the per-character figure rather than book $0 for audio already paid for.
      }
    }

    return { audioPath, characterCount, costUsd, costBasis, provider: 'openai', model: params.model };
  } catch (error) {
    if (error instanceof TransientStageError || error instanceof NonTransientStageError) throw error;
    throw mapOpenAiError(error, { provider: 'openai', model: params.model });
  }
}

export async function transcribeViaProvider(params: {
  audioPath: string;
  model: string;
  provider?: MediaProvider;
  languageCode?: string;
}): Promise<TranscribeResult> {
  const caps = resolveTranscriptionCapabilities(params.model);
  const provider: MediaProvider = params.provider ?? caps.provider ?? 'openai';

  if (!caps.supportsWordTimestamps) {
    throw new NonTransientStageError(
      `Transcription model '${params.model}' does not support word-level timestamps required by captioning and scene alignment`,
      undefined,
      { provider, model: params.model },
    );
  }
  if (caps.deprecated) {
    console.warn(
      `[media] Transcription model '${params.model}' is deprecated (retires ${caps.retirementDate ?? '2027-02-26'}); migrate to scribe_v2 or gpt-transcribe.`,
    );
  }

  if (provider === 'elevenlabs') {
    return transcribeElevenLabsScribe({
      audioPath: params.audioPath,
      model: params.model,
      languageCode: params.languageCode,
    });
  }

  try {
    const result = await getClient().audio.transcriptions.create({
      file: fs.createReadStream(params.audioPath),
      model: params.model,
      response_format: 'verbose_json',
      timestamp_granularities: ['word'],
      ...(params.languageCode && { language: params.languageCode }),
    });

    const words = result.words ?? [];
    const audioDurationSeconds = result.duration;
    if (audioDurationSeconds > 0 && words.length === 0) {
      throw new NonTransientStageError(
        `Transcription model '${params.model}' returned no word-level timestamps for non-empty audio (${audioDurationSeconds}s)`,
        undefined,
        { provider: 'openai', model: params.model },
      );
    }
    const segments = validateAndNormalizeWordTimestamps(
      words.map((w) => ({
        text: w.word,
        startMs: w.start * 1000,
        endMs: w.end * 1000,
      })),
      audioDurationSeconds,
    );

    const pricing = resolveTranscriptionPricing(params.model);
    const costUsd = (audioDurationSeconds * pricing.perSecondUsd).toFixed(6);

    return { segments, audioDurationSeconds, costUsd, provider: 'openai', model: params.model };
  } catch (error) {
    if (error instanceof TransientStageError || error instanceof NonTransientStageError) throw error;
    throw mapOpenAiError(error, { provider: 'openai', model: params.model });
  }
}

function mapPromptKindToFallbackKind(kind?: SfxPromptKind): 'chapter-slate' | 'card-tick' | 'reveal-swell' {
  if (kind === 'chapter-slate' || kind === 'ambient-transition') return 'chapter-slate';
  if (kind === 'reveal-swell' || kind === 'mechanism') return 'reveal-swell';
  return 'card-tick';
}

async function generateProceduralFallbackSfx(
  params: SfxGenerateParams,
  cacheDir: string,
): Promise<SfxGenerateResult> {
  const fallbackKind = mapPromptKindToFallbackKind(params.kind);
  const asset = findSfxAsset(fallbackKind) ?? findSfxAsset('card-tick')!;
  const audioPath = await ensureSfxAssetFile(asset, cacheDir);
  const contentHash = crypto
    .createHash('sha256')
    .update(`procedural|${asset.id}|${params.prompt}`)
    .digest('hex');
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

export async function generateSfxViaProvider(
  params: SfxGenerateParams,
  options: { cacheDir?: string; apiKey?: string; fetchFn?: typeof fetch } = {},
): Promise<SfxGenerateResult> {
  const cacheDir = options.cacheDir ?? DEFAULT_SFX_CACHE_DIR;
  const hasElevenLabsKey = Boolean((options.apiKey ?? env.ELEVENLABS_API_KEY ?? '').trim());
  const useElevenLabs = (params.provider ?? 'elevenlabs') === 'elevenlabs' && hasElevenLabsKey;

  if (!useElevenLabs) {
    return generateProceduralFallbackSfx(params, cacheDir);
  }

  try {
    return await generateElevenLabsSfx(
      {
        prompt: params.prompt,
        durationSeconds: params.durationSeconds,
        promptInfluence: params.promptInfluence,
        model: params.model ?? ELEVENLABS_SFX_MODEL,
        cacheOnly: params.cacheOnly,
      },
      {
        apiKey: options.apiKey,
        fetchFn: options.fetchFn,
        sfxCacheDir: cacheDir,
      },
    );
  } catch (error) {
    if (params.cacheOnly) {
      return generateProceduralFallbackSfx(params, cacheDir);
    }
    const msg = error instanceof Error ? error.message : String(error);
    console.warn(`[media] ElevenLabs SFX failed (${msg}); falling back to deterministic CC0 SFX cue.`);
    return generateProceduralFallbackSfx(params, cacheDir);
  }
}

export async function probeSpeechProvider(provider: MediaProvider = 'openai'): Promise<void> {
  if (provider === 'elevenlabs') {
    await probeElevenLabsProvider();
    return;
  }
  try {
    await getClient().audio.speech.create({ model: TTS_NEWER_MODEL, voice: 'alloy', input: '.', response_format: 'mp3' });
  } catch (error) {
    throw mapOpenAiError(error, { provider: 'openai', model: TTS_NEWER_MODEL });
  }
}
