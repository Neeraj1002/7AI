import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const imagesGenerateMock = vi.fn();

vi.mock('openai', () => {
  class MockAPIError extends Error {}
  class MockOpenAI {
    images = { generate: imagesGenerateMock };
  }
  return { default: Object.assign(MockOpenAI, { APIError: MockAPIError }) };
});

import { generateStillsViaProvider } from './client';
import { stillCacheKey } from './cache';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { STILL_SIZE_LANDSCAPE, STILL_SIZE_PORTRAIT } from './sizes';

describe('stills disk cache (Sprint 4 Task 9, R5.4)', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'stills-cache-'));
    imagesGenerateMock.mockReset();
    imagesGenerateMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('png').toString('base64') }] });
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('a miss generates, writes the cache file, and reports the spend per still', async () => {
    const paid: number[] = [];
    const res = await generateStillsViaProvider({
      scenePrompts: ['a', 'b'],
      model: 'gpt-image-1.5',
      size: STILL_SIZE_LANDSCAPE,
      cacheDir: dir,
      onStillGenerated: ({ index, costUsd }) => {
        paid.push(index, costUsd);
      },
    });
    expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
    expect(imagesGenerateMock).toHaveBeenCalledWith(expect.objectContaining({ size: '1536x1024' }));
    expect(paid).toEqual([0, 0.013, 1, 0.013]);
    expect((await fs.readdir(dir)).length).toBe(2);
    expect(res.cachedCount).toBe(0);
    expect(Number(res.costUsd)).toBeCloseTo(0.026, 6);
  });

  it('a second call (a retry or a restart) reads the cache and pays for nothing', async () => {
    const args = { scenePrompts: ['a', 'b'], model: 'gpt-image-1.5', size: STILL_SIZE_LANDSCAPE, cacheDir: dir } as const;
    const first = await generateStillsViaProvider({ ...args, scenePrompts: [...args.scenePrompts] });
    imagesGenerateMock.mockClear();
    const onPaid = vi.fn();
    const second = await generateStillsViaProvider({ ...args, scenePrompts: [...args.scenePrompts], onStillGenerated: onPaid });
    expect(imagesGenerateMock).not.toHaveBeenCalled();
    expect(onPaid).not.toHaveBeenCalled();
    expect(second.cachedCount).toBe(2);
    expect(second.costUsd).toBe('0.000000');
    expect(second.imagePaths).toEqual(first.imagePaths);
  });

  it('after a crash mid-way only the missing stills are generated', async () => {
    let calls = 0;
    imagesGenerateMock.mockImplementation(async () => {
      calls += 1;
      if (calls === 3) throw new Error('process died');
      return { data: [{ b64_json: Buffer.from('png').toString('base64') }] };
    });
    const prompts = ['a', 'b', 'c', 'd'];
    await expect(
      generateStillsViaProvider({ scenePrompts: prompts, model: 'gpt-image-1.5', size: STILL_SIZE_LANDSCAPE, cacheDir: dir }),
    ).rejects.toThrow();
    imagesGenerateMock.mockReset();
    imagesGenerateMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('png').toString('base64') }] });
    const res = await generateStillsViaProvider({ scenePrompts: prompts, model: 'gpt-image-1.5', size: STILL_SIZE_LANDSCAPE, cacheDir: dir });
    expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
    expect(res.cachedCount).toBe(2);
    expect(res.imagePaths).toHaveLength(4);
  });

  it('a spend-limit stop in onStillGenerated keeps the still just paid for', async () => {
    await expect(
      generateStillsViaProvider({
        scenePrompts: ['a', 'b', 'c'],
        model: 'gpt-image-1.5',
        size: STILL_SIZE_LANDSCAPE,
        cacheDir: dir,
        onStillGenerated: ({ index }) => {
          if (index === 1) throw new NonTransientStageError('limit');
        },
      }),
    ).rejects.toThrow('limit');
    expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
    expect((await fs.readdir(dir)).length).toBe(2);
  });

  it('the key changes with model, size, quality, prompt and referenceImageSha256', () => {
    const base = { model: 'm', size: STILL_SIZE_LANDSCAPE, quality: 'low', prompt: 'p' };
    const keys = new Set([
      stillCacheKey(base),
      stillCacheKey({ ...base, model: 'm2' }),
      stillCacheKey({ ...base, size: STILL_SIZE_PORTRAIT }),
      stillCacheKey({ ...base, quality: 'medium' }),
      stillCacheKey({ ...base, quality: 'high' }),
      stillCacheKey({ ...base, prompt: 'q' }),
      stillCacheKey({ ...base, referenceImageSha256: 'abc123' }),
      stillCacheKey({ ...base, referenceImageSha256: 'def456' }),
    ]);
    expect(keys.size).toBe(8);
  });

  it('caches per-scene low vs medium quality separately under cacheDir', async () => {
    imagesGenerateMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('png').toString('base64') }] });
    await generateStillsViaProvider({
      scenePrompts: ['a', 'b'],
      model: 'gpt-image-1.5',
      size: STILL_SIZE_LANDSCAPE,
      perSceneQuality: ['medium', 'low'],
      cacheDir: dir,
    });
    expect(imagesGenerateMock).toHaveBeenCalledTimes(2);

    // Same prompt with different quality misses cache; unchanged quality hits cache
    const res = await generateStillsViaProvider({
      scenePrompts: ['a', 'b'],
      model: 'gpt-image-1.5',
      size: STILL_SIZE_LANDSCAPE,
      perSceneQuality: ['low', 'low'],
      cacheDir: dir,
    });
    expect(imagesGenerateMock).toHaveBeenCalledTimes(3);
    expect(res.cachedCount).toBe(1);
  });

  it('without a cacheDir nothing changes: portrait by default, no cache fields', async () => {
    const res = await generateStillsViaProvider({ scenePrompts: ['a'], model: 'gpt-image-1.5' });
    expect(imagesGenerateMock).toHaveBeenCalledWith(expect.objectContaining({ size: '1024x1536' }));
    expect(res.cachedCount).toBeUndefined();
    expect(res.promptIndexes).toBeUndefined();
  });

  it('counts cached stills and detects cached narration on disk for both long and short forms', async () => {
    const { countCachedStills, hasCachedNarration, stillsCacheDir } = await import('./cache');
    const { DATA_DIR } = await import('../config/paths');
    const runId = `cache-probe-${Date.now()}`;
    const stillDir = stillsCacheDir(runId);
    const longNarrDir = path.join(DATA_DIR, 'videos', runId, 'work', 'narration');
    const shortNarrDir = path.join(DATA_DIR, 'videos', runId, 'narration');
    try {
      expect(await countCachedStills(runId)).toBe(0);
      expect(await hasCachedNarration(runId, 'long')).toBe(false);
      expect(await hasCachedNarration(runId, 'short')).toBe(false);

      await fs.mkdir(stillDir, { recursive: true });
      await fs.writeFile(path.join(stillDir, 'a.png'), 'png-bytes');
      await fs.writeFile(path.join(stillDir, 'empty.png'), '');
      await fs.writeFile(path.join(stillDir, 'note.txt'), 'ignore');
      expect(await countCachedStills(runId)).toBe(1);

      await fs.mkdir(longNarrDir, { recursive: true });
      await fs.writeFile(path.join(longNarrDir, 'chunk.json'), '{"ok":true}');
      expect(await hasCachedNarration(runId, 'long')).toBe(true);

      await fs.mkdir(shortNarrDir, { recursive: true });
      await fs.writeFile(path.join(shortNarrDir, 'seg.mp3'), 'mp3-bytes');
      expect(await hasCachedNarration(runId, 'short')).toBe(true);
    } finally {
      await fs.rm(stillDir, { recursive: true, force: true });
      await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
    }
  });
});
