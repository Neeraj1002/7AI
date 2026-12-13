import { env } from '../config/env';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { resolveClipResolution } from './registry';
import { generateVideoClipViaProvider, type FalQueueClientOptions } from './client';
import { generateStubVideoClip } from './stub';
import type { VideoClipRequest, VideoClipResult } from './types';

export * from './types';
export * from './registry';
export * from './stub';
export * from './cache';

export function assertAiVideoApiKey(): string {
  const key = env.FAL_KEY?.trim();
  if (!key) {
    throw new NonTransientStageError(
      'FAL_KEY is not configured. Set it in studio/.env.local (or .env in production) or enable AI_VIDEO_STUB=1.',
      undefined,
      { provider: 'fal', recoveryKind: 'missing_credential' },
    );
  }
  return key;
}

export async function generateVideoClip(
  req: VideoClipRequest,
  options?: { stub?: boolean; clientOptions?: FalQueueClientOptions },
): Promise<VideoClipResult> {
  if (req.mode === 'image-to-video' && !req.referenceImagePath) {
    throw new NonTransientStageError('image-to-video mode requires referenceImagePath');
  }
  const modelKey = req.model ?? 'veo-lite';
  const resolution = resolveClipResolution(modelKey, req.resolution);
  const normalized: VideoClipRequest = {
    ...req,
    model: modelKey,
    ...(resolution && { resolution }),
    audio: req.audio ?? false,
    aspectRatio: req.aspectRatio ?? '16:9',
  };
  if (options?.stub || env.AI_VIDEO_STUB === '1') {
    return generateStubVideoClip(normalized);
  }
  return generateVideoClipViaProvider(normalized, options?.clientOptions);
}
