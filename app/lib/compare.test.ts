// App tests have no runner of their own; run with the server's vitest:
//   cd studio && npx vitest run --root ../app
import { test, assert } from 'vitest';
import {
  formatLabel,
  compactNumber,
  presetLabel,
  formatPercent,
  formatUsd,
  formatRetentionMarksPair,
  hasLowSamplePreset,
  buildPresetExportUrl,
  formatPresetSummaryText,
} from './compare';

test('formatKey null reads Freeform; unknown key falls back to the key', () => {
  assert.strictEqual(formatLabel(null, {}), 'Freeform');
  assert.strictEqual(formatLabel('countdown', { countdown: 'Countdown' }), 'Countdown');
  assert.strictEqual(formatLabel('gone', {}), 'gone');
});

test('compactNumber', () => {
  assert.strictEqual(compactNumber(null), '—');
  assert.strictEqual(compactNumber(0), '0');
  assert.strictEqual(compactNumber(842.4), '842');
  assert.strictEqual(compactNumber(1250), '1.3k');
  assert.strictEqual(compactNumber(1000), '1.0k');
  assert.strictEqual(compactNumber(18400), '18.4k');
  assert.strictEqual(compactNumber(2_400_000), '2.4m');
});

test('presetLabel maps known presets and falls back to raw key', () => {
  assert.strictEqual(presetLabel('history'), 'History');
  assert.strictEqual(presetLabel('story-first'), 'Story first');
  assert.strictEqual(presetLabel('explainer'), 'Explainer');
  assert.strictEqual(presetLabel('puzzle-reveal'), 'Puzzle & Reveal');
  assert.strictEqual(presetLabel('neutral'), 'Neutral');
  assert.strictEqual(presetLabel('custom-preset'), 'custom-preset');
});

test('formatPercent and formatUsd never fabricate 0 or NaN for null/undefined', () => {
  assert.strictEqual(formatPercent(null), '—');
  assert.strictEqual(formatPercent(undefined), '—');
  assert.strictEqual(formatPercent(Number.NaN), '—');
  assert.strictEqual(formatPercent(64.26), '64.3%');
  assert.strictEqual(formatPercent(0), '0%');

  assert.strictEqual(formatUsd(null), '—');
  assert.strictEqual(formatUsd(undefined), '—');
  assert.strictEqual(formatUsd(0), '$0.00');
  assert.strictEqual(formatUsd(0.016), '$0.02');
  assert.strictEqual(formatUsd(1.2), '$1.20');
});

test('formatRetentionMarksPair converts 0..1 audienceWatchRatio to 3s · 10s % or returns — when both missing', () => {
  assert.strictEqual(formatRetentionMarksPair(null, null), '—');
  assert.strictEqual(formatRetentionMarksPair(0.884, 0.71), '88.4% · 71%');
  assert.strictEqual(formatRetentionMarksPair(0.85, null), '85% · —');
});

test('hasLowSamplePreset detects n < 10', () => {
  assert.strictEqual(hasLowSamplePreset([]), false);
  assert.strictEqual(hasLowSamplePreset([{ n: 10 }, { n: 24 }]), false);
  assert.strictEqual(hasLowSamplePreset([{ n: 12 }, { n: 9 }]), true);
});

test('buildPresetExportUrl joins apiUrl and urlPath cleanly', () => {
  assert.strictEqual(buildPresetExportUrl(null, '/dashboard/presets/export'), null);
  assert.strictEqual(buildPresetExportUrl('https://api.example.com/', '/dashboard/presets/export?t=abc'), 'https://api.example.com/dashboard/presets/export?t=abc');
  assert.strictEqual(buildPresetExportUrl('https://api.example.com', 'dashboard/presets/export?t=abc'), 'https://api.example.com/dashboard/presets/export?t=abc');
});

test('formatPresetSummaryText formats empty and populated lists', () => {
  assert.ok(formatPresetSummaryText([], 'short').includes('No preset attribution data yet.'));
  const text = formatPresetSummaryText(
    [{ presetKey: 'history', n: 5, avgViews: 1200, avgRetentionPct: 68.5, avgRepairCostUsd: 0.02 }],
    'long',
  );
  assert.ok(text.includes('Videos by preset'));
  assert.ok(text.includes('History: n=5, avg views=1.2k, ret=68.5%, repair=$0.02'));
});
