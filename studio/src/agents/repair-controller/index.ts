import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { estimateVideoClipCostUsd, resolveClipResolution, snapDurationForModel, type AiVideoModelKey } from '../../ai-video';
import { resolveAiVisualsPurpose, resolveImagePricing, resolvePlanningStillUsd } from '../../ai-visuals';
import {
  compactCardForDwell,
  EditorialCardSpecSchema,
  resolveCardCompositeMode,
  validateCardLayout,
  type EditorialCardSpec,
} from '../../editorial-cards';
import {
  resolveMediaPurpose,
  resolveTtsPricing,
  resolveTranscriptionPricing,
  type MediaProvider,
  type TranscriptSegment,
  type TtsModelTier,
} from '../../media';
import type {
  CriticRepairTarget,
  MultimodalCriticDefect,
  MultimodalCriticVerdict,
  ProductionBible,
  RepairAction,
  ShotAssetManifest,
  VisualPlanBeat,
} from '../../types/production-bible';
import { applyAssetRouterResultToBible, resolveAssetsForVisualPlan, type AssetRouterOptions } from '../asset-router';
import { applyAudioDirectionToBible, planAudioDirection } from '../audio-director';
import type { ScriptChapter } from '../script-generation/long-form';
import { narrateChapters } from '../video-generation/long-narration';
import { numberTokenToSpokenEnglish } from '../video-generation/spoken-numbers';
export { numberTokenToSpokenEnglish };
import { repairMotionDiagramBeat } from '../visual-director';
import { DEFAULT_GENERATIVE_VIDEO_FRACTION } from '../visual-director/schema';

export const MAX_VIDEO_REPAIR_LOOPS = 2;
export const MAX_REPAIR_SHOT_FRACTION = 0.3;

const EST_CRITIC_REVERIFY_USD = 0.05;
const MAX_AUDIO_WORDS_PER_SECOND = 2.6;

export type SurgicalRepairStatus =
  | 'passed'
  | 'repaired_and_passed'
  | 'needs_human_review'
  | 'escalated_too_many_defects'
  | 'escalated_rewrite';

export type RepairChapterTiming = {
  chapterIndex?: number;
  title: string;
  startSec: number;
  endSec: number;
};

export type RenderAndCritiqueResult = {
  mp4Path: string;
  srtPath?: string;
  verdict: MultimodalCriticVerdict;
  deterministicPassed?: boolean;
  criticCostUsd?: number;
  renderDurationMs?: number;
  sceneMapping?: {
    scenes?: Array<{
      sceneId: string;
      chapterIndex: number;
      startSec: number;
      endSec: number;
      visualKind?: string;
    }>;
  };
  narrationAudioPath?: string;
  chapterTimings?: RepairChapterTiming[];
  words?: TranscriptSegment[];
  chunkPaths?: string[];
};

export type RenderAndCritiqueContext = {
  bible: ProductionBible;
  round: number;
  touchedBeatIds: string[];
  regeneratedAudioChapters: number[];
  narrationAudioPath?: string;
  chapterTimings?: RepairChapterTiming[];
  words?: TranscriptSegment[];
  chunkPaths?: string[];
};

export type RenderAndCritiqueFn = (
  ctx: RenderAndCritiqueContext,
) => Promise<RenderAndCritiqueResult>;

export type AudioRepairFnResult = {
  costUsd: number;
  narrationAudioPath?: string;
  chapterTimings?: RepairChapterTiming[];
  words?: TranscriptSegment[];
  chunkPaths?: string[];
  narrationSegments?: Array<Record<string, unknown>>;
};

export type AudioRepairFn = (params: {
  bible: ProductionBible;
  affectedChapters: number[];
  defects: MultimodalCriticDefect[];
  repairNonce: string;
  remainingBudgetUsd: number;
  workDir: string;
  outputPath: string;
}) => Promise<AudioRepairFnResult>;

export type SurgicalRepairConfig = {
  maxRepairLoops?: number;
  maxRepairShotFraction?: number;
  noAudioRepair?: boolean;
  targetBeatIds?: string[];
  maxRunCostUsd: number;
  priorSpentUsd?: number;
  initialRenderResult?: RenderAndCritiqueResult;
  stub?: boolean;
  signal?: AbortSignal;
  maxGenerativeVideoSeconds?: number;
  defaultVideoModel?: AiVideoModelKey;
  audioWorkDir?: string;
  audioOutputPath?: string;
  voice?: string;
  presetKey?: string | null;
  ttsProvider?: MediaProvider;
  /** P4-T4: ElevenLabs TTS tier of the original narration (audio repair must match it). */
  ttsModelTier?: TtsModelTier | null;
  transcriptionProvider?: MediaProvider;
  chapters?: ScriptChapter[];
  chapterTimings?: RepairChapterTiming[];
  assetRouterOptions?: Partial<AssetRouterOptions>;
  repairAudioFn?: AudioRepairFn;
  repairMotionDiagramFn?: typeof repairMotionDiagramBeat;
  onRound?: (info: {
    round: number;
    touchedBeatIds: string[];
    regeneratedAudioChapters: number[];
    deltaCostUsd: number;
    beforeVerdict: string;
    afterVerdict: string;
    beforeScore: number;
    afterScore: number;
    keptAsBest: boolean;
  }) => Promise<void> | void;
};

export type SurgicalRepairResult = {
  status: SurgicalRepairStatus;
  bible: ProductionBible;
  bestCut: RenderAndCritiqueResult;
  bestRound: number;
  bestScore: number;
  roundsCompleted: number;
  totalDeltaCostUsd: number;
  touchedBeatIds: string[];
  escalationReason?: string;
  budgetExhausted?: boolean;
  history: RepairAction[];
};

function cloneBible(bible: ProductionBible): ProductionBible {
  return structuredClone(bible);
}

function roundUsd(value: number): number {
  return Number(Math.max(0, value).toFixed(6));
}

function makeRepairNonce(runId: string, round: number, beatId: string, guidance: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${runId}\u0000r${round}\u0000${beatId}\u0000${guidance}`)
    .digest('hex')
    .slice(0, 10);
  return `r${round}-${hash}`;
}

/**
 * Deterministic scalar ranking over a `MultimodalCriticVerdict` so the repair controller
 * can objectively keep the highest-scoring cut if a later round fails to improve quality.
 */
export function scoreCriticVerdict(verdict: MultimodalCriticVerdict): number {
  const blockingCount = verdict.defects.filter((d) => d.severity === 'blocking').length;
  const acceptableCount = verdict.defects.filter((d) => d.severity === 'acceptable').length;
  const isCleanPass =
    blockingCount === 0 && (verdict.overallPass === true || verdict.verdict === 'pass' || verdict.verdict === 'stub_pass');

  const scoreVals = verdict.dimensionScores
    ? Object.values(verdict.dimensionScores).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    : [];
  const baseMean =
    scoreVals.length > 0
      ? scoreVals.reduce((sum, v) => sum + v, 0) / scoreVals.length
      : verdict.deterministicPassed === false
        ? 0
        : isCleanPass
          ? 8
          : 5;

  const score = baseMean - blockingCount * 2 - acceptableCount * 0.1 + (isCleanPass ? 10 : 0);
  return Number(score.toFixed(4));
}

function isVerdictPassing(verdict: MultimodalCriticVerdict): boolean {
  const blockingCount = verdict.defects.filter((d) => d.severity === 'blocking').length;
  if (blockingCount > 0) return false;
  return verdict.overallPass === true || verdict.verdict === 'pass' || verdict.verdict === 'stub_pass';
}

// P4-T4 (AC4): $0.00 corner-crop recovery for generative-video clips.
// When every Critic defect on an otherwise-passing Veo/Kling clip is a text artifact (watermark, hallucinated
// glyphs/lettering) confined to a frame corner or outer edge, punch in on the clip at render time instead of
// paying for a regeneration. The punch-in scales about the corner opposite the defect so the flagged band leaves
// the frame: 1.08x removes ~7% of each dimension on that side; one escalation to 1.15x (~13%) is allowed, then the
// normal paid regen path takes over.
export const VIDEO_CORNER_CROP_SCALE = 1.08;
export const VIDEO_CORNER_CROP_ESCALATED_SCALE = 1.15;
const CROP_TEXT_ARTIFACT_RE =
  /\b(?:watermarks?|logos?|text|glyphs?|letters?|lettering|characters|typography|captions?|subtitles?|signatures?|stamps?|gibberish|garbled|scribbles?|labels?)\b/i;
const CROP_EDGE_RE =
  /\b(?:corners?|edges?|borders?|margins?|periphery|peripheral|frame\s+edge|top|bottom|upper|lower|left|right)\b/i;
const CROP_NOT_LOCALIZED_RE = /\b(?:cent(?:er|re)|middle|across\s+the\s+(?:frame|image|clip)|whole\s+frame|throughout|subject|foreground)\b/i;
const CROP_EXCLUDED_CATEGORY_RE =
  /pacing|style|physics|motion|continuity|missing|layout_hygiene|narration|audio|morph|flicker|anatomy|semantic|mismatch/i;

export function planVideoCornerCrop(
  beat: VisualPlanBeat,
  defects: MultimodalCriticDefect[],
): NonNullable<VisualPlanBeat['videoCropOverride']> | null {
  if (beat.visualStrategy !== 'generative-video' || defects.length === 0) return null;
  let top = false;
  let bottom = false;
  let left = false;
  let right = false;
  for (const d of defects) {
    if (CROP_EXCLUDED_CATEGORY_RE.test(d.category)) return null;
    const text = `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`;
    if (!CROP_TEXT_ARTIFACT_RE.test(text) || !CROP_EDGE_RE.test(text)) return null;
    if (CROP_NOT_LOCALIZED_RE.test(`${d.detail} ${d.fixGuidance ?? ''}`)) return null;
    if (/\b(?:top|upper)\b/i.test(text)) top = true;
    if (/\b(?:bottom|lower)\b/i.test(text)) bottom = true;
    if (/\bleft\b/i.test(text)) left = true;
    if (/\bright\b/i.test(text)) right = true;
  }
  // Opposite edges flagged at once cannot both be cropped by an anchored punch-in.
  const anchorY = top && bottom ? null : top ? 1 : bottom ? 0 : 0.5;
  const anchorX = left && right ? null : left ? 1 : right ? 0 : 0.5;
  if (anchorX === null || anchorY === null) return null;
  const prior = beat.videoCropOverride?.scale ?? 1;
  const scale =
    prior < VIDEO_CORNER_CROP_SCALE
      ? VIDEO_CORNER_CROP_SCALE
      : prior < VIDEO_CORNER_CROP_ESCALATED_SCALE
        ? VIDEO_CORNER_CROP_ESCALATED_SCALE
        : null;
  if (scale === null) return null;
  return { scale, anchorX, anchorY, reason: 'corner_edge_text_artifact' };
}

function resolveBeatIndexForDefect(
  defect: MultimodalCriticDefect,
  beats: VisualPlanBeat[],
  sceneMapping?: RenderAndCritiqueResult['sceneMapping'],
): number {
  if (defect.beatId) {
    const direct = beats.findIndex((b) => b.beatId === defect.beatId);
    if (direct >= 0) return direct;
  }
  if (typeof defect.timestampSec === 'number' && Number.isFinite(defect.timestampSec)) {
    const mapped = sceneMapping?.scenes?.find(
      (s) => s.startSec <= defect.timestampSec! && defect.timestampSec! < s.endSec,
    );
    if (mapped) {
      const mappedIdx = beats.findIndex((b) => b.beatId === mapped.sceneId);
      if (mappedIdx >= 0) return mappedIdx;
    }
    let cursor = 0;
    for (let i = 0; i < beats.length; i += 1) {
      const dur = beats[i].estimatedDurationSec ?? 4;
      if (defect.timestampSec >= cursor && defect.timestampSec < cursor + dur) {
        return i;
      }
      cursor += dur;
    }
  }
  return -1;
}

function resolveChapterIndexForDefect(
  defect: MultimodalCriticDefect,
  beats: VisualPlanBeat[],
  chapterTimings: RepairChapterTiming[],
): number {
  if (typeof defect.chapterIndex === 'number' && defect.chapterIndex >= 0) {
    return defect.chapterIndex;
  }
  if (defect.beatId) {
    const beat = beats.find((b) => b.beatId === defect.beatId);
    if (beat) return beat.chapterIndex;
  }
  if (typeof defect.timestampSec === 'number' && Number.isFinite(defect.timestampSec) && chapterTimings.length > 0) {
    const hit = chapterTimings.find(
      (c) => c.startSec <= defect.timestampSec! && defect.timestampSec! <= c.endSec,
    );
    if (hit) {
      return hit.chapterIndex ?? chapterTimings.indexOf(hit);
    }
  }
  return 0;
}

function sanitizeStillRepairPrompt(prompt: string, stripGhostOverlay: boolean): string {
  if (!stripGhostOverlay) return prompt;
  return prompt
    .replace(
      /,?\s*(?:with\s+)?(?:faint(?:\s+lighter)?|translucent|semi-transparent|ghosted?)\s+(?:ghost\s+)?outlines?(?:\s+of\s+[^.,;]+)?/gi,
      ', clean crisp dashed reference lines',
    )
    .replace(/\b(?:faint\s+double[- ]exposure|semi-transparent\s+overlay|ghost\s+overlay)s?\b/gi, 'clean single-frame diagram')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+,/g, ',')
    .trim();
}

function classifyLoupeDefect(
  beat: VisualPlanBeat,
  defects: MultimodalCriticDefect[],
): { hasLoupeDefect: boolean; hasUnderlyingStillIssue: boolean; hasUnderlyingDiagramIssue: boolean } {
  const hasLoupeDefect =
    Boolean(beat.detailLoupe) &&
    defects.some((d) =>
      /\b(?:detail\s*loupe|loupe|magnif|inset|zoom(?:\s+circle)?|circle|anchor)\b/i.test(
        `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`,
      ),
    );
  const combinedTexts = defects.map((d) => `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`).join(' ');
  const hasUnderlyingStillIssue =
    /\b(?:text|label|garbl|collage|panel|split|warped|anatomy|ghost|bleed|contradict|scale|style)\b/i.test(
      combinedTexts,
    );
  const hasUnderlyingDiagramIssue =
    /\b(?:overlap|collid|clipp|truncat|occlud|chart|curve|matrix|table|row|column|axis|threshold|dimension|rotor|flow|direction|inverted|physics|contradict|camerafocus|heading|title)\b/i.test(
      combinedTexts,
    );
  return { hasLoupeDefect, hasUnderlyingStillIssue, hasUnderlyingDiagramIssue };
}

function stripLoupeGuidance(guidance: string): string {
  return `${guidance.replace(/\b(?:detail\s*loupe|loupe|magnif(?:ying|ier)?|inset|zoom\s+circle)\b[^.|]*/gi, '').trim()} Single unified full-frame illustration with zero circular inset callouts.`;
}

function appendRepairGuidance(basePrompt: string | undefined, guidance: string): string {
  const cleanedBase = (basePrompt ?? '').replace(/\s*\[Repair fix:[\s\S]*?\]\s*$/i, '').trim();
  const compactGuidance = guidance.replace(/\s+/g, ' ').trim().slice(0, 320);
  if (!compactGuidance) return cleanedBase;
  return cleanedBase
    ? `${cleanedBase} [Repair fix: ${compactGuidance}]`
    : compactGuidance;
}

function stripDanglingConnector(text: string): string {
  return text
    .replace(/\s+(?:vs\.?|versus|and|or|to|of|for|in|with|by|&|-|—|–)\s*$/i, '')
    .replace(/[:;,-]+$/, '')
    .trim();
}

function trimWords(text: string, maxWords: number): string {
  return text.trim().split(/\s+/).filter(Boolean).slice(0, maxWords).join(' ');
}

function repairEditorialCardSpec(
  beat: VisualPlanBeat,
  defects: MultimodalCriticDefect[],
): { cardSpec: Record<string, unknown>; summary: string } {
  const rawCard = beat.cardSpec;
  const parsed = rawCard ? EditorialCardSpecSchema.safeParse(rawCard) : null;
  if (!parsed || !parsed.success) {
    return {
      cardSpec: rawCard ?? {},
      summary: 'card spec invalid; retained original spec for manual review ($0.00)',
    };
  }

  let card: EditorialCardSpec = structuredClone(parsed.data);
  const notes: string[] = [];
  const combinedDetail = defects.map((d) => `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`).join(' ').toLowerCase();

  if ('title' in card && typeof card.title === 'string') {
    const cleanedTitle = stripDanglingConnector(card.title);
    if (cleanedTitle && cleanedTitle !== card.title) {
      card = { ...card, title: cleanedTitle };
      notes.push('cleaned dangling title connector');
    }
  }

  if (combinedDetail.includes('overlap') && card.kind !== 'place-date-lower-third') {
    if (card.compositeMode === 'over-still') {
      card = { ...card, compositeMode: 'standalone' };
      notes.push('switched card compositeMode to standalone');
    }
  }

  const targetDwell = Math.max(2.0, (beat.estimatedDurationSec ?? 4.5) - 0.5);
  const compacted = compactCardForDwell(card, targetDwell);
  if (compacted && validateCardLayout(compacted, { format: 'long' }).ok) {
    card = compacted;
    notes.push(`compacted card for ${targetDwell.toFixed(1)}s dwell`);
  } else {
    // Fallback deterministic trim without triggering paid media generation.
    if (card.kind === 'stat-chart') {
      const deduped: typeof card.items = [];
      const seen = new Set<string>();
      for (const item of card.items) {
        const label = trimWords(stripDanglingConnector(item.label), 2) || item.label;
        const key = label.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push({ ...item, label });
      }
      if (deduped.length >= 2) {
        card = {
          kind: 'stat-chart',
          ...(card.title && { title: trimWords(stripDanglingConnector(card.title), 4) }),
          ...(card.compositeMode && { compositeMode: card.compositeMode }),
          items: deduped.slice(0, 4),
        };
        notes.push('deduped and trimmed stat-chart labels');
      }
    } else if (card.kind === 'timeline') {
      card = {
        kind: 'timeline',
        ...(card.title && { title: trimWords(stripDanglingConnector(card.title), 4) }),
        ...(card.compositeMode && { compositeMode: card.compositeMode }),
        items: card.items.slice(0, 3).map((it) => ({
          ...it,
          label: trimWords(stripDanglingConnector(it.label), 3) || it.label,
        })),
      };
      notes.push('trimmed timeline labels');
    } else if (card.kind === 'split-compare') {
      card = {
        ...card,
        ...(card.title && { title: trimWords(stripDanglingConnector(card.title), 4) }),
        left: { ...card.left, body: trimWords(card.left.body, 5) },
        right: { ...card.right, body: trimWords(card.right.body, 5) },
      };
      notes.push('trimmed split-compare body text');
    } else if (card.kind === 'map-route') {
      card = {
        ...card,
        ...(card.title && { title: trimWords(stripDanglingConnector(card.title), 4) }),
        waypoints: card.waypoints.slice(0, 3).map((wp) => ({
          ...wp,
          label: trimWords(wp.label, 3) || wp.label,
        })),
      };
      notes.push('trimmed map-route labels');
    }
  }

  return {
    cardSpec: card as unknown as Record<string, unknown>,
    summary: notes.length > 0 ? notes.join('; ') : 'applied layout-safe card refresh ($0.00)',
  };
}

function complementCameraIntent(intent: string | undefined, hasFocalBox: boolean): string {
  const cur = (intent ?? '').toLowerCase();
  if (cur.includes('push-in') || cur.includes('zoom-in')) return 'pull-back';
  if (cur.includes('pull-back') || cur.includes('zoom-out')) return 'push-in';
  if (cur.includes('pan-left')) return 'pan-right';
  if (cur.includes('pan-right')) return 'pan-left';
  return hasFocalBox ? 'pan-to-focal' : 'pull-back';
}

function buildNextSplitBeatId(baseBeatId: string, existingIds: Set<string>): string {
  let n = 2;
  const stem = baseBeatId.replace(/__hold\d+$/, '');
  while (existingIds.has(`${stem}__hold${n}`)) {
    n += 1;
  }
  return `${stem}__hold${n}`;
}

function splitHoldBeatInPlan(params: {
  beatId: string;
  beats: VisualPlanBeat[];
  shotAssets: ShotAssetManifest[];
}): { splitBeatId?: string; primaryDurSec: number; cameraIntent: string } {
  const { beatId, beats, shotAssets } = params;
  const idx = beats.findIndex((b) => b.beatId === beatId);
  if (idx < 0) return { primaryDurSec: 5.0, cameraIntent: 'push-in' };
  const beat = beats[idx];
  const origDur = beat.estimatedDurationSec ?? 7.7;
  const halfDur = Number(Math.max(2.2, Math.min(6.0, origDur / 2)).toFixed(2));
  const remDur = Number(Math.max(2.0, Math.min(6.0, origDur - halfDur)).toFixed(2));
  const hasFocal = Boolean(beat.focalBox);
  const primaryCam =
    !beat.cameraIntent || beat.cameraIntent === 'static-diagram' || beat.cameraIntent === 'none'
      ? hasFocal
        ? 'pan-to-focal'
        : 'push-in'
      : beat.cameraIntent;
  const secondaryCam = complementCameraIntent(primaryCam, hasFocal);

  const existingIds = new Set(beats.map((b) => b.beatId));
  const secondBeatId = buildNextSplitBeatId(beat.beatId, existingIds);

  const words = beat.spokenAnchor.trim().split(/\s+/).filter(Boolean);
  let anchor1 = beat.spokenAnchor;
  let anchor2 = beat.spokenAnchor;
  if (words.length >= 4) {
    const mid = Math.ceil(words.length / 2);
    anchor1 = words.slice(0, mid).join(' ');
    anchor2 = words.slice(mid).join(' ');
  }

  beat.spokenAnchor = anchor1;
  beat.estimatedDurationSec = halfDur;
  beat.maxHoldSec = 7.0;
  beat.cameraIntent = primaryCam;
  beat.pacingIntent = 'standard';

  const secondBeat: VisualPlanBeat = {
    ...structuredClone(beat),
    beatId: secondBeatId,
    spokenAnchor: anchor2,
    estimatedDurationSec: remDur,
    maxHoldSec: 7.0,
    cameraIntent: secondaryCam,
    pacingIntent: 'standard',
  };
  beats.splice(idx + 1, 0, secondBeat);

  // Clone matching cached shotAsset ($0.00) alongside beat index so remotionScenes & AssetRouter stay aligned.
  const shotIdx = shotAssets.findIndex((s) => s.beatId === beatId);
  const templateShot = shotIdx >= 0 ? shotAssets[shotIdx] : shotAssets[idx];
  if (templateShot) {
    const clonedShot: ShotAssetManifest = {
      ...structuredClone(templateShot),
      beatId: secondBeatId,
      cached: true,
      costUsd: 0,
    };
    const insertAt = shotIdx >= 0 ? shotIdx + 1 : Math.min(idx + 1, shotAssets.length);
    shotAssets.splice(insertAt, 0, clonedShot);
  }

  return { splitBeatId: secondBeatId, primaryDurSec: halfDur, cameraIntent: primaryCam };
}

function repairLocalBeatPacing(
  beat: VisualPlanBeat,
  defects: MultimodalCriticDefect[],
  planCtx?: { beats: VisualPlanBeat[]; shotAssets: ShotAssetManifest[] },
): string {
  const combined = defects.map((d) => `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`).join(' ').toLowerCase();
  const isHoldExceeded = defects.some((d) => d.category === 'pacing_hold_exceeded');
  const changes: string[] = [];

  if (
    isHoldExceeded ||
    combined.includes('static') ||
    combined.includes('hold') ||
    combined.includes('freeze') ||
    combined.includes('slow')
  ) {
    if (isHoldExceeded && beat.visualStrategy !== 'generative-video' && planCtx) {
      const splitRes = splitHoldBeatInPlan({
        beatId: beat.beatId,
        beats: planCtx.beats,
        shotAssets: planCtx.shotAssets,
      });
      changes.push(
        `split_hold->${splitRes.splitBeatId ?? beat.beatId} (maxHoldSec=7.0s, dur=${splitRes.primaryDurSec}s, cameraIntent=${splitRes.cameraIntent})`,
      );
      return changes.join(', ');
    }
    const nextDur = Number(Math.max(2.2, Math.min(6.2, (beat.estimatedDurationSec ?? 6.5) - 1.2)).toFixed(2));
    beat.estimatedDurationSec = nextDur;
    beat.maxHoldSec = 7.0;
    if (beat.cameraIntent === 'static-diagram' || beat.cameraIntent === 'none' || !beat.cameraIntent) {
      beat.cameraIntent = beat.focalBox ? 'pan-to-focal' : 'push-in';
    }
    beat.pacingIntent = 'standard';
    changes.push(`dur=${nextDur}s, maxHoldSec=7.0s, cameraIntent=${beat.cameraIntent}`);
  } else {
    const nextDur = Number(Math.max(2.4, Math.min(6.5, beat.estimatedDurationSec ?? 4.0)).toFixed(2));
    beat.estimatedDurationSec = nextDur;
    if (beat.transitionOut === 'dip-to-black') {
      beat.transitionOut = 'cross-dissolve';
      changes.push('transitionOut=cross-dissolve');
    }
    changes.push(`dur=${nextDur}s`);
  }

  return changes.join(', ');
}

function estimateAudioRepairCostUsd(
  chapters: ScriptChapter[],
  affectedChapters: number[],
  ttsProvider: MediaProvider,
  transcriptionProvider: MediaProvider,
  voice?: string,
  ttsModelTier?: TtsModelTier | null,
): number {
  const ttsPricing = resolveTtsPricing(resolveMediaPurpose('tts', voice, ttsProvider, ttsModelTier).model);
  const sttPricing = resolveTranscriptionPricing(
    resolveMediaPurpose('transcription', transcriptionProvider, transcriptionProvider).model,
  );
  let total = 0;
  for (const ci of affectedChapters) {
    const ch = chapters[ci];
    if (!ch) continue;
    const chars = ch.text.length;
    const words = ch.text.trim().split(/\s+/).filter(Boolean).length;
    const estSec = Math.max(2, words / MAX_AUDIO_WORDS_PER_SECOND);
    total += chars * ttsPricing.perCharacterUsd + estSec * sttPricing.perSecondUsd;
  }
  return roundUsd(total);
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isValidReplacementCandidate(raw: string, spoken: string, joinedChapterText: string): boolean {
  if (!raw || !spoken) return false;
  if (raw.length > 48) return false;
  if (raw.toLowerCase() === spoken.toLowerCase()) return false;
  if (spoken.toLowerCase().includes(raw.toLowerCase())) return false;
  if (/^\d[\d,]*$/.test(raw) && /\d/.test(spoken)) return false;
  if (joinedChapterText && !joinedChapterText.includes(raw)) return false;
  return true;
}

const SPOKEN_NUMBER_WORD_RE =
  /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\b/i;

/**
 * Extracts raw -> spoken-word replacements from Critic `fixGuidance` and `detail` across flexible phrasings,
 * falling back deterministically to cardinal English words for Critic-flagged 4+ digit numbers.
 */
export function extractSpokenTokenReplacements(
  defects: MultimodalCriticDefect[],
  chapterTexts: string[] = [],
): Array<{ raw: string; spoken: string }> {
  const joinedChapterText = chapterTexts.join('\n');
  const seenRaw = new Set<string>();
  const replacements: Array<{ raw: string; spoken: string }> = [];

  const register = (rawCandidate: string, spokenCandidate: string): void => {
    const raw = rawCandidate.trim();
    const spoken = spokenCandidate.trim();
    if (seenRaw.has(raw)) return;
    if (!isValidReplacementCandidate(raw, spoken, joinedChapterText)) return;
    seenRaw.add(raw);
    replacements.push({ raw, spoken });
  };

  for (const defect of defects) {
    const sources = [defect.fixGuidance ?? '', defect.detail ?? ''].filter((s) => s.trim().length > 0);
    for (const src of sources) {
      const explicitPatterns = [
        /['"]([^'"]+)['"]\s+(?:is\s+|will\s+be\s+|should\s+be\s+)?(?:articulated|pronounced|spoken|read|rendered)(?:\s+\w+){0,3}\s+(?:as|to|like)\s+['"]([^'"]+)['"]/gi,
        /(?:articulate|articulating|pronounce|pronouncing|speak|speaking|read|reading|say|saying|render|rendering)(?:\s+\w+){0,4}\s+['"]([^'"]+)['"]\s+(?:cleanly\s+|clearly\s+)?(?:as|like)\s+['"]([^'"]+)['"]/gi,
        /replace\s+['"]([^'"]+)['"]\s+with\s+['"]([^'"]+)['"]/gi,
        /pronouncing\s+(?:the\s+\w+\s+)?['"]?([^'"\s]+)['"]?[\s\S]*?instead\s+of\s+['"]([^'"]+)['"]/gi,
      ];
      for (const re of explicitPatterns) {
        let match: RegExpExecArray | null;
        while ((match = re.exec(src)) !== null) {
          if (match[1] && match[2]) {
            register(match[1], match[2]);
          }
        }
      }
    }

    // Pairing / deterministic fallback for Critic-flagged 4+ digit numbers present in targeted chapters.
    const numRe = /\b\d{1,3}(?:,\d{3})+\b|\b\d{4,}\b/g;
    for (const src of sources) {
      let numMatch: RegExpExecArray | null;
      while ((numMatch = numRe.exec(src)) !== null) {
        const token = numMatch[0];
        if (seenRaw.has(token)) continue;
        if (joinedChapterText && !new RegExp(`(^|[^\\d])${escapeRegExpLiteral(token)}(?=$|[^\\d])`).test(joinedChapterText)) {
          continue;
        }
        const digitsOnly = token.replace(/,/g, '');
        const hasComma = token.includes(',');
        const idx = numMatch.index;
        const numericVal = Number(digitsOnly);
        const looksLikeBareCalendarYear = !hasComma && numericVal >= 1100 && numericVal <= 2099;
        if (looksLikeBareCalendarYear) {
          const immediatePrefix = src.slice(Math.max(0, idx - 32), idx);
          const directlyTargeted =
            /(?:stutters?(?:\s+over)?|garbles?|mispronounc\w+|pronounc\w+|articulat\w+|number|figure|count|year)\s*(?:is|over|the)?\s*['"]?$/i.test(
              immediatePrefix,
            );
          if (!directlyTargeted) continue;
        }

        // First look for an un-digitized quoted spoken-number phrase inside fixGuidance/detail.
        let pairedSpoken: string | null = null;
        for (const candidateSrc of sources) {
          const quotedRe = /['"]([^'"]+)['"]/g;
          let qMatch: RegExpExecArray | null;
          while ((qMatch = quotedRe.exec(candidateSrc)) !== null) {
            const candidate = qMatch[1].trim();
            if (
              candidate &&
              candidate !== token &&
              !/\d/.test(candidate) &&
              SPOKEN_NUMBER_WORD_RE.test(candidate) &&
              (!joinedChapterText || !joinedChapterText.includes(candidate))
            ) {
              pairedSpoken = candidate;
              break;
            }
          }
          if (pairedSpoken) break;
        }

        const fallbackSpoken = pairedSpoken ?? numberTokenToSpokenEnglish(token);
        if (fallbackSpoken) {
          register(token, fallbackSpoken);
        }
      }
    }
  }

  return replacements;
}

function applySpokenTokenReplacements(text: string, replacements: Array<{ raw: string; spoken: string }>): string {
  let updated = text;
  for (const rep of replacements) {
    if (!rep.raw || !rep.spoken) continue;
    const re = new RegExp(`(^|[^\\dA-Za-z])${escapeRegExpLiteral(rep.raw)}(?=$|[^\\dA-Za-z])`, 'g');
    updated = updated.replace(re, `$1${rep.spoken}`);
  }
  return updated;
}

async function defaultRepairAudio(params: {
  bible: ProductionBible;
  chapters: ScriptChapter[];
  affectedChapters: number[];
  defects: MultimodalCriticDefect[];
  repairNonce: string;
  workDir: string;
  outputPath: string;
  voice?: string;
  presetKey?: string | null;
  ttsProvider?: MediaProvider;
  /** P4-T4: same ElevenLabs tier as the original narration, so untouched chapters stay cache hits. */
  ttsModelTier?: TtsModelTier | null;
  transcriptionProvider?: MediaProvider;
}): Promise<AudioRepairFnResult> {
  const audioPlan = planAudioDirection({
    storyArchitecture: params.bible.storyArchitecture,
    chapters: params.chapters,
    visualPlan: params.bible.visualPlan,
    presetKey: params.presetKey ?? params.bible.channelProfile.direction?.preset ?? 'explainer',
    defaultVoice: params.voice ?? params.bible.channelProfile.audio?.defaultVoice ?? 'cedar',
    defaultMoodTag: (params.bible.channelProfile.audio?.defaultMoodTag as never) ?? 'calm',
    ttsProvider: params.ttsProvider,
    transcriptionProvider: params.transcriptionProvider,
    seed: params.bible.runId,
  });

  const affectedSet = new Set(params.affectedChapters);
  const targetedChapterTexts = params.chapters.filter((_, ci) => affectedSet.has(ci)).map((ch) => ch.text);
  const tokenReplacements = extractSpokenTokenReplacements(params.defects, targetedChapterTexts);
  const patchedChapters = params.chapters.map((ch, ci) => {
    if (!affectedSet.has(ci) || tokenReplacements.length === 0) return ch;
    const text = applySpokenTokenReplacements(ch.text, tokenReplacements);
    return text === ch.text ? ch : { ...ch, text };
  });

  const guidanceNote = params.defects
    .map((d) => (d.fixGuidance ?? d.detail).trim())
    .filter(Boolean)
    .join('; ')
    .slice(0, 180);

  const chapterDirections = audioPlan.chapters.map((ch, ci) => {
    const isTargeted = affectedSet.has(ci);
    return {
      direction: isTargeted && guidanceNote ? `${ch.deliveryCue} Clear articulation: ${guidanceNote}` : ch.deliveryCue,
      voiceSettings: ch.voiceSettings,
      gapBeforeSec: ch.gapBeforeSec,
      ...(isTargeted && { repairNonce: params.repairNonce }),
    };
  });

  await fs.mkdir(params.workDir, { recursive: true });
  await fs.mkdir(path.dirname(params.outputPath), { recursive: true });

  const narration = await narrateChapters({
    chapters: patchedChapters,
    voice: audioPlan.voice,
    multiVoice: true,
    presetKey: params.presetKey ?? params.bible.channelProfile.direction?.preset ?? 'explainer',
    ttsProvider: audioPlan.ttsProvider,
    ...(params.ttsModelTier && { ttsModelTier: params.ttsModelTier }),
    transcriptionProvider: audioPlan.transcriptionProvider,
    // P4-T4: audio-only repair re-verifies the repaired chapter by transcription (task doc AC1).
    preferNativeAlignment: false,
    passChunkContext: true,
    allowOpenAiFallback: true,
    chapterDirections,
    workDir: params.workDir,
    outputPath: params.outputPath,
  });

  return {
    costUsd: roundUsd(narration.ttsCostUsd + narration.transcriptionCostUsd),
    narrationAudioPath: narration.audioPath,
    chapterTimings: narration.chapterTimings.map((ct, ci) => ({
      chapterIndex: ci,
      title: ct.title,
      startSec: ct.startSec,
      endSec: ct.endSec,
    })),
    words: narration.words,
    chunkPaths: narration.chunks.map((c) => c.audioPath),
    narrationSegments: narration.chapterTimings.map((ct, ci) => ({
      ...ct,
      chapterIndex: ci,
      arcStage: audioPlan.chapters[ci]?.arcStage,
      moodTag: audioPlan.chapters[ci]?.moodTag,
      deliveryCue: audioPlan.chapters[ci]?.deliveryCue,
    })),
  };
}

function isOverStillEditorialCard(beat: VisualPlanBeat): EditorialCardSpec | null {
  if (beat.visualStrategy !== 'editorial-card' || !beat.cardSpec) return null;
  const parsed = EditorialCardSpecSchema.safeParse(beat.cardSpec);
  if (!parsed.success) return null;
  return resolveCardCompositeMode(parsed.data) === 'over-still' ? parsed.data : null;
}

function hasBackgroundStillMismatchDefect(defects: MultimodalCriticDefect[]): boolean {
  return defects.some((d) =>
    /(anachronis|era\b|historical|factual|background|underlying|depicts|contradict|style_rupture|style rupture|\b(?:18|19|20)\d{2}\b)/i.test(
      `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`,
    ),
  );
}

function describeVisualEraCue(dateText?: string): string {
  const m = (dateText ?? '').match(/\b(1[89]\d{2}|20\d{2})\b/);
  if (!m) return 'historical architectural engineering scene matching the chapter era';
  const year = Number(m[1]);
  if (year < 1900) return '19th-century engineering infrastructure and period architecture';
  if (year < 1935) return 'early-20th-century industrial engineering and period construction';
  if (year < 1980) return 'mid-20th-century civil infrastructure and period engineering attire';
  return 'early-21st-century modern heavy-civil tunneling and portal architecture';
}

function buildOverStillAnchorSuffix(card: EditorialCardSpec): string {
  if (card.kind !== 'place-date-lower-third') return '';
  const eraCue = describeVisualEraCue(card.date);
  return ` Visually depict ${eraCue}; keep bottom-left area clean negative space with zero text, plaques, signage, or lower-third banners.`;
}

function estimateMediaRepairCostUsd(params: {
  beatsToRepair: VisualPlanBeat[];
  defaultVideoModel: AiVideoModelKey;
  stub: boolean;
}): number {
  if (params.stub || params.beatsToRepair.length === 0) return 0;
  const stillModel = resolveAiVisualsPurpose('still-generation').model;
  const stillPricing = resolveImagePricing(stillModel);
  const estStillUsd = resolvePlanningStillUsd(stillPricing, { landscape: true, quality: 'low' });
  let total = 0;
  for (const beat of params.beatsToRepair) {
    if (beat.visualStrategy === 'generative-video') {
      const modelKey = beat.videoModel ?? params.defaultVideoModel;
      const resolution = resolveClipResolution(modelKey);
      const dur = snapDurationForModel(modelKey, beat.videoDurationSec ?? 4);
      total += Number(estimateVideoClipCostUsd(modelKey, dur, { resolution, audio: false }));
      if (beat.videoMode === 'image-to-video') total += estStillUsd;
    } else if (beat.visualStrategy === 'ai-still' || isOverStillEditorialCard(beat)) {
      total += estStillUsd;
    }
  }
  return roundUsd(total);
}

/**
 * Bounded Surgical Self-Healing Loop (`MAX_VIDEO_REPAIR_LOOPS = 2`, `<= 30%` beats touched).
 * Routes localized `blocking` `MultimodalCriticDefect` entries strictly to their target subsystem
 * (`AssetRouter` with explicit `repairNonce`, `EditorialCardSpec` compaction, `AudioDirector` +
 * `narrateChapters` chapter re-synthesis, or local `VisualPlan` pacing adjustment) while preserving
 * all passing beats' SHA-256 cached assets at `$0.00`.
 */
export async function runSurgicalRepairLoop(
  initialBible: ProductionBible,
  renderAndCritiqueFn: RenderAndCritiqueFn,
  config: SurgicalRepairConfig,
): Promise<SurgicalRepairResult> {
  const maxLoops = Math.max(0, Math.min(config.maxRepairLoops ?? MAX_VIDEO_REPAIR_LOOPS, MAX_VIDEO_REPAIR_LOOPS));
  const maxRepairFraction = config.maxRepairShotFraction ?? MAX_REPAIR_SHOT_FRACTION;
  const stub = Boolean(config.stub);
  const defaultVideoModel: AiVideoModelKey = config.defaultVideoModel ?? 'veo-lite';
  const maxGenerativeVideoSeconds =
    config.maxGenerativeVideoSeconds ??
    Math.max(8, Math.round(initialBible.targetSeconds * DEFAULT_GENERATIVE_VIDEO_FRACTION));

  const repairHistory: RepairAction[] = [...(initialBible.qaReports?.repairHistory ?? [])];
  const allVerdicts: MultimodalCriticVerdict[] = [...(initialBible.qaReports?.multimodalVerdicts ?? [])];

  let workingBible = cloneBible(initialBible);
  let totalSpentUsd = roundUsd(config.priorSpentUsd ?? 0);
  let totalDeltaCostUsd = 0;
  const allTouchedBeatIds = new Set<string>();

  const chapters: ScriptChapter[] =
    config.chapters ??
    workingBible.script?.sanctionedChapters ??
    (workingBible.script?.sanctionedScriptText
      ? [{ title: 'Chapter 1', text: workingBible.script.sanctionedScriptText }]
      : []);

  let currentCut: RenderAndCritiqueResult;
  if (config.initialRenderResult) {
    currentCut = config.initialRenderResult;
  } else {
    currentCut = await renderAndCritiqueFn({
      bible: workingBible,
      round: 0,
      touchedBeatIds: [],
      regeneratedAudioChapters: [],
    });
    const round0CriticCost = stub ? 0 : roundUsd(currentCut.criticCostUsd ?? currentCut.verdict.costUsd ?? 0);
    totalSpentUsd = roundUsd(totalSpentUsd + round0CriticCost);
    totalDeltaCostUsd = roundUsd(totalDeltaCostUsd + round0CriticCost);
  }

  if (
    !allVerdicts.includes(currentCut.verdict) &&
    allVerdicts[allVerdicts.length - 1]?.evaluatedAt !== currentCut.verdict.evaluatedAt
  ) {
    allVerdicts.push(currentCut.verdict);
  }

  let bestCut = currentCut;
  let bestBible = cloneBible(workingBible);
  let bestRound = 0;
  let bestScore = scoreCriticVerdict(currentCut.verdict);
  let roundsCompleted = 0;

  const finalize = (
    status: SurgicalRepairStatus,
    escalationReason?: string,
    budgetExhausted = false,
  ): SurgicalRepairResult => {
    const outBible = cloneBible(bestBible);
    outBible.qaReports = {
      deterministic: bestBible.qaReports?.deterministic ?? workingBible.qaReports?.deterministic,
      multimodalVerdicts: allVerdicts,
      repairHistory,
    };
    return {
      status,
      bible: outBible,
      bestCut,
      bestRound,
      bestScore,
      roundsCompleted,
      totalDeltaCostUsd: roundUsd(totalDeltaCostUsd),
      touchedBeatIds: [...allTouchedBeatIds],
      ...(escalationReason && { escalationReason }),
      ...(budgetExhausted && { budgetExhausted: true }),
      history: repairHistory,
    };
  };

  if (isVerdictPassing(currentCut.verdict)) {
    return finalize('passed');
  }

  let latestChapterTimings: RepairChapterTiming[] =
    currentCut.chapterTimings ??
    config.chapterTimings ??
    [];
  let latestNarrationAudioPath = currentCut.narrationAudioPath;
  let latestWords = currentCut.words;
  let latestChunkPaths = currentCut.chunkPaths;

  for (let round = 1; round <= maxLoops; round += 1) {
    config.signal?.throwIfAborted();
    const beforeVerdict = currentCut.verdict;
    const beforeScore = scoreCriticVerdict(beforeVerdict);
    const beats = workingBible.visualPlan?.beats ?? [];
    const totalBeats = beats.length;
    const rawBlocking = beforeVerdict.defects.filter((d) => d.severity === 'blocking');
    const afterAudioFilter = config.noAudioRepair
      ? rawBlocking.filter((d) => d.repairTarget !== 'audio_line')
      : rawBlocking;
    const allowedBeats =
      config.targetBeatIds && config.targetBeatIds.length > 0 ? new Set(config.targetBeatIds) : null;
    const blockingDefects = allowedBeats
      ? afterAudioFilter.filter((d) => {
          const mappedIdx = resolveBeatIndexForDefect(d, beats, currentCut.sceneMapping);
          const mappedId = mappedIdx >= 0 ? beats[mappedIdx]?.beatId : undefined;
          return Boolean((d.beatId && allowedBeats.has(d.beatId)) || (mappedId && allowedBeats.has(mappedId)));
        })
      : afterAudioFilter;

    if (blockingDefects.length === 0) {
      return finalize(roundsCompleted > 0 ? 'repaired_and_passed' : 'passed');
    }

    // 1. Escalate cleanly if systemic script/architecture rewrite is required.
    const hasScriptRewrite =
      blockingDefects.some((d) => d.repairTarget === 'script') ||
      (beforeVerdict.verdict === 'rewrite' &&
        blockingDefects.every((d) => !d.repairTarget || d.repairTarget === 'script'));
    if (hasScriptRewrite) {
      const reason = 'Escalated: systemic rewrite defect requires Script/StoryArchitect revision (not shot repair).';
      repairHistory.push({
        round,
        action: 'escalate_rewrite',
        costUsd: 0,
        beforeVerdict: beforeVerdict.verdict,
        afterVerdict: 'escalated_rewrite',
        beforeScore,
        afterScore: beforeScore,
        detail: reason,
        escalated: true,
      });
      return finalize('escalated_rewrite', reason);
    }

    // 2. Map defects to beat IDs and enforce the <= 30% failed-beats surgical cap.
    const mappedDefects = blockingDefects.map((defect) => {
      const beatIdx = resolveBeatIndexForDefect(defect, beats, currentCut.sceneMapping);
      const beat = beatIdx >= 0 ? beats[beatIdx] : undefined;
      const target: CriticRepairTarget = defect.repairTarget ?? 'still';
      return { defect, beatIdx, beat, target };
    });

    const failedBeatIds = new Set(
      mappedDefects
        .filter((m) => m.beat && m.target !== 'audio_line')
        .map((m) => m.beat!.beatId),
    );
    const failedFraction = totalBeats > 0 ? failedBeatIds.size / totalBeats : 0;
    if (totalBeats > 0 && failedFraction > maxRepairFraction) {
      const pct = (failedFraction * 100).toFixed(1);
      const capPct = (maxRepairFraction * 100).toFixed(0);
      const reason = `Escalated: ${failedBeatIds.size}/${totalBeats} beats (${pct}%) have blocking defects, exceeding ${capPct}% surgical repair cap.`;
      repairHistory.push({
        round,
        beatIds: [...failedBeatIds],
        action: 'escalate_too_many_defects',
        costUsd: 0,
        beforeVerdict: beforeVerdict.verdict,
        afterVerdict: 'escalated_too_many_defects',
        beforeScore,
        afterScore: beforeScore,
        detail: reason,
        escalated: true,
      });
      return finalize('escalated_too_many_defects', reason);
    }

    // 3. Bucket defects by repair target for this round.
    const mediaGroups = new Map<string, { beatIdx: number; defects: MultimodalCriticDefect[]; target: 'video_clip' | 'still' }>();
    const cardGroups = new Map<string, { beatIdx: number; defects: MultimodalCriticDefect[] }>();
    const pacingGroups = new Map<string, { beatIdx: number; defects: MultimodalCriticDefect[] }>();
    const audioDefects: MultimodalCriticDefect[] = [];
    const affectedChapterSet = new Set<number>();

    for (const m of mappedDefects) {
      if (m.target === 'audio_line') {
        audioDefects.push(m.defect);
        affectedChapterSet.add(resolveChapterIndexForDefect(m.defect, beats, latestChapterTimings));
        continue;
      }
      if (m.beatIdx < 0 || !m.beat) {
        // Global unlocated visual/pacing defect falls back to pacing/human review without blind spend.
        audioDefects.push(m.defect);
        continue;
      }
      if (
        m.target === 'card' ||
        (m.beat.visualStrategy === 'motion-diagram' && (m.target === 'video_clip' || m.target === 'still'))
      ) {
        const g = cardGroups.get(m.beat.beatId) ?? { beatIdx: m.beatIdx, defects: [] };
        g.defects.push(m.defect);
        cardGroups.set(m.beat.beatId, g);
      } else if (m.target === 'pacing') {
        const g = pacingGroups.get(m.beat.beatId) ?? { beatIdx: m.beatIdx, defects: [] };
        g.defects.push(m.defect);
        pacingGroups.set(m.beat.beatId, g);
      } else {
        const targetKind: 'video_clip' | 'still' = m.target === 'video_clip' ? 'video_clip' : 'still';
        const g = mediaGroups.get(m.beat.beatId) ?? { beatIdx: m.beatIdx, defects: [], target: targetKind };
        if (targetKind === 'video_clip') g.target = 'video_clip';
        g.defects.push(m.defect);
        mediaGroups.set(m.beat.beatId, g);
      }
    }

    // 4. Prepare candidate clone + pre-dispatch cost estimation (downgrade video -> still if tight on budget).
    const candidateBible = cloneBible(workingBible);
    const candidateBeats = candidateBible.visualPlan?.beats ?? [];
    const existingShots: ShotAssetManifest[] = candidateBible.renderedAssets?.shotAssets ?? [];
    const touchedBeatIds: string[] = [];
    const repairNoncesByBeatId: Record<string, string> = {};
    const mediaBeatIds: string[] = [];
    const actionSummaries: string[] = [];

    const stillPricing = resolveImagePricing(resolveAiVisualsPurpose('still-generation').model);
    const estStillUsd = resolvePlanningStillUsd(stillPricing, { landscape: true, quality: 'low' });
    const remainingBudgetUsd = Math.max(0, config.maxRunCostUsd - totalSpentUsd);

    const plannedVideoSecBefore = existingShots.reduce(
      (sum, s) => sum + (s.strategy === 'generative-video' ? (s.durationSec ?? 4) : 0),
      0,
    );
    let projectedVideoSec = plannedVideoSecBefore;

    let roundDeltaCostUsd = 0;

    for (const [beatId, group] of mediaGroups) {
      const beat = candidateBeats[group.beatIdx];
      if (!beat) continue;
      const cornerCrop = planVideoCornerCrop(beat, group.defects);
      if (cornerCrop) {
        // $0.00: keep the paid clip, punch in at render time (no media dispatch, no nonce).
        beat.videoCropOverride = cornerCrop;
        touchedBeatIds.push(beatId);
        actionSummaries.push(`crop video_clip:${beatId} (${cornerCrop.scale.toFixed(2)}x)`);
        continue;
      }
      const guidance = group.defects.map((d) => d.fixGuidance ?? d.detail).join(' | ');
      const nonce = makeRepairNonce(candidateBible.runId, round, beatId, guidance);
      repairNoncesByBeatId[beatId] = nonce;
      mediaBeatIds.push(beatId);
      touchedBeatIds.push(beatId);
      // A regenerated/downgraded asset replaces the clip, so any earlier punch-in no longer applies.
      delete beat.videoCropOverride;

      const isClipPacingIssue = group.defects.some((d) => d.category === 'video_clip_pacing');
      const modelKey = beat.videoModel ?? defaultVideoModel;
      const clipRes = resolveClipResolution(modelKey);
      const clipDur = snapDurationForModel(modelKey, beat.videoDurationSec ?? 4);
      const estClipUsd = Number(estimateVideoClipCostUsd(modelKey, clipDur, { resolution: clipRes, audio: false }));

      if (group.target === 'video_clip') {
        if (beat.visualStrategy === 'generative-video') {
          const alreadyRegeneratedClip = repairHistory.some(
            (entry) =>
              Boolean(entry.beatIds?.includes(beatId)) &&
              typeof entry.action === 'string' &&
              entry.action.includes(`regen video_clip:${beatId}`),
          );
          const wantsIllustrationStill =
            group.defects.some((d) => d.category === 'visual_style_rupture') ||
            /\b(?:architectural|engineering)\s+illustration\b|\b2\.5d\s+push\b|\bstatic\s+still\b/i.test(guidance);
          if (
            isClipPacingIssue ||
            alreadyRegeneratedClip ||
            wantsIllustrationStill ||
            (!stub && remainingBudgetUsd < estClipUsd + EST_CRITIC_REVERIFY_USD)
          ) {
            beat.visualStrategy = 'ai-still';
            if (!beat.cameraIntent || beat.cameraIntent === 'none') beat.cameraIntent = 'push-in';
            const cleanedGuidance = guidance
              .replace(/\bRe-render the video clip[^.]*\.?/gi, '')
              .replace(/\s{2,}/g, ' ')
              .trim();
            const invariantHint = beat.visualInvariant?.trim()
              ? ` Active scene flow: ${beat.visualInvariant.trim()}`
              : '';
            const downgradePromptBase = `${beat.stillPrompt ?? beat.videoPrompt ?? beat.clauseText}${invariantHint}`;
            const downgradeGuidance = `${cleanedGuidance ? `${cleanedGuidance} ` : ''}Single unified 16:9 architectural cross-section still with zero UI overlays, zero charts, zero coordinate axes, zero tick marks, zero text labels, and clean warm-ivory margins.`;
            beat.stillPrompt = appendRepairGuidance(downgradePromptBase, downgradeGuidance);
            projectedVideoSec = Math.max(0, projectedVideoSec - clipDur);
            actionSummaries.push(
              wantsIllustrationStill
                ? `downgrade style-clash-video->still:${beatId}`
                : alreadyRegeneratedClip
                  ? `downgrade repeat-bad-video->still:${beatId}`
                  : `downgrade video->still:${beatId}`,
            );
          } else {
            beat.videoPrompt = appendRepairGuidance(beat.videoPrompt ?? beat.stillPrompt ?? beat.clauseText, guidance);
            if (beat.videoMode === 'image-to-video') {
              beat.initialStateStillPrompt = appendRepairGuidance(beat.initialStateStillPrompt, guidance);
            }
            actionSummaries.push(`regen video_clip:${beatId}`);
          }
        } else {
          // Upgrade to generative-video only if within both seconds cap and USD budget.
          if (
            !isClipPacingIssue &&
            projectedVideoSec + clipDur <= maxGenerativeVideoSeconds &&
            (stub || remainingBudgetUsd >= estClipUsd + EST_CRITIC_REVERIFY_USD)
          ) {
            beat.visualStrategy = 'generative-video';
            beat.videoMode = beat.initialStateStillPrompt ? 'image-to-video' : 'text-to-video';
            beat.videoDurationSec = clipDur;
            beat.videoPrompt = appendRepairGuidance(beat.videoPrompt ?? beat.stillPrompt ?? beat.clauseText, guidance);
            projectedVideoSec += clipDur;
            actionSummaries.push(`upgrade still->video_clip:${beatId}`);
          } else {
            beat.visualStrategy = 'ai-still';
            beat.stillPrompt = appendRepairGuidance(beat.stillPrompt ?? beat.clauseText, guidance);
            actionSummaries.push(`regen still(budget-held):${beatId}`);
          }
        }
      } else {
        const overStillCard = isOverStillEditorialCard(beat);
        const wantsCardRemoved = group.defects.some((d) =>
          /\b(?:remove|drop|delete)\s+(?:the\s+)?(?:lower[- ]third|card)\b/i.test(
            `${d.detail} ${d.fixGuidance ?? ''}`,
          ),
        );
        const hadPriorStillRepair = repairHistory.some(
          (entry) =>
            Boolean(entry.beatIds?.includes(beatId) || entry.beatId === beatId) &&
            typeof entry.action === 'string' &&
            entry.action.includes(`regen still:${beatId}`),
        );
        const hasMechanicalOrFlowDefect = group.defects.some(
          (d) => d.category === 'visual_physics_error' || d.category === 'reversed_flow_direction',
        );
        const hasDirectionalFlowDefect = group.defects.some(
          (d) => d.category === 'reversed_flow_direction',
        );
        const hasOperationalStateMismatch = group.defects.some((d) =>
          /\b(open|closed|shut|lowered|raised|retracted|extended|sunk|sealed|flow\s+direction|flow\s+arrow|invert\s+(?:the\s+)?.*arrow)\b/i.test(
            `${d.detail} ${d.fixGuidance ?? ''}`,
          ),
        );
        if (
          !overStillCard &&
          beat.visualStrategy === 'ai-still' &&
          hasMechanicalOrFlowDefect &&
          (hasDirectionalFlowDefect || hadPriorStillRepair || hasOperationalStateMismatch)
        ) {
          const repairFn = config.repairMotionDiagramFn ?? repairMotionDiagramBeat;
          const diagRes = await repairFn({
            beat,
            fixGuidance: guidance,
            visualSkin: candidateBible.channelProfile.visual?.visualSkin,
            stub,
          });
          const diagCost = stub ? 0 : roundUsd(diagRes.costUsd);
          roundDeltaCostUsd = roundUsd(roundDeltaCostUsd + diagCost);
          totalSpentUsd = roundUsd(totalSpentUsd + diagCost);
          if (diagRes.ok) {
            const idxInMedia = mediaBeatIds.lastIndexOf(beatId);
            if (idxInMedia >= 0) mediaBeatIds.splice(idxInMedia, 1);
            delete repairNoncesByBeatId[beatId];
            beat.visualStrategy = 'motion-diagram';
            beat.cameraIntent = 'static-diagram';
            beat.motionDiagram = diagRes.motionDiagram;
            delete beat.focalBox;
            delete beat.detailLoupe;
            const prevShot = existingShots[group.beatIdx];
            if (prevShot) {
              existingShots[group.beatIdx] = {
                beatId,
                strategy: 'motion-diagram',
                durationSec: prevShot.durationSec ?? beat.estimatedDurationSec ?? 4.5,
                costUsd: 0,
                cached: true,
              };
            }
            actionSummaries.push(`escalate ai-still->motion-diagram:${beatId} (${diagRes.summary})`);
            continue;
          }
        }
        if (!overStillCard || wantsCardRemoved) {
          beat.visualStrategy = 'ai-still';
        }
        const { hasLoupeDefect, hasUnderlyingStillIssue } = classifyLoupeDefect(beat, group.defects);
        if (hasLoupeDefect && !hasUnderlyingStillIssue) {
          delete beat.detailLoupe;
          const idxInMedia = mediaBeatIds.lastIndexOf(beatId);
          if (idxInMedia >= 0) mediaBeatIds.splice(idxInMedia, 1);
          delete repairNoncesByBeatId[beatId];
          actionSummaries.push(`drop detailLoupe:${beatId}`);
          continue;
        }
        if (hasLoupeDefect) {
          delete beat.detailLoupe;
        }
        const hasCompositeOrGhostDefect = group.defects.some((d) =>
          /(compositing|double[- ]expos|bleed|dissolve|ghost|translucent)/i.test(
            `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`,
          ),
        );
        const hasSplitPanelDefect = group.defects.some((d) =>
          /\b(multi[- ]?(?:strip|panel)|horizontally\s+stacked|stacked\s+strips|tiling\s+artifact|slic(?:ed|ing)\s+(?:and\s+tiling|horizontally)|corrupted_frame)\b/i.test(
            `${d.category} ${d.detail} ${d.fixGuidance ?? ''}`,
          ),
        );
        let baseStillPrompt = sanitizeStillRepairPrompt(
          beat.stillPrompt ?? beat.videoPrompt ?? beat.clauseText,
          hasCompositeOrGhostDefect,
        );
        if (hasSplitPanelDefect) {
          baseStillPrompt = baseStillPrompt.replace(/\b[Aa]\s+separate\s+/g, 'An integrated parallel ');
        }
        const rawSanitizedGuidance = hasLoupeDefect
          ? stripLoupeGuidance(guidance)
          : guidance;
        const sanitizedGuidance = hasSplitPanelDefect
          ? rawSanitizedGuidance
              .replace(/\b(?:without|no)\s+multi[- ]?(?:strip|panel)\s+collage\s+artifacts\b/gi, '')
              .trim()
          : rawSanitizedGuidance;
        const anchorSuffix = overStillCard && !wantsCardRemoved ? buildOverStillAnchorSuffix(overStillCard) : '';
        const splitLockSuffix = hasSplitPanelDefect
          ? ' Render strictly ONE continuous unbroken top-down 16:9 map scene filling all edges cleanly from top to bottom with zero secondary profile bands along the bottom edge, zero horizontal divider strips, and zero dotted markings or pseudo-lettering.'
          : '';
        const effectiveGuidance = hasCompositeOrGhostDefect
          ? `${sanitizedGuidance}${anchorSuffix}${splitLockSuffix} Single crisp opaque illustration with zero double exposure, zero transparent bleed, and zero ghost overlays.`
          : `${sanitizedGuidance}${anchorSuffix}${splitLockSuffix}`;
        beat.stillPrompt = appendRepairGuidance(baseStillPrompt, effectiveGuidance);
        if (hasCompositeOrGhostDefect) {
          beat.transitionOut = 'cut';
          const prevBeat = group.beatIdx > 0 ? candidateBeats[group.beatIdx - 1] : undefined;
          if (prevBeat && prevBeat.chapterIndex === beat.chapterIndex) {
            prevBeat.transitionOut = 'cut';
          }
        }
        actionSummaries.push(
          hasLoupeDefect
            ? `drop detailLoupe+regen still:${beatId}`
            : overStillCard && !wantsCardRemoved
              ? `regen over_still:${beatId}`
              : `regen still:${beatId}`,
        );
      }
    }

    for (const [beatId, group] of cardGroups) {
      const beat = candidateBeats[group.beatIdx];
      if (!beat) continue;
      touchedBeatIds.push(beatId);
      if (beat.visualStrategy === 'motion-diagram') {
        const { hasLoupeDefect, hasUnderlyingDiagramIssue } = classifyLoupeDefect(beat, group.defects);
        if (hasLoupeDefect && !hasUnderlyingDiagramIssue) {
          delete beat.detailLoupe;
          actionSummaries.push(`drop detailLoupe:${beatId}`);
          continue;
        }
        if (hasLoupeDefect) {
          delete beat.detailLoupe;
        }
        const barrierSealComplaint = group.defects.some((d) =>
          /\b(hovers?|open\s+gap|gap\s+between|sill|seal(?:ed|ing)?\s+the\s+(?:channel|estuary|gap)|already\s+closed|firmly\s+contact)\b/i.test(
            `${d.detail} ${d.fixGuidance ?? ''}`,
          ),
        );
        const mdKind =
          (beat.motionDiagram as { kind?: string; variant?: string } | undefined)?.kind ??
          beat.motionDiagram?.variant;
        const diagBarriers =
          mdKind === 'chamber-and-barrier' &&
          Array.isArray((beat.motionDiagram as { barriers?: unknown[] }).barriers)
            ? ((beat.motionDiagram as { barriers: Array<{ fromValue?: number; toValue?: number; [k: string]: unknown }> }).barriers)
            : null;
        if (
          barrierSealComplaint &&
          diagBarriers &&
          diagBarriers.some((b) => b.fromValue !== undefined && b.toValue !== undefined && b.fromValue < b.toValue)
        ) {
          beat.motionDiagram = {
            ...beat.motionDiagram!,
            barriers: diagBarriers.map((b) =>
              b.fromValue !== undefined && b.toValue !== undefined && b.fromValue < b.toValue
                ? { ...b, fromValue: b.toValue, toValue: b.toValue }
                : b,
            ),
          };
          actionSummaries.push(`clamp motion_diagram_barrier_closed:${beatId} ($0.00)`);
          continue;
        }
        const rawGuidance = group.defects.map((d) => d.fixGuidance ?? d.detail).join(' | ');
        const guidance = hasLoupeDefect ? stripLoupeGuidance(rawGuidance) : rawGuidance;
        const priorDiagramRepair = repairHistory.some(
          (rh) =>
            (rh.beatId === beatId || rh.beatIds?.includes(beatId)) &&
            typeof rh.action === 'string' &&
            rh.action.includes(`motion_diagram:${beatId}`),
        );
        if (priorDiagramRepair) {
          beat.visualStrategy = 'ai-still';
          beat.stillPrompt = appendRepairGuidance(beat.stillPrompt ?? beat.clauseText, guidance);
          repairNoncesByBeatId[beatId] = makeRepairNonce(candidateBible.runId, round, beatId, guidance);
          mediaBeatIds.push(beatId);
          actionSummaries.push(`downgrade motion_diagram->ai-still:${beatId} (repeated defect)`);
        } else {
          const repairFn = config.repairMotionDiagramFn ?? repairMotionDiagramBeat;
          const diagRes = await repairFn({
            beat,
            fixGuidance: guidance,
            visualSkin: candidateBible.channelProfile.visual?.visualSkin,
            stub,
          });
          const diagCost = stub ? 0 : roundUsd(diagRes.costUsd);
          roundDeltaCostUsd = roundUsd(roundDeltaCostUsd + diagCost);
          totalSpentUsd = roundUsd(totalSpentUsd + diagCost);
          if (diagRes.ok) {
            beat.motionDiagram = diagRes.motionDiagram;
            actionSummaries.push(
              hasLoupeDefect
                ? `drop detailLoupe+motion_diagram:${beatId} (${diagRes.summary})`
                : `motion_diagram:${beatId} (${diagRes.summary})`,
            );
          } else {
            beat.visualStrategy = 'ai-still';
            beat.stillPrompt = appendRepairGuidance(beat.stillPrompt ?? beat.clauseText, guidance);
            repairNoncesByBeatId[beatId] = makeRepairNonce(candidateBible.runId, round, beatId, guidance);
            mediaBeatIds.push(beatId);
            actionSummaries.push(`downgrade motion_diagram->ai-still:${beatId} (${diagRes.reason})`);
          }
        }
        continue;
      }
      const res = repairEditorialCardSpec(beat, group.defects);
      beat.cardSpec = res.cardSpec;
      const overStillCard = isOverStillEditorialCard(beat);
      if (overStillCard && hasBackgroundStillMismatchDefect(group.defects)) {
        const rawGuidance = group.defects.map((d) => d.fixGuidance ?? d.detail).join(' | ');
        const effectiveGuidance = `${rawGuidance}${buildOverStillAnchorSuffix(overStillCard)}`;
        beat.stillPrompt = appendRepairGuidance(beat.stillPrompt ?? beat.clauseText, effectiveGuidance);
        repairNoncesByBeatId[beatId] = makeRepairNonce(candidateBible.runId, round, beatId, effectiveGuidance);
        mediaBeatIds.push(beatId);
        actionSummaries.push(`card+over_still_regen:${beatId} (${res.summary})`);
      } else {
        actionSummaries.push(`card:${beatId} (${res.summary})`);
      }
    }

    if (!candidateBible.renderedAssets) {
      candidateBible.renderedAssets = {
        narrationSegments: [],
        wordTimestamps: [],
        shotAssets: existingShots,
        musicTracks: [],
        sfxCues: [],
      };
    } else {
      candidateBible.renderedAssets.shotAssets = existingShots;
    }

    for (const [beatId, group] of pacingGroups) {
      const beat = candidateBeats.find((b) => b.beatId === beatId);
      if (!beat) continue;
      touchedBeatIds.push(beatId);
      const summary = repairLocalBeatPacing(beat, group.defects, {
        beats: candidateBeats,
        shotAssets: existingShots,
      });
      actionSummaries.push(`pacing:${beatId} (${summary})`);
    }

    const affectedChapters = [...affectedChapterSet].sort((a, b) => a - b);
    const hasRealAudioRepair = affectedChapters.length > 0 && chapters.length > 0;
    const estMediaUsd = estimateMediaRepairCostUsd({
      beatsToRepair: mediaBeatIds
        .map((id) => candidateBeats.find((b) => b.beatId === id))
        .filter((b): b is VisualPlanBeat => Boolean(b)),
      defaultVideoModel,
      stub,
    });
    const ttsProvider: MediaProvider = config.ttsProvider ?? 'openai';
    const sttProvider: MediaProvider = config.transcriptionProvider ?? ttsProvider;
    const estAudioUsd =
      !stub && hasRealAudioRepair && !config.repairAudioFn
        ? estimateAudioRepairCostUsd(chapters, affectedChapters, ttsProvider, sttProvider, config.voice, config.ttsModelTier)
        : 0;
    const estCriticUsd = stub ? 0 : EST_CRITIC_REVERIFY_USD;
    const estRoundUsd = roundUsd(estMediaUsd + estAudioUsd + estCriticUsd);

    if (!stub && estRoundUsd > remainingBudgetUsd + 1e-6) {
      const reason = `Budget cap reached before repair round ${round}: est=$${estRoundUsd.toFixed(4)} > remaining=$${remainingBudgetUsd.toFixed(4)} (cap=$${config.maxRunCostUsd.toFixed(2)}).`;
      repairHistory.push({
        round,
        beatIds: touchedBeatIds,
        action: 'budget_cap_abort',
        costUsd: 0,
        beforeVerdict: beforeVerdict.verdict,
        afterVerdict: 'needs_human_review',
        beforeScore,
        afterScore: beforeScore,
        detail: reason,
        escalated: true,
      });
      return finalize('needs_human_review', reason, true);
    }

    // 5. Execute targeted repairs only for the affected beats / chapters.

    if (mediaBeatIds.length > 0) {
      const assetRes = await resolveAssetsForVisualPlan(candidateBible, {
        ...config.assetRouterOptions,
        maxGenerativeVideoSeconds,
        defaultVideoModel,
        maxRunCostUsd: config.maxRunCostUsd,
        priorSpentUsd: totalSpentUsd,
        stub,
        signal: config.signal,
        targetBeatIds: mediaBeatIds,
        existingShotAssets: existingShots,
        repairNoncesByBeatId,
      });
      const updated = applyAssetRouterResultToBible(candidateBible, assetRes);
      candidateBible.renderedAssets = updated.renderedAssets;
      candidateBible.qaReports = updated.qaReports;
      roundDeltaCostUsd = roundUsd(roundDeltaCostUsd + assetRes.totalCostUsd);
      totalSpentUsd = roundUsd(totalSpentUsd + assetRes.totalCostUsd);
    }

    if (hasRealAudioRepair) {
      const audioNonce = makeRepairNonce(
        candidateBible.runId,
        round,
        `audio-ch-${affectedChapters.join('_')}`,
        audioDefects.map((d) => d.fixGuidance ?? d.detail).join('|'),
      );
      const audioWorkDir = config.audioWorkDir ?? path.join(process.cwd(), 'data', 'repair-audio', candidateBible.runId);
      const audioOutputPath = config.audioOutputPath ?? path.join(audioWorkDir, `narration-repair-r${round}.mp3`);

      const audioRes = config.repairAudioFn
        ? await config.repairAudioFn({
            bible: candidateBible,
            affectedChapters,
            defects: audioDefects,
            repairNonce: audioNonce,
            remainingBudgetUsd: Math.max(0, config.maxRunCostUsd - totalSpentUsd),
            workDir: audioWorkDir,
            outputPath: audioOutputPath,
          })
        : stub
          ? { costUsd: 0 }
          : await defaultRepairAudio({
              bible: candidateBible,
              chapters,
              affectedChapters,
              defects: audioDefects,
              repairNonce: audioNonce,
              workDir: audioWorkDir,
              outputPath: audioOutputPath,
              voice: config.voice,
              presetKey: config.presetKey,
              ttsProvider,
              ttsModelTier: config.ttsModelTier,
              transcriptionProvider: sttProvider,
            });

      roundDeltaCostUsd = roundUsd(roundDeltaCostUsd + audioRes.costUsd);
      totalSpentUsd = roundUsd(totalSpentUsd + audioRes.costUsd);
      if (audioRes.narrationAudioPath) latestNarrationAudioPath = audioRes.narrationAudioPath;
      if (audioRes.chapterTimings) latestChapterTimings = audioRes.chapterTimings;
      if (audioRes.words) {
        latestWords = audioRes.words;
        candidateBible.renderedAssets = {
          narrationSegments: audioRes.narrationSegments ?? candidateBible.renderedAssets?.narrationSegments ?? [],
          wordTimestamps: audioRes.words as unknown as Array<Record<string, unknown>>,
          shotAssets: candidateBible.renderedAssets?.shotAssets ?? [],
          musicTracks: candidateBible.renderedAssets?.musicTracks ?? [],
          sfxCues: candidateBible.renderedAssets?.sfxCues ?? [],
        };
      }
      if (audioRes.chunkPaths) latestChunkPaths = audioRes.chunkPaths;
      if (!stub && !config.repairAudioFn && candidateBible.visualPlan) {
        const audioPlan = planAudioDirection({
          storyArchitecture: candidateBible.storyArchitecture,
          chapters,
          visualPlan: candidateBible.visualPlan,
          presetKey: config.presetKey ?? candidateBible.channelProfile.direction?.preset ?? 'explainer',
          defaultVoice: config.voice ?? candidateBible.channelProfile.audio?.defaultVoice ?? 'cedar',
          defaultMoodTag: (candidateBible.channelProfile.audio?.defaultMoodTag as never) ?? 'calm',
          ttsProvider,
          transcriptionProvider: sttProvider,
          seed: candidateBible.runId,
        });
        Object.assign(candidateBible, applyAudioDirectionToBible(candidateBible, audioPlan));
      }
      actionSummaries.push(`audio_line:ch[${affectedChapters.join(',')}]`);
    }

    // Check remaining budget before re-render/re-critique.
    if (!stub && totalSpentUsd >= config.maxRunCostUsd) {
      const reason = `Budget cap reached after repair round ${round} assets ($${totalSpentUsd.toFixed(4)} / $${config.maxRunCostUsd.toFixed(2)}).`;
      repairHistory.push({
        round,
        beatIds: touchedBeatIds,
        action: actionSummaries.join('; ') || 'repair',
        costUsd: roundDeltaCostUsd,
        beforeVerdict: beforeVerdict.verdict,
        afterVerdict: 'needs_human_review',
        beforeScore,
        afterScore: beforeScore,
        detail: reason,
        escalated: true,
      });
      totalDeltaCostUsd = roundUsd(totalDeltaCostUsd + roundDeltaCostUsd);
      return finalize('needs_human_review', reason, true);
    }

    // Record touched beats
    for (const id of touchedBeatIds) allTouchedBeatIds.add(id);

    // 6. Re-render and re-critique the repaired cut.
    const nextCut = await renderAndCritiqueFn({
      bible: candidateBible,
      round,
      touchedBeatIds,
      regeneratedAudioChapters: hasRealAudioRepair ? affectedChapters : [],
      ...(latestNarrationAudioPath && { narrationAudioPath: latestNarrationAudioPath }),
      ...(latestChapterTimings.length > 0 && { chapterTimings: latestChapterTimings }),
      ...(latestWords && { words: latestWords }),
      ...(latestChunkPaths && { chunkPaths: latestChunkPaths }),
    });
    roundsCompleted = round;

    const criticUsd = stub ? 0 : roundUsd(nextCut.criticCostUsd ?? nextCut.verdict.costUsd ?? 0);
    roundDeltaCostUsd = roundUsd(roundDeltaCostUsd + criticUsd);
    totalSpentUsd = roundUsd(totalSpentUsd + criticUsd);
    totalDeltaCostUsd = roundUsd(totalDeltaCostUsd + roundDeltaCostUsd);

    const afterVerdict = nextCut.verdict;
    const afterScore = scoreCriticVerdict(afterVerdict);
    allVerdicts.push(afterVerdict);

    const primaryTarget = mappedDefects[0]?.target;
    const primaryNonce = touchedBeatIds.length > 0 ? repairNoncesByBeatId[touchedBeatIds[0]] : undefined;
    const keptAsBest = afterScore > bestScore || (isVerdictPassing(afterVerdict) && !isVerdictPassing(bestCut.verdict));

    repairHistory.push({
      round,
      ...(touchedBeatIds.length === 1 ? { beatId: touchedBeatIds[0] } : {}),
      ...(touchedBeatIds.length > 0 ? { beatIds: touchedBeatIds } : {}),
      ...(primaryTarget ? { repairTarget: primaryTarget } : {}),
      ...(primaryNonce ? { repairNonce: primaryNonce } : {}),
      action: actionSummaries.join('; ') || `repair_round_${round}`,
      costUsd: roundDeltaCostUsd,
      beforeVerdict: beforeVerdict.verdict,
      afterVerdict: afterVerdict.verdict,
      beforeScore,
      afterScore,
      detail: `touched=${touchedBeatIds.length} media=${mediaBeatIds.length} audioCh=${affectedChapters.length} keptAsBest=${keptAsBest} (estStillRef=$${estStillUsd.toFixed(4)})`,
    });

    await config.onRound?.({
      round,
      touchedBeatIds,
      regeneratedAudioChapters: hasRealAudioRepair ? affectedChapters : [],
      deltaCostUsd: roundDeltaCostUsd,
      beforeVerdict: beforeVerdict.verdict,
      afterVerdict: afterVerdict.verdict,
      beforeScore,
      afterScore,
      keptAsBest,
    });

    if (keptAsBest) {
      bestCut = nextCut;
      bestBible = cloneBible(candidateBible);
      bestRound = round;
      bestScore = afterScore;
      workingBible = candidateBible;
      currentCut = nextCut;
    } else if (afterScore < beforeScore) {
      // Repair worsened quality: retain highest-scoring rendered cut and escalate cleanly for human review.
      const reason = `Repair round ${round} worsened score (${beforeScore.toFixed(2)} -> ${afterScore.toFixed(2)}); retained highest-scoring cut from round ${bestRound}.`;
      return finalize('needs_human_review', reason);
    } else {
      workingBible = candidateBible;
      currentCut = nextCut;
    }

    if (isVerdictPassing(afterVerdict)) {
      return finalize('repaired_and_passed');
    }
  }

  return finalize(
    'needs_human_review',
    `Exhausted MAX_VIDEO_REPAIR_LOOPS=${maxLoops}; retained highest-scoring cut from round ${bestRound} (score=${bestScore.toFixed(2)}).`,
  );
}
