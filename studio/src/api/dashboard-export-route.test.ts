import Fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getPresetAttributionDashboard: vi.fn(),
  identity: vi.fn(),
  verifyExportLinkToken: vi.fn(),
}));

vi.mock('../models/repositories/dashboard.repository', () => ({
  getPresetAttributionDashboard: mocks.getPresetAttributionDashboard,
}));

vi.mock('../auth', () => ({
  resolveRequestIdentity: mocks.identity,
  verifyExportLinkToken: mocks.verifyExportLinkToken,
}));

import { registerDashboardExportRoute } from './dashboard-export-route';

const app = Fastify();

const SAMPLE_DASHBOARD = {
  groups: [
    {
      presetKey: 'history',
      videoKind: 'short' as const,
      n: 4,
      lowSample: true,
      avgViews: 1200,
      avgWatchTimeMinutes: 15,
      avgRetentionPct: 72.5,
      avgRetentionMarks: { sec3: 0.88, sec10: 0.71, sec30: 0.54, pct50: 0.68, pct90: 0.42 },
      totalRepairs: 1,
      avgRepairCostUsd: 0.0125,
    },
  ],
  runs: [
    {
      pipelineRunId: 'run-1',
      channelId: 'ch-1',
      presetKey: 'history',
      presetVersion: 2,
      videoKind: 'short' as const,
      formatKey: 'mini-doc',
      hookKind: 'question' as const,
      hookWordCount: 9,
      hookHasFigure: true,
      repairCount: 1,
      repairCostUsd: 0.0125,
      views: 1200,
      likes: 80,
      comments: 5,
      watchTimeMinutes: 15,
      retentionPct: 72.5,
      retentionMarks: { sec3: 0.88, sec10: 0.71, sec30: 0.54, pct50: 0.68, pct90: 0.42 },
    },
  ],
  metricsNote: 'Sample note',
};

beforeAll(async () => {
  await registerDashboardExportRoute(app);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.identity.mockReturnValue({ kind: 'unauthenticated' });
  mocks.verifyExportLinkToken.mockReturnValue(null);
  mocks.getPresetAttributionDashboard.mockResolvedValue(SAMPLE_DASHBOARD);
});

describe('GET /dashboard/presets/export (Sprint 6 Task 9 FE)', () => {
  it('rejects unauthenticated requests without a signed token', async () => {
    const res = await app.inject({ method: 'GET', url: '/dashboard/presets/export' });
    expect(res.statusCode).toBe(401);
    expect(mocks.getPresetAttributionDashboard).not.toHaveBeenCalled();
  });

  it('serves CSV with Content-Disposition attachment when a valid signed token is provided', async () => {
    mocks.verifyExportLinkToken.mockReturnValue({
      purpose: 'preset-export-link',
      tenantId: 'tenant-1',
      videoKind: 'short',
      format: 'csv',
    });

    const res = await app.inject({
      method: 'GET',
      url: '/dashboard/presets/export?format=csv&videoKind=short&t=valid-token',
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toBe('attachment; filename="7ai-preset-analytics.csv"');
    expect(mocks.getPresetAttributionDashboard).toHaveBeenCalledWith('tenant-1', {
      channelId: undefined,
      videoKind: 'short',
    });
    const [header, row] = res.body.split('\n');
    expect(header).toContain('presetKey');
    expect(header).toContain('videoKind');
    expect(header).toContain('pipelineRunId');
    expect(header).toContain('ret_3s');
    expect(header).toContain('ret_10s');
    expect(header).toContain('ret_30s');
    expect(header).toContain('repairCount');
    expect(header).toContain('repairCostUsd');
    expect(row).toContain('run-1,ch-1,history,2,short');
  });

  it('rejects mismatched or invalid signed tokens without calling the repository', async () => {
    mocks.verifyExportLinkToken.mockReturnValue({
      purpose: 'preset-export-link',
      tenantId: 'tenant-1',
      videoKind: 'short',
      format: 'csv',
    });

    // Mismatched videoKind
    const wrongKind = await app.inject({
      method: 'GET',
      url: '/dashboard/presets/export?format=csv&videoKind=long&t=valid-token',
    });
    expect(wrongKind.statusCode).toBe(401);

    // Mismatched format
    const wrongFormat = await app.inject({
      method: 'GET',
      url: '/dashboard/presets/export?format=json&videoKind=short&t=valid-token',
    });
    expect(wrongFormat.statusCode).toBe(401);

    // Forged / expired token
    mocks.verifyExportLinkToken.mockReturnValue(null);
    const forged = await app.inject({
      method: 'GET',
      url: '/dashboard/presets/export?format=csv&t=forged',
    });
    expect(forged.statusCode).toBe(401);
    expect(mocks.getPresetAttributionDashboard).not.toHaveBeenCalled();
  });

  it('supports session-authenticated JSON export scoped to the session tenant', async () => {
    mocks.identity.mockReturnValue({ kind: 'session', userId: 'u1', tenantId: 'tenant-2', role: 'owner' });

    const res = await app.inject({
      method: 'GET',
      url: '/dashboard/presets/export?format=json&videoKind=long',
      headers: { authorization: 'Bearer session-jwt' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['content-disposition']).toBe('attachment; filename="7ai-preset-analytics.json"');
    expect(mocks.getPresetAttributionDashboard).toHaveBeenCalledWith('tenant-2', {
      channelId: undefined,
      videoKind: 'long',
    });
  });

  it('rejects invalid format or videoKind query parameters with 400', async () => {
    mocks.identity.mockReturnValue({ kind: 'session', userId: 'u1', tenantId: 'tenant-1', role: 'owner' });
    expect((await app.inject({ method: 'GET', url: '/dashboard/presets/export?format=xml' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/dashboard/presets/export?videoKind=reel' })).statusCode).toBe(400);
  });
});
