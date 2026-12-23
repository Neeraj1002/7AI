import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stillCacheKey, stillCachePath } from './cache';
import {
  MAX_HERO_STILLS_LONG,
  MAX_HERO_STILLS_SHORT,
  resolveSceneQualities,
  STILL_QUALITY,
} from './sizes';

// Sprint 2 Task 2 (E1) — mocked-client test, same rigor as media/client.test.ts's
// TTS-voice test: asserts the exact object passed to the real OpenAI SDK
// call, not just that this module's own wrapper returns without throwing.

const imagesGenerateMock = vi.fn();
const imagesEditMock = vi.fn();

vi.mock('openai', () => {
  class MockAPIError extends Error {}
  class MockOpenAI {
    images = { generate: imagesGenerateMock, edit: imagesEditMock };
  }
  return {
    default: Object.assign(MockOpenAI, {
      APIError: MockAPIError,
      toFile: vi.fn(async (buf: Buffer, name: string) => ({ buf, name })),
    }),
  };
});

import OpenAI from 'openai';
import { generateStillsViaProvider, rateLimitWaitMs } from './client';
import { RunCancelledError } from '../run-pipeline/cancellation-registry';

describe('generateStillsViaProvider (Sprint 2 Task 2, E1)', () => {
  beforeEach(() => {
    imagesGenerateMock.mockReset();
    imagesEditMock.mockReset();
    imagesGenerateMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('fake png bytes').toString('base64') }] });
    imagesEditMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('edited png bytes').toString('base64') }] });
  });

  it('issues one real request per scene prompt, each carrying that exact prompt', async () => {
    await generateStillsViaProvider({
      scenePrompts: ['a lighthouse at dawn', 'a lighthouse at dusk'],
      model: 'gpt-image-1.5',
    });
    expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
    expect(imagesGenerateMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ model: 'gpt-image-1.5', prompt: 'a lighthouse at dawn', n: 1 }),
    );
    expect(imagesGenerateMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ model: 'gpt-image-1.5', prompt: 'a lighthouse at dusk', n: 1 }),
    );
  });

  it('returns one image path per scene prompt, in order, with a real aggregated cost', async () => {
    const result = await generateStillsViaProvider({
      scenePrompts: ['scene one', 'scene two', 'scene three'],
      model: 'gpt-image-1.5',
    });
    expect(result.imagePaths).toHaveLength(3);
    expect(Number(result.costUsd)).toBeCloseTo(0.013 * 3, 6);
  });

  it('rejects a corrupt repair cache hit and atomically replaces it before reuse', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'task5-image-cache-'));
    try {
      const file = stillCachePath(dir, stillCacheKey({ model: 'gpt-image-1.5',
        size: '1536x1024', quality: STILL_QUALITY, prompt: 'repair scene' }));
      await fs.writeFile(file, 'corrupt');
      const validateCachedStill = vi.fn(async (p: string) => (await fs.readFile(p, 'utf8')) === 'fake png bytes');
      const first = await generateStillsViaProvider({ scenePrompts: ['repair scene'], model: 'gpt-image-1.5',
        size: '1536x1024', cacheDir: dir, validateCachedStill });
      expect(first.cachedCount).toBe(0);
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      expect(await fs.readFile(file, 'utf8')).toBe('fake png bytes');
      expect((await fs.readdir(dir)).some(name => name.endsWith('.partial'))).toBe(false);
      const second = await generateStillsViaProvider({ scenePrompts: ['repair scene'], model: 'gpt-image-1.5',
        size: '1536x1024', cacheDir: dir, validateCachedStill });
      expect(second.cachedCount).toBe(1);
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });

  it('throws a NonTransientStageError if a response carries no usable image data', async () => {
    imagesGenerateMock.mockResolvedValueOnce({ data: [] });
    await expect(
      generateStillsViaProvider({ scenePrompts: ['a scene with no image back'], model: 'gpt-image-1.5' }),
    ).rejects.toThrow(/no usable image data/);
  });

  it('books token-billed cost from the response usage (Sprint 4 Task 11)', async () => {
    imagesGenerateMock.mockResolvedValue({
      data: [{ b64_json: Buffer.from('x').toString('base64') }],
      usage: { input_tokens: 29, input_tokens_details: { image_tokens: 0, text_tokens: 29 }, output_tokens: 158 },
    });
    const result = await generateStillsViaProvider({ scenePrompts: ['a', 'b'], model: 'gpt-image-2.5-flare' });
    expect(Number(result.costUsd)).toBeCloseTo(2 * 0.004885, 6);
  });

  it('falls back to the flat price when a token-billed response has no usage', async () => {
    const result = await generateStillsViaProvider({ scenePrompts: ['a', 'b'], model: 'gpt-image-2.5-flare' });
    expect(Number(result.costUsd)).toBeCloseTo(0.01, 6);
  });

  it('throws for a model with no pricing entry, before any request', async () => {
    await expect(generateStillsViaProvider({ scenePrompts: ['a'], model: 'gpt-image-9' })).rejects.toThrow(/No image pricing entry/);
    expect(imagesGenerateMock).not.toHaveBeenCalled();
  });

  it('waits out a 429 and retries the same still', async () => {
    const waits: number[] = [];
    const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      waits.push(ms ?? 0);
      fn();
      return 0 as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
    try {
      const rateLimit = Object.assign(new (OpenAI as unknown as { APIError: new (m: string) => Error }).APIError(
        'Rate limit reached. Please try again in 3s.',
      ), { status: 429 });
      imagesGenerateMock.mockRejectedValueOnce(rateLimit);
      const result = await generateStillsViaProvider({ scenePrompts: ['a'], model: 'gpt-image-1.5', jitterMs: () => 0 });
      expect(waits).toEqual([10_000]);
      expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
      expect(result.imagePaths).toHaveLength(1);
    } finally {
      timeout.mockRestore();
    }
  });

  it('uses exponential backoff up to 10 attempts, caps at 60s, adds jitter, and honors retry-after header', async () => {
    const waits: number[] = [];
    const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      waits.push(ms ?? 0);
      fn();
      return 0 as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
    try {
      const make429 = (msg: string, retryAfter?: string) =>
        Object.assign(new (OpenAI as unknown as { APIError: new (m: string) => Error }).APIError(msg), {
          status: 429,
          ...(retryAfter ? { headers: { 'retry-after': retryAfter } } : {}),
        });
      // 9 consecutive 429s followed by success on attempt 10
      for (let i = 0; i < 8; i += 1) {
        imagesGenerateMock.mockRejectedValueOnce(make429('Rate limit reached'));
      }
      // Attempt 9 has a retry-after header larger than 60s
      imagesGenerateMock.mockRejectedValueOnce(make429('Rate limit reached', '75'));
      const result = await generateStillsViaProvider({
        scenePrompts: ['a'],
        model: 'gpt-image-1.5',
        jitterMs: () => 500,
      });
      expect(imagesGenerateMock).toHaveBeenCalledTimes(10);
      expect(result.imagePaths).toHaveLength(1);
      // Attempts 1..8: 10s, 20s, 40s, 60s, 60s, 60s, 60s, 60s (+ 500ms jitter); Attempt 9: 75s (+ 500ms jitter)
      expect(waits).toEqual([
        10_500, 20_500, 40_500, 60_500, 60_500, 60_500, 60_500, 60_500, 75_500,
      ]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('activates adaptive batch pacing after any 429 in a multi-still batch', async () => {
    const waits: number[] = [];
    const timeout = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      waits.push(ms ?? 0);
      fn();
      return 0 as unknown as NodeJS.Timeout;
    }) as unknown as typeof setTimeout);
    try {
      const rateLimit = Object.assign(new (OpenAI as unknown as { APIError: new (m: string) => Error }).APIError('Rate limit'), {
        status: 429,
      });
      // Still 0 succeeds with no pacing delay; Still 1 hits 429 once then succeeds; Still 2 waits 2_000ms pacing cooldown.
      imagesGenerateMock
        .mockResolvedValueOnce({ data: [{ b64_json: Buffer.from('0').toString('base64') }] })
        .mockRejectedValueOnce(rateLimit)
        .mockResolvedValueOnce({ data: [{ b64_json: Buffer.from('1').toString('base64') }] })
        .mockResolvedValueOnce({ data: [{ b64_json: Buffer.from('2').toString('base64') }] });

      const result = await generateStillsViaProvider({
        scenePrompts: ['s0', 's1', 's2'],
        model: 'gpt-image-1.5',
        adaptiveMinIntervalMs: 2_000,
        jitterMs: () => 0,
        now: () => 1_000,
      });
      expect(result.imagePaths).toHaveLength(3);
      // 10_000ms backoff on s1, then 2_000ms adaptive pacing cooldown before s2
      expect(waits).toEqual([10_000, 2_000]);
    } finally {
      timeout.mockRestore();
    }
  });

  it('aborts a 429 backoff wait immediately when AbortSignal fires', async () => {
    const controller = new AbortController();
    const rateLimit = Object.assign(new (OpenAI as unknown as { APIError: new (m: string) => Error }).APIError('Rate limit'), {
      status: 429,
    });
    imagesGenerateMock.mockRejectedValueOnce(rateLimit);
    setTimeout(() => controller.abort(), 10);
    await expect(
      generateStillsViaProvider({
        scenePrompts: ['a'],
        model: 'gpt-image-1.5',
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(RunCancelledError);
    expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
  });

  it('skips a moderation-blocked prompt and keeps the rest, unbilled', async () => {
    const blocked = Object.assign(new (OpenAI as unknown as { APIError: new (m: string) => Error }).APIError('blocked'), {
      code: 'moderation_blocked',
    });
    imagesGenerateMock.mockRejectedValueOnce(blocked);
    const result = await generateStillsViaProvider({ scenePrompts: ['bad', 'good'], model: 'gpt-image-1.5' });
    expect(result.skippedPromptCount).toBe(1);
    expect(result.imagePaths).toHaveLength(1);
    expect(Number(result.costUsd)).toBeCloseTo(0.013, 6);
  });
});

describe('crash after a paid response', () => {
  it('reuses the durably cached still on restart instead of paying again', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'crash-window-'));
    try {
      imagesGenerateMock.mockReset();
      imagesGenerateMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('paid png').toString('base64') }] });
      // The process dies in the bookkeeping callback, after the response was received and saved.
      await expect(generateStillsViaProvider({ scenePrompts: ['repair scene'], model: 'gpt-image-1.5', cacheDir: dir,
        onStillGenerated: async () => { throw new Error('simulated crash'); } })).rejects.toThrow();
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      const restarted = await generateStillsViaProvider({ scenePrompts: ['repair scene'], model: 'gpt-image-1.5', cacheDir: dir });
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      expect(restarted.cachedCount).toBe(1);
      expect(Number(restarted.costUsd)).toBe(0);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('rateLimitWaitMs (Sprint 4 Task 8, R6)', () => {
  it("honours the provider's own retry hint, plus 1s of slack", () => {
    expect(rateLimitWaitMs('Rate limit reached ... on input-images per min: Limit 5, Used 5, Requested 1. Please try again in 12s. Visit ...')).toBe(13_000);
    expect(rateLimitWaitMs('Please try again in 6.5s.')).toBe(7_500);
    expect(rateLimitWaitMs('Please try again in 800ms.')).toBe(1_800);
  });

  it('falls back to a fixed wait when there is no hint', () => {
    expect(rateLimitWaitMs('Rate limit reached')).toBe(15_000);
  });
});

describe('confirmed image quota exhaustion', () => {
  it('stops without entering per-still backoff', async () => {
    imagesGenerateMock.mockReset();
    const error = new OpenAI.APIError(undefined, undefined, 'insufficient quota', undefined);
    Object.assign(error, { status: 429, code: 'insufficient_quota' });
    imagesGenerateMock.mockRejectedValue(error);
    const failure = await generateStillsViaProvider({ scenePrompts: ['scene'], model: 'gpt-image-1.5' }).catch((e: unknown) => e);
    expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
    expect(failure).toMatchObject({ context: { recoveryKind: 'provider_capacity', statusCode: 429, providerErrorCode: 'insufficient_quota' } });
  });
});

describe('reference-anchored visual continuity (Sprint 6 Task 10, G8)', () => {
  beforeEach(() => {
    imagesGenerateMock.mockReset();
    imagesEditMock.mockReset();
  });

  it('calls images.generate for anchor and images.edit for dependent scenes, metering image_tokens + output_tokens', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'g8-continuity-'));
    try {
      imagesGenerateMock.mockResolvedValueOnce({
        data: [{ b64_json: Buffer.from('anchor-bytes-v1').toString('base64') }],
        usage: { input_tokens: 30, input_tokens_details: { image_tokens: 0, text_tokens: 30 }, output_tokens: 150 },
      });
      imagesEditMock.mockResolvedValueOnce({
        data: [{ b64_json: Buffer.from('dependent-bytes').toString('base64') }],
        usage: { input_tokens: 230, input_tokens_details: { image_tokens: 200, text_tokens: 30 }, output_tokens: 160 },
      });

      const res = await generateStillsViaProvider({
        scenePrompts: ['protagonist entering workshop', 'protagonist inspecting brass lock'],
        sceneRefs: [{ continuityGroup: 'protagonist' }, { continuityGroup: 'protagonist' }],
        model: 'gpt-image-2.5-flare-2026-09-08',
        cacheDir: dir,
      });

      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      expect(imagesEditMock).toHaveBeenCalledTimes(1);
      expect(res.imagePaths).toHaveLength(2);
      // Anchor: (150*30 + 30*5)/1M = 0.00465; Dependent: (160*30 + 30*5 + 200*8)/1M = 0.00655; Total = 0.0112
      expect(Number(res.costUsd)).toBeCloseTo(0.0112, 6);

      // Re-run with same anchor -> cache hit on both ($0)
      const cachedRes = await generateStillsViaProvider({
        scenePrompts: ['protagonist entering workshop', 'protagonist inspecting brass lock'],
        sceneRefs: [{ continuityGroup: 'protagonist' }, { continuityGroup: 'protagonist' }],
        model: 'gpt-image-2.5-flare-2026-09-08',
        cacheDir: dir,
      });
      expect(cachedRes.cachedCount).toBe(2);
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      expect(imagesEditMock).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('skips dependent scenes when anchor is moderation_blocked instead of silently inventing a new anchor', async () => {
    const blocked = new OpenAI.APIError(undefined, undefined, 'blocked', undefined);
    Object.assign(blocked, { code: 'moderation_blocked' });
    imagesGenerateMock.mockRejectedValueOnce(blocked);
    imagesGenerateMock.mockResolvedValueOnce({
      data: [{ b64_json: Buffer.from('independent-scene').toString('base64') }],
    });

    const res = await generateStillsViaProvider({
      scenePrompts: ['blocked anchor', 'dependent shot', 'independent shot'],
      sceneRefs: [{ continuityGroup: 'hero' }, { continuityGroup: 'hero' }, undefined],
      model: 'gpt-image-2.5-flare-2026-09-08',
    });

    expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
    expect(imagesEditMock).not.toHaveBeenCalled();
    expect(res.skippedPromptCount).toBe(2);
    expect(res.imagePaths).toHaveLength(1);
  });
});

describe('tiered scene quality routing (Sprint 9 Task 9.5)', () => {
  beforeEach(() => {
    imagesGenerateMock.mockReset();
    imagesEditMock.mockReset();
  });

  it('routes perSceneQuality per scene across both generate and edit calls', async () => {
    imagesGenerateMock.mockResolvedValue({
      data: [{ b64_json: Buffer.from('anchor-medium').toString('base64') }],
    });
    imagesEditMock.mockResolvedValue({
      data: [{ b64_json: Buffer.from('dep-medium').toString('base64') }],
    });

    await generateStillsViaProvider({
      scenePrompts: ['hook scene', 'followup close-up', 'closing wide'],
      sceneRefs: [{ continuityGroup: 'hero' }, { continuityGroup: 'hero' }, undefined],
      perSceneQuality: ['medium', 'medium', 'low'],
      model: 'gpt-image-2.5-flare-2026-09-08',
    });

    expect(imagesGenerateMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ quality: 'medium' }));
    expect(imagesEditMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ quality: 'medium' }));
    expect(imagesGenerateMock).toHaveBeenNthCalledWith(2, expect.objectContaining({ quality: 'low' }));
  });

  it('caps hero medium stills at MAX_HERO_STILLS_SHORT/LONG and prioritizes hook, reveal/clue, emphasis/anchor, then chapter openers', () => {
    const shortQualities = resolveSceneQualities({
      count: 10,
      isLong: false,
      reasons: [
        { isHook: true },
        { isChapterStart: true },
        { purpose: 'emphasis' },
        { editorialRole: 'reveal' },
        { editorialRole: 'clue' },
        { isContinuityAnchor: true },
      ],
    });
    expect(shortQualities.filter((q) => q === 'medium')).toHaveLength(MAX_HERO_STILLS_SHORT);
    // Score order: idx 0 (hook=5), idx 3 (reveal=4), idx 4 (clue=4) win the 3 Short slots.
    expect(shortQualities[0]).toBe('medium');
    expect(shortQualities[3]).toBe('medium');
    expect(shortQualities[4]).toBe('medium');
    expect(shortQualities[1]).toBe('low');

    const longQualities = resolveSceneQualities({
      count: 40,
      isLong: true,
      reasons: Array.from({ length: 40 }, (_, i) => ({ isChapterStart: i % 2 === 0 })),
    });
    expect(longQualities.filter((q) => q === 'medium')).toHaveLength(MAX_HERO_STILLS_LONG);
  });
});

describe('shared cross-run still cache (P4-T4)', () => {
  beforeEach(() => {
    imagesGenerateMock.mockReset();
    imagesGenerateMock.mockResolvedValue({ data: [{ b64_json: Buffer.from('fresh png').toString('base64') }] });
  });

  it('a second run reuses a still the first run paid for, at $0.00 and with no provider call', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shared-stills-'));
    const shared = path.join(root, 'shared');
    try {
      const first = await generateStillsViaProvider({
        scenePrompts: ['canal lock gate, side elevation'],
        model: 'gpt-image-1.5',
        cacheDir: path.join(root, 'run-a'),
        sharedCacheDir: shared,
      });
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      expect(Number(first.costUsd)).toBeGreaterThan(0);

      const second = await generateStillsViaProvider({
        scenePrompts: ['canal lock gate, side elevation'],
        model: 'gpt-image-1.5',
        cacheDir: path.join(root, 'run-b'),
        sharedCacheDir: shared,
      });
      expect(imagesGenerateMock).toHaveBeenCalledTimes(1);
      expect(Number(second.costUsd)).toBe(0);
      expect(second.cachedCount).toBe(1);
      // The adopted copy lives in run B's own cache, not as a pointer into the shared folder.
      expect(second.imagePaths[0].startsWith(path.join(root, 'run-b'))).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('a repair (repairNonce) prompt never reads from, nor publishes to, the shared cache', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shared-stills-repair-'));
    const shared = path.join(root, 'shared');
    try {
      await generateStillsViaProvider({
        scenePrompts: ['dam crest at dusk'],
        model: 'gpt-image-1.5',
        cacheDir: path.join(root, 'run-a'),
        sharedCacheDir: shared,
      });
      const sharedBefore = await fs.readdir(shared);
      await generateStillsViaProvider({
        scenePrompts: ['dam crest at dusk'],
        model: 'gpt-image-1.5',
        cacheDir: path.join(root, 'run-b'),
        sharedCacheDir: shared,
        repairNonces: ['nonce-1'],
      });
      // Regenerated (2 provider calls in total), and the repaired frame was not published for reuse.
      expect(imagesGenerateMock).toHaveBeenCalledTimes(2);
      expect(await fs.readdir(shared)).toEqual(sharedBefore);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
