// Public surface of the media generation capability layer (TTS +
// transcription + SFX). Call sites import only from here — never from client.ts,
// elevenlabs-client.ts, or registry.ts directly — mirroring studio/src/llm/'s boundary.

import {
  synthesizeSpeechViaProvider,
  transcribeViaProvider,
  generateSfxViaProvider,
  probeSpeechProvider,
  validateAndNormalizeWordTimestamps,
  countSpokenWords,
  validateNativeWordAlignment,
} from './client';
import { stubSynthesizeSpeech, stubTranscribe, stubGenerateSfx } from './stub';
import { resolveMediaPurpose } from './registry';
import { env } from '../config/env';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import type {
  MediaProvider,
  SfxGenerateParams,
  SfxGenerateResult,
  SynthesizeSpeechResult,
  TranscribeOptions,
  TranscribeResult,
  VoiceConfig,
} from './types';

export type {
  MediaPurpose,
  MediaProvider,
  ElevenLabsVoiceSettings,
  VoiceConfig,
  SynthesizeSpeechResult,
  TranscriptSegment,
  TranscribeOptions,
  TranscribeResult,
  SfxPromptKind,
  SfxGenerateParams,
  SfxGenerateResult,
  TtsModelTier,
} from './types';
export { TTS_MODEL_TIERS } from './types';
export {
  TTS_VOICES,
  TTS_VOICE_KEYS,
  SELECTABLE_VOICE_KEYS,
  ELEVENLABS_TTS_MODEL_BY_TIER,
  resolveElevenLabsTtsModel,
  openAiVoiceForElevenLabsPreset,
  DEFAULT_TTS_VOICE,
  ELEVENLABS_VOICE_CATALOG,
  DEFAULT_ELEVENLABS_VOICE_ID,
  isRawElevenLabsVoiceId,
  resolveElevenLabsVoiceId,
  resolveVoice,
  assertSupportedVoice,
  voiceDirection,
  providerVoiceFor,
  buildVoiceTable,
  type TtsVoiceEntry,
  type ElevenLabsVoicePreset,
  resolveMediaPurpose,
  resolveTtsPricing,
  resolveTranscriptionPricing,
  resolveSfxPricing,
  TTS_NEWER_MODEL,
  ELEVENLABS_TTS_MODEL,
  ELEVENLABS_TTS_FLASH_MODEL,
  ELEVENLABS_SCRIBE_MODEL,
  ELEVENLABS_SFX_MODEL,
  OPENAI_TRANSCRIBE_MODEL,
  WHISPER_RETIREMENT_DATE,
  TRANSCRIPTION_CAPABILITIES,
  resolveTranscriptionCapabilities,
  type TranscriptionCapabilities,
  type TtsVoice,
} from './registry';
export { PRESET_DELIVERY_CUES, resolveNarrationDirection } from './delivery';
export { probeAudioSeconds, probeAudioLoudnessAndPeak, type AudioLoudnessStats } from './probe';
export { validateAndNormalizeWordTimestamps, countSpokenWords, validateNativeWordAlignment };

export async function synthesizeSpeech(
  text: string,
  voiceConfig: VoiceConfig = {},
): Promise<SynthesizeSpeechResult> {
  if (env.MEDIA_STUB === '1') {
    return stubSynthesizeSpeech(text, voiceConfig);
  }
  const { provider, model } = resolveMediaPurpose('tts', voiceConfig.voice, voiceConfig.provider);
  const resolvedModel = voiceConfig.model ?? model;
  try {
    return await synthesizeSpeechViaProvider({ text, voiceConfig, model: resolvedModel, provider });
  } catch (error) {
    const isCapacityExhausted =
      error instanceof NonTransientStageError &&
      (error.context?.recoveryKind === 'provider_capacity' ||
        error.context?.providerErrorCode === 'insufficient_quota');
    if (provider === 'elevenlabs' && voiceConfig.allowFallbackToOpenAi && isCapacityExhausted && env.OPENAI_API_KEY) {
      console.warn('[media] ElevenLabs quota exhausted; falling back explicitly to openai gpt-4o-mini-tts.');
      const fallback = resolveMediaPurpose('tts', voiceConfig.voice, 'openai');
      return synthesizeSpeechViaProvider({
        text,
        voiceConfig: { ...voiceConfig, provider: 'openai' },
        model: fallback.model,
        provider: 'openai',
      });
    }
    throw error;
  }
}

export async function transcribe(
  audioPath: string,
  options: TranscribeOptions = {},
): Promise<TranscribeResult> {
  if (env.MEDIA_STUB === '1') {
    return stubTranscribe(audioPath, options);
  }
  const entry = resolveMediaPurpose('transcription', options.provider, options.provider);
  const provider = options.provider ?? entry.provider;
  const model = options.model ?? entry.model;

  const isVerboseJsonUnsupported = (err: unknown): boolean =>
    err instanceof NonTransientStageError &&
    /response_format 'verbose_json' is not compatible/i.test(err.message);

  const transcribeOpenAiWithCompatFallback = async (preferredModel: string): Promise<TranscribeResult> => {
    try {
      return await transcribeViaProvider({
        audioPath,
        model: preferredModel,
        provider: 'openai',
        languageCode: options.languageCode,
      });
    } catch (openAiErr) {
      if (preferredModel !== 'whisper-1' && isVerboseJsonUnsupported(openAiErr)) {
        console.warn(
          `[media] OpenAI '${preferredModel}' rejected verbose_json word timestamps; falling back explicitly to whisper-1.`,
        );
        return transcribeViaProvider({
          audioPath,
          model: 'whisper-1',
          provider: 'openai',
          languageCode: options.languageCode,
        });
      }
      throw openAiErr;
    }
  };

  try {
    return await transcribeViaProvider({
      audioPath,
      model,
      provider,
      languageCode: options.languageCode,
    });
  } catch (error) {
    const canFallback =
      Boolean(options.allowFallbackToOpenAi) && Boolean(env.OPENAI_API_KEY);
    if (!canFallback) {
      throw error;
    }
    const isElevenLabsFallbackable =
      provider === 'elevenlabs' &&
      error instanceof NonTransientStageError &&
      (error.context?.recoveryKind === 'auth_failed' ||
        error.context?.recoveryKind === 'provider_capacity' ||
        error.context?.providerErrorCode === 'insufficient_quota');
    if (isElevenLabsFallbackable) {
      const fallback = resolveMediaPurpose('transcription', 'openai', 'openai');
      console.warn(
        `[media] ElevenLabs STT unavailable (${error.message}); falling back explicitly to openai ${fallback.model}.`,
      );
      return transcribeOpenAiWithCompatFallback(fallback.model);
    }
    if (provider === 'openai' && model !== 'whisper-1' && isVerboseJsonUnsupported(error)) {
      console.warn(
        `[media] OpenAI '${model}' rejected verbose_json word timestamps; falling back explicitly to whisper-1.`,
      );
      return transcribeViaProvider({
        audioPath,
        model: 'whisper-1',
        provider: 'openai',
        languageCode: options.languageCode,
      });
    }
    throw error;
  }
}

export async function generateSfx(params: SfxGenerateParams): Promise<SfxGenerateResult> {
  if (env.MEDIA_STUB === '1') {
    return stubGenerateSfx(params);
  }
  return generateSfxViaProvider(params);
}

// Sprint 5 Task 8 (R2): cheap availability probe; a no-op under MEDIA_STUB.
export async function probeMedia(provider: MediaProvider = 'openai'): Promise<void> {
  if (env.MEDIA_STUB === '1') return;
  await probeSpeechProvider(provider);
}
