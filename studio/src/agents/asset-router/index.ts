import crypto from 'node:crypto';
import { resolveProfileVisualStyle } from '../../channel-profile/visual-presets';
import fs from 'node:fs/promises';
import {
  cachedVideoExists,
  estimateVideoClipCostUsd,
  fileSha256 as videoFileSha256,
  generateVideoClip,
  resolveClipResolution,
  resolveVideoModel,
  snapDurationForModel,
  videoCacheDir,
  videoCacheKey,
  videoCachePath,
  type AiVideoModelKey,
  type VideoClipRequest,
  type VideoClipResult,
} from '../../ai-video';
import {
  generateStills,
  resolveAiVisualsPurpose,
  resolveImagePricing,
  resolvePlanningStillUsd,
  resolveSceneQualities,
  type GenerateStillsParams,
  type GeneratedStillsResult,
} from '../../ai-visuals';
import { fileSha256, stillsCacheDir } from '../../ai-visuals/cache';
import { STILL_SIZE_LANDSCAPE, type StillQuality } from '../../ai-visuals/sizes';
import {
  EditorialCardSpecSchema,
  resolveCardCompositeMode,
  validateCardLayout,
} from '../../editorial-cards';
import {
  MotionDiagramSpecSchema,
  validateMotionDiagramLayout,
} from '../../motion-diagrams';
import { RunCancelledError } from '../../run-pipeline/cancellation-registry';
import {
  getStageErrorContext,
  NonTransientStageError,
  TransientStageError,
} from '../../run-pipeline/retry-with-backoff';
import { searchStockFootage, type SearchClipParams, type StockClip } from '../../stock-footage';
import type {
  ProductionBible,
  ShotAssetManifest,
  VisualPlanBeat,
} from '../../types/production-bible';
import { buildScenePromptForRequirement } from '../video-generation/scene-prompts';
import {
  DEFAULT_GENERATIVE_VIDEO_FRACTION,
  type ContinuityBible,
  type ContinuityEntity,
  type VisualStrategy,
} from '../visual-director/schema';

export const MAX_VIDEO_CLIP_ATTEMPTS = 2;
export const MAX_VIDEO_CONCURRENCY = 3;

// P4-T4: smallest plausible generated keyframe; anything below is a truncated or placeholder write.
const MIN_KEYFRAME_BYTES = 2_048;

/** A keyframe is usable when it is a non-trivial PNG/JPEG/WebP file on disk. */
export async function isUsableKeyframe(filePath: string): Promise<boolean> {
  try {
    const handle = await fs.open(filePath, 'r');
    try {
      const { size } = await handle.stat();
      if (size < MIN_KEYFRAME_BYTES) return false;
      const head = Buffer.alloc(12);
      await handle.read(head, 0, 12, 0);
      const isPng = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      const isWebp = head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WEBP';
      return isPng || isJpeg || isWebp;
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

export type AssetDowngrade = {
  beatId: string;
  from: VisualStrategy;
  to: VisualStrategy;
  reason: string;
};

export type AssetRouterOptions = {
  maxGenerativeVideoSeconds?: number;
  maxRunCostUsd?: number;
  priorSpentUsd?: number;
  defaultVideoModel?: AiVideoModelKey;
  videoConcurrency?: number;
  videoCacheDir?: string;
  stillsCacheDir?: string;
  /**
   * P4-T4: opt-in cross-run content-addressed still cache (see `sharedStillsCacheDir` in ai-visuals/cache.ts).
   * Unset = per-run cache only. Beats carrying a repair nonce never read or write it.
   */
  sharedStillsCacheDir?: string;
  /** Optional subset of beatIds to regenerate during surgical repair; all others reuse `existingShotAssets` at $0.00. */
  targetBeatIds?: string[];
  /** Existing beat assets preserved untouched for any beat outside `targetBeatIds`. */
  existingShotAssets?: ShotAssetManifest[];
  /** Explicit per-beat cache-bypass nonces applied exclusively to targeted beats during surgical repair. */
  repairNoncesByBeatId?: Record<string, string>;
  stub?: boolean;
  failOnHookTransientError?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { stage: 'stock' | 'stills' | 'video'; done: number; total: number }) => void;
  onSpend?: (deltaUsd: number, kind: 'still' | 'video') => Promise<void> | void;
  generateVideoClipFn?: (
    req: VideoClipRequest,
    options?: { stub?: boolean },
  ) => Promise<VideoClipResult>;
  generateStillsFn?: (params: GenerateStillsParams) => Promise<GeneratedStillsResult>;
  searchStockFootageFn?: (params: SearchClipParams) => Promise<StockClip>;
};

export type AssetRouterResult = {
  shotAssets: ShotAssetManifest[];
  downgrades: AssetDowngrade[];
  costBreakdown: {
    stillsUsd: number;
    videoUsd: number;
    stockUsd: number;
  };
  totalCostUsd: number;
  generativeVideoSecondsUsed: number;
};

function isAbortError(error: unknown): boolean {
  return (
    error instanceof RunCancelledError ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

export function sanitizeVideoPromptForModeration(prompt: string): string {
  const sanitized = prompt
    .replace(
      /\b(flood(ed|ing)?|collapse|collapsed|disaster|catastrophe|destroy(ed|ing)?|victim|dead|death|blood|injury|victim|tragedy|panic|chaotic|crisis|violent|explosion|crash|wreck)\b/gi,
      'structural change',
    )
    .replace(/\s+/g, ' ')
    .trim();
  return `Neutral architectural and physical mechanism study: ${sanitized}. Clean schematic lighting, no people.`;
}

export function isPurelyIllustratedStyle(stylePrompt?: string | null): boolean {
  const s = (stylePrompt ?? '').trim();
  if (!s) return false;
  const requiresPhoto =
    /\b(photographic|photorealistic|live[- ]action|camera footage|real[- ]world footage|archival footage)\b/i.test(s) &&
    !/\bno photographic\b/i.test(s);
  if (requiresPhoto) return false;
  return /\b(illustrat\w*|engrav\w*|field[- ]diagram\w*|architectural.*diagram\w*|diagram\w*|schematic\w*|flat art\w*|watercolor|gouache|cel[- ]shaded|ink line\w*)\b/i.test(
    s,
  );
}

const KEYFRAME_CLEAN_CONSTRAINT =
  'Clean T=0 initial still before physical motion begins: zero arrows, zero vector traces, zero text labels, zero tick marks, zero watermarks.';
const KEYFRAME_NEGATIVE_ADDON =
  'arrows, vector overlays, callout lines, dimension ticks, text labels, letters, captions, watermarks';
const SINGLE_FRAME_COMPOSITION_RULE =
  'Single unified full-frame composition spanning the entire 16:9 canvas with zero panel dividers, gutters, or collages.';
const SINGLE_FRAME_NEGATIVE_ADDON =
  'no multi-panel grids, no split screens, no diptychs, no triptychs, no inset boxes, no circular magnifier insets, no zoom loupes, no storyboard contact sheets, no collages';
const ILLUSTRATED_STYLE_LOCK_RULE =
  'Flat 2D hand-drawn architectural engineering field illustration on matte paper (never 3D CGI, never photorealistic)';
const ILLUSTRATED_NEGATIVE_ADDON =
  'no photorealistic 3D renders, no CGI architectural visualizations, no raytraced reflections, no aerial satellite photography, no live-action photos';
const OVER_STILL_CLEAN_RULE =
  'no lower-third banners, no text labels, no captions anywhere in the illustration, keep bottom-left area clean negative space';

export function sanitizeOverStillBackgroundPrompt(rawPrompt: string): string {
  return rawPrompt
    .replace(/\b(?:lower[- ]third(?:\s+(?:slate|banner|card|overlay|label))?|title\s+slate|card\s+slate)\b/gi, '')
    .replace(/(?<!-)\bslate(?=\s+over\b)/gi, '')
    .replace(/,?\s*\bnaming\s+(?:the\s+)?[^.,;]+/gi, '')
    .replace(/,?\s*\b(?:built|completed|erected)\s+(?:in\s+)?(?:\d{4}(?:\s*[–—-]\s*\d{4})?|[^.,;]{0,30})/gi, '')
    .replace(/["'“”‘’][^"'“”‘’]{2,80}["'“”‘’]/g, '')
    .replace(/\bwith\s*(?=[.,;]|$)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;])/g, '$1')
    .replace(/([.,;])\s*[.,;]+/g, '$1')
    .replace(/^[.,;\s]+|[.,;\s]+$/g, '')
    .trim();
}

function buildContinuityEnrichedPrompt(params: {
  beat: VisualPlanBeat;
  continuityBible: ContinuityBible | undefined;
  stylePrompt?: string | null;
  negativePrompt?: string | null;
  purpose?: 'fallback-still' | 'i2v-keyframe';
  isOverStillCard?: boolean;
}): string {
  const { beat, continuityBible } = params;
  const isKeyframe = params.purpose === 'i2v-keyframe';
  const illustrated = isPurelyIllustratedStyle(params.stylePrompt);
  const rawBase = isKeyframe
    ? beat.initialStateStillPrompt?.trim() ||
      beat.stillPrompt?.trim() ||
      beat.videoPrompt?.trim() ||
      `Clean visual composition illustrating: ${beat.clauseText.slice(0, 140)}`
    : beat.stillPrompt?.trim() ||
      beat.videoPrompt?.trim() ||
      `Clean visual composition illustrating: ${beat.clauseText.slice(0, 140)}`;
  const base = params.isOverStillCard ? sanitizeOverStillBackgroundPrompt(rawBase) || rawBase : rawBase;

  const entityMap = new Map<string, ContinuityEntity>();
  for (const e of continuityBible?.recurringEntities ?? []) {
    entityMap.set(e.id, e);
  }
  const refLines: string[] = [];
  for (const refId of beat.continuityRefs ?? []) {
    const entity = entityMap.get(refId);
    if (entity) {
      refLines.push(`${entity.label}: ${entity.visualDescriptor} (${entity.orientationRule})`);
    }
  }
  const parts = [base];
  if (refLines.length > 0) parts.push(`Continuity anchors: ${refLines.join('; ')}`);
  if (illustrated) parts.push(ILLUSTRATED_STYLE_LOCK_RULE);
  parts.push(SINGLE_FRAME_COMPOSITION_RULE);
  if (isKeyframe) parts.push(KEYFRAME_CLEAN_CONSTRAINT);
  if (params.isOverStillCard) parts.push(OVER_STILL_CLEAN_RULE);
  const promptWithRefs = parts.join('. ');

  const mergedNegative = [
    params.negativePrompt?.trim(),
    SINGLE_FRAME_NEGATIVE_ADDON,
    illustrated ? ILLUSTRATED_NEGATIVE_ADDON : undefined,
    isKeyframe ? KEYFRAME_NEGATIVE_ADDON : undefined,
    params.isOverStillCard ? OVER_STILL_CLEAN_RULE : undefined,
  ]
    .filter(Boolean)
    .join(', ');

  return buildScenePromptForRequirement(promptWithRefs, {
    stylePrompt: params.stylePrompt,
    negativePrompt: mergedNegative,
  });
}

function videoBeatPriority(beat: VisualPlanBeat, beatIdx: number): number {
  if (beatIdx === 0) return 100;
  if (beat.pacingIntent === 'hook-fast' || beat.pacingIntent === 'reveal-hold') return 80;
  if (beat.pacingIntent === 'explanatory-hold') return 70;
  if (beat.videoMode === 'image-to-video') return 60;
  return 50;
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const count = Math.min(concurrency, items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        await worker(items[idx]);
      }
    }),
  );
}

export async function resolveAssetsForVisualPlan(
  bible: ProductionBible,
  options: AssetRouterOptions = {},
): Promise<AssetRouterResult> {
  if (bible.script?.status !== 'approved') {
    throw new NonTransientStageError(
      `AssetRouter refuses to dispatch paid media on unapproved script (status='${bible.script?.status ?? 'missing'}').`,
    );
  }
  const visualPlan = bible.visualPlan;
  if (!visualPlan || visualPlan.beats.length === 0) {
    throw new NonTransientStageError('AssetRouter requires bible.visualPlan with at least 1 beat.');
  }

  options.signal?.throwIfAborted();

  const stub = Boolean(options.stub);
  const defaultVideoModel: AiVideoModelKey = options.defaultVideoModel ?? 'veo-lite';
  const maxVideoSec =
    options.maxGenerativeVideoSeconds ??
    Math.max(8, Math.round(bible.targetSeconds * DEFAULT_GENERATIVE_VIDEO_FRACTION));
  const maxRunCostUsd = options.maxRunCostUsd ?? bible.budgetUsd ?? 2.5;
  const priorSpentUsd = options.priorSpentUsd ?? 0;
  let remainingRunUsd = Math.max(0, maxRunCostUsd - priorSpentUsd);

  const videoConcurrency = Math.max(
    1,
    Math.min(MAX_VIDEO_CONCURRENCY, options.videoConcurrency ?? MAX_VIDEO_CONCURRENCY),
  );
  const resolvedVideoCacheDir = options.videoCacheDir ?? videoCacheDir(bible.runId);
  const resolvedStillsCacheDir = options.stillsCacheDir ?? stillsCacheDir(bible.runId);

  const generateVideoClipFn = options.generateVideoClipFn ?? generateVideoClip;
  const generateStillsFn = options.generateStillsFn ?? generateStills;
  const searchStockFootageFn = options.searchStockFootageFn ?? searchStockFootage;

  const continuityBible = visualPlan.continuityBible as ContinuityBible | undefined;
  // P4-T3: one owner for a profile's style text (composer-backed profiles compile Skin x Medium here too).
  const { stylePrompt, negativePrompt } = resolveProfileVisualStyle(bible.channelProfile.visual);

  const beats = visualPlan.beats;
  const targetSet = options.targetBeatIds ? new Set(options.targetBeatIds) : null;
  const existingByBeatId = new Map((options.existingShotAssets ?? []).map((a) => [a.beatId, a]));
  const shouldResolveBeat = (beatIdx: number): boolean => {
    if (!targetSet) return true;
    return targetSet.has(beats[beatIdx].beatId);
  };
  const repairNonceFor = (beatIdx: number): string | undefined =>
    options.repairNoncesByBeatId?.[beats[beatIdx].beatId];
  const activeStrategies: VisualStrategy[] = beats.map((b) => b.visualStrategy);
  const downgrades: AssetDowngrade[] = [];
  const cardOverStill = new Array<boolean>(beats.length).fill(false);

  const recordDowngrade = (beatIdx: number, to: VisualStrategy, reason: string) => {
    const from = activeStrategies[beatIdx];
    if (from === to) return;
    activeStrategies[beatIdx] = to;
    downgrades.push({ beatId: beats[beatIdx].beatId, from, to, reason });
  };

  // 1. Validate editorial cards & motion diagrams before media dispatch
  const motionDiagramHashByBeat = new Map<number, string>();
  for (let i = 0; i < beats.length; i += 1) {
    if (!shouldResolveBeat(i)) continue;
    if (activeStrategies[i] === 'editorial-card') {
      const rawCard = beats[i].cardSpec;
      const parsed = rawCard ? EditorialCardSpecSchema.safeParse(rawCard) : null;
      if (!parsed || !parsed.success) {
        recordDowngrade(i, 'ai-still', 'invalid_editorial_card_spec');
        continue;
      }
      const layout = validateCardLayout(parsed.data, { format: 'long' });
      if (!layout.ok) {
        recordDowngrade(i, 'ai-still', `editorial_card_layout_invalid: ${layout.reason}`);
        continue;
      }
      if (resolveCardCompositeMode(parsed.data) === 'over-still') {
        cardOverStill[i] = true;
      }
      continue;
    }

    if (activeStrategies[i] === 'motion-diagram') {
      const rawDiagram = beats[i].motionDiagram;
      const parsed = rawDiagram ? MotionDiagramSpecSchema.safeParse(rawDiagram) : null;
      if (!parsed || !parsed.success) {
        recordDowngrade(i, 'ai-still', 'invalid_motion_diagram_spec');
        continue;
      }
      const layout = validateMotionDiagramLayout(parsed.data, {
        format: 'long',
        durationSeconds: beats[i].estimatedDurationSec,
      });
      if (!layout.ok) {
        recordDowngrade(i, 'ai-still', `motion_diagram_layout_invalid: ${layout.reason}`);
        continue;
      }
      motionDiagramHashByBeat.set(
        i,
        crypto.createHash('sha256').update(JSON.stringify(parsed.data)).digest('hex'),
      );
    }
  }

  // 2. Enforce generative-video seconds cap & pre-dispatch USD projection
  const stillModel = resolveAiVisualsPurpose('still-generation').model;
  const stillPricing = resolveImagePricing(stillModel);
  const estLowStillUsd = resolvePlanningStillUsd(stillPricing, { landscape: true, quality: 'low' });

  const videoCandidates = beats
    .map((beat, idx) => {
      const modelKey = (beat.videoModel ?? defaultVideoModel) as AiVideoModelKey;
      const resolution = resolveClipResolution(modelKey);
      const dur = snapDurationForModel(modelKey, beat.videoDurationSec ?? 4);
      return {
        idx,
        beat,
        modelKey,
        resolution,
        dur,
        priority: videoBeatPriority(beat, idx),
      };
    })
    .filter((c) => shouldResolveBeat(c.idx) && activeStrategies[c.idx] === 'generative-video')
    .sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.idx - b.idx));

  let plannedVideoSec = 0;
  if (targetSet) {
    for (let i = 0; i < beats.length; i += 1) {
      if (shouldResolveBeat(i)) continue;
      const existing = existingByBeatId.get(beats[i].beatId);
      if (existing?.strategy === 'generative-video') {
        plannedVideoSec += existing.durationSec ?? beats[i].videoDurationSec ?? 4;
      }
    }
  }
  const keptVideoCandidates: typeof videoCandidates = [];
  for (const c of videoCandidates) {
    if (plannedVideoSec + c.dur <= maxVideoSec) {
      plannedVideoSec += c.dur;
      keptVideoCandidates.push(c);
    } else {
      recordDowngrade(c.idx, 'ai-still', 'generative_video_seconds_cap_exceeded');
    }
  }

  if (!stub) {
    const baselineStillBeatsCount = activeStrategies.filter(
      (s, idx) => shouldResolveBeat(idx) && (s === 'ai-still' || cardOverStill[idx]),
    ).length;
    let projectedBaselineStillUsd = baselineStillBeatsCount * estLowStillUsd;
    let projectedVideoUsd = keptVideoCandidates.reduce(
      (sum, c) =>
        sum + Number(estimateVideoClipCostUsd(c.modelKey, c.dur, { resolution: c.resolution, audio: false })),
      0,
    );

    // Downgrade lowest-priority video clips (keeping beat 0 last) if total projected USD exceeds maxRunCostUsd
    for (let k = keptVideoCandidates.length - 1; k >= 0; k -= 1) {
      if (projectedVideoUsd + projectedBaselineStillUsd <= remainingRunUsd + 1e-6) break;
      const c = keptVideoCandidates[k];
      if (c.idx === 0 && keptVideoCandidates.length > 1) continue;
      const clipEst = Number(
        estimateVideoClipCostUsd(c.modelKey, c.dur, { resolution: c.resolution, audio: false }),
      );
      if (projectedVideoUsd + projectedBaselineStillUsd > remainingRunUsd + 1e-6) {
        projectedVideoUsd = Math.max(0, projectedVideoUsd - clipEst);
        projectedBaselineStillUsd += estLowStillUsd;
        recordDowngrade(c.idx, 'ai-still', 'run_cost_cap_projected');
      }
    }
  }

  // 3. Resolve stock-clip beats (guard purely illustrated channels first; fallback to ai-still on failure)
  const illustratedStyle = isPurelyIllustratedStyle(stylePrompt);
  const stockResults = new Array<StockClip | undefined>(beats.length).fill(undefined);
  const usedStockIds: string[] = [];
  const stockIndices: number[] = [];
  for (let idx = 0; idx < beats.length; idx += 1) {
    if (!shouldResolveBeat(idx) || activeStrategies[idx] !== 'stock-clip') continue;
    if (illustratedStyle && !stub) {
      recordDowngrade(idx, 'ai-still', 'illustrated_style_stock_clip_guard');
      continue;
    }
    stockIndices.push(idx);
  }
  for (let k = 0; k < stockIndices.length; k += 1) {
    const idx = stockIndices[k];
    options.signal?.throwIfAborted();
    const beat = beats[idx];
    const query = beat.stockQuery?.trim() || beat.spokenAnchor;
    try {
      const clip = await searchStockFootageFn({
        query,
        orientation: 'landscape',
        minDurationSeconds: Math.max(2, Math.round(beat.estimatedDurationSec ?? 4)),
        excludeSourceIds: usedStockIds,
        signal: options.signal,
      });
      const stat = await fs.stat(clip.clipPath);
      if (stat.size <= 0) {
        throw new NonTransientStageError(`Stock clip is empty on disk: ${clip.clipPath}`);
      }
      usedStockIds.push(clip.sourceId);
      stockResults[idx] = clip;
    } catch (error) {
      if (isAbortError(error)) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      recordDowngrade(idx, 'ai-still', `stock_clip_fallback: ${reason}`);
    }
    options.onProgress?.({ stage: 'stock', done: k + 1, total: stockIndices.length });
  }

  // 4. Generate AI stills for all ai-still beats, over-still cards, and image-to-video keyframes
  const stillBeatIndices = beats
    .map((_, idx) => idx)
    .filter(
      (idx) =>
        shouldResolveBeat(idx) &&
        (activeStrategies[idx] === 'ai-still' ||
          cardOverStill[idx] ||
          (activeStrategies[idx] === 'generative-video' && beats[idx].videoMode === 'image-to-video')),
    );

  const stillPathByBeat = new Map<number, string>();
  const stillHashByBeat = new Map<number, string>();
  const distinctInitialKeyframeBeats = new Set<number>();
  const resolvedFallbackBeats = new Set<number>();
  let stillsUsd = 0;

  if (stillBeatIndices.length > 0) {
    const prompts = stillBeatIndices.map((idx) => {
      const beat = beats[idx];
      const isI2vKeyframe =
        activeStrategies[idx] === 'generative-video' && beat.videoMode === 'image-to-video';
      if (
        isI2vKeyframe &&
        beat.initialStateStillPrompt?.trim() &&
        beat.initialStateStillPrompt.trim() !== beat.stillPrompt?.trim()
      ) {
        distinctInitialKeyframeBeats.add(idx);
      }
      return buildContinuityEnrichedPrompt({
        beat,
        continuityBible,
        stylePrompt,
        negativePrompt,
        purpose: isI2vKeyframe ? 'i2v-keyframe' : 'fallback-still',
        isOverStillCard: cardOverStill[idx],
      });
    });

    // P4-T4: `medium` ("hero") is reserved for the opening hook frame and the Visual Director's own reveal
    // beats (pacingIntent 'reveal-hold' / purpose 'reveal'), up to MAX_HERO_STILLS_LONG. Continuity anchors and
    // chapter openers are routine frames and stay `low`: continuity comes from the reference-image edit chain,
    // not from the quality tier.
    const qualities: StillQuality[] = resolveSceneQualities({
      count: stillBeatIndices.length,
      isLong: true,
      reasons: stillBeatIndices.map((idx) => ({
        isHook: idx === 0,
        editorialRole:
          beats[idx].pacingIntent === 'reveal-hold' || beats[idx].purpose?.toLowerCase() === 'reveal'
            ? 'reveal'
            : null,
      })),
    });

    const sceneRefs = stillBeatIndices.map((idx) => {
      const group = beats[idx].continuityRefs?.[0];
      return group ? { continuityGroup: group } : undefined;
    });
    const repairNonces = stillBeatIndices.map((idx) => repairNonceFor(idx));
    const hasRepairNonces = repairNonces.some(Boolean);

    const stillsRes = await generateStillsFn({
      scenePrompts: prompts,
      size: STILL_SIZE_LANDSCAPE,
      perSceneQuality: qualities,
      cacheDir: resolvedStillsCacheDir,
      ...(options.sharedStillsCacheDir && { sharedCacheDir: options.sharedStillsCacheDir }),
      sceneRefs,
      ...(hasRepairNonces && { repairNonces }),
      signal: options.signal,
      onBeforeStillDispatch: async ({ index }) => {
        if (stub) return;
        const est = resolvePlanningStillUsd(stillPricing, {
          landscape: true,
          quality: qualities[index] ?? 'low',
        });
        if (remainingRunUsd < est) {
          throw new NonTransientStageError(
            `Run spend cap reached before still dispatch ($${remainingRunUsd.toFixed(4)} remaining < $${est.toFixed(4)})`,
            undefined,
            { recoveryKind: 'budget_exhausted' },
          );
        }
      },
      onStillGenerated: async (info) => {
        if (stub) return;
        stillsUsd += info.costUsd;
        remainingRunUsd = Math.max(0, remainingRunUsd - info.costUsd);
        await options.onSpend?.(info.costUsd, 'still');
      },
      onProgress: (p) => options.onProgress?.({ stage: 'stills', ...p }),
    });

    const promptIdxs = stillsRes.promptIndexes ?? stillsRes.imagePaths.map((_, k) => k);
    for (let k = 0; k < promptIdxs.length; k += 1) {
      const beatIdx = stillBeatIndices[promptIdxs[k]];
      const imgPath = stillsRes.imagePaths[k];
      if (beatIdx !== undefined && imgPath) {
        stillPathByBeat.set(beatIdx, imgPath);
        stillHashByBeat.set(beatIdx, await fileSha256(imgPath));
      }
    }
    // If onStillGenerated wasn't invoked by a mocked generateStillsFn, reconcile costUsd
    if (!stub && stillsUsd === 0 && Number(stillsRes.costUsd) > 0) {
      const parsedCost = Number(stillsRes.costUsd);
      stillsUsd = parsedCost;
      remainingRunUsd = Math.max(0, remainingRunUsd - parsedCost);
      await options.onSpend?.(parsedCost, 'still');
    }
  }

  // 5. Dispatch generative-video beats with bounded concurrency <= 3, retries, and clean fallback
  const videoResults = new Map<number, VideoClipResult>();
  let videoUsd = 0;
  let videoDone = 0;
  const videoIndices = beats
    .map((_, idx) => idx)
    .filter((idx) => shouldResolveBeat(idx) && activeStrategies[idx] === 'generative-video');

  const ensureFallbackStill = async (beatIdx: number): Promise<string | undefined> => {
    const existing = stillPathByBeat.get(beatIdx);
    const needsDistinctFallback =
      distinctInitialKeyframeBeats.has(beatIdx) && !resolvedFallbackBeats.has(beatIdx);
    if (existing && !needsDistinctFallback) return existing;
    if (!stub && remainingRunUsd < estLowStillUsd) return existing;
    const prompt = buildContinuityEnrichedPrompt({
      beat: beats[beatIdx],
      continuityBible,
      stylePrompt,
      negativePrompt,
      purpose: 'fallback-still',
    });
    const nonce = repairNonceFor(beatIdx);
    const res = await generateStillsFn({
      scenePrompts: [prompt],
      size: STILL_SIZE_LANDSCAPE,
      quality: beatIdx === 0 ? 'medium' : 'low',
      cacheDir: resolvedStillsCacheDir,
      ...(options.sharedStillsCacheDir && { sharedCacheDir: options.sharedStillsCacheDir }),
      ...(nonce && { repairNonces: [nonce] }),
      signal: options.signal,
    });
    const imgPath = res.imagePaths[0];
    if (imgPath) {
      const paid = stub ? 0 : Number(res.costUsd || 0);
      stillsUsd += paid;
      remainingRunUsd = Math.max(0, remainingRunUsd - paid);
      if (paid > 0) await options.onSpend?.(paid, 'still');
      stillPathByBeat.set(beatIdx, imgPath);
      stillHashByBeat.set(beatIdx, await fileSha256(imgPath));
      resolvedFallbackBeats.add(beatIdx);
    }
    return imgPath ?? existing;
  };

  await runWithConcurrency(videoIndices, videoConcurrency, async (beatIdx) => {
    options.signal?.throwIfAborted();
    const beat = beats[beatIdx];
    const modelKey = (beat.videoModel ?? defaultVideoModel) as AiVideoModelKey;
    const modelEntry = resolveVideoModel(modelKey);
    const resolution = resolveClipResolution(modelKey);
    const durationSec = snapDurationForModel(modelKey, beat.videoDurationSec ?? 4);
    const estClipUsd = Number(estimateVideoClipCostUsd(modelKey, durationSec, { resolution, audio: false }));

    const keyframePath = stillPathByBeat.get(beatIdx);
    // P4-T4 keyframe-first guard: an image-to-video beat dispatches Veo only once its $0.013 start keyframe
    // exists and passes a frame sanity check. A missing/broken keyframe (moderation skip, spend cap, truncated
    // file) no longer silently degrades to a style-less text-to-video clip: the beat falls back to its still.
    if (beat.videoMode === 'image-to-video' && !(keyframePath && (stub || (await isUsableKeyframe(keyframePath))))) {
      recordDowngrade(beatIdx, 'ai-still', keyframePath ? 'i2v_keyframe_failed_sanity_check' : 'i2v_keyframe_unavailable');
      if (keyframePath) {
        // Never reuse the broken keyframe as the fallback; the fallback-still prompt has its own cache key.
        stillPathByBeat.delete(beatIdx);
        stillHashByBeat.delete(beatIdx);
      }
      await ensureFallbackStill(beatIdx);
      videoDone += 1;
      options.onProgress?.({ stage: 'video', done: videoDone, total: videoIndices.length });
      return;
    }
    const mode =
      beat.videoMode === 'image-to-video' && keyframePath ? 'image-to-video' : 'text-to-video';
    const rawVideoPrompt = beat.videoPrompt?.trim() || beat.stillPrompt?.trim() || beat.clauseText;
    const baseVideoPrompt =
      mode === 'text-to-video' && stylePrompt?.trim() && !rawVideoPrompt.toLowerCase().includes(stylePrompt.trim().slice(0, 24).toLowerCase())
        ? `Visual style: ${stylePrompt.trim()}. ${rawVideoPrompt}`
        : rawVideoPrompt;
    const invariantSuffix = beat.visualInvariant?.trim()
      ? `. Visual invariant: ${beat.visualInvariant.trim()}`
      : '';
    let currentPrompt = `${baseVideoPrompt}${invariantSuffix}`;

    const refSha =
      mode === 'image-to-video' && keyframePath
        ? await videoFileSha256(keyframePath).catch(() => undefined)
        : undefined;
    const nonce = repairNonceFor(beatIdx);
    const preCacheHash = videoCacheKey({
      provider: modelEntry.provider,
      model: modelEntry.model,
      mode,
      prompt: currentPrompt,
      durationSec,
      aspectRatio: '16:9',
      ...(resolution && { resolution }),
      audio: false,
      ...(refSha && { referenceImageSha256: refSha }),
      ...(nonce && { repairNonce: nonce }),
    });
    const preCachedHit = await cachedVideoExists(videoCachePath(resolvedVideoCacheDir, preCacheHash));

    // Atomically reserve estimated USD synchronously before any await so concurrent workers cannot overspend
    let reservedUsd = 0;
    if (!stub && !preCachedHit) {
      if (remainingRunUsd < estClipUsd) {
        if (beatIdx !== 0) {
          recordDowngrade(beatIdx, 'ai-still', 'generative_video_budget_exhausted_mid_run');
          await ensureFallbackStill(beatIdx);
          videoDone += 1;
          options.onProgress?.({ stage: 'video', done: videoDone, total: videoIndices.length });
          return;
        }
      } else {
        reservedUsd = estClipUsd;
        remainingRunUsd = Math.max(0, remainingRunUsd - reservedUsd);
      }
    }

    let lastError: unknown;
    try {
      for (let attempt = 1; attempt <= MAX_VIDEO_CLIP_ATTEMPTS; attempt += 1) {
        options.signal?.throwIfAborted();
        try {
          const res = await generateVideoClipFn(
            {
              prompt: currentPrompt,
              mode,
              durationSec,
              aspectRatio: '16:9',
              ...(resolution && { resolution }),
              model: modelKey,
              audio: false,
              ...(mode === 'image-to-video' && keyframePath ? { referenceImagePath: keyframePath } : {}),
              cacheDir: resolvedVideoCacheDir,
              idempotencyKey: `${bible.runId}-${beat.beatId}${nonce ? `-${nonce}` : ''}-a${attempt}`,
              ...(nonce && { repairNonce: nonce }),
              signal: options.signal,
            },
            { stub },
          );
          const clipPaid = stub || res.cached ? 0 : Number(res.costUsd || 0);
          videoUsd += clipPaid;
          // Reconcile reserved vs actual spend
          remainingRunUsd = Math.max(0, remainingRunUsd + reservedUsd - clipPaid);
          reservedUsd = 0;
          if (clipPaid > 0) await options.onSpend?.(clipPaid, 'video');
          videoResults.set(beatIdx, res);
          lastError = undefined;
          break;
        } catch (error) {
          if (isAbortError(error)) throw error;
          lastError = error;
          const ctx = getStageErrorContext(error);
          const recoveryKind = typeof ctx?.recoveryKind === 'string' ? ctx.recoveryKind : '';

          if (recoveryKind === 'provider_auth' || recoveryKind === 'missing_credential') {
            throw error;
          }
          if (recoveryKind === 'content_moderation' && attempt < MAX_VIDEO_CLIP_ATTEMPTS) {
            currentPrompt = sanitizeVideoPromptForModeration(currentPrompt);
            continue;
          }
          if (error instanceof TransientStageError && attempt < MAX_VIDEO_CLIP_ATTEMPTS) {
            continue;
          }
          break;
        }
      }
    } finally {
      if (reservedUsd > 0) {
        remainingRunUsd += reservedUsd;
      }
    }

    if (lastError) {
      const ctx = getStageErrorContext(lastError);
      const recoveryKind = typeof ctx?.recoveryKind === 'string' ? ctx.recoveryKind : '';
      const isHook = beatIdx === 0;
      if (
        isHook &&
        lastError instanceof TransientStageError &&
        options.failOnHookTransientError !== false &&
        !stub &&
        remainingRunUsd >= estClipUsd
      ) {
        throw lastError;
      }
      const errMsg = lastError instanceof Error ? lastError.message : String(lastError);
      recordDowngrade(
        beatIdx,
        'ai-still',
        `generative_video_fallback (${recoveryKind || 'error'}): ${errMsg}`,
      );
      await ensureFallbackStill(beatIdx);
    }

    videoDone += 1;
    options.onProgress?.({ stage: 'video', done: videoDone, total: videoIndices.length });
  });

  // 6. Build ShotAssetManifest[] aligned 1:1 with beats
  let generativeVideoSecondsUsed = 0;
  const shotAssets: ShotAssetManifest[] = beats.map((beat, idx) => {
    if (!shouldResolveBeat(idx)) {
      const preserved = existingByBeatId.get(beat.beatId);
      if (preserved) {
        if (preserved.strategy === 'generative-video') {
          generativeVideoSecondsUsed += preserved.durationSec ?? beat.videoDurationSec ?? 4;
        }
        return { ...preserved, cached: true, costUsd: 0 };
      }
    }
    const finalStrategy = activeStrategies[idx];
    const downgrade = downgrades.find((d) => d.beatId === beat.beatId);

    if (finalStrategy === 'generative-video') {
      const clip = videoResults.get(idx);
      if (clip) {
        generativeVideoSecondsUsed += clip.durationSec;
        return {
          beatId: beat.beatId,
          strategy: 'generative-video',
          ...(downgrade && { plannedStrategy: downgrade.from, downgradeReason: downgrade.reason }),
          filePath: clip.videoPath,
          ...(stillPathByBeat.get(idx) && { stillFallbackPath: stillPathByBeat.get(idx) }),
          contentHash: clip.contentHash,
          durationSec: clip.durationSec,
          costUsd: stub || clip.cached ? 0 : Number(clip.costUsd || 0),
          cached: clip.cached,
        };
      }
    }

    if (finalStrategy === 'stock-clip') {
      const stock = stockResults[idx];
      if (stock) {
        return {
          beatId: beat.beatId,
          strategy: 'stock-clip',
          filePath: stock.clipPath,
          durationSec: stock.durationSeconds,
          costUsd: 0,
          cached: false,
          sourceId: stock.sourceId,
          sourceUrl: stock.sourceUrl,
        };
      }
    }

    if (finalStrategy === 'editorial-card') {
      const stillPath = stillPathByBeat.get(idx);
      const stillHash = stillHashByBeat.get(idx);
      return {
        beatId: beat.beatId,
        strategy: 'editorial-card',
        ...(stillPath && { filePath: stillPath }),
        ...(stillHash && { contentHash: stillHash }),
        durationSec: beat.estimatedDurationSec,
        costUsd: 0,
        cached: false,
      };
    }

    if (finalStrategy === 'motion-diagram') {
      const diagramHash = motionDiagramHashByBeat.get(idx);
      return {
        beatId: beat.beatId,
        strategy: 'motion-diagram',
        ...(diagramHash && { contentHash: diagramHash }),
        durationSec: beat.estimatedDurationSec,
        costUsd: 0,
        cached: false,
      };
    }

    const stillPath = stillPathByBeat.get(idx);
    const stillHash = stillHashByBeat.get(idx);
    return {
      beatId: beat.beatId,
      strategy: 'ai-still',
      ...(downgrade && { plannedStrategy: downgrade.from, downgradeReason: downgrade.reason }),
      ...(stillPath && { filePath: stillPath }),
      ...(stillHash && { contentHash: stillHash }),
      durationSec: beat.estimatedDurationSec,
      costUsd: 0, // Still cost aggregated in costBreakdown.stillsUsd / per-still callbacks
      cached: false,
    };
  });

  const roundedStills = Number(stillsUsd.toFixed(6));
  const roundedVideo = Number(videoUsd.toFixed(6));
  const totalCostUsd = Number((roundedStills + roundedVideo).toFixed(6));

  return {
    shotAssets,
    downgrades,
    costBreakdown: {
      stillsUsd: roundedStills,
      videoUsd: roundedVideo,
      stockUsd: 0,
    },
    totalCostUsd,
    generativeVideoSecondsUsed,
  };
}

export function applyAssetRouterResultToBible(
  bible: ProductionBible,
  result: AssetRouterResult,
): ProductionBible {
  const existingRendered = bible.renderedAssets ?? {
    narrationSegments: [],
    wordTimestamps: [],
    shotAssets: [],
    musicTracks: [],
    sfxCues: [],
  };
  const existingQa = bible.qaReports ?? {
    multimodalVerdicts: [],
    repairHistory: [],
  };

  const downgradeChecks = result.downgrades.map((d) => ({
    name: `asset-downgrade:${d.beatId}`,
    passed: true,
    detail: `${d.from} -> ${d.to} (${d.reason})`,
  }));

  return {
    ...bible,
    renderedAssets: {
      ...existingRendered,
      shotAssets: result.shotAssets,
    },
    qaReports: {
      ...existingQa,
      deterministic: {
        passed: true,
        checks: [
          ...(existingQa.deterministic?.checks ?? []),
          {
            name: 'asset-router-coverage',
            passed: result.shotAssets.length === (bible.visualPlan?.beats.length ?? 0),
            detail: `Resolved ${result.shotAssets.length} beat assets; generativeVideoSecondsUsed=${result.generativeVideoSecondsUsed}; totalUsd=$${result.totalCostUsd.toFixed(4)}`,
          },
          ...downgradeChecks,
        ],
      },
    },
  };
}
