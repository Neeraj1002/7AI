import { beforeEach, describe, expect, it, vi } from 'vitest';

// Repository doubles use narrow fixture records rather than Prisma-generated rows.
type FixtureStage = { id: string; stageName: string; status: string; attemptNumber: number; input: Record<string, unknown>; output: Record<string, unknown> };
type FixtureRun = { id: string; tenantId: string; channelId: string; briefText: string; intakeParsed: { topic: string; constraints: string[] }; status: string; currentStage: string; gate1Enabled: boolean; creationOptions: { videoKind: string }; createdAt?: Date; updatedAt?: Date };
type FixtureRow = Record<string, unknown>;
const io = vi.hoisted(() => ({ run: {} as FixtureRun, generation: {} as FixtureStage, stages: [] as FixtureStage[],
  budget: null as string | null, provider: vi.fn(), usage: vi.fn(), logs: [] as FixtureRow[], writer: vi.fn(), decision: vi.fn(), transactionFailures: 0, claimConflict: false }));
vi.mock('../llm/client', async original => ({ ...await original<object>(), callProviderModel: io.provider }));
vi.mock('../models/prisma-client', () => ({ prisma: { $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
  if (io.transactionFailures > 0) { io.transactionFailures--; throw new Error('mock commit interrupted'); }
  return fn({
  $queryRaw: async () => [], pipelineStage: { findUnique: async ({ where }: { where: { id: string } }) => io.stages.find(s => s.id === where.id) },
  usageEvent: { findFirst: async ({ where }: { where: { stageId: string } }) => io.usage.mock.calls.find(call => call[0].stageId === where.stageId) },
}); } } }));
vi.mock('../models/repositories/pipeline-run.repository', async original => ({ ...await original<object>(),
  findPipelineRunById: async () => io.run,
  updatePipelineRun: async (_id: string, patch: Partial<FixtureRun>) => (io.run = { ...io.run, ...patch }) }));
vi.mock('../models/repositories/channel.repository', () => ({ findChannelById: async () => ({ id: 'channel', tenantId: 'tenant',
  name: 'Fixture', isActive: true, platform: 'youtube', nicheDescription: 'General', approvalGateConfig: { gate1Enabled: io.run.gate1Enabled } }) }));
vi.mock('../models/repositories/pipeline-stage.repository', async original => ({ ...await original<object>(),
  findLatestCompletedAttempt: async (_id: string, name: string) => name === 'script_generation' ? io.generation : name === 'intake' ? null : [...io.stages].reverse().find(s => s.stageName === name && s.status === 'completed') ?? null,
  findLatestAttempt: async (_id: string, name: string) => [...io.stages].reverse().find(s => s.stageName === name) ?? null,
  listStagesForRun: async () => [io.generation, ...io.stages],
  createStageAttempt: async (params: Omit<FixtureStage, 'id' | 'status' | 'output'>) => { if (io.claimConflict) throw Object.assign(new Error('duplicate claim'), { code: 'P2002' }); const stage = { ...params, id: `stage-${io.stages.length}`, status: 'running', output: {} }; io.stages.push(stage); return stage; },
  recordScriptReviewReceipt: async (id: string, reviewReceipt: FixtureRow) => { const stage = io.stages.find(s => s.id === id)!; if (stage.status !== 'running') return false; stage.output = { reviewReceipt }; return true; },
  completeStage: async (id: string, output: FixtureRow) => Object.assign(io.stages.find(s => s.id === id)!, { output, status: 'completed' }),
}));
vi.mock('../models/repositories/usage-event.repository', async original => ({ ...await original<object>(), insertUsageEvent: io.usage, sumUsageCostForRun: async () => 0, listUsageCostByStage: async () => new Map() }));
vi.mock('../models/repositories/review-log.repository', async original => ({ ...await original<object>(),
  insertReviewLog: async (row: FixtureRow) => { io.logs.push(row); return row; }, listReviewLogsForRun: async () => io.logs }));
vi.mock('./budget-gate', async original => ({ ...await original<object>(), checkBudget: async () => io.budget ? { ok: false, reason: 'tenant', limitUsd: 1, spentUsd: 1 } : { ok: true } }));
vi.mock('./llm-retry-guard', () => ({ makeLlmRetryGuard: () => async () => io.budget }));
vi.mock('../agents/script-generation', async original => ({ ...await original<object>(), generateScript: io.writer }));
vi.mock('../agents/gate1', async original => ({ ...await original<object>(), requestGate1Decision: io.decision }));
vi.mock('../notifications', () => ({ resolvePendingApproval: vi.fn() }));
vi.mock('./pipeline-runner', () => ({ continuePipelineInBackground: vi.fn(), startPipelineInBackground: vi.fn() }));
vi.mock('../models/repositories/publishing-recovery.repository', async original => ({ ...await original<object>(), readPublishingReceipt: async () => null }));

import { runScriptReviewStage, runGate1Stage } from './state-machine';
import { retryScriptReviewStage } from './script-review-stage';
import { buildEvidencePacket } from '../content-evidence/packet';
import { buildUserMessage as writerInput } from '../agents/script-generation';
import { buildUserMessage as reviewerInput } from '../agents/script-review';
import { TransientStageError, NonTransientStageError } from './retry-with-backoff';
import { runsRouter } from '../api/routers/runs';

const optional = { severity: 'optional', title: 'Repeated question', explanation: 'The second paragraph repeats the opening question.' };
const attention = { severity: 'attention', title: 'The opening year differs from your brief.', explanation: 'The opening says 1901. Your brief gives 1910.', quote: '1901', briefDetail: '1910', suggestedEdit: 'Change 1901 to 1910.' };
const response = (findings: unknown[] = []) => ({ text: JSON.stringify({ findings }), usage: { inputTokens: 100, outputTokens: 80 }, stopReason: 'stop', costUsd: '0.001000' });
function setup(kind: 'short' | 'long' = 'short', gate = true) {
  io.run = { id: 'run', tenantId: 'tenant', channelId: 'channel', briefText: 'It opened in 1910.', intakeParsed: { topic: 'topic', constraints: [] },
    status: 'running', currentStage: 'script_review', gate1Enabled: gate, creationOptions: { videoKind: kind } };
  io.generation = { id: 'generation-1', status: 'completed', stageName: 'script_generation', attemptNumber: 1,
    input: { videoKind: kind, briefText: 'It opened in 1910.', factPolicy: 'brief-only', chosenAngle: null, constraints: [],
      styleGuide: 'Keep the qualification.', targetSeconds: 45 }, output: { scriptText: 'It opened in 1901.', captions: '', hashtags: [] } };
}
beforeEach(() => { vi.clearAllMocks(); io.stages = []; io.logs = []; io.budget = null; io.transactionFailures = 0; io.claimConflict = false; setup(); io.provider.mockResolvedValue(response()); });

describe.each(['short', 'long'] as const)('%s production review entry point with counted providers', kind => {
  it.each([true, false])('makes one automatic call, reuses the result, and never invokes the writer (Gate 1 %s)', async gate => {
    setup(kind, gate);
    await Promise.all([runScriptReviewStage('run'), runScriptReviewStage('run')]);
    await runScriptReviewStage('run');
    expect(io.provider).toHaveBeenCalledTimes(1);
    expect(io.writer).not.toHaveBeenCalled();
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.logs.some(row => row.verdict === 'auto-reject')).toBe(false);
    expect(io.run.currentStage).toBe(gate ? 'gate1' : 'video_generation');
    expect(io.stages[0].output).toMatchObject({ outcome: 'ready', generationAttemptId: 'generation-1' });
    expect(io.stages[0].output).not.toHaveProperty('score');
  });

  it.each([[[], 'ready'], [[optional], 'ready'], [[attention], 'needs_attention']] as const)('derives %s findings without another paid call', async (findings, outcome) => {
    setup(kind, false); io.provider.mockResolvedValue(response([...findings]));
    await runScriptReviewStage('run');
    expect(io.stages[0].output.outcome).toBe(outcome);
    expect(io.run.status).toBe(outcome === 'ready' ? 'running' : 'paused_gate1');
    expect(io.provider).toHaveBeenCalledTimes(1);
    expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.writer).not.toHaveBeenCalled();
  });

  it('keeps an invalid reply unavailable, meters it once and does not repair it', async () => {
    setup(kind, false); io.provider.mockResolvedValue({ ...response(), text: 'invalid JSON' });
    await runScriptReviewStage('run');
    await runScriptReviewStage('run');
    expect(io.stages[0].output.outcome).toBe('unavailable');
    expect(io.run.status).toBe('paused_gate1');
    expect(io.provider).toHaveBeenCalledTimes(1); expect(io.usage).toHaveBeenCalledTimes(1);
  });

  it.each(['length', 'content-filter'])('does not retry provider stop %s', async stopReason => {
    setup(kind); io.provider.mockResolvedValue({ ...response(), stopReason });
    await runScriptReviewStage('run');
    expect(io.provider).toHaveBeenCalledTimes(1); expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.stages[0].output.outcome).toBe('unavailable');
  });

  it('pauses a provider failure without retries or a lost draft', async () => {
    setup(kind); io.provider.mockRejectedValue(new Error('network failed'));
    await runScriptReviewStage('run'); await runScriptReviewStage('run');
    expect(io.provider).toHaveBeenCalledTimes(1); expect(io.usage).toHaveBeenCalledTimes(1);
    expect(io.stages[0].output.outcome).toBe('unavailable');
    expect(io.generation.output.scriptText).toBe('It opened in 1901.');
  });

  it('refuses budget before dispatch and accrues no cost', async () => {
    setup(kind); io.budget = 'Weekly spending limit reached';
    await runScriptReviewStage('run');
    expect(io.provider).not.toHaveBeenCalled(); expect(io.usage).not.toHaveBeenCalled();
    expect(io.stages[0].output).toMatchObject({ outcome: 'unavailable', budgetBlocked: true });
  });
});

it('a fresh script identity gets its own single review even if its text is unchanged', async () => {
  await runScriptReviewStage('run'); io.generation = { ...io.generation, id: 'generation-2', attemptNumber: 2 };
  io.run = { ...io.run, status: 'running', currentStage: 'script_review' };
  await runScriptReviewStage('run'); await runScriptReviewStage('run');
  expect(io.provider).toHaveBeenCalledTimes(2); expect(io.usage).toHaveBeenCalledTimes(2); expect(io.writer).not.toHaveBeenCalled();
});

it('restarts after an uncertain dispatch without sending again', async () => {
  io.stages.push({ id: 'uncertain', stageName: 'script_review', attemptNumber: 1, status: 'running', input: { generationAttemptId: 'generation-1' }, output: {} });
  await runScriptReviewStage('run');
  expect(io.provider).not.toHaveBeenCalled(); expect(io.usage).not.toHaveBeenCalled();
  expect(io.stages[0].output.outcome).toBe('unavailable'); expect(io.run.currentStage).toBe('gate1');
});

it('reuses a durable response receipt after an interrupted commit and meters it once', async () => {
  io.transactionFailures = 1;
  await expect(runScriptReviewStage('run')).rejects.toThrow('mock commit interrupted');
  expect(io.stages[0].output.reviewReceipt).toBeDefined(); expect(io.usage).not.toHaveBeenCalled();
  await runScriptReviewStage('run'); await runScriptReviewStage('run');
  expect(io.provider).toHaveBeenCalledTimes(1); expect(io.usage).toHaveBeenCalledTimes(1);
  expect(io.stages[0].output.outcome).toBe('ready'); expect(io.logs).toHaveLength(1);
});

it('a competing durable claim is refused before any provider dispatch', async () => {
  io.claimConflict = true;
  await expect(runScriptReviewStage('run')).rejects.toThrow('already started');
  expect(io.provider).not.toHaveBeenCalled(); expect(io.usage).not.toHaveBeenCalled();
});

it('coalesces duplicate manual taps and rejects a later stale retry without calling the writer', async () => {
  io.provider.mockResolvedValue({ ...response(), text: 'invalid' }); await runScriptReviewStage('run');
  const retry = { generationAttemptId: 'generation-1', reviewAttemptId: io.stages[0].id };
  let finish!: (value: ReturnType<typeof response>) => void;
  io.provider.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = retryScriptReviewStage('run', retry); const second = retryScriptReviewStage('run', retry);
  await vi.waitFor(() => expect(io.provider).toHaveBeenCalledTimes(2));
  finish(response()); await Promise.all([first, second]);
  await retryScriptReviewStage('run', retry);
  expect(io.provider).toHaveBeenCalledTimes(2); expect(io.usage).toHaveBeenCalledTimes(2); expect(io.writer).not.toHaveBeenCalled();
});

it('manual retry budget refusal leaves the saved review and script untouched', async () => {
  io.provider.mockResolvedValue({ ...response(), text: 'invalid' }); await runScriptReviewStage('run');
  io.budget = 'Run spending limit reached';
  await expect(retryScriptReviewStage('run', { generationAttemptId: 'generation-1', reviewAttemptId: io.stages[0].id })).rejects.toThrow('spending limit');
  expect(io.provider).toHaveBeenCalledTimes(1); expect(io.stages).toHaveLength(1);
});

it.each([
  new TransientStageError('temporary 529', undefined, { provider: 'anthropic', statusCode: 529 }),
  new NonTransientStageError('schema rejected', undefined, { provider: 'anthropic', statusCode: 422 }),
  new NonTransientStageError('workspace limit', undefined, { provider: 'anthropic', statusCode: 429, recoveryKind: 'provider_capacity' }),
])('never retries or falls back on provider error %s', async error => {
  io.provider.mockRejectedValue(error); await runScriptReviewStage('run');
  expect(io.provider).toHaveBeenCalledTimes(1);
  expect(io.stages[0].output.outcome).toBe('unavailable');
  expect(io.usage).toHaveBeenCalledTimes(1);
  expect(Number(io.usage.mock.calls[0][0].costUsd)).toBe(0);
});

it.each(['fulfilled', 'open', 'not_identifiable', 'abandoned'] as const)('records an honest %s promise assessment in the existing call', async status => {
  const findings = status === 'abandoned' ? [attention] : [];
  const promise = { status, promisedOutcome: status === 'not_identifiable' ? null : 'Explain the opening date',
    explanation: status === 'open' ? 'The brief deliberately leaves the date uncertain.' : 'The opening and ending were compared.' };
  io.provider.mockResolvedValue({ ...response(findings), text: JSON.stringify({ findings, promise }) });
  await runScriptReviewStage('run');
  expect(io.stages[0].output.promise).toEqual(promise);
  expect(io.stages[0].output.outcome).toBe(status === 'abandoned' ? 'needs_attention' : 'ready');
  expect(io.provider).toHaveBeenCalledTimes(1);
  expect(io.provider.mock.calls[0][0].system).toContain('Does the script deliver the promise made in its opening or chosen angle?');
});

it.each(['approve', 'edit', 'reject'] as const)('preserves the human %s decision and next-stage transition', async type => {
  await runScriptReviewStage('run');
  io.decision.mockResolvedValue({ type, approvedByUserId: null, reason: 'Stop', editedScriptText: 'Edited narration.' });
  await runGate1Stage('run');
  expect(io.run.status).toBe(type === 'reject' ? 'failed' : 'running');
  if (type !== 'reject') expect(io.run.currentStage).toBe('video_generation');
  if (type === 'edit') expect(io.stages.find(s => s.stageName === 'gate1')!.output.sanctionedScriptText).toBe('Edited narration.');
  expect(io.provider).toHaveBeenCalledTimes(1); expect(io.writer).not.toHaveBeenCalled();
});

it('opening and refreshing run detail makes zero review calls; the paid retry API checks ownership and blocks a conflicting decision', async () => {
  const runId = '11111111-1111-4111-8111-111111111111';
  const generationAttemptId = '22222222-2222-4222-8222-222222222222';
  const reviewAttemptId = '33333333-3333-4333-8333-333333333333';
  io.run.id = runId; io.run.createdAt = new Date(); io.run.updatedAt = new Date();
  io.generation.id = generationAttemptId;
  io.provider.mockResolvedValue({ ...response(), text: 'invalid' });
  await runScriptReviewStage(runId); io.stages[0].id = reviewAttemptId;
  const caller = runsRouter.createCaller({ tenantId: 'tenant', userId: 'user', role: 'owner' } as never);
  await caller.get({ id: runId }); await caller.get({ id: runId });
  expect(io.provider).toHaveBeenCalledTimes(1);
  const forbidden = runsRouter.createCaller({ tenantId: 'another-tenant', userId: 'other', role: 'owner' } as never);
  await expect(forbidden.retryScriptReview({ runId, generationAttemptId, reviewAttemptId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  let finish!: (value: ReturnType<typeof response>) => void;
  io.provider.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = caller.retryScriptReview({ runId, generationAttemptId, reviewAttemptId });
  const second = caller.retryScriptReview({ runId, generationAttemptId, reviewAttemptId });
  await vi.waitFor(() => expect(io.provider).toHaveBeenCalledTimes(2));
  await expect(caller.gate1({ runId, action: 'approve' })).rejects.toThrow('Script review is in progress');
  finish(response()); await Promise.all([first, second]);
  expect(io.provider).toHaveBeenCalledTimes(2); expect(io.writer).not.toHaveBeenCalled();
});

it.each([
  ['software explainer', 'Explain how a cache avoids a repeat database lookup.', 'The cache serves a stored answer.', 'brief-plus-common', null],
  ['qualified history', 'Estimates suggest about 50 workers; keep the qualification.', 'Estimates suggest about fifty workers.', 'brief-only', null],
  ['fiction for children', 'For ages 6–8: a talking fox carries the only key. Fiction is permitted. The locked door later opens with no key: planted continuity error.', 'The talking fox loses the only key. Then it unlocks the door.', 'brief-only', { id: 'a', title: 'The lost key', promise: 'How the fox retrieves the key' }],
  ['factual science for children', 'For ages 7–9: teach that plants use light to make food. Keep scientific claims factual.', 'Plants use light to make food.', 'brief-plus-common', null],
] as const)('assembles the same explicit context for %s (offline, no model-quality claim)', (_name, briefText, scriptText, factPolicy, chosenAngle) => {
  const evidence = buildEvidencePacket({ briefText, factPolicy });
  const scriptContext = { version: 1 as const, styleGuide: 'Use the explicit brief guidance.', requirements: [briefText], chosenAngle,
    factPolicy, permittedInvention: null, audienceGuidance: null };
  const common = { evidence, briefText, scriptContext, scriptText, captions: '', nicheDescription: 'General' };
  const writer = writerInput({ ...common, topic: 'fixture', constraints: [briefText] });
  const reviewer = reviewerInput(common);
  expect(writer).toContain(JSON.stringify(scriptContext)); expect(reviewer).toContain(JSON.stringify(scriptContext));
  expect(reviewer).not.toMatch(/hint-data|SR-\d|scoreAudit/);
});

describe.each(['short', 'long'] as const)('%s offline content matrix through the production stage', kind => {
  it.each([
    { name: 'software', brief: 'Explain how a cache avoids a repeated database lookup.', script: 'A cache can serve a stored answer before querying the database again.', findings: [] },
    { name: 'qualified history', brief: 'Estimates suggest about 50 workers. Preserve this qualification.', script: 'Estimates suggest about fifty workers.', findings: [] },
    { name: 'fiction for children', brief: 'For ages 6 to 8. Invent a talking fox story. The fox carries the only key.', script: 'The fox loses the only key. Then the fox unlocks the door with that key.',
      findings: [{ severity: 'attention', title: 'The key disappears and returns without explanation.', explanation: 'The later unlocking depends on a key that was lost.', quote: 'Then the fox unlocks the door with that key.', location: 'Ending', suggestedEdit: 'Show how the fox retrieves the key before unlocking the door.' }] },
    { name: 'factual science for children', brief: 'For ages 7 to 9. Teach that plants use light to make food.', script: 'Plants get their food by eating soil.',
      findings: [{ severity: 'attention', title: 'The teaching claim contradicts the brief.', explanation: 'The script says plants eat soil. The brief says they use light to make food.', quote: 'Plants get their food by eating soil.', briefDetail: 'Plants use light to make food.', suggestedEdit: 'Explain that plants use light to make food.' }] },
  ])('$name preserves explicit guidance and uses one mock request', async fixture => {
    setup(kind);
    const evidence = buildEvidencePacket({ briefText: fixture.brief, factPolicy: 'brief-only' });
    io.generation.input = { ...io.generation.input, evidence, briefText: fixture.brief, factPolicy: 'brief-only', sources: [] };
    io.generation.output.scriptText = fixture.script;
    io.provider.mockResolvedValue(response(fixture.findings));
    await runScriptReviewStage('run');
    const request = io.provider.mock.calls[0][0];
    expect(request.messages[0].content).toContain(fixture.brief);
    expect(request.system).toContain('Content treatment is independent of creative direction and audience');
    expect(request.system).not.toMatch(/scoreAudit|SR-\d|at most two|coin.*labour/i);
    expect(io.stages[0].output.outcome).toBe(fixture.findings.length ? 'needs_attention' : 'ready');
    expect(io.provider).toHaveBeenCalledTimes(1); expect(io.writer).not.toHaveBeenCalled();
  });
});
