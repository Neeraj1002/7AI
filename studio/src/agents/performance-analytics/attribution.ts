import type { RetentionCurvePoint } from '../../types';
import type { ProductionBible } from '../../types/production-bible';
import type {
  PresetAttributionDashboard,
  PresetAttributionGroup,
  PresetAttributionRunRow,
  RetentionCheckpoints,
} from '../../types/dashboard.types';
import { hookShape, readPipelineTags } from '../../story-tests/learning';

export const ATTRIBUTION_METRICS_NOTE =
  "Retention checkpoints read YouTube Analytics API audienceWatchRatio (fraction of initial viewers still watching at elapsedVideoTimeRatio); Shorts viewed-vs-swiped is not separately fabricated when absent. Groups with n < 10 are flagged lowSample as early hints.";

function interpolateRetentionAt(curve: RetentionCurvePoint[], targetRatio: number): number | null {
  if (curve.length === 0 || !Number.isFinite(targetRatio)) return null;
  const clamped = Math.max(0, Math.min(1, targetRatio));
  const sorted = [...curve].sort((a, b) => a.elapsedVideoTimeRatio - b.elapsedVideoTimeRatio);
  if (clamped <= sorted[0].elapsedVideoTimeRatio) return Number(sorted[0].audienceWatchRatio.toFixed(4));
  const last = sorted[sorted.length - 1];
  if (clamped >= last.elapsedVideoTimeRatio) return Number(last.audienceWatchRatio.toFixed(4));

  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (clamped <= curr.elapsedVideoTimeRatio) {
      const span = curr.elapsedVideoTimeRatio - prev.elapsedVideoTimeRatio;
      if (span <= 0) return Number(curr.audienceWatchRatio.toFixed(4));
      const t = (clamped - prev.elapsedVideoTimeRatio) / span;
      const val = prev.audienceWatchRatio + t * (curr.audienceWatchRatio - prev.audienceWatchRatio);
      return Number(val.toFixed(4));
    }
  }
  return null;
}

export function extractRetentionCheckpoints(
  curve: RetentionCurvePoint[] | null | undefined,
  durationSeconds: number | null | undefined,
): RetentionCheckpoints {
  if (!curve || curve.length === 0) {
    return { sec3: null, sec10: null, sec30: null, pct50: null, pct90: null };
  }
  const hasDur = typeof durationSeconds === 'number' && Number.isFinite(durationSeconds) && durationSeconds > 0;
  return {
    sec3: hasDur && durationSeconds! >= 3 ? interpolateRetentionAt(curve, 3 / durationSeconds!) : null,
    sec10: hasDur && durationSeconds! >= 10 ? interpolateRetentionAt(curve, 10 / durationSeconds!) : null,
    sec30: hasDur && durationSeconds! >= 30 ? interpolateRetentionAt(curve, 30 / durationSeconds!) : null,
    pct50: interpolateRetentionAt(curve, 0.5),
    pct90: interpolateRetentionAt(curve, 0.9),
  };
}

export function readRepairTelemetry(
  videoGenOutput: unknown,
  usageEvents: Array<{ agent?: string; costUsd?: unknown; metadata?: unknown }> = [],
): { repairCount: number; repairCostUsd: number } {
  let repairCount = 0;
  let repairCostUsd = 0;

  if (videoGenOutput && typeof videoGenOutput === 'object') {
    const out = videoGenOutput as Record<string, unknown>;
    const stillCheck = out.stillCheck as { regenerated?: unknown } | undefined;
    if (typeof stillCheck?.regenerated === 'number' && Number.isFinite(stillCheck.regenerated)) {
      repairCount += stillCheck.regenerated;
    }
    if (Array.isArray(out.repairRecord)) {
      repairCount += out.repairRecord.length;
    }
    if (out.visualRepairReceipt && typeof out.visualRepairReceipt === 'object') {
      const receipt = out.visualRepairReceipt as { repairedCount?: unknown; repairedScenes?: unknown };
      if (typeof receipt.repairedCount === 'number' && Number.isFinite(receipt.repairedCount)) {
        repairCount += receipt.repairedCount;
      } else if (Array.isArray(receipt.repairedScenes)) {
        repairCount += receipt.repairedScenes.length;
      } else {
        repairCount += 1;
      }
    }
  }

  for (const ev of usageEvents) {
    const meta = (ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : {}) as Record<string, unknown>;
    const isRepairEvent =
      ev.agent === 'still-check' ||
      ev.agent === 'visual-repair' ||
      meta.part === 'still-check' ||
      meta.part === 'visual-repair' ||
      meta.isRepair === true;
    if (isRepairEvent) {
      const cost = Number(ev.costUsd ?? 0);
      if (Number.isFinite(cost)) repairCostUsd += cost;
    }
  }

  return { repairCount, repairCostUsd: Number(repairCostUsd.toFixed(6)) };
}

export type AttributionRunInput = {
  pipelineRunId: string;
  channelId: string;
  creationOptions: unknown;
  intakeOutput: unknown;
  gate1Output: unknown;
  videoGenOutput: unknown;
  usageEvents: Array<{ agent?: string; costUsd?: unknown; metadata?: unknown }>;
  latestSnapshot: {
    views: number;
    likes: number;
    comments: number;
    watchTimeMinutes: string | number | null;
    retentionPct: string | number | null;
    retentionCurve: RetentionCurvePoint[] | null;
  } | null;
};

function avgNullable(values: Array<number | null | undefined>, decimals = 2): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  return Number(mean.toFixed(decimals));
}

export function buildAttributionRunRow(input: AttributionRunInput): PresetAttributionRunRow {
  const opts = (input.creationOptions && typeof input.creationOptions === 'object'
    ? input.creationOptions
    : {}) as Record<string, unknown>;
  const tags = readPipelineTags(input.intakeOutput);
  const presetKey =
    (typeof tags?.presetKey === 'string' && tags.presetKey) ||
    (typeof opts.presetKey === 'string' && opts.presetKey) ||
    'unknown';
  const presetVersion =
    typeof tags?.presetVersion === 'number'
      ? tags.presetVersion
      : typeof opts.presetVersion === 'number'
        ? opts.presetVersion
        : null;
  const videoKind: 'short' | 'long' = opts.videoKind === 'long' ? 'long' : 'short';
  const formatKey = typeof opts.formatKey === 'string' ? opts.formatKey : null;

  const gate1 = (input.gate1Output && typeof input.gate1Output === 'object'
    ? input.gate1Output
    : {}) as { sanctionedScriptText?: unknown };
  const scriptText = typeof gate1.sanctionedScriptText === 'string' ? gate1.sanctionedScriptText : '';
  const hook = scriptText ? hookShape(scriptText) : null;

  const vOut = (input.videoGenOutput && typeof input.videoGenOutput === 'object'
    ? input.videoGenOutput
    : {}) as { durationSeconds?: unknown };
  const durationSeconds = typeof vOut.durationSeconds === 'number' ? vOut.durationSeconds : null;

  const { repairCount, repairCostUsd } = readRepairTelemetry(input.videoGenOutput, input.usageEvents);
  const snap = input.latestSnapshot;
  const watchTimeMinutes =
    snap?.watchTimeMinutes !== null && snap?.watchTimeMinutes !== undefined && Number.isFinite(Number(snap.watchTimeMinutes))
      ? Number(snap.watchTimeMinutes)
      : null;
  const retentionPct =
    snap?.retentionPct !== null && snap?.retentionPct !== undefined && Number.isFinite(Number(snap.retentionPct))
      ? Number(snap.retentionPct)
      : null;

  return {
    pipelineRunId: input.pipelineRunId,
    channelId: input.channelId,
    presetKey,
    presetVersion,
    videoKind,
    formatKey,
    hookKind: hook?.kind ?? null,
    hookWordCount: hook?.firstSentenceWordCount ?? null,
    hookHasFigure: hook?.hasFigure ?? null,
    repairCount,
    repairCostUsd,
    views: snap ? snap.views : null,
    likes: snap ? snap.likes : null,
    comments: snap ? snap.comments : null,
    watchTimeMinutes,
    retentionPct,
    retentionMarks: extractRetentionCheckpoints(snap?.retentionCurve, durationSeconds),
  };
}

export function aggregatePresetAttribution(inputs: AttributionRunInput[]): PresetAttributionDashboard {
  const runs = inputs.map(buildAttributionRunRow);
  const byGroup = new Map<string, PresetAttributionRunRow[]>();
  for (const row of runs) {
    const key = `${row.presetKey}\u0000${row.videoKind}`;
    const list = byGroup.get(key) ?? [];
    list.push(row);
    byGroup.set(key, list);
  }

  const groups: PresetAttributionGroup[] = [];
  for (const [, rows] of byGroup) {
    const first = rows[0];
    const n = rows.length;
    const totalRepairs = rows.reduce((s, r) => s + r.repairCount, 0);
    const totalRepairCost = rows.reduce((s, r) => s + r.repairCostUsd, 0);
    groups.push({
      presetKey: first.presetKey,
      videoKind: first.videoKind,
      n,
      lowSample: n < 10,
      avgViews: avgNullable(rows.map((r) => r.views), 1),
      avgWatchTimeMinutes: avgNullable(rows.map((r) => r.watchTimeMinutes), 2),
      avgRetentionPct: avgNullable(rows.map((r) => r.retentionPct), 2),
      avgRetentionMarks: {
        sec3: avgNullable(rows.map((r) => r.retentionMarks.sec3), 4),
        sec10: avgNullable(rows.map((r) => r.retentionMarks.sec10), 4),
        sec30: avgNullable(rows.map((r) => r.retentionMarks.sec30), 4),
        pct50: avgNullable(rows.map((r) => r.retentionMarks.pct50), 4),
        pct90: avgNullable(rows.map((r) => r.retentionMarks.pct90), 4),
      },
      totalRepairs,
      avgRepairCostUsd: Number((totalRepairCost / n).toFixed(4)),
    });
  }
  groups.sort((a, b) => a.presetKey.localeCompare(b.presetKey) || a.videoKind.localeCompare(b.videoKind));
  return { groups, runs, metricsNote: ATTRIBUTION_METRICS_NOTE };
}

function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function formatAttributionCsv(dashboard: PresetAttributionDashboard): string {
  const header = [
    'pipelineRunId',
    'channelId',
    'presetKey',
    'presetVersion',
    'videoKind',
    'formatKey',
    'hookKind',
    'hookWordCount',
    'hookHasFigure',
    'repairCount',
    'repairCostUsd',
    'views',
    'watchTimeMinutes',
    'retentionPct',
    'ret_3s',
    'ret_10s',
    'ret_30s',
    'ret_50pct',
    'ret_90pct',
  ].join(',');
  const lines = dashboard.runs.map((r) =>
    [
      r.pipelineRunId,
      r.channelId,
      r.presetKey,
      r.presetVersion,
      r.videoKind,
      r.formatKey,
      r.hookKind,
      r.hookWordCount,
      r.hookHasFigure,
      r.repairCount,
      r.repairCostUsd,
      r.views,
      r.watchTimeMinutes,
      r.retentionPct,
      r.retentionMarks.sec3,
      r.retentionMarks.sec10,
      r.retentionMarks.sec30,
      r.retentionMarks.pct50,
      r.retentionMarks.pct90,
    ]
      .map(csvCell)
      .join(','),
  );
  return [header, ...lines].join('\n');
}

export function formatAttributionMarkdown(dashboard: PresetAttributionDashboard): string {
  const fmt = (v: number | null, suffix = '') => (v === null ? '—' : `${v}${suffix}`);
  const header =
    '| Preset | Kind | n | Low Sample | Avg Views | Avg Watch (min) | Avg Retention % | 3s | 10s | 30s | 50% | 90% | Repairs | Avg Repair Cost |';
  const sep = '|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|';
  const rows = dashboard.groups.map((g) =>
    [
      g.presetKey,
      g.videoKind,
      g.n,
      g.lowSample ? 'yes' : 'no',
      fmt(g.avgViews),
      fmt(g.avgWatchTimeMinutes),
      fmt(g.avgRetentionPct, '%'),
      fmt(g.avgRetentionMarks.sec3),
      fmt(g.avgRetentionMarks.sec10),
      fmt(g.avgRetentionMarks.sec30),
      fmt(g.avgRetentionMarks.pct50),
      fmt(g.avgRetentionMarks.pct90),
      g.totalRepairs,
      `$${g.avgRepairCostUsd.toFixed(4)}`,
    ]
      .map((c) => String(c))
      .join(' | '),
  );
  return [header, sep, ...rows.map((r) => `| ${r} |`), '', `_${dashboard.metricsNote}_`].join('\n');
}

// ---------------------------------------------------------------------------
// Path B Phase 3 Task 2: Chapter & visual-strategy retention curve alignment
// ---------------------------------------------------------------------------

export const DEFAULT_STATIC_STRETCH_THRESHOLD_SEC = 15;
export const DEFAULT_CHAPTER_DROP_THRESHOLD = -0.12;
export const DEFAULT_CHAPTER_SLOPE_THRESHOLD_PER_MIN = -0.1;

export type ChapterTimingInput = {
  chapterIndex: number;
  title: string;
  startSec: number;
  endSec: number;
};

export type ShotTimingInput = {
  beatId: string;
  chapterIndex: number;
  visualStrategy: string;
  startSec: number;
  endSec: number;
};

export type ChapterRetentionSlice = {
  chapterIndex: number;
  title: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  startRetention: number | null;
  endRetention: number | null;
  avgRetention: number | null;
  dropDelta: number | null;
  dropSlopePerMin: number | null;
  steepestDropSec: number | null;
  flaggedDrop: boolean;
};

export type VisualStretchAttribution = {
  beatIds: string[];
  chapterIndex: number;
  visualStrategy: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  isStaticStretch: boolean;
  startRetention: number | null;
  endRetention: number | null;
  retentionDelta: number | null;
  dropSlopePerMin: number | null;
};

export type RetentionCurveAlignment = {
  durationSeconds: number;
  curvePointCount: number;
  checkpoints: RetentionCheckpoints;
  hookRetention30s: number | null;
  avgRetentionEstimate: number | null;
  chapters: ChapterRetentionSlice[];
  stretches: VisualStretchAttribution[];
  flaggedChapters: ChapterRetentionSlice[];
  staticStretches: VisualStretchAttribution[];
  steepestDrop: {
    timestampSec: number;
    delta: number;
    chapterIndex?: number;
    beatId?: string;
    visualStrategy?: string;
  } | null;
};

function sampleAverageRetention(
  curve: RetentionCurvePoint[],
  startSec: number,
  endSec: number,
  durationSeconds: number,
  samples = 5,
): number | null {
  if (curve.length === 0 || durationSeconds <= 0 || endSec <= startSec) return null;
  const vals: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const t = startSec + ((endSec - startSec) * i) / Math.max(1, samples - 1);
    const v = interpolateRetentionAt(curve, t / durationSeconds);
    if (v !== null) vals.push(v);
  }
  if (vals.length === 0) return null;
  return Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(4));
}

function buildVisualStretches(
  shots: ShotTimingInput[],
  curve: RetentionCurvePoint[],
  durationSeconds: number,
  staticStretchSec: number,
): VisualStretchAttribution[] {
  if (shots.length === 0) return [];
  const merged: Array<{
    beatIds: string[];
    chapterIndex: number;
    visualStrategy: string;
    startSec: number;
    endSec: number;
  }> = [];

  for (const shot of shots) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.visualStrategy === shot.visualStrategy &&
      prev.chapterIndex === shot.chapterIndex &&
      shot.startSec - prev.endSec <= 0.5
    ) {
      prev.beatIds.push(shot.beatId);
      prev.endSec = Math.max(prev.endSec, shot.endSec);
    } else {
      merged.push({
        beatIds: [shot.beatId],
        chapterIndex: shot.chapterIndex,
        visualStrategy: shot.visualStrategy,
        startSec: shot.startSec,
        endSec: shot.endSec,
      });
    }
  }

  return merged.map((seg) => {
    const dur = Math.max(0, Number((seg.endSec - seg.startSec).toFixed(3)));
    const startRet = durationSeconds > 0 ? interpolateRetentionAt(curve, seg.startSec / durationSeconds) : null;
    const endRet = durationSeconds > 0 ? interpolateRetentionAt(curve, seg.endSec / durationSeconds) : null;
    const delta =
      startRet !== null && endRet !== null ? Number((endRet - startRet).toFixed(4)) : null;
    const slopePerMin =
      delta !== null && dur > 0 ? Number(((delta / dur) * 60).toFixed(4)) : null;
    const isStatic = seg.visualStrategy === 'ai-still' && dur > staticStretchSec;

    return {
      beatIds: seg.beatIds,
      chapterIndex: seg.chapterIndex,
      visualStrategy: seg.visualStrategy,
      startSec: Number(seg.startSec.toFixed(3)),
      endSec: Number(seg.endSec.toFixed(3)),
      durationSec: dur,
      isStaticStretch: isStatic,
      startRetention: startRet,
      endRetention: endRet,
      retentionDelta: delta,
      dropSlopePerMin: slopePerMin,
    };
  });
}

/**
 * Aligns YouTube `retentionCurve` (`elapsedVideoTimeRatio` -> `audienceWatchRatio`)
 * onto explicit chapter timings and visual-strategy shot stretches to identify
 * where and why viewers dropped off.
 */
export function alignRetentionCurveToTimeline(params: {
  retentionCurve: RetentionCurvePoint[] | null | undefined;
  durationSeconds: number;
  chapterTimings: ChapterTimingInput[];
  shotTimings?: ShotTimingInput[];
  staticStretchThresholdSec?: number;
  chapterDropThreshold?: number;
  chapterSlopeThresholdPerMin?: number;
}): RetentionCurveAlignment {
  const curve = (params.retentionCurve ?? [])
    .filter(
      (p) =>
        Number.isFinite(p.elapsedVideoTimeRatio) &&
        Number.isFinite(p.audienceWatchRatio),
    )
    .sort((a, b) => a.elapsedVideoTimeRatio - b.elapsedVideoTimeRatio);
  const durationSeconds = Math.max(0, Number(params.durationSeconds) || 0);
  const staticThreshold = params.staticStretchThresholdSec ?? DEFAULT_STATIC_STRETCH_THRESHOLD_SEC;
  const dropThreshold = params.chapterDropThreshold ?? DEFAULT_CHAPTER_DROP_THRESHOLD;
  const slopeThreshold = params.chapterSlopeThresholdPerMin ?? DEFAULT_CHAPTER_SLOPE_THRESHOLD_PER_MIN;

  const checkpoints = extractRetentionCheckpoints(curve, durationSeconds);
  const avgRetentionEstimate =
    curve.length > 0 && durationSeconds > 0
      ? sampleAverageRetention(curve, 0, durationSeconds, durationSeconds, 20)
      : null;

  const shots = (params.shotTimings ?? []).slice().sort((a, b) => a.startSec - b.startSec);

  let steepestDrop: RetentionCurveAlignment['steepestDrop'] = null;
  for (let i = 1; i < curve.length; i += 1) {
    const prev = curve[i - 1];
    const curr = curve[i];
    const delta = Number((curr.audienceWatchRatio - prev.audienceWatchRatio).toFixed(4));
    if (delta < 0 && (!steepestDrop || delta < steepestDrop.delta)) {
      const ts = Number((curr.elapsedVideoTimeRatio * durationSeconds).toFixed(2));
      const ch = params.chapterTimings.find((c) => c.startSec <= ts && ts <= c.endSec);
      const shot = shots.find((s) => s.startSec <= ts && ts <= s.endSec);
      steepestDrop = {
        timestampSec: ts,
        delta,
        ...(ch ? { chapterIndex: ch.chapterIndex } : {}),
        ...(shot ? { beatId: shot.beatId, visualStrategy: shot.visualStrategy } : {}),
      };
    }
  }

  const chapters: ChapterRetentionSlice[] = params.chapterTimings.map((ch) => {
    const dur = Math.max(0, Number((ch.endSec - ch.startSec).toFixed(3)));
    const startRet = durationSeconds > 0 ? interpolateRetentionAt(curve, ch.startSec / durationSeconds) : null;
    const endRet = durationSeconds > 0 ? interpolateRetentionAt(curve, ch.endSec / durationSeconds) : null;
    const avgRet = sampleAverageRetention(curve, ch.startSec, ch.endSec, durationSeconds);
    const dropDelta =
      startRet !== null && endRet !== null ? Number((endRet - startRet).toFixed(4)) : null;
    const dropSlopePerMin =
      dropDelta !== null && dur > 0 ? Number(((dropDelta / dur) * 60).toFixed(4)) : null;

    let chSteepestSec: number | null = null;
    let chSteepestDelta = 0;
    for (let i = 1; i < curve.length; i += 1) {
      const ts = curve[i].elapsedVideoTimeRatio * durationSeconds;
      if (ts < ch.startSec || ts > ch.endSec) continue;
      const d = curve[i].audienceWatchRatio - curve[i - 1].audienceWatchRatio;
      if (d < chSteepestDelta) {
        chSteepestDelta = d;
        chSteepestSec = Number(ts.toFixed(2));
      }
    }

    const flaggedDrop =
      (dropDelta !== null && dropDelta <= dropThreshold) ||
      (dropSlopePerMin !== null && dropSlopePerMin <= slopeThreshold);

    return {
      chapterIndex: ch.chapterIndex,
      title: ch.title,
      startSec: Number(ch.startSec.toFixed(3)),
      endSec: Number(ch.endSec.toFixed(3)),
      durationSec: dur,
      startRetention: startRet,
      endRetention: endRet,
      avgRetention: avgRet,
      dropDelta,
      dropSlopePerMin,
      steepestDropSec: chSteepestSec,
      flaggedDrop,
    };
  });

  const stretches = buildVisualStretches(shots, curve, durationSeconds, staticThreshold);

  return {
    durationSeconds,
    curvePointCount: curve.length,
    checkpoints,
    hookRetention30s: checkpoints.sec30,
    avgRetentionEstimate,
    chapters,
    stretches,
    flaggedChapters: chapters.filter((c) => c.flaggedDrop),
    staticStretches: stretches.filter((s) => s.isStaticStretch),
    steepestDrop,
  };
}

/**
 * Convenience helper deriving `chapterTimings` and `shotTimings` straight from a
 * `ProductionBible` (`renderedAssets.narrationSegments`, `visualPlan.beats`, and `renderedAssets.shotAssets`).
 */
export function alignRetentionCurveToBible(
  retentionCurve: RetentionCurvePoint[] | null | undefined,
  bible: ProductionBible,
  options?: {
    durationSeconds?: number;
    chapterTimings?: ChapterTimingInput[];
    shotTimings?: ShotTimingInput[];
    staticStretchThresholdSec?: number;
  },
): RetentionCurveAlignment {
  const rawSegments = (bible.renderedAssets?.narrationSegments ?? []) as Array<{
    chapterIndex?: unknown;
    title?: unknown;
    startSec?: unknown;
    endSec?: unknown;
  }>;

  let chapterTimings: ChapterTimingInput[] = options?.chapterTimings ?? [];
  if (chapterTimings.length === 0) {
    const validSegs = rawSegments
      .filter((s) => typeof s.startSec === 'number' && typeof s.endSec === 'number')
      .map((s, idx) => ({
        chapterIndex: typeof s.chapterIndex === 'number' ? s.chapterIndex : idx,
        title: typeof s.title === 'string' && s.title ? s.title : `Chapter ${idx + 1}`,
        startSec: s.startSec as number,
        endSec: s.endSec as number,
      }));
    if (validSegs.length > 0) {
      chapterTimings = validSegs;
    } else if (bible.storyArchitecture?.chapters.length) {
      let cursor = 0;
      chapterTimings = bible.storyArchitecture.chapters.map((ch) => {
        const startSec = cursor;
        cursor += ch.targetSeconds;
        return {
          chapterIndex: ch.chapterIndex,
          title: ch.title,
          startSec,
          endSec: cursor,
        };
      });
    }
  }

  let shotTimings: ShotTimingInput[] = options?.shotTimings ?? [];
  if (shotTimings.length === 0 && bible.visualPlan?.beats.length) {
    const assetByBeat = new Map(
      (bible.renderedAssets?.shotAssets ?? []).map((a) => [a.beatId, a]),
    );
    let cursor = 0;
    shotTimings = bible.visualPlan.beats.map((beat) => {
      const asset = assetByBeat.get(beat.beatId);
      const dur =
        asset?.durationSec && asset.durationSec > 0
          ? asset.durationSec
          : beat.estimatedDurationSec ?? 4;
      const startSec = cursor;
      cursor += dur;
      return {
        beatId: beat.beatId,
        chapterIndex: beat.chapterIndex,
        visualStrategy: asset?.strategy ?? beat.visualStrategy,
        startSec,
        endSec: cursor,
      };
    });
  }

  const maxChapterEnd = chapterTimings.reduce((m, c) => Math.max(m, c.endSec), 0);
  const maxShotEnd = shotTimings.reduce((m, s) => Math.max(m, s.endSec), 0);
  const durationSeconds =
    options?.durationSeconds && options.durationSeconds > 0
      ? options.durationSeconds
      : Math.max(maxChapterEnd, maxShotEnd, bible.targetSeconds);

  return alignRetentionCurveToTimeline({
    retentionCurve,
    durationSeconds,
    chapterTimings,
    shotTimings,
    staticStretchThresholdSec: options?.staticStretchThresholdSec,
  });
}
