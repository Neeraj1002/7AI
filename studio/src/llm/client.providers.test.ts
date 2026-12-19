import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const envMock = vi.hoisted(() => ({
  ANTHROPIC_API_KEY: 'test-anthropic',
  GEMINI_API_KEY: 'test-gemini',
  OPENAI_API_KEY: 'test-openai',
}));
const aiMocks = vi.hoisted(() => ({ generateText: vi.fn(), streamText: vi.fn() }));
const openAiCreateMock = vi.hoisted(() => vi.fn());

vi.mock('../config/env', () => ({ env: envMock }));
vi.mock('ai', async (orig) => ({ ...(await orig<object>()), generateText: aiMocks.generateText, streamText: aiMocks.streamText }));
vi.mock('openai', () => {
  class APIError extends Error {
    status?: number;
    code?: string;
    headers?: Headers;
    constructor(status: number | undefined, error: { message?: string; code?: string } | undefined, message: string, headers?: Headers) {
      super(message);
      this.name = 'APIError';
      this.status = status;
      this.code = error?.code;
      this.headers = headers;
    }
  }
  class APIConnectionError extends Error {
    constructor(message = 'Connection error') {
      super(message);
      this.name = 'APIConnectionError';
    }
  }
  class APIConnectionTimeoutError extends APIConnectionError {
    constructor(message = 'Request timed out') {
      super(message);
      this.name = 'APIConnectionTimeoutError';
    }
  }
  class MockOpenAI {
    static APIError = APIError;
    static APIConnectionError = APIConnectionError;
    static APIConnectionTimeoutError = APIConnectionTimeoutError;
    chat = {
      completions: {
        create: openAiCreateMock,
      },
    };
  }
  return { default: MockOpenAI };
});

import OpenAI from 'openai';
import { getStageErrorContext, NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import { callProviderModel, MAX_GEMINI_FILE_BYTES } from './client';
import { uploadGeminiFile } from './google-adapter';

const schema = z.object({ ok: z.boolean(), answer: z.string() });
const originalFetch = globalThis.fetch;

beforeEach(() => {
  vi.clearAllMocks();
  envMock.ANTHROPIC_API_KEY = 'test-anthropic';
  envMock.GEMINI_API_KEY = 'test-gemini';
  envMock.OPENAI_API_KEY = 'test-openai';
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('dispatch-time API key guards', () => {
  it('throws an actionable NonTransientStageError when a provider key is missing', async () => {
    envMock.ANTHROPIC_API_KEY = '';
    await expect(
      callProviderModel({
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        maxOutputTokens: 4000,
        reasoning: 'adaptive',
      }),
    ).rejects.toThrow(/ANTHROPIC_API_KEY is not configured/);

    envMock.GEMINI_API_KEY = '';
    await expect(
      callProviderModel({
        provider: 'google',
        model: 'gemini-2.5-flash',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        maxOutputTokens: 4000,
        reasoning: 'adaptive',
      }),
    ).rejects.toThrow(/GEMINI_API_KEY is not configured/);

    envMock.OPENAI_API_KEY = '';
    await expect(
      callProviderModel({
        provider: 'openai',
        model: 'gpt-5.4-mini',
        system: 's',
        messages: [{ role: 'user', content: 'hi' }],
        maxOutputTokens: 4000,
        reasoning: { effort: 'medium' },
      }),
    ).rejects.toThrow(/OPENAI_API_KEY is not configured/);
  });
});

describe('Anthropic adaptive reasoning', () => {
  it('sends thinking type adaptive on Sonnet 5.5 without 400 errors', async () => {
    aiMocks.generateText.mockResolvedValue({
      text: '{"ok":true,"answer":"yes"}',
      finishReason: 'stop',
      rawFinishReason: 'end_turn',
      content: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: '{"ok":true,"answer":"yes"}' }],
      usage: { inputTokens: 100, outputTokens: 250, outputTokenDetails: { reasoningTokens: 200 } },
    });

    const res = await callProviderModel({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 4000,
      reasoning: 'adaptive',
      outputSchema: schema,
    });

    expect(aiMocks.generateText.mock.calls[0][0].providerOptions).toEqual({
      anthropic: { thinking: { type: 'adaptive' } },
    });
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 250, reasoningTokens: 200 });
    expect(res.blocks).toBe('thinking:1,text:1');
    // 100 * $2/1M + 250 * $10/1M = 0.0002 + 0.0025 = 0.002700
    expect(res.costUsd).toBe('0.002700');
  });

  it('bills Anthropic cache creation and cache read tokens at cache rates instead of full input price', async () => {
    aiMocks.generateText.mockResolvedValue({
      text: '{"ok":true,"answer":"cached"}',
      finishReason: 'stop',
      rawFinishReason: 'end_turn',
      content: [{ type: 'text', text: '{"ok":true,"answer":"cached"}' }],
      usage: {
        inputTokens: 4000,
        outputTokens: 100,
        inputTokenDetails: { noCacheTokens: 500, cacheWriteTokens: 0, cacheReadTokens: 3500 },
      },
    });

    const res = await callProviderModel({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 4000,
      reasoning: 'adaptive',
      cacheSystem: true,
    });

    // 500*$2/M + 3500*$0.10/M + 100*$10/M = 0.001 + 0.00035 + 0.001 = 0.002350 (vs 0.009000 uncached)
    expect(res.costUsd).toBe('0.002350');
    expect(res.usage).toMatchObject({
      inputTokens: 4000,
      uncachedInputTokens: 500,
      cacheCreationTokens: 0,
      cacheReadTokens: 3500,
    });
  });
});

describe('Google Gemini adapter', () => {
  it('maps request, fileUri/inline attachments, thinkingConfig, structured output, and thinking cost', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          responseId: 'gem_1',
          modelVersion: 'gemini-2.5-flash-001',
          candidates: [
            {
              content: {
                parts: [
                  { text: 'internal thought', thought: true },
                  { text: '{"ok":true,"answer":"clear"}' },
                ],
              },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: {
            promptTokenCount: 1000,
            candidatesTokenCount: 200,
            thoughtsTokenCount: 300,
            totalTokenCount: 1500,
          },
        }),
        { status: 200, headers: { 'x-request-id': 'req_gem_1' } },
      ),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const res = await callProviderModel({
      provider: 'google',
      model: 'gemini-2.5-flash',
      system: 'sys',
      messages: [
        {
          role: 'user',
          content: 'inspect video',
          attachments: [
            { mediaType: 'video/mp4', fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/abc' },
            { mediaType: 'image/jpeg', dataBase64: 'AAAA' },
          ],
        },
      ],
      maxOutputTokens: 4000,
      reasoning: 'adaptive',
      outputSchema: schema,
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/gemini-2.5-flash:generateContent');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('test-gemini');
    const body = JSON.parse(init.body as string);
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: -1 });
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toBeDefined();
    expect(body.contents[0].parts).toEqual([
      { text: 'inspect video' },
      { fileData: { mimeType: 'video/mp4', fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/abc' } },
      { inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } },
    ]);

    expect(res.text).toBe('{"ok":true,"answer":"clear"}');
    expect(res.stopReason).toBe('stop');
    expect(res.blocks).toBe('thinking:1,text:1');
    // outputTokens = 200 + 300 = 500; cost = 1000 * $0.30/1M + 500 * $2.50/1M = 0.0003 + 0.00125 = 0.001550
    expect(res.usage).toEqual({ inputTokens: 1000, outputTokens: 500, reasoningTokens: 300 });
    expect(res.costUsd).toBe('0.001550');
  });

  it('maps Gemini 429/503/401/400 errors to TransientStageError / NonTransientStageError', async () => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"Rate limit"}}', { status: 429, headers: { 'retry-after': '2' } })) as unknown as typeof fetch;
    const e429 = await callProviderModel({ provider: 'google', model: 'gemini-2.5-flash', system: 's', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4000, reasoning: 'off' }).catch((e) => e);
    expect(e429).toBeInstanceOf(TransientStageError);
    expect(getStageErrorContext(e429)).toMatchObject({ statusCode: 429, recoveryKind: 'rate_limit_exhausted' });

    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"Bad key"}}', { status: 401 })) as unknown as typeof fetch;
    const e401 = await callProviderModel({ provider: 'google', model: 'gemini-2.5-flash', system: 's', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4000, reasoning: 'off' }).catch((e) => e);
    expect(e401).toBeInstanceOf(NonTransientStageError);
    expect(getStageErrorContext(e401)).toMatchObject({ statusCode: 401, recoveryKind: 'provider_auth' });

    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"Invalid schema"}}', { status: 400 })) as unknown as typeof fetch;
    const e400 = await callProviderModel({ provider: 'google', model: 'gemini-2.5-flash', system: 's', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4000, reasoning: 'off', outputSchema: schema }).catch((e) => e);
    expect(e400).toBeInstanceOf(NonTransientStageError);
    expect(getStageErrorContext(e400)).toMatchObject({ statusCode: 400, provider: 'google' });
  });

  it('uploads video/mp4 via Google Files API, polls until ACTIVE, calls generateContent, and deletes in finally', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gem-files-test-'));
    const mp4Path = path.join(tmpDir, 'sample.mp4');
    await fs.writeFile(mp4Path, Buffer.from('fake-mp4-bytes'));

    try {
      const fetchMock = vi
        .fn()
        // 1. Start resumable upload
        .mockResolvedValueOnce(
          new Response('', {
            status: 200,
            headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-1' },
          }),
        )
        // 2. Finalize upload (initially ACTIVE so uploadGeminiFile needs zero sleep in callProviderModel)
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              file: {
                name: 'files/vid123',
                uri: 'https://generativelanguage.googleapis.com/v1beta/files/vid123',
                mimeType: 'video/mp4',
                state: 'ACTIVE',
              },
            }),
            { status: 200 },
          ),
        )
        // 3. generateContent
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{"ok":true,"answer":"watched"}' }] }, finishReason: 'STOP' }],
              usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 50 },
            }),
            { status: 200 },
          ),
        )
        // 4. DELETE cleanup
        .mockResolvedValueOnce(new Response('', { status: 200 }));

      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const res = await callProviderModel({
        provider: 'google',
        model: 'gemini-2.5-pro',
        system: 'sys',
        messages: [
          {
            role: 'user',
            content: 'review video',
            attachments: [{ mediaType: 'video/mp4', filePath: mp4Path }],
          },
        ],
        maxOutputTokens: 4000,
        reasoning: 'adaptive',
        outputSchema: schema,
      });

      expect(res.text).toBe('{"ok":true,"answer":"watched"}');
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect(fetchMock.mock.calls[0][0]).toContain('/upload/v1beta/files');
      expect(fetchMock.mock.calls[1][0]).toBe('https://generativelanguage.googleapis.com/upload/session-1');
      const genBody = JSON.parse((fetchMock.mock.calls[2][1] as RequestInit).body as string);
      expect(genBody.contents[0].parts[1]).toEqual({
        fileData: { mimeType: 'video/mp4', fileUri: 'https://generativelanguage.googleapis.com/v1beta/files/vid123' },
      });
      expect(fetchMock.mock.calls[3][0]).toContain('/v1beta/files/vid123');
      expect((fetchMock.mock.calls[3][1] as RequestInit).method).toBe('DELETE');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('cleans up uploaded Gemini file in finally even when generateContent throws', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gem-files-err-'));
    const mp4Path = path.join(tmpDir, 'sample.mp4');
    await fs.writeFile(mp4Path, Buffer.from('fake-mp4-bytes'));

    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response('', {
            status: 200,
            headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-2' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              file: {
                name: 'files/vid999',
                uri: 'https://generativelanguage.googleapis.com/v1beta/files/vid999',
                mimeType: 'video/mp4',
                state: 'ACTIVE',
              },
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(new Response('{"error":{"message":"Quota exceeded"}}', { status: 429 }))
        .mockResolvedValueOnce(new Response('', { status: 200 }));

      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const err = await callProviderModel({
        provider: 'google',
        model: 'gemini-2.5-pro',
        system: 'sys',
        messages: [{ role: 'user', content: 'review', attachments: [{ mediaType: 'video/mp4', filePath: mp4Path }] }],
        maxOutputTokens: 4000,
        reasoning: 'adaptive',
      }).catch((e) => e);

      expect(err).toBeInstanceOf(TransientStageError);
      expect(fetchMock).toHaveBeenCalledTimes(4);
      expect((fetchMock.mock.calls[3][1] as RequestInit).method).toBe('DELETE');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('polls PROCESSING -> ACTIVE, enforces 2 GB size guard, and normalizes 413/429 Paid-tier errors', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gem-files-poll-'));
    const mp4Path = path.join(tmpDir, 'sample.mp4');
    await fs.writeFile(mp4Path, Buffer.from('fake-mp4-bytes'));

    try {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          new Response('', {
            status: 200,
            headers: { 'x-goog-upload-url': 'https://generativelanguage.googleapis.com/upload/session-3' },
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              file: {
                name: 'files/vidpoll',
                uri: 'https://generativelanguage.googleapis.com/v1beta/files/vidpoll',
                state: 'PROCESSING',
              },
            }),
            { status: 200 },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              name: 'files/vidpoll',
              uri: 'https://generativelanguage.googleapis.com/v1beta/files/vidpoll',
              mimeType: 'video/mp4',
              state: 'ACTIVE',
            }),
            { status: 200 },
          ),
        );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const uploaded = await uploadGeminiFile({
        apiKey: 'test-gemini',
        filePath: mp4Path,
        mediaType: 'video/mp4',
        model: 'gemini-2.5-pro',
        pollIntervalMs: 1,
        maxPollAttempts: 3,
        sleep: async () => undefined,
      });
      expect(uploaded.uri).toBe('https://generativelanguage.googleapis.com/v1beta/files/vidpoll');
      expect(fetchMock).toHaveBeenCalledTimes(3);

      // 2 GB size guard before network
      const statSpy = vi.spyOn(fs, 'stat').mockResolvedValueOnce({
        isFile: () => true,
        size: MAX_GEMINI_FILE_BYTES + 1,
      } as never);
      const sizeErr = await uploadGeminiFile({
        apiKey: 'test-gemini',
        filePath: mp4Path,
        mediaType: 'video/mp4',
        model: 'gemini-2.5-pro',
      }).catch((e) => e);
      statSpy.mockRestore();
      expect(sizeErr).toBeInstanceOf(NonTransientStageError);
      expect(getStageErrorContext(sizeErr)).toMatchObject({ statusCode: 413, recoveryKind: 'payload_too_large' });

      // 429 Free-tier / billing error -> NonTransientStageError (provider_capacity)
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response('{"error":{"message":"Free_tier quota exceeded; enable billing"}}', { status: 429 })) as unknown as typeof fetch;
      const tierErr = await uploadGeminiFile({
        apiKey: 'test-gemini',
        filePath: mp4Path,
        mediaType: 'video/mp4',
        model: 'gemini-2.5-pro',
      }).catch((e) => e);
      expect(tierErr).toBeInstanceOf(NonTransientStageError);
      expect(getStageErrorContext(tierErr)).toMatchObject({ statusCode: 429, recoveryKind: 'provider_capacity' });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('OpenAI adapter', () => {
  it('maps reasoning_effort, structured output, usage, and costUsd', async () => {
    openAiCreateMock.mockResolvedValue({
      id: 'chatcmpl_1',
      model: 'gpt-5-mini-2025-08-07',
      choices: [{ message: { content: '{"ok":true,"answer":"done"}' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 400,
        completion_tokens_details: { reasoning_tokens: 250 },
      },
    });

    const res = await callProviderModel({
      provider: 'openai',
      model: 'gpt-5.4-mini',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      maxOutputTokens: 4000,
      reasoning: { effort: 'medium' },
      outputSchema: schema,
    });

    expect(openAiCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-5.4-mini',
        max_completion_tokens: 4000,
        reasoning_effort: 'medium',
        response_format: expect.objectContaining({ type: 'json_schema' }),
      }),
    );
    expect(res.usage).toEqual({ inputTokens: 1000, outputTokens: 400, reasoningTokens: 250 });
    // 1000 * $0.75/1M + 400 * $4.50/1M = 0.00075 + 0.0018 = 0.002550
    expect(res.costUsd).toBe('0.002550');
    expect(res.blocks).toBe('thinking:1,text:1');
  });

  it('maps OpenAI APIError and timeout errors cleanly', async () => {
    const ApiErr = (OpenAI as unknown as { APIError: new (s: number | undefined, e: { message?: string; code?: string } | undefined, m: string) => Error }).APIError;
    const TimeoutErr = (OpenAI as unknown as { APIConnectionTimeoutError: new (m?: string) => Error }).APIConnectionTimeoutError;

    openAiCreateMock.mockRejectedValueOnce(new ApiErr(429, { code: 'rate_limit_exceeded' }, 'rate limited'));
    const e429 = await callProviderModel({ provider: 'openai', model: 'gpt-5.4-mini', system: 's', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4000, reasoning: 'off' }).catch((e) => e);
    expect(e429).toBeInstanceOf(TransientStageError);
    expect(getStageErrorContext(e429)).toMatchObject({ statusCode: 429, recoveryKind: 'rate_limit_exhausted' });

    openAiCreateMock.mockRejectedValueOnce(new ApiErr(429, { code: 'insufficient_quota' }, 'insufficient_quota'));
    const eQuota = await callProviderModel({ provider: 'openai', model: 'gpt-5.4-mini', system: 's', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4000, reasoning: 'off' }).catch((e) => e);
    expect(eQuota).toBeInstanceOf(NonTransientStageError);
    expect(getStageErrorContext(eQuota)).toMatchObject({ statusCode: 429, recoveryKind: 'provider_capacity' });

    openAiCreateMock.mockRejectedValueOnce(new TimeoutErr('timed out'));
    const eTimeout = await callProviderModel({ provider: 'openai', model: 'gpt-5.4-mini', system: 's', messages: [{ role: 'user', content: 'hi' }], maxOutputTokens: 4000, reasoning: 'off' }).catch((e) => e);
    expect(eTimeout).toBeInstanceOf(TransientStageError);
  });
});
