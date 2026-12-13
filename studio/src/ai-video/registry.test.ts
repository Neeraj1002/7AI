import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import {
  AI_VIDEO_MODEL_KEYS,
  estimateVideoClipCostUsd,
  generateVideoClip,
  hashVideoClipRequest,
  resolveVideoModel,
  VIDEO_MODELS_REGISTRY,
} from './index';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('ai-video contract & registry', () => {
  it('registers kling-pro, veo-fast, and veo-lite with per-second pricing', () => {
    expect(AI_VIDEO_MODEL_KEYS).toEqual(['kling-pro', 'veo-fast', 'veo-lite']);
    for (const key of AI_VIDEO_MODEL_KEYS) {
      const entry = resolveVideoModel(key);
      expect(entry.provider).toBe('fal');
      expect(entry.perSecondUsd).toBeGreaterThan(0);
      expect(VIDEO_MODELS_REGISTRY[key]).toEqual(entry);
    }
    expect(estimateVideoClipCostUsd('veo-lite', 4)).toBe('0.120000'); // 720p silent: $0.03/s
    expect(estimateVideoClipCostUsd('veo-lite', 4, { resolution: '1080p' })).toBe('0.200000'); // 1080p silent: $0.05/s
    expect(estimateVideoClipCostUsd('veo-lite', 4, { resolution: '720p', audio: true })).toBe('0.200000');
    expect(estimateVideoClipCostUsd('veo-fast', 4)).toBe('0.400000'); // silent: $0.10/s
    expect(estimateVideoClipCostUsd('veo-fast', 4, { audio: true })).toBe('0.600000');
    expect(estimateVideoClipCostUsd('kling-pro', 5)).toBe('0.350000'); // silent: $0.07/s

    const baseHash = hashVideoClipRequest({
      prompt: 'Cross-section of clay layer',
      mode: 'text-to-video',
      durationSec: 4,
      model: 'veo-lite',
    });
    const hdHash = hashVideoClipRequest({
      prompt: 'Cross-section of clay layer',
      mode: 'text-to-video',
      durationSec: 4,
      resolution: '1080p',
      model: 'veo-lite',
    });
    expect(hdHash).not.toBe(baseHash);
  });

  it('produces deterministic stub clip output with audio=false by default', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-video-stub-'));
    tempDirs.push(dir);
    const req = {
      prompt: 'Cross-section of clay layer compacting under pressure',
      mode: 'text-to-video' as const,
      durationSec: 5,
      model: 'veo-lite' as const,
      cacheDir: dir,
    };
    const res1 = await generateVideoClip(req, { stub: true });
    const res2 = await generateVideoClip(req, { stub: true });
    expect(res1.audio).toBe(false);
    expect(res1.costUsd).toBe('0.000000');
    expect(res1.contentHash).toBe(hashVideoClipRequest(req));
    expect(res1.videoPath).toBe(res2.videoPath);
    const stat = await fs.stat(res1.videoPath);
    expect(stat.isFile()).toBe(true);
  });

  it('rejects image-to-video without referenceImagePath', async () => {
    await expect(
      generateVideoClip({ prompt: 'Animate diagram', mode: 'image-to-video', durationSec: 4 }, { stub: true }),
    ).rejects.toBeInstanceOf(NonTransientStageError);
  });
});
