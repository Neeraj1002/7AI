import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../config/paths';
import type { VideoKind } from '../formats/manifest';

// Sprint 4 Task 9 (R5.4): a per-run disk cache of generated stills, keyed by a hash of
// (model, size, quality, final prompt text). A retry or a restart reads it and generates only
// the missing stills, so paid work is never paid for twice. Never shared across runs, and
// removed when the run reaches a terminal state.

const CACHE_ROOT = path.resolve(DATA_DIR, 'ai-visuals-cache');

export function stillsCacheDir(runId: string): string {
  return path.join(CACHE_ROOT, runId);
}

// P4-T4: a cross-run still cache shared by one channel (or the whole workspace when no channel is given).
// Content-addressed by the same key as the per-run cache, so a hit is the exact image the same model, size,
// quality, prompt and reference produced before: a retry, a re-plan with unchanged beats, or a recurring
// series frame costs $0.00. Never removed with a run (removeStillsCache leaves it alone).
const SHARED_CACHE_ROOT = path.resolve(DATA_DIR, 'ai-visuals-shared-cache');
const SAFE_SCOPE_RE = /[^a-zA-Z0-9_-]/g;

export function sharedStillsCacheDir(channelId?: string | null): string {
  const scope = channelId?.trim() ? channelId.trim().replace(SAFE_SCOPE_RE, '_') : 'workspace';
  return path.join(SHARED_CACHE_ROOT, scope);
}

// Copies a shared still into the per-run cache (so every later read in this run is a normal per-run hit).
// Returns true when the per-run file now exists.
export async function adoptSharedStill(sharedPath: string, runPath: string): Promise<boolean> {
  if (!(await cachedStillExists(sharedPath))) return false;
  try {
    await fs.mkdir(path.dirname(runPath), { recursive: true });
    await fs.copyFile(sharedPath, runPath);
    return cachedStillExists(runPath);
  } catch {
    return false;
  }
}

// Best-effort publish of a freshly paid still into the shared cache (atomic rename; never fails the run).
export async function publishSharedStill(runPath: string, sharedPath: string): Promise<void> {
  try {
    if (await cachedStillExists(sharedPath)) return;
    await fs.mkdir(path.dirname(sharedPath), { recursive: true });
    const tmp = `${sharedPath}.${process.pid}.${Date.now()}.partial`;
    await fs.copyFile(runPath, tmp);
    await fs.rename(tmp, sharedPath).catch(async () => {
      await fs.unlink(tmp).catch(() => undefined);
    });
  } catch {
    // A missing shared copy only costs a future cache miss.
  }
}

export async function fileSha256(filePath: string): Promise<string> {
  const bytes = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function stillCacheKey(params: {
  model: string;
  size: string;
  quality: string;
  prompt: string;
  referenceImageSha256?: string;
  repairNonce?: string;
}): string {
  const parts = [params.model, params.size, params.quality, params.prompt];
  if (params.referenceImageSha256) parts.push(params.referenceImageSha256);
  if (params.repairNonce) parts.push(`repair:${params.repairNonce}`);
  return crypto
    .createHash('sha256')
    .update(parts.join('\u0000'))
    .digest('hex');
}

export function stillCachePath(cacheDir: string, key: string): string {
  return path.join(cacheDir, `${key}.png`);
}

export async function cachedStillExists(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).size > 0;
  } catch {
    return false;
  }
}

export async function countCachedStills(runId: string): Promise<number> {
  const dir = stillsCacheDir(runId);
  try {
    const entries = await fs.readdir(dir);
    let count = 0;
    for (const entry of entries) {
      if (!entry.endsWith('.png')) continue;
      if (await cachedStillExists(path.join(dir, entry))) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}

export async function hasCachedNarration(runId: string, videoKind: VideoKind): Promise<boolean> {
  const dir = videoKind === 'long'
    ? path.join(DATA_DIR, 'videos', runId, 'work', 'narration')
    : path.join(DATA_DIR, 'videos', runId, 'narration');
  const ext = videoKind === 'long' ? '.json' : '.mp3';
  try {
    const entries = await fs.readdir(dir);
    for (const entry of entries) {
      if (!entry.endsWith(ext)) continue;
      if (await cachedStillExists(path.join(dir, entry))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

// Best-effort: a leftover folder is harmless disk, never a reason to fail a run.
export async function removeStillsCache(runId: string): Promise<void> {
  try {
    await fs.rm(stillsCacheDir(runId), { recursive: true, force: true });
  } catch (error) {
    console.error(`[ai-visuals] could not remove the stills cache for run ${runId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Everything a long-form run keeps only to be resumable: the stills cache above plus its narration
// chunks, chapter segments and mixed audio. The finished videos in data/videos/<runId> stay.
export async function removeRunWorkFiles(runId: string): Promise<void> {
  await removeStillsCache(runId);
  try {
    await fs.rm(path.join(DATA_DIR, 'videos', runId, 'work'), { recursive: true, force: true });
  } catch (error) {
    console.error(`[ai-visuals] could not remove the work files for run ${runId}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
