import { describe, it, expect, vi, beforeEach } from 'vitest';

const getPresetAttributionMock = vi.hoisted(() => vi.fn());

const authMocks = vi.hoisted(() => ({
  isAuthConfigured: vi.fn(),
  signExportLinkToken: vi.fn(),
}));

vi.mock('../../auth', () => ({
  isAuthConfigured: authMocks.isAuthConfigured,
  signExportLinkToken: authMocks.signExportLinkToken,
}));

vi.mock('../../models/repositories/dashboard.repository', () => ({
  getOperationalDashboard: vi.fn(),
  getCostDashboard: vi.fn(),
  getContentPerformanceDashboard: vi.fn(),
  getQualityDashboard: vi.fn(),
  getChannelComparisonDashboard: vi.fn(),
  getGateAnalytics: vi.fn(),
  getDeviceComparisonDashboard: vi.fn(),
  getPresetAttributionDashboard: getPresetAttributionMock,
}));

import { dashboardRouter } from './dashboard';

describe('dashboardRouter.presets (Sprint 6 Task 9, P21)', () => {
  beforeEach(() => {
    getPresetAttributionMock.mockReset();
    getPresetAttributionMock.mockResolvedValue({ groups: [], runs: [], metricsNote: 'note' });
    authMocks.isAuthConfigured.mockReturnValue(true);
    authMocks.signExportLinkToken.mockReturnValue('signed-export-token');
  });

  it('forwards ctx.tenantId and videoKind filter to getPresetAttributionDashboard', async () => {
    const callerA = dashboardRouter.createCaller({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: 'u-1',
      role: 'owner',
      identityKind: 'session',
    });
    await callerA.presets({ videoKind: 'short' });
    expect(getPresetAttributionMock).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', {
      channelId: undefined,
      videoKind: 'short',
    });

    const callerB = dashboardRouter.createCaller({
      tenantId: '22222222-2222-4222-8222-222222222222',
      userId: 'u-2',
      role: 'owner',
      identityKind: 'session',
    });
    const channelId = '33333333-3333-4333-8333-333333333333';
    await callerB.presets({ channelId, videoKind: 'long' });
    expect(getPresetAttributionMock).toHaveBeenLastCalledWith('22222222-2222-4222-8222-222222222222', {
      channelId,
      videoKind: 'long',
    });
  });

  it('mints a signed presetExportLink scoped to ctx.tenantId and filters', async () => {
    const caller = dashboardRouter.createCaller({
      tenantId: '11111111-1111-4111-8111-111111111111',
      userId: 'u-1',
      role: 'owner',
      identityKind: 'session',
    });
    const res = await caller.presetExportLink({ videoKind: 'long', format: 'csv' });
    expect(authMocks.signExportLinkToken).toHaveBeenCalledWith({
      tenantId: '11111111-1111-4111-8111-111111111111',
      channelId: undefined,
      videoKind: 'long',
      format: 'csv',
    });
    expect(res.urlPath).toBe('/dashboard/presets/export?format=csv&videoKind=long&t=signed-export-token');
  });
});
