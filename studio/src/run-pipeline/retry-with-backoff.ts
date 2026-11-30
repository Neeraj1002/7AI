// Retry / circuit-breaker wrapper — BUSINESS_LOGIC.md Section 4.
// Defined now as reusable middleware; only the `intake` stage exercises it this
// week, since it's the only stage that makes a real external (LLM) call.

import { RunCancelledError } from './cancellation-registry';

// Optional extra context a thrower can attach — e.g. studio/src/llm/client.ts
// attaches { provider, model } so a caller that needs to write a UsageEvent
// row on failure (Week 2 Task 4) doesn't have to re-resolve the registry.
export type StageErrorContext = Record<string, unknown>;

// Persisted by stage-failure.ts when a stopped attempt can safely be resumed
// after an operator changes capacity or a run limit. This is deliberately a
// narrow recovery affordance, not a general "retry forever" flag.
export const RECOVERABLE_FAILURE_KINDS = [
  'spend_limit',
  'provider_capacity',
  'rate_limit_exhausted',
  // Sprint 5 Task 8 (R4): a provider rejected our key; the run waits for a fix and a Retry.
  'provider_auth',
] as const;
export type RecoverableFailureKind = (typeof RECOVERABLE_FAILURE_KINDS)[number];

// Transient failures (timeout, rate limit, 5xx) retry with exponential backoff.
export class TransientStageError extends Error {
  constructor(message: string, readonly cause?: unknown, readonly context?: StageErrorContext) {
    super(message);
    this.name = 'TransientStageError';
  }
}

// Non-transient failures (a 4xx validation error, an unparseable brief) do not
// retry — they fail immediately and the caller routes the run to `needs_attention`.
export class NonTransientStageError extends Error {
  constructor(message: string, readonly cause?: unknown, readonly context?: StageErrorContext) {
    super(message);
    this.name = 'NonTransientStageError';
  }
}

// Thrown once the retry cap is exhausted — the hard cap on total retries within a
// single stage attempt. A separate cap on regeneration loops between stages
// (e.g. Video Review failing back to Video Generation) is defined here as a
// constant for later weeks; there's no regeneration loop to exercise yet since
// Week 1 only has one real stage.
export class CircuitBreakerTrippedError extends Error {
  constructor(message: string, readonly lastError: unknown) {
    super(message);
    this.name = 'CircuitBreakerTrippedError';
  }
}

// Pulls the context a thrower attached (e.g. client.ts's { provider, model })
// off a stage error, if any — used by callers that need to log something
// (e.g. a UsageEvent row, Week 2 Task 4) even for a failed attempt.
export function getStageErrorContext(error: unknown): StageErrorContext | undefined {
  if (error instanceof TransientStageError || error instanceof NonTransientStageError) {
    return error.context;
  }
  if (error instanceof CircuitBreakerTrippedError) {
    return getStageErrorContext(error.lastError);
  }
  return undefined;
}

export function recoverableFailureKind(error: unknown): RecoverableFailureKind | undefined {
  const value = getStageErrorContext(error)?.recoveryKind;
  if (value === 'rate_limit_exhausted' && !(error instanceof CircuitBreakerTrippedError)) return undefined;
  return typeof value === 'string' && (RECOVERABLE_FAILURE_KINDS as readonly string[]).includes(value)
    ? value as RecoverableFailureKind
    : undefined;
}

export const MAX_RETRIES_PER_STAGE = 3;
export const BASE_BACKOFF_MS = 500;
export const MAX_REGENERATION_LOOPS = 2;

export type RetryOptions = {
  maxRetries?: number;
  baseDelayMs?: number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Runs `fn` (one stage attempt), retrying on TransientStageError with exponential
// backoff up to `maxRetries` times. A NonTransientStageError propagates
// immediately without retrying. Once retries are exhausted, throws
// CircuitBreakerTrippedError — the caller (state-machine.ts) routes that to
// `needs_attention`, per the transition table.
export async function withRetryAndCircuitBreaker<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? MAX_RETRIES_PER_STAGE;
  const baseDelayMs = options.baseDelayMs ?? BASE_BACKOFF_MS;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      if (error instanceof NonTransientStageError || error instanceof RunCancelledError || (error instanceof Error && error.name === 'AbortError')) {
        throw error;
      }
      lastError = error;
      // LLM Registry task (R5): callLLM already retried this transient failure with backoff and its own
      // ceiling (at most two extra provider calls per stage call); running the stage again would stack a
      // second round of retries on top, so the breaker trips now.
      if (error instanceof TransientStageError && error.context?.llmRetriesSpent === true) {
        throw new CircuitBreakerTrippedError(`Stage attempt failed after ${attempt} attempt${attempt === 1 ? '' : 's'} (the model call was already retried)`, lastError);
      }
      if (attempt < maxRetries) {
        await sleep(baseDelayMs * 2 ** (attempt - 1));
      }
    }
  }

  throw new CircuitBreakerTrippedError(
    `Stage attempt failed after ${maxRetries} retries`,
    lastError,
  );
}
