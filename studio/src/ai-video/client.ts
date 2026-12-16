import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { RunCancelledError } from '../run-pipeline/cancellation-registry';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import {
  AI_VIDEO_CACHE_ROOT,
  cachedVideoExists,
  fileSha256,
  videoCacheKey,
  videoCachePath,
} from './cache';
import {
  estimateVideoClipCostUsd,
  resolveClipResolution,
  resolveVideoModel,
  snapDurationForModel,
} from './registry';
export { snapDurationForModel };
import type {
  AiVideoModelKey,
  VideoClipMode,
  VideoClipRequest,
  VideoClipResolution,
  VideoClipResult,
} from './types';

// Single boundary for fal.ai queue requests (text-to-video & image-to-video).
// Call sites must go through studio/src/ai-video/index.ts.

const FAL_QUEUE_BASE_URL = 'https://queue.fal.run';
const DEFAULT_POLL_INITIAL_MS = 1_500;
const DEFAULT_POLL_MAX_MS = 8_000;
const DEFAULT_POLL_TIMEOUT_MS = 240_000;
const DEFAULT_SUBMIT_MAX_ATTEMPTS = 3;

export type FalQueueClientOptions = {
  apiKey?: string;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>;
  pollInitialDelayMs?: number;
  pollMaxDelayMs?: number;
  pollTimeoutMs?: number;
  submitMaxAttempts?: number;
};

type FalQueueSubmitResponse = {
  request_id?: string;
  status_url?: string;
  response_url?: string;
  cancel_url?: string;
};

type FalQueueStatusResponse = {
  status?: string;
  error?: string | { message?: string; code?: string };
  logs?: Array<{ message?: string }>;
};

type FalVideoOutputResponse = {
  video?: { url?: string; content_type?: string };
  data?: { video?: { url?: string; content_type?: string } };
  error?: string | { message?: string };
};

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new RunCancelledError('AI video generation aborted'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RunCancelledError('AI video generation aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isModerationMessage(message: string): boolean {
  return /\b(moderation|nsfw|safety|content[_\s-]?policy|violat|prohibited|rejected\s+by\s+safety|flagged)\b/i.test(
    message,
  );
}

function isQuotaOrBillingMessage(message: string): boolean {
  return /\b(insufficient|quota|credit|balance|exhausted|billing|payment\s+required)\b/i.test(message);
}

function mapFalHttpError(
  status: number,
  bodyText: string,
  context: Record<string, unknown>,
): Error {
  const snippet = bodyText.trim().slice(0, 400);
  const fullContext = { ...context, statusCode: status, providerErrorMessage: snippet };

  if (status === 401 || status === 403) {
    return new NonTransientStageError(
      `fal.ai rejected credentials (${status}): ${snippet || 'Unauthorized'}`,
      undefined,
      { ...fullContext, recoveryKind: 'provider_auth' },
    );
  }
  if (status === 402 || isQuotaOrBillingMessage(snippet)) {
    return new NonTransientStageError(
      `fal.ai capacity/credits exhausted (${status}): ${snippet}`,
      undefined,
      { ...fullContext, recoveryKind: 'provider_capacity' },
    );
  }
  if (isModerationMessage(snippet)) {
    return new NonTransientStageError(
      `fal.ai content moderation rejected prompt (${status}): ${snippet}`,
      undefined,
      { ...fullContext, recoveryKind: 'content_moderation' },
    );
  }
  if (status === 429) {
    return new TransientStageError(
      `fal.ai rate limit (429): ${snippet || 'Too Many Requests'}`,
      undefined,
      { ...fullContext, recoveryKind: 'rate_limit_exhausted' },
    );
  }
  if (status >= 500 || status === 408) {
    return new TransientStageError(
      `fal.ai server error (${status}): ${snippet || 'Server error'}`,
      undefined,
      { ...fullContext, recoveryKind: 'provider_unavailable' },
    );
  }
  return new NonTransientStageError(
    `fal.ai request rejected (${status}): ${snippet || 'Bad request'}`,
    undefined,
    { ...fullContext, recoveryKind: 'invalid_request' },
  );
}

function normalizeProviderFailure(error: unknown, context: Record<string, unknown>): Error {
  if (
    error instanceof RunCancelledError ||
    error instanceof TransientStageError ||
    error instanceof NonTransientStageError
  ) {
    return error;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new RunCancelledError('AI video generation aborted');
  }
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const isTransient =
    error instanceof Error &&
    /Timeout|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|UND_ERR_|fetch failed|socket hang up|network/i.test(
      detail,
    );
  if (isTransient) {
    return new TransientStageError(
      `fal.ai transient connection error: ${detail}`,
      error,
      { ...context, recoveryKind: 'network_transient' },
    );
  }
  return new NonTransientStageError(`fal.ai request failed: ${detail}`, error, context);
}

export function resolveFalEndpoint(modelKey: AiVideoModelKey, mode: VideoClipMode): string {
  const base = resolveVideoModel(modelKey).model;
  if (modelKey === 'kling-pro') {
    return mode === 'image-to-video' ? `${base}/image-to-video` : `${base}/text-to-video`;
  }
  return mode === 'image-to-video' ? `${base}/image-to-video` : base;
}

async function encodeImageAsDataUri(imagePath: string): Promise<string> {
  const bytes = await fs.readFile(imagePath);
  if (bytes.length === 0) {
    throw new NonTransientStageError(`Reference image is empty: ${imagePath}`, undefined, {
      recoveryKind: 'invalid_request',
    });
  }
  const ext = path.extname(imagePath).toLowerCase();
  const mime =
    ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.webp'
        ? 'image/webp'
        : 'image/png';
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

export function buildFalInputPayload(params: {
  modelKey: AiVideoModelKey;
  mode: VideoClipMode;
  prompt: string;
  durationSec: number;
  aspectRatio: '16:9' | '9:16';
  resolution?: VideoClipResolution;
  audio: boolean;
  referenceImageDataUri?: string;
}): Record<string, unknown> {
  const snappedDuration = snapDurationForModel(params.modelKey, params.durationSec);
  if (params.modelKey === 'kling-pro') {
    return {
      prompt: params.prompt,
      duration: String(snappedDuration),
      generate_audio: params.audio,
      ...(params.mode === 'image-to-video'
        ? { start_image_url: params.referenceImageDataUri }
        : { aspect_ratio: params.aspectRatio }),
    };
  }
  const resolution = resolveClipResolution(params.modelKey, params.resolution);
  return {
    prompt: params.prompt,
    duration: `${snappedDuration}s`,
    aspect_ratio: params.aspectRatio,
    ...(resolution && { resolution }),
    generate_audio: params.audio,
    ...(params.mode === 'image-to-video' ? { image_url: params.referenceImageDataUri } : {}),
  };
}

async function atomicWriteFile(destPath: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(destPath), { recursive: true });
  const partial = `${destPath}.${randomUUID()}.partial`;
  try {
    const handle = await fs.open(partial, 'wx');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(partial, destPath);
  } finally {
    await fs.unlink(partial).catch(() => undefined);
  }
}

function extractErrorMessage(errField: FalQueueStatusResponse['error']): string {
  if (!errField) return '';
  if (typeof errField === 'string') return errField;
  return errField.message ?? errField.code ?? JSON.stringify(errField);
}

export async function generateVideoClipViaProvider(
  req: VideoClipRequest,
  options: FalQueueClientOptions = {},
): Promise<VideoClipResult> {
  const modelKey: AiVideoModelKey = req.model ?? 'veo-lite';
  const entry = resolveVideoModel(modelKey);
  const aspectRatio = req.aspectRatio ?? '16:9';
  const resolution = resolveClipResolution(modelKey, req.resolution);
  const audio = req.audio ?? false;
  const effectiveDurationSec = snapDurationForModel(modelKey, req.durationSec);
  const endpoint = resolveFalEndpoint(modelKey, req.mode);
  const context: Record<string, unknown> = {
    provider: 'fal',
    model: entry.model,
    modelKey,
    mode: req.mode,
    endpoint,
  };

  if (req.signal?.aborted) {
    throw new RunCancelledError('AI video generation aborted');
  }
  if (req.mode === 'image-to-video' && !req.referenceImagePath) {
    throw new NonTransientStageError('image-to-video mode requires referenceImagePath', undefined, context);
  }

  const referenceImageSha256 =
    req.mode === 'image-to-video' && req.referenceImagePath
      ? await fileSha256(req.referenceImagePath)
      : undefined;

  const contentHash = videoCacheKey({
    provider: entry.provider,
    model: entry.model,
    mode: req.mode,
    prompt: req.prompt,
    durationSec: effectiveDurationSec,
    aspectRatio,
    ...(resolution && { resolution }),
    audio,
    ...(referenceImageSha256 && { referenceImageSha256 }),
    ...(req.repairNonce && { repairNonce: req.repairNonce }),
  });

  const cacheDir = req.cacheDir ?? AI_VIDEO_CACHE_ROOT;
  const cachePath = videoCachePath(cacheDir, contentHash);
  if (await cachedVideoExists(cachePath)) {
    return {
      videoPath: cachePath,
      provider: entry.provider,
      model: entry.model,
      modelKey,
      durationSec: effectiveDurationSec,
      ...(resolution && { resolution }),
      audio,
      costUsd: '0.000000',
      cached: true,
      contentHash,
    };
  }

  const apiKey = (options.apiKey ?? env.FAL_KEY)?.trim();
  if (!apiKey) {
    throw new NonTransientStageError(
      'FAL_KEY is not configured. Set it in studio/.env.local (or .env in production) or enable AI_VIDEO_STUB=1.',
      undefined,
      { ...context, recoveryKind: 'missing_credential' },
    );
  }

  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn = options.sleepFn ?? sleepWithAbort;
  const pollInitialMs = options.pollInitialDelayMs ?? DEFAULT_POLL_INITIAL_MS;
  const pollMaxMs = options.pollMaxDelayMs ?? DEFAULT_POLL_MAX_MS;
  const pollTimeoutMs = options.pollTimeoutMs ?? DEFAULT_POLL_TIMEOUT_MS;
  const submitMaxAttempts = options.submitMaxAttempts ?? DEFAULT_SUBMIT_MAX_ATTEMPTS;

  const referenceImageDataUri =
    req.mode === 'image-to-video' && req.referenceImagePath
      ? await encodeImageAsDataUri(req.referenceImagePath)
      : undefined;

  const payload = buildFalInputPayload({
    modelKey,
    mode: req.mode,
    prompt: req.prompt,
    durationSec: effectiveDurationSec,
    aspectRatio,
    ...(resolution && { resolution }),
    audio,
    referenceImageDataUri,
  });

  const authHeaders: Record<string, string> = {
    Authorization: `Key ${apiKey}`,
    'Content-Type': 'application/json',
    ...(req.idempotencyKey ? { 'X-Idempotency-Key': req.idempotencyKey } : {}),
  };

  try {
    // 1. Submit job to fal.ai queue with transient retry/backoff
    let submitRes: FalQueueSubmitResponse | undefined;
    const submitUrl = `${FAL_QUEUE_BASE_URL}/${endpoint}`;
    for (let attempt = 1; attempt <= submitMaxAttempts; attempt += 1) {
      if (req.signal?.aborted) throw new RunCancelledError('AI video generation aborted');
      const res = await fetchFn(submitUrl, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify(payload),
        signal: req.signal,
      });
      if (res.ok) {
        submitRes = (await res.json()) as FalQueueSubmitResponse;
        break;
      }
      const errBody = await res.text().catch(() => '');
      const mapped = mapFalHttpError(res.status, errBody, context);
      if (mapped instanceof TransientStageError && attempt < submitMaxAttempts) {
        const waitMs = Math.min(pollMaxMs, pollInitialMs * 2 ** (attempt - 1));
        await sleepFn(waitMs, req.signal);
        continue;
      }
      throw mapped;
    }

    if (!submitRes?.request_id) {
      throw new TransientStageError('fal.ai queue submit returned no request_id', undefined, context);
    }
    const requestId = submitRes.request_id;
    const statusUrl =
      submitRes.status_url ?? `${FAL_QUEUE_BASE_URL}/${endpoint}/requests/${requestId}/status`;
    const responseUrl =
      submitRes.response_url ?? `${FAL_QUEUE_BASE_URL}/${endpoint}/requests/${requestId}`;

    // 2. Poll queue status with exponential backoff until COMPLETED
    const startedAt = Date.now();
    let delayMs = pollInitialMs;
    while (true) {
      if (req.signal?.aborted) throw new RunCancelledError('AI video generation aborted');
      if (Date.now() - startedAt > pollTimeoutMs) {
        throw new TransientStageError(
          `fal.ai queue job ${requestId} timed out after ${pollTimeoutMs}ms`,
          undefined,
          { ...context, requestId, recoveryKind: 'queue_timeout' },
        );
      }

      const statusRes = await fetchFn(statusUrl, {
        method: 'GET',
        headers: { Authorization: `Key ${apiKey}` },
        signal: req.signal,
      });
      if (!statusRes.ok) {
        const errBody = await statusRes.text().catch(() => '');
        const mapped = mapFalHttpError(statusRes.status, errBody, { ...context, requestId });
        if (mapped instanceof TransientStageError) {
          await sleepFn(delayMs, req.signal);
          delayMs = Math.min(pollMaxMs, Math.round(delayMs * 1.5));
          continue;
        }
        throw mapped;
      }

      const statusJson = (await statusRes.json()) as FalQueueStatusResponse;
      const status = (statusJson.status ?? '').toUpperCase();
      if (status === 'COMPLETED') {
        break;
      }
      if (status === 'FAILED' || status === 'ERROR' || status === 'CANCELLED') {
        const errMsg = extractErrorMessage(statusJson.error) || `Queue job ended with status=${status}`;
        if (isModerationMessage(errMsg)) {
          throw new NonTransientStageError(
            `fal.ai content moderation rejected clip (${requestId}): ${errMsg}`,
            undefined,
            { ...context, requestId, recoveryKind: 'content_moderation' },
          );
        }
        if (isQuotaOrBillingMessage(errMsg)) {
          throw new NonTransientStageError(
            `fal.ai capacity/credits error (${requestId}): ${errMsg}`,
            undefined,
            { ...context, requestId, recoveryKind: 'provider_capacity' },
          );
        }
        throw new TransientStageError(
          `fal.ai queue job ${requestId} failed: ${errMsg}`,
          undefined,
          { ...context, requestId, recoveryKind: 'provider_unavailable' },
        );
      }

      await sleepFn(delayMs, req.signal);
      delayMs = Math.min(pollMaxMs, Math.round(delayMs * 1.5));
    }

    // 3. Fetch result payload & download MP4
    const resultRes = await fetchFn(responseUrl, {
      method: 'GET',
      headers: { Authorization: `Key ${apiKey}` },
      signal: req.signal,
    });
    if (!resultRes.ok) {
      const errBody = await resultRes.text().catch(() => '');
      throw mapFalHttpError(resultRes.status, errBody, { ...context, requestId });
    }
    const resultJson = (await resultRes.json()) as FalVideoOutputResponse;
    const videoUrl = resultJson.video?.url ?? resultJson.data?.video?.url;
    if (!videoUrl) {
      const errMsg = extractErrorMessage(resultJson.error);
      if (errMsg && isModerationMessage(errMsg)) {
        throw new NonTransientStageError(
          `fal.ai content moderation rejected output (${requestId}): ${errMsg}`,
          undefined,
          { ...context, requestId, recoveryKind: 'content_moderation' },
        );
      }
      throw new NonTransientStageError(
        `fal.ai response for ${requestId} contained no video URL${errMsg ? `: ${errMsg}` : ''}`,
        undefined,
        { ...context, requestId },
      );
    }

    const downloadRes = await fetchFn(videoUrl, { method: 'GET', signal: req.signal });
    if (!downloadRes.ok) {
      const errBody = await downloadRes.text().catch(() => '');
      throw mapFalHttpError(downloadRes.status, errBody, { ...context, requestId });
    }
    const videoBytes = Buffer.from(await downloadRes.arrayBuffer());
    if (videoBytes.length === 0) {
      throw new TransientStageError(
        `fal.ai downloaded empty video file for ${requestId}`,
        undefined,
        { ...context, requestId },
      );
    }

    await atomicWriteFile(cachePath, videoBytes);

    return {
      videoPath: cachePath,
      provider: entry.provider,
      model: entry.model,
      modelKey,
      durationSec: effectiveDurationSec,
      ...(resolution && { resolution }),
      audio,
      costUsd: estimateVideoClipCostUsd(modelKey, effectiveDurationSec, { resolution, audio }),
      cached: false,
      contentHash,
    };
  } catch (error) {
    throw normalizeProviderFailure(error, context);
  }
}
