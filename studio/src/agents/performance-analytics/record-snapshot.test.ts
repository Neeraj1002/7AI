import { describe, it, expect, vi, beforeEach } from 'vitest';

const insertMock = vi.hoisted(() => vi.fn());
const fetchStatsMock = vi.hoisted(() => vi.fn());
const fetchCurveMock = vi.hoisted(() => vi.fn());
const fetchSummaryMock = vi.hoisted(() => vi.fn());
const findManyMock = vi.hoisted(() => vi.fn());

vi.mock('../../models/repositories/performance-snapshot.repository', () => ({
  insertPerformanceSnapshot: insertMock,
  listCompletedRunsWithPublishedVideo: vi.fn(),
  latestSnapshotAtByRun: vi.fn(),
}));
vi.mock('./youtube-stats-client', () => ({ fetchVideoStatsViaProvider: fetchStatsMock }));
vi.mock('./youtube-analytics-client', () => ({
  fetchRetentionCurveViaProvider: fetchCurveMock,
  fetchSummaryMetricsViaProvider: fetchSummaryMock,
  fetchLongFormMetricsViaProvider: fetchSummaryMock,
}));
vi.mock('../../models/prisma-client', () => ({
  prisma: { pipelineRun: { findMany: findManyMock } },
}));

import { recordSnapshot } from './index';
import { getPresetAttributionDashboard } from '../../models/repositories/dashboard.repository';

describe('recordSnapshot watchTimeMinutes & retentionPct (Sprint 6 Task 9, R4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.YOUTUBE_STUB = '0';
    process.env.YOUTUBE_ANALYTICS_STUB = '0';
    fetchStatsMock.mockResolvedValue({ views: 120, likes: 12, comments: 2 });
    fetchCurveMock.mockResolvedValue([{ elapsedVideoTimeRatio: 0.5, audienceWatchRatio: 0.65 }]);
    insertMock.mockImplementation(async (input) => ({ id: 'snap-1', ...input }));
  });

  it('populates watchTimeMinutes and retentionPct for Shorts when Analytics returns metrics', async () => {
    fetchSummaryMock.mockResolvedValue({
      averageViewDurationSec: 32,
      averageViewPercentage: 71.11,
      estimatedMinutesWatched: 64.5,
      impressionsClickThroughRate: null,
    });
    await recordSnapshot({
      tenantId: 't1',
      channelId: 'c1',
      pipelineRunId: 'r1',
      youtubeVideoId: 'yt-1',
      videoKind: 'short',
    });
    expect(insertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        watchTimeMinutes: '64.50',
        retentionPct: '71.11',
      }),
    );
  });

  it('leaves watchTimeMinutes and retentionPct undefined on 403 / Analytics failure without fabricating zeros', async () => {
    fetchSummaryMock.mockRejectedValue(new Error('403 SERVICE_DISABLED'));
    await recordSnapshot({
      tenantId: 't1',
      channelId: 'c1',
      pipelineRunId: 'r1',
      youtubeVideoId: 'yt-1',
      videoKind: 'long',
    });
    const arg = insertMock.mock.calls[0][0];
    expect(arg.watchTimeMinutes).toBeUndefined();
    expect(arg.retentionPct).toBeUndefined();
  });
});

describe('getPresetAttributionDashboard', () => {
  beforeEach(() => {
    findManyMock.mockReset();
  });

  it('scopes by tenantId and filters by videoKind cleanly', async () => {
    findManyMock.mockResolvedValue([
      {
        id: 'run-1',
        channelId: 'ch-1',
        creationOptions: { presetKey: 'history', videoKind: 'long' },
        stages: [],
        usageEvents: [],
        performanceSnapshots: [],
      },
      {
        id: 'run-2',
        channelId: 'ch-1',
        creationOptions: { presetKey: 'puzzle-reveal', videoKind: 'short' },
        stages: [],
        usageEvents: [],
        performanceSnapshots: [],
      },
    ]);

    const res = await getPresetAttributionDashboard('tenant-abc', { videoKind: 'short' });
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 'tenant-abc', status: 'completed' }),
      }),
    );
    expect(res.runs).toHaveLength(1);
    expect(res.runs[0].pipelineRunId).toBe('run-2');
    expect(res.runs[0].presetKey).toBe('puzzle-reveal');
  });
});
