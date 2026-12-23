import type { AutonomyMode } from '../channel-profile/schema';
import type { ProductionBible } from '../types/production-bible';
import { AUTONOMY_REVIEW_AGENT } from './autonomy-policy';

// Path B P4-T2: the "Production Intelligence" summary `runs.get` returns for a Path B run, read from the run's
// ProductionBible and ReviewLog (nothing new is stored). Every section is null when the bible has not reached it yet,
// and the whole object is null for a run with no bible (legacy Path A runs), so the app can omit the card cleanly.

export type ProductionIntelligence = {
  version: 1;
  autonomyMode: AutonomyMode;
  /** Gate stops autonomy skipped or kept, oldest first, with the reason the pipeline logged. */
  autonomyDecisions: Array<{ verdict: string; rationale: string; at: string | null }>;
  storyArc: {
    hook: string;
    centralQuestion: string;
    chapters: Array<{ title: string; turn: string }>;
  } | null;
  research: {
    verifiedFactCount: number;
    uncertainFactCount: number;
    sourceCount: number;
    groundedSourceCount: number;
    gapCount: number;
    gaps: string[];
    groundingUsed: boolean;
  } | null;
  critic: {
    verdict: string;
    overallPass: boolean | null;
    /** The Multimodal Critic's 1-10 dimension scores, in the order the critic returned them. */
    scores: Array<{ key: string; score: number }>;
    blockingDefects: number;
    reviewRounds: number;
  } | null;
  repairs: {
    actions: number;
    rounds: number;
    /** Distinct shots the surgical repair loop touched without escalating. */
    healedShots: number;
    escalated: number;
    costUsd: number;
  } | null;
  memory: {
    /** ChannelMemory lessons the Story Architect says it applied. */
    applied: string[];
    activeHookPatterns: number;
    activeHazards: number;
    seriesMotifs: number;
  } | null;
};

type ReviewLogLike = { agent: string; verdict: string; rationale: string; timestamp?: Date | string | null };

const MAX_GAPS_SHOWN = 3;
const MAX_CHAPTERS_SHOWN = 12;

export function buildProductionIntelligence(params: {
  bible: ProductionBible | null;
  autonomyMode: AutonomyMode;
  reviewLogs: ReviewLogLike[];
}): ProductionIntelligence | null {
  const { bible } = params;
  if (!bible) return null;

  const arch = bible.storyArchitecture;
  const research = bible.research;
  const verdicts = bible.qaReports?.multimodalVerdicts ?? [];
  const latest = verdicts.at(-1);
  const repairHistory = bible.qaReports?.repairHistory ?? [];
  const memory = bible.channelMemory;

  const healed = new Set<string>();
  let escalated = 0;
  for (const action of repairHistory) {
    if (action.escalated) {
      escalated += 1;
      continue;
    }
    for (const id of [action.beatId, ...(action.beatIds ?? [])]) if (id) healed.add(id);
  }

  return {
    version: 1,
    autonomyMode: params.autonomyMode,
    autonomyDecisions: params.reviewLogs
      .filter((l) => l.agent === AUTONOMY_REVIEW_AGENT)
      .map((l) => ({
        verdict: l.verdict,
        rationale: l.rationale,
        at: l.timestamp ? new Date(l.timestamp).toISOString() : null,
      })),
    storyArc: arch
      ? {
          hook: arch.hookParadox,
          centralQuestion: arch.centralQuestion,
          chapters: arch.chapters.slice(0, MAX_CHAPTERS_SHOWN).map((c) => ({ title: c.title, turn: c.turn })),
        }
      : null,
    research: research
      ? {
          verifiedFactCount: research.verifiedFacts.filter((f) => !f.uncertain).length,
          uncertainFactCount: research.verifiedFacts.filter((f) => f.uncertain).length,
          sourceCount: research.sources.length,
          groundedSourceCount: research.sources.filter((s) => s.status !== 'citation-only').length,
          gapCount: research.gaps.length,
          gaps: research.gaps.slice(0, MAX_GAPS_SHOWN),
          groundingUsed: research.groundingUsed,
        }
      : null,
    critic: latest
      ? {
          verdict: latest.verdict,
          overallPass: latest.overallPass ?? null,
          scores: Object.entries(latest.dimensionScores ?? {}).map(([key, score]) => ({ key, score })),
          blockingDefects: latest.defects.filter((d) => d.severity === 'blocking').length,
          reviewRounds: verdicts.length,
        }
      : null,
    repairs:
      repairHistory.length > 0
        ? {
            actions: repairHistory.length,
            rounds: Math.max(...repairHistory.map((a) => a.round)),
            healedShots: healed.size,
            escalated,
            costUsd: Math.round(repairHistory.reduce((sum, a) => sum + (a.costUsd ?? 0), 0) * 10000) / 10000,
          }
        : null,
    memory:
      memory || (arch?.channelMemoryApplied.length ?? 0) > 0
        ? {
            applied: arch?.channelMemoryApplied ?? [],
            activeHookPatterns: memory?.provenHookPatterns.length ?? 0,
            activeHazards: memory?.dropOffHazards.length ?? 0,
            seriesMotifs: memory?.seriesVisualLexicon?.length ?? 0,
          }
        : null,
  };
}
