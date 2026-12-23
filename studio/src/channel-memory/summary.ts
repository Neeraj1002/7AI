import { rankSeriesMotifs, type ChannelMemoryData, type MemoryRuleCategory, type SeriesMotifKind } from './schema';

// Path B P4-T3: the read-only "What This Channel Learned" projection for the app. Only verified ('active') lessons are
// listed as learned; single-episode ('tentative') notes are counted, never presented as rules. Pure: the router loads
// the row and passes it in.

export const MEMORY_SUMMARY_RULE_LIMIT = 8;
export const MEMORY_SUMMARY_MOTIF_LIMIT = 8;

export type ChannelMemorySummaryRule = {
  id: string;
  text: string;
  category: MemoryRuleCategory;
  corroboratingCount: number;
  founderConfirmed: boolean;
};

export type ChannelMemorySummary = {
  episodeCount: number;
  updatedAt: string | null;
  provenHookPatterns: ChannelMemorySummaryRule[];
  dropOffHazards: ChannelMemorySummaryRule[];
  tentativeCount: number;
  visualMixStats: {
    motionDiagramPct: number;
    editorialCardPct: number;
    generativeVideoPct: number;
    aiStillPct: number;
    stockClipPct: number;
    avgShotLengthSec: number;
  } | null;
  seriesVisualLexicon: Array<{ id: string; kind: SeriesMotifKind; label: string; descriptor: string; episodeCount: number }>;
};

export const EMPTY_CHANNEL_MEMORY_SUMMARY: ChannelMemorySummary = {
  episodeCount: 0,
  updatedAt: null,
  provenHookPatterns: [],
  dropOffHazards: [],
  tentativeCount: 0,
  visualMixStats: null,
  seriesVisualLexicon: [],
};

const round1 = (n: number) => Number((n ?? 0).toFixed(1));

function activeRules(rules: ChannelMemoryData['provenHookPatterns']): ChannelMemorySummaryRule[] {
  return rules
    .filter((r) => r.status === 'active')
    .sort((a, b) => b.corroboratingCount - a.corroboratingCount || b.confidence - a.confidence)
    .slice(0, MEMORY_SUMMARY_RULE_LIMIT)
    .map((r) => ({
      id: r.id,
      text: r.text,
      category: r.category,
      corroboratingCount: r.corroboratingCount,
      founderConfirmed: r.founderConfirmed,
    }));
}

export function toChannelMemorySummary(data: ChannelMemoryData | null | undefined): ChannelMemorySummary {
  if (!data) return { ...EMPTY_CHANNEL_MEMORY_SUMMARY };
  const mix = data.visualMixStats;
  const analyzedRuns = new Set(data.postMortems.map((p) => p.runId));
  const episodeCount = Math.max(mix.episodeCount, analyzedRuns.size);
  return {
    episodeCount,
    updatedAt: data.updatedAt,
    provenHookPatterns: activeRules(data.provenHookPatterns),
    dropOffHazards: activeRules(data.dropOffHazards),
    tentativeCount: [...data.provenHookPatterns, ...data.dropOffHazards].filter((r) => r.status === 'tentative').length,
    visualMixStats:
      mix.episodeCount > 0
        ? {
            motionDiagramPct: round1(mix.avgMotionDiagramPct),
            editorialCardPct: round1(mix.avgEditorialCardPct),
            generativeVideoPct: round1(mix.avgGenerativeVideoPct),
            aiStillPct: round1(mix.avgAiStillPct),
            stockClipPct: round1(mix.avgStockClipPct),
            avgShotLengthSec: round1(mix.avgShotLengthSec),
          }
        : null,
    seriesVisualLexicon: rankSeriesMotifs(data.seriesVisualLexicon)
      .slice(0, MEMORY_SUMMARY_MOTIF_LIMIT)
      .map((m) => ({ id: m.id, kind: m.kind, label: m.label, descriptor: m.descriptor, episodeCount: m.episodeCount })),
  };
}
