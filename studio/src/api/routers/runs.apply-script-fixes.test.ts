import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  findPipelineRunById: vi.fn(),
  findChannelById: vi.fn(),
  findProfileVersionById: vi.fn(),
  listStagesForRun: vi.fn(),
  insertUsageEvent: vi.fn(),
  sumUsageCostForRun: vi.fn(),
  checkBudget: vi.fn(),
  patchScriptFromFindings: vi.fn(),
}));

vi.mock('../../models/repositories/pipeline-run.repository', () => ({
  findPipelineRunById: mocks.findPipelineRunById,
  updatePipelineRun: vi.fn(),
  listRuns: vi.fn(),
  CANCELLED_BY_USER: 'Cancelled by user',
}));
vi.mock('../../models/repositories/channel.repository', () => ({ findChannelById: mocks.findChannelById }));
vi.mock('../../models/repositories/channel-profile-version.repository', () => ({
  findActiveProfileForChannel: vi.fn(),
  findProfileVersionById: mocks.findProfileVersionById,
}));
vi.mock('../../models/repositories/pipeline-stage.repository', () => ({
  listStagesForRun: mocks.listStagesForRun,
  findLatestAttempt: vi.fn(),
  findLatestCompletedAttempt: vi.fn(),
}));
vi.mock('../../models/repositories/usage-event.repository', () => ({
  insertUsageEvent: mocks.insertUsageEvent,
  sumUsageCostForRun: mocks.sumUsageCostForRun,
  listUsageCostByStage: vi.fn(),
  sumPackagingCostForRun: vi.fn(),
}));
vi.mock('../../run-pipeline/spend-reservations', () => ({
  prismaSpendReservationStore: {},
  sumCommittedRunSpendUsd: vi.fn(async () => 0),
  sumOutstandingReservationsForRun: vi.fn(async () => 0),
}));
vi.mock('../../run-pipeline/budget-gate', () => ({
  checkBudget: mocks.checkBudget,
  describeBudgetRefusal: () => 'Weekly budget reached',
  getRemainingWeeklyUsd: vi.fn(async () => 10),
  NoBudgetConfiguredError: class NoBudgetConfiguredError extends Error {},
}));
vi.mock('../../agents/script-generation/patch', () => ({
  patchScriptFromFindings: mocks.patchScriptFromFindings,
}));

import { runsRouter } from './runs';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_ID = '22222222-2222-4222-8222-222222222222';
const ctx = { tenantId: 't1', userId: 'u1', role: 'owner' } as never;
const caller = (overrideCtx = ctx) => runsRouter.createCaller(overrideCtx);

const baseRun = (over: Record<string, unknown> = {}) => ({
  id: RUN_ID,
  tenantId: 't1',
  channelId: CHANNEL_ID,
  status: 'paused_gate1',
  currentStage: 'gate1',
  profileVersionId: null,
  creationOptions: { videoKind: 'short' },
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findChannelById.mockResolvedValue({
    id: CHANNEL_ID,
    tenantId: 't1',
    ownerUserId: 'u1',
    name: 'Chan',
    isActive: true,
    platform: 'youtube',
  });
  mocks.findProfileVersionById.mockResolvedValue(null);
  mocks.sumUsageCostForRun.mockResolvedValue(0);
  mocks.checkBudget.mockResolvedValue({ ok: true });
  mocks.insertUsageEvent.mockResolvedValue({});
  mocks.patchScriptFromFindings.mockResolvedValue({
    patchedScript: 'Patched short script.',
    llm: {
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      usage: { inputTokens: 100, outputTokens: 80 },
      costUsd: '0.000500',
      stopReason: 'stop',
      maxOutputTokens: 16_000,
    },
  });
});

describe('runs.applyScriptFixes', () => {
  it('enforces tenant ownership before inspecting stages or calling LLM', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    await expect(
      caller({ tenantId: 'other-tenant', userId: 'u2', role: 'owner' } as never).applyScriptFixes({
        runId: RUN_ID,
        findings: [{ title: 'Fix', explanation: 'Detail' }],
      }),
    ).rejects.toThrow(/not allowed/i);
    expect(mocks.patchScriptFromFindings).not.toHaveBeenCalled();
  });

  it('rejects when run is not paused_gate1', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ status: 'running', currentStage: 'video_generation' }));
    await expect(
      caller().applyScriptFixes({
        runId: RUN_ID,
        findings: [{ title: 'Fix', explanation: 'Detail' }],
      }),
    ).rejects.toThrow(/waiting at Gate 1/i);
    expect(mocks.patchScriptFromFindings).not.toHaveBeenCalled();
  });

  it('patches a short script without mutating run/stage status', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    mocks.listStagesForRun.mockResolvedValue([
      {
        id: 'sg1',
        stageName: 'script_generation',
        status: 'completed',
        attemptNumber: 1,
        input: null,
        output: { scriptText: 'Original short script.' },
      },
      { id: 'g1', stageName: 'gate1', status: 'running', attemptNumber: 1, input: null, output: null },
    ]);

    const res = await caller().applyScriptFixes({
      runId: RUN_ID,
      findings: [{ title: 'Clarify', quote: 'Original', suggestedEdit: 'Patched', explanation: 'Matches brief.' }],
    });

    expect(res).toEqual({ patchedScript: 'Patched short script.' });
    expect(mocks.patchScriptFromFindings).toHaveBeenCalledWith(
      expect.objectContaining({
        script: 'Original short script.',
        isLong: false,
        findings: [{ title: 'Clarify', quote: 'Original', suggestedEdit: 'Patched', explanation: 'Matches brief.' }],
      }),
    );
    expect(mocks.insertUsageEvent).toHaveBeenCalledOnce();
  });

  it('formats long-form chapters into ## Chapter sheet before patching', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun({ creationOptions: { videoKind: 'long', targetDurationSec: 600 } }));
    mocks.listStagesForRun.mockResolvedValue([
      {
        id: 'sg1',
        stageName: 'script_generation',
        status: 'completed',
        attemptNumber: 1,
        input: null,
        output: {
          scriptText: 'Ch1 text.\n\nCh2 text.',
          chapters: [
            { title: 'One', text: 'Ch1 text.' },
            { title: 'Two', text: 'Ch2 text.' },
          ],
        },
      },
    ]);
    mocks.patchScriptFromFindings.mockResolvedValue({
      patchedScript: '## One\nCh1 patched.\n\n## Two\nCh2 text.',
      llm: null,
    });

    const res = await caller().applyScriptFixes({
      runId: RUN_ID,
      findings: [{ title: 'Edit ch1', location: 'One', explanation: 'Update ch1.' }],
    });

    expect(mocks.patchScriptFromFindings).toHaveBeenCalledWith(
      expect.objectContaining({
        script: '## One\nCh1 text.\n\n## Two\nCh2 text.',
        isLong: true,
      }),
    );
    expect(res.patchedScript).toBe('## One\nCh1 patched.\n\n## Two\nCh2 text.');
  });

  it('surfaces a clean error banner message if patching fails without leaking raw text', async () => {
    mocks.findPipelineRunById.mockResolvedValue(baseRun());
    mocks.listStagesForRun.mockResolvedValue([
      { id: 'sg1', stageName: 'script_generation', status: 'completed', attemptNumber: 1, input: null, output: { scriptText: 'Draft text.' } },
    ]);
    mocks.patchScriptFromFindings.mockRejectedValueOnce(new NonTransientStageError('Script patch returned empty'));

    await expect(
      caller().applyScriptFixes({
        runId: RUN_ID,
        findings: [{ title: 'Fix', explanation: 'Detail' }],
      }),
    ).rejects.toThrow('Could not auto-apply fixes — you can still edit manually');
  });
});
