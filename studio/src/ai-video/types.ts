export const AI_VIDEO_PROVIDERS = ['fal'] as const;
export type AiVideoProvider = (typeof AI_VIDEO_PROVIDERS)[number];

export const AI_VIDEO_MODEL_KEYS = ['kling-pro', 'veo-fast', 'veo-lite'] as const;
export type AiVideoModelKey = (typeof AI_VIDEO_MODEL_KEYS)[number];

export type VideoClipMode = 'text-to-video' | 'image-to-video';

export const AI_VIDEO_RESOLUTIONS = ['720p', '1080p'] as const;
export type VideoClipResolution = (typeof AI_VIDEO_RESOLUTIONS)[number];

export type VideoClipRequest = {
  prompt: string;
  mode: VideoClipMode;
  durationSec: number;
  aspectRatio?: '16:9' | '9:16';
  /** Defaults to '720p' on veo-lite / veo-fast unless explicitly overridden. */
  resolution?: VideoClipResolution;
  model?: AiVideoModelKey;
  /** Default false so generated B-roll stays silent under narration. */
  audio?: boolean;
  /** Required when mode === 'image-to-video'. */
  referenceImagePath?: string;
  cacheDir?: string;
  idempotencyKey?: string;
  /** Optional explicit cache-busting nonce used exclusively during surgical shot repair. */
  repairNonce?: string;
  signal?: AbortSignal;
};

export type VideoClipResult = {
  videoPath: string;
  provider: AiVideoProvider;
  model: string;
  modelKey: AiVideoModelKey;
  durationSec: number;
  resolution?: VideoClipResolution;
  audio: boolean;
  costUsd: string;
  cached: boolean;
  contentHash: string;
};
