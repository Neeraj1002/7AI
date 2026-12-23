// Sprint 4 Task 9 (R5.1): the two still sizes the image model is asked for. Portrait is the
// value Shorts have always used (unchanged). Landscape is the closest fixed size to 16:9 on
// the GPT image models (3:2); the long-form render scales and centre-crops it to 1920x1080,
// leaving room for the zoom. Sprint 4 Task 11 owns the model and may change these values if
// its measurements show another size is better.
export const STILL_SIZE_PORTRAIT = '1024x1536' as const;
export const STILL_SIZE_LANDSCAPE = '1536x1024' as const;

export type StillSize = typeof STILL_SIZE_PORTRAIT | typeof STILL_SIZE_LANDSCAPE;

export const STILL_QUALITY_DEFAULT = 'low' as const;
export const STILL_QUALITY_HERO = 'medium' as const;
export type StillQuality = typeof STILL_QUALITY_DEFAULT | typeof STILL_QUALITY_HERO;
export const STILL_QUALITY = STILL_QUALITY_DEFAULT;

export const MAX_HERO_STILLS_SHORT = 3;
// P4-T4: 12 -> 3. On a 600 s explainer the `medium` tier ($0.050 vs $0.013 `low`) is reserved for the hook
// frame plus up to two reveal anchors; routine continuity anchors and chapter openers render at `low`.
export const MAX_HERO_STILLS_LONG = 3;

export type SceneQualityReason = {
  isHook?: boolean;
  isChapterStart?: boolean;
  isContinuityAnchor?: boolean;
  purpose?: string | null;
  editorialRole?: string | null;
};

/**
 * Selects a bounded subset of key visual beats to generate at `medium` ("hero") quality
 * while leaving routine supporting scenes at `low` quality.
 * Guarantees index 0 (opening hook) is prioritized first, followed by reveals/clues,
 * emphasis/continuity anchors, and chapter openers up to the format cap.
 */
export function resolveSceneQualities(params: {
  count: number;
  isLong: boolean;
  maxHeroStills?: number;
  reasons?: SceneQualityReason[];
}): StillQuality[] {
  const { count, isLong } = params;
  if (count <= 0) return [];
  const cap = Math.max(
    0,
    Math.min(count, params.maxHeroStills ?? (isLong ? MAX_HERO_STILLS_LONG : MAX_HERO_STILLS_SHORT)),
  );
  const out = new Array<StillQuality>(count).fill(STILL_QUALITY_DEFAULT);
  if (cap === 0) return out;

  const score = (i: number): number => {
    const r = params.reasons?.[i];
    const role = r?.editorialRole?.toLowerCase() ?? '';
    const purpose = r?.purpose?.toLowerCase() ?? '';
    if (i === 0 || r?.isHook) return 5;
    if (role === 'reveal' || role === 'clue') return 4;
    if (purpose === 'emphasis' || r?.isContinuityAnchor) return 3;
    if (r?.isChapterStart) return 2;
    return 0;
  };

  const ranked = Array.from({ length: count }, (_, i) => ({ i, s: score(i) }))
    .filter((entry) => entry.s > 0)
    .sort((a, b) => (b.s !== a.s ? b.s - a.s : a.i - b.i));

  for (let k = 0; k < Math.min(cap, ranked.length); k += 1) {
    out[ranked[k].i] = STILL_QUALITY_HERO;
  }
  return out;
}
