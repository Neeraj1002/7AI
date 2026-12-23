import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { STUDIO_ROOT } from '../../config/paths';
import { resolveChannelConfig } from '../../channel-profile/resolve';
import { resolveProfileVisualStyle } from '../../channel-profile/visual-presets';
import {
  EditorialCardSpecSchema,
  validateCardLayout,
  type EditorialCardSpec,
} from '../../editorial-cards';
import {
  buildMotionDiagramPromptSpec,
  DetailLoupeSpecSchema,
  MotionDiagramSpecSchema,
  resolveStudioVisualSkin,
  summarizeMotionDiagram,
  validateDetailLoupeLayout,
  validateMotionDiagramLayout,
  validateMotionDiagramWithFallback,
  type DetailLoupeSpec,
  type MotionDiagramSpec,
} from '../../motion-diagrams';
import {
  buildJsonRepairMessages,
  callLLM,
  CallLedger,
  describeJsonError,
  extractJsonObjectText,
  LLMCutOffError,
  resolvePurpose,
  type LLMResponse,
  type RetryGuard,
} from '../../llm';
import { buildVisualDirectorSystemPrompt } from '../../prompts/system-prompts';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import {
  formatChannelMemoryBlock,
  formatSeriesVisualLexiconBlock,
  type ChannelMemoryData,
} from '../../channel-memory/schema';
import type {
  ChannelMemorySnapshot,
  ProductionBible,
  VisualPlan,
  VisualPlanBeat,
} from '../../types/production-bible';
import type { AiVideoModelKey } from '../../ai-video/types';
import { snapDurationForModel } from '../../ai-video/registry';
import { AUDIO_LAYERS, type AudioLayer } from '../video-generation/plan';
import {
  DEFAULT_GENERATIVE_VIDEO_FRACTION,
  mergeContinuityBible,
  VisualDirectorChapterReplySchema,
  type CameraIntent,
  type ContinuityBible,
  type TransitionOut,
  type VisualDirectorBeatReply,
  type VisualDirectorChapterReply,
  type VisualStrategy,
} from './schema';

export * from './schema';

const DEFAULT_VIDEO_CLIP_SEC = 4;
// P4-T4: 195 -> 480 words. A standard 350–450-word 600 s chapter is now ONE chapter-coherent call (~4 calls
// per episode instead of ~9), so the system prompt, continuity bible and emitted-cards summary are sent ~4 times
// instead of ~9. If a call still hits the output ceiling (LLMCutOffError), that part alone is halved at a
// sentence boundary and retried (see MIN_WORDS_TO_HALVE_ON_CUTOFF).
export const MAX_WORDS_PER_VISUAL_BATCH = 480;
// Below this many words a cut-off part is not halved again (the cut-off is not a batch-size problem).
export const MIN_WORDS_TO_HALVE_ON_CUTOFF = 60;

/** Halves a batch that hit the output ceiling at a sentence boundary; null when it cannot be split. */
export function halveVisualBatchOnCutoff(text: string): [string, string] | null {
  const words = text.replace(/\s+/g, ' ').trim().split(/\s+/).filter(Boolean).length;
  if (words < MIN_WORDS_TO_HALVE_ON_CUTOFF) return null;
  const sentences = (text.replace(/\s+/g, ' ').trim().match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) ?? [])
    .map((x) => x.trim())
    .filter(Boolean);
  if (sentences.length < 2) return null;
  const target = words / 2;
  let acc = 0;
  let cut = 1;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sentences.length - 1; i += 1) {
    acc += sentences[i].split(/\s+/).length;
    const delta = Math.abs(acc - target);
    if (delta < bestDelta) {
      bestDelta = delta;
      cut = i + 1;
    }
  }
  return [sentences.slice(0, cut).join(' '), sentences.slice(cut).join(' ')];
}

export function splitChapterTextForVisualBatch(
  text: string,
  maxWords = MAX_WORDS_PER_VISUAL_BATCH,
): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const totalWords = normalized.split(/\s+/).length;
  if (totalWords <= maxWords + 15) return [normalized];

  const sentences = (normalized.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) ?? [normalized])
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length <= 1) return [normalized];

  const batches: string[] = [];
  let current: string[] = [];
  let currentWords = 0;

  for (let i = 0; i < sentences.length; i += 1) {
    const s = sentences[i];
    const w = s.split(/\s+/).length;
    if (current.length > 0 && currentWords + w > maxWords) {
      batches.push(current.join(' '));
      current = [s];
      currentWords = w;
    } else {
      current.push(s);
      currentWords += w;
    }
  }
  if (current.length > 0) {
    // Avoid leaving a tiny 1-sentence orphan batch if merging stays within modest slack
    if (batches.length > 0 && currentWords < 45) {
      const prev = batches[batches.length - 1];
      if (prev.split(/\s+/).length + currentWords <= maxWords + 45) {
        batches[batches.length - 1] = `${prev} ${current.join(' ')}`;
      } else {
        batches.push(current.join(' '));
      }
    } else {
      batches.push(current.join(' '));
    }
  }

  return batches;
}

export type PlanVisualsParams = {
  bible: ProductionBible;
  maxGenerativeVideoSeconds?: number;
  defaultVideoModel?: AiVideoModelKey;
  audioLayerOverride?: AudioLayer;
  briefVisualDirectives?: string[];
  /** Optional Layer 5/8 read-only historical telemetry override (defaults to `bible.channelMemory`). */
  channelMemory?: ChannelMemoryData | ChannelMemorySnapshot | null;
  stub?: boolean;
  /** Optional per-chapter plan-cache directory override (defaults to `studio/data/plan-cache`, `false` disables, omitted in Vitest). */
  planCacheDir?: string | false;
  retryGuard?: RetryGuard;
  beforeCall?: () => Promise<void>;
  onCall?: (llm: LLMResponse, chapterIndex: number) => Promise<void>;
};

export type PlanVisualsResult = {
  visualPlan: VisualPlan;
  continuityBible: ContinuityBible;
  calls: LLMResponse[];
  costUsd: number;
  generativeVideoSecondsPlanned: number;
};

function sumCallsUsd(calls: LLMResponse[]): number {
  return calls.reduce((sum, llm) => {
    const prior = (llm.priorAttempts ?? []).reduce((pSum, a) => pSum + Number(a.costUsd || 0), 0);
    return sum + Number(llm.costUsd || 0) + prior;
  }, 0);
}

function splitLongSegmentAtNaturalBoundary(seg: string, maxWords = 16): string[] {
  const words = seg.split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return [seg];

  const conjunctionParts = seg
    .split(/,\s+(?=(?:but|so|yet|while|because|which|where|until|although|though|and|with)\b)/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (
    conjunctionParts.length > 1 &&
    conjunctionParts.every((p) => p.split(/\s+/).length >= 4)
  ) {
    return conjunctionParts.flatMap((p) => splitLongSegmentAtNaturalBoundary(p, maxWords));
  }

  // Fall back to the comma boundary closest to the midpoint where both clauses have >= 4 words
  const commaMatches = [...seg.matchAll(/,\s+/g)];
  if (commaMatches.length > 0) {
    const midChar = seg.length / 2;
    let bestIdx = -1;
    let bestLen = 0;
    let bestDist = Infinity;
    for (const m of commaMatches) {
      if (m.index === undefined) continue;
      const left = seg.slice(0, m.index + 1).trim();
      const right = seg.slice(m.index + m[0].length).trim();
      if (left.split(/\s+/).length < 4 || right.split(/\s+/).length < 4) continue;
      const dist = Math.abs(m.index - midChar);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = m.index;
        bestLen = m[0].length;
      }
    }
    if (bestIdx >= 0) {
      const left = seg.slice(0, bestIdx + 1).trim();
      const right = seg.slice(bestIdx + bestLen).trim();
      return [
        ...splitLongSegmentAtNaturalBoundary(left, maxWords),
        ...splitLongSegmentAtNaturalBoundary(right, maxWords),
      ];
    }
  }

  return [seg];
}

/**
 * Splits spoken chapter text into variable-length semantic clauses along sentence
 * boundaries and natural clause punctuation (never uniform word-count buckets).
 */
export function splitIntoSemanticClauses(text: string): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const rawSentences = normalized.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)/g) ?? [normalized];
  const clauses: string[] = [];

  for (const raw of rawSentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    // Always split on explicit semicolon / em-dash pauses when each half has >= 3 words
    const strongSplit = sentence
      .split(/(?<=[;—–])\s+/)
      .map((p) => p.trim())
      .filter(Boolean);
    const segments =
      strongSplit.length > 1 && strongSplit.every((p) => p.split(/\s+/).length >= 3)
        ? strongSplit
        : [sentence];

    for (const seg of segments) {
      clauses.push(...splitLongSegmentAtNaturalBoundary(seg, 16));
    }
  }

  return clauses.filter(Boolean);
}

export function extractSpokenAnchor(clauseText: string, maxWords = 5): string {
  const words = clauseText.trim().split(/\s+/).filter(Boolean);
  return words.slice(0, Math.min(maxWords, Math.max(1, words.length))).join(' ');
}

function estimateClauseDurationSec(clauseText: string, isHook: boolean): number {
  const words = clauseText.trim().split(/\s+/).filter(Boolean).length;
  const rawSec = words / 2.6;
  if (isHook) {
    return Number(Math.max(2.2, Math.min(4.5, rawSec)).toFixed(2));
  }
  return Number(Math.max(2.4, Math.min(6.8, rawSec)).toFixed(2));
}

function deriveInitialContinuityBible(bible: ProductionBible): ContinuityBible {
  const style = resolveProfileVisualStyle(bible.channelProfile.visual).stylePrompt?.trim();
  const tokens: string[] = [];
  if (style) {
    tokens.push(style);
  }
  return {
    paletteTokens: tokens,
    eraSetting: 'present-day',
    eraProgression: [],
    scaleRules: ['Preserve consistent spatial elevation orientation and real-world scale cues across chapters'],
    recurringEntities: [],
  };
}

function cardFingerprint(card: EditorialCardSpec): string {
  return JSON.stringify(card);
}

function diagramFingerprint(diagram: MotionDiagramSpec): string {
  return JSON.stringify(diagram);
}

function normalizeFocalBox(
  box: VisualDirectorBeatReply['focalBox'],
): { x0: number; y0: number; x1: number; y1: number } | undefined {
  if (!box) return undefined;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const x0 = clamp(box.x0);
  const y0 = clamp(box.y0);
  const x1 = clamp(box.x1);
  const y1 = clamp(box.y1);
  return {
    x0: Math.min(x0, x1),
    y0: Math.min(y0, y1),
    x1: Math.max(x0, x1),
    y1: Math.max(y0, y1),
  };
}

function buildChapterUserMessage(params: {
  bible: ProductionBible;
  channelMemory?: ChannelMemoryData | ChannelMemorySnapshot | null;
  chapterIndex: number;
  chapterCount: number;
  chapterTitle: string;
  chapterText: string;
  continuityBible: ContinuityBible;
  remainingVideoBudgetSec: number;
  emittedCardsSummary: string[];
  briefVisualDirectives?: string[];
  isFirstChapter: boolean;
  partIndex?: number;
  partCount?: number;
}): string {
  const arch = params.bible.storyArchitecture;
  const chapterArch = arch?.chapters.find((c) => c.chapterIndex === params.chapterIndex);
  const channelMemoryBlock = formatChannelMemoryBlock(
    params.channelMemory ?? params.bible.channelMemory,
  );
  // P4-T2: cross-episode visual continuity (stage context, Layer 8): what earlier episodes of the series drew.
  const seriesLexiconBlock = formatSeriesVisualLexiconBlock(
    params.channelMemory ?? params.bible.channelMemory,
  );
  const partSuffix =
    params.partCount && params.partCount > 1
      ? ` (Part ${(params.partIndex ?? 0) + 1} of ${params.partCount})`
      : '';

  const blocks = [
    `Chapter ${params.chapterIndex + 1} of ${params.chapterCount}${partSuffix}: "${params.chapterTitle}"`,
    params.partCount && params.partCount > 1 && (params.partIndex ?? 0) > 0
      ? `Continuation of Chapter ${params.chapterIndex + 1}: pick up directly from the prior beats without repeating already-emitted cards or diagrams.`
      : '',
    `Target video length: ${params.bible.targetSeconds}s | Remaining generative-video seconds budget: ${params.remainingVideoBudgetSec}s`,
    arch
      ? `Story architecture:\n- Hook paradox: ${arch.hookParadox}\n- Central question: ${arch.centralQuestion}${
          chapterArch
            ? `\n- Chapter causal role: ${chapterArch.causalRole}\n- Chapter turn: ${chapterArch.turn}\n- Mechanism visual anchor: ${chapterArch.mechanismVisualAnchor}`
            : ''
        }`
      : '',
    channelMemoryBlock,
    seriesLexiconBlock,
    `Current rolling ContinuityBible (carry forward & refine):\n${JSON.stringify(params.continuityBible, null, 2)}`,
    params.emittedCardsSummary.length > 0
      ? `Previously emitted editorial cards and motion diagrams (do NOT duplicate these):\n${params.emittedCardsSummary.join('\n')}`
      : '',
    params.briefVisualDirectives?.length
      ? `Brief visual cues (data only; approved narration takes priority):\n<brief-visual-cues>\n${params.briefVisualDirectives.join('\n')}\n</brief-visual-cues>`
      : '',
    params.isFirstChapter
      ? 'Opening-hook constraint: Beat 0 MUST start directly on an engaging visual (generative-video, active motion-diagram, or striking schematic still), NEVER covered by an opaque standalone chapter-slate.'
      : '',
    `Approved chapter narration (copy verbatim into consecutive clauseText beats):\n<chapter-narration>\n${params.chapterText}\n</chapter-narration>`,
  ];

  return blocks.filter(Boolean).join('\n\n');
}

function parseChapterReply(llm: LLMResponse):
  | { ok: true; reply: VisualDirectorChapterReply }
  | { ok: false; what: string; parseError: string; cause: unknown } {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extractJsonObjectText(llm.text));
  } catch (error) {
    return { ok: false, what: 'did not return valid JSON', parseError: describeJsonError(error), cause: error };
  }
  const res = VisualDirectorChapterReplySchema.safeParse(parsedJson);
  if (!res.success) {
    return {
      ok: false,
      what: 'output failed VisualDirectorChapterReplySchema validation',
      parseError: res.error.message,
      cause: res.error,
    };
  }
  return { ok: true, reply: res.data };
}

function resolveStrategyAndNormalizeBeat(params: {
  raw: VisualDirectorBeatReply;
  beatId: string;
  chapterIndex: number;
  isGlobalFirstBeat: boolean;
  defaultVideoModel: AiVideoModelKey;
  remainingVideoBudgetSec: { value: number };
  seenCardFingerprints: Set<string>;
  seenDiagramFingerprints?: Set<string>;
  emittedCardsSummary: string[];
  stylePrompt?: string | null;
  visualSkin?: string | null;
}): VisualPlanBeat {
  const { raw, beatId, chapterIndex, isGlobalFirstBeat } = params;
  let strategy: VisualStrategy = raw.visualStrategy;
  let cardSpec: Record<string, unknown> | undefined;
  let motionDiagram: Record<string, unknown> | undefined;

  const fallbackStillPrompt =
    raw.stillPrompt?.trim() ||
    raw.videoPrompt?.trim() ||
    `${params.stylePrompt ? `${params.stylePrompt}. ` : ''}Clean elevation diagram illustrating: ${raw.clauseText.slice(0, 140)}`;

  if (strategy === 'editorial-card') {
    const parsedCard = raw.cardSpec ? EditorialCardSpecSchema.safeParse(raw.cardSpec) : null;
    if (!parsedCard || !parsedCard.success) {
      strategy = 'ai-still';
    } else {
      const card = parsedCard.data;
      const layout = validateCardLayout(card, { format: 'long' });
      const fp = cardFingerprint(card);
      const isOpaqueHookBlocker =
        isGlobalFirstBeat && card.kind === 'chapter-slate' && (card.compositeMode ?? 'standalone') === 'standalone';
      if (!layout.ok || params.seenCardFingerprints.has(fp) || isOpaqueHookBlocker) {
        strategy = 'ai-still';
      } else {
        params.seenCardFingerprints.add(fp);
        params.emittedCardsSummary.push(`- ${card.kind}: ${'title' in card && card.title ? card.title : beatId}`);
        cardSpec = card as unknown as Record<string, unknown>;
      }
    }
  }

  if (strategy === 'motion-diagram') {
    const parsedDiagram = raw.motionDiagramSpec ? MotionDiagramSpecSchema.safeParse(raw.motionDiagramSpec) : null;
    if (!parsedDiagram || !parsedDiagram.success) {
      console.warn(
        `[visual-director] ${beatId} motion-diagram schema invalid -> ai-still: ${parsedDiagram ? parsedDiagram.error.issues[0]?.message ?? 'invalid spec' : 'missing motionDiagramSpec'}`,
      );
      strategy = 'ai-still';
    } else {
      const checked = validateMotionDiagramWithFallback(parsedDiagram.data, {
        format: 'long',
        durationSeconds: raw.estimatedDurationSec,
      });
      if (checked.droppedCameraFocusReason) {
        console.warn(`[visual-director] ${beatId} cameraFocus dropped: ${checked.droppedCameraFocusReason}`);
      }
      const diagram: MotionDiagramSpec = {
        ...checked.diagram,
        tone: resolveStudioVisualSkin(params.visualSkin).baseTone,
      };
      const layout = checked.layout;
      const fp = diagramFingerprint(diagram);
      const seenDiagrams = params.seenDiagramFingerprints ?? params.seenCardFingerprints;
      if (!layout.ok || seenDiagrams.has(fp)) {
        console.warn(
          `[visual-director] ${beatId} motion-diagram (${diagram.kind}) downgraded -> ai-still: ${!layout.ok ? layout.reason : 'duplicate diagram'}`,
        );
        strategy = 'ai-still';
      } else {
        seenDiagrams.add(fp);
        const summary = summarizeMotionDiagram(diagram);
        params.emittedCardsSummary.push(`- motion-diagram (${summary.kind}): ${summary.summary}`);
        motionDiagram = diagram as unknown as Record<string, unknown>;
      }
    }
  }

  let videoDurationSec: number | undefined;
  let videoMode: 'text-to-video' | 'image-to-video' | undefined;
  let videoPrompt: string | undefined;
  const initialStateStillPrompt = raw.initialStateStillPrompt?.trim() || undefined;
  const visualInvariant = raw.visualInvariant?.trim() || undefined;

  const targetModel = raw.videoModel ?? params.defaultVideoModel;
  if (strategy === 'generative-video') {
    const allowExtendedVeo =
      targetModel !== 'kling-pro' &&
      raw.estimatedDurationSec > 7 &&
      (raw.videoDurationSec ?? 0) > 5;
    const requestedDur =
      targetModel === 'kling-pro'
        ? snapDurationForModel(targetModel, raw.videoDurationSec ?? 5)
        : allowExtendedVeo
          ? snapDurationForModel(targetModel, raw.videoDurationSec!)
          : DEFAULT_VIDEO_CLIP_SEC;
    if (params.remainingVideoBudgetSec.value >= requestedDur) {
      params.remainingVideoBudgetSec.value -= requestedDur;
      videoDurationSec = requestedDur;
      videoMode =
        raw.videoMode ?? (initialStateStillPrompt || raw.stillPrompt ? 'image-to-video' : 'text-to-video');
      videoPrompt = raw.videoPrompt?.trim() || fallbackStillPrompt;
    } else {
      strategy = 'ai-still';
    }
  }

  if (strategy === 'stock-clip' && !raw.stockQuery?.trim()) {
    strategy = 'ai-still';
  }

  let cameraIntent: CameraIntent = raw.cameraIntent;
  if (strategy === 'generative-video') {
    cameraIntent = 'none';
  } else if (strategy === 'motion-diagram') {
    cameraIntent = 'static-diagram';
  } else if (strategy === 'editorial-card' && cameraIntent === 'none') {
    cameraIntent = 'static-diagram';
  } else if (strategy === 'ai-still' && cameraIntent === 'none') {
    cameraIntent = raw.focalBox ? 'push-in' : 'static-diagram';
  }

  const transitionOut: TransitionOut = raw.transitionOut;
  const focalBox = normalizeFocalBox(raw.focalBox);
  const anchorWords = extractSpokenAnchor(raw.clauseText);

  let detailLoupe: DetailLoupeSpec | undefined;
  if (raw.detailLoupe) {
    if (strategy !== 'motion-diagram') {
      console.warn(
        `[visual-director] ${beatId} detailLoupe dropped: gated strictly to motion-diagram beats (strategy=${strategy})`,
      );
    } else {
      const parsedLoupe = DetailLoupeSpecSchema.safeParse(raw.detailLoupe);
      if (!parsedLoupe.success) {
        console.warn(
          `[visual-director] ${beatId} detailLoupe schema invalid -> dropped: ${parsedLoupe.error.issues[0]?.message ?? 'invalid spec'}`,
        );
      } else {
        const hasHeaderTitle = Boolean(
          (motionDiagram as { title?: unknown; subtitle?: unknown } | undefined)?.title ||
            (motionDiagram as { title?: unknown; subtitle?: unknown } | undefined)?.subtitle,
        );
        const loupeLayout = validateDetailLoupeLayout(parsedLoupe.data, {
          format: 'long',
          hasHeaderTitle,
          diagram: motionDiagram as MotionDiagramSpec | undefined,
        });
        if (!loupeLayout.ok) {
          console.warn(`[visual-director] ${beatId} detailLoupe layout invalid -> dropped: ${loupeLayout.reason}`);
        } else {
          detailLoupe = parsedLoupe.data;
        }
      }
    }
  }

  return {
    beatId,
    chapterIndex,
    clauseText: raw.clauseText,
    spokenAnchor: raw.spokenAnchor.trim() || anchorWords,
    visualStrategy: strategy,
    cameraIntent,
    transitionOut,
    pacingIntent: raw.pacingIntent,
    estimatedDurationSec: raw.estimatedDurationSec,
    ...(focalBox && { focalBox }),
    ...(raw.continuityRefs.length > 0 && { continuityRefs: raw.continuityRefs }),
    ...(cardSpec && { cardSpec }),
    ...(motionDiagram && { motionDiagram }),
    ...(detailLoupe && { detailLoupe }),
    ...(videoPrompt && { videoPrompt }),
    ...(videoMode && { videoMode }),
    ...(videoDurationSec !== undefined && { videoDurationSec }),
    ...(strategy === 'generative-video' && { videoModel: targetModel }),
    stillPrompt: fallbackStillPrompt,
    ...(initialStateStillPrompt && { initialStateStillPrompt }),
    ...(visualInvariant && { visualInvariant }),
    ...(strategy === 'stock-clip' && raw.stockQuery?.trim() ? { stockQuery: raw.stockQuery.trim() } : {}),
    ...(raw.sfxHint?.trim() ? { sfxHint: raw.sfxHint.trim() } : {}),
  };
}

export function buildStubVisualPlan(params: PlanVisualsParams): PlanVisualsResult {
  const { bible } = params;
  if (bible.script?.status !== 'approved') {
    throw new NonTransientStageError(
      `VisualDirector requires an approved script (current status: '${bible.script?.status ?? 'missing'}').`,
    );
  }

  const chapters =
    bible.script.sanctionedChapters && bible.script.sanctionedChapters.length > 0
      ? bible.script.sanctionedChapters
      : [{ title: 'Chapter 1', text: bible.script.sanctionedScriptText ?? '' }];

  const config = resolveChannelConfig({
    profile: bible.channelProfile,
    runOverrideTargetSeconds: bible.targetSeconds,
    runOverrideVideoKind: 'long',
    formatKey: 'chaptered-explainer',
  });

  const maxVideoSec =
    params.maxGenerativeVideoSeconds ??
    Math.max(8, Math.round(bible.targetSeconds * DEFAULT_GENERATIVE_VIDEO_FRACTION));
  let remainingVideoSec = maxVideoSec;
  const defaultVideoModel = params.defaultVideoModel ?? 'veo-lite';

  let continuityBible = deriveInitialContinuityBible(bible);
  const beats: VisualPlanBeat[] = [];
  let generativeVideoSecondsPlanned = 0;

  for (let ci = 0; ci < chapters.length; ci += 1) {
    const ch = chapters[ci];
    const clauses = splitIntoSemanticClauses(ch.text);
    const chapterArch = bible.storyArchitecture?.chapters.find((c) => c.chapterIndex === ci);
    const entityId = `chapter_${ci}_system`;
    continuityBible = mergeContinuityBible(
      continuityBible,
      {
        paletteTokens: config.visualStylePrompt ? [config.visualStylePrompt] : ['clean technical schematic'],
        eraSetting: ci === 0 ? 'initial-state' : 'system-evolution',
        scaleRules: continuityBible.scaleRules,
        recurringEntities: [
          {
            id: entityId,
            label: ch.title,
            visualDescriptor:
              chapterArch?.mechanismVisualAnchor ?? `Cross-section diagram representing ${ch.title}`,
            orientationRule: 'Consistent left-to-right elevation view across chapters',
            era: ci === 0 ? 'initial-state' : 'system-evolution',
          },
        ],
      },
      ci,
    );

    let placedDiagramInChapter = false;
    let placedLoupeInChapter = false;

    clauses.forEach((clauseText, bi) => {
      const beatId = `${ci}:${bi}`;
      const isGlobalFirst = ci === 0 && bi === 0;
      const isMechanismTurn = bi === Math.floor(clauses.length / 2);
      const wantsVideo = (isGlobalFirst || isMechanismTurn) && remainingVideoSec >= DEFAULT_VIDEO_CLIP_SEC;

      let visualStrategy: VisualStrategy = 'ai-still';
      let cameraIntent: CameraIntent = isGlobalFirst ? 'push-in' : 'static-diagram';
      const transitionOut: TransitionOut =
        bi === clauses.length - 1 && ci < chapters.length - 1 ? 'dip-to-black' : 'cut';

      if (wantsVideo) {
        visualStrategy = 'generative-video';
        cameraIntent = 'none';
        remainingVideoSec -= DEFAULT_VIDEO_CLIP_SEC;
        generativeVideoSecondsPlanned += DEFAULT_VIDEO_CLIP_SEC;
      } else if (bi === clauses.length - 1 && clauses.length >= 3) {
        cameraIntent = 'pull-out';
      } else if (/where|shift|edge|pressure|layer/i.test(clauseText)) {
        cameraIntent = 'pan-to-focal';
      }

      const estimatedDurationSec = estimateClauseDurationSec(clauseText, isGlobalFirst);
      const stillPrompt = `Clean schematic cross-section for ${ch.title}: ${clauseText.slice(0, 140)}`;
      let stubMotionDiagram: MotionDiagramSpec | undefined;

      if (!wantsVideo && !placedDiagramInChapter) {
        visualStrategy = 'motion-diagram';
        cameraIntent = 'static-diagram';
        stubMotionDiagram =
          ci % 2 === 0
            ? {
                kind: 'chamber-and-barrier',
                title: ch.title.slice(0, 48),
                tone: 'light',
                cameraFocus: {
                  fromBox: { x: 0, y: 0, w: 1000, h: 562 },
                  toBox: { x: 40, y: 50, w: 700, h: 405 },
                  startAt: 0.25,
                  endAt: 0.85,
                },
                zones: [
                  { id: 'base', label: 'Base', rect: { x: 40, y: 380, w: 920, h: 140 }, tone: 'substrate' },
                  { id: 'chamber', label: 'Chamber', rect: { x: 60, y: 140, w: 420, h: 240 }, tone: 'ambient' },
                ],
                levels: [
                  {
                    id: 'fluid-level',
                    x: 520,
                    width: 400,
                    yBase: 380,
                    fillFromFraction: 0.4,
                    fillToFraction: 0.82,
                    maxHeight: 240,
                    wave: true,
                    threshold: { yFraction: 0.85, label: 'Limit', tone: 'danger' },
                    tone: 'fluid',
                  },
                ],
                flows: [
                  {
                    points: [
                      [200, 260],
                      [460, 260],
                      [680, 210],
                    ],
                    particleStyle: 'droplet',
                    direction: 'forward',
                    activeFrom: 0.1,
                    activeTo: 0.95,
                    tone: 'fluid',
                  },
                ],
                dimensions: [
                  {
                    id: 'span-dim',
                    x1: 60,
                    y1: 120,
                    x2: 480,
                    y2: 120,
                    label: '420 m span',
                    offsetPx: -22,
                    revealAt: 0.2,
                    tone: 'accent',
                  },
                ],
              }
            : {
                kind: 'dynamic-chart',
                title: ch.title.slice(0, 48),
                tone: 'dark',
                mode: 'stacked-threshold',
                threshold: { value: 4, label: 'Limit 4', tone: 'danger' },
                columns: [
                  {
                    label: 'Base',
                    segments: [{ label: 'Load', fromValue: 0, toValue: 2.4, tone: 'fluid', revealAt: 0.1 }],
                  },
                  {
                    label: 'Peak',
                    segments: [
                      { label: 'Load', fromValue: 0, toValue: 2.4, tone: 'fluid', revealAt: 0.25 },
                      { label: 'Surge', fromValue: 0, toValue: 2.3, tone: 'danger', revealAt: 0.55 },
                    ],
                  },
                ],
              };
        const checkedStub = validateMotionDiagramWithFallback(stubMotionDiagram, {
          format: 'long',
          durationSeconds: estimatedDurationSec,
        });
        stubMotionDiagram = {
          ...checkedStub.diagram,
          tone: resolveStudioVisualSkin(config.visualSkin).baseTone,
        };
        if (!checkedStub.layout.ok) {
          stubMotionDiagram = undefined;
          visualStrategy = 'ai-still';
        } else {
          placedDiagramInChapter = true;
        }
      }

      const stubDetailLoupe: DetailLoupeSpec | undefined =
        visualStrategy === 'motion-diagram' && stubMotionDiagram && !placedLoupeInChapter
          ? {
              anchorX: 0.32,
              anchorY: 0.56,
              cxPct: 0.72,
              cyPct: 0.42,
              radiusPx: 145,
              zoomFactor: 2.4,
              label: 'Critical seam detail',
              revealAt: 0.25,
              accentTone: 'accent',
            }
          : undefined;
      const validStubLoupe =
        stubDetailLoupe &&
        validateDetailLoupeLayout(stubDetailLoupe, {
          format: 'long',
          hasHeaderTitle: Boolean(stubMotionDiagram?.title || stubMotionDiagram?.subtitle),
          diagram: stubMotionDiagram,
        }).ok
          ? stubDetailLoupe
          : undefined;
      if (validStubLoupe) placedLoupeInChapter = true;

      beats.push({
        beatId,
        chapterIndex: ci,
        clauseText,
        spokenAnchor: extractSpokenAnchor(clauseText),
        visualStrategy,
        cameraIntent,
        transitionOut,
        pacingIntent: isGlobalFirst ? 'hook-fast' : isMechanismTurn ? 'explanatory-hold' : 'standard',
        estimatedDurationSec,
        continuityRefs: [entityId],
        ...(stubMotionDiagram && { motionDiagram: stubMotionDiagram as unknown as Record<string, unknown> }),
        ...(validStubLoupe && { detailLoupe: validStubLoupe }),
        ...(visualStrategy === 'generative-video' && {
          videoPrompt: `Smooth silent physical motion showing ${chapterArch?.mechanismVisualAnchor ?? clauseText.slice(0, 120)}`,
          videoMode: isGlobalFirst ? ('text-to-video' as const) : ('image-to-video' as const),
          videoDurationSec: DEFAULT_VIDEO_CLIP_SEC,
          videoModel: defaultVideoModel,
          ...(!isGlobalFirst && {
            initialStateStillPrompt: `Unlabeled initial before-state scene for ${ch.title} prior to the transition, clean framing with no arrows or text`,
            visualInvariant: `Outer structure stays fixed while the active physical transition moves forward; opposite reverse motion is invalid.`,
          }),
        }),
        stillPrompt,
      });
    });
  }

  const audioLayer: AudioLayer =
    params.audioLayerOverride ??
    ((AUDIO_LAYERS as readonly string[]).includes(config.audioDefaultMoodTag ?? '')
      ? (config.audioDefaultMoodTag as AudioLayer)
      : 'calm');

  const visualPlan: VisualPlan = {
    continuityBible: continuityBible as unknown as Record<string, unknown>,
    audioDirection: { audioLayer },
    beats,
  };

  return {
    visualPlan,
    continuityBible,
    calls: [],
    costUsd: 0,
    generativeVideoSecondsPlanned,
  };
}

export async function planVisualsForBible(
  params: PlanVisualsParams,
  complete: typeof callLLM = callLLM,
): Promise<PlanVisualsResult> {
  const { bible } = params;
  const approvedScript = bible.script;
  if (approvedScript?.status !== 'approved') {
    throw new NonTransientStageError(
      `VisualDirector requires an approved script (current status: '${approvedScript?.status ?? 'missing'}').`,
    );
  }
  if (params.stub) {
    return buildStubVisualPlan(params);
  }

  const chapters =
    approvedScript.sanctionedChapters && approvedScript.sanctionedChapters.length > 0
      ? approvedScript.sanctionedChapters
      : [{ title: 'Chapter 1', text: approvedScript.sanctionedScriptText ?? '' }];
  if (chapters.every((c) => !c.text.trim())) {
    throw new NonTransientStageError('VisualDirector received an approved script with empty narration text.');
  }

  const config = resolveChannelConfig({
    profile: bible.channelProfile,
    runOverrideTargetSeconds: bible.targetSeconds,
    runOverrideVideoKind: 'long',
    formatKey: 'chaptered-explainer',
  });
  const audioLayerOverride =
    params.audioLayerOverride ??
    ((AUDIO_LAYERS as readonly string[]).includes(config.audioDefaultMoodTag ?? '')
      ? (config.audioDefaultMoodTag as AudioLayer)
      : undefined);

  const system = buildVisualDirectorSystemPrompt({
    direction: config.direction,
    visualStyle: config.visualStylePrompt,
    visualNegativePrompt: config.visualNegativePrompt,
    audioLayerOverride,
  });

  const maxVideoSec =
    params.maxGenerativeVideoSeconds ??
    Math.max(8, Math.round(bible.targetSeconds * DEFAULT_GENERATIVE_VIDEO_FRACTION));
  const remainingVideoBudgetSec = { value: maxVideoSec };
  const defaultVideoModel = params.defaultVideoModel ?? 'veo-lite';
  const vdPurpose = resolvePurpose('visual-director');
  const planCacheDir =
    params.planCacheDir === false
      ? undefined
      : (params.planCacheDir ?? (process.env.VITEST ? undefined : path.join(STUDIO_ROOT, 'data', 'plan-cache')));

  let continuityBible = deriveInitialContinuityBible(bible);
  let resolvedAudioLayer: AudioLayer = audioLayerOverride ?? 'calm';
  const allBeats: VisualPlanBeat[] = [];
  const calls: LLMResponse[] = [];
  const seenCardFingerprints = new Set<string>();
  const seenDiagramFingerprints = new Set<string>();
  const emittedCardsSummary: string[] = [];

  for (let ci = 0; ci < chapters.length; ci += 1) {
    const ch = chapters[ci];
    const chapterParts = splitChapterTextForVisualBatch(ch.text);
    const cacheKey = planCacheDir
      ? crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              version: 1,
              chapterIndex: ci,
              chapterText: ch.text,
              subBatchConfig: {
                maxWordsPerVisualBatch: MAX_WORDS_PER_VISUAL_BATCH,
                partCount: chapterParts.length,
                targetSeconds: bible.targetSeconds,
                maxVideoSec,
                remainingVideoBudgetSec: remainingVideoBudgetSec.value,
                defaultVideoModel,
              },
              model: vdPurpose.model,
              reasoning: vdPurpose.reasoning,
              continuityBible,
            }),
          )
          .digest('hex')
      : undefined;
    const cachePath = planCacheDir && cacheKey ? path.join(planCacheDir, `${cacheKey}.json`) : undefined;

    if (cachePath) {
      try {
        const rawCached = await fs.readFile(cachePath, 'utf8');
        const parsedCached = JSON.parse(rawCached) as {
          version?: number;
          chapterIndex?: number;
          beats?: VisualPlanBeat[];
          nextContinuityBible?: ContinuityBible;
          audioLayer?: AudioLayer;
        };
        if (
          parsedCached?.version === 1 &&
          parsedCached.chapterIndex === ci &&
          Array.isArray(parsedCached.beats) &&
          parsedCached.nextContinuityBible
        ) {
          continuityBible = parsedCached.nextContinuityBible;
          if (ci === 0 && parsedCached.audioLayer && audioLayerOverride === undefined) {
            resolvedAudioLayer = parsedCached.audioLayer;
          }
          for (const beat of parsedCached.beats) {
            if (beat.visualStrategy === 'generative-video' && typeof beat.videoDurationSec === 'number') {
              remainingVideoBudgetSec.value = Math.max(0, remainingVideoBudgetSec.value - beat.videoDurationSec);
            }
            if (beat.visualStrategy === 'editorial-card' && beat.cardSpec) {
              const card = beat.cardSpec as { kind?: unknown; title?: unknown };
              seenCardFingerprints.add(JSON.stringify(card));
              emittedCardsSummary.push(
                `- ${typeof card.kind === 'string' ? card.kind : 'card'}: ${typeof card.title === 'string' && card.title ? card.title : beat.beatId}`,
              );
            }
            if (beat.visualStrategy === 'motion-diagram' && beat.motionDiagram) {
              const diagram = beat.motionDiagram as MotionDiagramSpec;
              seenDiagramFingerprints.add(JSON.stringify(diagram));
              try {
                const summary = summarizeMotionDiagram(diagram);
                emittedCardsSummary.push(`- motion-diagram (${summary.kind}): ${summary.summary}`);
              } catch {
                emittedCardsSummary.push(`- motion-diagram: ${beat.beatId}`);
              }
            }
            allBeats.push(beat);
          }
          console.info(
            `[visual-director] chapter ${ci + 1}/${chapters.length} plan-cache hit (${cacheKey!.slice(0, 12)}) — skipped LLM calls ($0.00)`,
          );
          continue;
        }
      } catch {
        // Cache miss or unreadable cache entry — proceed cleanly to live planning.
      }
    }

    let chapterBeatOffset = 0;
    const chapterBeats: VisualPlanBeat[] = [];
    let chapterAudioLayer: AudioLayer | undefined;

    // P4-T4: a work list, so a part that hits the output ceiling can be replaced by its two halves in place.
    const pendingParts = [...chapterParts];
    for (let partIdx = 0; partIdx < pendingParts.length; partIdx += 1) {
      const partText = pendingParts[partIdx];
      const userMessage = buildChapterUserMessage({
        bible,
        channelMemory: params.channelMemory,
        chapterIndex: ci,
        chapterCount: chapters.length,
        chapterTitle: ch.title,
        chapterText: partText,
        continuityBible,
        remainingVideoBudgetSec: remainingVideoBudgetSec.value,
        emittedCardsSummary,
        briefVisualDirectives: params.briefVisualDirectives,
        isFirstChapter: ci === 0 && partIdx === 0,
        partIndex: partIdx,
        partCount: pendingParts.length,
      });

      const ledger = new CallLedger({ guard: params.retryGuard });
      const invoke = async (messages: Array<{ role: 'user' | 'assistant'; content: string }>): Promise<LLMResponse> => {
        await params.beforeCall?.();
        try {
          const llm = await complete({
            purpose: 'visual-director',
            system,
            messages,
            ledger,
          });
          calls.push(llm);
          await params.onCall?.(llm, ci);
          return llm;
        } catch (error) {
          if (error instanceof LLMCutOffError) {
            calls.push(error.response);
            await params.onCall?.(error.response, ci);
          }
          throw error;
        }
      };

      let parsed: ReturnType<typeof parseChapterReply>;
      try {
        const first = await invoke([{ role: 'user', content: userMessage }]);
        parsed = parseChapterReply(first);
        if (!parsed.ok) {
          const taken = await ledger.take('visual-director', 'bad-json');
          if (!taken.ok) {
            throw new NonTransientStageError(
              `VisualDirector chapter ${ci + 1} reply could not be parsed: ${parsed.parseError}`,
              parsed.cause,
            );
          }
          const second = await invoke(
            buildJsonRepairMessages(userMessage, { what: parsed.what, parseError: parsed.parseError }, first.text),
          );
          parsed = parseChapterReply(second);
          if (!parsed.ok) {
            throw new NonTransientStageError(
              `VisualDirector chapter ${ci + 1} reply failed schema validation after repair: ${parsed.parseError}`,
              parsed.cause,
            );
          }
        }
      } catch (error) {
        // P4-T4: the output ceiling is a batch-size problem — retry ONLY this part as two halves. Nothing from
        // the cut-off reply was merged, so the continuity bible and beat ids are untouched.
        const halves = error instanceof LLMCutOffError ? halveVisualBatchOnCutoff(partText) : null;
        if (!halves) throw error;
        console.warn(
          `[visual-director] chapter ${ci + 1} part ${partIdx + 1} hit the output ceiling; retrying it as 2 halves (${halves
            .map((h) => h.split(/\s+/).length)
            .join(' + ')} words)`,
        );
        pendingParts.splice(partIdx, 1, ...halves);
        partIdx -= 1;
        continue;
      }
      if (!parsed.ok) continue; // unreachable: every !ok path above throws

      const reply = parsed.reply;
      continuityBible = mergeContinuityBible(continuityBible, reply.continuityBible, ci);
      if (ci === 0 && partIdx === 0 && reply.audioLayer && audioLayerOverride === undefined) {
        resolvedAudioLayer = reply.audioLayer;
        chapterAudioLayer = reply.audioLayer;
      }

      reply.beats.forEach((rawBeat, bi) => {
        const beat = resolveStrategyAndNormalizeBeat({
          raw: rawBeat,
          beatId: `${ci}:${chapterBeatOffset + bi}`,
          chapterIndex: ci,
          isGlobalFirstBeat: ci === 0 && partIdx === 0 && bi === 0,
          defaultVideoModel,
          remainingVideoBudgetSec,
          seenCardFingerprints,
          seenDiagramFingerprints,
          emittedCardsSummary,
          stylePrompt: config.visualStylePrompt,
          visualSkin: config.visualSkin,
        });
        chapterBeats.push(beat);
        allBeats.push(beat);
      });
      chapterBeatOffset += reply.beats.length;
    }

    if (cachePath && cacheKey) {
      try {
        await fs.mkdir(path.dirname(cachePath), { recursive: true });
        const tmpPath = `${cachePath}.tmp-${process.pid}`;
        await fs.writeFile(
          tmpPath,
          JSON.stringify({
            version: 1,
            cacheKey,
            chapterIndex: ci,
            beats: chapterBeats,
            nextContinuityBible: continuityBible,
            ...(chapterAudioLayer && { audioLayer: chapterAudioLayer }),
          }),
          'utf8',
        );
        await fs.rename(tmpPath, cachePath);
      } catch (err) {
        console.warn(`[visual-director] Failed to persist plan-cache for chapter ${ci + 1}:`, err);
      }
    }
  }

  const generativeVideoSecondsPlanned = maxVideoSec - remainingVideoBudgetSec.value;
  const visualPlan: VisualPlan = {
    continuityBible: continuityBible as unknown as Record<string, unknown>,
    audioDirection: { audioLayer: resolvedAudioLayer },
    beats: allBeats,
  };

  return {
    visualPlan,
    continuityBible,
    calls,
    costUsd: Number(sumCallsUsd(calls).toFixed(6)),
    generativeVideoSecondsPlanned,
  };
}

export type RepairMotionDiagramResult =
  | {
      ok: true;
      motionDiagram: Record<string, unknown>;
      costUsd: number;
      summary: string;
    }
  | {
      ok: false;
      reason: string;
      costUsd: number;
    };

/**
 * Targeted single-beat VisualDirector re-direction for a defective `motion-diagram` beat.
 * Passes explicit overlap/direction feedback from `MultimodalCritic` and enforces both
 * `MotionDiagramSpecSchema` and `validateMotionDiagramLayout` before accepting.
 */
export async function repairMotionDiagramBeat(
  params: {
    beat: VisualPlanBeat;
    fixGuidance: string;
    visualSkin?: string | null;
    stub?: boolean;
    retryGuard?: RetryGuard;
  },
  complete: typeof callLLM = callLLM,
): Promise<RepairMotionDiagramResult> {
  const lockedTone = resolveStudioVisualSkin(params.visualSkin).baseTone;
  if (params.stub) {
    const parsed = params.beat.motionDiagram
      ? MotionDiagramSpecSchema.safeParse(params.beat.motionDiagram)
      : null;
    if (parsed?.success) {
      const normalized = { ...parsed.data, tone: lockedTone };
      const layout = validateMotionDiagramLayout(normalized, {
        format: 'long',
        durationSeconds: params.beat.estimatedDurationSec,
      });
      if (layout.ok) {
        return {
          ok: true,
          motionDiagram: normalized as unknown as Record<string, unknown>,
          costUsd: 0,
          summary: `stub-verified ${normalized.kind} (${params.fixGuidance.slice(0, 60)})`,
        };
      }
    }
    return { ok: false, reason: 'stub motionDiagram invalid or colliding', costUsd: 0 };
  }

  const system = [
    'You repair ONE defective 16:9 animated motionDiagramSpec JSON object given the spoken clause, prior spec, and reviewer fix guidance.',
    'Respond with ONLY a raw JSON object: {"motionDiagramSpec": object}.',
    buildMotionDiagramPromptSpec('long'),
  ].join('\n\n');

  const user = [
    `Beat ID: ${params.beat.beatId} | Estimated duration: ${params.beat.estimatedDurationSec ?? 5}s`,
    `Spoken clause: ${params.beat.clauseText}`,
    `Prior motionDiagramSpec:\n${JSON.stringify(params.beat.motionDiagram ?? {}, null, 2)}`,
    `Reviewer fixGuidance (MUST resolve every overlap, direction, or threshold issue):\n${params.fixGuidance}`,
  ].join('\n\n');

  const ledger = new CallLedger({ guard: params.retryGuard });
  try {
    const llm = await complete({
      purpose: 'visual-director',
      system,
      messages: [{ role: 'user', content: user }],
      ledger,
    });
    const costUsd = Number(llm.costUsd || 0);
    const parsedJson = JSON.parse(extractJsonObjectText(llm.text)) as {
      motionDiagramSpec?: unknown;
    };
    const specRes = MotionDiagramSpecSchema.safeParse(parsedJson?.motionDiagramSpec ?? parsedJson);
    if (!specRes.success) {
      return { ok: false, reason: specRes.error.message, costUsd };
    }
    const normalizedSpec: MotionDiagramSpec = { ...specRes.data, tone: lockedTone };
    const layout = validateMotionDiagramLayout(normalizedSpec, {
      format: 'long',
      durationSeconds: params.beat.estimatedDurationSec,
    });
    if (!layout.ok) {
      return { ok: false, reason: layout.reason, costUsd };
    }
    const summary = summarizeMotionDiagram(normalizedSpec);
    return {
      ok: true,
      motionDiagram: normalizedSpec as unknown as Record<string, unknown>,
      costUsd,
      summary: `re-directed ${summary.kind}: ${summary.summary}`,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
      costUsd: 0,
    };
  }
}
