import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunCancelledError } from '../run-pipeline/cancellation-registry';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { buildFalInputPayload, generateVideoClipViaProvider, resolveFalEndpoint, snapDurationForModel } from './client';
import { generateVideoClip } from './index';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('fal.ai client payload & endpoint routing', () => {
  it('routes veo and kling endpoints and forces silent generate_audio=false by default', () => {
    expect(resolveFalEndpoint('veo-lite', 'text-to-video')).toBe('fal-ai/veo3.1/lite');
    expect(resolveFalEndpoint('veo-lite', 'image-to-video')).toBe('fal-ai/veo3.1/lite/image-to-video');
    expect(resolveFalEndpoint('veo-fast', 'image-to-video')).toBe('fal-ai/veo3.1/fast/image-to-video');
    expect(resolveFalEndpoint('kling-pro', 'text-to-video')).toBe('fal-ai/kling-video/v2.6/pro/text-to-video');
    expect(resolveFalEndpoint('kling-pro', 'image-to-video')).toBe('fal-ai/kling-video/v2.6/pro/image-to-video');

    expect(snapDurationForModel('veo-lite', 5)).toBe(4);
    expect(snapDurationForModel('veo-lite', 6)).toBe(6);
    expect(snapDurationForModel('kling-pro', 4)).toBe(5);
    expect(snapDurationForModel('kling-pro', 9)).toBe(10);

    const veoPayload = buildFalInputPayload({
      modelKey: 'veo-lite',
      mode: 'image-to-video',
      prompt: 'Water flows down compacted clay slope',
      durationSec: 4,
      aspectRatio: '16:9',
      audio: false,
      referenceImageDataUri: 'data:image/png;base64,AAAA',
    });
    expect(veoPayload).toEqual({
      prompt: 'Water flows down compacted clay slope',
      duration: '4s',
      aspect_ratio: '16:9',
      resolution: '720p',
      generate_audio: false,
      image_url: 'data:image/png;base64,AAAA',
    });

    const veoHdPayload = buildFalInputPayload({
      modelKey: 'veo-fast',
      mode: 'text-to-video',
      prompt: 'Slow river bend settling',
      durationSec: 4,
      aspectRatio: '16:9',
      resolution: '1080p',
      audio: false,
    });
    expect(veoHdPayload).toEqual({
      prompt: 'Slow river bend settling',
      duration: '4s',
      aspect_ratio: '16:9',
      resolution: '1080p',
      generate_audio: false,
    });

    const klingPayload = buildFalInputPayload({
      modelKey: 'kling-pro',
      mode: 'image-to-video',
      prompt: 'Sluice gate opens slowly',
      durationSec: 5,
      aspectRatio: '16:9',
      audio: false,
      referenceImageDataUri: 'data:image/png;base64,BBBB',
    });
    expect(klingPayload).toEqual({
      prompt: 'Sluice gate opens slowly',
      duration: '5',
      generate_audio: false,
      start_image_url: 'data:image/png;base64,BBBB',
    });
  });
});

describe('fal.ai queue execution, SHA-256 cache, and error taxonomy', () => {
  it('submits, polls with exponential backoff, downloads MP4, and hits SHA-256 cache on duplicate calls', async () => {
    const dir = await makeTempDir('fal-client-ok-');
    const refImg = path.join(dir, 'keyframe.png');
    await fs.writeFile(refImg, Buffer.from('PNG_FRAME_V1'));

    const sleepCalls: number[] = [];
    let fetchStep = 0;
    const fakeVideoBytes = Buffer.from('FAKE_MP4_HEADER_BYTES_12345');

    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      fetchStep += 1;
      if (url.endsWith('/fal-ai/veo3.1/lite/image-to-video')) {
        return new Response(
          JSON.stringify({
            request_id: 'req-123',
            status_url: 'https://queue.fal.run/fal-ai/veo3.1/lite/requests/req-123/status',
            response_url: 'https://queue.fal.run/fal-ai/veo3.1/lite/requests/req-123',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/status')) {
        const status = fetchStep <= 2 ? 'IN_QUEUE' : fetchStep === 3 ? 'IN_PROGRESS' : 'COMPLETED';
        return new Response(JSON.stringify({ status }), { status: 200 });
      }
      if (url.endsWith('/requests/req-123')) {
        return new Response(JSON.stringify({ video: { url: 'https://cdn.fal.test/out.mp4' } }), { status: 200 });
      }
      if (url === 'https://cdn.fal.test/out.mp4') {
        return new Response(fakeVideoBytes, { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const clientOptions = {
      apiKey: 'fal-test-key',
      fetchFn,
      sleepFn: async (ms: number) => {
        sleepCalls.push(ms);
      },
      pollInitialDelayMs: 100,
      pollMaxDelayMs: 500,
    };

    const first = await generateVideoClipViaProvider(
      {
        prompt: 'Clay pore pressure drains and subsides',
        mode: 'image-to-video',
        durationSec: 4,
        model: 'veo-lite',
        referenceImagePath: refImg,
        cacheDir: dir,
      },
      clientOptions,
    );

    expect(first.cached).toBe(false);
    expect(first.audio).toBe(false);
    expect(first.resolution).toBe('720p');
    expect(first.costUsd).toBe('0.120000'); // 4s * $0.03/s at 720p silent
    expect(sleepCalls).toEqual([100, 150]);
    expect(await fs.readFile(first.videoPath)).toEqual(fakeVideoBytes);

    // Duplicate call hits SHA-256 disk cache with $0 cost and zero extra fetch calls
    const priorCalls = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    const second = await generateVideoClipViaProvider(
      {
        prompt: 'Clay pore pressure drains and subsides',
        mode: 'image-to-video',
        durationSec: 4,
        model: 'veo-lite',
        referenceImagePath: refImg,
        cacheDir: dir,
      },
      clientOptions,
    );
    expect(second.cached).toBe(true);
    expect(second.costUsd).toBe('0.000000');
    expect(second.videoPath).toBe(first.videoPath);
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(priorCalls);

    // Changing resolution invalidates cache hash and uses 1080p rate ($0.05/s silent)
    const hdCall = await generateVideoClipViaProvider(
      {
        prompt: 'Clay pore pressure drains and subsides',
        mode: 'image-to-video',
        durationSec: 4,
        resolution: '1080p',
        model: 'veo-lite',
        referenceImagePath: refImg,
        cacheDir: dir,
      },
      clientOptions,
    );
    expect(hdCall.cached).toBe(false);
    expect(hdCall.resolution).toBe('1080p');
    expect(hdCall.costUsd).toBe('0.200000');
    expect(hdCall.contentHash).not.toBe(first.contentHash);

    // Changing reference image invalidates cache hash
    await fs.writeFile(refImg, Buffer.from('PNG_FRAME_V2_MODIFIED'));
    const third = await generateVideoClipViaProvider(
      {
        prompt: 'Clay pore pressure drains and subsides',
        mode: 'image-to-video',
        durationSec: 4,
        model: 'veo-lite',
        referenceImagePath: refImg,
        cacheDir: dir,
      },
      clientOptions,
    );
    expect(third.cached).toBe(false);
    expect(third.contentHash).not.toBe(first.contentHash);
  });

  it('maps 429/5xx/timeouts to TransientStageError and 401/moderation to NonTransientStageError', async () => {
    const dir = await makeTempDir('fal-client-err-');

    const rateLimitFetch = vi.fn(async () => new Response('rate limited', { status: 429 })) as unknown as typeof fetch;
    await expect(
      generateVideoClipViaProvider(
        { prompt: 'Aquifer layer', mode: 'text-to-video', durationSec: 4, cacheDir: dir },
        {
          apiKey: 'fal-test-key',
          fetchFn: rateLimitFetch,
          sleepFn: async () => undefined,
          submitMaxAttempts: 2,
        },
      ),
    ).rejects.toBeInstanceOf(TransientStageError);

    const authFetch = vi.fn(async () => new Response('Invalid API key', { status: 401 })) as unknown as typeof fetch;
    await expect(
      generateVideoClipViaProvider(
        { prompt: 'Aquifer layer', mode: 'text-to-video', durationSec: 4, cacheDir: dir },
        { apiKey: 'bad-key', fetchFn: authFetch },
      ),
    ).rejects.toMatchObject({
      name: 'NonTransientStageError',
      context: expect.objectContaining({ recoveryKind: 'provider_auth' }),
    });

    const moderationFetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/fal-ai/veo3.1/lite')) {
        return new Response(
          JSON.stringify({
            request_id: 'req-mod',
            status_url: 'https://queue.fal.run/fal-ai/veo3.1/lite/requests/req-mod/status',
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ status: 'FAILED', error: 'Prompt rejected by content moderation safety policy' }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    await expect(
      generateVideoClipViaProvider(
        { prompt: 'Sensitive prompt', mode: 'text-to-video', durationSec: 4, cacheDir: dir },
        { apiKey: 'fal-test-key', fetchFn: moderationFetch },
      ),
    ).rejects.toMatchObject({
      name: 'NonTransientStageError',
      context: expect.objectContaining({ recoveryKind: 'content_moderation' }),
    });

    const timeoutFetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/fal-ai/veo3.1/lite')) {
        return new Response(
          JSON.stringify({
            request_id: 'req-timeout',
            status_url: 'https://queue.fal.run/fal-ai/veo3.1/lite/requests/req-timeout/status',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: 'IN_QUEUE' }), { status: 200 });
    }) as unknown as typeof fetch;

    await expect(
      generateVideoClipViaProvider(
        { prompt: 'Slow job', mode: 'text-to-video', durationSec: 4, cacheDir: dir },
        {
          apiKey: 'fal-test-key',
          fetchFn: timeoutFetch,
          sleepFn: async () => undefined,
          pollTimeoutMs: -1,
        },
      ),
    ).rejects.toBeInstanceOf(TransientStageError);
  });

  it('rejects immediately on AbortSignal and surfaces missing FAL_KEY cleanly', async () => {
    const dir = await makeTempDir('fal-client-abort-');
    const ac = new AbortController();
    ac.abort();

    await expect(
      generateVideoClipViaProvider(
        { prompt: 'Test', mode: 'text-to-video', durationSec: 4, cacheDir: dir, signal: ac.signal },
        { apiKey: 'fal-test-key' },
      ),
    ).rejects.toBeInstanceOf(RunCancelledError);

    await expect(
      generateVideoClip(
        { prompt: 'Test', mode: 'text-to-video', durationSec: 4, cacheDir: dir },
        { clientOptions: { apiKey: '' } },
      ),
    ).rejects.toBeInstanceOf(NonTransientStageError);
  });
});
