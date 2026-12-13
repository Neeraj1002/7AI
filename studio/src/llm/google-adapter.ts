import { z } from 'zod';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { isTimeoutLike } from './failure-policy';
import type { LLMAttachment, LLMMessage, LLMRequest, LLMUsage, ProviderCallResult, Reasoning } from './types';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

type GeminiPart =
  | { text: string; thought?: boolean }
  | { inlineData: { mimeType: string; data: string } }
  | { fileData: { mimeType: string; fileUri: string } };

type GeminiGroundingChunk = {
  web?: { uri?: string; title?: string };
};

type GeminiResponseBody = {
  responseId?: string;
  modelVersion?: string;
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
    groundingMetadata?: {
      webSearchQueries?: string[];
      groundingChunks?: GeminiGroundingChunk[];
    };
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    totalTokenCount?: number;
  };
  error?: { code?: number; message?: string; status?: string };
};

function toGeminiJsonSchema(schema: NonNullable<LLMRequest['outputSchema']>): Record<string, unknown> {
  const jsonSchema = { ...(z.toJSONSchema(schema) as Record<string, unknown>) };
  delete jsonSchema.$schema;
  return jsonSchema;
}

function toGeminiAttachmentPart(attachment: LLMAttachment): GeminiPart {
  if (typeof attachment.fileUri === 'string') {
    return { fileData: { mimeType: attachment.mediaType, fileUri: attachment.fileUri } };
  }
  return { inlineData: { mimeType: attachment.mediaType, data: attachment.dataBase64 ?? '' } };
}

function toGeminiContents(messages: LLMMessage[]) {
  return messages.map((message) => ({
    role: message.role === 'assistant' ? 'model' : 'user',
    parts: [
      { text: message.content },
      ...(message.attachments ?? []).map(toGeminiAttachmentPart),
    ],
  }));
}

export function buildGeminiThinkingConfig(model: string, reasoning: Reasoning): { thinkingBudget: number } {
  if (reasoning === 'off') {
    // Gemini 2.5 Pro cannot disable thinking completely; its minimum thinking budget is 128 tokens.
    return { thinkingBudget: model === 'gemini-2.5-pro' ? 128 : 0 };
  }
  if (reasoning === 'adaptive') {
    return { thinkingBudget: -1 };
  }
  if ('effort' in reasoning) {
    const budget = reasoning.effort === 'low' ? 1_024 : reasoning.effort === 'medium' ? 4_096 : 8_192;
    return { thinkingBudget: budget };
  }
  return { thinkingBudget: reasoning.budgetTokens };
}

function mapGeminiFinishReason(rawReason: string | undefined, blockReason: string | undefined): string {
  if (blockReason && !rawReason) return 'content-filter';
  switch (rawReason) {
    case 'STOP':
      return 'stop';
    case 'MAX_TOKENS':
      return 'length';
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'IMAGE_SAFETY':
      return 'content-filter';
    default:
      return 'unknown';
  }
}

function extractHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ['retry-after', 'retry-after-ms', 'x-request-id']) {
    const val = headers.get(key);
    if (val) out[key] = val;
  }
  return out;
}

export async function callGoogleGemini(params: {
  apiKey: string;
  model: string;
  system: string;
  messages: LLMMessage[];
  maxOutputTokens: number;
  reasoning: Reasoning;
  outputSchema?: LLMRequest['outputSchema'];
  enableSearchGrounding?: boolean;
  computeCostUsd: (model: string, inputTokens: number, outputTokens: number) => string;
}): Promise<ProviderCallResult> {
  const executeCall = async (callOpts: {
    system: string;
    messages: LLMMessage[];
    outputSchema?: LLMRequest['outputSchema'];
    enableSearchGrounding?: boolean;
  }): Promise<{ result: ProviderCallResult; groundingSources: Array<{ url: string; title?: string }> }> => {
    const thinkingConfig = buildGeminiThinkingConfig(params.model, params.reasoning);
    const body: Record<string, unknown> = {
      ...(callOpts.system ? { systemInstruction: { parts: [{ text: callOpts.system }] } } : {}),
      contents: toGeminiContents(callOpts.messages),
      ...(callOpts.enableSearchGrounding ? { tools: [{ google_search: {} }] } : {}),
      generationConfig: {
        maxOutputTokens: params.maxOutputTokens,
        thinkingConfig,
        ...(callOpts.outputSchema
          ? {
              responseMimeType: 'application/json',
              responseJsonSchema: toGeminiJsonSchema(callOpts.outputSchema),
            }
          : {}),
      },
    };

    let response: Response;
    try {
      response = await fetch(`${GEMINI_BASE_URL}/${encodeURIComponent(params.model)}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': params.apiKey,
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const context = { provider: 'google', model: params.model };
      if (isTimeoutLike(error)) {
        throw new TransientStageError(
          `LLM provider call failed (timeout or network error): ${error instanceof Error ? error.message : String(error)}`,
          error,
          context,
        );
      }
      throw new TransientStageError(
        `LLM provider call failed (network error): ${error instanceof Error ? error.message : String(error)}`,
        error,
        context,
      );
    }

    const rawText = await response.text();
    const responseHeaders = extractHeaders(response.headers);

    if (!response.ok) {
      let errorMessage = `HTTP ${response.status}`;
      try {
        const parsedError = JSON.parse(rawText) as GeminiResponseBody;
        if (parsedError.error?.message) errorMessage = parsedError.error.message;
      } catch {
        // Keep HTTP status message when error body is not JSON.
      }
      const context: Record<string, unknown> = {
        provider: 'google',
        model: params.model,
        statusCode: response.status,
        providerErrorMessage: errorMessage,
        providerResponseBody: rawText,
        ...(Object.keys(responseHeaders).length > 0 ? { responseHeaders } : {}),
      };

      if (response.status === 401 || response.status === 403) {
        context.recoveryKind = 'provider_auth';
        throw new NonTransientStageError(`LLM provider rejected our credentials: ${errorMessage}`, undefined, context);
      }
      if (response.status === 429) {
        const detail = `${errorMessage} ${rawText}`.toLowerCase();
        if (detail.includes('billing') || detail.includes('quota exceeded for metric')) {
          context.recoveryKind = 'provider_capacity';
          throw new NonTransientStageError(`LLM provider capacity exhausted: ${errorMessage}`, undefined, context);
        }
        context.recoveryKind = 'rate_limit_exhausted';
        throw new TransientStageError(`LLM provider call failed (retryable): ${errorMessage}`, undefined, context);
      }
      if (response.status >= 500 || response.status === 408) {
        throw new TransientStageError(`LLM provider call failed (retryable): ${errorMessage}`, undefined, context);
      }
      throw new NonTransientStageError(`LLM provider call failed: ${errorMessage}`, undefined, context);
    }

    const data = JSON.parse(rawText) as GeminiResponseBody;
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const thoughtParts = parts.filter((p) => p.thought === true);
    const textParts = parts.filter((p) => typeof p.text === 'string' && !p.thought);
    const text = textParts.map((p) => p.text ?? '').join('');

    const groundingSources = (candidate?.groundingMetadata?.groundingChunks ?? [])
      .map((chunk) => chunk.web)
      .filter((web): web is { uri: string; title?: string } => Boolean(web?.uri))
      .map((web) => ({ url: web.uri, ...(web.title ? { title: web.title } : {}) }));

    const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
    const thoughtsTokenCount = data.usageMetadata?.thoughtsTokenCount;
    const candidatesTokenCount = data.usageMetadata?.candidatesTokenCount ?? 0;
    const outputTokens = candidatesTokenCount + (typeof thoughtsTokenCount === 'number' ? thoughtsTokenCount : 0);

    const usage: LLMUsage = {
      inputTokens,
      outputTokens,
      ...(typeof thoughtsTokenCount === 'number' ? { reasoningTokens: thoughtsTokenCount } : {}),
    };

    const rawFinishReason = candidate?.finishReason ?? data.promptFeedback?.blockReason ?? null;
    const stopReason = mapGeminiFinishReason(candidate?.finishReason, data.promptFeedback?.blockReason);
    const thinkingBlocks = thoughtParts.length > 0 ? thoughtParts.length : (typeof thoughtsTokenCount === 'number' && thoughtsTokenCount > 0 ? 1 : 0);
    const textBlocks = textParts.length > 0 ? textParts.length : (text.length > 0 ? 1 : 0);

    return {
      groundingSources,
      result: {
        responseModel: data.modelVersion,
        text,
        usage,
        stopReason,
        rawStopReason: rawFinishReason ?? undefined,
        rawFinishReason,
        blocks: `thinking:${thinkingBlocks},text:${textBlocks}`,
        responseMeta: {
          ...(data.responseId ? { id: data.responseId } : {}),
          ...(data.modelVersion ? { modelId: data.modelVersion } : {}),
          ...(Object.keys(responseHeaders).length > 0 ? { headers: responseHeaders } : {}),
          ...(groundingSources.length > 0 ? { groundingSources } : {}),
        },
        costUsd: params.computeCostUsd(params.model, usage.inputTokens, usage.outputTokens),
      },
    };
  };

  if (params.enableSearchGrounding && params.outputSchema) {
    // Gemini v1beta can reject google_search tools combined with responseMimeType: 'application/json'.
    // Perform grounded search retrieval first, then extract structured JSON in a second pass inside the boundary.
    const grounded = await executeCall({
      system: params.system,
      messages: params.messages,
      enableSearchGrounding: true,
    });
    const sourceLines = grounded.groundingSources.map((s) => `- ${s.title ?? s.url}: ${s.url}`).join('\n');
    const extractionPrompt = [
      'Convert the following grounded research notes into the required JSON schema. Preserve source URLs, units, dates, and uncertainty flags accurately.',
      `<grounded_research_notes>\n${grounded.result.text}\n</grounded_research_notes>`,
      ...(sourceLines ? [`<grounding_sources>\n${sourceLines}\n</grounding_sources>`] : []),
    ].join('\n\n');

    const extracted = await executeCall({
      system: 'Extract structured JSON strictly matching the output schema from the provided grounded notes.',
      messages: [{ role: 'user', content: extractionPrompt }],
      outputSchema: params.outputSchema,
    });

    const totalInputTokens = grounded.result.usage.inputTokens + extracted.result.usage.inputTokens;
    const totalOutputTokens = grounded.result.usage.outputTokens + extracted.result.usage.outputTokens;
    const totalReasoning =
      (grounded.result.usage.reasoningTokens ?? 0) + (extracted.result.usage.reasoningTokens ?? 0);

    return {
      ...extracted.result,
      usage: {
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        ...(totalReasoning > 0 ? { reasoningTokens: totalReasoning } : {}),
      },
      responseMeta: {
        ...(extracted.result.responseMeta ?? {}),
        ...(grounded.groundingSources.length > 0 ? { groundingSources: grounded.groundingSources } : {}),
      },
      costUsd: params.computeCostUsd(params.model, totalInputTokens, totalOutputTokens),
    };
  }

  const single = await executeCall({
    system: params.system,
    messages: params.messages,
    outputSchema: params.outputSchema,
    enableSearchGrounding: params.enableSearchGrounding,
  });
  return single.result;
}
