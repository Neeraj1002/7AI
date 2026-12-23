import OpenAI from 'openai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { RunCancelledError } from '../run-pipeline/cancellation-registry';
import { priceStill, resolveImagePricing } from './registry';
import { STILL_SIZE_PORTRAIT, STILL_QUALITY_DEFAULT, type StillQuality, type StillSize } from './sizes';
import { stillCacheKey, stillCachePath, cachedStillExists, fileSha256, adoptSharedStill, publishSharedStill } from './cache';
import type { GenerateStillsParams, GeneratedStillsResult } from './types';
import { DATA_DIR } from '../config/paths';

// The only file allowed to touch OpenAI's image-generation endpoint — same
// boundary pattern as llm/media/stock-footage/publishing's client.ts files.
// Reuses the OPENAI_API_KEY credential already configured for media/ (see
// registry.ts's comment for the real provider decision this task made).

let client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!client) {
    client = new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 });
  }
  return client;
}

const AI_VISUALS_TMP_DIR = path.resolve(DATA_DIR, 'ai-visuals-tmp');

async function ensureTmpDir(): Promise<void> {
  await fs.mkdir(AI_VISUALS_TMP_DIR, { recursive: true });
}

function mapOpenAiError(error: unknown, context: Record<string, unknown>): Error {
  if (error instanceof OpenAI.APIError) {
    context.statusCode = error.status;
    context.providerErrorMessage = error.message;
    if (typeof error.code === 'string') context.providerErrorCode = error.code;
    if (error.code === 'insufficient_quota') {
      context.recoveryKind = 'provider_capacity';
      return new NonTransientStageError(`OpenAI image capacity exhausted: ${error.message}`, error, context);
    }
    if (error.status === 401 || error.status === 403) {
      context.recoveryKind = 'provider_auth';
      return new NonTransientStageError(`OpenAI rejected our credentials: ${error.message}`, error, context);
    }
    if (error.status !== undefined && (error.status === 429 || error.status >= 500)) {
      if (error.status === 429) context.recoveryKind = 'rate_limit_exhausted';
      return new TransientStageError(`OpenAI image generation failed (retryable): ${error.message}`, error, context);
    }
    return new NonTransientStageError(`OpenAI image generation failed: ${error.message}`, error, context);
  }
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  context.rawErrorMessage = detail;
  const isTransientConnection =
    error instanceof Error &&
    /APIConnection|Timeout|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|UND_ERR_|fetch failed|socket hang up/i.test(
      `${error.name} ${error.message}`,
    );
  if (isTransientConnection) {
    return new TransientStageError(`OpenAI image generation failed (retryable connection error): ${detail}`, error, context);
  }
  return new NonTransientStageError(`OpenAI image generation failed (${detail})`, error, context);
}

// Portrait, closest of the GPT image models' fixed sizes to the project's
// 1080x1920 target — the shared scale/crop step in video-generation/index.ts
// already handles the exact-size mismatch, the same way it already does for
// stock-footage clips that don't natively match 1080x1920 either.
// (Sprint 4 Task 9: the sizes now live in ./sizes.ts; portrait stays the default.)

// Sprint 4 Task 8 (R6) — measured on a real run: this org's gpt-image limit is
// 5 images/minute, and the faster default pacing sends 6-20 per attempt. A 429
// on still 17 of 18 must not throw away (and re-bill) the 16 already generated,
// which is what letting it propagate to the pipeline-level retry would do. So
// a rate limit is waited out per still, honouring the provider's own hint.
const RATE_LIMIT_MAX_ATTEMPTS = 10;
const RATE_LIMIT_DEFAULT_WAIT_MS = 15_000;
const RATE_LIMIT_BASE_WAIT_MS = 10_000;
const RATE_LIMIT_MAX_WAIT_MS = 60_000;
const RATE_LIMIT_MAX_JITTER_MS = 3_000;
const DEFAULT_ADAPTIVE_INTERVAL_MS = 12_000;

export function rateLimitWaitMs(message: string): number {
  const m = /try again in (\d+(?:\.\d+)?)\s*(ms|s)(?![a-z])/i.exec(message);
  if (!m) return RATE_LIMIT_DEFAULT_WAIT_MS;
  const value = parseFloat(m[1]);
  // +1s of slack: the hint is the time until one slot frees, not a guarantee.
  return Math.ceil((m[2].toLowerCase() === 'ms' ? value : value * 1000) + 1000);
}

/**
 * Sleeps for `ms` milliseconds, rejecting immediately with `RunCancelledError`
 * if `signal` is already aborted or aborts during the wait.
 */
export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new RunCancelledError('Still generation aborted'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new RunCancelledError('Still generation aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function readRetryAfterMs(error: InstanceType<typeof OpenAI.APIError>): number {
  const headers = (error as { headers?: unknown }).headers;
  if (!headers || typeof headers !== 'object') return 0;
  let raw: string | null | undefined;
  if (typeof (headers as { get?: unknown }).get === 'function') {
    raw = (headers as { get: (k: string) => string | null }).get('retry-after');
  } else {
    const rec = headers as Record<string, unknown>;
    const v = rec['retry-after'] ?? rec['Retry-After'];
    if (typeof v === 'string') raw = v;
  }
  if (!raw) return 0;
  const sec = Number(raw.trim());
  return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec * 1000) : 0;
}

export function computeRateLimitBackoffMs(
  attempt: number,
  error: InstanceType<typeof OpenAI.APIError>,
  jitterFn?: () => number,
): number {
  const expWait = Math.min(RATE_LIMIT_MAX_WAIT_MS, RATE_LIMIT_BASE_WAIT_MS * 2 ** (attempt - 1));
  const headerWait = readRetryAfterMs(error);
  const hasMsgHint = /try again in (\d+(?:\.\d+)?)\s*(ms|s)(?![a-z])/i.test(error.message);
  const hintWait = Math.max(headerWait, hasMsgHint ? rateLimitWaitMs(error.message) : 0);
  const jitter = jitterFn ? jitterFn() : Math.floor(Math.random() * (RATE_LIMIT_MAX_JITTER_MS + 1));
  return Math.max(hintWait, expWait) + jitter;
}

type RateLimitRetryOptions = {
  signal?: AbortSignal;
  jitterMs?: () => number;
  onRateLimited?: () => void;
};

async function withRateLimitRetry<T>(
  fn: () => Promise<T>,
  label: string,
  options: RateLimitRetryOptions,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    if (options.signal?.aborted) throw new RunCancelledError('Still generation aborted');
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof OpenAI.APIError &&
        error.status === 429 &&
        error.code !== 'insufficient_quota' &&
        attempt < RATE_LIMIT_MAX_ATTEMPTS
      ) {
        options.onRateLimited?.();
        const waitMs = computeRateLimitBackoffMs(attempt, error, options.jitterMs);
        console.warn(
          `[ai-visuals] rate limited ${label} (attempt ${attempt}/${RATE_LIMIT_MAX_ATTEMPTS}) — waiting ${(waitMs / 1000).toFixed(1)}s, keeping stills generated so far`,
        );
        await sleepWithAbort(waitMs, options.signal);
        continue;
      }
      throw error;
    }
  }
}

async function generateOneStill(
  model: string,
  prompt: string,
  size: StillSize,
  quality: StillQuality = STILL_QUALITY_DEFAULT,
  idempotencyKey?: string,
  retryOptions: RateLimitRetryOptions = {},
): Promise<OpenAI.Images.ImagesResponse> {
  const body = {
    model,
    prompt,
    size,
    quality,
    n: 1 as const,
  };
  return withRateLimitRetry(
    () =>
      (idempotencyKey
        ? getClient().images.generate(body, { idempotencyKey })
        : getClient().images.generate(body)) as Promise<OpenAI.Images.ImagesResponse>,
    'on generate',
    retryOptions,
  );
}

async function editOneStill(
  model: string,
  prompt: string,
  referenceImagePath: string,
  size: StillSize,
  quality: StillQuality = STILL_QUALITY_DEFAULT,
  idempotencyKey?: string,
  retryOptions: RateLimitRetryOptions = {},
): Promise<OpenAI.Images.ImagesResponse> {
  const imageBytes = await fs.readFile(referenceImagePath);
  return withRateLimitRetry(
    async () => {
      const imageFile = await OpenAI.toFile(imageBytes, path.basename(referenceImagePath), { type: 'image/png' });
      const body = {
        model,
        image: imageFile,
        prompt,
        size,
        quality,
        n: 1 as const,
      };
      return (await (idempotencyKey
        ? getClient().images.edit(body, { idempotencyKey })
        : getClient().images.edit(body))) as OpenAI.Images.ImagesResponse;
    },
    'on edit',
    retryOptions,
  );
}

export async function generateStillsViaProvider(
  params: GenerateStillsParams & { model: string },
): Promise<GeneratedStillsResult> {
  await ensureTmpDir();
  const context = { provider: 'openai', model: params.model };
  const pricing = resolveImagePricing(params.model);

  // Declared outside the try so a failure part-way still reports what the
  // stills already generated cost (Bugs Closure 2, P5): they were billed.
  const imagePaths: string[] = [];
  let totalCostUsd = 0;
  try {

    // One request per still, not a single n>1 call — OpenAI's images.generate
    // applies one prompt to all n images in a batch; each still here needs
    // its own distinct scene description from the production plan.
    let skippedPromptCount = 0;
    let cachedCount = 0;
    const promptIndexes: number[] = [];
    const size = params.size ?? STILL_SIZE_PORTRAIT;
    if (params.cacheDir) await fs.mkdir(params.cacheDir, { recursive: true });
    const total = params.scenePrompts.length;
    let finished = 0;
    const now = params.now ?? Date.now;
    let adaptiveIntervalMs = params.minIntervalMs ?? 0;
    let lastRequestAt = 0;
    const retryOptions: RateLimitRetryOptions = {
      signal: params.signal,
      jitterMs: params.jitterMs,
      onRateLimited: () => {
        adaptiveIntervalMs = Math.max(adaptiveIntervalMs, params.adaptiveMinIntervalMs ?? DEFAULT_ADAPTIVE_INTERVAL_MS);
      },
    };
    const anchorByGroup = new Map<string, { imagePath: string; sha256: string; blocked?: boolean }>();
    params.onProgress?.({ done: 0, total });
    for (let index = 0; index < params.scenePrompts.length; index += 1) {
      if (params.signal?.aborted) throw new RunCancelledError('Still generation aborted');
      const prompt = params.scenePrompts[index];
      const ref = params.sceneRefs?.[index];
      let resolvedRefPath = ref?.referenceImagePath;
      let referenceImageSha256: string | undefined;

      if (!resolvedRefPath && ref?.continuityGroup && !ref.isAnchor) {
        const anchor = anchorByGroup.get(ref.continuityGroup);
        if (anchor?.blocked) {
          skippedPromptCount += 1;
          finished += 1;
          params.onProgress?.({ done: finished, total });
          console.warn(`[ai-visuals] still skipped — continuity anchor '${ref.continuityGroup}' was moderation_blocked`);
          continue;
        }
        if (anchor) {
          resolvedRefPath = anchor.imagePath;
          referenceImageSha256 = anchor.sha256;
        }
      }
      if (resolvedRefPath && !referenceImageSha256) {
        referenceImageSha256 = await fileSha256(resolvedRefPath);
      }

      // Sprint 4 Task 9 (R5.4): a still already paid for (an earlier attempt, a restart) costs nothing.
      const sceneQuality = params.perSceneQuality?.[index] ?? params.quality ?? STILL_QUALITY_DEFAULT;
      const repairNonce = params.repairNonces?.[index];
      const cacheKey = stillCacheKey({
        model: params.model,
        size,
        quality: sceneQuality,
        prompt,
        ...(referenceImageSha256 && { referenceImageSha256 }),
        ...(repairNonce && { repairNonce }),
      });
      const cachePath = params.cacheDir ? stillCachePath(params.cacheDir, cacheKey) : undefined;
      // P4-T4: shared cross-run cache — never for a repair (repairNonce) prompt.
      const sharedPath = params.sharedCacheDir && !repairNonce ? stillCachePath(params.sharedCacheDir, cacheKey) : undefined;
      if (cachePath && sharedPath && !(await cachedStillExists(cachePath))) {
        await adoptSharedStill(sharedPath, cachePath);
      }
      if (cachePath && (await cachedStillExists(cachePath)) &&
        (!params.validateCachedStill || await params.validateCachedStill(cachePath))) {
        imagePaths.push(cachePath);
        promptIndexes.push(index);
        if (ref?.continuityGroup && (!anchorByGroup.has(ref.continuityGroup) || ref.isAnchor)) {
          anchorByGroup.set(ref.continuityGroup, { imagePath: cachePath, sha256: await fileSha256(cachePath) });
        }
        cachedCount += 1;
        finished += 1;
        params.onProgress?.({ done: finished, total });
        continue;
      }
      const idempotencyKey = params.idempotencyKeys?.[index];
      await params.onBeforeStillDispatch?.({ index, prompt, idempotencyKey });
      if (adaptiveIntervalMs > 0 && lastRequestAt > 0) {
        const elapsed = now() - lastRequestAt;
        if (elapsed < adaptiveIntervalMs) {
          await sleepWithAbort(adaptiveIntervalMs - elapsed, params.signal);
        }
      }
      let response: OpenAI.Images.ImagesResponse;
      try {
        response = resolvedRefPath
          ? await editOneStill(params.model, prompt, resolvedRefPath, size, sceneQuality, idempotencyKey, retryOptions)
          : await generateOneStill(params.model, prompt, size, sceneQuality, idempotencyKey, retryOptions);
        lastRequestAt = now();
      } catch (error) {
        // A provider safety refusal of one scene (e.g. a minor in a medical
        // setting) is a property of that prompt, not an outage: skip the still
        // and keep the rest. Not billed, so not added to the cost either.
        if (error instanceof OpenAI.APIError && error.code === 'moderation_blocked') {
          if (ref?.continuityGroup && (!anchorByGroup.has(ref.continuityGroup) || ref.isAnchor)) {
            anchorByGroup.set(ref.continuityGroup, { imagePath: '', sha256: '', blocked: true });
          }
          skippedPromptCount += 1;
          finished += 1;
          params.onProgress?.({ done: finished, total });
          console.warn(`[ai-visuals] still skipped — provider safety system blocked prompt: ${prompt.slice(0, 120)}`);
          continue;
        }
        throw error;
      }
      const image = response.data?.[0];
      if (!image?.b64_json) {
        throw new NonTransientStageError('OpenAI image generation returned no usable image data', undefined, context);
      }
      const imagePath = cachePath ?? path.join(AI_VISUALS_TMP_DIR, `${randomUUID()}.png`);
      // Write within the destination directory and publish with one rename:
      // a killed process never leaves a half-written image that looks cached.
      const partial = `${imagePath}.${randomUUID()}.partial`;
      const pngBuffer = Buffer.from(image.b64_json, 'base64');
      try {
        // Flush to disk before the rename: the response is paid for, so a crash after this
        // point must leave a complete cached still for the restart to reuse.
        const handle = await fs.open(partial, 'wx');
        try {
          await handle.writeFile(pngBuffer);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await fs.rename(partial, imagePath);
      } finally {
        await fs.unlink(partial).catch(() => undefined);
      }
      if (ref?.continuityGroup && (!anchorByGroup.has(ref.continuityGroup) || ref.isAnchor)) {
        anchorByGroup.set(ref.continuityGroup, { imagePath, sha256: await fileSha256(imagePath) });
      }
      if (sharedPath && cachePath) await publishSharedStill(cachePath, sharedPath);
      imagePaths.push(imagePath);
      promptIndexes.push(index);
      const stillCostUsd = priceStill(pricing, response.usage);
      totalCostUsd += stillCostUsd;
      finished += 1;
      params.onProgress?.({ done: finished, total });
      const requestId = (response as { _request_id?: string | null })._request_id ?? idempotencyKey;
      await params.onStillGenerated?.({
        index,
        costUsd: stillCostUsd,
        model: params.model,
        ...(requestId !== undefined && { requestId }),
      });
    }

    if (imagePaths.length === 0) {
      throw new NonTransientStageError(
        `OpenAI image generation: every one of the ${params.scenePrompts.length} scene prompts was blocked by the provider's safety system`,
        undefined,
        context,
      );
    }

    return {
      imagePaths,
      provider: 'openai',
      model: params.model,
      costUsd: totalCostUsd.toFixed(6),
      ...(skippedPromptCount > 0 && { skippedPromptCount }),
      ...(params.cacheDir && { cachedCount, promptIndexes }),
    };
  } catch (error) {
    if (error instanceof RunCancelledError) throw error;
    const partial = { partialStillCount: imagePaths.length, partialCostUsd: totalCostUsd.toFixed(6) };
    if (error instanceof TransientStageError || error instanceof NonTransientStageError) {
      // Merge into the thrower's own context (the retry logic reads the class, not this).
      (error as { context?: Record<string, unknown> }).context = { ...error.context, ...partial };
      throw error;
    }
    throw mapOpenAiError(error, { ...context, ...partial });
  }
}
