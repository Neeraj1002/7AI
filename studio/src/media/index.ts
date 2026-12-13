// Public surface of the media generation capability layer (TTS +
// transcription + SFX). Call sites import only from here — never from client.ts,
// elevenlabs-client.ts, or registry.ts directly — mirroring studio/src/llm/'s boundary.

import {
  synthesizeSpeechViaProvider,
  transcribeViaProvider,
  generateSfxViaProvider,
  probeSpeechProvider,
  validateAndNormalizeWordTimestamps,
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
} from './types';
export {
  TTS_VOICES,
  TTS_VOICE_KEYS,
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
export { validateAndNormalizeWordTimestamps };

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
  const model = options.model ?? entry.model;
  return transcribeViaProvider({
    audioPath,
    model,
    provider: options.provider ?? entry.provider,
    languageCode: options.languageCode,
  });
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
