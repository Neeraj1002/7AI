import type { TranscriptSegment } from '../media';
import { normalizeToken } from '../agents/video-generation/captions-ass';
import type { CardCompositeMode, CardFormat, EditorialCardKind, EditorialCardSpec, MotionCardLayers } from './types';

export type MotionCardTimeline = {
  entranceSec: number;
  accentWipeSec: number;
  stageStartSecs: number[];
  calloutStartSec: number;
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
      return card.subtitle ? [card.subtitle] : [];
    case 'place-date-lower-third':
      return [card.place ?? card.date ?? 'Location'];
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

/**
 * Shared monotonic word-aligned stage timing resolver used by both `planMotionCardTimeline`
 * and legacy `resolveCardLayerTimings` callers.
 */
export function alignItemsToWordTimings(params: {
  items: string[];
  startSec: number;
  endSec: number;
  words?: TranscriptSegment[];
  minStepSec?: number;
  holdBufferSec?: number;
  fallbackEndSec?: number;
  firstStartSec?: number;
}): number[] {
  const { items, startSec, endSec, words } = params;
  if (items.length === 0 || !(endSec > startSec)) return [];
  const firstStart = params.firstStartSec ?? startSec;
  const stageStarts: number[] = [Number(firstStart.toFixed(3))];
  if (items.length === 1) return stageStarts;

  const holdBuffer = params.holdBufferSec ?? 0.25;
  const minStep = params.minStepSec ?? 0.2;
  const maxStageEnd = Math.max(firstStart, endSec - holdBuffer);
  const fallbackEnd = params.fallbackEndSec ?? endSec;
  const fallbackSpan = Math.max(0.05, fallbackEnd - firstStart);

  const windowWords = (words ?? [])
    .filter((w) => w.startMs / 1000 >= startSec - 0.05 && w.startMs / 1000 < endSec)
    .map((w) => ({
      token: normalizeToken(w.text),
      relSec: Math.max(0, w.startMs / 1000 - startSec),
    }));

  let searchFrom = 0;
  for (let i = 1; i < items.length; i += 1) {
    const tokens = items[i]
      .split(/\s+/)
      .map(normalizeToken)
      .filter((t) => t.length >= 3);
    let matchedSec: number | undefined;
    if (tokens.length > 0 && windowWords.length > 0) {
      for (let j = searchFrom; j < windowWords.length; j += 1) {
        if (tokens.includes(windowWords[j].token)) {
          matchedSec = startSec + windowWords[j].relSec;
          searchFrom = j + 1;
          break;
        }
      }
    }
    const fallbackSec = firstStart + (fallbackSpan * i) / items.length;
    const prev = stageStarts[i - 1];
    const remainingStages = items.length - 1 - i;
    const ceiling = Math.max(prev + 0.02, maxStageEnd - remainingStages * minStep);
    const raw = matchedSec ?? fallbackSec;
    const clamped = Math.min(ceiling, Math.max(prev + minStep, raw));
    stageStarts.push(Number(clamped.toFixed(3)));
  }
  return stageStarts;
}

/**
 * Pure timing resolver aligned to `whisper-1` word timestamps when available.
 */
export function resolveCardLayerTimings(params: {
  items: string[];
  startSec: number;
  endSec: number;
  words?: TranscriptSegment[];
}): Array<{ stageIndex: number; startSec: number; endSec: number }> {
  const starts = alignItemsToWordTimings({
    items: params.items,
    startSec: params.startSec,
    endSec: params.endSec,
    words: params.words,
    minStepSec: 0.35,
    holdBufferSec: 0.25,
  });
  return starts.map((s, i) => ({
    stageIndex: i,
    startSec: Number(s.toFixed(3)),
    endSec: Number((i + 1 < starts.length ? starts[i + 1] : params.endSec).toFixed(3)),
  }));
}

/**
 * Pure timing planner for multi-layer eased 2D motion graphics & FFmpeg vector wipes.
 * Clamps entrance/wipe durations and guarantees monotonic `stageStartSecs` with a `>= 0.50 s`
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
      ? Math.max(0.06, Math.min(0.40, durationSec * 0.25))
      : Math.min(0.42, Math.max(0.14, durationSec * 0.20))
    ).toFixed(3),
  );
  const accentWipeSec = Number(Math.min(0.42, Math.max(0.12, durationSec * 0.24)).toFixed(3));
  const holdBufferSec = durationSec >= 1.0 ? 0.50 : Number(Math.min(0.25, durationSec * 0.2).toFixed(3));
  const items = extractCardStageKeywords(params.card);
  if (items.length === 0) {
    return {
      entranceSec,
      accentWipeSec,
      stageStartSecs: [],
      calloutStartSec: Number(Math.min(durationSec * 0.5, entranceSec + accentWipeSec).toFixed(3)),
      holdBufferSec,
      durationSec,
    };
  }

  let firstStageRel = entranceSec;
  if (params.card.kind === 'place-date-lower-third') {
    firstStageRel = Math.min(Math.max(entranceSec * 0.8, 0.22), Math.max(0.10, durationSec * 0.35));
  } else if (params.card.kind === 'chapter-slate') {
    firstStageRel = Math.min(entranceSec + 0.16, Math.max(0.12, durationSec - holdBufferSec));
  } else if (params.card.kind === 'quote-highlight') {
    firstStageRel = Math.min(entranceSec * 0.55, 0.22);
  }

  const maxStageEnd = Math.max(firstStageRel, durationSec - holdBufferSec);
  const availableSpan = Math.max(0.05, maxStageEnd - firstStageRel);
  const minStep = Math.min(0.18, availableSpan / Math.max(1, items.length));
  const fallbackEnd = Math.max(firstStageRel, durationSec - Math.max(holdBufferSec, 0.60));

  const absStarts = alignItemsToWordTimings({
    items,
    startSec: sceneStartSec,
    endSec: sceneStartSec + durationSec,
    words: params.wordTimestamps,
    minStepSec: minStep,
    holdBufferSec,
    fallbackEndSec: sceneStartSec + fallbackEnd,
    firstStartSec: sceneStartSec + firstStageRel,
  });
  const stageStartSecs = absStarts.map((s) => Number(Math.max(0, s - sceneStartSec).toFixed(3)));

  let calloutIdx = stageStartSecs.length - 1;
  if (params.card.kind === 'stat-chart') {
    const hiIdx = params.card.items.findIndex((it) => it.highlight);
    calloutIdx = hiIdx >= 0 ? hiIdx : 0;
  }
  const baseCallout = (stageStartSecs[calloutIdx] ?? entranceSec) + 0.14;
  const calloutStartSec = Number(
    Math.min(Math.max(0.12, baseCallout), Math.max(0.12, durationSec - 0.35)).toFixed(3),
  );

  return {
    entranceSec,
    accentWipeSec,
    stageStartSecs,
    calloutStartSec,
    holdBufferSec,
    durationSec,
  };
}

function normalizeHexBg(hex?: string): string {
  const clean = (hex ?? '#0E1117').trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(clean) ? clean.toUpperCase() : '0E1117';
}

function appendWipeOverlay(params: {
  chains: string[];
  prevLabel: string;
  layerInputIndex: number;
  tag: string;
  direction: 'wiperight' | 'wipedown';
  offsetSec: number;
  wipeDurSec: number;
  durSec: number;
  width: number;
  height: number;
  fps: number;
  exitOutSec?: number;
  outLabel: string;
}): string {
  const { chains, prevLabel, layerInputIndex, tag, direction, durSec, width, height, fps, exitOutSec, outLabel } = params;
  const frameDur = 1 / fps;
  const safeOffset = Math.max(0, Math.min(params.offsetSec, Math.max(0, durSec - 3 * frameDur)));
  const maxWipe = Math.max(2 * frameDur, durSec - safeOffset - frameDur);
  const safeWipe = Math.min(Math.max(2 * frameDur, params.wipeDurSec), maxWipe);

  if (durSec < 0.25 || safeWipe < 2 * frameDur) {
    // Graceful ultra-short fallback to crisp alpha fade
    const fadeDur = Math.min(0.12, Math.max(0.04, (durSec - safeOffset) * 0.45));
    const exitChain = exitOutSec !== undefined ? `,fade=t=out:st=${exitOutSec.toFixed(3)}:d=0.220:alpha=1` : '';
    chains.push(
      `[${layerInputIndex}:v]fps=${fps},scale=${width}:${height},trim=duration=${durSec.toFixed(3)},setpts=PTS-STARTPTS,format=rgba,fade=t=in:st=${safeOffset.toFixed(3)}:d=${fadeDur.toFixed(3)}:alpha=1${exitChain}[${tag}_in]`,
    );
    chains.push(`[${prevLabel}][${tag}_in]overlay=0:0:enable='gte(t,${safeOffset.toFixed(3)})'[${outLabel}]`);
    return outLabel;
  }

  const blankDur = Math.min(durSec, safeOffset + safeWipe + frameDur * 2);
  const layerDur = Math.max(frameDur * 3, durSec - safeOffset);
  chains.push(
    `color=c=0x000000@0.0:s=${width}x${height}:r=${fps}:d=${blankDur.toFixed(3)},format=rgba[${tag}_blank]`,
  );
  const exitChain =
    exitOutSec !== undefined && exitOutSec > safeOffset + safeWipe
      ? `,fade=t=out:st=${Math.max(0.04, exitOutSec - safeOffset).toFixed(3)}:d=0.220:alpha=1`
      : '';
  chains.push(
    `[${layerInputIndex}:v]fps=${fps},scale=${width}:${height},trim=duration=${layerDur.toFixed(3)},setpts=PTS-STARTPTS,format=rgba${exitChain}[${tag}_src]`,
  );
  chains.push(
    `[${tag}_blank][${tag}_src]xfade=transition=${direction}:duration=${safeWipe.toFixed(3)}:offset=${safeOffset.toFixed(3)}[${tag}_wiped]`,
  );
  chains.push(`[${prevLabel}][${tag}_wiped]overlay=0:0[${outLabel}]`);
  return outLabel;
}

/**
 * Builds a video-only FFmpeg filtergraph implementing real vector-like 2D animation:
 * 1. Directional backdrop treatment (`over-still` dim/vignette vs resolved-palette `standalone` `drawbox`).
 * 2. Bold cubic-eased directional `chromePath` entrance (`110–140px`).
 * 3. Vector rule/accent wipes via FFmpeg `xfade=transition=wiperight|wipedown`.
 * 4. Kind-specific progressive stage animation (growing stat bars via `wiperight`, quote ink
 *    highlight sweeps, opposing split/prompt panel slides, progressive timeline/map-route drawing,
 *    and kinetic peak stat callout badges), plus optional `postFadeFilter` applied *after* overlays.
 */
export function buildMotionOverlayFilterGraph(params: {
  baseLabel: string;
  chromeInputIndex: number;
  stageInputStartIndex: number;
  stageStartSecs: number[];
  entranceSec: number;
  accentWipeSec?: number;
  accentInputIndex?: number;
  calloutInputIndex?: number;
  calloutStartSec?: number;
  compositeMode: CardCompositeMode;
  cardKind?: EditorialCardKind;
  format?: CardFormat;
  width?: number;
  height?: number;
  fps?: number;
  paletteBg?: string;
  postFadeFilter?: string;
  outLabel: string;
  durationSec?: number;
}): string {
  const chains: string[] = [];
  const fps = params.fps ?? 30;
  const width = params.width ?? 1920;
  const height = params.height ?? 1080;
  const durSec = Math.max(0.25, params.durationSec ?? 4.0);
  const bgHex = normalizeHexBg(params.paletteBg);
  const hasPostFade = Boolean(params.postFadeFilter?.trim());
  const finalLabel = hasPostFade ? 'pre_post_fade' : params.outLabel;
  let base = params.baseLabel;

  if (params.compositeMode === 'over-still') {
    if (params.cardKind === 'place-date-lower-third') {
      chains.push(`[${base}]eq=brightness=-0.03:saturation=0.96[bg_dim]`);
    } else {
      chains.push(`[${base}]eq=brightness=-0.10:saturation=0.85,vignette=PI/5[bg_dim]`);
    }
    base = 'bg_dim';
  } else {
    chains.push(`[${base}]drawbox=color=0x${bgHex}:t=fill[bg_solid]`);
    base = 'bg_solid';
  }

  const hasMoreAfterChrome =
    params.accentInputIndex !== undefined ||
    params.stageStartSecs.length > 0 ||
    params.calloutInputIndex !== undefined;
  const d = Math.max(0.08, Math.min(durSec * 0.45, params.entranceSec)).toFixed(3);
  const exitOutSec =
    params.cardKind === 'place-date-lower-third' && durSec >= 1.6
      ? Number((durSec - 0.24).toFixed(3))
      : undefined;
  const exitFilter = exitOutSec !== undefined ? `,fade=t=out:st=${exitOutSec.toFixed(3)}:d=0.220:alpha=1` : '';
  const chromeOut = hasMoreAfterChrome ? 'with_chrome' : finalLabel;

  chains.push(
    `[${params.chromeInputIndex}:v]fps=${fps},scale=${width}:${height},trim=duration=${durSec.toFixed(3)},setpts=PTS-STARTPTS,format=rgba,fade=t=in:st=0:d=${d}:alpha=1${exitFilter}[chrome_in]`,
  );

  if (params.cardKind === 'place-date-lower-third') {
    chains.push(
      `[${base}][chrome_in]overlay=x='if(lt(t,${d}),-140*pow(1-t/${d},3),0)':y=0[${chromeOut}]`,
    );
  } else {
    const slidePx = params.cardKind === 'chapter-slate' ? 130 : 110;
    chains.push(
      `[${base}][chrome_in]overlay=x=0:y='if(lt(t,${d}),${slidePx}*pow(1-t/${d},3),0)'[${chromeOut}]`,
    );
  }

  let prev = chromeOut;

  // Optional accent rule wipe (bar-header rule, split center divider, slate rule, lower-third bar, quote stripe)
  if (params.accentInputIndex !== undefined) {
    const hasAfterAccent = params.stageStartSecs.length > 0 || params.calloutInputIndex !== undefined;
    const nextLabel = hasAfterAccent ? 'with_accent' : finalLabel;
    const isVerticalAccent =
      params.cardKind === 'place-date-lower-third' ||
      params.cardKind === 'quote-highlight' ||
      (params.cardKind === 'split-compare' && (params.format ?? (width > height ? 'long' : 'short')) === 'long');
    const accentStart = Math.max(0.04, Math.min(durSec * 0.25, params.entranceSec * 0.55));
    const accentWipeDur = params.accentWipeSec ?? 0.32;
    prev = appendWipeOverlay({
      chains,
      prevLabel: prev,
      layerInputIndex: params.accentInputIndex,
      tag: 'acc',
      direction: isVerticalAccent ? 'wipedown' : 'wiperight',
      offsetSec: accentStart,
      wipeDurSec: accentWipeDur,
      durSec,
      width,
      height,
      fps,
      exitOutSec,
      outLabel: nextLabel,
    });
  }

  const isHorizontalLayout = (params.format ?? (width >= height ? 'long' : 'short')) === 'long';
  params.stageStartSecs.forEach((stSec, idx) => {
    const inputIdx = params.stageInputStartIndex + idx;
    const st = Math.max(0, stSec);
    const hasAfterStage = idx < params.stageStartSecs.length - 1 || params.calloutInputIndex !== undefined;
    const next = hasAfterStage ? `mst${idx}` : finalLabel;
    const wipeDur = params.accentWipeSec ?? 0.40;

    // Select genuine 2D animation per card kind and stage index:
    const useRightWipe =
      params.cardKind === 'stat-chart' ||
      params.cardKind === 'place-date-lower-third' ||
      (params.cardKind === 'quote-highlight' && idx === 1) ||
      (params.cardKind === 'map-route' && idx > 0) ||
      (params.cardKind === 'timeline' && idx > 0 && isHorizontalLayout);
    const useDownWipe = params.cardKind === 'timeline' && idx > 0 && !isHorizontalLayout;

    if (useRightWipe || useDownWipe) {
      prev = appendWipeOverlay({
        chains,
        prevLabel: prev,
        layerInputIndex: inputIdx,
        tag: `st${idx}`,
        direction: useDownWipe ? 'wipedown' : 'wiperight',
        offsetSec: st,
        wipeDurSec: params.cardKind === 'stat-chart' ? Math.max(0.32, wipeDur) : wipeDur,
        durSec,
        width,
        height,
        fps,
        exitOutSec,
        outLabel: next,
      });
      return;
    }

    // Opposing X/Y slides or smooth vertical float-in for panel reveals and node 0 entrances
    const stStr = st.toFixed(3);
    const slideDur = Math.min(0.32, Math.max(0.08, (durSec - st) * 0.45));
    const slideDurStr = slideDur.toFixed(3);
    const fadeDurStr = Math.min(0.18, Math.max(0.04, (durSec - st) * 0.40)).toFixed(3);
    const stEndStr = (st + slideDur).toFixed(3);
    chains.push(
      `[${inputIdx}:v]fps=${fps},scale=${width}:${height},trim=duration=${durSec.toFixed(3)},setpts=PTS-STARTPTS,format=rgba,fade=t=in:st=${stStr}:d=${fadeDurStr}:alpha=1${exitFilter}[st${idx}_in]`,
    );

    if (params.cardKind === 'split-compare' || params.cardKind === 'prompt-output') {
      const sign = idx === 0 ? '-' : '';
      if (isHorizontalLayout) {
        chains.push(
          `[${prev}][st${idx}_in]overlay=x='if(lt(t,${stEndStr}),${sign}140*pow(1-max(0,(t-${stStr})/${slideDurStr}),3),0)':y=0:enable='gte(t,${stStr})'[${next}]`,
        );
      } else {
        chains.push(
          `[${prev}][st${idx}_in]overlay=x=0:y='if(lt(t,${stEndStr}),${sign}85*pow(1-max(0,(t-${stStr})/${slideDurStr}),3),0)':enable='gte(t,${stStr})'[${next}]`,
        );
      }
    } else if (params.cardKind === 'map-route' && idx === 0) {
      chains.push(
        `[${prev}][st${idx}_in]overlay=x=0:y='if(lt(t,${stEndStr}),-28*pow(1-max(0,(t-${stStr})/${slideDurStr}),3),0)':enable='gte(t,${stStr})'[${next}]`,
      );
    } else {
      chains.push(
        `[${prev}][st${idx}_in]overlay=x=0:y='if(lt(t,${stEndStr}),42*pow(1-max(0,(t-${stStr})/${slideDurStr}),3),0)':enable='gte(t,${stStr})'[${next}]`,
      );
    }
    prev = next;
  });

  if (params.calloutInputIndex !== undefined) {
    const cStart = Math.max(0.10, params.calloutStartSec ?? (params.stageStartSecs[0] ?? params.entranceSec) + 0.14);
    const cStartClamped = Math.min(cStart, Math.max(0.08, durSec - 0.12));
    const cStr = cStartClamped.toFixed(3);
    const cSlideDur = Math.min(0.28, Math.max(0.06, (durSec - cStartClamped) * 0.45));
    const cEndStr = (cStartClamped + cSlideDur).toFixed(3);
    const cFadeStr = Math.min(0.18, Math.max(0.04, (durSec - cStartClamped) * 0.40)).toFixed(3);
    chains.push(
      `[${params.calloutInputIndex}:v]fps=${fps},scale=${width}:${height},trim=duration=${durSec.toFixed(3)},setpts=PTS-STARTPTS,format=rgba,fade=t=in:st=${cStr}:d=${cFadeStr}:alpha=1${exitFilter}[callout_in]`,
    );
    chains.push(
      `[${prev}][callout_in]overlay=x=0:y='if(lt(t,${cEndStr}),32*pow(1-max(0,(t-${cStr})/${cSlideDur.toFixed(3)}),3),0)':enable='gte(t,${cStr})'[${finalLabel}]`,
    );
  }

  if (hasPostFade && params.postFadeFilter) {
    chains.push(`[${finalLabel}]${params.postFadeFilter.trim()}[${params.outLabel}]`);
  }

  return chains.join(';');
}

/**
 * Collects ordered FFmpeg input arguments (`-framerate ... -loop 1 -t ... -i ...`) and
 * builds the matching multi-layer filtergraph for `MotionCardLayers` so callers never duplicate
 * optional `accentPath` / `calloutPath` input-index arithmetic.
 */
export function buildMotionCardSceneSpec(params: {
  layers: MotionCardLayers;
  timeline: MotionCardTimeline;
  baseLabel: string;
  startInputIndex?: number;
  fps?: number;
  durationSec: number;
  postFadeFilter?: string;
  outLabel: string;
}): { inputFiles: string[]; inputArgs: string[]; filterGraph: string } {
  const { layers, timeline } = params;
  const startIdx = params.startInputIndex ?? 1;
  const fps = params.fps ?? 30;
  const dur = Math.max(0.25, params.durationSec);
  const loopDurArg = dur.toFixed(3);

  let nextIdx = startIdx;
  const inputFiles: string[] = [];

  const chromeInputIndex = nextIdx++;
  inputFiles.push(layers.chromePath);

  let accentInputIndex: number | undefined;
  if (layers.accentPath) {
    accentInputIndex = nextIdx++;
    inputFiles.push(layers.accentPath);
  }

  let calloutInputIndex: number | undefined;
  if (layers.calloutPath) {
    calloutInputIndex = nextIdx++;
    inputFiles.push(layers.calloutPath);
  }

  const stageInputStartIndex = nextIdx;
  inputFiles.push(...layers.stagePaths);

  const inputArgs = inputFiles.flatMap((filePath) => [
    '-framerate',
    String(fps),
    '-loop',
    '1',
    '-t',
    loopDurArg,
    '-i',
    filePath,
  ]);

  const filterGraph = buildMotionOverlayFilterGraph({
    baseLabel: params.baseLabel,
    chromeInputIndex,
    accentInputIndex,
    calloutInputIndex,
    stageInputStartIndex,
    stageStartSecs: timeline.stageStartSecs,
    entranceSec: timeline.entranceSec,
    accentWipeSec: timeline.accentWipeSec,
    calloutStartSec: timeline.calloutStartSec,
    compositeMode: layers.compositeMode,
    cardKind: layers.cardKind,
    format: layers.format,
    width: layers.width,
    height: layers.height,
    fps,
    paletteBg: layers.paletteBg,
    postFadeFilter: params.postFadeFilter,
    outLabel: params.outLabel,
    durationSec: dur,
  });

  return { inputFiles, inputArgs, filterGraph };
}
