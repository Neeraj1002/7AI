import { describe, expect, it } from 'vitest';
import { countBilledAiStills, ProductionPlanSchema, validateEditorialPlanCards } from './plan';
import { TextPolicyConflictError } from './text-policy';
import { estimateRunCost } from '../../run-pipeline/cost-estimate';

describe('editorial cards planning & costing (Sprint 6 Task 10, R2)', () => {
  it('validates ProductionPlan with editorialCards, continuityGroups, and focalBoxes', () => {
    const plan = ProductionPlanSchema.parse({
      visualSource: 'ai-stills',
      stockFootageQuery: 'archive room',
      stillScenePrompts: [
        'Chapter slate placeholder',
        'Investigator entering the archive',
        'Investigator examining ledger',
        'Harbor dock at dawn',
      ],
      editorialCards: [
        { kind: 'chapter-slate', chapterNumber: 1, title: 'The Missing Ledger' },
        null,
        { kind: 'quote-highlight', quote: 'Every page was accounted for.', attribution: 'Clerk' },
        { kind: 'place-date-lower-third', place: 'North Dock', date: '1924' },
      ],
      continuityGroups: [null, 'investigator', null, null],
      focalBoxes: [null, { x0: 0.2, y0: 0.2, x1: 0.6, y1: 0.7 }, null, null],
      captionStyle: 'sentence-grouped',
      audioLayer: 'calm',
      pacingNotes: 'Mix editorial slates with anchored stills.',
      rationale: 'Test plan',
    });

    // 2 standalone cards (chapter-slate, quote-highlight) cost $0; 1 plain still + 1 lower-third base still = 2 billed stills.
    expect(countBilledAiStills(plan)).toBe(2);
    expect(() => validateEditorialPlanCards(plan, 'long')).not.toThrow();
  });

  it('allows code-drawn cards when only banGeneratedArtText is set, but blocks when banAllOnScreenText is set', () => {
    const plan = {
      editorialCards: [{ kind: 'chapter-slate' as const, title: 'Opening' }],
    };
    expect(() => validateEditorialPlanCards(plan, 'long', { banGeneratedArtText: true })).not.toThrow();
    expect(() => validateEditorialPlanCards(plan, 'long', { banAllOnScreenText: true })).toThrow(TextPolicyConflictError);
  });

  it('reduces estimated stillCount and stillsUsd for standalone editorial cards', () => {
    const base = estimateRunCost({ videoKind: 'long', targetSeconds: 600 });
    const withCards = estimateRunCost({ videoKind: 'long', targetSeconds: 600, editorialCardCount: 10 });
    expect(withCards.breakdown.stillCount).toBe(base.breakdown.stillCount - 10);
    expect(withCards.breakdown.stillsUsd).toBeLessThan(base.breakdown.stillsUsd);
  });
});
