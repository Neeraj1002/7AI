import { env } from '../config/env';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { resolveVideoModel } from './registry';
import { generateStubVideoClip } from './stub';
import type { VideoClipRequest, VideoClipResult } from './types';

export * from './types';
export * from './registry';
export * from './stub';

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
  options?: { stub?: boolean },
): Promise<VideoClipResult> {
  if (req.mode === 'image-to-video' && !req.referenceImagePath) {
    throw new NonTransientStageError('image-to-video mode requires referenceImagePath');
  }
  const normalized: VideoClipRequest = {
    ...req,
    audio: req.audio ?? false,
    aspectRatio: req.aspectRatio ?? '16:9',
  };
  if (options?.stub || env.AI_VIDEO_STUB === '1') {
    return generateStubVideoClip(normalized);
  }
  assertAiVideoApiKey();
  const entry = resolveVideoModel(normalized.model ?? 'veo-lite');
  throw new NonTransientStageError(
    `Live fal.ai client for ${entry.model} is scheduled for P2-T2; use AI_VIDEO_STUB=1 or { stub: true } until P2-T2 lands.`,
  );
}
