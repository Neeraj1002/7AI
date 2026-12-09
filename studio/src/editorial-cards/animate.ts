import fs from 'node:fs/promises';
import type { TranscriptSegment } from '../media';
import { resolveCardLayerTimings } from './motion';
import { renderEditorialCard } from './render';
import type { CardFormat, EditorialCardPalette, EditorialCardSpec } from './types';

export { resolveCardLayerTimings };

export type TimedCardLayer = {
  stageIndex: number;
  pngPath: string;
  startSec: number;
  endSec: number;
};

function cardStageItems(card: EditorialCardSpec): string[] {
  switch (card.kind) {
    case 'timeline':
      return card.items.map((it) => `${it.marker}: ${it.label}`);
    case 'quote-highlight':
      return card.highlightSpan ? [card.quote, card.highlightSpan] : [card.quote];
    case 'prompt-output':
      return [`${card.labelA}: ${card.textA}`, `${card.labelB}: ${card.textB}`];
    case 'map-route':
      return card.waypoints.map((w) => w.label);
    case 'stat-chart':
      return card.items.map((it) => `${it.label}: ${it.displayValue}`);
    case 'split-compare':
      return [`${card.left.badge}: ${card.left.heading}`, `${card.right.badge}: ${card.right.heading}`];
    case 'place-date-lower-third':
    case 'chapter-slate':
      return [];
  }
}

function stageCardSpec(card: EditorialCardSpec, stageIndex: number): EditorialCardSpec {
  switch (card.kind) {
    case 'timeline':
      return {
        ...card,
        items: card.items.map((it, idx) => ({
          ...it,
          highlight: idx <= stageIndex,
        })),
      };
    case 'quote-highlight':
      return stageIndex === 0 ? { ...card, highlightSpan: undefined } : card;
    case 'prompt-output':
      return stageIndex === 0 ? { ...card, textB: '…' } : card;
    case 'map-route':
      return {
        ...card,
        waypoints: card.waypoints.slice(0, Math.min(card.waypoints.length, stageIndex + 1)),
      };
    case 'stat-chart':
      return {
        ...card,
        items: card.items.map((it, idx) => ({
          ...it,
          highlight: idx <= stageIndex ? (it.highlight ?? idx === stageIndex) : false,
        })),
      };
    case 'split-compare':
      return stageIndex === 0
        ? { ...card, right: { ...card.right, tone: 'muted' } }
        : { ...card, right: { ...card.right, tone: card.right.tone ?? 'accent' } };
    default:
      return card;
  }
}

export async function renderAnimatedCardLayers(params: {
  card: EditorialCardSpec;
  width: number;
  height: number;
  cacheDir: string;
  startSec: number;
  endSec: number;
  words?: TranscriptSegment[];
  palette?: Partial<EditorialCardPalette>;
}): Promise<TimedCardLayer[]> {
  const { card, width, cacheDir } = params;
  const items = cardStageItems(card);
  if (items.length === 0) return [];
  await fs.mkdir(cacheDir, { recursive: true });
  const timings = resolveCardLayerTimings({
    items,
    startSec: params.startSec,
    endSec: params.endSec,
    words: params.words,
  });
  const format: CardFormat = width >= 1200 ? 'long' : 'short';

  const layers: TimedCardLayer[] = [];
  for (const t of timings) {
    const stagedCard = stageCardSpec(card, t.stageIndex);
    const rendered = await renderEditorialCard({
      card: stagedCard,
      format,
      outputDir: cacheDir,
      palette: params.palette,
    });
    layers.push({
      stageIndex: t.stageIndex,
      pngPath: rendered.imagePath,
      startSec: t.startSec,
      endSec: t.endSec,
    });
  }
  return layers;
}

/**
 * Builds an FFmpeg video-only filter chain overlaying staged PNG plates
 * onto `[baseLabel]` using `enable='between(t,start,end)'` (keeps audio strictly separate).
 */
export function buildTimedOverlayFilter(params: {
  baseLabel: string;
  overlayStartIndex: number;
  layers: TimedCardLayer[];
  outLabel: string;
}): string {
  if (params.layers.length === 0) return '';
  const chains: string[] = [];
  let prev = params.baseLabel;
  params.layers.forEach((layer, idx) => {
    const inputIdx = params.overlayStartIndex + idx;
    const next = idx === params.layers.length - 1 ? params.outLabel : `ov${idx}`;
    chains.push(
      `[${prev}][${inputIdx}:v]overlay=0:0:enable='between(t,${layer.startSec.toFixed(3)},${layer.endSec.toFixed(3)})'[${next}]`,
    );
    prev = next;
  });
  return chains.join(';');
}
