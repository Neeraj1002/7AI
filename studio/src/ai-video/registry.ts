import type { AiVideoModelKey, AiVideoProvider } from './types';

export type VideoModelEntry = {
  key: AiVideoModelKey;
  provider: AiVideoProvider;
  model: string;
  label: string;
  perSecondUsd: number;
  minDurationSec: number;
  maxDurationSec: number;
  supportsImageToVideo: boolean;
};

export const VIDEO_MODELS_REGISTRY: Record<AiVideoModelKey, VideoModelEntry> = {
  'kling-pro': {
    key: 'kling-pro',
    provider: 'fal',
    model: 'fal-ai/kling-video/v2.6/pro',
    label: 'Kling 2.6 Pro',
    perSecondUsd: 0.09,
    minDurationSec: 5,
    maxDurationSec: 10,
    supportsImageToVideo: true,
  },
  'veo-fast': {
    key: 'veo-fast',
    provider: 'fal',
    model: 'fal-ai/veo3.1/fast',
    label: 'Google Veo 3.1 Fast',
    perSecondUsd: 0.15,
    minDurationSec: 4,
    maxDurationSec: 8,
    supportsImageToVideo: true,
  },
  'veo-lite': {
    key: 'veo-lite',
    provider: 'fal',
    model: 'fal-ai/veo3.1/lite',
    label: 'Google Veo 3.1 Lite',
    perSecondUsd: 0.07,
    minDurationSec: 4,
    maxDurationSec: 8,
    supportsImageToVideo: true,
  },
};

export function resolveVideoModel(key: AiVideoModelKey = 'veo-lite'): VideoModelEntry {
  const entry = VIDEO_MODELS_REGISTRY[key];
  if (!entry) {
    throw new Error(`Unknown ai-video model key '${String(key)}'.`);
  }
  return entry;
}

export function snapDurationForModel(modelKey: AiVideoModelKey, requestedSec: number): number {
  const safe = Number.isFinite(requestedSec) && requestedSec > 0 ? requestedSec : 4;
  if (modelKey === 'kling-pro') {
    return safe <= 7 ? 5 : 10;
  }
  if (safe <= 5) return 4;
  if (safe <= 7) return 6;
  return 8;
}

export function estimateVideoClipCostUsd(key: AiVideoModelKey, durationSec: number): string {
  const entry = resolveVideoModel(key);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error(`Invalid video clip durationSec: ${durationSec}`);
  }
  return (entry.perSecondUsd * durationSec).toFixed(6);
}
