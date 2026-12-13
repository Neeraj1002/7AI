import fs from 'node:fs/promises';
import { describe, it, expect, vi } from 'vitest';
import { pickUnusedVideo, searchAndDownloadClipViaProvider, validateStockCandidate } from './client';
import { stubSearchAndDownloadClip } from './stub';

describe('pickUnusedVideo (Sprint 4 Task 8, R5)', () => {
  const videos = [{ id: 1 }, { id: 2 }, { id: 3 }];

  it('returns the first result when nothing has been used', () => {
    expect(pickUnusedVideo(videos)?.id).toBe(1);
  });

  it('skips clip IDs already used in this render and moves to the next result', () => {
    expect(pickUnusedVideo(videos, ['1'])?.id).toBe(2);
    expect(pickUnusedVideo(videos, ['1', '2'])?.id).toBe(3);
  });

  it('returns undefined when every candidate was already used', () => {
    expect(pickUnusedVideo(videos, ['1', '2', '3'])).toBeUndefined();
  });
});

describe('stub honours excludeSourceIds so duplicate queries still give distinct clips', () => {
  it('assigns a different sourceId when the first is excluded', async () => {
    const a = await stubSearchAndDownloadClip({ query: 'ocean waves' });
    const b = await stubSearchAndDownloadClip({ query: 'ocean waves', excludeSourceIds: [a.sourceId] });
    expect(b.sourceId).not.toBe(a.sourceId);
  }, 30_000);
});

describe('validateStockCandidate & Pixabay fallback', () => {
  it('rejects watermarked, low-resolution, wrong-orientation, and too-short candidates', () => {
    expect(
      validateStockCandidate({
        width: 1920,
        height: 1080,
        durationSeconds: 8,
        minDurationSeconds: 5,
        orientation: 'landscape',
        tagsOrTitle: 'city drainage canal aerial',
      }),
    ).toEqual({ ok: true });

    expect(
      validateStockCandidate({
        width: 1080,
        height: 1920,
        durationSeconds: 8,
        orientation: 'landscape',
      }).ok,
    ).toBe(false);

    expect(
      validateStockCandidate({
        width: 1920,
        height: 1080,
        durationSeconds: 8,
        orientation: 'landscape',
        tagsOrTitle: 'shutterstock watermark preview',
      }).ok,
    ).toBe(false);

    expect(
      validateStockCandidate({
        width: 640,
        height: 360,
        durationSeconds: 8,
        orientation: 'landscape',
      }).ok,
    ).toBe(false);
  });

  it('falls back to Pixabay when PEXELS_API_KEY is unset and PIXABAY_API_KEY is set', async () => {
    const fetchFn = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith('https://pixabay.com/api/videos/')) {
        return new Response(
          JSON.stringify({
            hits: [
              {
                id: 991,
                pageURL: 'https://pixabay.com/videos/water-canal-991/',
                tags: 'water, canal, engineering',
                duration: 12,
                videos: {
                  large: {
                    url: 'https://cdn.pixabay.test/991-large.mp4',
                    width: 1920,
                    height: 1080,
                    size: 1200000,
                    thumbnail: 'https://cdn.pixabay.test/991.jpg',
                  },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === 'https://cdn.pixabay.test/991-large.mp4') {
        return new Response(Buffer.from('FAKE_PIXABAY_MP4_DATA_STREAM'), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as unknown as typeof fetch;

    const clip = await searchAndDownloadClipViaProvider(
      { query: 'drainage canal', orientation: 'landscape', minDurationSeconds: 5 },
      { pexelsApiKey: '', pixabayApiKey: 'pb-test-key', fetchFn },
    );

    expect(clip.provider).toBe('pixabay');
    expect(clip.sourceId).toBe('pixabay:991');
    expect(clip.costUsd).toBe('0.000000');
    const bytes = await fs.readFile(clip.clipPath);
    expect(bytes.toString('utf8')).toBe('FAKE_PIXABAY_MP4_DATA_STREAM');
    await fs.unlink(clip.clipPath).catch(() => undefined);
  });

  it('throws missing_credential NonTransientStageError when both Pexels and Pixabay keys are absent', async () => {
    await expect(
      searchAndDownloadClipViaProvider(
        { query: 'aqueduct', orientation: 'landscape' },
        { pexelsApiKey: '', pixabayApiKey: '' },
      ),
    ).rejects.toMatchObject({
      name: 'NonTransientStageError',
      context: expect.objectContaining({ recoveryKind: 'missing_credential' }),
    });
  });
});
