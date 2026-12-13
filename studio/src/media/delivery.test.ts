import { describe, it, expect } from 'vitest';
import { PRESET_DELIVERY_CUES, resolveNarrationDirection } from './delivery';

describe('resolveNarrationDirection', () => {
  it('prefers explicit direction over catalog voice direction and preset', () => {
    expect(
      resolveNarrationDirection({
        explicitDirection: 'Crisp and urgent.',
        voice: 'ballad-documentary',
        presetKey: 'history',
      }),
    ).toBe('Crisp and urgent.');
  });

  it('prefers catalog voice direction over preset cue when no explicit override is given', () => {
    expect(
      resolveNarrationDirection({
        voice: 'ballad-documentary',
        presetKey: 'explainer',
      }),
    ).toMatch(/Calm documentary narrator/);
  });

  it('derives neutral craft-level cue from presetKey when voice has no catalog direction', () => {
    expect(resolveNarrationDirection({ voice: 'coral', presetKey: 'history' })).toBe(PRESET_DELIVERY_CUES.history);
    expect(resolveNarrationDirection({ voice: 'coral', presetKey: 'story-first' })).toBe(PRESET_DELIVERY_CUES['story-first']);
    expect(resolveNarrationDirection({ voice: 'coral', presetKey: 'explainer' })).toBe(PRESET_DELIVERY_CUES.explainer);
    expect(resolveNarrationDirection({ voice: 'coral', presetKey: 'puzzle-reveal' })).toBe(PRESET_DELIVERY_CUES['puzzle-reveal']);
    expect(resolveNarrationDirection({ voice: 'coral', presetKey: 'neutral' })).toBeNull();
  });

  it('adds a subtle clue/reveal pause note when scenePurposes include clue or reveal on non-puzzle presets', () => {
    const cue = resolveNarrationDirection({
      voice: 'coral',
      presetKey: 'story-first',
      scenePurposes: ['setup', 'clue'],
    });
    expect(cue).toContain('clues and reveals');
  });

  it('varies delivery direction across chapterIndex and causalRole for multi-chapter explainers', () => {
    const ch0 = resolveNarrationDirection({
      voice: 'coral',
      presetKey: 'explainer',
      chapterIndex: 0,
      chapterCount: 4,
      causalRole: 'Hook puzzle',
    });
    const ch1 = resolveNarrationDirection({
      voice: 'coral',
      presetKey: 'explainer',
      chapterIndex: 1,
      chapterCount: 4,
      causalRole: 'Physical mechanism',
    });
    const ch2 = resolveNarrationDirection({
      voice: 'coral',
      presetKey: 'explainer',
      chapterIndex: 2,
      chapterCount: 4,
      causalRole: 'System failure turning point',
    });
    const ch3 = resolveNarrationDirection({
      voice: 'coral',
      presetKey: 'explainer',
      chapterIndex: 3,
      chapterCount: 4,
      causalRole: 'Engineering resolution',
    });
    expect(new Set([ch0, ch1, ch2, ch3]).size).toBe(4);
  });
});
