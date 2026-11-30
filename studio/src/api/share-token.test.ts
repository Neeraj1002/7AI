import fs from 'node:fs/promises';
import Fastify from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mintVideoShareToken, verifyVideoShareToken } from './share-token';

const { tmpDir, tmpVideoPath } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('node:path') as typeof import('node:path');
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), '7ai-share-'));
  const vPath = nodePath.join(dir, 'run-1.mp4');
  nodeFs.writeFileSync(vPath, Buffer.from('00000018ftypmp42', 'utf8'));
  return { tmpDir: dir, tmpVideoPath: vPath };
});

vi.mock('../models/repositories/pipeline-run.repository', () => ({
  findPipelineRunById: vi.fn(async (id: string) =>
    id === 'run-1' ? { id: 'run-1', tenantId: 't1', channelId: 'c1' } : null,
  ),
}));
vi.mock('../models/repositories/pipeline-stage.repository', () => ({
  findLatestAttempt: vi.fn(async () => ({ status: 'completed', output: { videoPath: tmpVideoPath } })),
  listStagesForRun: vi.fn(async () => []),
}));

import { registerVideoRoute } from './video-route';
import { env } from '../config/env';

describe('Sprint 7 Task 5: signed mobile video share token & route security', () => {
  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('mints and verifies scoped share tokens and rejects expired/tampered/cross-tenant tokens', () => {
    const secret = 'test-signing-secret-32-characters-long';
    const now = 1_700_000_000_000;
    const { token } = mintVideoShareToken({ tenantId: 't1', runId: 'run-1', secret, ttlSeconds: 300, nowMs: now });

    expect(verifyVideoShareToken({ token, secret, expectedTenantId: 't1', expectedRunId: 'run-1', nowMs: now + 60_000 }).ok).toBe(true);
    expect(verifyVideoShareToken({ token, secret, expectedTenantId: 't2', expectedRunId: 'run-1', nowMs: now + 60_000 }).ok).toBe(false);
    expect(verifyVideoShareToken({ token, secret, expectedTenantId: 't1', expectedRunId: 'run-1', nowMs: now + 400_000 }).ok).toBe(false);
    expect(verifyVideoShareToken({ token: `${token}tamper`, secret, nowMs: now }).ok).toBe(false);
  });

  it('streams video with Content-Disposition attachment for valid share link and returns 401/403 otherwise', async () => {
    const prevSecret = env.JWT_SECRET;
    (env as { JWT_SECRET?: string }).JWT_SECRET = 'route-test-secret-32-chars-minimum!';
    const fastify = Fastify();
    await registerVideoRoute(fastify);

    try {
      const valid = mintVideoShareToken({ tenantId: 't1', runId: 'run-1', secret: env.JWT_SECRET! });
      const resOk = await fastify.inject({ method: 'GET', url: `/runs/run-1/video?share=${encodeURIComponent(valid.token)}` });
      expect(resOk.statusCode).toBe(200);
      expect(resOk.headers['content-disposition']).toBe('attachment; filename="run-1.mp4"');

      const wrongTenant = mintVideoShareToken({ tenantId: 't2', runId: 'run-1', secret: env.JWT_SECRET! });
      const resForbidden = await fastify.inject({ method: 'GET', url: `/runs/run-1/video?share=${encodeURIComponent(wrongTenant.token)}` });
      expect(resForbidden.statusCode).toBe(403);

      const expired = mintVideoShareToken({
        tenantId: 't1',
        runId: 'run-1',
        secret: env.JWT_SECRET!,
        ttlSeconds: 60,
        nowMs: Date.now() - 120_000,
      });
      const resExpired = await fastify.inject({ method: 'GET', url: `/runs/run-1/video?share=${encodeURIComponent(expired.token)}` });
      expect(resExpired.statusCode).toBe(401);

      const resTampered = await fastify.inject({ method: 'GET', url: '/runs/run-1/video?share=bad.token' });
      expect(resTampered.statusCode).toBe(401);
    } finally {
      (env as { JWT_SECRET?: string }).JWT_SECRET = prevSecret;
      await fastify.close();
    }
  });
});
