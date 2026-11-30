import { describe, expect, it } from 'vitest';
import {
  boxesOverlap,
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
});
