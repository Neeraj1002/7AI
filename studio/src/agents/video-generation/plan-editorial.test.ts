import { describe, expect, it } from 'vitest';
import { countBilledAiStills, planAiSceneQualities, ProductionPlanSchema, validateEditorialPlanCards } from './plan';
import { MAX_HERO_STILLS_LONG, MAX_HERO_STILLS_SHORT } from '../../ai-visuals/sizes';
import { addScenesToChapters } from './shot-balance';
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

  it('countBilledAiStills falls back to longScenes when stillScenePrompts is undefined', () => {
    expect(
      countBilledAiStills({
        visualSource: 'ai-stills',
        stillScenePrompts: undefined,
        longScenes: [
          { chapterIndex: 0, words: 'one two', prompt: 'p1' },
          { chapterIndex: 0, words: 'three four', prompt: 'p2' },
          { chapterIndex: 0, words: 'five six', prompt: 'p3' },
        ],
        editorialCards: [
          { kind: 'chapter-slate', title: 'Opening' },
          null,
          { kind: 'place-date-lower-third', place: 'Harbor' },
        ],
      }),
    ).toBe(2);
  });

  it('addScenesToChapters remaps editorialCards, continuityGroups, and focalBoxes without duplicating standalone cards', () => {
    const plan = ProductionPlanSchema.parse({
      visualSource: 'ai-stills',
      stockFootageQuery: 'archive',
      stillScenePrompts: ['p0', 'p1'],
      longScenes: [
        { chapterIndex: 0, words: 'word1 word2 word3', prompt: 'p0' },
        { chapterIndex: 0, words: 'word4 word5 word6', prompt: 'p1' },
      ],
      editorialCards: [
        { kind: 'chapter-slate', title: 'Chapter One' },
        null,
      ],
      continuityGroups: [null, 'protagonist'],
      focalBoxes: [null, { x0: 0.1, y0: 0.1, x1: 0.4, y1: 0.4 }],
      captionStyle: 'sentence-grouped',
      audioLayer: 'calm',
      pacingNotes: 'notes',
      rationale: 'rationale',
    });

    const split = addScenesToChapters(
      plan,
      [{ text: 'word1 word2 word3 word4 word5 word6 word7 word8 word9' }],
      [{ chapterIndex: 0, currentCount: 2, neededCount: 4 }],
    );

    expect(split.longScenes).toHaveLength(4);
    expect(split.editorialCards).toHaveLength(4);
    expect(split.continuityGroups).toHaveLength(4);
    expect(split.focalBoxes).toHaveLength(4);
    // Standalone chapter-slate appears only on its original reuse slot, never duplicated onto continuation scenes.
    expect(split.editorialCards?.filter((c) => c?.kind === 'chapter-slate')).toHaveLength(1);
    expect(split.continuityGroups?.filter((g) => g === 'protagonist').length).toBeGreaterThanOrEqual(1);
  });

  it('plans tiered scene qualities with format caps and per-scene USD reservations (Sprint 9 Task 9.5)', () => {
    const shortRes = planAiSceneQualities({
      aiSceneIndexes: [0, 1, 2, 3, 4, 5],
      isLong: false,
      continuityGroups: [null, null, 'hero', 'hero', null, null],
      sceneRequirements: [
        undefined,
        { editorialRole: 'reveal' },
        undefined,
        undefined,
        { editorialRole: 'clue' },
        { editorialRole: 'reveal' },
      ],
    });
    expect(shortRes.qualities.filter((q) => q === 'medium')).toHaveLength(MAX_HERO_STILLS_SHORT);
    // Hook (0) + reveal (1) + clue (4) win the 3 Short medium slots; rest stay low.
    expect(shortRes.qualities[0]).toBe('medium');
    expect(shortRes.qualities[1]).toBe('medium');
    expect(shortRes.qualities[4]).toBe('medium');
    expect(shortRes.qualities[3]).toBe('low');
    expect(shortRes.reservedUsd[0]).toBeGreaterThan(shortRes.reservedUsd[3]);

    const longIndexes = Array.from({ length: 30 }, (_, i) => i);
    const longRes = planAiSceneQualities({
      aiSceneIndexes: longIndexes,
      isLong: true,
      chapterIndexes: longIndexes.map((i) => Math.floor(i / 2)),
      sceneMeanings: longIndexes.map((i) => ({
        sceneId: `${Math.floor(i / 2)}:${i % 2}`,
        narrationSpan: { chapterIndex: Math.floor(i / 2), startWord: 0, endWordExclusive: 5 },
        purpose: i === 5 ? 'emphasis' : 'illustration',
      })),
    });
    expect(longRes.qualities.filter((q) => q === 'medium')).toHaveLength(MAX_HERO_STILLS_LONG);
    expect(longRes.qualities[0]).toBe('medium');
    expect(longRes.qualities[5]).toBe('medium');
  });
});
