import type { DirectionPresetKey } from '../channel-direction/presets';
import { voiceDirection } from './registry';

// Layer 3 (creative direction preset) spoken delivery cues.
// Craft-level vocal pacing and tone only; no channel names, niche words, or topics.
export const PRESET_DELIVERY_CUES: Record<DirectionPresetKey, string | null> = {
  history: 'Measured documentary cadence, steady and unhurried, letting turning points land.',
  'story-first': 'Calm, grounded storyteller, clear and curious, with natural breath between beats.',
  explainer: 'Clear, approachable, steady step-by-step pacing, lively without hype.',
  'puzzle-reveal': 'Attentive, deliberate pacing, with a slight pause before conclusions and reveals.',
  neutral: null,
};

export function resolveNarrationDirection(params: {
  explicitDirection?: string | null;
  voice?: string | null;
  presetKey?: DirectionPresetKey | string | null;
  chapterIndex?: number;
  chapterCount?: number;
  scenePurposes?: string[];
}): string | null {
  const explicit = params.explicitDirection?.trim();
  if (explicit) return explicit;

  const catalogDirection = voiceDirection(params.voice);
  if (catalogDirection) return catalogDirection;

  if (!params.presetKey) return null;
  const baseCue = PRESET_DELIVERY_CUES[params.presetKey as DirectionPresetKey] ?? null;
  if (!baseCue) return null;

  const hasReveal = params.scenePurposes?.some((p) => p === 'reveal' || p === 'clue');
  if (hasReveal && params.presetKey !== 'puzzle-reveal') {
    return `${baseCue} Give clues and reveals a brief, deliberate pause.`;
  }
  return baseCue;
}
