import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../config/paths';

export const AI_VIDEO_CACHE_ROOT = path.resolve(DATA_DIR, 'ai-video-cache');

export function videoCacheDir(runId?: string): string {
  return runId ? path.join(AI_VIDEO_CACHE_ROOT, runId) : AI_VIDEO_CACHE_ROOT;
}

export async function fileSha256(filePath: string): Promise<string> {
  const bytes = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function videoCacheKey(params: {
  provider: string;
  model: string;
  mode: string;
  prompt: string;
  durationSec: number;
  aspectRatio: string;
  resolution?: string;
  audio: boolean;
  referenceImageSha256?: string;
  repairNonce?: string;
}): string {
  const parts = [
    params.provider,
    params.model,
    params.mode,
    params.prompt,
    String(params.durationSec),
    params.aspectRatio,
    String(params.audio),
  ];
  if (params.resolution) {
    parts.push(`res:${params.resolution}`);
  }
  if (params.referenceImageSha256) {
    parts.push(params.referenceImageSha256);
  }
  if (params.repairNonce) {
    parts.push(`repair:${params.repairNonce}`);
  }
  return crypto.createHash('sha256').update(parts.join('\u0000'), 'utf8').digest('hex');
}

export function videoCachePath(cacheDir: string, key: string): string {
  return path.join(cacheDir, `${key}.mp4`);
}

export async function cachedVideoExists(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).size > 0;
  } catch {
    return false;
  }
}
