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

function arcCueForChapter(params: {
  chapterIndex: number;
  chapterCount?: number;
  causalRole?: string;
  scenePurposes?: string[];
  presetKey?: DirectionPresetKey | string | null;
}): string | null {
  const { chapterIndex, chapterCount, causalRole, scenePurposes, presetKey } = params;
  const total = Math.max(1, chapterCount ?? 1);
  const hasReveal = scenePurposes?.some((p) => p === 'reveal' || p === 'clue');
  const roleLower = (causalRole ?? '').toLowerCase();

  if (chapterIndex === 0) {
    return 'Open with crisp hook urgency and concrete contrast, pulling the listener directly into the central puzzle.';
  }
  if (
    hasReveal ||
    /\b(?:turn|fail|collaps|breach|limit|crisis|revers|risk|conflict)[a-z]*\b/.test(roleLower)
  ) {
    return presetKey === 'puzzle-reveal'
      ? 'Lean into the turning point with measured gravity and clear pause before the consequence.'
      : 'Give clues, failures, and turning points deliberate weight and a brief beat before the consequence.';
  }
  if (total > 1 && chapterIndex >= total - 1) {
    return 'Deliver the closing synthesis with grounded authority and unhurried clarity, letting the final takeaway land.';
  }
  return 'Keep mechanism steps crisp and conversational, leaning slightly into concrete numbers and physical constraints.';
}

export function resolveNarrationDirection(params: {
  explicitDirection?: string | null;
  voice?: string | null;
  presetKey?: DirectionPresetKey | string | null;
  chapterIndex?: number;
  chapterCount?: number;
  scenePurposes?: string[];
  causalRole?: string;
}): string | null {
  const explicit = params.explicitDirection?.trim();
  if (explicit) return explicit;

  const catalogDirection = voiceDirection(params.voice);
  if (catalogDirection) return catalogDirection;

  if (!params.presetKey) return null;
  const baseCue = PRESET_DELIVERY_CUES[params.presetKey as DirectionPresetKey] ?? null;
  if (!baseCue) return null;

  if (params.chapterIndex !== undefined) {
    const arcCue = arcCueForChapter({
      chapterIndex: params.chapterIndex,
      chapterCount: params.chapterCount,
      causalRole: params.causalRole,
      scenePurposes: params.scenePurposes,
      presetKey: params.presetKey,
    });
    if (arcCue) {
      return `${baseCue} ${arcCue}`;
    }
  }

  const hasReveal = params.scenePurposes?.some((p) => p === 'reveal' || p === 'clue');
  if (hasReveal && params.presetKey !== 'puzzle-reveal') {
    return `${baseCue} Give clues and reveals a brief, deliberate pause.`;
  }
  return baseCue;
}
