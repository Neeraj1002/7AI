import type { ResolvedDirection } from '../../channel-profile/resolve';
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  callLLM,
  CallLedger,
  describeJsonError,
  extractJsonObjectText,
  LLMCutOffError,
  type LLMResponse,
  type RetryGuard,
  resolvePurpose,
} from "../../llm";
import { NonTransientStageError } from "../../run-pipeline/retry-with-backoff";
import { llmUsageContext } from "../../run-pipeline/stage-failure";
import { countWords, type ScriptChapter } from "../script-generation/long-form";
import {
  directivesForChapter,
  EditorialCardSpecSchema,
  findMissingBriefDirectives,
  formatDirectiveComplianceError,
  inspectRawEditorialCardEntries,
  parseBriefVisualDirectives,
  type DirectiveCardRequirement,
  type EditorialCardKind,
  type EditorialCardSpec,
} from "../../editorial-cards";
import {
  AUDIO_LAYERS,
  deriveVisualStockQuery,
  FocalBoxSchema,
  ProductionPlanSchema,
  resolvePlannerVisualCues,
  resolveSceneVisualKind,
  type AudioLayer,
  type FocalBoxPlan,
  type ProductionPlan,
  SCENE_PURPOSES,
  type ScenePurpose,
  type SceneMeaning,
  VISUAL_KINDS,
  type VisualKind,
  type VisualSource,
  validateEditorialPlanCards,
} from "./plan";
import { PACING_INTENTS, type PacingIntent } from "./pacing";
import {
  extractChannelTextRestrictions,
  resolveAllScenePolicies,
  type SceneRequirementInput,
} from "./text-policy";
import { buildLongPlannerSystemPrompt as buildSystemPrompt } from '../../prompts/system-prompts';
export { buildLongPlannerSystemPrompt as buildSystemPrompt } from '../../prompts/system-prompts';

// Sprint 4 Task 9 (R5.2/R5.3): the production plan for a long-form video. Long-form uses AI stills
// only, so there is no visual-source or caption-style decision to make. The planner uses bounded
// batches with full chapter context, checkpoints completed scenes, and is told how
// many stills that chapter gets, and must tie every still to the opening words of the narration it
// illustrates. The still total comes from the target length, never from a fixed cap of 20.

export const LONG_STILL_MIN = 12;
export const LONG_STILL_MAX = 200;
export const LONG_DEFAULT_SECONDS_PER_STILL = 5;
// The output limit comes from the registry ('video-production-planning'); small batches bound recovery
// cost, and a batch the client could not finish even after its one automatic retry is split further.
export const LONG_SCENES_PER_BATCH = 12;

export function longStillCount(
  targetSeconds: number,
  secondsPerStill: number | null | undefined,
): number {
  const per =
    secondsPerStill && secondsPerStill > 0
      ? secondsPerStill
      : LONG_DEFAULT_SECONDS_PER_STILL;
  return Math.min(
    LONG_STILL_MAX,
    Math.max(LONG_STILL_MIN, Math.ceil(targetSeconds / per)),
  );
}

// Splits the total across chapters in proportion to their words (narration time), at least 2 each,
// and exactly `total` overall (largest remainders get the leftover).
export function allocateStillsToChapters(
  chapters: ScriptChapter[],
  total: number,
): number[] {
  const words = chapters.map((c) => Math.max(1, countWords(c.text)));
  const sum = words.reduce((a, b) => a + b, 0);
  const floor = Math.min(2, Math.floor(total / chapters.length));
  const base = words.map((w) => Math.max(floor, Math.floor((w / sum) * total)));
  let diff = total - base.reduce((a, b) => a + b, 0);
  const order = words
    .map((w, i) => ({
      i,
      rem: (w / sum) * total - Math.floor((w / sum) * total),
    }))
    .sort((a, b) => b.rem - a.rem);
  for (let k = 0; diff !== 0; k = (k + 1) % order.length) {
    const i = order[k].i;
    if (diff > 0) {
      base[i] += 1;
      diff -= 1;
    } else if (base[i] > floor) {
      base[i] -= 1;
      diff += 1;
    }
    if (k > 10_000) break;
  }
  return base;
}

export const LONG_PLANNER_CONTRACT_VERSION = 5;
export type LongPlanningInputs = {
  chapters: ScriptChapter[]; topic: string; targetSeconds: number;
  secondsPerStill?: number | null; audioLayerOverride?: AudioLayer;
  visualSource?: VisualSource;
  direction?: ResolvedDirection;
  visualStyle?: string | null; visualNegativePrompt?: string | null; safetyNegatives?: boolean;
  scriptGuide?: string | null; fixNotes?: string;
  previousPlan?: ProductionPlan;
};
export type LongPlanningCallMetadata = {
  contractVersion: number; chapterIndex: number; sceneOffset: number; sceneCount: number;
  requestKind: "initial" | "correction"; requestHash: string; maxTokens: number; reusedSceneCount: number;
  finishReason: string; validationOutcome: string; validationError: string | null;
  recoveryStrategy: "accept" | "correct" | "split" | "escalate";
};
export function batchReplySchema(ids: string[]) {
  return z.object({
    scenes: z.object(Object.fromEntries(ids.map(id => [
      id,
      z.object({
        prompt: z.string().trim().min(1),
        purpose: z.enum(SCENE_PURPOSES),
        editorialCard: EditorialCardSpecSchema.nullable().optional(),
        continuityGroup: z.string().trim().min(1).max(60).nullable().optional(),
        focalBox: FocalBoxSchema.nullable().optional(),
        pacingIntent: z.enum(PACING_INTENTS).nullable().optional(),
        visualKind: z.enum(VISUAL_KINDS).nullable().optional(),
        stockQuery: z.string().trim().min(1).max(120).nullable().optional(),
      }).strict(),
    ]))).strict(),
    audioLayer: z.enum(AUDIO_LAYERS).optional(),
  }).strict();
}
// JSON.parse overwrites duplicate keys. Scan complete property tokens, decoding escaped IDs.
function rejectDuplicateSceneIds(json: string, ids: string[]): void {
  const seen = new Set<string>();
  for (const match of json.matchAll(/"(?:\\.|[^"\\])*"/g)) {
    if (!/^\s*:/.test(json.slice(match.index! + match[0].length))) continue;
    const key = JSON.parse(match[0]) as string;
    if (!ids.includes(key)) continue;
    if (seen.has(key)) throw new Error("duplicate scene ID: " + key);
    seen.add(key);
  }
}

const VALID_EDITORIAL_CARD_KINDS = new Set<string>([
  'chapter-slate',
  'place-date-lower-third',
  'quote-highlight',
  'prompt-output',
  'timeline',
  'map-route',
  'stat-chart',
  'split-compare',
]);

// If the planner invents an unknown editorialCard.kind (or still returns an invalid card on retry),
// drop non-mandated optional cards so an unsolicited flourish does not crash the chapter — while
// protecting brief-mandated card directives so required cards repair or fail loudly instead of vanishing.
export function sanitizeSceneEditorialCards(
  object: unknown,
  dropAnyInvalidCard = false,
  options?: { protectedKinds?: ReadonlySet<EditorialCardKind> },
): void {
  if (!object || typeof object !== "object" || !("scenes" in object)) return;
  const scenes = (object as { scenes?: unknown }).scenes;
  if (!scenes || typeof scenes !== "object") return;
  const protectedKinds = options?.protectedKinds;
  const hasProtected = Boolean(protectedKinds && protectedKinds.size > 0);
  for (const [sceneId, scene] of Object.entries(scenes as Record<string, unknown>)) {
    if (!scene || typeof scene !== "object") continue;
    const sObj = scene as { editorialCard?: unknown; visualKind?: unknown };
    if (!("editorialCard" in sObj) || sObj.editorialCard == null) {
      if (sObj.visualKind === "editorial-card") sObj.visualKind = "ai-still";
      continue;
    }
    const card = sObj.editorialCard;
    const kind = typeof card === "object" && "kind" in card ? (card as { kind?: unknown }).kind : undefined;
    const unknownKind = typeof kind !== "string" || !VALID_EDITORIAL_CARD_KINDS.has(kind);
    const isProtectedKind = typeof kind === "string" && protectedKinds?.has(kind as EditorialCardKind);
    const mayDropThisAttempt = hasProtected
      ? (dropAnyInvalidCard && !isProtectedKind)
      : (unknownKind || dropAnyInvalidCard);
    if (mayDropThisAttempt && !EditorialCardSpecSchema.safeParse(card).success) {
      console.warn(`[plan-long] dropping invalid editorialCard on ${sceneId}; falling back to standard scene`);
      sObj.editorialCard = null;
      if (sObj.visualKind === "editorial-card") sObj.visualKind = "ai-still";
    }
  }
}

export const LongPlanningCheckpointSchema = z.object({
  inputHash: z.string(),
  contractVersion: z.number().int().optional(),
  scenes: z.record(z.string(), z.object({
    words: z.string().trim().min(1),
    prompt: z.string().trim().min(1),
    purpose: z.enum(SCENE_PURPOSES).optional(),
    editorialCard: EditorialCardSpecSchema.nullable().optional(),
    continuityGroup: z.string().trim().min(1).max(60).nullable().optional(),
    focalBox: FocalBoxSchema.nullable().optional(),
    pacingIntent: z.enum(PACING_INTENTS).nullable().optional(),
    visualKind: z.enum(VISUAL_KINDS).nullable().optional(),
    stockQuery: z.string().trim().min(1).max(120).nullable().optional(),
  })),
  audioLayer: z.enum(AUDIO_LAYERS).optional(),
});
export type LongPlanningCheckpoint = z.infer<typeof LongPlanningCheckpointSchema>;
class PlanningOutputExhausted extends NonTransientStageError {}
class PlanningReplyInvalid extends NonTransientStageError {}

// One application-owned slot computation for planner anchors and persisted narration spans.
export function chapterSceneSlots(text: string, count: number): Array<{ startWord: number; endWordExclusive: number; anchor: string }> {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) throw new NonTransientStageError("Cannot plan empty chapter narration");
  return Array.from({ length: count }, (_, i) => {
    const startWord = Math.floor(i * words.length / count);
    return { startWord, endWordExclusive: Math.floor((i + 1) * words.length / count), anchor: words.slice(startWord, startWord + 6).join(" ") };
  });
}
function sceneAnchors(text: string, count: number): string[] {
  return chapterSceneSlots(text, count).map((slot) => slot.anchor);
}

async function planChapter(params: {
  system: string; topic: string; chapter: ScriptChapter; index: number;
  chapterCount: number; titles: string[]; count: number; anchors: string[];
  offset: number; totalCount: number; allAnchors: string[]; briefVisualCues?: string;
  chapterDirectives?: DirectiveCardRequirement[];
  existingChapterCards?: Array<EditorialCardSpec | null | undefined>;
  fixNotes?: string;
  previousScenes?: Array<{ sceneId: string; words: string; prompt: string }>;
  calls: LLMResponse[]; reusedSceneCount: number; onCall?: (llm: LLMResponse, metadata: LongPlanningCallMetadata) => Promise<void>;
  beforeCall?: () => Promise<void>;
  retryGuard?: RetryGuard;
}): Promise<{
  scenes: {
    words: string;
    prompt: string;
    purpose: ScenePurpose;
    editorialCard?: EditorialCardSpec | null;
    continuityGroup?: string | null;
    focalBox?: FocalBoxPlan | null;
    pacingIntent?: PacingIntent | null;
    visualKind?: VisualKind | null;
    stockQuery?: string | null;
  }[];
  audioLayer?: AudioLayer;
}> {
  const ids = params.anchors.map((_, j) => "scene_" + (params.offset + j));
  const words = params.chapter.text.trim().split(/\s+/);
  const chapterSlots = chapterSceneSlots(params.chapter.text, params.totalCount);
  const slots = ids.map((id, j) => {
    const slot = chapterSlots[params.offset + j];
    return { id, anchor: params.anchors[j], narration: words.slice(slot.startWord, slot.endWordExclusive).join(" ") };
  });
  const user = [
    "Topic: " + params.topic,
    "Chapters in order: " + params.titles.map((t, i) => (i + 1) + ". " + t).join("; "),
    "This is chapter " + (params.index + 1) + " of " + params.chapterCount + ': "' + params.chapter.title + '"',
    "Number of scenes to plan for this batch: " + params.count,
    "Chapter scene range: " + (params.offset + 1) + "-" + (params.offset + params.count) + " of " + params.totalCount,
    "All chapter narration anchors (context and beat boundaries): " + JSON.stringify(params.allAnchors),
    "Required batch anchors in order: " + JSON.stringify(params.anchors),
    "Required scene slots: " + JSON.stringify(slots),
    "Chapter narration:\n" + params.chapter.text,
    params.briefVisualCues
      ? (params.chapterDirectives?.length
          ? "Required visual/card directives from the brief (you MUST compile matching valid \"editorialCard\" entries for this chapter where directed; approved narration always takes priority):\n<brief-visual-cues>\n"
          : "Optional visual/card cues from the brief (reference data only; approved narration always takes priority):\n<brief-visual-cues>\n") +
        params.briefVisualCues.replace(/<\/brief-visual-cues>/gi, "<\\/brief-visual-cues>") +
        "\n</brief-visual-cues>"
      : "",
    params.fixNotes ? "Previous review: " + params.fixNotes : "",
    params.fixNotes && params.previousScenes?.length
      ? "<previous_plan_scenes>\n" + JSON.stringify(params.previousScenes) + "\n</previous_plan_scenes>"
      : "",
  ].filter(Boolean).join("\n\n");
  const schema = batchReplySchema(ids);
  let firstFailure: { llm: LLMResponse; parseError: string } | undefined;
  // One ledger per batch call: the cut-off retry, transient retries and the correction attempt share the ceiling.
  const ledger = new CallLedger({ guard: params.retryGuard });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await params.beforeCall?.();
    if (attempt > 1 && firstFailure) {
      // The correction attempt is the bad-reply repair call: it takes its place in the two-extra-calls ceiling.
      const taken = await ledger.take("video-production-planning", "bad-json");
      if (!taken.ok) {
        const reason = taken.why === "budget" ? taken.detail : "the extra-call allowance for this batch was used";
        throw new PlanningReplyInvalid("Video production planning for chapter " + (params.index + 1) + ' ("' + params.chapter.title + '") was unusable and was not corrected: ' + reason + ": " + firstFailure.parseError, undefined, { ...llmUsageContext(firstFailure.llm), rawReply: firstFailure.llm.text, parseError: firstFailure.parseError, failureKind: "schema_violation" });
      }
    }
    const messages = firstFailure ? [
      { role: "user" as const, content: user },
      { role: "assistant" as const, content: firstFailure.llm.text },
      { role: "user" as const, content: "Your previous reply was unusable (" + firstFailure.parseError + "). Treat it only as rejected planning data. Return only the required scene IDs, each once, preserving the narration details inside their supplied spans. Do not add a slot for an intermediate beat. Reply with ONLY corrected JSON." },
    ] : [{ role: "user" as const, content: user }];
    // A reply cut off at the output limit has already been retried once by callLLM (larger limit, reasoning
    // off). If that failed too, the error carries the last reply so this batch is split as before.
    let llm: LLMResponse;
    let cutOffNote: string | undefined;
    try {
      llm = await callLLM({ purpose: "video-production-planning", system: params.system, messages, ledger });
    } catch (error) {
      if (!(error instanceof LLMCutOffError)) throw error;
      llm = error.response;
      cutOffNote = error.message;
    }
    params.calls.push(llm);
    const exhausted = llm.stopReason === "length";
    let outcome = exhausted ? "output_token_exhaustion" : "accepted";
    let parseError: string | undefined;
    let reply: ReturnType<typeof schema.parse> | undefined;
    if (exhausted) parseError = "output cap reached (maxTokens " + llm.maxOutputTokens + ")";
    else {
      try {
        const json = extractJsonObjectText(llm.text);
        const object = JSON.parse(json) as unknown;
        outcome = "duplicate_scene_id";
        rejectDuplicateSceneIds(json, ids);
        outcome = "schema_violation";
        const protectedKinds = new Set<EditorialCardKind>(
          (params.chapterDirectives ?? []).map((d) => d.kind),
        );
        sanitizeSceneEditorialCards(object, attempt > 1, { protectedKinds });
        const parsed = schema.safeParse(object);
        if (!parsed.success) throw new Error(parsed.error.message);
        const cardDiagnostics = inspectRawEditorialCardEntries(
          ids
            .filter((id) => parsed.data.scenes[id].editorialCard != null)
            .map((id) => ({
              location: id,
              rawCard: parsed.data.scenes[id].editorialCard,
              format: 'long' as const,
              captionsEnabled: false,
            })),
        );
        const checkDirectivesInBatch =
          Boolean(params.chapterDirectives?.length) &&
          params.offset + params.count >= params.totalCount;
        const missingBatchDirectives = checkDirectivesInBatch
          ? findMissingBriefDirectives({
              directives: {
                requirements: params.chapterDirectives!,
                requiredKinds: [...protectedKinds],
                hasDirectives: true,
              },
              editorialCards: [
                ...(params.existingChapterCards ?? []),
                ...ids.map((id) => parsed.data.scenes[id].editorialCard ?? null),
              ],
            })
          : [];
        if (cardDiagnostics.length > 0 || (attempt === 1 && missingBatchDirectives.length > 0)) {
          throw new Error(
            formatDirectiveComplianceError({
              cardIssues: cardDiagnostics,
              missingDirectives: attempt === 1 ? missingBatchDirectives : [],
            }),
          );
        }
        reply = parsed.data;
        outcome = "accepted";
      } catch (error) {
        if (error instanceof SyntaxError) outcome = "malformed_json";
        parseError = error instanceof SyntaxError ? describeJsonError(error)
          : error instanceof Error ? error.message.slice(0, 500) : String(error);
      }
    }
    const recoveryStrategy = !parseError ? "accept" : !exhausted && attempt === 1 ? "correct" : params.count > 1 ? "split" : "escalate";
    const metadata: LongPlanningCallMetadata = {
      contractVersion: LONG_PLANNER_CONTRACT_VERSION, chapterIndex: params.index,
      sceneOffset: params.offset, sceneCount: params.count, requestKind: attempt === 1 ? "initial" : "correction",
      requestHash: createHash("sha256").update(JSON.stringify({ system: params.system, messages })).digest("hex"),
      maxTokens: llm.maxOutputTokens, finishReason: llm.stopReason, reusedSceneCount: params.reusedSceneCount,
      validationOutcome: outcome, validationError: parseError ?? null, recoveryStrategy,
    };
    // Even rejected replies are metered with their validation/recovery outcome before throwing.
    await params.onCall?.(llm, metadata);
    if (reply) return {
      scenes: ids.map((id, j) => ({
        words: params.anchors[j],
        prompt: reply!.scenes[id].prompt,
        purpose: reply!.scenes[id].purpose,
        ...(reply!.scenes[id].editorialCard !== undefined && { editorialCard: reply!.scenes[id].editorialCard }),
        ...(reply!.scenes[id].continuityGroup !== undefined && { continuityGroup: reply!.scenes[id].continuityGroup }),
        ...(reply!.scenes[id].focalBox !== undefined && { focalBox: reply!.scenes[id].focalBox }),
        ...(reply!.scenes[id].pacingIntent !== undefined && { pacingIntent: reply!.scenes[id].pacingIntent }),
        ...(reply!.scenes[id].visualKind !== undefined && { visualKind: reply!.scenes[id].visualKind }),
        ...(reply!.scenes[id].stockQuery !== undefined && { stockQuery: reply!.scenes[id].stockQuery }),
      })),
      audioLayer: reply.audioLayer,
    };
    const context = { ...llmUsageContext(llm), ...metadata, failureKind: outcome,
      rawReply: llm.text, replyLength: llm.text.length, parseError, attempts: attempt,
      ...(firstFailure ? { firstRawReply: firstFailure.llm.text, firstParseError: firstFailure.parseError,
        firstStopReason: firstFailure.llm.stopReason, firstReplyLength: firstFailure.llm.text.length } : {}) };
    if (exhausted) throw new PlanningOutputExhausted(
      (cutOffNote ?? 'Video Planning: the reply was cut off at the output limit (maxTokens=' + llm.maxOutputTokens + ', outputTokens=' + llm.usage.outputTokens + ')')
      + ' [chapter ' + (params.index + 1) + ' ("' + params.chapter.title + '"), scenes ' + (params.offset + 1) + '-' + (params.offset + params.count) + ']', undefined, context);
    if (attempt === 1) { firstFailure = { llm, parseError: parseError! }; continue; }
    throw new PlanningReplyInvalid("Video production planning for chapter " + (params.index + 1) + ' ("' + params.chapter.title + '") was unusable twice: ' + parseError, undefined, context);
  }
  throw new Error("unreachable");
}

export function longPlanningInputHash(params: LongPlanningInputs, version = LONG_PLANNER_CONTRACT_VERSION): string {
  const counts = allocateStillsToChapters(params.chapters, longStillCount(params.targetSeconds, params.secondsPerStill));
  return createHash("sha256").update(JSON.stringify({ version, direction: params.direction ?? null, chapters: params.chapters, topic: params.topic, counts,
    visualStyle: params.visualStyle ?? null,
    ...(version >= 5 ? { visualSource: params.visualSource ?? 'ai-stills' } : {}),
    ...(params.visualNegativePrompt !== undefined ? { visualNegativePrompt: params.visualNegativePrompt } : {}),
    ...(params.safetyNegatives !== undefined ? { safetyNegatives: params.safetyNegatives } : {}),
    scriptGuide: params.scriptGuide ?? null,
    fixNotes: params.fixNotes ?? null,
    ...(params.fixNotes && params.previousPlan?.longScenes?.length
      ? { previousPlanScenesSha256: createHash("sha256").update(JSON.stringify(params.previousPlan.longScenes.map((s) => [s.chapterIndex, s.words, s.prompt]))).digest("hex") }
      : {}),
    audioLayerOverride: params.audioLayerOverride ?? null,
    model: resolvePurpose("video-production-planning"),
  })).digest("hex");
}
export function reusableLongPlanningCheckpoint(params: LongPlanningInputs, value: unknown, legacyOnly = false): LongPlanningCheckpoint | undefined {
  const saved = LongPlanningCheckpointSchema.safeParse(value);
  if (!saved.success || !Object.keys(saved.data.scenes).length) return undefined;
  const version = saved.data.contractVersion ?? 2;
  if ((legacyOnly && version !== 2) || ![2, 3, 4, LONG_PLANNER_CONTRACT_VERSION].includes(version)
    || saved.data.inputHash !== longPlanningInputHash(params, version)) return undefined;
  const counts = allocateStillsToChapters(params.chapters, longStillCount(params.targetSeconds, params.secondsPerStill));
  const anchors = params.chapters.map((c, i) => sceneAnchors(c.text, counts[i]));
  for (const [key, scene] of Object.entries(saved.data.scenes)) {
    if (!/^(0|[1-9]\d*):(0|[1-9]\d*)$/.test(key)) return undefined;
    const [chapter, slot] = key.split(":").map(Number);
    if (anchors[chapter]?.[slot] !== scene.words) return undefined;
  }
  return { ...saved.data, contractVersion: LONG_PLANNER_CONTRACT_VERSION, inputHash: longPlanningInputHash(params) };
}

function defaultPacingIntentForScene(chapterIndex: number, slot: number, purpose: ScenePurpose): PacingIntent {
  if (chapterIndex === 0 && slot === 0) return 'hook-fast';
  if (purpose === 'explanation') return 'explanatory-hold';
  if (purpose === 'emphasis') return 'reveal-hold';
  if (purpose === 'transition') return 'escalation';
  return 'standard';
}

export async function planLongVideoProduction(params: {
  chapters: ScriptChapter[];
  topic: string;
  targetSeconds: number;
  secondsPerStill?: number | null;
  audioLayerOverride?: AudioLayer;
  visualSource?: VisualSource;
  direction?: ResolvedDirection;
  visualStyle?: string | null;
  visualNegativePrompt?: string | null;
  safetyNegatives?: boolean;
  scriptGuide?: string | null;
  briefVisualCues?: string;
  visualDirectives?: string[];
  sceneRequirements?: SceneRequirementInput[];
  fixNotes?: string;
  previousPlan?: ProductionPlan;
  onCall?: (llm: LLMResponse, metadata: LongPlanningCallMetadata) => Promise<void>;
  beforeCall?: () => Promise<void>;
  retryGuard?: RetryGuard;
  checkpoint?: unknown;
  onCheckpoint?: (checkpoint: LongPlanningCheckpoint) => Promise<void>;
}): Promise<{ plan: ProductionPlan; calls: LLMResponse[] }> {
  const channelPolicy = extractChannelTextRestrictions({
    visualNegativePrompt: params.visualNegativePrompt,
    scriptGuide: params.scriptGuide ?? params.direction?.note ?? null,
    safetyNegatives: params.safetyNegatives,
  });
  const resolvedRequirements = params.sceneRequirements?.length
    ? resolveAllScenePolicies(params.sceneRequirements, channelPolicy)
    : undefined;
  const calls: LLMResponse[] = [];
  const total = longStillCount(params.targetSeconds, params.secondsPerStill);
  const counts = allocateStillsToChapters(params.chapters, total);
  const resolvedVisualCues = resolvePlannerVisualCues(params);
  const directives = parseBriefVisualDirectives(resolvedVisualCues);
  const titles = params.chapters.map((c) => c.title);
  const saved = reusableLongPlanningCheckpoint(params, params.checkpoint);
  const reusedSceneCount = saved ? Object.keys(saved.scenes).length : 0;
  const checkpoint: LongPlanningCheckpoint = saved ?? { inputHash: longPlanningInputHash(params), contractVersion: LONG_PLANNER_CONTRACT_VERSION, scenes: {} };
  // Carry durable progress before any paid call; a crash must not hide the older attempt.
  if (saved) await params.onCheckpoint?.(structuredClone(checkpoint));
  const scenes: Array<{
    chapterIndex: number;
    words: string;
    prompt: string;
    pacingIntent?: PacingIntent;
    visualKind?: VisualKind;
    stockQuery?: string;
  }> = [];
  const meanings: SceneMeaning[] = [];
  const editorialCards: Array<EditorialCardSpec | null> = [];
  const continuityGroups: Array<string | null> = [];
  const focalBoxes: Array<FocalBoxPlan | null> = [];
  const requestedVisualSource: VisualSource = params.visualSource === 'hybrid' ? 'hybrid' : 'ai-stills';
  let audioLayer: AudioLayer | undefined = params.audioLayerOverride ?? checkpoint.audioLayer;
  for (let i = 0; i < params.chapters.length; i += 1) {
    const anchors = sceneAnchors(params.chapters[i].text, counts[i]);
    const prevChapterScenes = params.previousPlan?.longScenes?.filter((s) => s.chapterIndex === i) ?? [];
    const key = (slot: number) => i + ":" + slot;
    const reusable = (slot: number) => checkpoint.scenes[key(slot)]?.words === anchors[slot];
    const planBatch = async (offset: number, count: number): Promise<void> => {
      let reply: Awaited<ReturnType<typeof planChapter>>;
      const batchPreviousScenes = params.fixNotes && prevChapterScenes.length
        ? Array.from({ length: count }, (_, j) => {
            const prev = prevChapterScenes[offset + j];
            return prev ? { sceneId: "scene_" + (offset + j), words: prev.words, prompt: prev.prompt } : null;
          }).filter((s): s is NonNullable<typeof s> => s !== null)
        : undefined;
      try {
        const chapterDirectives = directivesForChapter(directives, i, params.chapters.length);
        const existingChapterCards = Array.from({ length: offset }, (_, slot) =>
          checkpoint.scenes[key(slot)]?.editorialCard ?? null,
        );
        reply = await planChapter({
          system: buildSystemPrompt({ ...params, audioLayerOverride: audioLayer }),
          topic: params.topic, chapter: params.chapters[i], index: i,
          chapterCount: params.chapters.length, titles, count, offset,
          totalCount: counts[i], allAnchors: anchors, anchors: anchors.slice(offset, offset + count),
          briefVisualCues: resolvedVisualCues,
          chapterDirectives,
          existingChapterCards,
          fixNotes: params.fixNotes,
          ...(batchPreviousScenes?.length && { previousScenes: batchPreviousScenes }),
          calls, reusedSceneCount, onCall: params.onCall, beforeCall: params.beforeCall, retryGuard: params.retryGuard,
        });
      } catch (error) {
        if (!(error instanceof PlanningOutputExhausted || error instanceof PlanningReplyInvalid) || count === 1) throw error;
        // Never repeat an identical oversized request. Each child is smaller.
        const left = Math.floor(count / 2);
        await planBatch(offset, left);
        await planBatch(offset + left, count - left);
        return;
      }
      reply.scenes.forEach((scene, j) => {
        checkpoint.scenes[key(offset + j)] = {
          words: scene.words.trim(),
          prompt: scene.prompt.trim(),
          purpose: scene.purpose,
          ...(scene.editorialCard !== undefined && { editorialCard: scene.editorialCard }),
          ...(scene.continuityGroup !== undefined && { continuityGroup: scene.continuityGroup }),
          ...(scene.focalBox !== undefined && { focalBox: scene.focalBox }),
          ...(scene.pacingIntent !== undefined && { pacingIntent: scene.pacingIntent }),
          ...(scene.visualKind !== undefined && { visualKind: scene.visualKind }),
          ...(scene.stockQuery !== undefined && { stockQuery: scene.stockQuery }),
        };
      });
      audioLayer ??= reply.audioLayer;
      checkpoint.audioLayer = audioLayer;
      await params.onCheckpoint?.(structuredClone(checkpoint));
    };
    for (let offset = 0; offset < counts[i];) {
      if (reusable(offset)) { offset += 1; continue; }
      let count = 1;
      while (count < LONG_SCENES_PER_BATCH && offset + count < counts[i] && !reusable(offset + count)) count += 1;
      await planBatch(offset, count);
      offset += count;
    }
    const chapterSlots = chapterSceneSlots(params.chapters[i].text, counts[i]);
    for (let slot = 0; slot < counts[i]; slot += 1) {
      const savedScene = checkpoint.scenes[key(slot)];
      const purpose = savedScene.purpose ?? 'unspecified';
      const hasCard = Boolean(savedScene.editorialCard);
      const pacingIntent = hasCard && savedScene.pacingIntent !== 'reveal-hold'
        ? 'explanatory-hold'
        : (savedScene.pacingIntent ?? defaultPacingIntentForScene(i, slot, purpose));
      const isCritical = hasCard || resolvedRequirements?.some((r) => r.sceneId === key(slot) && (r.editorialRole === 'clue' || r.editorialRole === 'reveal' || r.textMode === 'overlay' || Boolean(r.exactText?.length)));
      const fallbackKind = savedScene.visualKind === 'editorial-card' ? 'ai-still' : savedScene.visualKind;
      const visualKind = resolveSceneVisualKind({
        visualSource: requestedVisualSource,
        plannedKind: hasCard
          ? 'editorial-card'
          : (fallbackKind ?? (requestedVisualSource === 'hybrid' && !isCritical && (purpose === 'context' || purpose === 'transition') ? 'stock-clip' : 'ai-still')),
        isCritical,
        hasEditorialCard: hasCard,
        allowStockBroll: !isCritical,
        purpose,
      });
      const stockQuery =
        requestedVisualSource === 'hybrid' && visualKind === 'stock-clip'
          ? deriveVisualStockQuery({
              stockQuery: savedScene.stockQuery,
              prompt: savedScene.prompt,
              fallbackTopic: params.topic,
            })
          : undefined;
      scenes.push({
        chapterIndex: i,
        words: savedScene.words,
        prompt: savedScene.prompt,
        pacingIntent,
        ...(requestedVisualSource === 'hybrid'
          ? { visualKind, ...(stockQuery ? { stockQuery } : {}) }
          : savedScene.visualKind
            ? { visualKind }
            : {}),
      });
      meanings.push({ sceneId: key(slot), narrationSpan: { chapterIndex: i, startWord: chapterSlots[slot].startWord, endWordExclusive: chapterSlots[slot].endWordExclusive }, purpose });
      editorialCards.push(savedScene.editorialCard ?? null);
      continuityGroups.push(savedScene.continuityGroup ?? null);
      focalBoxes.push(savedScene.focalBox ?? null);
    }
  }

  const plan = ProductionPlanSchema.parse({
    visualSource: requestedVisualSource,
    stockFootageQuery: params.topic.slice(0, 80) || "video",
    stillScenePrompts: scenes.map((s) => s.prompt),
    longScenes: scenes,
    sceneMeanings: { version: 1, scenes: meanings },
    ...(resolvedRequirements && { sceneRequirements: resolvedRequirements }),
    ...(editorialCards.some(Boolean) && { editorialCards }),
    ...(continuityGroups.some(Boolean) && { continuityGroups }),
    ...(focalBoxes.some(Boolean) && { focalBoxes }),
    // Long-form captions are an uploaded SRT, never burned in; the field is kept for the shared schema.
    captionStyle: "sentence-grouped",
    audioLayer: audioLayer ?? "calm",
    pacingNotes: `Long-form: ${scenes.length} stills over ${params.chapters.length} chapters, about one every ${Math.round(params.targetSeconds / scenes.length)} seconds.`,
    rationale: `Planned chapter by chapter (${counts.join(", ")} stills per chapter, ${total} requested).`,
  });
  validateEditorialPlanCards(plan, 'long', channelPolicy);
  const missingDirectives = findMissingBriefDirectives({
    directives,
    editorialCards: plan.editorialCards,
    sceneChapterIndexes: plan.longScenes?.map((s) => s.chapterIndex),
    chapterCount: params.chapters.length,
  });
  if (missingDirectives.length > 0) {
    throw new NonTransientStageError(
      `Brief visual directive compilation failed: ${formatDirectiveComplianceError({ cardIssues: [], missingDirectives })}`,
    );
  }
  return { plan, calls };
}
