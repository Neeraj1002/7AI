import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { isTimeoutLike } from './failure-policy';
import type { LLMAttachment, LLMMessage, LLMRequest, LLMUsage, ProviderCallResult, Reasoning } from './types';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_FILES_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_FILES_UPLOAD_URL = 'https://generativelanguage.googleapis.com/upload/v1beta/files';
export const MAX_GEMINI_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB Gemini Files API limit
const SINGLE_SHOT_UPLOAD_LIMIT_BYTES = 128 * 1024 * 1024;
const CHUNKED_UPLOAD_SLICE_BYTES = 64 * 1024 * 1024;
const DEFAULT_FILE_POLL_INTERVAL_MS = 2_000;
const DEFAULT_FILE_POLL_MAX_ATTEMPTS = 90;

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

type GeminiFileResource = {
  name?: string;
  uri?: string;
  mimeType?: string;
  state?: 'PROCESSING' | 'ACTIVE' | 'FAILED' | string;
  error?: { code?: number; message?: string };
};

export type UploadedGeminiFile = {
  name: string;
  uri: string;
  mimeType: string;
};

function throwNormalizedGoogleHttpError(params: {
  status: number;
  rawText: string;
  headers: Headers;
  model: string;
}): never {
  const responseHeaders = extractHeaders(params.headers);
  let errorMessage = `HTTP ${params.status}`;
  try {
    const parsedError = JSON.parse(params.rawText) as GeminiResponseBody;
    if (parsedError.error?.message) errorMessage = parsedError.error.message;
  } catch {
    // Keep HTTP status message when error body is not JSON.
  }
  const context: Record<string, unknown> = {
    provider: 'google',
    model: params.model,
    statusCode: params.status,
    providerErrorMessage: errorMessage,
    providerResponseBody: params.rawText,
    ...(Object.keys(responseHeaders).length > 0 ? { responseHeaders } : {}),
  };

  if (params.status === 401 || params.status === 403) {
    context.recoveryKind = 'provider_auth';
    throw new NonTransientStageError(`LLM provider rejected our credentials: ${errorMessage}`, undefined, context);
  }
  if (params.status === 413) {
    context.recoveryKind = 'payload_too_large';
    throw new NonTransientStageError(`Gemini Files API rejected payload as too large (413): ${errorMessage}`, undefined, context);
  }
  if (params.status === 429) {
    const detail = `${errorMessage} ${params.rawText}`.toLowerCase();
    if (
      detail.includes('billing') ||
      detail.includes('quota exceeded for metric') ||
      detail.includes('free_tier') ||
      detail.includes('free tier')
    ) {
      context.recoveryKind = 'provider_capacity';
      throw new NonTransientStageError(`LLM provider capacity exhausted (Paid-tier Gemini API required): ${errorMessage}`, undefined, context);
    }
    context.recoveryKind = 'rate_limit_exhausted';
    throw new TransientStageError(`LLM provider call failed (retryable): ${errorMessage}`, undefined, context);
  }
  if (params.status >= 500 || params.status === 408) {
    throw new TransientStageError(`LLM provider call failed (retryable): ${errorMessage}`, undefined, context);
  }
  throw new NonTransientStageError(`LLM provider call failed: ${errorMessage}`, undefined, context);
}

async function readUploadChunk(handle: fs.FileHandle, offset: number, length: number): Promise<Uint8Array> {
  const buffer = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const { bytesRead } = await handle.read(buffer, totalRead, length - totalRead, offset + totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return totalRead === length ? buffer : buffer.subarray(0, totalRead);
}

export async function uploadGeminiFile(params: {
  apiKey: string;
  filePath: string;
  mediaType: string;
  model: string;
  displayName?: string;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<UploadedGeminiFile> {
  let fileSize: number;
  try {
    const stat = await fs.stat(params.filePath);
    if (!stat.isFile()) {
      throw new NonTransientStageError(`Attachment path is not a regular file: ${params.filePath}`, undefined, {
        provider: 'google',
        model: params.model,
      });
    }
    fileSize = stat.size;
  } catch (error) {
    if (error instanceof NonTransientStageError) throw error;
    throw new NonTransientStageError(
      `Attachment file is missing or unreadable (${params.filePath}): ${error instanceof Error ? error.message : String(error)}`,
      error,
      { provider: 'google', model: params.model },
    );
  }

  if (fileSize <= 0) {
    throw new NonTransientStageError(`Attachment file is empty: ${params.filePath}`, undefined, {
      provider: 'google',
      model: params.model,
    });
  }
  if (fileSize > MAX_GEMINI_FILE_BYTES) {
    throw new NonTransientStageError(
      `Attachment ${path.basename(params.filePath)} is ${(fileSize / (1024 * 1024 * 1024)).toFixed(2)} GB, exceeding the 2 GB Gemini Files API limit.`,
      undefined,
      { provider: 'google', model: params.model, statusCode: 413, recoveryKind: 'payload_too_large' },
    );
  }

  const displayName = params.displayName ?? path.basename(params.filePath);
  let startRes: Response;
  try {
    startRes = await fetch(GEMINI_FILES_UPLOAD_URL, {
      method: 'POST',
      headers: {
        'x-goog-api-key': params.apiKey,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(fileSize),
        'X-Goog-Upload-Header-Content-Type': params.mediaType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: displayName } }),
    });
  } catch (error) {
    throw new TransientStageError(
      `Gemini Files API start upload failed (network error): ${error instanceof Error ? error.message : String(error)}`,
      error,
      { provider: 'google', model: params.model },
    );
  }

  if (!startRes.ok) {
    const rawText = await startRes.text();
    throwNormalizedGoogleHttpError({ status: startRes.status, rawText, headers: startRes.headers, model: params.model });
  }

  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw new NonTransientStageError('Gemini Files API did not return x-goog-upload-url header.', undefined, {
      provider: 'google',
      model: params.model,
    });
  }

  let finalUploadRes: Response;
  if (fileSize <= SINGLE_SHOT_UPLOAD_LIMIT_BYTES) {
    const bytes = await fs.readFile(params.filePath);
    try {
      finalUploadRes = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'Content-Length': String(fileSize),
          'X-Goog-Upload-Offset': '0',
          'X-Goog-Upload-Command': 'upload, finalize',
        },
        body: new Uint8Array(bytes).buffer,
      });
    } catch (error) {
      throw new TransientStageError(
        `Gemini Files API upload failed (network error): ${error instanceof Error ? error.message : String(error)}`,
        error,
        { provider: 'google', model: params.model },
      );
    }
  } else {
    const handle = await fs.open(params.filePath, 'r');
    try {
      let offset = 0;
      let lastRes: Response | undefined;
      while (offset < fileSize) {
        const chunkLen = Math.min(CHUNKED_UPLOAD_SLICE_BYTES, fileSize - offset);
        const chunk = await readUploadChunk(handle, offset, chunkLen);
        const isLast = offset + chunk.byteLength >= fileSize;
        try {
          lastRes = await fetch(uploadUrl, {
            method: 'POST',
            headers: {
              'Content-Length': String(chunk.byteLength),
              'X-Goog-Upload-Offset': String(offset),
              'X-Goog-Upload-Command': isLast ? 'upload, finalize' : 'upload',
            },
            body: new Uint8Array(chunk).buffer,
          });
        } catch (error) {
          throw new TransientStageError(
            `Gemini Files API chunk upload failed (network error): ${error instanceof Error ? error.message : String(error)}`,
            error,
            { provider: 'google', model: params.model },
          );
        }
        if (!lastRes.ok) {
          const rawText = await lastRes.text();
          throwNormalizedGoogleHttpError({ status: lastRes.status, rawText, headers: lastRes.headers, model: params.model });
        }
        offset += chunk.byteLength;
      }
      finalUploadRes = lastRes!;
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  const uploadRaw = await finalUploadRes.text();
  if (!finalUploadRes.ok) {
    throwNormalizedGoogleHttpError({
      status: finalUploadRes.status,
      rawText: uploadRaw,
      headers: finalUploadRes.headers,
      model: params.model,
    });
  }

  const uploadParsed = JSON.parse(uploadRaw) as { file?: GeminiFileResource } & GeminiFileResource;
  let resource: GeminiFileResource = uploadParsed.file ?? uploadParsed;
  const fileName = resource.name;
  if (!fileName || !resource.uri) {
    throw new NonTransientStageError('Gemini Files API upload response is missing file name or URI.', undefined, {
      provider: 'google',
      model: params.model,
    });
  }

  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_FILE_POLL_INTERVAL_MS;
  const maxPollAttempts = params.maxPollAttempts ?? DEFAULT_FILE_POLL_MAX_ATTEMPTS;
  const sleep = params.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  try {
    let attempts = 0;
    while (resource.state === 'PROCESSING') {
      if (attempts >= maxPollAttempts) {
        throw new TransientStageError(
          `Gemini Files API processing timed out for ${fileName} after ${attempts} poll attempts.`,
          undefined,
          { provider: 'google', model: params.model },
        );
      }
      attempts += 1;
      await sleep(pollIntervalMs);

      const normalizedName = fileName.startsWith('files/') ? fileName : `files/${fileName}`;
      const pollRes = await fetch(`${GEMINI_FILES_BASE_URL}/${normalizedName}`, {
        method: 'GET',
        headers: { 'x-goog-api-key': params.apiKey },
      });
      const pollRaw = await pollRes.text();
      if (!pollRes.ok) {
        throwNormalizedGoogleHttpError({ status: pollRes.status, rawText: pollRaw, headers: pollRes.headers, model: params.model });
      }
      const pollParsed = JSON.parse(pollRaw) as { file?: GeminiFileResource } & GeminiFileResource;
      resource = pollParsed.file ?? pollParsed;
    }

    if (resource.state === 'FAILED') {
      throw new NonTransientStageError(
        `Gemini Files API failed to process ${fileName}: ${resource.error?.message ?? 'unknown processing error'}`,
        undefined,
        { provider: 'google', model: params.model },
      );
    }

    return {
      name: fileName,
      uri: resource.uri ?? '',
      mimeType: resource.mimeType ?? params.mediaType,
    };
  } catch (error) {
    await deleteGeminiFile({ apiKey: params.apiKey, fileName });
    throw error;
  }
}

export async function deleteGeminiFile(params: { apiKey: string; fileName: string }): Promise<void> {
  const normalizedName = params.fileName.startsWith('files/') ? params.fileName : `files/${params.fileName}`;
  try {
    const res = await fetch(`${GEMINI_FILES_BASE_URL}/${normalizedName}`, {
      method: 'DELETE',
      headers: { 'x-goog-api-key': params.apiKey },
    });
    if (!res.ok && res.status !== 404) {
      console.warn(`[llm/google] Failed to delete ephemeral file ${normalizedName}: HTTP ${res.status}`);
    }
  } catch (error) {
    console.warn(`[llm/google] Failed to delete ephemeral file ${normalizedName}: ${error instanceof Error ? error.message : String(error)}`);
  }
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
      throwNormalizedGoogleHttpError({
        status: response.status,
        rawText,
        headers: response.headers,
        model: params.model,
      });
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
