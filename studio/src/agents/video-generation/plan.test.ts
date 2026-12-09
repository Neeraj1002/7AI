import { describe, it, expect, vi, beforeEach } from 'vitest';

const llmMock = vi.hoisted(() => ({
  callLLM: vi.fn(),
}));

vi.mock('../../llm', async (orig) => ({
  ...(await orig<typeof import('../../llm')>()),
  callLLM: llmMock.callLLM,
}));

import { buildSystemPrompt, estimateStillCount, normalizeShotList, planVideoProduction, ProductionPlanSchema } from './plan';

const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');

describe('estimateStillCount (Sprint 4 Task 8, R6)', () => {
  it('a 120-word script requests ~18 stills; a 60-word script ~9', () => {
    expect(estimateStillCount(words(120))).toBe(18);
    expect(estimateStillCount(words(60))).toBe(9);
  });

  it('clamps to 6 at the low end and 20 at the high end', () => {
    expect(estimateStillCount(words(5))).toBe(6);
    expect(estimateStillCount('')).toBe(6);
    expect(estimateStillCount(words(400))).toBe(20);
  });

  it('ignores repeated whitespace when counting words', () => {
    expect(estimateStillCount(`  ${words(60).replace(/ /g, '   ')}\n`)).toBe(9);
  });
});

describe('normalizeShotList (R5)', () => {
  const base = { visualSource: 'stock-footage', stockFootageQuery: 'ocean' };

  it('passes plans without a shot list through untouched (old stage outputs stay valid)', () => {
    expect(normalizeShotList(base)).toEqual(base);
  });

  it('drops a too-short list so the single-query fallback is used', () => {
    expect(normalizeShotList({ ...base, stockFootageQueries: ['a', 'b'] })).toEqual(base);
  });

  it('truncates a too-long list to the 8-beat cap', () => {
    const out = normalizeShotList({ ...base, stockFootageQueries: Array.from({ length: 11 }, (_, i) => `q${i}`) }) as {
      stockFootageQueries: string[];
    };
    expect(out.stockFootageQueries).toHaveLength(8);
  });

  it('a plan with a 3-8 shot list validates against the schema', () => {
    const plan = {
      ...base,
      stockFootageQueries: ['ocean waves', 'coral reef', 'diver silhouette'],
      captionStyle: 'phrase-grouped',
      audioLayer: 'calm',
      pacingNotes: 'n',
      rationale: 'r',
    };
    expect(ProductionPlanSchema.safeParse(normalizeShotList(plan)).success).toBe(true);
  });
});

describe('shortScenes & optional array defensive normalization', () => {
  const basePlan = {
    visualSource: 'ai-stills',
    stockFootageQuery: 'ocean waves',
    stillScenePrompts: ['First scene still', 'Second scene still'],
    captionStyle: 'phrase-grouped',
    audioLayer: 'calm',
    pacingNotes: 'Steady pacing',
    rationale: 'Fits narration',
  };

  beforeEach(() => {
    llmMock.callLLM.mockReset();
  });

  it('normalizes numeric words in shortScenes and passes planVideoProduction without throwing', async () => {
    llmMock.callLLM.mockResolvedValueOnce({
      text: JSON.stringify({
        ...basePlan,
        shortScenes: [
          { words: 12, pacingIntent: 'hook-fast', minReadableSeconds: 1.8 },
          { words: 9, visualKind: 'stock-clip', stockQuery: 'stormy sea horizon' },
        ],
      }),
      model: 'test-model',
      provider: 'test',
    });

    const { plan } = await planVideoProduction({
      topic: 'Ocean currents',
      scriptText: 'Deep beneath the ocean surface, powerful currents move heat around the planet.',
    });

    expect(plan.shortScenes).toEqual([
      { words: 'First scene still', pacingIntent: 'hook-fast', minReadableSeconds: 1.8 },
      { words: 'stormy sea horizon', visualKind: 'stock-clip', stockQuery: 'stormy sea horizon' },
    ]);
  });

  it('falls back through spokenWords, anchor, cue, stockQuery, prompt, stillScenePrompts, stockFootageQueries, stockFootageQuery', () => {
    const out = normalizeShotList({
      ...basePlan,
      stockFootageQueries: ['beat one', 'beat two', 'beat three'],
      shortScenes: [
        { words: 5, spokenWords: 'from spoken words' },
        { words: '', anchor: 'from anchor' },
        { cue: 'from cue' },
        { words: 0, stockQuery: 'from stock query' },
        { words: null, prompt: 'from prompt' },
        { words: 10 },
      ],
    }) as { shortScenes?: Array<{ words: string }> };

    expect(out.shortScenes?.map((s) => s.words)).toEqual([
      'from spoken words',
      'from anchor',
      'from cue',
      'from stock query',
      'from prompt',
      'ocean waves',
    ]);
  });

  it('drops shortScenes when an entry cannot yield a non-empty words string or when not a non-empty array', () => {
    const droppedNonObject = normalizeShotList({
      ...basePlan,
      stockFootageQuery: '',
      stillScenePrompts: [],
      shortScenes: ['bad-entry'],
    }) as Record<string, unknown>;
    expect('shortScenes' in droppedNonObject).toBe(false);

    const droppedEmpty = normalizeShotList({
      ...basePlan,
      shortScenes: [],
    }) as Record<string, unknown>;
    expect('shortScenes' in droppedEmpty).toBe(false);
  });

  it('normalizes or drops malformed editorialCards, continuityGroups, and focalBoxes', () => {
    const out = normalizeShotList({
      ...basePlan,
      editorialCards: [{ invalid: true }, null],
      continuityGroups: [123, '  hero-ship  ', ''],
      focalBoxes: [{ x0: 2, y0: 0, x1: 1, y1: 1 }, { x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.9 }],
    }) as Record<string, unknown>;

    expect('editorialCards' in out).toBe(false);
    expect(out.continuityGroups).toEqual([null, 'hero-ship', null]);
    expect(out.focalBoxes).toEqual([null, { x0: 0.1, y0: 0.2, x1: 0.8, y1: 0.9 }]);
    expect(ProductionPlanSchema.safeParse(out).success).toBe(true);
  });
});

describe('Short planner Layer 2 prompt guidance (R3)', () => {
  it('instructs hybrid and ai-stills runs to populate 1–2 editorialCards and exact 3–6 word shortScenes anchors without channel literals', () => {
    const prompt = buildSystemPrompt(undefined, undefined, 8);
    expect(prompt).toContain('populate "editorialCards" for 1–2 matching scene slots');
    expect(prompt).toContain('"quote-highlight"');
    expect(prompt).toContain('"map-route"');
    expect(prompt).toContain('"timeline"');
    expect(prompt).toContain('"stat-chart"');
    expect(prompt).toContain('"split-compare"');
    expect(prompt).toContain('3–6 exact consecutive spoken words');
    expect(prompt).toContain('NEVER a word count number');
    expect(prompt).toContain('keep every unaffected scene');
  });
});

describe('Short planner previousPlan reuse on fixNotes retries (R2)', () => {
  beforeEach(() => {
    llmMock.callLLM.mockReset();
  });

  it('serializes previousPlan in <previous_plan> when fixNotes is present and preserves stillCacheKey on unchanged scenes', async () => {
    const { stillCacheKey } = await import('../../ai-visuals/cache');
    const previousPlan = {
      visualSource: 'ai-stills' as const,
      stockFootageQuery: 'ocean waves',
      stillScenePrompts: ['Scene zero prompt', 'Scene one prompt', 'Scene two prompt'],
      captionStyle: 'word-flash' as const,
      audioLayer: 'calm' as const,
      pacingNotes: 'Steady',
      rationale: 'Attempt 1',
    };
    const updatedPlan = {
      ...previousPlan,
      stillScenePrompts: ['Scene zero prompt', 'Scene one repaired prompt', 'Scene two prompt'],
      captionStyle: 'phrase-grouped' as const,
      rationale: 'Fixed scene 1 and caption style',
    };
    llmMock.callLLM.mockResolvedValueOnce({
      text: JSON.stringify(updatedPlan),
      model: 'test-model',
      provider: 'test',
    });

    const { plan } = await planVideoProduction({
      topic: 'Ocean',
      scriptText: 'Ocean script',
      fixNotes: 'Scene 1 had an artifact; switch off word-flash.',
      previousPlan,
    });

    const userMsg = llmMock.callLLM.mock.calls[0][0].messages[0].content as string;
    expect(userMsg).toContain('<previous_plan>');
    expect(userMsg).toContain('Scene zero prompt');
    expect(stillCacheKey({ model: 'm', size: '1024x1536', quality: 'low', prompt: plan.stillScenePrompts![0] }))
      .toBe(stillCacheKey({ model: 'm', size: '1024x1536', quality: 'low', prompt: previousPlan.stillScenePrompts[0] }));
    expect(stillCacheKey({ model: 'm', size: '1024x1536', quality: 'low', prompt: plan.stillScenePrompts![2] }))
      .toBe(stillCacheKey({ model: 'm', size: '1024x1536', quality: 'low', prompt: previousPlan.stillScenePrompts[2] }));
  });
});

import { extractBriefVisualCues, resolvePlannerVisualCues } from './plan';

describe('extractBriefVisualCues & resolvePlannerVisualCues', () => {
  it('extracts visual/card instructions while skipping sources/facts and capping length', () => {
    const cues = extractBriefVisualCues([
      'Topic: 1994 Caribbean Cup match.',
      'Pictures: Use a place-date-lower-third card ("Saint Michael, Barbados", "January 27, 1994") and a split-compare card.',
      'Constraint: 110 words.',
      'Facts: 1. Barbados beat Grenada.',
      'Sources: https://example.com/match',
    ].join('\n'));
    expect(cues).toContain('place-date-lower-third');
    expect(cues).toContain('split-compare');
    expect(cues).not.toContain('https://example.com');
    expect(cues).not.toContain('Constraint:');
  });

  it('prefers full untruncated visualDirectives over legacy 800-char extractBriefVisualCues', async () => {
    const directives = [
      'Visuals:',
      `- Ch.1 stat-chart card comparing pass price versus cumulative ticket drain: ${'A'.repeat(450)}`,
      `- Ch.2 split-compare showing 1981 terms vs 2007 audit revocation: ${'B'.repeat(450)}`,
      '- Ch.3 timeline card marking 1981 launch, 1994 companion pass, and 2007 termination.',
    ];
    expect(resolvePlannerVisualCues({ visualDirectives: directives, briefVisualCues: 'fallback' })?.length).toBeGreaterThan(950);
    expect(resolvePlannerVisualCues({ visualDirectives: [], briefVisualCues: 'fallback cue' })).toBe('fallback cue');

    llmMock.callLLM.mockResolvedValueOnce({
      text: JSON.stringify({
        visualSource: 'hybrid',
        stockFootageQuery: 'airport concourse',
        stillScenePrompts: ['Empty departure gate at dawn.', 'Ticket ledger', 'Audit timeline'],
        editorialCards: [
          {
            kind: 'stat-chart',
            title: 'Pass Economics',
            items: [
              { label: 'Pass Price', value: 250, displayValue: '$250K' },
              { label: 'Annual Cost', value: 1000, displayValue: '$1M+' },
            ],
          },
          {
            kind: 'split-compare',
            left: { badge: '1981', heading: 'Unlimited', body: 'Flat upfront fare.' },
            right: { badge: '2007', heading: 'Revoked', body: 'Audit terminated accounts.' },
          },
          {
            kind: 'timeline',
            items: [
              { marker: '1981', label: 'Launch' },
              { marker: '2007', label: 'Audit' },
            ],
          },
        ],
        captionStyle: 'phrase-grouped',
        audioLayer: 'tense',
        pacingNotes: 'Tight',
        rationale: 'Matches directives',
      }),
      model: 'test-model',
      provider: 'test',
    });

    await planVideoProduction({
      topic: 'Lifetime pass',
      scriptText: 'An airline offered an unlimited pass for a quarter million dollars.',
      visualDirectives: directives,
    });

    const userMsg = llmMock.callLLM.mock.calls[0][0].messages[0].content as string;
    expect(userMsg).toContain('<brief-visual-cues>');
    expect(userMsg).toContain('1994 companion pass, and 2007 termination.');
    expect(userMsg).not.toContain('...');
  });

  it('repairs malformed brief-mandated editorialCard in 1 bounded retry instead of silently dropping it', async () => {
    llmMock.callLLM
      .mockResolvedValueOnce({
        text: JSON.stringify({
          visualSource: 'hybrid',
          stockFootageQuery: 'financial ledger',
          stillScenePrompts: ['Desk ledger', 'Boarding gate'],
          editorialCards: [
            { kind: 'stat-chart', items: [{ label: 'Fee', value: 0, displayValue: '$250k' }] },
            null,
          ],
          shortScenes: [
            { words: 'An airline sold', visualKind: 'editorial-card' },
            { words: 'unlimited first class', visualKind: 'ai-still' },
          ],
          captionStyle: 'phrase-grouped',
          audioLayer: 'tense',
          pacingNotes: 'Crisp',
          rationale: 'Draft 1',
        }),
        model: 'test-model',
        provider: 'test',
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          visualSource: 'hybrid',
          stockFootageQuery: 'financial ledger',
          stillScenePrompts: ['Desk ledger', 'Boarding gate'],
          editorialCards: [
            {
              kind: 'stat-chart',
              title: 'Pass vs Burn',
              items: [
                { label: 'Upfront', value: 250, displayValue: '$250k' },
                { label: 'Annual', value: 1000, displayValue: '$1M' },
              ],
            },
            null,
          ],
          shortScenes: [
            { words: 'An airline sold', visualKind: 'editorial-card' },
            { words: 'unlimited first class', visualKind: 'ai-still' },
          ],
          captionStyle: 'phrase-grouped',
          audioLayer: 'tense',
          pacingNotes: 'Crisp',
          rationale: 'Repaired card',
        }),
        model: 'test-model',
        provider: 'test',
      });

    const res = await planVideoProduction({
      topic: 'Lifetime pass',
      scriptText: 'An airline sold unlimited first class passes.',
      visualDirectives: ['Visuals: Use a stat-chart card for fees vs annual loss.'],
    });

    expect(llmMock.callLLM).toHaveBeenCalledTimes(2);
    expect(res.calls).toHaveLength(2);
    expect(res.plan.editorialCards?.[0]?.kind).toBe('stat-chart');
  });

  it('throws NonTransientStageError instead of silently dropping brief-mandated directives after exhausted repair', async () => {
    const noCardReply = {
      text: JSON.stringify({
        visualSource: 'ai-stills',
        stockFootageQuery: 'financial ledger',
        stillScenePrompts: ['Plain brass desk', 'Empty gate'],
        captionStyle: 'phrase-grouped',
        audioLayer: 'tense',
        pacingNotes: 'Crisp',
        rationale: 'Forgot card',
      }),
      model: 'test-model',
      provider: 'test',
      usage: { inputTokens: 100, outputTokens: 50 },
      stopReason: 'stop',
      costUsd: '0.001000',
    };
    llmMock.callLLM.mockResolvedValueOnce(noCardReply).mockResolvedValueOnce(noCardReply);

    await expect(
      planVideoProduction({
        topic: 'Lifetime pass',
        scriptText: 'An airline sold unlimited first class passes.',
        visualDirectives: ['Visuals: Use a split-compare card contrasting 1981 terms vs 2007 cancellation.'],
      }),
    ).rejects.toThrow(/Brief visual directive compilation failed/i);
  });
});
