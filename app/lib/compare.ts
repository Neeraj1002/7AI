// Sprint 4 FE E2 & Sprint 6 Task 9 FE — display helpers for the Content analytics screen.

export function formatLabel(formatKey: string | null, labels: Record<string, string>): string {
  if (formatKey === null) return 'Freeform';
  return labels[formatKey] ?? formatKey;
}

export function compactNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  // Content analytics compact counts: 18.4k, 3.1k, 1.0k.
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}m`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

const PRESET_LABELS: Record<string, string> = {
  history: 'History',
  'story-first': 'Story first',
  explainer: 'Explainer',
  'puzzle-reveal': 'Puzzle & Reveal',
  neutral: 'Neutral',
};

export function presetLabel(presetKey: string): string {
  return PRESET_LABELS[presetKey] ?? presetKey;
}

export function formatPercent(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `${Math.round(n * 10) / 10}%`;
}

export function formatUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `$${n.toFixed(2)}`;
}

export function formatRetentionMarksPair(sec3: number | null | undefined, sec10: number | null | undefined): string {
  const toPct = (ratio: number | null | undefined): string => {
    if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
    return formatPercent(ratio * 100);
  };
  const s3 = toPct(sec3);
  const s10 = toPct(sec10);
  if (s3 === '—' && s10 === '—') return '—';
  return `${s3} · ${s10}`;
}

export function hasLowSamplePreset(groups: readonly { n: number }[]): boolean {
  return groups.some((g) => g.n < 10);
}

export function buildPresetExportUrl(apiUrl: string | null | undefined, urlPath: string | null | undefined): string | null {
  if (!apiUrl || !urlPath) return null;
  const base = apiUrl.replace(/\/+$/, '');
  const path = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
  return `${base}${path}`;
}

export function formatPresetSummaryText(
  groups: readonly {
    presetKey: string;
    n: number;
    avgViews: number | null;
    avgRetentionPct: number | null;
    avgRepairCostUsd: number;
  }[],
  videoKind: 'short' | 'long',
): string {
  const title = `Content analytics — ${videoKind === 'short' ? 'Shorts' : 'Videos'} by preset`;
  if (groups.length === 0) return `${title}\nNo preset attribution data yet.`;
  const lines = groups.map(
    (g) =>
      `- ${presetLabel(g.presetKey)}: n=${g.n}, avg views=${compactNumber(g.avgViews)}, ret=${formatPercent(g.avgRetentionPct)}, repair=${formatUsd(g.avgRepairCostUsd)}`,
  );
  return [title, ...lines].join('\n');
}
