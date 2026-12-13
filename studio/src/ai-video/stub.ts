import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveVideoModel } from './registry';
import type { VideoClipRequest, VideoClipResult } from './types';

export function hashVideoClipRequest(req: VideoClipRequest): string {
  const entry = resolveVideoModel(req.model ?? 'veo-lite');
  const payload = JSON.stringify({
    provider: entry.provider,
    model: entry.model,
    mode: req.mode,
    prompt: req.prompt,
    durationSec: req.durationSec,
    aspectRatio: req.aspectRatio ?? '16:9',
    audio: req.audio ?? false,
    referenceImagePath: req.referenceImagePath ?? null,
  });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export async function generateStubVideoClip(req: VideoClipRequest): Promise<VideoClipResult> {
  const entry = resolveVideoModel(req.model ?? 'veo-lite');
  const contentHash = hashVideoClipRequest(req);
  const outDir = req.cacheDir ?? path.join(process.cwd(), 'data', 'stub-ai-video');
  await fs.mkdir(outDir, { recursive: true });
  const videoPath = path.join(outDir, `stub-${entry.key}-${contentHash.slice(0, 12)}.mp4`);
  try {
    await fs.access(videoPath);
  } catch {
    await fs.writeFile(videoPath, Buffer.from(`STUB_MP4:${entry.model}:${contentHash}`, 'utf8'));
  }
  return {
    videoPath,
    provider: entry.provider,
    model: entry.model,
    modelKey: entry.key,
    durationSec: req.durationSec,
    audio: req.audio ?? false,
    costUsd: '0.000000',
    cached: false,
    contentHash,
  };
}
