import type { TranscriptSegment } from '../media';
import { normalizeToken } from '../agents/video-generation/captions-ass';
import type { CardCompositeMode, EditorialCardSpec } from './types';

export type MotionCardTimeline = {
  entranceSec: number;
  accentWipeSec: number;
  stageStartSecs: number[];
  holdBufferSec: number;
  durationSec: number;
};

export function extractCardStageKeywords(card: EditorialCardSpec): string[] {
  switch (card.kind) {
    case 'stat-chart':
      return card.items.map((it) => `${it.label} ${it.displayValue}`);
    case 'split-compare':
      return [`${card.left.badge} ${card.left.heading}`, `${card.right.badge} ${card.right.heading}`];
    case 'timeline':
      return card.items.map((it) => `${it.marker} ${it.label}`);
    case 'map-route':
      return card.waypoints.map((w) => w.label);
    case 'quote-highlight':
      return card.highlightSpan ? [card.quote, card.highlightSpan] : [card.quote];
    case 'prompt-output':
      return [`${card.labelA} ${card.textA}`, `${card.labelB} ${card.textB}`];
    case 'chapter-slate':
    case 'place-date-lower-third':
      return [];
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

/**
 * Pure timing planner for multi-layer eased 2D motion graphics.
 * Clamps entrance duration and guarantees monotonic `stageStartSecs` with a `>= 0.50 s`
 * final-state hold buffer (scaled safely for ultra-short `< 1.0 s` scenes).
 */
export function planMotionCardTimeline(params: {
  card: EditorialCardSpec;
  durationSec: number;
  sceneStartSec?: number;
  wordTimestamps?: TranscriptSegment[];
}): MotionCardTimeline {
  const durationSec = Math.max(0.2, params.durationSec);
  const sceneStartSec = params.sceneStartSec ?? 0;
  const entranceSec = Number(
    (durationSec < 1.0
      ? Math.max(0.05, Math.min(0.35, durationSec * 0.25))
      : Math.min(0.35, Math.max(0.12, durationSec * 0.22))
    ).toFixed(3),
  );
  const accentWipeSec = Number(Math.min(0.40, Math.max(0.10, durationSec * 0.25)).toFixed(3));
  const holdBufferSec = durationSec >= 1.0 ? 0.50 : Number(Math.min(0.25, durationSec * 0.2).toFixed(3));
  const maxStageEnd = Math.max(entranceSec, durationSec - holdBufferSec);

  const items = extractCardStageKeywords(params.card);
  if (items.length === 0) {
    return { entranceSec, accentWipeSec, stageStartSecs: [], holdBufferSec, durationSec };
  }

  const stageStarts: number[] = [entranceSec];
  if (items.length === 1) {
    return { entranceSec, accentWipeSec, stageStartSecs: stageStarts, holdBufferSec, durationSec };
  }

  const sceneEndSec = sceneStartSec + durationSec;
  const sceneWords = (params.wordTimestamps ?? [])
    .filter((w) => w.startMs / 1000 >= sceneStartSec - 0.05 && w.startMs / 1000 < sceneEndSec)
    .map((w) => ({
      token: normalizeToken(w.text),
      relSec: Math.max(0, w.startMs / 1000 - sceneStartSec),
    }));

  const availableSpan = Math.max(0.05, maxStageEnd - entranceSec);
  const minStep = Math.min(0.18, availableSpan / Math.max(1, items.length));
  let searchFrom = 0;

  for (let i = 1; i < items.length; i += 1) {
    const tokens = items[i]
      .split(/\s+/)
      .map(normalizeToken)
      .filter((t) => t.length >= 3);
    let matchedRelSec: number | undefined;
    if (tokens.length > 0 && sceneWords.length > 0) {
      for (let j = searchFrom; j < sceneWords.length; j += 1) {
        if (tokens.includes(sceneWords[j].token)) {
          matchedRelSec = sceneWords[j].relSec;
          searchFrom = j + 1;
          break;
        }
      }
    }

    const fallbackEnd = Math.max(entranceSec, durationSec - Math.max(holdBufferSec, 0.60));
    const fallbackSpan = Math.max(0.05, fallbackEnd - entranceSec);
    const fallbackSec = entranceSec + (fallbackSpan * i) / items.length;
    const prev = stageStarts[i - 1];
    const remainingStages = items.length - 1 - i;
    const ceiling = Math.max(prev + 0.02, maxStageEnd - remainingStages * minStep);
    const raw = matchedRelSec ?? fallbackSec;
    const clamped = Math.min(ceiling, Math.max(prev + minStep, raw));
    stageStarts.push(Number(clamped.toFixed(3)));
  }

  return {
    entranceSec,
    accentWipeSec,
    stageStartSecs: stageStarts,
    holdBufferSec,
    durationSec,
  };
}

/**
 * Builds a video-only FFmpeg filtergraph that:
 * 1. Applies subtle backdrop dimming + vignette when `compositeMode === 'over-still'`.
 * 2. Slides & fades `chromePath` in with a cubic ease-out (`0.35 s` max).
 * 3. Progressively reveals `stagePaths[]` with smooth `0.18 s` alpha fade-in synchronized to `stageStartSecs`.
 * Keeps audio strictly separate (`shorts-command.test.ts` invariant).
 */
export function buildMotionOverlayFilterGraph(params: {
  baseLabel: string;
  chromeInputIndex: number;
  stageInputStartIndex: number;
  stageStartSecs: number[];
  entranceSec: number;
  compositeMode: CardCompositeMode;
  outLabel: string;
  durationSec?: number;
}): string {
  const chains: string[] = [];
  let base = params.baseLabel;

  if (params.compositeMode === 'over-still') {
    chains.push(`[${base}]eq=brightness=-0.10:saturation=0.85,vignette=PI/5[bg_dim]`);
    base = 'bg_dim';
  } else {
    // Paint a clean solid editorial backdrop so sliding chromePath never exposes duplicate static card text underneath.
    chains.push(`[${base}]drawbox=color=0x0E1117:t=fill[bg_solid]`);
    base = 'bg_solid';
  }

  const d = Math.max(0.05, params.entranceSec).toFixed(3);
  const chromeOut = params.stageStartSecs.length === 0 ? params.outLabel : 'with_chrome';
  chains.push(`[${params.chromeInputIndex}:v]format=rgba,fade=t=in:st=0:d=${d}:alpha=1[chrome_in]`);
  chains.push(
    `[${base}][chrome_in]overlay=x=0:y='if(lt(t,${d}),36*(1-pow(1-t/${d},3)),0)'[${chromeOut}]`,
  );

  let prev = chromeOut;
  params.stageStartSecs.forEach((stSec, idx) => {
    const inputIdx = params.stageInputStartIndex + idx;
    const st = Math.max(0, stSec).toFixed(3);
    const fadeDur = params.durationSec !== undefined
      ? Math.min(0.18, Math.max(0.04, (params.durationSec - stSec) * 0.5))
      : 0.18;
    const next = idx === params.stageStartSecs.length - 1 ? params.outLabel : `mst${idx}`;
    chains.push(`[${inputIdx}:v]format=rgba,fade=t=in:st=${st}:d=${fadeDur.toFixed(3)}:alpha=1[st${idx}_in]`);
    chains.push(`[${prev}][st${idx}_in]overlay=0:0:enable='gte(t,${st})'[${next}]`);
    prev = next;
  });

  return chains.join(';');
}
