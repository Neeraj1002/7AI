// Run with the server's vitest: cd studio && npx vitest run --root ../app
import { createElement } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductionIntelligenceCard } from './ProductionIntelligenceCard';
import { buildProductionIntelligenceView, humanizeKey, type ProductionIntelligence } from '../lib/production-intelligence';

vi.mock('react-native', async () => await import('react-native-web'));

const full: ProductionIntelligence = {
  version: 1,
  autonomyMode: 'single_gate',
  autonomyDecisions: [{ verdict: 'auto-angle', rationale: 'Picked the top angle "The valve".', at: null }],
  storyArc: {
    hook: 'A country that should be underwater stays dry.',
    centralQuestion: 'How?',
    chapters: [
      { title: 'The basin', turn: 'Land sinks' },
      { title: 'The pumps', turn: 'Pumps lift water' },
    ],
  },
  research: {
    verifiedFactCount: 12,
    uncertainFactCount: 1,
    sourceCount: 4,
    groundedSourceCount: 3,
    gapCount: 1,
    gaps: ['Cost figure unverified'],
    groundingUsed: true,
  },
  critic: {
    verdict: 'pass',
    overallPass: true,
    scores: [
      { key: 'hookPull', score: 8 },
      { key: 'visualStorytelling', score: 6 },
    ],
    blockingDefects: 0,
    reviewRounds: 2,
  },
  repairs: { actions: 3, rounds: 2, healedShots: 2, escalated: 1, costUsd: 0.012 },
  memory: { applied: ['Quantified paradox opening'], activeHookPatterns: 1, activeHazards: 2, seriesMotifs: 5 },
};

describe('ProductionIntelligenceCard (P4-T2)', () => {
  it('renders story arc, research, critic 10-point scores, self-healing, memory and autonomy decisions', () => {
    const html = renderToStaticMarkup(createElement(ProductionIntelligenceCard, { intelligence: full }));
    expect(html).toContain('Production intelligence');
    expect(html).toContain('Single gate · you approve the finished video');
    expect(html).toContain('A country that should be underwater stays dry.');
    expect(html).toContain('1. The basin');
    expect(html).toContain('12 verified facts · 4 sources (3 read in full) · 1 uncertain');
    expect(html).toContain('! Cost figure unverified');
    expect(html).toContain('Passed · 0 blocking defects · 2 review rounds');
    expect(html).toContain('Hook pull');
    expect(html).toContain('8/10');
    expect(html).toContain('2 shots self-healed in 2 rounds · 1 escalated · $0.01');
    expect(html).toContain('1 channel lesson applied · 5 series motifs carried forward');
    expect(html).toContain('Picked the top angle');
  });

  it('omits itself for legacy runs (null) and for a bible with no sections yet', () => {
    expect(renderToStaticMarkup(createElement(ProductionIntelligenceCard, { intelligence: null }))).toBe('');
    expect(renderToStaticMarkup(createElement(ProductionIntelligenceCard, { intelligence: undefined }))).toBe('');
    const empty: ProductionIntelligence = { ...full, autonomyDecisions: [], storyArc: null, research: null, critic: null, repairs: null, memory: null };
    expect(buildProductionIntelligenceView(empty)).toBeNull();
  });

  it('flags low critic scores and humanizes dimension keys', () => {
    const view = buildProductionIntelligenceView(full)!;
    expect(view.scores).toEqual([
      { label: 'Hook pull', value: '8/10', low: false },
      { label: 'Visual storytelling', value: '6/10', low: true },
    ]);
    expect(humanizeKey('factual_consistency')).toBe('Factual consistency');
  });
});
