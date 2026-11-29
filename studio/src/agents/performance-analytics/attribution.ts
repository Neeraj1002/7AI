import type { RetentionCurvePoint } from '../../types';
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
