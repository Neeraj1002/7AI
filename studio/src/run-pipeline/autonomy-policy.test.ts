import { describe, expect, it } from 'vitest';
import { ChannelProfileDataSchema, resolveChannelConfig } from '../channel-profile';
import type { StoredStoryTests } from '../story-tests/schemas';
import { decideGate1Autonomy, isCalibratedAutonomy, pickAutonomousAngle } from './autonomy-policy';

function storyTests(status: StoredStoryTests['angleStep']['status'], readerTopId: string | null): StoredStoryTests {
  return {
    version: 1,
    angleStep: {
      status,
      notRunReason: null,
      angles: [
        { id: 'x', title: 'Angle X', promise: 'Promise X', figureFlag: null },
        { id: 'y', title: 'Angle Y', promise: 'Promise Y', figureFlag: null },
      ],
      readerRuns: [],
      mark: readerTopId ? 'clear_winner' : 'no_clear_winner',
      readerTopId,
      chosenId: null,
      choseReaderPick: null,
      chosenAt: null,
    },
    calls: [],
    costUsd: 0,
    tags: { storyTests: 'on', partA: 'used' },
  };
}

describe('P4-T2 autonomyMode on ChannelProfileData', () => {
  it('is optional, accepts the three modes, rejects anything else, and resolves to two_gate by default', () => {
    expect(ChannelProfileDataSchema.parse({}).autonomyMode).toBeUndefined();
    for (const mode of ['two_gate', 'single_gate', 'autonomous_private'] as const) {
      expect(ChannelProfileDataSchema.parse({ autonomyMode: mode }).autonomyMode).toBe(mode);
      expect(resolveChannelConfig({ profile: { autonomyMode: mode } }).autonomyMode).toBe(mode);
    }
    expect(ChannelProfileDataSchema.safeParse({ autonomyMode: 'standard' }).success).toBe(false);
    expect(resolveChannelConfig({ profile: null }).autonomyMode).toBe('two_gate');
    expect(resolveChannelConfig({ profile: {} }).autonomyMode).toBe('two_gate');
  });

  it('only non-two_gate modes are calibrated', () => {
    expect(isCalibratedAutonomy(undefined)).toBe(false);
    expect(isCalibratedAutonomy('two_gate')).toBe(false);
    expect(isCalibratedAutonomy('single_gate')).toBe(true);
    expect(isCalibratedAutonomy('autonomous_private')).toBe(true);
  });
});

describe('pickAutonomousAngle', () => {
  it("picks the blind reader's top angle with a rationale naming it", () => {
    const pick = pickAutonomousAngle(storyTests('waiting', 'y'));
    expect(pick?.angleId).toBe('y');
    expect(pick?.rationale).toContain('Angle Y');
  });

  it('writes from the brief when there is no clear winner, and does nothing unless the step is waiting', () => {
    expect(pickAutonomousAngle(storyTests('waiting', null))?.angleId).toBeNull();
    expect(pickAutonomousAngle(storyTests('chosen', 'x'))).toBeNull();
    expect(pickAutonomousAngle(storyTests('not_run', null))).toBeNull();
  });
});

describe('decideGate1Autonomy', () => {
  const clean = { reviewOutcome: 'ready' as const, blockingFindings: [], researchGaps: [] };

  it('is not applicable for two_gate / absent mode, whatever the script looks like', () => {
    expect(decideGate1Autonomy({ ...clean, mode: undefined }).action).toBe('not_applicable');
    expect(decideGate1Autonomy({ ...clean, mode: 'two_gate' }).action).toBe('not_applicable');
  });

  it('auto-approves only with a passing critic, 0 blocking findings and 0 research gaps', () => {
    expect(decideGate1Autonomy({ ...clean, mode: 'single_gate' }).action).toBe('auto_approve');
    expect(decideGate1Autonomy({ ...clean, mode: 'autonomous_private' }).action).toBe('auto_approve');
  });

  it('pauses with the exact reason on any gap, blocker, failed or missing review', () => {
    const gap = decideGate1Autonomy({ ...clean, mode: 'single_gate', researchGaps: ['Unverified 1953 death toll'] });
    expect(gap.action).toBe('pause');
    expect(gap.action === 'pause' && gap.rationale).toContain('1 research gap(s): Unverified 1953 death toll');

    const blocker = decideGate1Autonomy({ ...clean, mode: 'single_gate', reviewOutcome: 'needs_attention', blockingFindings: ['Unsupported figure: 3m/yr'] });
    expect(blocker.action === 'pause' && blocker.rationale).toContain('1 blocking critic finding(s): Unsupported figure: 3m/yr');
    expect(blocker.action === 'pause' && blocker.rationale).toContain('the script critic did not pass');

    const unavailable = decideGate1Autonomy({ ...clean, mode: 'single_gate', reviewOutcome: 'unavailable' });
    expect(unavailable.action === 'pause' && unavailable.rationale).toContain('did not run');

    // A blocking finding alone (even if the outcome string says ready) still pauses.
    expect(decideGate1Autonomy({ ...clean, mode: 'single_gate', blockingFindings: ['x'] }).action).toBe('pause');
  });
});
