// Path B P4-T3: the read-only "What This Channel Learned" card's view model, from channels.getMemorySummary.
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../studio/src/api/router';

export type ChannelMemorySummary = inferRouterOutputs<AppRouter>['channels']['getMemorySummary'];

export const MEMORY_EMPTY_TEXT = 'Complete your first episode to start building channel memory.';
export const MEMORY_LOAD_ERROR = "Couldn't load what this channel learned.";

const MOTIF_KIND_LABEL: Record<ChannelMemorySummary['seriesVisualLexicon'][number]['kind'], string> = {
  system_diagram: 'System diagram',
  map_projection: 'Map framing',
  color_semantic: 'Colour meaning',
  visual_motif: 'Recurring visual',
};

export type MemoryCardView =
  | { empty: true; text: string }
  | {
      empty: false;
      episodesLine: string;
      hooks: string[];
      hazards: string[];
      tentativeLine: string | null;
      mixLine: string | null;
      lexicon: { title: string; detail: string }[];
    };

const pct = (n: number) => `${Math.round(n)}%`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function memoryCardView(s: ChannelMemorySummary | undefined | null): MemoryCardView {
  const hasAnything =
    !!s &&
    (s.episodeCount > 0 ||
      s.provenHookPatterns.length > 0 ||
      s.dropOffHazards.length > 0 ||
      s.seriesVisualLexicon.length > 0 ||
      s.tentativeCount > 0);
  if (!s || !hasAnything) return { empty: true, text: MEMORY_EMPTY_TEXT };
  const m = s.visualMixStats;
  return {
    empty: false,
    episodesLine: `Learned from ${plural(s.episodeCount, 'episode', 'episodes')}`,
    hooks: s.provenHookPatterns.map((r) => r.text),
    hazards: s.dropOffHazards.map((r) => r.text),
    tentativeLine:
      s.tentativeCount > 0 ? `${plural(s.tentativeCount, 'more observation', 'more observations')} waiting for a second episode to confirm.` : null,
    mixLine: m
      ? `Diagrams ${pct(m.motionDiagramPct)} · Cards ${pct(m.editorialCardPct)} · Video ${pct(m.generativeVideoPct)} · Stills ${pct(m.aiStillPct)} · Stock ${pct(m.stockClipPct)} · ${m.avgShotLengthSec.toFixed(1)} s per shot`
      : null,
    lexicon: s.seriesVisualLexicon.map((x) => ({
      title: `${MOTIF_KIND_LABEL[x.kind] ?? x.kind}: ${x.label}`,
      detail: `${x.descriptor} (${plural(x.episodeCount, 'episode', 'episodes')})`,
    })),
  };
}
