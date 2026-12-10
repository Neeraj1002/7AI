import { describe, expect, it } from 'vitest';
import {
  boxesOverlap,
  compactCardForDwell,
  countCardWords,
  getCardSafeZones,
  minReadableSeconds,
  validateCardDwell,
  validateCardLayout,
} from './layout';
import type { EditorialCardSpec } from './types';

describe('editorial-cards layout validation', () => {
  it('flags a 1.0s card carrying 35 words via dwell-time check', () => {
    const quote = Array.from({ length: 35 }, (_, i) => `word${i + 1}`).join(' ');
    const card: EditorialCardSpec = { kind: 'quote-highlight', quote };
    expect(countCardWords(card)).toBe(35);
    expect(minReadableSeconds(card)).toBeGreaterThan(10);

    const dwell = validateCardDwell(card, 1.0);
    expect(dwell.ok).toBe(false);
    expect(dwell.reason).toContain('below minimum readable');

    const layout = validateCardLayout(card, { format: 'long', durationSeconds: 1.0 });
    expect(layout.ok).toBe(false);
  });

  it('compacts dense stat-chart cards to fit Short dwell windows without altering numbers, or returns null when un-fittable', () => {
    const dense: EditorialCardSpec = {
      kind: 'stat-chart',
      title: 'Treasury Tax Collection Across Provinces',
      subtitle: 'Measured across imperial trade routes in silver coinage',
      unit: 'silver coins',
      items: [
        { label: 'Northern Province Grain', value: 42, displayValue: '42M' },
        { label: 'Eastern Harbor Customs', value: 89, displayValue: '89M', highlight: true },
        { label: 'Southern Caravan Tolls', value: 31, displayValue: '31M' },
        { label: 'Western Mines Tribute', value: 19, displayValue: '19M' },
      ],
    };
    expect(countCardWords(dense)).toBeGreaterThan(20);
    expect(validateCardDwell(dense, 3.2).ok).toBe(false);

    const compacted = compactCardForDwell(dense, 3.2);
    expect(compacted).not.toBeNull();
    expect(validateCardDwell(compacted!, 3.2).ok).toBe(true);
    if (compacted?.kind === 'stat-chart') {
      expect(compacted.items.map((i) => i.displayValue)).toEqual(['42M', '89M']);
    }

    // Extreme 1.5s window cannot fit any readable multi-item chart -> returns null cleanly
    expect(compactCardForDwell(dense, 1.5)).toBeNull();

    // 15-word Long-form stat-chart at 5.08s preserves all 3 items by trimming optional metadata/title
    const fifteenWord: EditorialCardSpec = {
      kind: 'stat-chart',
      title: 'Promotion Financial Breakdown',
      subtitle: 'UK Division 1992',
      items: [
        { label: 'Vacuum Purchase', value: 100, displayValue: '£100' },
        { label: 'Flight Value', value: 600, displayValue: '£600' },
        { label: 'Total Loss', value: 48, displayValue: '£48M', highlight: true },
      ],
    };
    expect(countCardWords(fifteenWord)).toBe(15);
    expect(validateCardDwell(fifteenWord, 5.08).ok).toBe(false);
    const fitLong = compactCardForDwell(fifteenWord, 5.08);
    expect(fitLong).not.toBeNull();
    expect(validateCardDwell(fitLong!, 5.08).ok).toBe(true);
    if (fitLong?.kind === 'stat-chart') {
      expect(fitLong.items.map((i) => i.displayValue)).toEqual(['£100', '£600', '£48M']);
    }
  });

  it('rejects overflowing text instead of clipping silently', () => {
    const card: EditorialCardSpec = {
      kind: 'chapter-slate',
      title: 'A '.repeat(80).trim(),
    };
    const res = validateCardLayout(card, { format: 'short' });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain('overflows');
    }
  });

  it('keeps place-date-lower-third outside Shorts caption band, hook band, and player controls', () => {
    const zones = getCardSafeZones({ width: 1080, height: 1920, format: 'short', captionsEnabled: true });
    for (const position of ['bottom', 'top'] as const) {
      const card: EditorialCardSpec = {
        kind: 'place-date-lower-third',
        place: 'Harbor Archive',
        date: '14 October',
        position,
      };
      const res = validateCardLayout(card, { format: 'short', captionsEnabled: true });
      expect(res.ok).toBe(true);
      if (res.ok) {
        const box = res.boundingBoxes[0];
        expect(boxesOverlap(box, zones.captionBand!)).toBe(false);
        expect(boxesOverlap(box, zones.hookBand!)).toBe(false);
        expect(boxesOverlap(box, zones.topControlBand)).toBe(false);
        expect(boxesOverlap(box, zones.bottomControlBand)).toBe(false);
      }
    }
  });

  it('enforces >= 360px preview legibility on all 5 card kinds for long and short', () => {
    const cards: EditorialCardSpec[] = [
      { kind: 'chapter-slate', chapterNumber: 1, title: 'The Turning Point', subtitle: 'How one letter changed the record' },
      { kind: 'place-date-lower-third', place: 'Northern Station', date: 'Winter 1924' },
      { kind: 'quote-highlight', quote: 'We checked every ledger twice before signing.', attribution: 'Chief Clerk', highlightSpan: 'every ledger twice' },
      { kind: 'prompt-output', title: 'Draft vs Revision', labelA: 'Before', textA: 'Generic wide shot of a room.', labelB: 'After', textB: 'Candlelit desk with sealed envelope.' },
      {
        kind: 'timeline',
        title: 'Sequence of Events',
        items: [
          { marker: '09:00', label: 'Gate opened' },
          { marker: '11:30', label: 'Vault checked', highlight: true },
          { marker: '14:15', label: 'Report filed' },
        ],
      },
    ];
    for (const format of ['long', 'short'] as const) {
      for (const card of cards) {
        const res = validateCardLayout(card, { format });
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.phone360Px).toBeGreaterThanOrEqual(8.0);
        }
      }
    }
  });

  it('rejects overflowing prompt-output title, timeline title, and timeline marker', () => {
    const longTitle = 'Very Long Editorial Comparison Title That Exceeds Two Wrapped Lines Easily';
    const promptOverflow = validateCardLayout(
      {
        kind: 'prompt-output',
        title: longTitle,
        labelA: 'A',
        textA: 'Short A',
        labelB: 'B',
        textB: 'Short B',
      },
      { format: 'short' },
    );
    expect(promptOverflow.ok).toBe(false);

    const markerOverflow = validateCardLayout(
      {
        kind: 'timeline',
        items: [
          { marker: 'ExtremelyLongMarkerText', label: 'First step' },
          { marker: 'Step 2', label: 'Second step' },
        ],
      },
      { format: 'long' },
    );
    expect(markerOverflow.ok).toBe(false);
  });

  it('validates stat-chart and split-compare in both long and short formats and rejects invalid chart values', () => {
    const statCard = {
      kind: 'stat-chart' as const,
      title: 'Metric Comparison',
      unit: 'USD',
      items: [
        { label: 'Tier A', value: 120, displayValue: '$120' },
        { label: 'Tier B', value: 340, displayValue: '$340', highlight: true },
        { label: 'Tier C', value: 210, displayValue: '$210' },
      ],
    };
    const splitCard = {
      kind: 'split-compare' as const,
      title: 'Before vs After',
      left: { badge: 'Before', heading: 'Manual', body: 'Slow single-pass process with manual checks.', tone: 'muted' as const },
      right: { badge: 'After', heading: 'Automated', body: 'Deterministic multi-layer checks in seconds.', tone: 'accent' as const },
    };

    for (const format of ['long', 'short'] as const) {
      const statRes = validateCardLayout(statCard, { format });
      expect(statRes.ok).toBe(true);
      if (statRes.ok) expect(statRes.phone360Px).toBeGreaterThanOrEqual(8.0);

      const splitRes = validateCardLayout(splitCard, { format });
      expect(splitRes.ok).toBe(true);
      if (splitRes.ok) expect(splitRes.phone360Px).toBeGreaterThanOrEqual(8.0);

      const mapRes = validateCardLayout(
        {
          kind: 'map-route',
          title: 'Transit Path',
          waypoints: [
            { label: 'Origin', lat: 41.9, lon: 12.5 },
            { label: 'Arrival', lat: 48.8, lon: 2.3, highlight: true },
          ],
          connectRoute: true,
        },
        { format },
      );
      expect(mapRes.ok).toBe(true);
      if (mapRes.ok) expect(mapRes.phone360Px).toBeGreaterThanOrEqual(8.0);
    }

    const nanChart = validateCardLayout(
      {
        kind: 'stat-chart',
        items: [
          { label: 'A', value: Number.NaN, displayValue: 'N/A' },
          { label: 'B', value: 10, displayValue: '10' },
        ],
      },
      { format: 'long' },
    );
    expect(nanChart.ok).toBe(false);

    const zeroChart = validateCardLayout(
      {
        kind: 'stat-chart',
        items: [
          { label: 'A', value: 0, displayValue: '0' },
          { label: 'B', value: 10, displayValue: '10' },
        ],
      },
      { format: 'short' },
    );
    expect(zeroChart.ok).toBe(false);

    const overflowValueChart = validateCardLayout(
      {
        kind: 'stat-chart',
        items: [
          { label: 'A', value: 10, displayValue: '1234567890123' },
          { label: 'B', value: 20, displayValue: '20' },
        ],
      },
      { format: 'short' },
    );
    expect(overflowValueChart.ok).toBe(false);
  });
});
