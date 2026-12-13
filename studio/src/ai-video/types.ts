export const AI_VIDEO_PROVIDERS = ['fal'] as const;
export type AiVideoProvider = (typeof AI_VIDEO_PROVIDERS)[number];

export const AI_VIDEO_MODEL_KEYS = ['kling-pro', 'veo-fast', 'veo-lite'] as const;
export type AiVideoModelKey = (typeof AI_VIDEO_MODEL_KEYS)[number];

export type VideoClipMode = 'text-to-video' | 'image-to-video';

export type VideoClipRequest = {
  prompt: string;
  mode: VideoClipMode;
  durationSec: number;
  aspectRatio?: '16:9' | '9:16';
  model?: AiVideoModelKey;
  /** Default false so generated B-roll stays silent under narration. */
  audio?: boolean;
  /** Required when mode === 'image-to-video'. */
  referenceImagePath?: string;
  cacheDir?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
};

export type VideoClipResult = {
  videoPath: string;
  provider: AiVideoProvider;
  model: string;
  modelKey: AiVideoModelKey;
  durationSec: number;
  audio: boolean;
  costUsd: string;
  cached: boolean;
  contentHash: string;
};
