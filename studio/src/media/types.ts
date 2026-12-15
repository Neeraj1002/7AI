// This project's own media request/response types — never the underlying
// provider's. Mirrors studio/src/llm/types.ts's shape, per Week 3 Task 1's
// instruction to replicate that boundary pattern.

export const MEDIA_PURPOSES = ['tts', 'transcription', 'sfx'] as const;
export type MediaPurpose = (typeof MEDIA_PURPOSES)[number];

export const MEDIA_PROVIDERS = ['openai', 'elevenlabs'] as const;
export type MediaProvider = (typeof MEDIA_PROVIDERS)[number];

export type ElevenLabsVoiceSettings = {
  stability?: number;
  similarityBoost?: number;
  style?: number;
  useSpeakerBoost?: boolean;
  speed?: number;
};

export type VoiceConfig = {
  voice?: string; // a voice catalog id (media/voice-catalog.config.ts) or an ElevenLabs voice id
  // Sprint 5 Task 8 (R10 Part B): overrides the catalog voice's own direction (samples and previews).
  direction?: string;
  // Path B P2-T3: explicit provider/model/prosody controls.
  provider?: MediaProvider;
  model?: string;
  previousText?: string;
  nextText?: string;
  voiceSettings?: ElevenLabsVoiceSettings;
  seed?: number;
  allowFallbackToOpenAi?: boolean;
};

export type SynthesizeSpeechResult = {
  audioPath: string;
  characterCount: number;
  costUsd: string; // NUMERIC as string, matching UsageEvent.costUsd's DB representation
  // 'duration' = measured audio length x per-minute rate; 'characters' = per-character rate (the only
  // basis for tts-1-hd / elevenlabs, and the fallback when the audio could not be measured).
  costBasis?: 'duration' | 'characters';
  provider?: MediaProvider;
  model?: string;
};

export type TranscriptSegment = {
  text: string;
  startMs: number;
  endMs: number;
};

export type TranscribeResult = {
  segments: TranscriptSegment[];
  audioDurationSeconds: number;
  costUsd: string;
  provider?: MediaProvider;
  model?: string;
};

export type TranscribeOptions = {
  provider?: MediaProvider;
  model?: string;
  languageCode?: string;
  allowFallbackToOpenAi?: boolean;
};

export type SfxPromptKind =
  | 'chapter-slate'
  | 'card-tick'
  | 'reveal-swell'
  | 'mechanism'
  | 'ambient-transition';

export type SfxGenerateParams = {
  prompt: string;
  durationSeconds?: number;
  promptInfluence?: number;
  kind?: SfxPromptKind;
  provider?: MediaProvider;
  model?: string;
  cacheOnly?: boolean;
};

export type SfxGenerateResult = {
  audioPath: string;
  durationSeconds: number;
  costUsd: string;
  provider: MediaProvider | 'procedural';
  cached: boolean;
  contentHash: string;
  fallbackUsed?: boolean;
};
