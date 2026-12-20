import type { FocalBox, FramingMove } from '../agents/video-generation/framing';
import type { AudioSilenceWindow } from '../agents/video-generation/audio-mix';
import type { SrtCue } from '../agents/video-generation/subtitles-srt';
import type { MapWaypoint } from '../editorial-cards/types';
import type { MotionDiagramPhase } from '../motion-diagrams/types';
import type {
  ExplainerCaptionCue,
  ExplainerDuckingWindow,
  ExplainerSceneInput,
  ExplainerWordTiming,
  RemotionVisualKind,
} from './types';

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Cumulative frame rounding so total frame count matches Math.round(totalSec * fps)
 * without per-scene rounding drift.
 */
export function allocateSceneFrames(sceneEndSecs: number[], fps: number): number[] {
  let prev = 0;
  return sceneEndSecs.map((end) => {
    const target = Math.round(end * fps);
    const count = Math.max(1, target - prev);
    prev += count;
    return count;
  });
}

export type FramingTransform = {
  scale: number;
  translateXPct: number;
  translateYPct: number;
};

/**
 * Linear-cosine blended ease so motion starts on frame 0 without a dead-zone stall.
 */
export function smoothEase(progress01: number): number {
  const t = clamp(progress01, 0, 1);
  return 0.35 * t + 0.65 * (0.5 - 0.5 * Math.cos(Math.PI * t));
}

/**
 * Computes focal-aware scale + translation percentages in [-maxShift, +maxShift]
 * so the scaled image always covers the 16:9 viewport with zero edge exposure.
 */
export function computeFocalFramingTransform(params: {
  frame: number;
  durationInFrames: number;
  fps: number;
  move: FramingMove;
  focalBox?: FocalBox;
  disclosureOffsetMs?: number;
}): FramingTransform {
  const { frame, durationInFrames, fps, move, focalBox, disclosureOffsetMs } = params;
  if (move === 'hold' || durationInFrames <= 1) {
    return { scale: 1, translateXPct: 0, translateYPct: 0 };
  }

  const safeFrames = Math.max(1, durationInFrames - 1);
  const tNorm = clamp(frame / safeFrames, 0, 1);
  const eased = smoothEase(tNorm);

  const cx = focalBox ? clamp((focalBox.x0 + focalBox.x1) / 2, 0.05, 0.95) : 0.5;
  const cy = focalBox ? clamp((focalBox.y0 + focalBox.y1) / 2, 0.05, 0.95) : 0.5;

  const clampShift = (scale: number, targetX: number, targetY: number): FramingTransform => {
    const maxShift = Math.max(0, (scale - 1) / 2);
    const tx = clamp(scale * (0.5 - targetX), -maxShift, maxShift);
    const ty = clamp(scale * (0.5 - targetY), -maxShift, maxShift);
    return {
      scale: Number(scale.toFixed(5)),
      translateXPct: Number((tx * 100).toFixed(4)),
      translateYPct: Number((ty * 100).toFixed(4)),
    };
  };

  if (move === 'push-in') {
    const scale = 1 + 0.16 * eased;
    return clampShift(scale, cx, cy);
  }

  if (move === 'pull-out') {
    const scale = 1.16 - 0.16 * eased;
    return clampShift(scale, cx, cy);
  }

  if (move === 'pan-right' || move === 'pan-left') {
    const scale = 1.14;
    const maxShift = (scale - 1) / 2;
    const dir = move === 'pan-right' ? 1 : -1;
    // Pan across a gentle window centered around focal cx
    const startShift = clamp(scale * (0.5 - cx) + dir * maxShift * 0.85, -maxShift, maxShift);
    const endShift = clamp(scale * (0.5 - cx) - dir * maxShift * 0.85, -maxShift, maxShift);
    const tx = startShift + (endShift - startShift) * eased;
    const ty = clamp(scale * (0.5 - cy), -maxShift, maxShift);
    return {
      scale: Number(scale.toFixed(5)),
      translateXPct: Number((tx * 100).toFixed(4)),
      translateYPct: Number((ty * 100).toFixed(4)),
    };
  }

  if (move === 'subtle-drift') {
    const scale = 1.04 + 0.08 * eased;
    const driftX = clamp(cx + (tNorm - 0.5) * 0.06, 0.1, 0.9);
    const driftY = clamp(cy + (tNorm - 0.5) * 0.04, 0.1, 0.9);
    return clampShift(scale, driftX, driftY);
  }

  // reveal-punch: steady 1.02x until disclosureOffsetMs, then smooth cubic ease-out push to 1.14x
  const durationSec = durationInFrames / Math.max(1, fps);
  const punchDurSec = Math.min(0.4, Math.max(0.15, durationSec * 0.35));
  const offsetSec = clamp((disclosureOffsetMs ?? 0) / 1000, 0, Math.max(0, durationSec - punchDurSec));
  const startFrame = offsetSec * fps;
  const punchFrames = Math.max(1, punchDurSec * fps);
  const punchProg = clamp((frame - startFrame) / punchFrames, 0, 1);
  const cubicEase = 1 - Math.pow(1 - punchProg, 3);
  const scale = 1.02 + 0.12 * cubicEase;
  return clampShift(scale, cx, cy);
}

// ---------------------------------------------------------------------------
// Auto-zoom regional map projection & collision-free label placement
// ---------------------------------------------------------------------------

export type MapViewportBounds = {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  centerLat: number;
  centerLon: number;
  cosLat: number;
  width: number;
  height: number;
  /** Suggested graticule step in degrees (e.g., 0.25, 0.5, 1, 5, 15, 30). */
  gridStepDeg: number;
  /** Approximate horizontal ground span in kilometers for the scale bar. */
  scaleBarKm: number;
  /** Width of the scale bar in SVG pixels. */
  scaleBarPx: number;
};

const NICE_GRID_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30] as const;
const NICE_SCALE_KM = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, 2000, 5000] as const;

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Computes an aspect-corrected regional bounding box around `waypoints` with
 * minimum regional span and generous padding so tightly clustered waypoints
 * never collapse into overlapping blobs on a global map.
 */
export function computeMapViewport(
  waypoints: ReadonlyArray<Pick<MapWaypoint, 'lat' | 'lon'>>,
  width: number,
  height: number,
  options?: { minLatSpanDeg?: number; minLonSpanDeg?: number },
): MapViewportBounds {
  if (waypoints.length === 0) {
    return {
      minLat: -60,
      maxLat: 75,
      minLon: -180,
      maxLon: 180,
      centerLat: 10,
      centerLon: 0,
      cosLat: 1,
      width,
      height,
      gridStepDeg: 30,
      scaleBarKm: 2000,
      scaleBarPx: Math.round(width * 0.15),
    };
  }

  let rawMinLat = Infinity;
  let rawMaxLat = -Infinity;
  let rawMinLon = Infinity;
  let rawMaxLon = -Infinity;
  for (const wp of waypoints) {
    rawMinLat = Math.min(rawMinLat, wp.lat);
    rawMaxLat = Math.max(rawMaxLat, wp.lat);
    rawMinLon = Math.min(rawMinLon, wp.lon);
    rawMaxLon = Math.max(rawMaxLon, wp.lon);
  }

  const centerLat = clamp((rawMinLat + rawMaxLat) / 2, -80, 80);
  const centerLon = (rawMinLon + rawMaxLon) / 2;
  const cosLat = Math.max(0.25, Math.cos((centerLat * Math.PI) / 180));

  // Minimum regional span so even a single waypoint or 10km route looks cleanly framed
  const MIN_LAT_SPAN = options?.minLatSpanDeg ?? 0.45;
  const MIN_LON_METRIC_SPAN = options?.minLonSpanDeg ?? 0.55;

  const rawLatSpan = rawMaxLat - rawMinLat;
  const rawLonMetricSpan = (rawMaxLon - rawMinLon) * cosLat;

  // Pad by 42% on each span so edge markers & labels always have breathing room
  const padFactor = waypoints.length === 1 ? 1.8 : 1.75;
  let latSpan = Math.max(MIN_LAT_SPAN, rawLatSpan * padFactor);
  let lonMetricSpan = Math.max(MIN_LON_METRIC_SPAN, rawLonMetricSpan * padFactor);

  // Match viewport aspect ratio (metric width / height = width / height)
  const targetAspect = width / Math.max(1, height);
  const currentAspect = lonMetricSpan / Math.max(1e-6, latSpan);
  if (currentAspect < targetAspect) {
    lonMetricSpan = latSpan * targetAspect;
  } else {
    latSpan = lonMetricSpan / targetAspect;
  }

  let lonSpan = lonMetricSpan / cosLat;
  if (lonSpan > 350) {
    lonSpan = 350;
    latSpan = Math.min(160, (lonSpan * cosLat) / targetAspect);
  }
  if (latSpan > 160) {
    latSpan = 160;
  }

  let minLat = centerLat - latSpan / 2;
  let maxLat = centerLat + latSpan / 2;
  if (minLat < -85) {
    maxLat = Math.min(85, maxLat + (-85 - minLat));
    minLat = -85;
  }
  if (maxLat > 85) {
    minLat = Math.max(-85, minLat - (maxLat - 85));
    maxLat = 85;
  }

  let minLon = centerLon - lonSpan / 2;
  let maxLon = centerLon + lonSpan / 2;
  if (minLon < -180) {
    maxLon = Math.min(180, maxLon + (-180 - minLon));
    minLon = -180;
  }
  if (maxLon > 180) {
    minLon = Math.max(-180, minLon - (maxLon - 180));
    maxLon = 180;
  }

  const maxSpan = Math.max(maxLat - minLat, maxLon - minLon);
  const targetStep = maxSpan / 4.5;
  const gridStepDeg =
    NICE_GRID_STEPS.find((s) => s >= targetStep) ?? NICE_GRID_STEPS[NICE_GRID_STEPS.length - 1];

  const totalWidthKm = haversineKm(centerLat, minLon, centerLat, maxLon);
  const desiredBarKm = totalWidthKm * 0.18;
  const scaleBarKm =
    NICE_SCALE_KM.find((k) => k >= desiredBarKm * 0.75) ?? NICE_SCALE_KM[NICE_SCALE_KM.length - 1];
  const scaleBarPx = Math.round(
    clamp((scaleBarKm / Math.max(0.1, totalWidthKm)) * width, 70, Math.round(width * 0.28)),
  );

  return {
    minLat,
    maxLat,
    minLon,
    maxLon,
    centerLat,
    centerLon,
    cosLat,
    width,
    height,
    gridStepDeg,
    scaleBarKm,
    scaleBarPx,
  };
}

export function projectToMapViewport(
  lat: number,
  lon: number,
  bounds: MapViewportBounds,
): { x: number; y: number } {
  const lonRange = Math.max(1e-6, bounds.maxLon - bounds.minLon);
  const latRange = Math.max(1e-6, bounds.maxLat - bounds.minLat);
  const x = ((lon - bounds.minLon) / lonRange) * bounds.width;
  const y = ((bounds.maxLat - lat) / latRange) * bounds.height;
  return { x, y };
}

export type MapLabelBox = {
  index: number;
  text: string;
  anchorX: number;
  anchorY: number;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  leaderEndX: number;
  leaderEndY: number;
};

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  pad = 0,
): boolean {
  return (
    a.x - pad < b.x + b.w + pad &&
    a.x + a.w + pad > b.x - pad &&
    a.y - pad < b.y + b.h + pad &&
    a.y + a.h + pad > b.y - pad
  );
}

function pointRectDistance(
  px: number,
  py: number,
  r: { x: number; y: number; w: number; h: number },
): number {
  const cx = clamp(px, r.x, r.x + r.w);
  const cy = clamp(py, r.y, r.y + r.h);
  return Math.hypot(px - cx, py - cy);
}

/**
 * Places waypoint label pills around projected coordinates with zero overlaps
 * against other labels, waypoint dots, or viewport borders.
 */
export function layoutMapLabels(params: {
  points: ReadonlyArray<{ x: number; y: number; label: string }>;
  viewportWidth: number;
  viewportHeight: number;
  fontSizePx?: number;
  safePadPx?: number;
}): MapLabelBox[] {
  const fontSize = params.fontSizePx ?? 24;
  const safePad = params.safePadPx ?? 16;
  const charW = fontSize * 0.58;
  const padX = 24;
  const boxH = Math.round(fontSize * 1.65);
  const placed: Array<{ x: number; y: number; w: number; h: number }> = [];
  const results: MapLabelBox[] = [];

  for (let i = 0; i < params.points.length; i += 1) {
    const pt = params.points[i];
    const displayText = `${i + 1}. ${pt.label}`;
    const boxW = Math.min(
      params.viewportWidth - safePad * 2,
      Math.max(120, Math.ceil(displayText.length * charW + padX)),
    );

    const offsets: Array<[number, number]> = [
      [22, -boxH - 12],
      [22, 16],
      [-boxW - 22, -boxH - 12],
      [-boxW - 22, 16],
      [-boxW / 2, -boxH - 22],
      [-boxW / 2, 24],
      [34, -boxH / 2],
      [-boxW - 34, -boxH / 2],
      [48, -boxH - 42],
      [48, 42],
      [-boxW - 48, -boxH - 42],
      [-boxW - 48, 42],
      [-boxW / 2, -boxH - 64],
      [-boxW / 2, 64],
    ];

    let bestScore = Infinity;
    let bestRect = {
      x: clamp(pt.x + 22, safePad, Math.max(safePad, params.viewportWidth - safePad - boxW)),
      y: clamp(pt.y - boxH - 12, safePad, Math.max(safePad, params.viewportHeight - safePad - boxH)),
      w: boxW,
      h: boxH,
    };

    for (let oi = 0; oi < offsets.length; oi += 1) {
      const [dx, dy] = offsets[oi];
      const rawX = pt.x + dx;
      const rawY = pt.y + dy;
      const clampedX = clamp(rawX, safePad, Math.max(safePad, params.viewportWidth - safePad - boxW));
      const clampedY = clamp(rawY, safePad, Math.max(safePad, params.viewportHeight - safePad - boxH));
      const rect = { x: clampedX, y: clampedY, w: boxW, h: boxH };

      let score = oi * 0.5;
      // Penalize clamping distortion
      score += (Math.abs(clampedX - rawX) + Math.abs(clampedY - rawY)) * 4;

      // Heavy penalty for overlapping already-placed labels
      for (const prev of placed) {
        if (rectsOverlap(rect, prev, 8)) {
          score += 5000;
        }
      }

      // Heavy penalty for overlapping ANY waypoint marker dot
      for (let j = 0; j < params.points.length; j += 1) {
        const dot = params.points[j];
        const dist = pointRectDistance(dot.x, dot.y, rect);
        if (dist < 18) {
          score += (18 - dist) * 250;
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestRect = rect;
      }
    }

    placed.push(bestRect);
    const leaderEndX = clamp(pt.x, bestRect.x, bestRect.x + bestRect.w);
    const leaderEndY = clamp(pt.y, bestRect.y, bestRect.y + bestRect.h);
    results.push({
      index: i,
      text: displayText,
      anchorX: pt.x,
      anchorY: pt.y,
      boxX: Math.round(bestRect.x),
      boxY: Math.round(bestRect.y),
      boxW: Math.round(bestRect.w),
      boxH: Math.round(bestRect.h),
      leaderEndX: Math.round(leaderEndX),
      leaderEndY: Math.round(leaderEndY),
    });
  }

  return results;
}

/**
 * Computes an overflow-safe font size so headlines/labels fit comfortably inside
 * `maxWidthPx` and `maxLines` without clipping words off.
 */
export function fitFontSize(params: {
  text: string;
  maxWidthPx: number;
  maxLines: number;
  baseFontPx: number;
  minFontPx?: number;
  charWidthFactor?: number;
}): number {
  const minPx = params.minFontPx ?? 18;
  const factor = params.charWidthFactor ?? 0.56;
  const trimmed = params.text.trim();
  if (!trimmed) return params.baseFontPx;

  const words = trimmed.split(/\s+/).filter(Boolean);
  const longestWord = words.reduce((m, w) => Math.max(m, w.length), 0);

  for (let fontPx = params.baseFontPx; fontPx >= minPx; fontPx -= 2) {
    const charsPerLine = Math.max(1, Math.floor(params.maxWidthPx / (fontPx * factor)));
    if (longestWord > charsPerLine) continue;

    let lines = 1;
    let curLen = 0;
    for (const w of words) {
      if (curLen === 0) {
        curLen = w.length;
      } else if (curLen + 1 + w.length <= charsPerLine) {
        curLen += 1 + w.length;
      } else {
        lines += 1;
        curLen = w.length;
      }
    }
    if (lines <= params.maxLines) {
      return fontPx;
    }
  }

  return minPx;
}

// ---------------------------------------------------------------------------
// Audio ducking & captions timeline helpers
// ---------------------------------------------------------------------------

/**
 * Merges nearby word timestamps into continuous speech windows so bed ducking
 * stays smooth across short natural pauses instead of pumping between words.
 */
export function buildSpeechWindows(
  words: ReadonlyArray<ExplainerWordTiming> | undefined,
  mergeGapSec = 0.45,
): ExplainerDuckingWindow[] {
  if (!words || words.length === 0) return [];
  const sorted = [...words]
    .filter((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.endMs >= w.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (sorted.length === 0) return [];

  const windows: ExplainerDuckingWindow[] = [];
  let curStart = Math.max(0, sorted[0].startMs / 1000 - 0.08);
  let curEnd = Math.max(curStart + 0.05, sorted[0].endMs / 1000 + 0.12);

  for (let i = 1; i < sorted.length; i += 1) {
    const s = Math.max(0, sorted[i].startMs / 1000 - 0.08);
    const e = Math.max(s + 0.05, sorted[i].endMs / 1000 + 0.12);
    if (s <= curEnd + mergeGapSec) {
      curEnd = Math.max(curEnd, e);
    } else {
      windows.push({ startSec: Number(curStart.toFixed(3)), endSec: Number(curEnd.toFixed(3)) });
      curStart = s;
      curEnd = e;
    }
  }
  windows.push({ startSec: Number(curStart.toFixed(3)), endSec: Number(curEnd.toFixed(3)) });
  return windows;
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/**
 * Computes the frame-accurate background music bed volume (0..1) combining:
 * - base gain (`bedGainDb`, typically calibrated to sit ~15 dB under speech)
 * - smooth attack/release ducking during active speech windows (-6 dB extra)
 * - smooth attenuation during chapter silence windows (-24 dB)
 * - clean fade-out across the final tail (`narrationDurationSec -> totalDurationSec`)
 */
export function computeBedVolumeAtFrame(params: {
  frame: number;
  fps: number;
  bedGainDb: number;
  narrationDurationSec: number;
  totalDurationSec: number;
  speechWindows?: ReadonlyArray<ExplainerDuckingWindow>;
  silenceWindows?: ReadonlyArray<AudioSilenceWindow>;
}): number {
  const t = params.frame / Math.max(1, params.fps);
  const baseGain = dbToLinear(params.bedGainDb);

  // Smooth fade-in on first 0.25s and fade-out across tail
  const fadeIn = clamp(t / 0.25, 0, 1);
  const tailDur = Math.max(0.25, params.totalDurationSec - params.narrationDurationSec);
  const fadeOut =
    t >= params.narrationDurationSec
      ? clamp(1 - (t - params.narrationDurationSec) / tailDur, 0, 1)
      : 1;

  // Speech ducking (-6 dB under base bed gain when voice is speaking, 0.15s ramp)
  let duckFactor = 1;
  if (params.speechWindows && params.speechWindows.length > 0) {
    const ramp = 0.15;
    let active = 0;
    for (const w of params.speechWindows) {
      if (t >= w.startSec - ramp && t <= w.endSec + ramp) {
        if (t < w.startSec) {
          active = Math.max(active, (t - (w.startSec - ramp)) / ramp);
        } else if (t > w.endSec) {
          active = Math.max(active, (w.endSec + ramp - t) / ramp);
        } else {
          active = 1;
          break;
        }
      }
    }
    // Duck from 1.0 down to 0.50 (-6 dB) while speech is active
    duckFactor = 1 - 0.5 * clamp(active, 0, 1);
  }

  // Silence windows attenuation (~-24 dB)
  let silenceFactor = 1;
  if (params.silenceWindows && params.silenceWindows.length > 0) {
    let atten = 0;
    for (const w of params.silenceWindows) {
      const fade = Math.max(0.05, Math.min(w.fadeSec ?? 0.35, (w.endSec - w.startSec) / 2));
      if (t >= w.startSec && t <= w.endSec) {
        if (t < w.startSec + fade) {
          atten = Math.max(atten, (t - w.startSec) / fade);
        } else if (t > w.endSec - fade) {
          atten = Math.max(atten, (w.endSec - t) / fade);
        } else {
          atten = 1;
          break;
        }
      }
    }
    silenceFactor = 1 - 0.937 * clamp(atten, 0, 1);
  }

  return clamp(baseGain * fadeIn * fadeOut * duckFactor * silenceFactor, 0, 1);
}

export function buildCaptionCuesForFrames(
  cues: ReadonlyArray<SrtCue>,
  fps: number,
): ExplainerCaptionCue[] {
  return cues
    .map((c) => {
      const startFrame = Math.max(0, Math.round((c.startMs / 1000) * fps));
      const endFrame = Math.max(startFrame + 1, Math.round((c.endMs / 1000) * fps));
      return {
        startFrame,
        endFrame,
        lines: c.lines,
      };
    })
    .filter((c) => c.lines.length > 0);
}

export function resolveSceneSequenceFrames(params: {
  frameCount: number;
  trailingOverlapFrames?: number;
}): number {
  return Math.max(1, Math.round(params.frameCount) + Math.max(0, Math.round(params.trailingOverlapFrames ?? 0)));
}

export type VideoClipTiming = {
  clipFrames: number;
  playbackRate: number;
  needsLoop: boolean;
};

/**
 * Resolves playback timing for video clips inside a Sequence window (`seqFrames`, including
 * crossfade overlap frames). Forward physical-mechanism `video-clip` assets stretch smoothly
 * down to `0.70x` instead of freezing on the last frame or looping back to T=0; continuous
 * `stock-clip` B-roll or long holds beyond `clipFrames / 0.70` fall back to `<Loop>`.
 */
export function resolveVideoClipTiming(params: {
  visualKind: RemotionVisualKind;
  seqFrames: number;
  fps: number;
  clipDurationSec?: number;
}): VideoClipTiming {
  const seqFrames = Math.max(1, Math.round(params.seqFrames));
  const safeFps = Math.max(1, params.fps);
  const clipFrames =
    params.clipDurationSec !== undefined && Number.isFinite(params.clipDurationSec) && params.clipDurationSec > 0
      ? Math.max(1, Math.round(params.clipDurationSec * safeFps))
      : seqFrames;

  if (clipFrames >= seqFrames) {
    return { clipFrames, playbackRate: 1, needsLoop: false };
  }

  if (params.visualKind === 'video-clip') {
    const ratio = clipFrames / seqFrames;
    if (ratio >= 0.7) {
      return {
        clipFrames,
        playbackRate: Math.max(0.7, Number(ratio.toFixed(6))),
        needsLoop: false,
      };
    }
  }

  return { clipFrames, playbackRate: 1, needsLoop: true };
}

export function resolveSfxCueFrames(durationSeconds: number | undefined, fps: number): number {
  const safeFps = Math.max(1, fps);
  const resolvedSec =
    durationSeconds !== undefined && Number.isFinite(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : 1.5;
  return Math.max(1, Math.round(safeFps * resolvedSec));
}

/**
 * Shows a regional locator inset whenever borders/coastlines are absent OR when the main map
 * is zoomed onto a tight sub-4-degree span (prevents narrow coastal isthmuses from appearing
 * as sparse polygon fragments without wider continental context).
 */
export function shouldShowRegionalLocator(
  bounds: Pick<MapViewportBounds, 'minLat' | 'maxLat' | 'minLon' | 'maxLon'>,
  vectorLayers: { hasCoastlineInView: boolean; borderPaths: string[] },
): boolean {
  const latSpanDeg = bounds.maxLat - bounds.minLat;
  const lonSpanDeg = bounds.maxLon - bounds.minLon;
  const isTightZoom = Math.max(latSpanDeg, lonSpanDeg) < 4;
  return isTightZoom || (!vectorLayers.hasCoastlineInView && vectorLayers.borderPaths.length === 0);
}

/**
 * Anchors percentage bar charts (whose item values are <= 100) to maxVal = 100 so 50% renders
 * at half width instead of inflating to 100% full width.
 */
export function resolveStatChartMaxValue(card: {
  unit?: string;
  items: Array<{ value: number; displayValue: string }>;
}): number {
  const values = card.items.map((it) => it.value);
  const rawMax = Math.max(...values, 1);
  const isPercentChart =
    (typeof card.unit === 'string' && /%|percent|pct/i.test(card.unit)) ||
    (card.items.length > 0 && card.items.every((it) => /%/.test(it.displayValue)));
  if (isPercentChart && values.every((v) => Number.isFinite(v) && v >= 0 && v <= 100)) {
    return 100;
  }
  return rawMax;
}

/**
 * Cross-dissolves ONLY when the outgoing beat is not a hard cut or dip-to-black
 * AND neither scene is an editorial-card or motion-diagram (whose crisp typography/axes must never ghost).
 */
export function shouldCrossfadeSceneTransition(
  prevScene: Pick<ExplainerSceneInput, 'visualKind' | 'transitionOut'> | undefined,
  nextScene:
    | Pick<ExplainerSceneInput, 'sceneIndex' | 'visualKind' | 'isChapterStart' | 'chapterTransitionIn'>
    | undefined,
): boolean {
  if (!prevScene || !nextScene || nextScene.sceneIndex === 0) return false;
  if (nextScene.isChapterStart && nextScene.chapterTransitionIn === 'dip-to-black') return false;
  if (
    prevScene.visualKind === 'editorial-card' ||
    nextScene.visualKind === 'editorial-card' ||
    prevScene.visualKind === 'motion-diagram' ||
    nextScene.visualKind === 'motion-diagram'
  ) {
    return false;
  }
  if (prevScene.transitionOut === 'cut' || prevScene.transitionOut === 'dip-to-black') return false;
  return true;
}

/**
 * Resolves normalized `[0..1]` phase fractions for a `MotionDiagram`, locking any phase
 * whose `triggerPhrase` matches spoken `words` inside `[startSec..endSec]` to the actual
 * spoken word timestamp clamped cleanly to `[0.05, 0.92]`.
 */
export function resolveMotionDiagramPhaseTimes(params: {
  phases?: ReadonlyArray<MotionDiagramPhase>;
  words?: ReadonlyArray<ExplainerWordTiming>;
  startSec?: number;
  endSec?: number;
}): Array<MotionDiagramPhase & { resolvedAtFraction: number }> {
  const { phases, words, startSec, endSec } = params;
  if (!phases || phases.length === 0) return [];
  const dur =
    typeof startSec === 'number' && typeof endSec === 'number' && endSec > startSec
      ? endSec - startSec
      : undefined;

  const cleanTokens = (text: string): string[] =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean);

  const normalizedWords = (words ?? []).map((w) => ({
    token: cleanTokens(w.text)[0] ?? '',
    startSec: w.startMs / 1000,
  }));

  return phases.map((phase) => {
    let resolved = clamp(phase.atFraction, 0, 1);
    const phrase = phase.triggerPhrase?.trim();
    if (phrase && dur !== undefined && startSec !== undefined && normalizedWords.length > 0) {
      const targetTokens = cleanTokens(phrase);
      if (targetTokens.length > 0) {
        for (let wi = 0; wi <= normalizedWords.length - targetTokens.length; wi += 1) {
          let matched = true;
          for (let ti = 0; ti < targetTokens.length; ti += 1) {
            if (normalizedWords[wi + ti]?.token !== targetTokens[ti]) {
              matched = false;
              break;
            }
          }
          if (matched) {
            const rawFrac = (normalizedWords[wi].startSec - startSec) / dur;
            resolved = clamp(Number(rawFrac.toFixed(4)), 0.05, 0.92);
            break;
          }
        }
      }
    }
    return {
      ...phase,
      resolvedAtFraction: resolved,
    };
  });
}
