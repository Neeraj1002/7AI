import { DEFAULT_AUTONOMY_MODE, type AutonomyMode } from '../channel-profile/schema';
import type { StoredStoryTests } from '../story-tests/schemas';

// Path B P4-T2: Calibrated Single-Gate Autonomy. Pure decisions only (no DB, no model call): the Path B orchestrator
// (path-b-explainer.ts) asks these and persists the outcome plus a ReviewLog row that says why. The safety posture is
// "pause whenever unsure": every mode except 'two_gate' may skip the angle stop and Gate 1, Gate 1 is skipped only on a
// clean script with fully grounded research, and Gate 2 (the finished video) is never skipped by autonomy.

/** ReviewLog `agent` for every autonomy decision, so the run view can list them apart from critics and people. */
export const AUTONOMY_REVIEW_AGENT = 'autonomy';

export function normalizeAutonomyMode(mode: AutonomyMode | null | undefined): AutonomyMode {
  return mode ?? DEFAULT_AUTONOMY_MODE;
}

/** True when this channel lets the pipeline make the routine mid-run choices itself (angle, clean Gate 1). */
export function isCalibratedAutonomy(mode: AutonomyMode | null | undefined): boolean {
  return normalizeAutonomyMode(mode) !== 'two_gate';
}

export type AutonomousAngleDecision = {
  /** The angle to apply, or null to write from the brief (the Story Architect then frames the episode itself). */
  angleId: string | null;
  rationale: string;
};

/**
 * Picks the angle a calibrated channel would otherwise wait on at `paused_angle`. Uses the blind pair reader's top pick
 * (the highest-scoring angle the angle step already measured). With no clear winner, writes from the brief rather than
 * guessing, which is the same outcome as a person pressing "write from the brief".
 */
export function pickAutonomousAngle(stored: StoredStoryTests): AutonomousAngleDecision | null {
  const step = stored.angleStep;
  if (step.status !== 'waiting') return null;
  const top = step.readerTopId ? step.angles.find((a) => a.id === step.readerTopId) : undefined;
  if (top) {
    return {
      angleId: top.id,
      rationale: `Calibrated autonomy picked the blind reader's top angle "${top.title}" (${step.mark ?? 'unmarked'}) instead of pausing for an angle choice.`,
    };
  }
  return {
    angleId: null,
    rationale: `Calibrated autonomy found no clear winner among ${step.angles.length} angle(s) (${step.mark ?? 'unmarked'}); writing from the brief and letting the Story Architect frame the episode instead of pausing.`,
  };
}

export type Gate1AutonomyInput = {
  mode: AutonomyMode | null | undefined;
  /** The script review's final outcome ('ready' = the critic loop passed). */
  reviewOutcome: 'ready' | 'needs_attention' | 'unavailable';
  /** Blocking (severity 'attention') findings left after the critic loop. */
  blockingFindings: string[];
  /** `research.gaps` from the run's ProductionBible (missing grounding, unverifiable claims). */
  researchGaps: string[];
};

export type Gate1AutonomyDecision =
  | { action: 'not_applicable' }
  | { action: 'auto_approve'; rationale: string }
  | { action: 'pause'; rationale: string };

/**
 * Gate 1 under calibrated autonomy. Auto-approves only when the critic passed with zero blocking findings AND the
 * research reported zero gaps; otherwise pauses with the exact reason, so an unverified claim is never sanctioned
 * without a person (the `brief-only` safety lock). 'not_applicable' leaves the channel's normal gate behaviour alone.
 */
export function decideGate1Autonomy(input: Gate1AutonomyInput): Gate1AutonomyDecision {
  if (!isCalibratedAutonomy(input.mode)) return { action: 'not_applicable' };
  const reasons: string[] = [];
  if (input.reviewOutcome === 'unavailable') {
    reasons.push('the script review did not run, so the script is unchecked');
  } else if (input.reviewOutcome !== 'ready') {
    reasons.push('the script critic did not pass');
  }
  if (input.blockingFindings.length > 0) {
    reasons.push(
      `${input.blockingFindings.length} blocking critic finding(s): ${input.blockingFindings.slice(0, 3).join(' | ')}`,
    );
  }
  if (input.researchGaps.length > 0) {
    reasons.push(`${input.researchGaps.length} research gap(s): ${input.researchGaps.slice(0, 3).join(' | ')}`);
  }
  if (reasons.length > 0) {
    return {
      action: 'pause',
      rationale: `Calibrated autonomy paused at Gate 1 instead of auto-approving: ${reasons.join('; ')}.`.slice(0, 2000),
    };
  }
  return {
    action: 'auto_approve',
    rationale:
      'Calibrated autonomy auto-approved Gate 1: the script critic passed with 0 blocking findings and the research reported 0 gaps. The finished video still waits at Gate 2.',
  };
}
