import OpenAI from 'openai';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { probeAudioSeconds } from './probe';
import { resolveTranscriptionCapabilities, resolveTranscriptionPricing, resolveTtsPricing, DEFAULT_TTS_VOICE, providerVoiceFor, voiceDirection, TTS_NEWER_MODEL } from './registry';
import type { SynthesizeSpeechResult, TranscribeResult, VoiceConfig } from './types';
import { DATA_DIR } from '../config/paths';

// The only file allowed to import the `openai` SDK — see
// docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md's boundary
// pattern, replicated here per Week 3 Task 1. Everything this module returns
// is this project's own shape (types.ts); everything it catches is
// translated to the existing TransientStageError/NonTransientStageError
// taxonomy before it leaves this file.

let client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 });
  }
  return client;
}

// Scratch directory the media layer manages itself — callers get back a path,
// not a binary; per SCHEMA.md's "plain, human-readable, no opaque binary"
// convention, the file itself lives on disk, not in Postgres.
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
}): Promise<SynthesizeSpeechResult> {
  await ensureTmpDir();
  // A catalog voice may carry a spoken-style direction (gpt-4o-mini-tts only; the catalog refuses it elsewhere).
  const direction = params.model === TTS_NEWER_MODEL ? params.voiceConfig.direction ?? voiceDirection(params.voiceConfig.voice) : null;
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

    return { audioPath, characterCount, costUsd, costBasis };
  } catch (error) {
    if (error instanceof TransientStageError || error instanceof NonTransientStageError) throw error;
    throw mapOpenAiError(error, { provider: 'openai', model: params.model });
  }
}

export async function transcribeViaProvider(params: {
  audioPath: string;
  model: string;
}): Promise<TranscribeResult> {
  const caps = resolveTranscriptionCapabilities(params.model);
  if (!caps.supportsWordTimestamps) {
    throw new NonTransientStageError(
      `Transcription model '${params.model}' does not support word-level timestamps required by captioning and scene alignment`,
      undefined,
      { provider: 'openai', model: params.model },
    );
  }
  try {
    const result = await getClient().audio.transcriptions.create({
      file: fs.createReadStream(params.audioPath),
      model: params.model,
      response_format: 'verbose_json',
      timestamp_granularities: ['word'],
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
    const segments = words.map((w) => ({
      text: w.word,
      startMs: Math.round(w.start * 1000),
      endMs: Math.round(w.end * 1000),
    }));

    const pricing = resolveTranscriptionPricing(params.model);
    const costUsd = (audioDurationSeconds * pricing.perSecondUsd).toFixed(6);

    return { segments, audioDurationSeconds, costUsd };
  } catch (error) {
    if (error instanceof TransientStageError || error instanceof NonTransientStageError) throw error;
    throw mapOpenAiError(error, { provider: 'openai', model: params.model });
  }
}

// Sprint 5 Task 8 (R2): one-character speech request on the active model, so preflight learns about an exhausted
// OpenAI quota or a rejected key before the first paid narration chunk. Costs a few thousandths of a cent; throws the
// same classified errors as a real call.
export async function probeSpeechProvider(): Promise<void> {
  try {
    await getClient().audio.speech.create({ model: TTS_NEWER_MODEL, voice: 'alloy', input: '.', response_format: 'mp3' });
  } catch (error) {
    throw mapOpenAiError(error, { provider: 'openai', model: TTS_NEWER_MODEL });
  }
}
