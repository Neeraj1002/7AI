import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  listRunsByStatus: vi.fn(),
  updatePipelineRun: vi.fn(),
  findLatestStageForRun: vi.fn(),
  failInterruptedStages: vi.fn(),
  failOrphanedRunningStages: vi.fn(),
  continuePipelineInBackground: vi.fn(),
  runGate2Stage: vi.fn(),
  runVideoGenerationStage: vi.fn(),
}));

vi.mock('../models/repositories/pipeline-run.repository', () => ({
  listRunsByStatus: mocks.listRunsByStatus,
  updatePipelineRun: mocks.updatePipelineRun,
}));
vi.mock('../models/repositories/pipeline-stage.repository', () => ({
  findLatestStageForRun: mocks.findLatestStageForRun,
  failInterruptedStages: mocks.failInterruptedStages,
  failOrphanedRunningStages: mocks.failOrphanedRunningStages,
}));
vi.mock('./pipeline-runner', () => ({
  continuePipelineInBackground: mocks.continuePipelineInBackground,
  runPublishingStageWithStallGuard: vi.fn(),
}));
vi.mock('./state-machine', () => ({
  runIntakeStage: vi.fn(),
  runScriptGenerationStage: vi.fn(),
  runScriptReviewStage: vi.fn(),
  runGate1Stage: vi.fn(),
  runVideoGenerationStage: mocks.runVideoGenerationStage,
  runVideoReviewStage: vi.fn(),
  runGate2Stage: mocks.runGate2Stage,
  runPublishingStage: vi.fn(),
  runAnalyticsStage: vi.fn(),
}));

import { resumeOnStartup } from './resume-on-startup';

const stage = (over: Record<string, unknown>) => ({
  stageName: 'video_generation', status: 'running', attemptNumber: 1,
  createdAt: new Date(), startedAt: new Date(), completedAt: null, ...over,
});
const run = (over: Record<string, unknown> = {}) => ({ id: 'r1', status: 'running', currentStage: 'video_generation', retryCount: 0, ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updatePipelineRun.mockResolvedValue({});
  mocks.failInterruptedStages.mockResolvedValue(1);
  mocks.failOrphanedRunningStages.mockResolvedValue(0);
  mocks.listRunsByStatus.mockImplementation(async (s: string) => (s === 'running' ? [run()] : []));
});

describe('attempt rows left running by a restart (Sprint 5 Task 8, R11.2)', () => {
  it('closes attempts left running on runs that have stopped, before anything resumes, and says so', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    mocks.failOrphanedRunningStages.mockResolvedValue(3);
    mocks.listRunsByStatus.mockResolvedValue([]);
    await resumeOnStartup();
    expect(mocks.failOrphanedRunningStages).toHaveBeenCalledTimes(1);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('closed 3 attempt row(s)'));
  });

  it('a failing sweep never blocks boot', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.failOrphanedRunningStages.mockRejectedValue(new Error('db'));
    mocks.listRunsByStatus.mockResolvedValue([]);
    await expect(resumeOnStartup()).resolves.toBeUndefined();
  });

  it.each(['video_generation', 'script_generation', 'video_review', 'intake'])('a resumed %s closes the interrupted attempt before the new one starts; gates are excluded', async (stageName) => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    mocks.findLatestStageForRun.mockResolvedValue(stage({ stageName }));
    await resumeOnStartup();
    expect(mocks.failInterruptedStages).toHaveBeenCalledWith('r1', expect.stringMatching(/Interrupted by a server restart/), ['gate1', 'gate2']);
  });
});

describe('resumeOnStartup', () => {
  it('repairs a gate attempt left running (2026-10-10) into paused_gate2 and does not re-run the gate', async () => {
    mocks.listRunsByStatus.mockImplementation(async (s: string) => (s === 'running' ? [run({ currentStage: 'gate2' })] : []));
    mocks.findLatestStageForRun.mockResolvedValue(stage({ stageName: 'gate2', attemptNumber: 2 }));
    await resumeOnStartup();
    expect(mocks.updatePipelineRun).toHaveBeenCalledWith('r1', { status: 'paused_gate2', currentStage: 'gate2' });
    expect(mocks.runGate2Stage).not.toHaveBeenCalled();
  });

  it('does not block boot on a resumed stage that never returns', async () => {
    mocks.findLatestStageForRun.mockResolvedValue(stage({}));
    mocks.runVideoGenerationStage.mockReturnValue(new Promise(() => undefined));
    await expect(resumeOnStartup()).resolves.toBeUndefined();
    expect(mocks.runVideoGenerationStage).toHaveBeenCalledWith('r1');
    expect(mocks.updatePipelineRun).toHaveBeenCalledWith('r1', { retryCount: 1 });
  });

  it('parks a run whose resume throws; the server and other runs carry on', async () => {
    mocks.listRunsByStatus.mockImplementation(async (s: string) => (s === 'running' ? [run(), run({ id: 'r2' })] : []));
    mocks.findLatestStageForRun.mockResolvedValue(stage({}));
    mocks.runVideoGenerationStage.mockRejectedValueOnce(new Error('boom')).mockReturnValue(new Promise(() => undefined));
    await resumeOnStartup();
    await flush();
    expect(mocks.updatePipelineRun).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'needs_attention' }));
    expect(mocks.runVideoGenerationStage).toHaveBeenCalledWith('r2');
  });

  it('parks a run on the third boot instead of resuming it again', async () => {
    mocks.listRunsByStatus.mockImplementation(async (s: string) => (s === 'running' ? [run({ retryCount: 2 })] : []));
    mocks.findLatestStageForRun.mockResolvedValue(stage({}));
    await resumeOnStartup();
    expect(mocks.runVideoGenerationStage).not.toHaveBeenCalled();
    expect(mocks.updatePipelineRun).toHaveBeenCalledWith('r1', expect.objectContaining({ status: 'needs_attention' }));
  });

  it('keeps a running stage fresh when recordStageProgress refreshed updatedAt past a stale startedAt', async () => {
    const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const thirtySecondsAgo = new Date(Date.now() - 30 * 1000);
    mocks.listRunsByStatus.mockImplementation(async (s: string) =>
      s === 'running' ? [run({ id: 'r3', creationOptions: { videoKind: 'long' } })] : [],
    );
    mocks.findLatestStageForRun.mockResolvedValue(
      stage({ pipelineRunId: 'r3', startedAt: fourHoursAgo, createdAt: fourHoursAgo, updatedAt: thirtySecondsAgo }),
    );
    await resumeOnStartup();
    expect(mocks.runVideoGenerationStage).toHaveBeenCalledWith('r3');
    expect(mocks.updatePipelineRun).not.toHaveBeenCalledWith('r3', expect.objectContaining({ status: 'needs_attention' }));
  });
});
