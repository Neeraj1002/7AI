import { beforeEach, describe, expect, it, vi } from 'vitest';

type FixtureStage = {
  id: string;
  stageName: string;
  status: string;
  attemptNumber: number;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
};
type FixtureRun = {
  id: string;
  tenantId: string;
  channelId: string;
  briefText: string;
  intakeParsed: Record<string, unknown>;
  status: string;
  currentStage: string;
  gate1Enabled: boolean;
  creationOptions: Record<string, unknown>;
};
type FixtureRow = Record<string, unknown>;

const io = vi.hoisted(() => ({
  run: {} as FixtureRun,
  intake: null as FixtureStage | null,
  generation: {} as FixtureStage,
  stages: [] as FixtureStage[],
  budget: null as string | null,
  provider: vi.fn(),
  usage: vi.fn(),
  logs: [] as FixtureRow[],
  partBSpent: 0,
  txFailures: 0,
}));

vi.mock('../llm/client', async (orig) => ({ ...(await orig<object>()), callProviderModel: io.provider }));
vi.mock('../models/prisma-client', () => ({
  prisma: {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      if (io.txFailures > 0) {
        io.txFailures--;
        throw new Error('simulated tx interruption');
      }
      return fn({
        $queryRaw: async () => [],
        pipelineStage: { findUnique: async ({ where }: { where: { id: string } }) => io.stages.find((s) => s.id === where.id) },
        usageEvent: {
          findFirst: async ({ where }: { where: { stageId: string; agent?: unknown } }) => {
            const calls = io.usage.mock.calls.filter((call) => call[0].stageId === where.stageId);
            if (typeof where.agent === 'string') return calls.find((c) => c[0].agent === where.agent);
            if (where.agent && typeof where.agent === 'object' && 'startsWith' in where.agent) {
              const prefix = String((where.agent as { startsWith: string }).startsWith);
              return calls.find((c) => String(c[0].agent).startsWith(prefix));
            }
            return calls[0];
          },
        },
      });
    },
  },
}));
vi.mock('../models/repositories/pipeline-run.repository', async (orig) => ({
  ...(await orig<object>()),
  findPipelineRunById: async () => io.run,
  updatePipelineRun: async (_id: string, patch: Partial<FixtureRun>) => (io.run = { ...io.run, ...patch }),
}));
vi.mock('../models/repositories/channel.repository', () => ({
  findChannelById: async () => ({
    id: 'channel',
    tenantId: 'tenant',
    name: 'Fixture Channel',
    isActive: true,
    platform: 'youtube',
    nicheDescription: 'Corporate case studies',
    approvalGateConfig: { gate1Enabled: io.run.gate1Enabled },
  }),
}));
vi.mock('../models/repositories/pipeline-stage.repository', async (orig) => ({
  ...(await orig<object>()),
  findLatestCompletedAttempt: async (_id: string, name: string) =>
    name === 'script_generation'
      ? io.generation
      : name === 'intake'
        ? io.intake
        : [...io.stages].reverse().find((s) => s.stageName === name && s.status === 'completed') ?? null,
  findLatestAttempt: async (_id: string, name: string) =>
    [...io.stages].reverse().find((s) => s.stageName === name) ?? null,
  createStageAttempt: async (params: Omit<FixtureStage, 'id' | 'status' | 'output'>) => {
    const stage = { ...params, id: `stage-${io.stages.length}`, status: 'running', output: {} };
    io.stages.push(stage);
    return stage;
  },
  recordScriptReviewReceipt: async (id: string, reviewReceipt: FixtureRow) => {
    const stage = io.stages.find((s) => s.id === id)!;
    if (stage.status !== 'running') return false;
    stage.output = { reviewReceipt };
    return true;
  },
  completeStage: async (id: string, output: FixtureRow) => Object.assign(io.stages.find((s) => s.id === id)!, { output, status: 'completed' }),
}));
vi.mock('../models/repositories/usage-event.repository', async (orig) => ({
  ...(await orig<object>()),
  insertUsageEvent: io.usage,
  sumStoryScriptCostForRun: async () => io.partBSpent,
  sumUsageCostForRun: async () => 0,
}));
vi.mock('../models/repositories/review-log.repository', async (orig) => ({
  ...(await orig<object>()),
  insertReviewLog: async (row: FixtureRow) => {
    io.logs.push(row);
    return row;
  },
}));
vi.mock('./budget-gate', async (orig) => ({
  ...(await orig<object>()),
  checkBudget: async () => (io.budget ? { ok: false, reason: 'tenant', limitUsd: 1, spentUsd: 1 } : { ok: true }),
}));
vi.mock('./llm-retry-guard', () => ({ makeLlmRetryGuard: () => async () => io.budget }));
vi.mock('../notifications', () => ({ resolvePendingApproval: vi.fn() }));

import { runScriptReviewStage, retryScriptReviewStage } from './script-review-stage';

const okUsage = { inputTokens: 100, outputTokens: 60 };
const llmReply = (body: unknown) => ({
  text: JSON.stringify(body),
  usage: okUsage,
  stopReason: 'stop',
  costUsd: '0.010000',
});

const chosenAngleIntake = (status: 'chosen' | 'skipped' = 'chosen'): FixtureStage => ({
  id: 'intake-1',
  stageName: 'intake',
  status: 'completed',
  attemptNumber: 1,
  input: {},
  output: {
    topic: 'Lifetime pass case study',
    constraints: [],
    storyTests: {
      version: 1,
      angleStep: {
        status,
        notRunReason: null,
        angles: [{ id: 'a1', title: 'Unlimited pass loss', promise: 'How two flyers cost an airline millions', figureFlag: null }],
        readerRuns: [],
        mark: 'clear_winner',
        readerTopId: 'a1',
        chosenId: status === 'chosen' ? 'a1' : null,
        choseReaderPick: status === 'chosen' ? true : null,
        chosenAt: null,
      },
      calls: [],
      costUsd: 0,
      tags: { storyTests: 'on', partA: status === 'chosen' ? 'used' : 'skipped' },
    },
  },
});

const passingReader = {
  about: 'Two flyers pushed an unlimited airline pass into seven-figure losses.',
  why_care: 'A flat-fee perk collided with math.',
  swipe_line: 'none',
  remembered: 'An audit ended the unlimited pass after years of heavy travel.',
  first_sentence_keeps_me: { keeps: 'yes', why: 'Concrete hook.' },
  weakest_sentence: { quote: 'The contract ended in 2007.', why: 'Plain closing.' },
};

const passingPromise = {
  about: { match: 'yes', note: 'Aligned on the airline pass loss.' },
  remembered: { match: 'yes', note: 'Captures the multi-year cost.' },
};

beforeEach(() => {
  vi.clearAllMocks();
  io.provider.mockReset();
  io.usage.mockReset();
  io.stages = [];
  io.logs = [];
  io.budget = null;
  io.partBSpent = 0;
  io.txFailures = 0;
  io.intake = chosenAngleIntake('chosen');
  io.run = {
    id: 'run',
    tenantId: 'tenant',
    channelId: 'channel',
    briefText: 'Facts: Two buyers cost over $1 million yearly.\nVisuals: Put those on a stat-chart card.',
    intakeParsed: { topic: 'Lifetime pass case study', constraints: [] },
    status: 'running',
    currentStage: 'script_review',
    gate1Enabled: false,
    creationOptions: { videoKind: 'short' },
  };
  io.generation = {
    id: 'gen-1',
    stageName: 'script_generation',
    status: 'completed',
    attemptNumber: 1,
    input: {
      videoKind: 'short',
      briefText: 'Facts: Two buyers cost over $1 million yearly.\nVisuals: Put those on a stat-chart card.',
      factPolicy: 'brief-only',
      constraints: [],
      targetSeconds: 45,
    },
    output: {
      scriptText: 'Two flyers turned an unlimited pass into a million-dollar drain. The contract ended in 2007.',
      captions: 'Two flyers turned an unlimited pass into a million-dollar drain.',
      hashtags: ['airlines'],
    },
  };
});

describe('script-review-stage Part B + Sprint 8 humanization gates', () => {
  it('runs review + blind Part B + promise-match, strips legacy Visuals: lines, meters each agent, and auto-approves on pass', async () => {
    io.provider
      .mockResolvedValueOnce(llmReply({ findings: [] }))
      .mockResolvedValueOnce(llmReply(passingReader))
      .mockResolvedValueOnce(llmReply(passingPromise));

    await runScriptReviewStage('run');

    expect(io.provider).toHaveBeenCalledTimes(3);
    // Legacy fallback generation.input without packet should strip Visuals: before script-review sees briefText
    expect(io.provider.mock.calls[0][0].messages[0].content).toContain('Two buyers cost over $1 million yearly.');
    expect(io.provider.mock.calls[0][0].messages[0].content).not.toContain('stat-chart card');
    // Blind cold reader receives ONLY <script-data>
    expect(io.provider.mock.calls[1][0].messages[0].content).not.toContain('How two flyers cost');
    expect(io.provider.mock.calls[1][0].messages[0].content).toContain('<script-data>');

    expect(io.usage.mock.calls.map((c) => c[0].agent)).toEqual([
      'script-review',
      'story-cold-reader',
      'story-promise-match',
    ]);
    expect(io.stages[0].output.storyTest).toMatchObject({
      status: 'ran',
      verdict: 'pass',
      reasons: [],
      promiseMatch: { ran: true },
    });
    expect(io.run.currentStage).toBe('video_generation');
    expect(io.logs.some((l) => l.verdict === 'auto-approve')).toBe(true);
  });

  it('holds auto-approve at Gate 1 when proseWarnings exist on the generated script, even if Part B passes', async () => {
    io.generation.output.proseWarnings = [
      'visual-card-jargon ("stat chart"): Remove visual/card jargon from spoken narration.',
    ];
    io.provider
      .mockResolvedValueOnce(llmReply({ findings: [] }))
      .mockResolvedValueOnce(llmReply(passingReader))
      .mockResolvedValueOnce(llmReply(passingPromise));

    await runScriptReviewStage('run');

    expect(io.run.status).toBe('paused_gate1');
    expect(io.run.currentStage).toBe('gate1');
    expect(io.logs.some((l) => l.verdict === 'auto-approve')).toBe(false);
    expect(io.logs[0].rationale).toContain('Spoken-prose warnings (1)');
    expect(io.stages[0].output.proseWarnings).toHaveLength(1);
  });

  it('holds auto-approve at Gate 1 when Part B returns verdict fail (first_sentence_no / swipe_early)', async () => {
    io.intake = chosenAngleIntake('skipped');
    io.provider
      .mockResolvedValueOnce(llmReply({ findings: [] }))
      .mockResolvedValueOnce(llmReply({
        ...passingReader,
        first_sentence_keeps_me: { keeps: 'no', why: 'Too slow and instructional.' },
      }));

    await runScriptReviewStage('run');

    expect(io.provider).toHaveBeenCalledTimes(2); // no promise-match call when Part A skipped
    expect(io.run.status).toBe('paused_gate1');
    expect(io.run.currentStage).toBe('gate1');
    expect(io.logs[0].rationale).toContain('Cold reader advisory');
    expect(io.stages[0].output.storyTest).toMatchObject({ status: 'ran', verdict: 'fail', reasons: ['first_sentence_no'] });
  });

  it('does NOT block auto-approve when Part B errors or hits budget cap (records not_run gracefully)', async () => {
    io.intake = chosenAngleIntake('skipped');
    io.provider
      .mockResolvedValueOnce(llmReply({ findings: [] }))
      .mockRejectedValueOnce(new Error('Cold reader timeout'));

    await runScriptReviewStage('run');

    expect(io.stages[0].output.storyTest).toMatchObject({
      status: 'not_run',
      notRunReason: 'the reader could not be reached',
      verdict: null,
    });
    expect(io.run.status).toBe('running');
    expect(io.run.currentStage).toBe('video_generation');
  });

  it('replays reviewReceipt after interrupted transaction without repeating LLM calls or Part B charges', async () => {
    io.txFailures = 1;
    io.intake = chosenAngleIntake('skipped');
    io.provider
      .mockResolvedValueOnce(llmReply({ findings: [] }))
      .mockResolvedValueOnce(llmReply(passingReader));

    await expect(runScriptReviewStage('run')).rejects.toThrow('simulated tx interruption');
    await runScriptReviewStage('run');

    expect(io.provider).toHaveBeenCalledTimes(2);
    expect(io.usage).toHaveBeenCalledTimes(2);
    expect(io.run.currentStage).toBe('video_generation');
  });

  it('reuses previously passed Part B check when retrying an unavailable review for the same scriptHash', async () => {
    io.intake = chosenAngleIntake('skipped');
    // Force an earlier completed review stage that somehow held a valid ran storyTest alongside unavailable outcome,
    // by having review retry replace an unavailable attempt whose prior attempt recorded storyTest.
    io.provider.mockResolvedValueOnce({ ...llmReply({ findings: [] }), text: 'not json' });
    await runScriptReviewStage('run');
    const reviewId = io.stages[0].id;
    // Simulate a previous ran storyTest on the stage being retried
    io.stages[0].output.storyTest = {
      ...(await (async () => {
        const { scriptHash } = await import('../story-tests/script-check');
        return {
          version: 1,
          status: 'ran',
          notRunReason: null,
          scriptHash: scriptHash(String(io.generation.output.scriptText)),
          format: 'short',
          reader: passingReader,
          swipeAtPercent: null,
          verdict: 'pass',
          reasons: [],
          promiseMatch: { ran: false, note: 'Not compared: no angle was chosen', about: null, remembered: null },
          promiseUsed: null,
          calls: [],
          costUsd: 0.01,
          tags: { partB: 'ran' },
        };
      })()),
    };
    io.provider.mockResolvedValueOnce(llmReply({ findings: [] }));

    await retryScriptReviewStage('run', { generationAttemptId: 'gen-1', reviewAttemptId: reviewId });

    // Only the retried script-review call ran — Part B was reused without another LLM call!
    expect(io.provider).toHaveBeenCalledTimes(2);
    expect(io.stages[1].output.storyTest).toMatchObject({ status: 'ran', verdict: 'pass' });
  });

  it('records Part B cap exhaustion without blocking auto-approve on an otherwise ready script', async () => {
    io.intake = chosenAngleIntake('chosen');
    io.partBSpent = 0.15;
    io.provider.mockResolvedValueOnce(llmReply({ findings: [] }));

    await runScriptReviewStage('run');

    expect(io.provider).toHaveBeenCalledTimes(1);
    expect(io.stages[0].output.storyTest).toMatchObject({
      status: 'not_run',
      notRunReason: 'the budget for this step was reached',
      verdict: null,
    });
    expect(io.run.status).toBe('running');
    expect(io.run.currentStage).toBe('video_generation');
  });

  it('allows Gate 1 human approval decision even after Part B FAIL advisory when gate1Enabled is true', async () => {
    io.run.gate1Enabled = true;
    io.intake = chosenAngleIntake('chosen');
    io.provider
      .mockResolvedValueOnce(llmReply({ findings: [] }))
      .mockResolvedValueOnce(llmReply(passingReader))
      .mockResolvedValueOnce(llmReply({
        about: { match: 'no', note: 'Focused on pricing rather than cancellation.' },
        remembered: { match: 'yes', note: 'Recalled final audit.' },
      }));

    await runScriptReviewStage('run');

    expect(io.run.status).toBe('paused_gate1');
    expect(io.run.currentStage).toBe('gate1');
    expect(io.stages[0].output.outcome).toBe('ready');
    expect(io.stages[0].output.storyTest).toMatchObject({
      status: 'ran',
      verdict: 'fail',
      reasons: ['promise_mismatch'],
    });
  });
});
