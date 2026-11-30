// Sprint 7 Task 1 (R1) — Pure, beat-driven variable shot pacing.
// Replaces fixed-interval slideshow timing (2.5 s / 5.0 s) with intent-weighted
// durations bounded by safe dwell floors and ceilings, summing deterministically
// to the exact target audio/chapter duration.

export const PACING_INTENTS = [
  'hook-fast',
  'escalation',
  'standard',
  'explanatory-hold',
  'reveal-hold',
] as const;

export type PacingIntent = (typeof PACING_INTENTS)[number];

export type ScenePacingInput = {
  pacingIntent?: PacingIntent;
  wordCount?: number;
  /** Minimum readability duration in seconds (e.g., editorial-card or clue/reveal dwell). */
  minReadableSeconds?: number;
  /** Critical scenes (clue, reveal, overlay, editorial-card) should not be compressed below hold bounds. */
  isCritical?: boolean;
};

const INTENT_MULTIPLIERS: Record<PacingIntent, number> = {
  'hook-fast': 0.62,
  escalation: 0.85,
  standard: 1.0,
  'explanatory-hold': 1.48,
  'reveal-hold': 1.65,
};

const SHORT_BOUNDS = {
  minSec: 1.1,
  maxSec: 4.5,
  holdMaxSec: 6.5,
};

const LONG_BOUNDS = {
  minSec: 1.8,
  maxSec: 8.0,
  holdMaxSec: 9.0,
};

const EPS = 1e-9;

function boundsForScene(scene: ScenePacingInput, videoKind: 'short' | 'long'): { min: number; max: number } {
  const base = videoKind === 'short' ? SHORT_BOUNDS : LONG_BOUNDS;
  const intent = scene.pacingIntent ?? 'standard';
  const isHold = intent === 'explanatory-hold' || intent === 'reveal-hold' || Boolean(scene.isCritical);

  let min = base.minSec;
  if (intent === 'hook-fast') {
    min = videoKind === 'short' ? 1.1 : 1.8;
  } else if (isHold) {
    min = videoKind === 'short' ? 2.2 : 3.2;
  }
  if (scene.minReadableSeconds && scene.minReadableSeconds > min) {
    min = scene.minReadableSeconds;
  }

  let max = isHold ? base.holdMaxSec : base.maxSec;
  if (intent === 'hook-fast') {
    max = videoKind === 'short' ? 2.4 : 3.6;
  }
  if (min > max) {
    max = min;
  }
  return { min, max };
}

/**
 * Computes variable target durations (in seconds) for an ordered list of scenes
 * such that:
 * - hook-fast beats run tighter (~1.4–2.2 s Shorts / ~2.0–3.2 s Long),
 * - explanatory-hold / reveal-hold / editorial-card beats breathe (~4.5–7.5 s),
 * - each scene respects per-intent min/max dwell bounds (scaled down proportionally
 *   only if totalDurationSec is smaller than the sum of minimums), and
 * - sum(durations) === totalDurationSec within <= 1e-6 s.
 */
export function computeSceneTargetDurations(params: {
  scenes: ScenePacingInput[];
  totalDurationSec: number;
  videoKind: 'short' | 'long';
}): number[] {
  const { scenes, totalDurationSec, videoKind } = params;
  if (scenes.length === 0) return [];
  if (!(totalDurationSec > 0)) return scenes.map(() => 0);

  const bounds = scenes.map((s) => boundsForScene(s, videoKind));
  const minSum = bounds.reduce((acc, b) => acc + b.min, 0);
  const maxSum = bounds.reduce((acc, b) => acc + b.max, 0);

  // If totalDurationSec is tighter than the sum of floors, scale floors proportionally.
  if (totalDurationSec <= minSum + EPS) {
    const scale = totalDurationSec / Math.max(EPS, minSum);
    const out = bounds.map((b) => b.min * scale);
    const drift = totalDurationSec - out.reduce((a, b) => a + b, 0);
    out[out.length - 1] += drift;
    return out;
  }

  // If totalDurationSec exceeds all ceilings, distribute proportionally to ceilings.
  if (totalDurationSec >= maxSum - EPS) {
    const scale = totalDurationSec / Math.max(EPS, maxSum);
    const out = bounds.map((b) => b.max * scale);
    const drift = totalDurationSec - out.reduce((a, b) => a + b, 0);
    out[out.length - 1] += drift;
    return out;
  }

  const weights = scenes.map((s) => {
    const intent = s.pacingIntent ?? 'standard';
    const words = Math.max(1, s.wordCount ?? 8);
    // Sublinear word-count factor so dense sentences get more time without starving short punchy lines.
    const wordFactor = Math.pow(words / 8, 0.45);
    return Math.max(0.1, INTENT_MULTIPLIERS[intent] * wordFactor);
  });

  // Water-filling: start at mins, distribute remaining duration by weights up to maxes.
  const durations = bounds.map((b) => b.min);
  let remaining = totalDurationSec - minSum;
  const active = new Set<number>(scenes.map((_, i) => i));

  for (let iter = 0; iter < scenes.length + 2 && remaining > EPS && active.size > 0; iter += 1) {
    let activeWeight = 0;
    for (const i of active) activeWeight += weights[i];
    if (activeWeight <= EPS) break;

    let nextRemaining = remaining;
    for (const i of [...active]) {
      const share = remaining * (weights[i] / activeWeight);
      const room = bounds[i].max - durations[i];
      if (share >= room - EPS) {
        durations[i] = bounds[i].max;
        nextRemaining -= room;
        active.delete(i);
      } else {
        durations[i] += share;
        nextRemaining -= share;
      }
    }
    remaining = Math.max(0, nextRemaining);
  }

  const drift = totalDurationSec - durations.reduce((a, b) => a + b, 0);
  durations[durations.length - 1] += drift;
  return durations;
}

export function pacingIntentMultiplier(intent?: PacingIntent): number {
  return INTENT_MULTIPLIERS[intent ?? 'standard'];
}

/**
 * Purely retimes scene boundaries inside each chapter using `computeSceneTargetDurations`
 * when any scene carries a non-standard `pacingIntent` or `minReadableSeconds` floor
 * (e.g., Task 10 editorial card readability), keeping every chapter's [startSec, endSec] exact.
 */
export function applyPacingToTimedScenes<T extends { chapterIndex: number; startSec: number; endSec: number }>(
  timeline: T[],
  scenes: Array<{ words?: string; pacingIntent?: PacingIntent; minReadableSeconds?: number; isCritical?: boolean }>,
  videoKind: 'short' | 'long' = 'long',
): T[] {
  if (timeline.length === 0) return timeline;
  const hasExplicitPacing = scenes.some(
    (s) => (s.pacingIntent && s.pacingIntent !== 'standard') || (s.minReadableSeconds ?? 0) > 0,
  );
  if (!hasExplicitPacing) return timeline;

  const out = timeline.map((t) => ({ ...t }));
  const chapters = [...new Set(out.map((t) => t.chapterIndex))];
  for (const ci of chapters) {
    const idxs = out.map((t, i) => (t.chapterIndex === ci ? i : -1)).filter((i) => i >= 0);
    if (idxs.length <= 1) continue;
    const chStart = out[idxs[0]].startSec;
    const chEnd = out[idxs[idxs.length - 1]].endSec;
    const total = chEnd - chStart;
    if (!(total > 0)) continue;

    const durations = computeSceneTargetDurations({
      videoKind,
      totalDurationSec: total,
      scenes: idxs.map((i) => {
        const s = scenes[i] ?? {};
        return {
          pacingIntent: s.pacingIntent,
          wordCount: s.words ? s.words.trim().split(/\s+/).filter(Boolean).length : 8,
          minReadableSeconds: s.minReadableSeconds,
          isCritical: s.isCritical,
        };
      }),
    });

    let cursor = chStart;
    idxs.forEach((i, k) => {
      out[i].startSec = cursor;
      cursor += durations[k];
      out[i].endSec = cursor;
    });
    out[idxs[idxs.length - 1]].endSec = chEnd;
  }
  return out;
}
