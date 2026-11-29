import { describe, it, expect, vi, beforeEach } from 'vitest';

// Bugs Task 12 (R1) - one AI-stills attempt after the stock-footage regeneration cap. The reviewer is
// mocked to reject; everything else around runVideoReviewStage is a repository mock.
const mocks = vi.hoisted(() => ({
  reviewVideo: vi.fn(),
  findPipelineRunById: vi.fn(),
  updatePipelineRun: vi.fn(),
  findChannelById: vi.fn(),
  findLatestAttempt: vi.fn(),
  createStageAttempt: vi.fn(),
  completeStage: vi.fn(),
  insertReviewLog: vi.fn(),
  insertUsageEvent: vi.fn(),
  sumUsageCostForRun: vi.fn(),
  checkBudget: vi.fn(),
}));

vi.mock('../agents/video-intelligence', async (orig) => ({ ...(await orig<object>()), reviewVideo: mocks.reviewVideo }));
vi.mock('../models/prisma-client', () => ({
  prisma: { $transaction: async (fn: (tx: object) => unknown) => fn({}) },
}));
vi.mock('../models/repositories/pipeline-run.repository', async (orig) => ({
  ...(await orig<object>()),
  findPipelineRunById: mocks.findPipelineRunById,
  updatePipelineRun: mocks.updatePipelineRun,
}));
vi.mock('../models/repositories/channel.repository', async (orig) => ({
  ...(await orig<object>()),
  findChannelById: mocks.findChannelById,
}));
vi.mock('../models/repositories/pipeline-stage.repository', async (orig) => ({
  ...(await orig<object>()),
  findLatestAttempt: mocks.findLatestAttempt,
  createStageAttempt: mocks.createStageAttempt,
  completeStage: mocks.completeStage,
}));
vi.mock('../models/repositories/review-log.repository', async (orig) => ({
  ...(await orig<object>()),
  insertReviewLog: mocks.insertReviewLog,
}));
vi.mock('../models/repositories/usage-event.repository', async (orig) => ({
  ...(await orig<object>()),
  insertUsageEvent: mocks.insertUsageEvent,
  sumUsageCostForRun: mocks.sumUsageCostForRun,
}));
vi.mock('./budget-gate', async (orig) => ({ ...(await orig<object>()), checkBudget: mocks.checkBudget }));

import { runVideoReviewStage } from './state-machine';

const RUN_ID = 'run-fallback';
const baseRun = (creationOptions: object | null = null) => ({
  id: RUN_ID, tenantId: 't1', channelId: 'c1', status: 'running', currentStage: 'video_generation',
  intakeParsed: { topic: 'Lego' }, creationOptions,
});

function stages(opts: { visualSource: 'stock-footage' | 'ai-stills'; attempt: number }) {
  mocks.findLatestAttempt.mockImplementation(async (_id: string, name: string) => {
    if (name === 'video_generation')
      return { id: 'vg', status: 'completed', attemptNumber: opts.attempt, output: { videoPath: '/v.mp4', plan: { visualSource: opts.visualSource } } };
    if (name === 'gate1') return { status: 'completed', output: { sanctionedScriptText: 'script' } };
    return null;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findChannelById.mockResolvedValue({ id: 'c1', platform: 'youtube', brandAssets: {}, approvalGateConfig: {}, defaultPrivacyStatus: 'private' });
  mocks.createStageAttempt.mockResolvedValue({ id: 'vr' });
  mocks.updatePipelineRun.mockImplementation(async (_id: string, patch: object) => ({ id: RUN_ID, ...patch }));
  mocks.checkBudget.mockResolvedValue({ ok: true });
  mocks.sumUsageCostForRun.mockResolvedValue(0.10);
  mocks.reviewVideo.mockResolvedValue({ verdict: 'fail', rationale: 'generic analytics footage', multimodalRan: false });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

const lastPatch = () => mocks.updatePipelineRun.mock.calls.at(-1)![1];

describe('runVideoReviewStage stock-footage fallback', () => {
  it('at the cap without creator authorization, a stock run pauses in needs_attention instead of auto-switching', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    stages({ visualSource: 'stock-footage', attempt: 3 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toMatchObject({
      status: 'needs_attention',
      lastError: expect.stringContaining('creator authorization required'),
    });
    expect(lastPatch().creationOptionsMerge).toBeUndefined();
  });

  it('at the cap with explicit creator authorization and headroom, a stock run gets exactly one ai-stills attempt', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ authorizedSourceSwitch: 'ai-stills' }));
    stages({ visualSource: 'stock-footage', attempt: 3 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toEqual({
      status: 'running',
      currentStage: 'video_generation',
      creationOptionsMerge: { visualSource: 'ai-stills', videoFallbackUsed: true },
    });
    expect(mocks.insertReviewLog).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'system', rationale: 'Switched to AI stills after stock footage failed review' }),
      expect.anything(),
    );
  });

  it('at the cap with explicit authorization but exhausted retryAllowanceUsd, pauses instead of bypassing allowance', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ authorizedSourceSwitch: 'ai-stills', retryAllowanceUsd: 0.05 }));
    // Default sumUsageCostForRun is mocked or 0; mock via prisma usageEvent aggregate if needed, or test with retryAllowanceUsd: 0
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ authorizedSourceSwitch: 'ai-stills', retryAllowanceUsd: 0 }));
    stages({ visualSource: 'stock-footage', attempt: 3 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toMatchObject({ status: 'needs_attention' });
    expect(lastPatch().creationOptionsMerge).toBeUndefined();
  });

  it('does not fall back below the cap (normal regeneration)', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    stages({ visualSource: 'stock-footage', attempt: 2 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toEqual({ status: 'running', currentStage: 'video_generation' });
  });

  it('a second rejection after the fallback parks at needs_attention (marker set, no third attempt)', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ visualSource: 'ai-stills', videoFallbackUsed: true }));
    stages({ visualSource: 'ai-stills', attempt: 4 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toMatchObject({ status: 'needs_attention' });
    expect(lastPatch().creationOptionsMerge).toBeUndefined();
  });

  it('a restart/retry after the fallback cannot trigger a second one even on a stock plan', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ videoFallbackUsed: true }));
    stages({ visualSource: 'stock-footage', attempt: 5 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toMatchObject({ status: 'needs_attention' });
  });

  it('a run that was already ai-stills never falls back', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    stages({ visualSource: 'ai-stills', attempt: 3 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toMatchObject({ status: 'needs_attention' });
  });

  it('a budget refusal parks as today and does not consume the fallback', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    mocks.checkBudget.mockResolvedValue({ ok: false });
    stages({ visualSource: 'stock-footage', attempt: 3 });
    await runVideoReviewStage(RUN_ID);
    expect(lastPatch()).toMatchObject({ status: 'needs_attention' });
    expect(lastPatch().creationOptionsMerge).toBeUndefined();
  });
});

import { deriveContainsSyntheticMedia } from './state-machine';

describe('upload disclosure after the fallback', () => {
  it('the fallback attempt (ai-stills plan) uploads with containsSyntheticMedia true', () => {
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'ai-stills' } })).toBe(true);
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'stock-footage' } })).toBe(false);
    expect(deriveContainsSyntheticMedia({})).toBe(false);
  });
});

// Bugs Acceptance run 1 (R7): Yes whenever any picture is AI-generated; AI narration alone does not count.
describe('deriveContainsSyntheticMedia: all AI, mixed, stock only', () => {
  it('all AI pictures: true', () => {
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'ai-stills' }, metadata: { visualSource: 'ai-stills', aiVisualsStillCount: 8 } })).toBe(true);
  });

  it('mixed (a stock plan that also holds AI pictures): true, whichever record shows it', () => {
    const stock = { visualSource: 'stock-footage' };
    expect(deriveContainsSyntheticMedia({ plan: stock, metadata: { visualSource: 'stock-footage', aiVisualsStillCount: 1 } })).toBe(true);
    expect(deriveContainsSyntheticMedia({ plan: stock, visualRepairReceipt: { status: 'rendered' } })).toBe(true);
    expect(deriveContainsSyntheticMedia({ plan: stock, metadata: { visualSource: 'ai-stills' } })).toBe(true);
  });

  it('stock footage only: false, even though the narration is AI (narration is not read at all)', () => {
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'stock-footage' }, metadata: { visualSource: 'stock-footage', aiVisualsStillCount: 0 } })).toBe(false);
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'stock-footage' } })).toBe(false);
  });
});
