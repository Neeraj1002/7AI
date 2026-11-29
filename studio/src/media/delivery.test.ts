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
});
