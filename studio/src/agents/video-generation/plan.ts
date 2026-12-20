import type { ResolvedDirection } from '../../channel-profile/resolve';
import { z } from 'zod';
import { callLLM, CallLedger, describeJsonError, extractJsonText, type LLMResponse, type RetryGuard } from '../../llm';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import { llmCallsContext, llmUsageContext } from '../../run-pipeline/stage-failure';
import { MOOD_TAGS } from '../../audio-bed';
import { QUALITY_SPEC } from './quality-spec';
import { PACING_INTENTS, type PacingIntent } from './pacing';
export { PACING_INTENTS, type PacingIntent };
import {
  buildEditorialCardPromptSpec,
  EditorialCardSpecSchema,
  findMissingBriefDirectives,
  formatDirectiveComplianceError,
  inspectRawEditorialCardEntries,
  parseBriefVisualDirectives,
  validateCardLayout,
  type CardDiagnostic,
  type CardFormat,
  type EditorialCardSpec,
} from '../../editorial-cards';
import {
  extractChannelTextRestrictions,
  resolveAllScenePolicies,
  SceneRequirementSchema,
  TextPolicyConflictError,
  type ChannelTextPolicyInput,
  type SceneRequirementInput,
} from './text-policy';
import {
  resolveSceneQualities,
  type SceneQualityReason,
  type StillQuality,
} from '../../ai-visuals/sizes';
import {
  resolveAiVisualsPurpose,
  resolveImagePricing,
  resolvePlanningStillUsd,
} from '../../ai-visuals/registry';
import { buildShortPlannerSystemPrompt as buildSystemPrompt } from '../../prompts/system-prompts';
export { buildShortPlannerSystemPrompt as buildSystemPrompt } from '../../prompts/system-prompts';

// Video Generation's production-planning step — Week 4 Task 1, implementing
// docs/decisions/VIDEO_GENERATION_LOOP_AND_VISUAL_STRATEGY.md Section 2. This
// is the "actual decision to make" the decision doc identifies as missing:
// attempt 1 decides on its own; a regen attempt (attempt 2+) gets the prior
// video_review/Gate 2 fixNotes and must concretely respond to them, instead
// of re-running an identical deterministic pipeline. Kept in its own file
// (not folded into index.ts) since it's a real LLM call with its own prompt
// and schema — index.ts stays the deterministic assembly half.

export const CAPTION_STYLES = ['word-flash', 'phrase-grouped', 'sentence-grouped'] as const;
export type CaptionStyle = (typeof CAPTION_STYLES)[number];

// Sprint 2 Task 2 (E2) — a genuinely different content-generation path, not
// a parameter (MVP_PART2_MULTI_USER_AND_FLEXIBLE_CREATION.md Section 2):
// 'stock-footage' is today's only option (real Pexels footage);
// 'ai-stills' is AI-generated stills animated Ken-Burns-style
// (studio/src/ai-visuals/). Full generative AI video is deliberately NOT a
// third option here — see KNOWN_ISSUES_AND_BLOCKERS.md §6.
export const VISUAL_SOURCES = ['hybrid', 'stock-footage', 'ai-stills'] as const;
export type VisualSource = (typeof VISUAL_SOURCES)[number];

export const VISUAL_KINDS = ['ai-still', 'stock-clip', 'editorial-card', 'motion-diagram'] as const;
export type VisualKind = (typeof VISUAL_KINDS)[number];

export const CHAPTER_TRANSITIONS = ['hard-cut', 'dip-to-black', 'cross-dissolve'] as const;
export type ChapterTransition = (typeof CHAPTER_TRANSITIONS)[number];

export function resolveSceneVisualKind(params: {
  visualSource: VisualSource;
  plannedKind?: VisualKind;
  isCritical?: boolean;
  hasEditorialCard?: boolean;
  allowCriticalStockOverride?: boolean;
  allowStockBroll?: boolean;
  purpose?: ScenePurpose;
}): VisualKind {
  if (params.hasEditorialCard) return 'editorial-card';
  if (params.isCritical && !params.allowCriticalStockOverride) {
    return params.plannedKind === 'editorial-card' ? 'editorial-card' : 'ai-still';
  }
  if (params.visualSource === 'ai-stills') {
    return params.plannedKind === 'editorial-card' ? 'editorial-card' : 'ai-still';
  }
  if (params.visualSource === 'stock-footage') {
    return 'stock-clip';
  }
  if (params.plannedKind === 'stock-clip') {
    const stockAllowed =
      params.allowStockBroll === true ||
      (params.allowStockBroll !== false &&
        (params.purpose === 'context' || params.purpose === 'transition'));
    return stockAllowed ? 'stock-clip' : 'ai-still';
  }
  return params.plannedKind ?? 'ai-still';
}

const STOCK_QUERY_STOP_WORDS = new Set([
  'a', 'an', 'the', 'in', 'on', 'at', 'of', 'to', 'for', 'with', 'from', 'by', 'as', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'and', 'or', 'that', 'this', 'these', 'those', 'into',
  'over', 'near', 'under', 'across', 'through', 'between', 'around', 'their', 'his', 'her', 'its',
]);

/**
 * Resolves a concise visual search query for hybrid `stock-clip` scenes without leaking raw
 * spoken narration fragments (`scene.words`) into stock-footage search APIs.
 */
export function deriveVisualStockQuery(params: {
  stockQuery?: string | null;
  prompt?: string | null;
  fallbackTopic?: string | null;
}): string {
  const explicit = params.stockQuery?.trim();
  if (explicit) return explicit.slice(0, 80);

  const rawPrompt = (params.prompt ?? '')
    .replace(/\b(wide|close-up|medium|aerial|establishing|still|composition|framing|documentary|cinematic|editorial|scene|rendering|illustration|showing|depicting|view)\b/gi, ' ')
    .replace(/[^\w\s-]/g, ' ');
  const keywords = rawPrompt
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOCK_QUERY_STOP_WORDS.has(w.toLowerCase()));
  if (keywords.length >= 2) {
    return keywords.slice(0, 4).join(' ').slice(0, 80);
  }
  const topic = params.fallbackTopic?.trim();
  return topic ? topic.slice(0, 80) : 'documentary establishing scene';
}

/**
 * Computes per-scene quality tiers (`'medium'` on capped hero beats, `'low'` otherwise)
 * alongside matching per-scene reservation estimates.
 */
export function planAiSceneQualities(params: {
  aiSceneIndexes: number[];
  isLong: boolean;
  chapterIndexes?: number[];
  continuityGroups?: Array<string | null | undefined>;
  sceneMeanings?: SceneMeaning[];
  sceneRequirements?: Array<{ editorialRole?: string } | undefined>;
}): { qualities: StillQuality[]; reservedUsd: number[] } {
  const { aiSceneIndexes, isLong } = params;
  if (aiSceneIndexes.length === 0) return { qualities: [], reservedUsd: [] };

  const seenGroups = new Set<string>();
  const reasons: SceneQualityReason[] = aiSceneIndexes.map((sceneIdx, localIdx) => {
    const group = params.continuityGroups?.[sceneIdx] ?? null;
    const isContinuityAnchor = Boolean(group && !seenGroups.has(group));
    if (group) seenGroups.add(group);
    const chIdx = params.chapterIndexes?.[sceneIdx];
    const prevChIdx = sceneIdx > 0 ? params.chapterIndexes?.[sceneIdx - 1] : undefined;
    const isChapterStart = isLong && chIdx !== undefined && (sceneIdx === 0 || chIdx !== prevChIdx);
    return {
      isHook: sceneIdx === 0 || localIdx === 0,
      isChapterStart,
      isContinuityAnchor,
      purpose: params.sceneMeanings?.[sceneIdx]?.purpose,
      editorialRole: params.sceneRequirements?.[sceneIdx]?.editorialRole,
    };
  });

  const qualities = resolveSceneQualities({
    count: aiSceneIndexes.length,
    isLong,
    reasons,
  });
  const pricing = resolveImagePricing(resolveAiVisualsPurpose('still-generation').model);
  const reservedUsd = qualities.map((quality) =>
    resolvePlanningStillUsd(pricing, { landscape: isLong, quality }),
  );
  return { qualities, reservedUsd };
}

// Sprint 2 Task 3 (F1) — right alongside visualSource, same production-plan
// object, same reasoning: a real content choice, not inferred from prose.
// 'none' is a first-class, fully valid choice (a quiet fact-explainer Short
// may genuinely want no bed) — never treated as an incomplete plan.
export const AUDIO_LAYERS = [...MOOD_TAGS, 'none'] as const;
export type AudioLayer = (typeof AUDIO_LAYERS)[number];

export const SCENE_PURPOSES = ['context', 'illustration', 'explanation', 'emphasis', 'transition', 'reconstruction', 'unspecified'] as const;
export type ScenePurpose = (typeof SCENE_PURPOSES)[number];
export const SceneMeaningSchema = z.object({
  sceneId: z.string().regex(/^(0|[1-9]\d*):(0|[1-9]\d*)$/),
  narrationSpan: z.object({ chapterIndex: z.number().int().min(0), startWord: z.number().int().min(0), endWordExclusive: z.number().int().min(0) }),
  purpose: z.enum(SCENE_PURPOSES),
});
export type SceneMeaning = z.infer<typeof SceneMeaningSchema>;

export const FocalBoxSchema = z.object({
  x0: z.number().min(0).max(1),
  y0: z.number().min(0).max(1),
  x1: z.number().min(0).max(1),
  y1: z.number().min(0).max(1),
});
export type FocalBoxPlan = z.infer<typeof FocalBoxSchema>;

export const ProductionPlanSchema = z
  .object({
    visualSource: z.enum(VISUAL_SOURCES),
    // Used only when visualSource === 'stock-footage' — still always asked
    // for (even on an 'ai-stills' plan) so the LLM's output shape doesn't
    // change based on which branch it picked, simpler than a discriminated
    // union for a field that's simply ignored on the other branch.
    stockFootageQuery: z.string().min(1),
    // Sprint 4 Task 8 (R5) — a shot list: one query per story beat (3-8), so the
    // stock path shows several distinct clips instead of one looped clip.
    // Optional so old stage outputs and the regen path stay valid; when absent,
    // the single stockFootageQuery above is the fallback.
    stockFootageQueries: z
      .array(z.string().min(1))
      .min(QUALITY_SPEC.stock.minBeats)
      .max(QUALITY_SPEC.stock.maxBeats)
      .optional(),
    // Used only when visualSource === 'ai-stills' — one image-generation
    // scene prompt per still, in on-screen order. Required by the
    // refinement below exactly when visualSource is 'ai-stills'.
    stillScenePrompts: z.array(z.string().min(1)).optional(),
    // Sprint 4 Task 9 (R5.3): long-form only. One entry per still: the chapter it belongs to (0-based),
    // the opening words of the narration it illustrates (so image timing follows the voice), and its
    // prompt. stillScenePrompts holds the same prompts, flattened, so readers of the old field still work.
    longScenes: z
      .array(z.object({
        chapterIndex: z.number().int().min(0),
        words: z.string().min(1),
        prompt: z.string().min(1),
        pacingIntent: z.enum(PACING_INTENTS).optional(),
        visualKind: z.enum(VISUAL_KINDS).optional(),
        stockQuery: z.string().min(1).optional(),
      }))
      .optional(),
    shortScenes: z
      .array(z.object({
        words: z.string().min(1),
        prompt: z.string().min(1).optional(),
        stockQuery: z.string().min(1).optional(),
        pacingIntent: z.enum(PACING_INTENTS).optional(),
        visualKind: z.enum(VISUAL_KINDS).optional(),
        minReadableSeconds: z.number().positive().optional(),
      }))
      .optional(),
    chapterTransitions: z.array(z.enum(CHAPTER_TRANSITIONS)).optional(),
    // Optional for valid legacy plans; the application owns IDs/spans and only the model may
    // choose a purpose from the small enum. Never use this array to allocate scene slots.
    sceneMeanings: z.object({ version: z.literal(1), scenes: z.array(SceneMeaningSchema) }).optional(),
    // Sprint 6 Task 7: optional typed scene requirements (identity, critical elements, editorial role,
    // exact strings + placement, prohibited elements, resolved textMode, clue/reveal pairing + min dwell).
    // Legacy plans omit this and receive defaults without inventing critical details.
    sceneRequirements: z.array(SceneRequirementSchema).optional(),
    // Sprint 6 Task 10: optional per-scene editorial cards (P17/G7), continuity groups (G8), and focal boxes.
    editorialCards: z.array(z.union([EditorialCardSpecSchema, z.null()])).optional(),
    continuityGroups: z.array(z.union([z.string().trim().min(1).max(60), z.null()])).optional(),
    focalBoxes: z.array(z.union([FocalBoxSchema, z.null()])).optional(),
    captionStyle: z.enum(CAPTION_STYLES),
    audioLayer: z.enum(AUDIO_LAYERS),
    pacingNotes: z.string().min(1),
    rationale: z.string().min(1),
  })
  .refine(
    (plan) => plan.visualSource !== 'ai-stills' || (plan.stillScenePrompts?.length ?? 0) > 0,
    { message: 'stillScenePrompts must be a non-empty array when visualSource is "ai-stills"', path: ['stillScenePrompts'] },
  )
  .refine(
    (plan) =>
      plan.visualSource !== 'hybrid' ||
      (plan.stillScenePrompts?.length ?? 0) > 0 ||
      (plan.longScenes?.length ?? 0) > 0 ||
      (plan.shortScenes?.length ?? 0) > 0 ||
      (plan.stockFootageQueries?.length ?? 0) > 0,
    { message: 'hybrid plans must include at least one scene or query array', path: ['visualSource'] },
  )
  .superRefine((plan, ctx) => {
    if (!plan.sceneMeanings) return;
    const scenes = plan.longScenes ?? [];
    if (plan.sceneMeanings.scenes.length !== scenes.length || plan.stillScenePrompts?.length !== scenes.length) {
      ctx.addIssue({ code: 'custom', path: ['sceneMeanings'], message: 'Scene meaning, long scene and flattened prompt counts must agree' });
      return;
    }
    const slots = new Map<number, number>();
    let previousChapter = -1;
    let previousEnd = 0;
    scenes.forEach((scene, i) => {
      const meaning = plan.sceneMeanings!.scenes[i];
      const slot = slots.get(scene.chapterIndex) ?? 0;
      if (scene.chapterIndex < previousChapter
        || meaning.sceneId !== `${scene.chapterIndex}:${slot}`
        || meaning.narrationSpan.chapterIndex !== scene.chapterIndex
        || meaning.narrationSpan.endWordExclusive < meaning.narrationSpan.startWord
        || (scene.chapterIndex === previousChapter && meaning.narrationSpan.startWord !== previousEnd)
        || (scene.chapterIndex !== previousChapter && meaning.narrationSpan.startWord !== 0)
        || plan.stillScenePrompts![i] !== scene.prompt) {
        ctx.addIssue({ code: 'custom', path: ['sceneMeanings', 'scenes', i], message: 'Scene ID, ordered span and prompt must match the existing scene slot' });
      }
      slots.set(scene.chapterIndex, slot + 1);
      previousChapter = scene.chapterIndex;
      previousEnd = meaning.narrationSpan.endWordExclusive;
    });
  });
export type ProductionPlan = z.infer<typeof ProductionPlanSchema>;

export function isStandaloneEditorialCard(card: EditorialCardSpec | null | undefined): boolean {
  return Boolean(
    card &&
      card.kind !== 'place-date-lower-third' &&
      (!('compositeMode' in card) || card.compositeMode !== 'over-still'),
  );
}

export function countBilledAiStills(
  plan: Pick<ProductionPlan, 'visualSource' | 'stillScenePrompts' | 'longScenes' | 'shortScenes' | 'editorialCards'>,
): number {
  if (plan.visualSource === 'stock-footage') return 0;
  const total = plan.stillScenePrompts?.length ?? plan.longScenes?.length ?? plan.shortScenes?.length ?? 0;
  let billed = 0;
  for (let i = 0; i < total; i += 1) {
    if (isStandaloneEditorialCard(plan.editorialCards?.[i])) continue;
    const kind = plan.longScenes?.[i]?.visualKind ?? plan.shortScenes?.[i]?.visualKind;
    if (plan.visualSource === 'hybrid' && (kind === 'stock-clip' || kind === 'motion-diagram')) continue;
    billed += 1;
  }
  return billed;
}

export function validateEditorialPlanCards(
  plan: Pick<ProductionPlan, 'editorialCards'>,
  format: CardFormat,
  policy?: ChannelTextPolicyInput,
  captionsEnabled = true,
): void {
  if (!plan.editorialCards?.length) return;
  for (let i = 0; i < plan.editorialCards.length; i += 1) {
    const card = plan.editorialCards[i];
    if (!card) continue;
    if (policy?.banAllOnScreenText) {
      throw new TextPolicyConflictError([
        {
          sceneId: `scene_${i}`,
          reason: `Editorial card (${card.kind}) is forbidden when channel policy bans all on-screen text`,
          restriction: 'banAllOnScreenText',
        },
      ]);
    }
    const res = validateCardLayout(card, { format, captionsEnabled });
    if (!res.ok) {
      throw new NonTransientStageError(`Editorial card at scene ${i} (${card.kind}) failed layout validation: ${res.reason}`);
    }
  }
}
// sanctioned script's word count (TTS hasn't run yet at planning time):
// ~2.7 words/s narration, one still per ~2.5s, clamped to 6-20. Replaces the
// old fixed "3-6" (one still every ~5-6s, slow for Shorts). A channel profile's
// own secondsPerStill (Sprint 4 Task 3, R10) overrides this default.
export function estimateStillCount(scriptText: string): number {
  const words = scriptText.split(/\s+/).filter((w) => w.length > 0).length;
  const seconds = words / QUALITY_SPEC.pacing.wordsPerSecond;
  const raw = Math.ceil(seconds / QUALITY_SPEC.pacing.secondsPerStill);
  return Math.min(QUALITY_SPEC.pacing.maxStills, Math.max(QUALITY_SPEC.pacing.minStills, raw));
}

// Sprint 4 Task 3 (R10): a profile's secondsPerStill overrides the Task 8 default.
// Computed from the resolved target length (TTS has not run yet at planning
// time); bounded 3-20 whatever the profile asks for. undefined when unset, so
// the planner keeps estimateStillCount's default.
export const PROFILE_STILL_COUNT_MIN = 3;
export const PROFILE_STILL_COUNT_MAX = 20;
export function computeDesiredStillCount(
  targetSeconds: number,
  secondsPerStill: number | null | undefined,
): number | undefined {
  if (!secondsPerStill || secondsPerStill <= 0) return undefined;
  return Math.min(
    PROFILE_STILL_COUNT_MAX,
    Math.max(PROFILE_STILL_COUNT_MIN, Math.ceil(targetSeconds / secondsPerStill)),
  );
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeShortScenes(
  raw: unknown,
  stillScenePrompts: unknown,
  stockFootageQueries: unknown,
  stockFootageQuery: unknown,
): Array<{
  words: string;
  prompt?: string;
  stockQuery?: string;
  pacingIntent?: PacingIntent;
  visualKind?: VisualKind;
  minReadableSeconds?: number;
}> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const prompts = Array.isArray(stillScenePrompts) ? stillScenePrompts : undefined;
  const queries = Array.isArray(stockFootageQueries) ? stockFootageQueries : undefined;
  const normalized: Array<{
    words: string;
    prompt?: string;
    stockQuery?: string;
    pacingIntent?: PacingIntent;
    visualKind?: VisualKind;
    minReadableSeconds?: number;
  }> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined;
    const entry = item as Record<string, unknown>;
    const words =
      nonEmptyString(entry.words) ??
      nonEmptyString(entry.spokenWords) ??
      nonEmptyString(entry.anchor) ??
      nonEmptyString(entry.cue) ??
      nonEmptyString(entry.stockQuery) ??
      nonEmptyString(entry.prompt) ??
      nonEmptyString(prompts?.[i]) ??
      nonEmptyString(queries?.[i]) ??
      nonEmptyString(stockFootageQuery);
    if (!words) return undefined;
    const prompt = nonEmptyString(entry.prompt);
    const stockQuery = nonEmptyString(entry.stockQuery);
    const pacingIntent =
      typeof entry.pacingIntent === 'string' && (PACING_INTENTS as readonly string[]).includes(entry.pacingIntent)
        ? (entry.pacingIntent as PacingIntent)
        : undefined;
    const visualKind =
      typeof entry.visualKind === 'string' && (VISUAL_KINDS as readonly string[]).includes(entry.visualKind)
        ? (entry.visualKind as VisualKind)
        : undefined;
    const minReadableSeconds =
      typeof entry.minReadableSeconds === 'number' &&
      Number.isFinite(entry.minReadableSeconds) &&
      entry.minReadableSeconds > 0
        ? entry.minReadableSeconds
        : undefined;
    normalized.push({
      words,
      ...(prompt !== undefined && { prompt }),
      ...(stockQuery !== undefined && { stockQuery }),
      ...(pacingIntent !== undefined && { pacingIntent }),
      ...(visualKind !== undefined && { visualKind }),
      ...(minReadableSeconds !== undefined && { minReadableSeconds }),
    });
  }
  return normalized;
}

function normalizeOptionalArray<T>(
  raw: unknown,
  normalizeItem: (item: unknown) => T | null,
): Array<T | null> | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const normalized = raw.map(normalizeItem);
  return normalized.some((item) => item !== null) ? normalized : undefined;
}

// The shot list and optional per-scene arrays are best-effort planning data, not worth
// failing the whole stage over: stockFootageQueries too long is truncated to the cap or
// dropped when too short; shortScenes / editorialCards / continuityGroups / focalBoxes
// with malformed or ambiguous LLM entries are normalized or dropped cleanly.
export function normalizeShotList(parsed: unknown): unknown {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return parsed;
  const record = { ...(parsed as Record<string, unknown>) };

  if ('stockFootageQueries' in record) {
    const list = Array.isArray(record.stockFootageQueries)
      ? record.stockFootageQueries.filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
      : [];
    if (list.length >= QUALITY_SPEC.stock.minBeats) {
      record.stockFootageQueries = list.slice(0, QUALITY_SPEC.stock.maxBeats);
    } else {
      delete record.stockFootageQueries;
    }
  }

  if ('shortScenes' in record) {
    const shortScenes = normalizeShortScenes(
      record.shortScenes,
      record.stillScenePrompts,
      record.stockFootageQueries,
      record.stockFootageQuery,
    );
    if (shortScenes) {
      record.shortScenes = shortScenes;
    } else {
      delete record.shortScenes;
    }
  }

  if ('editorialCards' in record) {
    const editorialCards = normalizeOptionalArray(record.editorialCards, (item) => {
      const res = EditorialCardSpecSchema.safeParse(item);
      return res.success ? res.data : null;
    });
    if (editorialCards) {
      record.editorialCards = editorialCards;
    } else {
      delete record.editorialCards;
    }
  }

  if ('continuityGroups' in record) {
    const continuityGroups = normalizeOptionalArray(record.continuityGroups, (item) =>
      typeof item === 'string' && item.trim().length > 0 ? item.trim().slice(0, 60) : null,
    );
    if (continuityGroups) {
      record.continuityGroups = continuityGroups;
    } else {
      delete record.continuityGroups;
    }
  }

  if ('focalBoxes' in record) {
    const focalBoxes = normalizeOptionalArray(record.focalBoxes, (item) => {
      const res = FocalBoxSchema.safeParse(item);
      return res.success ? res.data : null;
    });
    if (focalBoxes) {
      record.focalBoxes = focalBoxes;
    } else {
      delete record.focalBoxes;
    }
  }

  return record;
}

// Per the decision doc's Section 5 ("Exact caption style Path A should
// default to — something other than one-word-flash, to stop tripping review
// on presentation artifacts — left for implementation"): the prompt actively
// steers attempt 1 away from word-flash as a *default*, while still allowing
// it as a deliberate choice. word-flash's known failure mode (a
// midpoint-sampled review frame landing mid-word) is named explicitly so a
// regen attempt that got fixNotes about exactly this can connect the dots.
const BRIEF_VISUAL_CUES_MAX_CHARS = 800;
const BRIEF_VISUAL_CUE_LINE_RE =
  /\b(pictures?|visuals?|editorial[- ]?cards?|place-date-lower-third|split-compare|stat-chart|map-route|timeline|quote-highlight|prompt-output|chapter-slate|over-still|clue|reveal)\b/i;
const BRIEF_NON_VISUAL_PREFIX_RE = /^(sources?|fact\s*table|facts)\s*:/i;

/**
 * Extracts bounded visual/editorial-card cues from raw `briefText` so the video
 * planner sees `Pictures:` and card instructions without paying token overhead
 * for fact tables, URLs, or script constraints.
 */
export function extractBriefVisualCues(briefText?: string | null): string | undefined {
  if (!briefText) return undefined;
  const lines = briefText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !BRIEF_NON_VISUAL_PREFIX_RE.test(line))
    .filter((line) => BRIEF_VISUAL_CUE_LINE_RE.test(line));
  if (lines.length === 0) return undefined;
  const joined = lines.join('\n');
  return joined.length > BRIEF_VISUAL_CUES_MAX_CHARS
    ? `${joined.slice(0, BRIEF_VISUAL_CUES_MAX_CHARS - 3)}...`
    : joined;
}

/**
 * Resolves full untruncated visual/card directives for the planner, preferring
 * partitioned `intakeParsed.visualDirectives` over the legacy regex fallback.
 */
export function resolvePlannerVisualCues(params: {
  briefVisualCues?: string;
  visualDirectives?: string[];
}): string | undefined {
  if (params.visualDirectives?.length) {
    const joined = params.visualDirectives.map((line) => line.trim()).filter(Boolean).join('\n');
    if (joined) return joined;
  }
  const fallback = params.briefVisualCues?.trim();
  return fallback || undefined;
}

function reconcileShortEditorialVisualKinds(plan: ProductionPlan): ProductionPlan {
  if (!plan.shortScenes?.length) return plan;
  let changed = false;
  const shortScenes = plan.shortScenes.map((scene, i) => {
    if (scene.visualKind === 'editorial-card' && !plan.editorialCards?.[i]) {
      changed = true;
      const fallbackKind: VisualKind =
        plan.visualSource === 'hybrid' && scene.stockQuery ? 'stock-clip' : 'ai-still';
      return { ...scene, visualKind: fallbackKind };
    }
    return scene;
  });
  return changed ? { ...plan, shortScenes } : plan;
}

function safeUsageContext(llm: LLMResponse, calls: LLMResponse[]) {
  const validCalls = calls.filter((c) => Boolean(c.usage));
  return {
    ...(llm.usage ? llmUsageContext(llm) : {}),
    ...(validCalls.length ? llmCallsContext(validCalls) : {}),
  };
}

function enforceShortPlanOverrides(
  initialPlan: ProductionPlan,
  llm: LLMResponse,
  calls: LLMResponse[],
  params: {
    visualSourceOverride?: VisualSource;
    audioLayerOverride?: AudioLayer;
    sceneRequirements?: SceneRequirementInput[];
    channelPolicy: ReturnType<typeof extractChannelTextRestrictions>;
  },
): ProductionPlan {
  let plan = reconcileShortEditorialVisualKinds(initialPlan);
  if (params.visualSourceOverride && plan.visualSource !== params.visualSourceOverride) {
    if (params.visualSourceOverride === 'ai-stills' && (plan.stillScenePrompts?.length ?? 0) === 0) {
      throw new NonTransientStageError(
        `Video production planning ignored the requested visualSource override ('ai-stills') and provided no stillScenePrompts to recover with`,
        undefined,
        { ...llmUsageContext(llm), ...llmCallsContext(calls) },
      );
    }
    plan = { ...plan, visualSource: params.visualSourceOverride };
  }
  if (params.audioLayerOverride && plan.audioLayer !== params.audioLayerOverride) {
    plan = { ...plan, audioLayer: params.audioLayerOverride };
  }
  const rawReqs = params.sceneRequirements ?? plan.sceneRequirements?.map((r) => ({
    ...r,
    suggestedTextMode: r.textMode,
  }));
  if (rawReqs?.length) {
    plan = { ...plan, sceneRequirements: resolveAllScenePolicies(rawReqs, params.channelPolicy) };
  }
  return plan;
}

export async function planVideoProduction(params: {
  direction?: ResolvedDirection;
  scriptText: string;
  topic: string;
  briefVisualCues?: string;
  visualDirectives?: string[];
  fixNotes?: string;
  previousPlan?: ProductionPlan;
  // Sprint 2 Task 2 (E2) — an explicit per-run choice (resolved by the
  // caller from PipelineRun.creationOptions.visualSource) that the LLM is
  // instructed to honor. Enforced again, deterministically, after the LLM
  // responds (see below) — this feeds a real YouTube disclosure-policy
  // flag downstream (E4: the flag is Yes when any picture is AI-generated,
  // hot-fix #138), so it can't be left to prompt-following alone.
  visualSourceOverride?: VisualSource;
  // Sprint 2 Task 3 (F1) — same resolution-order pattern: an explicit
  // per-run choice always wins, else the planning LLM decides.
  audioLayerOverride?: AudioLayer;
  // Sprint 4 Task 3 (R10): replaces estimateStillCount when set.
  desiredStillCount?: number;
  // LLM Registry task (R5): the stage's budget check, asked before every extra provider call.
  retryGuard?: RetryGuard;
  // Sprint 6 Task 7: channel text-policy inputs & optional typed scene requirements.
  visualNegativePrompt?: string | null;
  safetyNegatives?: boolean;
  sceneRequirements?: SceneRequirementInput[];
}): Promise<{ plan: ProductionPlan; llm: LLMResponse; calls?: LLMResponse[] }> {
  const channelPolicy = extractChannelTextRestrictions({
    visualNegativePrompt: params.visualNegativePrompt,
    scriptGuide: params.direction?.note ?? null,
    safetyNegatives: params.safetyNegatives,
  });
  if (params.sceneRequirements?.length) {
    resolveAllScenePolicies(params.sceneRequirements, channelPolicy);
  }
  const previousPlanBlock =
    params.fixNotes && params.previousPlan
      ? `\n\n<previous_plan>\n${JSON.stringify({
          visualSource: params.previousPlan.visualSource,
          captionStyle: params.previousPlan.captionStyle,
          audioLayer: params.previousPlan.audioLayer,
          stockFootageQuery: params.previousPlan.stockFootageQuery,
          ...(params.previousPlan.stockFootageQueries?.length && {
            stockFootageQueries: params.previousPlan.stockFootageQueries,
          }),
          ...(params.previousPlan.stillScenePrompts?.length && {
            stillScenePrompts: params.previousPlan.stillScenePrompts,
          }),
          ...(params.previousPlan.shortScenes?.length && {
            shortScenes: params.previousPlan.shortScenes,
          }),
        })}\n</previous_plan>`
      : '';
  const attemptContext = params.fixNotes
    ? `This is a REGENERATION attempt. The previous attempt failed review for this reason:\n${params.fixNotes}\nYour plan must concretely change whatever caused that failure.${previousPlanBlock}`
    : `This is the first attempt for this run — no prior feedback exists yet. Decide independently.`;

  const resolvedVisualCues = resolvePlannerVisualCues(params);
  const directives = parseBriefVisualDirectives(resolvedVisualCues);
  const visualCuesBlock = resolvedVisualCues
    ? `\n\n${
        directives.hasDirectives
          ? 'Required visual/card directives from the brief (you MUST compile valid matching "editorialCards" entries using the exact schemas; approved narration always takes factual priority):'
          : 'Optional visual/card cues from the brief (reference data only; approved narration always takes priority over brief cues):'
      }\n<brief-visual-cues>\n${resolvedVisualCues.replace(/<\/brief-visual-cues>/gi, '<\\/brief-visual-cues>')}\n</brief-visual-cues>`
    : '';

  const system = buildSystemPrompt(
    params.visualSourceOverride,
    params.audioLayerOverride,
    params.desiredStillCount ?? estimateStillCount(params.scriptText),
    params.direction,
  );
  const baseUserMessage = `Topic: ${params.topic}\nScript: ${params.scriptText}${visualCuesBlock}\n\n${attemptContext}`;
  const calls: LLMResponse[] = [];
  const ledger = new CallLedger({ guard: params.retryGuard });
  let repairPrompt: string | undefined;
  let lastRawReply = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (attempt > 1 && repairPrompt) {
      const taken = await ledger.take('video-production-planning', 'bad-json');
      if (!taken.ok) {
        const reason = taken.why === 'budget' ? taken.detail : 'the extra-call allowance for this plan was used';
        const last = calls[calls.length - 1]!;
        throw new NonTransientStageError(
          `Video production editorial-card compilation failed and could not retry (${reason}): ${repairPrompt}`,
          undefined,
          safeUsageContext(last, calls),
        );
      }
    }

    const messages =
      attempt > 1 && repairPrompt
        ? [
            { role: 'user' as const, content: baseUserMessage },
            { role: 'assistant' as const, content: lastRawReply },
            {
              role: 'user' as const,
              content:
                `Your previous plan failed editorial-card / directive compilation: ${repairPrompt}\n` +
                `Fix ONLY the invalid or missing "editorialCards" entries while keeping the other scenes and narration alignment valid.\n` +
                `${buildEditorialCardPromptSpec('short')}\n` +
                `Reply with ONLY the complete corrected JSON object.`,
            },
          ]
        : [{ role: 'user' as const, content: baseUserMessage }];

    const llm = await callLLM({
      purpose: 'video-production-planning',
      system,
      messages,
      ...(attempt === 1 ? { retryGuard: params.retryGuard } : { ledger }),
    });
    calls.push(llm);
    lastRawReply = llm.text;

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(extractJsonText(llm.text));
    } catch (error) {
      throw new NonTransientStageError(
        `Video production planning did not return valid JSON (${describeJsonError(error)})`,
        error,
        safeUsageContext(llm, calls),
      );
    }

    const rawRecord =
      parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)
        ? (parsedJson as Record<string, unknown>)
        : undefined;
    const rawCardIssues: CardDiagnostic[] = Array.isArray(rawRecord?.editorialCards)
      ? inspectRawEditorialCardEntries(
          rawRecord.editorialCards.map((rawCard, idx) => ({
            location: `editorialCards[${idx}]`,
            rawCard,
            format: 'short' as const,
            captionsEnabled: true,
          })),
        )
      : [];

    const result = ProductionPlanSchema.safeParse(normalizeShotList(parsedJson));
    if (!result.success) {
      throw new NonTransientStageError(
        `Production plan failed schema validation: ${result.error.message}`,
        undefined,
        safeUsageContext(llm, calls),
      );
    }

    const plan = enforceShortPlanOverrides(result.data, llm, calls, {
      visualSourceOverride: params.visualSourceOverride,
      audioLayerOverride: params.audioLayerOverride,
      sceneRequirements: params.sceneRequirements,
      channelPolicy,
    });

    const missingDirectives = findMissingBriefDirectives({
      directives,
      editorialCards: plan.editorialCards,
    });
    const layoutIssues: CardDiagnostic[] = [];
    if (plan.editorialCards?.length) {
      for (let i = 0; i < plan.editorialCards.length; i += 1) {
        const card = plan.editorialCards[i];
        if (!card) continue;
        const check = validateCardLayout(card, { format: 'short', captionsEnabled: true });
        if (!check.ok) {
          layoutIssues.push({ location: `editorialCards[${i}]`, kind: card.kind, reason: check.reason });
        }
      }
    }

    const combinedCardIssues = [
      ...rawCardIssues.filter((iss) =>
        directives.hasDirectives || (rawRecord?.shortScenes as Array<{ visualKind?: unknown }> | undefined)?.[Number(iss.location.match(/\d+/)?.[0] ?? -1)]?.visualKind === 'editorial-card',
      ),
      ...layoutIssues,
    ];

    if (attempt === 1 && (missingDirectives.length > 0 || combinedCardIssues.length > 0)) {
      repairPrompt = formatDirectiveComplianceError({
        cardIssues: combinedCardIssues,
        missingDirectives,
      });
      continue;
    }

    validateEditorialPlanCards(plan, 'short', channelPolicy);
    if (missingDirectives.length > 0 || (directives.hasDirectives && rawCardIssues.length > 0 && missingDirectives.length > 0)) {
      throw new NonTransientStageError(
        `Brief visual directive compilation failed: ${formatDirectiveComplianceError({ cardIssues: rawCardIssues, missingDirectives })}`,
        undefined,
        safeUsageContext(llm, calls),
      );
    }
    if (rawCardIssues.length > 0) {
      console.warn(`[plan] dropped unsolicited malformed editorialCards entries: ${rawCardIssues.map((i) => `${i.location}: ${i.reason}`).join('; ')}`);
    }

    return calls.length > 1 ? { plan, llm, calls } : { plan, llm };
  }

  throw new Error('unreachable');
}
