import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import type { SearchClipParams, StockClip, StockFootageProvider } from './types';
import { DATA_DIR } from '../config/paths';

// Single boundary for stock video providers (Pexels primary, Pixabay fallback).
// Everything returned uses types.ts; errors map to TransientStageError / NonTransientStageError.

const STOCK_FOOTAGE_TMP_DIR = path.resolve(DATA_DIR, 'stock-footage-tmp');
const PEXELS_SEARCH_URL = 'https://api.pexels.com/videos/search';
const PIXABAY_SEARCH_URL = 'https://pixabay.com/api/videos/';

const WATERMARK_OR_BLOCKED_TERMS_RE =
  /\b(watermark|shutterstock|gettyimages|istock|alamy|123rf|depositphotos|dreamstime|pond5|preview\s*only|sample\s*overlay)\b/i;

async function ensureTmpDir(): Promise<void> {
  await fs.mkdir(STOCK_FOOTAGE_TMP_DIR, { recursive: true });
}

export type StockClientOptions = {
  pexelsApiKey?: string;
  pixabayApiKey?: string;
  fetchFn?: typeof fetch;
  validateThumbnail?: boolean;
};

type PexelsVideoFile = {
  id: number;
  quality: string;
  file_type: string;
  width: number | null;
  height: number | null;
  link: string;
};

type PexelsVideo = {
  id: number;
  duration: number;
  url: string;
  image?: string;
  video_files: PexelsVideoFile[];
};

type PexelsSearchResponse = {
  videos: PexelsVideo[];
};

type PixabayVideoVariant = {
  url: string;
  width: number;
  height: number;
  size: number;
  thumbnail?: string;
};

type PixabayVideoHit = {
  id: number;
  pageURL: string;
  type?: string;
  tags?: string;
  duration: number;
  videos?: {
    large?: PixabayVideoVariant;
    medium?: PixabayVideoVariant;
    small?: PixabayVideoVariant;
    tiny?: PixabayVideoVariant;
  };
};

type PixabaySearchResponse = {
  total?: number;
  totalHits?: number;
  hits: PixabayVideoHit[];
};

// Sprint 4 Task 8 (R5) — Pexels' first result is not always the one we want:
// skip any video already used earlier in this render (pure, unit-tested).
export function pickUnusedVideo<T extends { id: number }>(
  videos: T[],
  usedSourceIds: string[] = [],
  idPrefix = '',
): T | undefined {
  const used = new Set(usedSourceIds);
  return videos.find((v) => !used.has(String(v.id)) && (!idPrefix || !used.has(`${idPrefix}${v.id}`)));
}

export function validateStockCandidate(candidate: {
  width?: number | null;
  height?: number | null;
  durationSeconds?: number;
  minDurationSeconds?: number;
  orientation?: 'portrait' | 'landscape' | 'square';
  tagsOrTitle?: string;
  sourceUrl?: string;
}): { ok: true } | { ok: false; reason: string } {
  const w = candidate.width ?? 0;
  const h = candidate.height ?? 0;
  if (w <= 0 || h <= 0) {
    return { ok: false, reason: 'missing video dimensions' };
  }
  const orientation = candidate.orientation ?? 'portrait';
  if (orientation === 'landscape') {
    if (w < h) return { ok: false, reason: `clip is portrait (${w}x${h}) for landscape request` };
    if (w < 960) return { ok: false, reason: `landscape clip width too low (${w}px < 960px)` };
  } else if (orientation === 'portrait') {
    if (h < w) return { ok: false, reason: `clip is landscape (${w}x${h}) for portrait request` };
    if (h < 960) return { ok: false, reason: `portrait clip height too low (${h}px < 960px)` };
  }
  const dur = candidate.durationSeconds ?? 0;
  if (candidate.minDurationSeconds && dur > 0 && dur < candidate.minDurationSeconds) {
    return {
      ok: false,
      reason: `clip duration ${dur}s is shorter than required ${candidate.minDurationSeconds}s`,
    };
  }
  const metaText = `${candidate.tagsOrTitle ?? ''} ${candidate.sourceUrl ?? ''}`;
  if (WATERMARK_OR_BLOCKED_TERMS_RE.test(metaText)) {
    return { ok: false, reason: 'clip metadata contains watermark/blocked term' };
  }
  return { ok: true };
}

function isProbablyMp4OrVideoBytes(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  const head = bytes.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html') || head.startsWith('{')) {
    return false;
  }
  return true;
}

// Prefers a clip matching the requested orientation (portrait 1080px wide or landscape 1920px wide) —
// the assembly step scales/crops to exact target dimensions regardless, but starting from a
// matching orientation avoids cropping away most of the frame.
function pickBestFile(
  files: PexelsVideoFile[],
  orientation: 'portrait' | 'landscape' | 'square' = 'portrait',
): PexelsVideoFile | undefined {
  const mp4s = files.filter((f) => f.file_type === 'video/mp4' && f.width && f.height);
  const matching =
    orientation === 'landscape'
      ? mp4s.filter((f) => (f.width as number) >= (f.height as number))
      : mp4s.filter((f) => (f.height as number) > (f.width as number));
  const pool = matching.length > 0 ? matching : mp4s;
  const targetWidth = orientation === 'landscape' ? 1920 : 1080;
  return [...pool].sort((a, b) => Math.abs((a.width ?? 0) - targetWidth) - Math.abs((b.width ?? 0) - targetWidth))[0];
}

function pickBestPixabayVariant(
  hit: PixabayVideoHit,
  orientation: 'portrait' | 'landscape' | 'square' = 'landscape',
): PixabayVideoVariant | undefined {
  const variants = [hit.videos?.large, hit.videos?.medium, hit.videos?.small].filter(
    (v): v is PixabayVideoVariant => Boolean(v && v.url && v.width > 0 && v.height > 0),
  );
  if (variants.length === 0) return undefined;
  const matching =
    orientation === 'landscape'
      ? variants.filter((v) => v.width >= v.height)
      : orientation === 'portrait'
        ? variants.filter((v) => v.height > v.width)
        : variants;
  const pool = matching.length > 0 ? matching : variants;
  const targetWidth = orientation === 'landscape' ? 1920 : 1080;
  return [...pool].sort((a, b) => Math.abs(a.width - targetWidth) - Math.abs(b.width - targetWidth))[0];
}

function mapHttpError(
  provider: StockFootageProvider,
  status: number,
  statusText: string,
  context: Record<string, unknown>,
): Error {
  const label = provider === 'pixabay' ? 'Pixabay' : 'Pexels';
  if (status === 429 || status >= 500) {
    return new TransientStageError(`${label} API call failed (retryable): ${status} ${statusText}`, undefined, context);
  }
  return new NonTransientStageError(`${label} API call failed: ${status} ${statusText}`, undefined, context);
}

async function verifyThumbnailReachable(
  thumbnailUrl: string | undefined,
  fetchFn: typeof fetch,
  signal?: AbortSignal,
): Promise<boolean> {
  if (!thumbnailUrl) return true;
  try {
    const res = await fetchFn(thumbnailUrl, { method: 'HEAD', signal });
    if (!res.ok) return false;
    const ctype = res.headers.get('content-type') ?? '';
    return !ctype || ctype.startsWith('image/');
  } catch {
    return false;
  }
}

async function searchViaPexels(
  params: SearchClipParams,
  apiKey: string,
  fetchFn: typeof fetch,
  validateThumbnail: boolean,
): Promise<StockClip> {
  const context = { provider: 'pexels' as const };
  const orientation = params.orientation ?? 'portrait';
  const url = new URL(PEXELS_SEARCH_URL);
  url.searchParams.set('query', params.query);
  url.searchParams.set('orientation', orientation);
  url.searchParams.set('per_page', '15');
  if (params.minDurationSeconds) {
    url.searchParams.set('min_duration', String(Math.ceil(params.minDurationSeconds)));
  }

  const searchResponse = await fetchFn(url, { headers: { Authorization: apiKey }, signal: params.signal });
  if (!searchResponse.ok) {
    throw mapHttpError('pexels', searchResponse.status, searchResponse.statusText, context);
  }
  const data = (await searchResponse.json()) as PexelsSearchResponse;
  const exclude = new Set(params.excludeSourceIds ?? []);

  let selected: { video: PexelsVideo; file: PexelsVideoFile } | undefined;
  let lastRejectionReason = '';
  for (const video of data.videos ?? []) {
    if (exclude.has(String(video.id))) continue;
    const file = pickBestFile(video.video_files, orientation);
    if (!file) {
      lastRejectionReason = `Pexels video ${video.id} has no usable mp4 file`;
      continue;
    }
    const validation = validateStockCandidate({
      width: file.width,
      height: file.height,
      durationSeconds: video.duration,
      minDurationSeconds: params.minDurationSeconds,
      orientation,
      sourceUrl: video.url,
    });
    if (!validation.ok) {
      lastRejectionReason = validation.reason;
      continue;
    }
    if (validateThumbnail && !(await verifyThumbnailReachable(video.image, fetchFn, params.signal))) {
      lastRejectionReason = `Pexels video ${video.id} thumbnail failed validation`;
      continue;
    }
    selected = { video, file };
    break;
  }

  if (!selected) {
    throw new NonTransientStageError(
      (data.videos?.length ?? 0) > 0
        ? `Pexels search for query '${params.query}' yielded no valid unused clip (${lastRejectionReason || 'all candidates excluded'})`
        : `Pexels search returned no results for query '${params.query}'`,
      undefined,
      context,
    );
  }

  const fileResponse = await fetchFn(selected.file.link, { signal: params.signal });
  if (!fileResponse.ok) {
    throw mapHttpError('pexels', fileResponse.status, fileResponse.statusText, context);
  }
  const buf = Buffer.from(await fileResponse.arrayBuffer());
  if (!isProbablyMp4OrVideoBytes(buf)) {
    throw new NonTransientStageError(`Pexels video ${selected.video.id} returned invalid media payload`, undefined, context);
  }
  const clipPath = path.join(STOCK_FOOTAGE_TMP_DIR, `${randomUUID()}.mp4`);
  await fs.writeFile(clipPath, buf);

  return {
    clipPath,
    durationSeconds: selected.video.duration,
    sourceId: String(selected.video.id),
    sourceUrl: selected.video.url,
    costUsd: '0.000000',
    provider: 'pexels',
    ...(selected.video.image && { thumbnailUrl: selected.video.image }),
    ...(selected.file.width && { width: selected.file.width }),
    ...(selected.file.height && { height: selected.file.height }),
  };
}

async function searchViaPixabay(
  params: SearchClipParams,
  apiKey: string,
  fetchFn: typeof fetch,
  validateThumbnail: boolean,
): Promise<StockClip> {
  const context = { provider: 'pixabay' as const };
  const orientation = params.orientation ?? 'landscape';
  const url = new URL(PIXABAY_SEARCH_URL);
  url.searchParams.set('key', apiKey);
  url.searchParams.set('q', params.query);
  url.searchParams.set('video_type', 'film');
  url.searchParams.set('safesearch', 'true');
  url.searchParams.set('per_page', '15');

  const searchResponse = await fetchFn(url, { signal: params.signal });
  if (!searchResponse.ok) {
    throw mapHttpError('pixabay', searchResponse.status, searchResponse.statusText, context);
  }
  const data = (await searchResponse.json()) as PixabaySearchResponse;
  const exclude = new Set(params.excludeSourceIds ?? []);

  let selected: { hit: PixabayVideoHit; variant: PixabayVideoVariant } | undefined;
  let lastRejectionReason = '';
  for (const hit of data.hits ?? []) {
    const sourceId = `pixabay:${hit.id}`;
    if (exclude.has(sourceId) || exclude.has(String(hit.id))) continue;
    const variant = pickBestPixabayVariant(hit, orientation);
    if (!variant) {
      lastRejectionReason = `Pixabay video ${hit.id} has no usable video stream`;
      continue;
    }
    const validation = validateStockCandidate({
      width: variant.width,
      height: variant.height,
      durationSeconds: hit.duration,
      minDurationSeconds: params.minDurationSeconds,
      orientation,
      tagsOrTitle: hit.tags,
      sourceUrl: hit.pageURL,
    });
    if (!validation.ok) {
      lastRejectionReason = validation.reason;
      continue;
    }
    if (validateThumbnail && !(await verifyThumbnailReachable(variant.thumbnail, fetchFn, params.signal))) {
      lastRejectionReason = `Pixabay video ${hit.id} thumbnail failed validation`;
      continue;
    }
    selected = { hit, variant };
    break;
  }

  if (!selected) {
    throw new NonTransientStageError(
      (data.hits?.length ?? 0) > 0
        ? `Pixabay search for query '${params.query}' yielded no valid unused clip (${lastRejectionReason || 'all candidates excluded'})`
        : `Pixabay search returned no results for query '${params.query}'`,
      undefined,
      context,
    );
  }

  const fileResponse = await fetchFn(selected.variant.url, { signal: params.signal });
  if (!fileResponse.ok) {
    throw mapHttpError('pixabay', fileResponse.status, fileResponse.statusText, context);
  }
  const buf = Buffer.from(await fileResponse.arrayBuffer());
  if (!isProbablyMp4OrVideoBytes(buf)) {
    throw new NonTransientStageError(`Pixabay video ${selected.hit.id} returned invalid media payload`, undefined, context);
  }
  const clipPath = path.join(STOCK_FOOTAGE_TMP_DIR, `${randomUUID()}.mp4`);
  await fs.writeFile(clipPath, buf);

  return {
    clipPath,
    durationSeconds: selected.hit.duration,
    sourceId: `pixabay:${selected.hit.id}`,
    sourceUrl: selected.hit.pageURL,
    costUsd: '0.000000',
    provider: 'pixabay',
    ...(selected.variant.thumbnail && { thumbnailUrl: selected.variant.thumbnail }),
    width: selected.variant.width,
    height: selected.variant.height,
  };
}

export async function searchAndDownloadClipViaProvider(
  params: SearchClipParams,
  options: StockClientOptions = {},
): Promise<StockClip> {
  await ensureTmpDir();
  const pexelsKey = (options.pexelsApiKey ?? env.PEXELS_API_KEY)?.trim();
  const pixabayKey = (options.pixabayApiKey ?? env.PIXABAY_API_KEY)?.trim();
  const fetchFn = options.fetchFn ?? fetch;
  const validateThumbnail = options.validateThumbnail ?? false;

  if (!pexelsKey && !pixabayKey) {
    throw new NonTransientStageError(
      'Neither PEXELS_API_KEY nor PIXABAY_API_KEY is configured for stock footage.',
      undefined,
      { provider: 'pexels', recoveryKind: 'missing_credential' },
    );
  }

  try {
    if (pexelsKey) {
      return await searchViaPexels(params, pexelsKey, fetchFn, validateThumbnail);
    }
    return await searchViaPixabay(params, pixabayKey!, fetchFn, validateThumbnail);
  } catch (error) {
    if (error instanceof TransientStageError || error instanceof NonTransientStageError) throw error;
    throw new NonTransientStageError(
      'Stock footage API call failed with an unrecognized error',
      error,
      { provider: pexelsKey ? 'pexels' : 'pixabay' },
    );
  }
}
