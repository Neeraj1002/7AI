import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findChannelById: vi.fn(),
  findByChannel: vi.fn(),
  updatePipelineRun: vi.fn(),
  sumUsageCostForRun: vi.fn(),
  loadResolvedConfig: vi.fn(),
  findLatestAttempt: vi.fn(),
  findLatestCompletedAttempt: vi.fn(),
  countCachedStills: vi.fn(),
  hasCachedNarration: vi.fn(),
}));
vi.mock('../models/repositories/channel.repository', () => ({ findChannelById: mocks.findChannelById }));
vi.mock('../models/repositories/agent-credential.repository', () => ({ findByChannel: mocks.findByChannel }));
vi.mock('../models/repositories/pipeline-run.repository', () => ({ updatePipelineRun: mocks.updatePipelineRun }));
vi.mock('../models/repositories/usage-event.repository', () => ({ sumUsageCostForRun: mocks.sumUsageCostForRun }));
vi.mock('../models/repositories/pipeline-stage.repository', () => ({
  findLatestAttempt: mocks.findLatestAttempt,
  findLatestCompletedAttempt: mocks.findLatestCompletedAttempt,
}));
vi.mock('../ai-visuals/cache', () => ({
  countCachedStills: mocks.countCachedStills,
  hasCachedNarration: mocks.hasCachedNarration,
}));
vi.mock('./resolved-config', () => ({ loadResolvedConfig: mocks.loadResolvedConfig }));

import { preflightGate } from './preflight-gate';

const baseConfig = { audioDefaultVoice: 'coral', videoKind: 'long', targetSeconds: 120, visualSecondsPerStill: 5, audioDefaultMoodTag: 'inspirational' };
const deps = () => ({ probeProvider: vi.fn().mockResolvedValue(undefined), musicTracks: vi.fn().mockReturnValue([]), spentUsd: vi.fn().mockResolvedValue(0) });
const run = (extra: Record<string, unknown> = {}) => ({ id: 'r1', channelId: 'c1', creationOptions: { maxCostUsd: 1, ...extra } }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findChannelById.mockResolvedValue({ id: 'c1', brandAssets: {} });
  mocks.findByChannel.mockResolvedValue({ id: 'cred' });
  mocks.loadResolvedConfig.mockResolvedValue(baseConfig);
  mocks.findLatestAttempt.mockResolvedValue(null);
  mocks.findLatestCompletedAttempt.mockResolvedValue(null);
  mocks.countCachedStills.mockResolvedValue(0);
  mocks.hasCachedNarration.mockResolvedValue(false);
  mocks.updatePipelineRun.mockImplementation(async (_id, patch) => ({ id: 'r1', ...patch }));
});

describe('preflightGate', () => {
  it('lets a healthy run through and writes nothing', async () => {
    expect(await preflightGate(run(), 'video_generation', deps(), false)).toBeNull();
    expect(mocks.updatePipelineRun).not.toHaveBeenCalled();
  });

  it('parks the run in needs_attention with the message and the block record, before any spend', async () => {
    mocks.loadResolvedConfig.mockResolvedValue({ ...baseConfig, audioDefaultVoice: 'robot' });
    const blocked = await preflightGate(run(), 'video_generation', deps(), false);
    expect(blocked).toMatchObject({ status: 'needs_attention', currentStage: 'video_generation' });
    const patch = mocks.updatePipelineRun.mock.calls[0][1];
    expect(patch.lastError).toMatch(/Stopped before spending anything.*Voice/);
    expect(patch.creationOptionsMerge.preflightBlock.issues[0]).toMatchObject({ check: 'voice', setting: 'Voice' });
  });

  it('clears an earlier block once the checks pass', async () => {
    const earlier = { stage: 'video_generation', at: 'x', issues: [{ check: 'voice', setting: 'Voice', message: 'm' }] };
    expect(await preflightGate(run({ preflightBlock: earlier }), 'video_generation', deps(), false)).toBeNull();
    expect(mocks.updatePipelineRun).toHaveBeenCalledWith('r1', { creationOptionsMerge: { preflightBlock: null } });
  });

  it('is skipped entirely when disabled (tests and stubbed dry runs)', async () => {
    mocks.loadResolvedConfig.mockResolvedValue({ ...baseConfig, audioDefaultVoice: 'robot' });
    expect(await preflightGate(run(), 'video_generation', deps(), true)).toBeNull();
  });

  it('blocks publishing for a channel flagged as needing a YouTube reconnect', async () => {
    mocks.findChannelById.mockResolvedValue({ id: 'c1', brandAssets: { youtubeAuthError: { at: 'x', code: 'invalid_grant' } } });
    const blocked = await preflightGate(run(), 'publishing', deps(), false);
    expect(blocked).toMatchObject({ status: 'needs_attention', currentStage: 'publishing' });
  });
});

describe('a regeneration is not priced as a new video (real run, 19 Oct)', () => {
  const tight = (spent: number) => ({ probeProvider: vi.fn().mockResolvedValue(undefined), musicTracks: vi.fn().mockReturnValue([]), spentUsd: vi.fn().mockResolvedValue(spent) });

  it('blocks a first video attempt that cannot fit, as before', async () => {
    const blocked = await preflightGate(run({ maxCostUsd: 0.5 }), 'video_generation', tight(0.36), false);
    expect(blocked).toMatchObject({ status: 'needs_attention' });
  });

  it('lets a regeneration through when only planning is left to pay for, because the pictures and narration are cached', async () => {
    mocks.findLatestCompletedAttempt.mockResolvedValue({ attemptNumber: 1, status: 'completed' });
    expect(await preflightGate(run({ maxCostUsd: 0.5 }), 'video_generation', tight(0.36), false)).toBeNull();
  });

  it('still blocks a regeneration that has really used up the limit', async () => {
    mocks.findLatestCompletedAttempt.mockResolvedValue({ attemptNumber: 1, status: 'completed' });
    expect(await preflightGate(run({ maxCostUsd: 0.5 }), 'video_generation', tight(0.499), false)).toMatchObject({ status: 'needs_attention' });
  });

  it('lets a failed attempt retry through when its stills, narration, and plan are already cached on disk', async () => {
    mocks.loadResolvedConfig.mockResolvedValue({ ...baseConfig, targetSeconds: 600 });
    mocks.findLatestCompletedAttempt.mockResolvedValue(null);
    mocks.findLatestAttempt.mockResolvedValue({
      attemptNumber: 1,
      status: 'failed',
      output: {
        recoveryPlan: {
          plan: {
            visualSource: 'ai-stills',
            longScenes: Array.from({ length: 101 }, () => ({ visualKind: 'ai-still' })),
          },
        },
      },
    });
    mocks.countCachedStills.mockResolvedValue(101);
    mocks.hasCachedNarration.mockResolvedValue(true);

    expect(await preflightGate(run({ maxCostUsd: 4.0 }), 'video_generation', tight(2.79), false)).toBeNull();
  });
});
