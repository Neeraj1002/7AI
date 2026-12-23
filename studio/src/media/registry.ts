import type { MediaProvider, MediaPurpose, TtsModelTier } from './types';
import { VOICE_CATALOG, type VoiceCatalogEntry } from './voice-catalog.config';

export type RegistryEntry = {
  provider: MediaProvider;
  model: string;
};

// tts-1-hd is retired from active routing (OpenAI shutdown 2027-01-06); all enabled
// OpenAI voices route through gpt-4o-mini-tts, which also supports spoken delivery instructions.
export const TTS_NEWER_MODEL = 'gpt-4o-mini-tts';
export const ELEVENLABS_TTS_MODEL = 'eleven_multilingual_v2';
export const ELEVENLABS_TTS_FLASH_MODEL = 'eleven_flash_v2_5';
export const ELEVENLABS_SCRIBE_MODEL = 'scribe_v2';
export const ELEVENLABS_SFX_MODEL = 'eleven_text_to_sound_v2';
export const OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe';
export const WHISPER_RETIREMENT_DATE = '2027-02-26';

const NEWER_VOICES: ReadonlySet<string> = new Set(['ballad', 'verse', 'marin', 'cedar']);

export type ElevenLabsVoicePreset = {
  id: string;
  providerVoiceId: string;
  label: string;
  gender: 'male' | 'female' | 'neutral';
  toneTags: string[];
};

// Curated ElevenLabs voices for documentary/explainer narration.
// Any explicit `el:<voiceId>` or raw 16-36 char ElevenLabs voice ID also passes through directly.
export const ELEVENLABS_VOICE_CATALOG: ElevenLabsVoicePreset[] = [
  { id: 'el-brian', providerVoiceId: 'nPczCjzI2devNBz1zQrb', label: 'Brian (Deep Documentary)', gender: 'male', toneTags: ['grounded', 'deep', 'documentary'] },
  { id: 'el-george', providerVoiceId: 'JBFqnCBsd6RMkjVDRZzb', label: 'George (Warm Narrator)', gender: 'male', toneTags: ['warm', 'measured', 'storyteller'] },
  { id: 'el-daniel', providerVoiceId: 'onwK4e9ZLuTAKqWW03F9', label: 'Daniel (Authoritative Clear)', gender: 'male', toneTags: ['clear', 'authoritative'] },
  { id: 'el-chris', providerVoiceId: 'iP95p4xoKVk53GoZ742B', label: 'Chris (Conversational Explainer)', gender: 'male', toneTags: ['approachable', 'clear'] },
  { id: 'el-alice', providerVoiceId: 'Xb7hH8MSUJpSbSDYk0k2', label: 'Alice (Crisp Analytical)', gender: 'female', toneTags: ['clear', 'measured'] },
  { id: 'el-rachel', providerVoiceId: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel (Calm Documentary)', gender: 'female', toneTags: ['calm', 'steady'] },
];

const ELEVENLABS_PRESET_MAP = new Map(ELEVENLABS_VOICE_CATALOG.map((v) => [v.id, v]));

// Maps existing OpenAI catalog voice ids to acoustically compatible ElevenLabs documentary voices
// when a profile (like NORTH_STAR.md's defaultVoice: "cedar") runs with provider: 'elevenlabs'.
const OPENAI_TO_ELEVENLABS_VOICE_MAP: Record<string, string> = {
  cedar: 'nPczCjzI2devNBz1zQrb', // Brian
  onyx: 'onwK4e9ZLuTAKqWW03F9', // Daniel
  echo: 'JBFqnCBsd6RMkjVDRZzb', // George
  ash: 'iP95p4xoKVk53GoZ742B', // Chris
  ballad: 'JBFqnCBsd6RMkjVDRZzb',
  'ballad-documentary': 'JBFqnCBsd6RMkjVDRZzb',
  verse: 'iP95p4xoKVk53GoZ742B',
  fable: 'JBFqnCBsd6RMkjVDRZzb',
  alloy: 'onwK4e9ZLuTAKqWW03F9',
  sage: 'Xb7hH8MSUJpSbSDYk0k2', // Alice
  marin: '21m00Tcm4TlvDq8ikWAM', // Rachel
  'marin-documentary': '21m00Tcm4TlvDq8ikWAM',
  coral: 'Xb7hH8MSUJpSbSDYk0k2',
  nova: 'Xb7hH8MSUJpSbSDYk0k2',
  shimmer: '21m00Tcm4TlvDq8ikWAM',
};

export const DEFAULT_ELEVENLABS_VOICE_ID = 'nPczCjzI2devNBz1zQrb';

// P4-T4: one owner for "which ElevenLabs model does a tier speak with". Unset -> multilingual (unchanged default).
export const ELEVENLABS_TTS_MODEL_BY_TIER: Record<TtsModelTier, string> = {
  multilingual: ELEVENLABS_TTS_MODEL,
  flash: ELEVENLABS_TTS_FLASH_MODEL,
};

export function resolveElevenLabsTtsModel(tier?: TtsModelTier | null): string {
  return ELEVENLABS_TTS_MODEL_BY_TIER[tier ?? 'multilingual'] ?? ELEVENLABS_TTS_MODEL;
}

// P4-T4: an ElevenLabs catalog voice chosen in the app must still speak when a run falls back to OpenAI
// (no ELEVENLABS_API_KEY, or an explicit OpenAI fallback). The inverse of OPENAI_TO_ELEVENLABS_VOICE_MAP's
// primary pairings above, so a voice keeps its register (deep male -> deep male, calm female -> calm female).
const ELEVENLABS_PRESET_TO_OPENAI_VOICE: Record<string, string> = {
  'el-brian': 'cedar',
  'el-george': 'ballad',
  'el-daniel': 'onyx',
  'el-chris': 'ash',
  'el-alice': 'sage',
  'el-rachel': 'marin',
};

export function openAiVoiceForElevenLabsPreset(voice: string | null | undefined): string | undefined {
  return voice ? ELEVENLABS_PRESET_TO_OPENAI_VOICE[voice] : undefined;
}

export function isRawElevenLabsVoiceId(voice: string | null | undefined): boolean {
  if (!voice) return false;
  if (voice.startsWith('el:')) return voice.slice(3).trim().length >= 8;
  if (ELEVENLABS_PRESET_MAP.has(voice)) return true;
  if (ELEVENLABS_VOICE_CATALOG.some((v) => v.providerVoiceId === voice)) return true;
  return /^[a-zA-Z0-9]{18,32}$/.test(voice);
}

export function resolveElevenLabsVoiceId(voice: string | null | undefined): string {
  if (!voice) return DEFAULT_ELEVENLABS_VOICE_ID;
  if (voice.startsWith('el:')) {
    const raw = voice.slice(3).trim();
    return raw || DEFAULT_ELEVENLABS_VOICE_ID;
  }
  const preset = ELEVENLABS_PRESET_MAP.get(voice);
  if (preset) return preset.providerVoiceId;
  if (ELEVENLABS_VOICE_CATALOG.some((v) => v.providerVoiceId === voice)) return voice;
  if (/^[a-zA-Z0-9]{18,32}$/.test(voice)) return voice;
  return OPENAI_TO_ELEVENLABS_VOICE_MAP[voice] ?? DEFAULT_ELEVENLABS_VOICE_ID;
}

// Purpose -> provider+model, mirroring studio/src/llm/registry.ts's shape.
// `transcription` migrated off retiring `whisper-1` (2027-02-26) onto `gpt-transcribe`
// for default OpenAI routing and `scribe_v2` when ElevenLabs is selected.
export const MEDIA_REGISTRY: Record<MediaPurpose, RegistryEntry> = {
  tts: { provider: 'openai', model: TTS_NEWER_MODEL },
  transcription: { provider: 'openai', model: OPENAI_TRANSCRIBE_MODEL },
  sfx: { provider: 'elevenlabs', model: ELEVENLABS_SFX_MODEL },
};

export type TranscriptionCapabilities = {
  supportsWordTimestamps: boolean;
  responseFormat: 'verbose_json' | 'json';
  provider: MediaProvider;
  deprecated?: boolean;
  retirementDate?: string;
  notes: string;
};

export const TRANSCRIPTION_CAPABILITIES: Record<string, TranscriptionCapabilities> = {
  scribe_v2: {
    supportsWordTimestamps: true,
    responseFormat: 'verbose_json',
    provider: 'elevenlabs',
    notes: 'ElevenLabs Scribe v2 batch STT with word-level timestamps (timestamps_granularity=word).',
  },
  scribe_v1: {
    supportsWordTimestamps: true,
    responseFormat: 'verbose_json',
    provider: 'elevenlabs',
    notes: 'ElevenLabs Scribe v1 batch STT with word-level timestamps (timestamps_granularity=word).',
  },
  scribe_v3: {
    supportsWordTimestamps: true,
    responseFormat: 'verbose_json',
    provider: 'elevenlabs',
    notes: 'ElevenLabs Scribe v3 batch STT with word-level timestamps (timestamps_granularity=word).',
  },
  'gpt-transcribe': {
    supportsWordTimestamps: true,
    responseFormat: 'verbose_json',
    provider: 'openai',
    notes: 'OpenAI gpt-transcribe in openai@7.10.0 supports verbose_json with timestamp_granularities: [word], replacing retiring whisper-1.',
  },
  'whisper-1': {
    supportsWordTimestamps: true,
    responseFormat: 'verbose_json',
    provider: 'openai',
    deprecated: true,
    retirementDate: WHISPER_RETIREMENT_DATE,
    notes: `DEPRECATED (OpenAI shutdown ${WHISPER_RETIREMENT_DATE}). Removed from active MEDIA_REGISTRY; migrate to scribe_v2 or gpt-transcribe.`,
  },
  'gpt-4o-transcribe': {
    supportsWordTimestamps: false,
    responseFormat: 'json',
    provider: 'openai',
    notes: 'Installed OpenAI SDK supports json only; lacks verbose_json word timestamps required by captions-ass and scene-alignment.',
  },
  'gpt-4o-mini-transcribe': {
    supportsWordTimestamps: false,
    responseFormat: 'json',
    provider: 'openai',
    notes: 'Installed OpenAI SDK supports json only; lacks verbose_json word timestamps required by captions-ass and scene-alignment.',
  },
};

export function resolveTranscriptionCapabilities(model: string): TranscriptionCapabilities {
  return (
    TRANSCRIPTION_CAPABILITIES[model] ?? {
      supportsWordTimestamps: false,
      responseFormat: 'json',
      provider: 'openai',
      notes: `Unverified transcription model '${model}'.`,
    }
  );
}

// Pass the voice (or provider hint) to resolve provider + model.
export function resolveMediaPurpose(
  purpose: MediaPurpose,
  voiceOrProvider?: string | null,
  explicitProvider?: MediaProvider,
  ttsModelTier?: TtsModelTier | null,
): RegistryEntry {
  if (purpose === 'tts') {
    if (explicitProvider === 'elevenlabs' || (explicitProvider === undefined && isRawElevenLabsVoiceId(voiceOrProvider))) {
      return { provider: 'elevenlabs', model: resolveElevenLabsTtsModel(ttsModelTier) };
    }
    if (voiceOrProvider && NEWER_VOICES.has(providerVoiceFor(voiceOrProvider))) {
      return { provider: 'openai', model: TTS_NEWER_MODEL };
    }
    return MEDIA_REGISTRY.tts;
  }

  if (purpose === 'transcription') {
    if (
      explicitProvider === 'elevenlabs' ||
      voiceOrProvider === 'elevenlabs' ||
      isRawElevenLabsVoiceId(voiceOrProvider)
    ) {
      return { provider: 'elevenlabs', model: ELEVENLABS_SCRIBE_MODEL };
    }
    return MEDIA_REGISTRY.transcription;
  }

  return MEDIA_REGISTRY[purpose];
}

// Fail before any spend: an unknown voice would only be rejected by the provider after the script,
// stills and earlier chunks were already paid for.
export function assertSupportedVoice(voice: string | null | undefined): void {
  if (!voice) return;
  if (voice in TTS_VOICES || isRawElevenLabsVoiceId(voice)) return;
  throw new Error(`Voice '${voice}' is not supported. Choose one of: ${Object.keys(TTS_VOICES).join(', ')}.`);
}

// Sprint 5 Task 8 (R10 Part B): the choosable voices come from the catalog (voice-catalog.config.ts), built and
// validated here. Which model speaks a voice is NOT stored in the catalog: it is PR #104's mapping above
// (resolveMediaPurpose), applied to the entry's provider voice, so there is one source for it. The 13 voices of
// Sprint 2 Task 1 (D1) are the first catalog entries and keep their ids, so every stored setting still resolves.
export type TtsVoiceEntry = {
  label: string;
  model: string;
  providerVoiceId: string;
  defaultDirection: string | null;
  toneTags: string[];
  licenceNote: string;
  previews: { sad: string; hopeful: string } | null;
};

// The voices OpenAI offers (the nine tts-1-hd accepts plus the four newer ones). A catalog entry must name one.
const OPENAI_PROVIDER_VOICES: ReadonlySet<string> = new Set([
  'alloy', 'ash', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer', ...NEWER_VOICES,
]);

// Pure and exported for tests. Throws on a duplicate id or an ENABLED entry that names a voice the provider does
// not offer, or that carries a direction its model does not take. Disabled entries are not offered.
export function buildVoiceTable(catalog: VoiceCatalogEntry[]): Record<string, TtsVoiceEntry> {
  const table: Record<string, TtsVoiceEntry> = {};
  const seen = new Set<string>();
  for (const entry of catalog) {
    if (seen.has(entry.id)) throw new Error(`Voice catalog: duplicate id '${entry.id}'`);
    seen.add(entry.id);
    if (!entry.enabled) continue;
    if (!OPENAI_PROVIDER_VOICES.has(entry.providerVoiceId)) {
      throw new Error(`Voice catalog: '${entry.id}' is enabled but OpenAI has no voice '${entry.providerVoiceId}'`);
    }
    const model = NEWER_VOICES.has(entry.providerVoiceId) ? TTS_NEWER_MODEL : MEDIA_REGISTRY.tts.model;
    if (entry.defaultDirection && model !== TTS_NEWER_MODEL) {
      throw new Error(`Voice catalog: '${entry.id}' has a direction but ${model} does not take one`);
    }
    table[entry.id] = {
      label: entry.displayName,
      model,
      providerVoiceId: entry.providerVoiceId,
      defaultDirection: entry.defaultDirection,
      toneTags: entry.toneTags,
      licenceNote: entry.licenceNote,
      previews: entry.previews,
    };
  }
  return table;
}

export const TTS_VOICES: Record<string, TtsVoiceEntry> = buildVoiceTable(VOICE_CATALOG);
export type TtsVoice = string;
// Zod's z.enum needs a non-empty tuple, not a plain string[]; derived once here so the API layer never
// hand-maintains its own copy.
export const TTS_VOICE_KEYS = Object.keys(TTS_VOICES) as [TtsVoice, ...TtsVoice[]];

// P4-T4 (r2): every voice id a channel or run may store — the OpenAI catalog ids (unchanged, so every stored
// setting still validates) plus the curated ElevenLabs presets (`el-*`). Which ones the app OFFERS depends on
// whether the server has an ElevenLabs key (options.list); which ones the API ACCEPTS is this full list.
export const SELECTABLE_VOICE_KEYS = [
  ...TTS_VOICE_KEYS,
  ...ELEVENLABS_VOICE_CATALOG.map((v) => v.id).filter((id) => !(id in TTS_VOICES)),
] as [TtsVoice, ...TtsVoice[]];

export const DEFAULT_TTS_VOICE: TtsVoice = 'alloy';

// The spoken-style direction a catalog voice is sent with, or null (only the newer model takes one).
export function voiceDirection(voice: string | null | undefined): string | null {
  const id = voice ? (TTS_VOICES[voice] ? voice : openAiVoiceForElevenLabsPreset(voice)) : undefined;
  return (id && TTS_VOICES[id]?.defaultDirection) || null;
}

// What the provider is asked to speak for a catalog id (an unknown id passes through unchanged; an `el-*`
// preset speaking through OpenAI uses its paired OpenAI voice).
export function providerVoiceFor(voice: string): string;
export function providerVoiceFor(voice: string | null | undefined): string | undefined;
export function providerVoiceFor(voice: string | null | undefined): string | undefined {
  if (!voice) return undefined;
  const direct = TTS_VOICES[voice]?.providerVoiceId;
  if (direct) return direct;
  const paired = openAiVoiceForElevenLabsPreset(voice);
  return paired ? (TTS_VOICES[paired]?.providerVoiceId ?? paired) : voice;
}

export function resolveVoice(params: { overrideVoice?: string | null; channelDefaultVoice?: string | null }): string {
  return params.overrideVoice ?? params.channelDefaultVoice ?? DEFAULT_TTS_VOICE;
}

export type BillingBasis = 'payg_cash' | 'subscription_credit_equivalent';

export type TtsPricingEntry = { perCharacterUsd: number; perMinuteUsd?: number; billingBasis?: BillingBasis };
export type TranscriptionPricingEntry = { perSecondUsd: number; billingBasis?: BillingBasis };
export type SfxPricingEntry = { perSecondUsd: number; billingBasis?: BillingBasis };

// Note on ElevenLabs billingBasis:
// ElevenLabs entries below reflect Creator subscription ($22/mo for 121k credits ~= $0.1818/1k credits)
// credit-equivalent USD ($0.18/1k chars multilingual v2, $0.09/1k flash/turbo, $0.22/hr Scribe, $0.12/min SFX)
// so budget caps conservatively track credit burn rather than under-counting against standalone PAYG rates
// (standalone API PAYG cash rates are ~$0.08/1k multilingual v2 and ~$0.04/1k flash v2.5).
export const TTS_PRICING: Record<string, TtsPricingEntry> = {
  // Retired from active routing in Sprint 6 Task 9 (OpenAI shutdown 2027-01-06);
  // retained for historical usage decoding and test backward compatibility.
  'tts-1-hd': { perCharacterUsd: 30 / 1_000_000, billingBasis: 'payg_cash' },
  [TTS_NEWER_MODEL]: { perCharacterUsd: 0.015 / (155 * 6), perMinuteUsd: 0.015, billingBasis: 'payg_cash' },
  // ElevenLabs Creator credit-equivalent (~$0.18/1k chars multilingual v2, ~$0.09/1k chars flash/turbo).
  [ELEVENLABS_TTS_MODEL]: { perCharacterUsd: 0.18 / 1_000, billingBasis: 'subscription_credit_equivalent' },
  [ELEVENLABS_TTS_FLASH_MODEL]: { perCharacterUsd: 0.09 / 1_000, billingBasis: 'subscription_credit_equivalent' },
  'eleven_turbo_v2_5': { perCharacterUsd: 0.09 / 1_000, billingBasis: 'subscription_credit_equivalent' },
};

export const TRANSCRIPTION_PRICING: Record<string, TranscriptionPricingEntry> = {
  'whisper-1': { perSecondUsd: 0.006 / 60, billingBasis: 'payg_cash' },
  [OPENAI_TRANSCRIBE_MODEL]: { perSecondUsd: 0.0045 / 60, billingBasis: 'payg_cash' },
  // ElevenLabs Scribe Creator credit-equivalent (~$0.22/hr).
  [ELEVENLABS_SCRIBE_MODEL]: { perSecondUsd: 0.22 / 3_600, billingBasis: 'subscription_credit_equivalent' },
  scribe_v1: { perSecondUsd: 0.22 / 3_600, billingBasis: 'subscription_credit_equivalent' },
  scribe_v3: { perSecondUsd: 0.22 / 3_600, billingBasis: 'subscription_credit_equivalent' },
};

export const SFX_PRICING: Record<string, SfxPricingEntry> = {
  // ElevenLabs SFX Creator credit-equivalent (~$0.12/audio min).
  [ELEVENLABS_SFX_MODEL]: { perSecondUsd: 0.12 / 60, billingBasis: 'subscription_credit_equivalent' },
  eleven_text_to_sound_v3: { perSecondUsd: 0.12 / 60, billingBasis: 'subscription_credit_equivalent' },
};

export function resolveTtsPricing(model: string): TtsPricingEntry {
  const entry = TTS_PRICING[model];
  if (!entry) {
    throw new Error(`No TTS pricing entry for model '${model}' — add one to registry.ts's TTS_PRICING.`);
  }
  return entry;
}

export function resolveTranscriptionPricing(model: string): TranscriptionPricingEntry {
  const entry = TRANSCRIPTION_PRICING[model];
  if (!entry) {
    throw new Error(
      `No transcription pricing entry for model '${model}' — add one to registry.ts's TRANSCRIPTION_PRICING.`,
    );
  }
  return entry;
}

export function resolveSfxPricing(model: string): SfxPricingEntry {
  const entry = SFX_PRICING[model];
  if (!entry) {
    throw new Error(`No SFX pricing entry for model '${model}' — add one to registry.ts's SFX_PRICING.`);
  }
  return entry;
}
