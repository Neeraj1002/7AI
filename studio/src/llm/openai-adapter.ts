import OpenAI from 'openai';
import { z } from 'zod';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { isTimeoutLike } from './failure-policy';
import { resolveModelFacts } from './models';
import type { LLMAttachment, LLMMessage, LLMRequest, LLMUsage, ProviderCallResult, Reasoning } from './types';

function toOpenAiJsonSchema(schema: NonNullable<LLMRequest['outputSchema']>): Record<string, unknown> {
  const jsonSchema = { ...(z.toJSONSchema(schema) as Record<string, unknown>) };
  delete jsonSchema.$schema;
  return jsonSchema;
}

function toOpenAiAttachmentPart(attachment: LLMAttachment): OpenAI.Chat.Completions.ChatCompletionContentPart {
  if (('fileUri' in attachment && attachment.fileUri) || ('filePath' in attachment && attachment.filePath)) {
    throw new NonTransientStageError('OpenAI Chat Completions adapter does not support fileUri or filePath attachments.');
  }
  if (!attachment.mediaType.startsWith('image/')) {
    throw new NonTransientStageError(`OpenAI Chat Completions adapter only supports image/* attachments (got '${attachment.mediaType}').`);
  }
  return {
    type: 'image_url',
    image_url: { url: `data:${attachment.mediaType};base64,${attachment.dataBase64}` },
  };
}

function toOpenAiMessages(system: string, messages: LLMMessage[]): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
  const result: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (system) {
    result.push({ role: 'system', content: system });
  }
  for (const message of messages) {
    if (!message.attachments || message.attachments.length === 0) {
      result.push({ role: message.role, content: message.content });
      continue;
    }
    if (message.role === 'assistant') {
      throw new NonTransientStageError('OpenAI adapter does not support attachments on assistant messages.');
    }
    result.push({
      role: 'user',
      content: [
        { type: 'text', text: message.content },
        ...message.attachments.map(toOpenAiAttachmentPart),
      ],
    });
  }
  return result;
}

export function buildOpenAiReasoningEffort(model: string, reasoning: Reasoning): 'minimal' | 'low' | 'medium' | 'high' | undefined {
  const facts = resolveModelFacts(model);
  if (facts.thinking === 'none') {
    if (reasoning !== 'off') {
      throw new NonTransientStageError(`${model} does not support hidden reasoning.`);
    }
    return undefined;
  }
  if (reasoning === 'off') return 'minimal';
  if (reasoning === 'adaptive') return 'medium';
  if ('effort' in reasoning) return reasoning.effort;
  throw new NonTransientStageError(`${model} uses reasoning effort ('low' | 'medium' | 'high'), not a manual token budget.`);
}

function mapOpenAiFinishReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'content_filter':
      return 'content-filter';
    default:
      return 'unknown';
  }
}

function extractHeaders(headers: Headers | undefined): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const key of ['retry-after', 'retry-after-ms', 'x-request-id']) {
    const val = headers.get(key);
    if (val) out[key] = val;
  }
  return out;
}

export async function callOpenAiModel(params: {
  apiKey: string;
  model: string;
  system: string;
  messages: LLMMessage[];
  maxOutputTokens: number;
  reasoning: Reasoning;
  outputSchema?: LLMRequest['outputSchema'];
  computeCostUsd: (model: string, inputTokens: number, outputTokens: number) => string;
}): Promise<ProviderCallResult> {
  const reasoningEffort = buildOpenAiReasoningEffort(params.model, params.reasoning);
  const client = new OpenAI({ apiKey: params.apiKey, maxRetries: 0 });

  try {
    const completion = await client.chat.completions.create({
      model: params.model,
      messages: toOpenAiMessages(params.system, params.messages),
      max_completion_tokens: params.maxOutputTokens,
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
      ...(params.outputSchema
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'response',
                strict: true,
                schema: toOpenAiJsonSchema(params.outputSchema),
              },
            },
          }
        : {}),
    });

    const choice = completion.choices[0];
    const text = choice?.message?.content ?? '';
    const rawFinishReason = choice?.finish_reason ?? null;
    const reasoningTokens = completion.usage?.completion_tokens_details?.reasoning_tokens;
    const usage: LLMUsage = {
      inputTokens: completion.usage?.prompt_tokens ?? 0,
      outputTokens: completion.usage?.completion_tokens ?? 0,
      ...(typeof reasoningTokens === 'number' ? { reasoningTokens } : {}),
    };

    return {
      responseModel: completion.model,
      text,
      usage,
      stopReason: mapOpenAiFinishReason(rawFinishReason),
      rawStopReason: rawFinishReason ?? undefined,
      rawFinishReason,
      blocks: `thinking:${(reasoningTokens ?? 0) > 0 ? 1 : 0},text:${text.length > 0 ? 1 : 0}`,
      responseMeta: {
        ...(completion.id ? { id: completion.id } : {}),
        ...(completion.model ? { modelId: completion.model } : {}),
      },
      costUsd: params.computeCostUsd(params.model, usage.inputTokens, usage.outputTokens),
    };
  } catch (error) {
    if (error instanceof NonTransientStageError || error instanceof TransientStageError) {
      throw error;
    }
    const context: Record<string, unknown> = { provider: 'openai', model: params.model };

    if (error instanceof OpenAI.APIError) {
      if (typeof error.status === 'number') context.statusCode = error.status;
      context.providerErrorMessage = error.message;
      const responseHeaders = extractHeaders(error.headers);
      if (Object.keys(responseHeaders).length > 0) context.responseHeaders = responseHeaders;

      if (error.status === 401 || error.status === 403) {
        context.recoveryKind = 'provider_auth';
        throw new NonTransientStageError(`LLM provider rejected our credentials: ${error.message}`, error, context);
      }
      if (error.status === 429) {
        const detail = error.message.toLowerCase();
        if (error.code === 'insufficient_quota' || detail.includes('insufficient_quota') || detail.includes('no credits remaining')) {
          context.recoveryKind = 'provider_capacity';
          throw new NonTransientStageError(`LLM provider capacity exhausted: ${error.message}`, error, context);
        }
        context.recoveryKind = 'rate_limit_exhausted';
        throw new TransientStageError(`LLM provider call failed (retryable): ${error.message}`, error, context);
      }
      if (error.status === 408 || error.status === 409 || (typeof error.status === 'number' && error.status >= 500)) {
        throw new TransientStageError(`LLM provider call failed (retryable): ${error.message}`, error, context);
      }
      throw new NonTransientStageError(`LLM provider call failed: ${error.message}`, error, context);
    }

    if (error instanceof OpenAI.APIConnectionTimeoutError || error instanceof OpenAI.APIConnectionError || isTimeoutLike(error)) {
      throw new TransientStageError(
        `LLM provider call failed (timeout or network error): ${error instanceof Error ? error.message : String(error)}`,
        error,
        context,
      );
    }

    throw new NonTransientStageError('LLM provider call failed with an unrecognized error', error, context);
  }
}
