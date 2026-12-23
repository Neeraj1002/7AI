import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../studio/src/api/router';

// Path B P4-T2: the "Production Intelligence" card's view model, from `runs.get().productionIntelligence`. The shape
// comes from the real AppRouter; this file only turns it into display lines and degrades to null for legacy runs.
export type ProductionIntelligence = NonNullable<inferRouterOutputs<AppRouter>['runs']['get']['productionIntelligence']>;

export type ProductionIntelligenceView = {
  autonomyLabel: string;
  autonomyDecisions: string[];
  hook: string | null;
  chapters: string[];
  researchLine: string | null;
  researchGaps: string[];
  criticLine: string | null;
  scores: { label: string; value: string; low: boolean }[];
  healingLine: string | null;
  memoryLine: string | null;
  memoryApplied: string[];
};

const AUTONOMY_LABEL: Record<ProductionIntelligence['autonomyMode'], string> = {
  two_gate: 'Two gates · you approve the script and the video',
  single_gate: 'Single gate · you approve the finished video',
  autonomous_private: 'Autonomous · uploads stay private until you approve',
};

/** Scores below this (out of 10) are flagged in the scorecard. */
export const LOW_SCORE = 7;

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "hookPull" -> "Hook pull". */
export function humanizeKey(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function buildProductionIntelligenceView(
  pi: ProductionIntelligence | null | undefined,
): ProductionIntelligenceView | null {
  if (!pi || pi.version !== 1) return null;
  const hasContent = Boolean(pi.storyArc || pi.research || pi.critic || pi.repairs || pi.memory || pi.autonomyDecisions.length);
  if (!hasContent) return null;

  const r = pi.research;
  const c = pi.critic;
  const h = pi.repairs;
  const m = pi.memory;
  return {
    autonomyLabel: AUTONOMY_LABEL[pi.autonomyMode] ?? pi.autonomyMode,
    autonomyDecisions: pi.autonomyDecisions.map((d) => d.rationale),
    hook: pi.storyArc?.hook ?? null,
    chapters: pi.storyArc?.chapters.map((ch, i) => `${i + 1}. ${ch.title}`) ?? [],
    researchLine: r
      ? `${plural(r.verifiedFactCount, 'verified fact')} · ${plural(r.sourceCount, 'source')} (${r.groundedSourceCount} read in full)${
          r.uncertainFactCount > 0 ? ` · ${r.uncertainFactCount} uncertain` : ''
        }`
      : null,
    researchGaps: r?.gaps ?? [],
    criticLine: c
      ? `${c.overallPass === true || c.verdict === 'pass' ? 'Passed' : c.verdict === 'stub_pass' ? 'Test pass' : 'Needs a look'} · ${plural(c.blockingDefects, 'blocking defect')} · ${plural(c.reviewRounds, 'review round')}`
      : null,
    scores: (c?.scores ?? []).map((s) => ({ label: humanizeKey(s.key), value: `${s.score}/10`, low: s.score < LOW_SCORE })),
    healingLine: h
      ? `${plural(h.healedShots, 'shot')} self-healed in ${plural(h.rounds, 'round')}${h.escalated > 0 ? ` · ${h.escalated} escalated` : ''} · $${h.costUsd.toFixed(2)}`
      : null,
    memoryLine: m
      ? `${plural(m.applied.length, 'channel lesson')} applied · ${plural(m.seriesMotifs, 'series motif')} carried forward`
      : null,
    memoryApplied: m?.applied ?? [],
  };
}
