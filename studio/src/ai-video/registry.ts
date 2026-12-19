import type { AiVideoModelKey, AiVideoProvider, VideoClipResolution } from './types';

export type VideoModelEntry = {
  key: AiVideoModelKey;
  provider: AiVideoProvider;
  model: string;
  label: string;
  /** Default silent per-second USD rate at the model's default resolution. */
  perSecondUsd: number;
  audioPerSecondUsd?: number;
  defaultResolution?: VideoClipResolution;
  resolutionRatesUsd?: Partial<Record<VideoClipResolution, { silent: number; audio: number }>>;
  minDurationSec: number;
  maxDurationSec: number;
  supportsImageToVideo: boolean;
};

// Verified against fal.ai published per-second rates & benchmark receipts (2026-12-19):
// - veo-lite: $0.03/s 720p silent ($0.05/s audio), $0.05/s 1080p silent ($0.08/s audio); matches B1 16s=$0.48 receipt
// - veo-fast: $0.10/s silent ($0.15/s audio) at 720p/1080p
// - kling-pro: $0.07/s silent ($0.14/s audio)
export const VIDEO_MODELS_REGISTRY: Record<AiVideoModelKey, VideoModelEntry> = {
  'kling-pro': {
    key: 'kling-pro',
    provider: 'fal',
    model: 'fal-ai/kling-video/v2.6/pro',
    label: 'Kling 2.6 Pro',
    perSecondUsd: 0.07,
    audioPerSecondUsd: 0.14,
    minDurationSec: 5,
    maxDurationSec: 10,
    supportsImageToVideo: true,
  },
  'veo-fast': {
    key: 'veo-fast',
    provider: 'fal',
    model: 'fal-ai/veo3.1/fast',
    label: 'Google Veo 3.1 Fast',
    perSecondUsd: 0.10,
    audioPerSecondUsd: 0.15,
    defaultResolution: '720p',
    resolutionRatesUsd: {
      '720p': { silent: 0.10, audio: 0.15 },
      '1080p': { silent: 0.10, audio: 0.15 },
    },
    minDurationSec: 4,
    maxDurationSec: 8,
    supportsImageToVideo: true,
  },
  'veo-lite': {
    key: 'veo-lite',
    provider: 'fal',
    model: 'fal-ai/veo3.1/lite',
    label: 'Google Veo 3.1 Lite',
    perSecondUsd: 0.03,
    audioPerSecondUsd: 0.05,
    defaultResolution: '720p',
    resolutionRatesUsd: {
      '720p': { silent: 0.03, audio: 0.05 },
      '1080p': { silent: 0.05, audio: 0.08 },
    },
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

export function resolveClipResolution(
  key: AiVideoModelKey,
  requested?: VideoClipResolution,
): VideoClipResolution | undefined {
  const entry = resolveVideoModel(key);
  if (!entry.defaultResolution) return undefined;
  return requested ?? entry.defaultResolution;
}

export function resolveVideoRatePerSecondUsd(
  key: AiVideoModelKey,
  options?: { resolution?: VideoClipResolution; audio?: boolean },
): number {
  const entry = resolveVideoModel(key);
  const audio = options?.audio ?? false;
  const resolution = resolveClipResolution(key, options?.resolution);
  if (resolution && entry.resolutionRatesUsd?.[resolution]) {
    const tier = entry.resolutionRatesUsd[resolution]!;
    return audio ? tier.audio : tier.silent;
  }
  return audio && entry.audioPerSecondUsd !== undefined
    ? entry.audioPerSecondUsd
    : entry.perSecondUsd;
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

export function estimateVideoClipCostUsd(
  key: AiVideoModelKey,
  durationSec: number,
  options?: { resolution?: VideoClipResolution; audio?: boolean },
): string {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error(`Invalid video clip durationSec: ${durationSec}`);
  }
  const rate = resolveVideoRatePerSecondUsd(key, options);
  return (rate * durationSec).toFixed(6);
}
