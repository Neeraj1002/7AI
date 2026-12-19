import { generateText, streamText, APICallError, NoObjectGeneratedError, Output } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { env } from '../config/env';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { callGoogleGemini, deleteGeminiFile, MAX_GEMINI_FILE_BYTES, uploadGeminiFile } from './google-adapter';
export { MAX_GEMINI_FILE_BYTES };
import { callOpenAiModel } from './openai-adapter';
import { isTimeoutLike } from './failure-policy';
import { MODEL_FACTS, resolveModelFacts } from './models';
import { resolvePricing } from './registry';
import type { LLMMessage, LLMProvider, LLMRequest, LLMUsage, ProviderCallResult, Reasoning } from './types';

// The only file allowed to import Vercel AI SDK or a provider SDK — see
// docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md. Everything this
// module returns is this project's own shape (types.ts); everything it
// catches is translated to the existing TransientStageError/NonTransientStageError
// taxonomy from run-pipeline/retry-with-backoff.ts before it leaves this file.
// Swapping the underlying library means rewriting this one file, no call site
// changes.

// Claude Sonnet 5.5 rejects `thinking: { type: "disabled" }` and takes `{ type: "between_tools" }` as its
// lowest setting. The installed @ai-sdk/anthropic only knows adaptive / enabled / disabled, so the request
// is built as `disabled` and rewritten on the wire for the models whose facts say so (llm/models.ts).
export function rewriteThinkingBody(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  try {
    const parsed = JSON.parse(body) as { model?: string; thinking?: { type?: string } };
    if (parsed.thinking?.type === 'disabled' && parsed.model && MODEL_FACTS[parsed.model]?.thinking === 'adaptive-between-tools') {
      return JSON.stringify({ ...parsed, thinking: { type: 'between_tools' } });
    }
  } catch {
    // Not JSON: leave it exactly as the SDK built it.
  }
  return body;
}

function assertProviderApiKey(provider: LLMProvider, model: string): string {
  if (provider === 'anthropic') {
    const key = env.ANTHROPIC_API_KEY?.trim();
    if (!key) {
      throw new NonTransientStageError(
        'ANTHROPIC_API_KEY is not configured. Set it in studio/.env.local (or .env in production) before calling Anthropic models.',
        undefined,
        { provider, model, recoveryKind: 'provider_auth' },
      );
    }
    return key;
  }
  if (provider === 'google') {
    const key = env.GEMINI_API_KEY?.trim();
    if (!key) {
      throw new NonTransientStageError(
        'GEMINI_API_KEY is not configured. Set it in studio/.env.local (or .env in production) before calling Google Gemini models.',
        undefined,
        { provider, model, recoveryKind: 'provider_auth' },
      );
    }
    return key;
  }
  if (provider === 'openai') {
    const key = env.OPENAI_API_KEY?.trim();
    if (!key) {
      throw new NonTransientStageError(
        'OPENAI_API_KEY is not configured. Set it in studio/.env.local (or .env in production) before calling OpenAI models.',
        undefined,
        { provider, model, recoveryKind: 'provider_auth' },
      );
    }
    return key;
  }
  const exhaustive: never = provider;
  throw new NonTransientStageError(`Unknown LLM provider '${exhaustive as string}'`);
}

let anthropicProvider: ReturnType<typeof createAnthropic> | null = null;
function getAnthropicProvider() {
  if (!anthropicProvider) {
    anthropicProvider = createAnthropic({
      apiKey: env.ANTHROPIC_API_KEY,
      fetch: (input, init) => fetch(input, init ? { ...init, body: rewriteThinkingBody(init.body) as typeof init.body } : init),
    });
  }
  return anthropicProvider;
}

export function computeCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cache?: {
    uncachedInputTokens?: number;
    cacheCreationTokens?: number;
    cacheReadTokens?: number;
  },
): string {
  const pricing = resolvePricing(model);
  const cacheWriteTokens = Math.max(0, cache?.cacheCreationTokens ?? 0);
  const cacheReadTokens = Math.max(0, cache?.cacheReadTokens ?? 0);
  const uncachedInputTokens =
    typeof cache?.uncachedInputTokens === 'number'
      ? Math.max(0, cache.uncachedInputTokens)
      : Math.max(0, inputTokens - cacheWriteTokens - cacheReadTokens);
  const cacheWriteRate = pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd;
  const cacheReadRate = pricing.cacheReadPerMillionUsd ?? pricing.inputPerMillionUsd;
  const cost =
    (uncachedInputTokens / 1_000_000) * pricing.inputPerMillionUsd +
    (cacheWriteTokens / 1_000_000) * cacheWriteRate +
    (cacheReadTokens / 1_000_000) * cacheReadRate +
    (outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
  return cost.toFixed(6);
}

// Translates this project's own LLMMessage (text + optional attachments)
// into the AI SDK's message shape. A message with no attachments passes
// through as a plain string (unchanged behavior for every pre-Week-3-Task-3
// call site); one with attachments becomes a content-part array using
// `FilePart` (not the deprecated `ImagePart`).
function toModelMessages(messages: LLMMessage[]) {
  return messages.map((message) => {
    if (!message.attachments || message.attachments.length === 0) {
      return { role: message.role, content: message.content };
    }
    if (message.role === 'assistant') {
      throw new NonTransientStageError('Anthropic adapter does not support attachments on assistant messages.');
    }
    return {
      role: 'user' as const,
      content: [
        { type: 'text' as const, text: message.content },
        ...message.attachments.map((attachment) => {
          if (typeof attachment.dataBase64 !== 'string') {
            throw new NonTransientStageError('Anthropic adapter does not support fileUri or filePath attachments; use inline dataBase64 or route to Google Gemini.');
          }
          return {
            type: 'file' as const,
            data: attachment.dataBase64,
            mediaType: attachment.mediaType,
          };
        }),
      ],
    };
  });
}

// LLM Registry task (R1): the thinking setting is always sent, never left to the provider's default
// (Claude Sonnet 5 reasons by default and the reasoning counts against the output limit).
function buildAnthropicThinking(model: string, reasoning: Reasoning) {
  const facts = resolveModelFacts(model);
  if (reasoning === 'off') {
    // Sent as `disabled` for every model; rewriteThinkingBody turns it into `between_tools` where the
    // model requires that (Claude Sonnet 5.5 / Opus 5.5 reject `disabled`).
    return { type: 'disabled' as const };
  }
  if (reasoning === 'adaptive' || 'effort' in reasoning) {
    if (facts.thinking !== 'adaptive-disableable' && facts.thinking !== 'adaptive-between-tools') {
      throw new NonTransientStageError(`${model} does not support adaptive reasoning; use a token budget instead.`);
    }
    return { type: 'adaptive' as const };
  }
  if (facts.thinking !== 'extended') {
    throw new NonTransientStageError(`${model} rejects a manual reasoning budget; it reasons adaptively.`);
  }
  return { type: 'enabled' as const, budgetTokens: reasoning.budgetTokens };
}

function usageOf(
  raw:
    | {
        inputTokens?: number;
        outputTokens?: number;
        inputTokenDetails?: {
          noCacheTokens?: number;
          cacheReadTokens?: number;
          cacheWriteTokens?: number;
        };
        outputTokenDetails?: { reasoningTokens?: number };
      }
    | undefined,
): LLMUsage {
  const inputTokens = raw?.inputTokens ?? 0;
  const outputTokens = raw?.outputTokens ?? 0;
  const reasoningTokens = raw?.outputTokenDetails?.reasoningTokens;
  const details = raw?.inputTokenDetails;
  const cacheCreationTokens = details?.cacheWriteTokens;
  const cacheReadTokens = details?.cacheReadTokens;
  const uncachedInputTokens =
    typeof details?.noCacheTokens === 'number'
      ? details.noCacheTokens
      : typeof cacheCreationTokens === 'number' || typeof cacheReadTokens === 'number'
        ? Math.max(0, inputTokens - (cacheCreationTokens ?? 0) - (cacheReadTokens ?? 0))
        : undefined;
  return {
    inputTokens,
    outputTokens,
    ...(typeof reasoningTokens === 'number' ? { reasoningTokens } : {}),
    ...(typeof uncachedInputTokens === 'number' ? { uncachedInputTokens } : {}),
    ...(typeof cacheCreationTokens === 'number' ? { cacheCreationTokens } : {}),
    ...(typeof cacheReadTokens === 'number' ? { cacheReadTokens } : {}),
  };
}

// R6 - reply part kinds with counts, in the provider's own words mapped to plain ones ('reasoning' -> 'thinking'),
// for example 'thinking:1,text:0'. text and thinking are always listed so an empty reply reads as text:0.
export function describeBlocks(parts: ReadonlyArray<{ type: string }> | undefined, fallback: { text: string; reasoningTokens?: number }): string {
  const counts = new Map<string, number>([['thinking', 0], ['text', 0]]);
  if (parts) {
    for (const part of parts) {
      const kind = part.type === 'reasoning' ? 'thinking' : part.type === 'text' ? 'text' : part.type;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  } else {
    // A structured request that the SDK could not turn into an object returns no parts: infer what we can.
    counts.set('text', fallback.text.length > 0 ? 1 : 0);
    counts.set('thinking', (fallback.reasoningTokens ?? 0) > 0 ? 1 : 0);
  }
  return [...counts.entries()].map(([kind, count]) => `${kind}:${count}`).join(',');
}

const KEPT_HEADERS = ['request-id', 'x-request-id', 'retry-after', 'anthropic-ratelimit-requests-remaining', 'anthropic-ratelimit-output-tokens-remaining'];

// R6 - the response metadata kept for a failed call: ids, model, timestamp, a few headers and the provider's own
// metadata. Never the prompt and never the reply body (the reply is kept separately, capped, by the stage).
export function responseMetaOf(
  response: { id?: string; modelId?: string; timestamp?: Date; headers?: Record<string, string> } | undefined,
  providerMetadata: unknown,
): Record<string, unknown> {
  const headers: Record<string, string> = {};
  for (const key of KEPT_HEADERS) {
    const value = response?.headers?.[key];
    if (typeof value === 'string') headers[key] = value;
  }
  return {
    ...(response?.id ? { id: response.id } : {}),
    ...(response?.modelId ? { modelId: response.modelId } : {}),
    ...(response?.timestamp ? { timestamp: response.timestamp.toISOString() } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(providerMetadata ? { providerMetadata } : {}),
  };
}

export async function callProviderModel(params: {
  provider: LLMProvider;
  model: string;
  system: string;
  messages: LLMMessage[];
  maxOutputTokens: number;
  reasoning: Reasoning;
  // The retry at a large limit streams, as the provider documents for requests above ~21k output tokens.
  stream?: boolean;
  outputSchema?: LLMRequest['outputSchema'];
  enableSearchGrounding?: boolean;
  cacheSystem?: boolean;
}): Promise<ProviderCallResult> {
  const apiKey = assertProviderApiKey(params.provider, params.model);

  if (params.provider === 'google') {
    const uploadedFiles: string[] = [];
    try {
      const resolvedMessages: LLMMessage[] = [];
      for (const message of params.messages) {
        if (!message.attachments?.some((a) => 'filePath' in a && typeof a.filePath === 'string')) {
          resolvedMessages.push(message);
          continue;
        }
        const resolvedAttachments = [];
        for (const attachment of message.attachments) {
          if ('filePath' in attachment && typeof attachment.filePath === 'string') {
            const uploaded = await uploadGeminiFile({
              apiKey,
              filePath: attachment.filePath,
              mediaType: attachment.mediaType,
              model: params.model,
            });
            uploadedFiles.push(uploaded.name);
            resolvedAttachments.push({ mediaType: uploaded.mimeType, fileUri: uploaded.uri });
          } else {
            resolvedAttachments.push(attachment);
          }
        }
        resolvedMessages.push({ ...message, attachments: resolvedAttachments });
      }
      return await callGoogleGemini({
        apiKey,
        model: params.model,
        system: params.system,
        messages: resolvedMessages,
        maxOutputTokens: params.maxOutputTokens,
        reasoning: params.reasoning,
        outputSchema: params.outputSchema,
        enableSearchGrounding: params.enableSearchGrounding,
        computeCostUsd,
      });
    } finally {
      if (uploadedFiles.length > 0) {
        await Promise.allSettled(uploadedFiles.map((fileName) => deleteGeminiFile({ apiKey, fileName })));
      }
    }
  }

  if (params.enableSearchGrounding) {
    throw new NonTransientStageError('enableSearchGrounding is only supported on Google Gemini models.');
  }

  if (params.provider === 'openai') {
    return callOpenAiModel({
      apiKey,
      model: params.model,
      system: params.system,
      messages: params.messages,
      maxOutputTokens: params.maxOutputTokens,
      reasoning: params.reasoning,
      outputSchema: params.outputSchema,
      computeCostUsd,
    });
  }

  // Built before the try so its refusal is not re-wrapped as an unrecognized provider error.
  const thinking = buildAnthropicThinking(params.model, params.reasoning);
  const effortOption =
    typeof params.reasoning === 'object' && 'effort' in params.reasoning
      ? { output_config: { effort: params.reasoning.effort } }
      : {};
  const systemPrompt =
    params.cacheSystem && params.system.length > 0
      ? {
          role: 'system' as const,
          content: params.system,
          providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' as const } } },
        }
      : params.system;
  try {
    const request = {
      model: getAnthropicProvider()(params.model),
      system: systemPrompt,
      messages: toModelMessages(params.messages),
      maxOutputTokens: params.maxOutputTokens,
      maxRetries: 0, // The stage wrapper owns bounded retries and capacity stops.
      providerOptions: { anthropic: { thinking, ...effortOption } },
      // Bugs Task 11 (R3) — schema-constrained decoding where the provider supports
      // it for this model (the SDK moves constraints the provider's schema
      // dialect lacks, e.g. minLength, into the schema description).
      ...(params.outputSchema ? { output: Output.object({ schema: params.outputSchema }) } : {}),
    };

    if (params.stream) {
      let streamError: unknown;
      const streamed = streamText({ ...request, onError: ({ error }) => { streamError = error; } });
      try {
        const [text, rawUsage, finishReason, finalStep] = await Promise.all([streamed.text, streamed.usage, streamed.finishReason, streamed.finalStep]);
        const usage = usageOf(rawUsage);
        return {
          text,
          usage,
          stopReason: finishReason,
          rawFinishReason: finalStep.rawFinishReason ?? null,
          blocks: describeBlocks(finalStep.content, { text, reasoningTokens: usage.reasoningTokens }),
          responseMeta: responseMetaOf(finalStep.response, finalStep.providerMetadata),
          costUsd: computeCostUsd(params.model, usage.inputTokens, usage.outputTokens, usage),
        };
      } catch (error) {
        throw streamError ?? error;
      }
    }

    const result = await generateText(request);

    const usage = usageOf(result.usage);

    return {
      text: result.text,
      usage,
      stopReason: result.finishReason,
      rawFinishReason: result.rawFinishReason ?? null,
      blocks: describeBlocks(result.content, { text: result.text, reasoningTokens: usage.reasoningTokens }),
      responseMeta: responseMetaOf(result.response, result.providerMetadata),
      costUsd: computeCostUsd(params.model, usage.inputTokens, usage.outputTokens, usage),
    };
  } catch (error) {
    // Bugs Task 11 (R3) — with an output schema the SDK itself parses the reply and
    // throws NoObjectGeneratedError when the text is not the object (cut off at
    // the cap, or failing the schema). The model call still completed and was
    // billed, so return it as an ordinary text result: the caller's own parse,
    // retry and usage accounting then handle it like any other unusable reply,
    // instead of the real usage being lost inside an error.
    if (params.outputSchema && NoObjectGeneratedError.isInstance(error) && typeof error.text === 'string' && error.usage) {
      const usage = usageOf(error.usage);
      return {
        text: error.text,
        usage,
        stopReason: error.finishReason ?? 'unknown',
        // Not exposed: the AI SDK's NoObjectGeneratedError carries the unified reason (above) but neither the
        // provider's raw one nor the response body (checked against a real structured cut-off, 2026-10-19).
        rawFinishReason: null,
        blocks: describeBlocks(undefined, { text: error.text, reasoningTokens: usage.reasoningTokens }),
        responseMeta: responseMetaOf(error.response, undefined),
        costUsd: computeCostUsd(params.model, usage.inputTokens, usage.outputTokens, usage),
      };
    }
    // Attach provider/model so a caller that needs to write a UsageEvent row
    // on failure (Week 2 Task 4) has it without re-resolving the registry —
    // token counts aren't available for a call that never completed.
    const context: Record<string, unknown> = { provider: params.provider, model: params.model };

    // APICallError.isRetryable is the AI SDK's own transient/permanent
    // classification (rate limits, timeouts, 5xx vs. auth/validation 4xx) —
    // reuse it rather than re-deriving status-code logic per provider.
    if (APICallError.isInstance(error)) {
      // Bugs Task 11 (R3) — the HTTP status, so a caller can tell a request the
      // provider refused (400/422) from an outage (5xx) without parsing text.
      if (typeof error.statusCode === 'number') context.statusCode = error.statusCode;
      // Anthropic documents both temporary throttling and workspace spend
      // limits as 429/rate_limit_error. The SDK does not expose a stable
      // sub-code for the latter, so recognise only the provider's verified,
      // specific workspace-limit message; ambiguous 429s still get bounded
      // automatic retry and become manually resumable only if that is spent.
      context.providerErrorMessage = error.message;
      context.providerResponseBody = error.responseBody;
      // R5: the headers the retry policy reads (retry-after) and R6's evidence keeps.
      if (error.responseHeaders) context.responseHeaders = error.responseHeaders;
      const detail = `${error.message} ${error.responseBody ?? ""}`.toLowerCase();
      // Sprint 5 Task 8 (R4): an account out of prepaid credit answers 400 invalid_request_error "Your credit
      // balance is too low" (seen 19 Oct 2026). It is the same condition as a workspace limit: nothing wrong with
      // the work, and it clears when credit is added, so it parks the run for a Retry and is never a 400 defect.
      const outOfCredit = params.provider === 'anthropic' && error.statusCode === 400 && detail.includes('credit balance is too low');
      if (
        outOfCredit ||
        (params.provider === 'anthropic' && error.statusCode === 429 && detail.includes('workspace api usage limit'))
      ) {
        context.recoveryKind = 'provider_capacity';
        throw new NonTransientStageError(`LLM provider capacity exhausted: ${error.message}`, error, context);
      }
      // Sprint 5 Task 8 (R4): a rejected key is a setting problem, not a defect in the work, and not
      // worth three retries. The run parks for a Retry once the key is fixed.
      if (error.statusCode === 401 || error.statusCode === 403) {
        context.recoveryKind = 'provider_auth';
        throw new NonTransientStageError(`LLM provider rejected our credentials: ${error.message}`, error, context);
      }
      if (error.isRetryable) {
        if (error.statusCode === 429) context.recoveryKind = 'rate_limit_exhausted';
        throw new TransientStageError(`LLM provider call failed (retryable): ${error.message}`, error, context);
      }
      throw new NonTransientStageError(`LLM provider call failed: ${error.message}`, error, context);
    }
    // R5: a timeout or a dropped connection that did not arrive as an APICallError is as transient as one that did.
    if (isTimeoutLike(error)) {
      throw new TransientStageError(`LLM provider call failed (timeout or network error): ${error instanceof Error ? error.message : String(error)}`, error, context);
    }
    throw new NonTransientStageError('LLM provider call failed with an unrecognized error', error, context);
  }
}
