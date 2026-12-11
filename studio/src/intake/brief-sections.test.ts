import { describe, it, expect } from 'vitest';
import {
  extractExactMandates,
  isVisualOnlyDirective,
  partitionBriefText,
  resolveBriefParts,
} from './brief-sections';

const WEWORK_BRIEF = `Topic: Forensic breakdown of how WeWork's August 2019 Form S-1 SEC filing exposed the structural mismatch between its $47 billion private valuation and its long-term lease obligations.
Facts: After a SoftBank-led funding round valued The We Company at $47 billion in January 2019, the company filed its Form S-1 registration statement in August 2019 ahead of a planned IPO.
Constraint: Frame strictly as corporate balance-sheet mechanics and governance incentives from public filings; do not speculate on private motives or give investment advice.
Visuals: Use stat-chart cards for 2018 revenue ($1.82B) vs net loss ($1.93B), split-compare for "Long-Term Fixed Leases (~$47B)" vs "Short-Term Flexible Tenants", and a timeline card from Jan 2019 ($47B valuation) to Sep 30, 2019 (S-1 withdrawn) and late 2023 (Chapter 11).`;

describe('partitionBriefText', () => {
  it('separates Visuals directives cleanly from narrativeBrief without truncating long specs', () => {
    const out = partitionBriefText(WEWORK_BRIEF);
    expect(out.narrativeBrief).toContain('Topic: Forensic breakdown');
    expect(out.narrativeBrief).toContain('Facts: After a SoftBank-led funding round');
    expect(out.narrativeBrief).toContain('Constraint: Frame strictly as');
    expect(out.narrativeBrief).not.toContain('Visuals:');
    expect(out.narrativeBrief).not.toContain('stat-chart');
    expect(out.narrativeBrief).not.toContain('split-compare');
    expect(out.narrativeBrief).not.toContain('timeline card');

    expect(out.visualDirectives).toHaveLength(1);
    expect(out.visualDirectives[0]).toContain('stat-chart');
    expect(out.visualDirectives[0]).toContain('split-compare');
    expect(out.visualDirectives[0]).toContain('timeline card');
    expect(out.explicitConstraints).toEqual([
      'Frame strictly as corporate balance-sheet mechanics and governance incentives from public filings; do not speculate on private motives or give investment advice.',
    ]);
  });

  it('captures multi-line Pictures/Editorial cards/SCENE PROPS blocks without losing later facts', () => {
    const raw = [
      'Topic: Airline pass liability.',
      'Pictures:',
      '- Over-still card for Dallas-Fort Worth, 1981',
      '- Compare $250,000 against $1M+ annual loss',
      'Facts: American Airlines launched the pass in 1981.',
      'SCENE PROPS: brass ledger, boarding pass.',
    ].join('\n');

    const out = partitionBriefText(raw);
    expect(out.narrativeBrief).toContain('Facts: American Airlines launched the pass in 1981.');
    expect(out.narrativeBrief).not.toContain('Over-still card');
    expect(out.narrativeBrief).not.toContain('SCENE PROPS');
    expect(out.visualDirectives).toHaveLength(3);
  });

  it('extracts verbatim creator mandates cleanly', () => {
    const raw =
      'Topic: Weights.\nConstraint: First sentence must be exactly: "Two stones sat side by side." Use exact hedge words: "roughly", "about". Must include the word "kilogram".';
    const mandates = extractExactMandates(raw);
    expect(mandates).toEqual({
      firstSentence: 'Two stones sat side by side.',
      exactHedges: ['roughly', 'about'],
      requiredTerms: ['kilogram'],
    });
  });

  it('falls back cleanly for pre-Sprint-8 legacy runs without stored narrativeBrief', () => {
    const resolved = resolveBriefParts({
      briefText: WEWORK_BRIEF,
      intakeParsed: {
        topic: 'WeWork S-1',
        constraints: [
          'Do not give investment advice',
          'Use stat-chart cards for revenue vs loss',
        ],
      },
    });
    expect(resolved.topic).toBe('WeWork S-1');
    expect(resolved.narrativeBrief).not.toContain('stat-chart');
    expect(resolved.visualDirectives[0]).toContain('stat-chart');
    expect(resolved.constraints).toEqual(['Do not give investment advice']);
    expect(isVisualOnlyDirective('Use a timeline card from 2019 to 2023')).toBe(true);
  });

  it('handles header transitions without blank lines, CRLF line endings, bulleted headers, and visual-only briefs safely', () => {
    const crlf = [
      'Topic: Bridge collapse.',
      '- Visuals: Use a split-compare visual of 1940 vs 1950.',
      '- Follow with a timeline card for November 7.',
      'Sources: https://example.com/bridge-report',
      'Constraint: Keep 1940 exact.',
    ].join('\r\n');

    const p = partitionBriefText(crlf);
    expect(p.narrativeBrief).toContain('Topic: Bridge collapse.');
    expect(p.narrativeBrief).toContain('Sources: https://example.com/bridge-report');
    expect(p.narrativeBrief).toContain('Constraint: Keep 1940 exact.');
    expect(p.narrativeBrief).not.toContain('split-compare');
    expect(p.narrativeBrief).not.toContain('timeline card');
    expect(p.visualDirectives).toEqual([
      'Visuals: Use a split-compare visual of 1940 vs 1950.',
      'Follow with a timeline card for November 7.',
    ]);
    expect(p.explicitConstraints).toEqual(['Keep 1940 exact.']);

    // Visual-only edge case falls back non-empty for narrativeBrief while keeping directives
    const visualOnly = partitionBriefText('Visuals: Show a dramatic harbor aerial at dawn.');
    expect(visualOnly.visualDirectives).toEqual(['Visuals: Show a dramatic harbor aerial at dawn.']);
    expect(visualOnly.narrativeBrief).toBe('Visuals: Show a dramatic harbor aerial at dawn.');

    // Missing/nullish briefText in legacy stage/unit fixtures never crashes
    expect(partitionBriefText(undefined).narrativeBrief).toBe('');
    expect(resolveBriefParts({ briefText: undefined, intakeParsed: { topic: 'Fallback', constraints: [] } })).toMatchObject({
      topic: 'Fallback',
      narrativeBrief: '',
      visualDirectives: [],
      constraints: [],
    });
  });

  it('preserves visual mode across blank lines in multi-paragraph Visuals blocks until a narrative or constraint header', () => {
    const raw = [
      'Topic: Tidal barrier gates.',
      'Facts: Two steel arms close across a 400-meter estuary mouth.',
      '',
      'Visuals:',
      'Open with a side-elevation diagram showing high tide outside the gate.',
      '',
      'Then add a stat-chart comparing 1953 surge height vs 1997 barrier crest.',
      '',
      'Sources: https://example.com/estuary-report',
      'Constraint: Cite meters and years explicitly.',
    ].join('\n');

    const out = partitionBriefText(raw);
    expect(out.narrativeBrief).toContain('Topic: Tidal barrier gates.');
    expect(out.narrativeBrief).toContain('Facts: Two steel arms close');
    expect(out.narrativeBrief).toContain('Sources: https://example.com/estuary-report');
    expect(out.narrativeBrief).toContain('Constraint: Cite meters and years explicitly.');
    expect(out.narrativeBrief).not.toContain('side-elevation diagram');
    expect(out.narrativeBrief).not.toContain('stat-chart');
    expect(out.narrativeBrief).not.toContain('1953 surge height');
    expect(out.visualDirectives).toEqual([
      'Open with a side-elevation diagram showing high tide outside the gate.',
      'Then add a stat-chart comparing 1953 surge height vs 1997 barrier crest.',
    ]);
    expect(out.explicitConstraints).toEqual(['Cite meters and years explicitly.']);
  });

  it('strips inline Visuals headers from Topic, Facts, and Constraint lines without leaking directives', () => {
    const raw = [
      'Topic: Concrete arch dam cooling pipes. Visuals: Show a cross-section with cold-water coils.',
      'Constraint: Keep figures in degrees Celsius; Editorial cards: timeline from 1931 to 1936.',
      'Facts: Embedded 1-inch steel pipes carried chilled water through curing blocks.',
    ].join('\n');

    const out = partitionBriefText(raw);
    expect(out.narrativeBrief).toContain('Topic: Concrete arch dam cooling pipes.');
    expect(out.narrativeBrief).toContain('Constraint: Keep figures in degrees Celsius');
    expect(out.narrativeBrief).toContain('Facts: Embedded 1-inch steel pipes');
    expect(out.narrativeBrief).not.toContain('Visuals:');
    expect(out.narrativeBrief).not.toContain('cross-section');
    expect(out.narrativeBrief).not.toContain('Editorial cards:');
    expect(out.narrativeBrief).not.toContain('timeline from 1931');
    expect(out.visualDirectives).toEqual([
      'Visuals: Show a cross-section with cold-water coils.',
      'Editorial cards: timeline from 1931 to 1936.',
    ]);
    expect(out.explicitConstraints).toEqual(['Keep figures in degrees Celsius']);
  });
});
