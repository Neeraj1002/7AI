import { describe, it, expect } from 'vitest';
import {
  resolveVoice,
  TTS_VOICES,
  TTS_VOICE_KEYS,
  DEFAULT_TTS_VOICE,
  resolveMediaPurpose,
  resolveTtsPricing,
  assertSupportedVoice,
  TTS_NEWER_MODEL,
  resolveTranscriptionCapabilities,
  TTS_PRICING,
  TRANSCRIPTION_PRICING,
  SFX_PRICING,
  ELEVENLABS_TTS_MODEL,
  ELEVENLABS_TTS_FLASH_MODEL,
  ELEVENLABS_SCRIBE_MODEL,
  ELEVENLABS_SFX_MODEL,
  OPENAI_TRANSCRIBE_MODEL,
} from './registry';

// Sprint 2 Task 1 (D1/D2) — resolveVoice is the pure, DB-free three-step
// "creation option resolution" rule (override -> channel default -> hardcoded
// fallback) that sprint2/BUSINESS_LOGIC.md documents as the general pattern
// Task 2 (visualSource) and Task 3 (audioLayer) will each reuse verbatim, so
// it gets the same unit-test rigor Week 5 Task 4's computeChannelBudgetCeilings
// did.

describe('resolveVoice', () => {
  it('prefers an explicit per-run override over everything else', () => {
    expect(resolveVoice({ overrideVoice: 'nova', channelDefaultVoice: 'onyx' })).toBe('nova');
  });

  it('falls back to the channel default when there is no override', () => {
    expect(resolveVoice({ overrideVoice: undefined, channelDefaultVoice: 'onyx' })).toBe('onyx');
    expect(resolveVoice({ overrideVoice: null, channelDefaultVoice: 'onyx' })).toBe('onyx');
  });

  it("falls back to today's unchanged hardcoded default when neither is set — the regression case that matters most, since every existing channel has defaultVoice = null", () => {
    expect(resolveVoice({})).toBe(DEFAULT_TTS_VOICE);
    expect(resolveVoice({ overrideVoice: null, channelDefaultVoice: null })).toBe(DEFAULT_TTS_VOICE);
    expect(resolveVoice({ overrideVoice: undefined, channelDefaultVoice: undefined })).toBe(DEFAULT_TTS_VOICE);
  });

  it('an explicit override still wins even when the channel has no default', () => {
    expect(resolveVoice({ overrideVoice: 'cedar', channelDefaultVoice: null })).toBe('cedar');
  });
});

describe('TTS_VOICES', () => {
  it('DEFAULT_TTS_VOICE is itself a real, known voice key', () => {
    expect(TTS_VOICE_KEYS).toContain(DEFAULT_TTS_VOICE);
  });

  it('every voice has a non-empty human-readable label', () => {
    for (const key of TTS_VOICE_KEYS) {
      expect(TTS_VOICES[key].label.length).toBeGreaterThan(0);
    }
  });

  it('TTS_VOICE_KEYS matches TTS_VOICES exactly, for the API layer\'s z.enum validation', () => {
    expect(TTS_VOICE_KEYS.sort()).toEqual(Object.keys(TTS_VOICES).sort());
  });
});

describe('TTS model per voice', () => {
  it('routes every enabled catalog voice and default TTS to gpt-4o-mini-tts (tts-1-hd retired)', () => {
    expect(resolveMediaPurpose('tts').model).toBe(TTS_NEWER_MODEL);
    for (const v of TTS_VOICE_KEYS) {
      expect(resolveMediaPurpose('tts', v).model).toBe(TTS_NEWER_MODEL);
    }
    expect(resolveMediaPurpose('tts', 'ballad').model).toBe(TTS_NEWER_MODEL);
    expect(resolveMediaPurpose('tts', 'alloy').model).toBe(TTS_NEWER_MODEL);
  });

  it('retains tts-1-hd pricing for historical decoding while active model is within estimate', () => {
    const perMin = (m: string) => 155 * 6 * resolveTtsPricing(m).perCharacterUsd;
    expect(perMin('gpt-4o-mini-tts')).toBeCloseTo(0.015, 4);
    expect(perMin('gpt-4o-mini-tts')).toBeLessThanOrEqual(perMin('tts-1-hd'));
  });

  it('tracks transcription word-timestamp capabilities explicitly and routes away from retiring whisper-1', () => {
    expect(resolveMediaPurpose('transcription').model).toBe('gpt-transcribe');
    expect(resolveMediaPurpose('transcription', 'elevenlabs').model).toBe('scribe_v2');
    expect(resolveTranscriptionCapabilities('gpt-transcribe').supportsWordTimestamps).toBe(true);
    expect(resolveTranscriptionCapabilities('scribe_v2').supportsWordTimestamps).toBe(true);
    expect(resolveTranscriptionCapabilities('scribe_v1').supportsWordTimestamps).toBe(true);
    expect(resolveTranscriptionCapabilities('whisper-1').deprecated).toBe(true);
    expect(resolveTranscriptionCapabilities('gpt-4o-transcribe').supportsWordTimestamps).toBe(false);
    expect(resolveTranscriptionCapabilities('gpt-4o-mini-transcribe').supportsWordTimestamps).toBe(false);
  });

  it('rejects an unknown voice before any spend, accepts known and unset', () => {
    expect(() => assertSupportedVoice('ballad')).not.toThrow();
    expect(() => assertSupportedVoice(undefined)).not.toThrow();
    expect(() => assertSupportedVoice('robot')).toThrow(/not supported/);
  });

  it('distinguishes ElevenLabs Creator credit-equivalent rates from OpenAI PAYG cash rates', () => {
    expect(TTS_PRICING[TTS_NEWER_MODEL].billingBasis).toBe('payg_cash');
    expect(TTS_PRICING[ELEVENLABS_TTS_MODEL].billingBasis).toBe('subscription_credit_equivalent');
    expect(TTS_PRICING[ELEVENLABS_TTS_FLASH_MODEL].billingBasis).toBe('subscription_credit_equivalent');
    expect(TRANSCRIPTION_PRICING[OPENAI_TRANSCRIBE_MODEL].billingBasis).toBe('payg_cash');
    expect(TRANSCRIPTION_PRICING[ELEVENLABS_SCRIBE_MODEL].billingBasis).toBe('subscription_credit_equivalent');
    expect(SFX_PRICING[ELEVENLABS_SFX_MODEL].billingBasis).toBe('subscription_credit_equivalent');
  });
});
