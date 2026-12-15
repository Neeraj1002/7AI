import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../config/env';
import { resolveClipResolution, resolveVideoModel } from './registry';
import type { VideoClipRequest, VideoClipResult } from './types';

const execFileAsync = promisify(execFile);

export function hashVideoClipRequest(req: VideoClipRequest): string {
  const entry = resolveVideoModel(req.model ?? 'veo-lite');
  const resolution = resolveClipResolution(entry.key, req.resolution);
  const payload = JSON.stringify({
    provider: entry.provider,
    model: entry.model,
    mode: req.mode,
    prompt: req.prompt,
    durationSec: req.durationSec,
    aspectRatio: req.aspectRatio ?? '16:9',
    ...(resolution && { resolution }),
    audio: req.audio ?? false,
    referenceImagePath: req.referenceImagePath ?? null,
    ...(req.repairNonce && { repairNonce: req.repairNonce }),
  });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export async function generateStubVideoClip(req: VideoClipRequest): Promise<VideoClipResult> {
  const entry = resolveVideoModel(req.model ?? 'veo-lite');
  const contentHash = hashVideoClipRequest(req);
  const outDir = req.cacheDir ?? path.join(process.cwd(), 'data', 'stub-ai-video');
  await fs.mkdir(outDir, { recursive: true });
  const videoPath = path.join(outDir, `stub-${entry.key}-${contentHash.slice(0, 12)}.mp4`);
  let cached = false;
  try {
    const stat = await fs.stat(videoPath);
    if (stat.size > 0) {
      cached = true;
    }
  } catch {
    cached = false;
  }

  if (!cached) {
    const resolution = resolveClipResolution(entry.key, req.resolution);
    const isPortrait = (req.aspectRatio ?? '16:9') === '9:16';
    const size =
      resolution === '1080p'
        ? isPortrait
          ? '1080x1920'
          : '1920x1080'
        : isPortrait
          ? '720x1280'
          : '1280x720';
    const duration = Math.max(1, Math.min(10, req.durationSec || 4));
    try {
      await execFileAsync(env.FFMPEG_PATH, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        `testsrc2=size=${size}:rate=24:duration=${duration}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        '-an',
        videoPath,
      ]);
    } catch {
      await fs.writeFile(videoPath, Buffer.from(`STUB_MP4:${entry.model}:${contentHash}`, 'utf8'));
    }
  }

  const resolution = resolveClipResolution(entry.key, req.resolution);
  return {
    videoPath,
    provider: entry.provider,
    model: entry.model,
    modelKey: entry.key,
    durationSec: req.durationSec,
    ...(resolution && { resolution }),
    audio: req.audio ?? false,
    costUsd: '0.000000',
    cached,
    contentHash,
  };
}
