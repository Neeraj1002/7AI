import { describe, expect, it } from 'vitest';
import { CardPaletteOverrideSchema, resolveChannelConfig } from '../channel-profile';
import { buildSystemPrompt as buildShortPlannerPrompt } from '../agents/video-generation/plan';
import { buildSystemPrompt as buildLongPlannerPrompt } from '../agents/video-generation/plan-long';
import {
  buildEditorialCardPromptSpec,
  DEFAULT_CARD_PALETTE,
  directivesForChapter,
  EDITORIAL_CARD_KINDS,
  findMissingBriefDirectives,
  inspectRawEditorialCardEntries,
  parseBriefVisualDirectives,
  resolveCardPalette,
} from './index';

describe('editorial-cards schema-prompt parity & directive-compiler (Task 9.1)', () => {
  it.each(['short', 'long'] as const)('exposes exact schema specs for all 8 editorialCard kinds in %s planner prompt', (format) => {
    const spec = buildEditorialCardPromptSpec(format);
    for (const kind of EDITORIAL_CARD_KINDS) {
      expect(spec).toContain(`"${kind}"`);
    }
    expect(spec).toContain('NO "compositeMode" field');
    expect(spec).toContain('"value": number (REQUIRED strictly > 0)');
    expect(spec).toContain('"displayValue": string');
    expect(spec).toContain('"badge"');
    expect(spec).toContain('"heading"');
    expect(spec).toContain('"body"');
    expect(spec).toContain('"quote"');
    expect(spec).toContain('"lat"');
    expect(spec).toContain('"lon"');
    expect(spec).toContain('"labelA"');

    const prompt = format === 'short'
      ? buildShortPlannerPrompt('hybrid', 'tense', 8)
      : buildLongPlannerPrompt({});
    for (const kind of EDITORIAL_CARD_KINDS) {
      expect(prompt).toContain(`"${kind}"`);
    }
    expect(prompt).toContain('"displayValue": string');
  });

  it('parses Brief T3-style visualDirectives with chapter hints and ignores negated kinds', () => {
    const directives = parseBriefVisualDirectives([
      'Visuals:',
      '- Ch. 1: Use stat-chart cards comparing upfront pass ($250k) vs $1M/yr burn.',
      '- Ch. 2: Use a timeline card tracking 1981 launch -> 2007 audit -> 2012 settlement.',
      '- Ch. 3: Use a split-compare visual contrasting 1981 terms vs 2007 liability.',
      '- Never use quote-highlight in Ch. 1.',
    ].join('\n'));

    expect(directives.hasDirectives).toBe(true);
    expect(directives.requiredKinds).toEqual(['timeline', 'stat-chart', 'split-compare']);
    expect(directives.requirements.map((r) => [r.kind, r.chapterIndex])).toEqual([
      ['stat-chart', 0],
      ['timeline', 1],
      ['split-compare', 2],
    ]);
    expect(directivesForChapter(directives, 1, 4).map((r) => r.kind)).toEqual(['timeline']);
    // Out-of-bounds chapter maps safely to final chapter
    expect(directivesForChapter(parseBriefVisualDirectives('Ch. 9: Use a map-route card.'), 2, 3).map((r) => r.kind)).toEqual(['map-route']);
  });

  it('reports exact Zod and layout wrap diagnostics rather than silent null', () => {
    const issues = inspectRawEditorialCardEntries([
      {
        location: 'scene_0',
        format: 'long',
        rawCard: {
          kind: 'stat-chart',
          items: [
            { label: 'Upfront Pass', value: 0, displayValue: '$250,000' },
            { label: 'Annual Cost', value: 1000000, displayValue: 'WAY_TOO_LONG_SINGLE_LINE_VALUE' },
          ],
        },
      },
      {
        location: 'scene_1',
        format: 'short',
        rawCard: {
          kind: 'place-date-lower-third',
          place: 'Miami, Florida',
          position: 'bottom',
        },
      },
      {
        location: 'scene_2',
        format: 'long',
        rawCard: null,
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0].location).toBe('scene_0');
    expect(issues[0].reason).toContain('invalid schema');
  });

  it('detects layout overflow on schema-valid cards and flags missing brief directives by chapter', () => {
    const layoutIssues = inspectRawEditorialCardEntries([
      {
        location: 'scene_0',
        format: 'short',
        captionsEnabled: true,
        rawCard: {
          kind: 'stat-chart',
          items: [
            { label: 'A', value: 10, displayValue: 'UNBREAKABLETOKEN12345' },
            { label: 'B', value: 20, displayValue: '20' },
          ],
        },
      },
    ]);
    expect(layoutIssues).toHaveLength(1);
    expect(layoutIssues[0].reason).toContain('layout overflow/violation');

    const directives = parseBriefVisualDirectives('Ch. 1: Use stat-chart cards.\nCh. 2: Use split-compare cards.');
    const missing = findMissingBriefDirectives({
      directives,
      editorialCards: [{ kind: 'stat-chart', items: [{ label: 'A', value: 1, displayValue: '1' }, { label: 'B', value: 2, displayValue: '2' }] }, null],
      sceneChapterIndexes: [0, 1],
      chapterCount: 2,
    });
    expect(missing).toHaveLength(1);
    expect(missing[0].kind).toBe('split-compare');
  });

  it('validates optional per-channel cardPalette overrides cleanly', () => {
    expect(CardPaletteOverrideSchema.safeParse({ accent: '#38BDF8', surface: '#102030' }).success).toBe(true);
    expect(CardPaletteOverrideSchema.safeParse({ accent: 'blue' }).success).toBe(false);
    expect(resolveCardPalette(null)).toEqual(DEFAULT_CARD_PALETTE);
    expect(resolveCardPalette({ accent: '#38BDF8' })).toEqual({ ...DEFAULT_CARD_PALETTE, accent: '#38BDF8' });

    const cfg = resolveChannelConfig({
      profile: { visual: { defaultSource: 'hybrid', cardPalette: { accent: '#38BDF8' } } },
    });
    expect(cfg.visualCardPalette?.accent).toBe('#38BDF8');
  });
});
