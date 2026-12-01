import { afterEach, expect, it, vi } from 'vitest';
import { createTrpcClient, LONG_LLM_MUTATION_TIMEOUT_MS } from './trpc';

afterEach(() => vi.unstubAllGlobals());

it('keeps the five Content profile reads under the Fastify route parameter limit', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const route = new URL(url);
    const path = route.pathname.slice('/trpc/'.length);
    requests.push(path);
    if (path.length > 100) {
      return Response.json({ code: 'FST_ERR_MAX_PARAM_LENGTH', statusCode: 414 }, { status: 414 });
    }
    const replies = path.split(',').map(() => ({ result: { data: { json: [] } } }));
    return Response.json(route.searchParams.has('batch') ? replies : replies[0]);
  });

  const client = createTrpcClient('https://example.test', 'test-token');
  const input = { channelId: '00000000-0000-4000-8000-000000000001' };
  await Promise.all([
    client.options.list.query(),
    client.channels.getActiveProfile.query(input),
    client.channels.listProfileVersions.query(input),
    client.channels.directionPresets.query(),
    client.channels.listFormats.query(),
  ]);

  expect(requests).toEqual(expect.arrayContaining(['channels.directionPresets', 'channels.listFormats']));
  expect(requests.flatMap((path) => path.split(',')).sort()).toEqual([
    'channels.directionPresets',
    'channels.getActiveProfile',
    'channels.listFormats',
    'channels.listProfileVersions',
    'options.list',
  ]);
});

it('gives runs.applyScriptFixes a 90s timeout instead of the 10s default', async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
        setTimeout(() => {
          resolve(Response.json({ result: { data: { json: { patchedScript: 'patched text' } } } }));
        }, 15_000);
      });
    });

    const client = createTrpcClient('https://example.test', 'test-token');
    const promise = client.runs.applyScriptFixes.mutate({
      runId: '00000000-0000-4000-8000-000000000001',
      findings: [{ title: 'Fix', explanation: 'Apply fix' }],
    });

    expect(LONG_LLM_MUTATION_TIMEOUT_MS).toBe(90_000);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(promise).resolves.toEqual({ patchedScript: 'patched text' });
  } finally {
    vi.useRealTimers();
  }
});
