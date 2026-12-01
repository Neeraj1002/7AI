// Sprint 5 Task 7 R2 — cost sums on a fixture shaped like the Task 8 report's "App contract for Task 7".
// Run with the server's vitest: cd studio && npx vitest run --root ../app
import { describe, it, expect } from 'vitest';
import { attemptsAddUp, costBreakdownOf, costMetaParts, formatMoney, stageCostText, stageDisplayName } from './run-cost';

const stage = (stageId: string, stageName: string, attemptNumber: number, outcome: string, costUsd: number, videoAttempt?: number) => ({
  stageId,
  stageName,
  attemptNumber,
  status: outcome === 'failed_error' ? 'failed' : 'completed',
  outcome,
  costUsd,
  ...(videoAttempt !== undefined && { videoAttempt }),
});

// The first acceptance run: three video attempts, $0.5492 in all.
const g1 = stage('g1', 'video_generation', 1, 'completed', 0.2, 1);
const r1 = stage('r1', 'video_review', 1, 'failed_review', 0.01, 1);
const g2 = stage('g2', 'video_generation', 2, 'completed', 0.2, 2);
const r2 = stage('r2', 'video_review', 2, 'completed', 0.01, 2);
const g3 = stage('g3', 'video_generation', 3, 'completed', 0.1292, 3);
const r3 = stage('r3', 'video_review', 3, 'blocked', 0, 3);
const server = {
  cost: { spentUsd: 0.5492, estimateUsd: 0.24, limitUsd: 1, retryAllowanceUsd: 0.48, attemptsUsd: 0.5492, otherStagesUsd: 0, unattributedUsd: 0 },
  videoAttempts: [
    { attempt: 1, outcome: 'failed_review', reasonCode: 'shot_length', reason: 'Longest shot 8.3 s', costUsd: 0.21, stages: [g1, r1] },
    { attempt: 2, outcome: 'completed', costUsd: 0.21, stages: [g2, r2] },
    { attempt: 3, outcome: 'blocked', errorClass: 'provider_limit', retryStep: 'video_review', costUsd: 0.1292, stages: [g3, r3] },
  ],
  stageSummaries: [g1, r1, g2, r2, g3, r3],
};

describe('cost breakdown (runs.get.cost, videoAttempts, stageSummaries)', () => {
  it('reads the totals, the estimate, the limit and the retry allowance', () => {
    const b = costBreakdownOf(server)!;
    expect(b.totalUsd).toBe(0.5492);
    expect(b.estimateUsd).toBe(0.24);
    expect(b.limitUsd).toBe(1);
    expect(b.retryAllowanceUsd).toBe(0.48);
    expect(b.attempts.map((a) => a.attemptNumber)).toEqual([1, 2, 3]);
  });
  it('attempts, other stages and unattributed add up to the total, and the listed attempts to attemptsUsd', () => {
    expect(attemptsAddUp(costBreakdownOf(server)!)).toBe(true);
  });
  it('each attempt carries its stages; a $0 blocked review reads "failed, not charged"', () => {
    const b = costBreakdownOf(server)!;
    const a3 = b.attempts[2].cost;
    expect(a3.stages.map((s) => s.name)).toEqual(['Voice, pictures and render', 'Video review']);
    expect(stageCostText(a3.stages[1])).toBe('failed, not charged');
    expect(b.attempts[0].cost.failed).toBe(true); // failed review
    expect(b.attempts[1].cost.failed).toBe(false);
  });
  it('splits video_generation into Pictures (N) and Voice & render when picture usage is present', () => {
    const withPictures = {
      cost: { spentUsd: 1.98, estimateUsd: 1.95, limitUsd: 4, retryAllowanceUsd: 3.9, attemptsUsd: 1.98, otherStagesUsd: 0, unattributedUsd: 0 },
      videoAttempts: [
        {
          attempt: 1,
          outcome: 'completed',
          costUsd: 1.98,
          stages: [
            { stageId: 'g1', stageName: 'video_generation', attemptNumber: 1, status: 'completed', outcome: 'completed', costUsd: 1.95, picturesCostUsd: 1.77, picturesCount: 120, videoAttempt: 1 },
            { stageId: 'r1', stageName: 'video_review', attemptNumber: 1, status: 'completed', outcome: 'completed', costUsd: 0.03, videoAttempt: 1 },
          ],
        },
      ],
      stageSummaries: [],
    };
    const b = costBreakdownOf(withPictures)!;
    expect(b.attempts[0].cost.stages).toEqual([
      { name: 'Pictures (120)', usd: 1.77, failed: false },
      { name: 'Voice & render', usd: 0.18, failed: false },
      { name: 'Video review', usd: 0.03, failed: false },
    ]);
    expect(attemptsAddUp(b)).toBe(true);
  });
  it('stages outside the video loop become their own entries; the stages inside an attempt are not repeated there', () => {
    const withScript = {
      ...server,
      cost: { ...server.cost, spentUsd: 0.6, otherStagesUsd: 0.0508 },
      stageSummaries: [stage('s1', 'script_generation', 1, 'completed', 0.0508), ...server.stageSummaries],
    };
    const b = costBreakdownOf(withScript)!;
    expect(b.others.map((o) => o.stageName)).toEqual(['script_generation']);
    expect(b.others[0].cost.totalUsd).toBe(0.0508);
    expect(b.attempts.map((a) => a.outcome)).toEqual(['failed_review', 'completed', 'blocked']);
    expect(attemptsAddUp(b)).toBe(true);
  });
  it('a sub-cent amount keeps four decimals, anything else two', () => {
    const tiny = costBreakdownOf({ cost: { spentUsd: 0.0053, attemptsUsd: 0.0053, otherStagesUsd: 0, unattributedUsd: 0 }, videoAttempts: [{ attempt: 1, outcome: 'completed', costUsd: 0.0053, stages: [] }], stageSummaries: [] })!;
    expect(formatMoney(tiny.attempts[0].cost.totalUsd)).toBe('$0.0053');
    expect(formatMoney(0.21)).toBe('$0.21');
  });
  it('is null on an older server and on malformed data', () => {
    expect(costBreakdownOf({})).toBeNull();
    expect(costBreakdownOf({ cost: { spentUsd: 'x' } })).toBeNull();
    expect(costBreakdownOf(undefined)).toBeNull();
  });
  it('detects numbers that do not add up', () => {
    const bad = costBreakdownOf({ ...server, cost: { ...server.cost, spentUsd: 1 } })!;
    expect(attemptsAddUp(bad)).toBe(false);
  });
});

describe('money text', () => {
  it('uses 4 decimals only under one cent', () => {
    expect(formatMoney(0.0053)).toBe('$0.0053');
    expect(formatMoney(0.5492)).toBe('$0.55');
    expect(formatMoney(0)).toBe('$0.00');
    expect(formatMoney(1)).toBe('$1.00');
  });
  it('names stages the way a person does', () => {
    expect(stageDisplayName('video_review')).toBe('Video review');
    expect(stageDisplayName('something_new')).toBe('something new');
  });
});

describe('costMetaParts (Bugs Acceptance run 1, R4)', () => {
  it('shows estimate and limit when both are stored', () => {
    expect(costMetaParts({ estimateUsd: 0.31, limitUsd: 2 })).toEqual(['Estimate $0.31', 'Limit $2.00']);
  });
  it('says "not recorded" for an older run with neither, and never drops the row', () => {
    expect(costMetaParts({})).toEqual(['Estimate not recorded', 'Limit not recorded']);
    expect(costMetaParts({ estimateUsd: null, limitUsd: null })).toEqual(['Estimate not recorded', 'Limit not recorded']);
  });
  it('says "No limit" for a Short, which has no spend limit by design', () => {
    expect(costMetaParts({ estimateUsd: 0.3, noLimitByDesign: true })).toEqual(['Estimate $0.30', 'No limit']);
  });
  it('keeps the retry allowance and attempt count when present', () => {
    expect(costMetaParts({ estimateUsd: 1, limitUsd: 3, retryAllowanceUsd: 2, attemptsCount: 2 })).toEqual([
      'Estimate $1.00', 'Retries up to $2.00', 'Limit $3.00', '2 attempts',
    ]);
  });
});
