import type { ResolvedDirection } from '../../channel-profile/resolve';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveMediaPurpose } from '../../media';
import { generateStills } from '../../ai-visuals';
import { searchStockFootage } from '../../stock-footage';
import { STILL_SIZE_LANDSCAPE, STILL_QUALITY_DEFAULT } from '../../ai-visuals/sizes';
import { stillsCacheDir } from '../../ai-visuals/cache';
import { resolveAiVisualsPurpose, resolveImagePricing, resolvePlanningStillUsd } from '../../ai-visuals/registry';
import { pickAudioBedTracks } from '../../audio-bed';
import { creditLinesForSfx, ensureSfxAssetFile, findSfxAsset, type SfxAsset } from '../../audio-bed/sfx-manifest';
import { buildAudioCueSheet } from './sfx-cues';
import { creditLinesForBeds } from '../../long-form/credits';
import type { AudioSilenceWindow } from './audio-mix';
import { env } from '../../config/env';
import { DATA_DIR } from '../../config/paths';
import { NonTransientStageError, getStageErrorContext } from '../../run-pipeline/retry-with-backoff';
import { RunCancelledError } from '../../run-pipeline/cancellation-registry';
import { END_TAIL_SECONDS } from './quality-spec';
import { buildStyledScenePrompts, type SceneStyle } from './scene-prompts';
import { LONG_WORDS_PER_MINUTE, countWords, joinChapterTexts, measuredWordsPerMinute, type ScriptChapter } from '../script-generation/long-form';
import { narrateChapters, type ChapterSceneRoleSummary, type NarrationPaid } from './long-narration';
import { buildSrtFromScript } from './subtitles-srt';
import { buildSceneFramingHint, selectFramingMove, type FramingMove } from './framing';
import { renderExplainerWithRemotion, type ExplainerSceneInput } from '../../remotion';
import { renderProfileFor } from './render-profile';
import {
  allocateFrames,
  buildSceneTimeline,
  joinAndMux,
  mixLongAudio,
  probeSeconds,
  renderChapterSegments,
  type ChapterSegmentPlan,
} from './long-render';
import { deriveVisualStockQuery, isStandaloneEditorialCard, planAiSceneQualities, resolveSceneVisualKind, type ProductionPlan, type VisualKind } from './plan';
import { applyPacingToTimedScenes } from './pacing';
import {
  compactCardForDwell,
  LayoutValidationError,
  minReadableSeconds,
  planMotionCardTimeline,
  renderEditorialCard,
  renderMotionCardLayers,
  resolveCardCompositeMode,
  validateCardDwell,
  validateCardLayout,
  type EditorialCardPalette,
  type MotionCardLayers,
  type MotionCardTimeline,
} from '../../editorial-cards';
import { bindSceneAssets, createSceneMapping, UnresolvedCriticalSceneError, validateScenePlan } from './scene-mapping';
import type { VideoSpend } from './spend';
import { addScenesToChapters, rebalanceShotLengths } from './shot-balance';
import { checkStills, strongerPrompt, type StillIssue } from './still-check';
import { isCriticalSceneRequirement } from './text-policy';
import { composeTextOverlay, verifyComposedOverlay } from './text-overlay';
import {
  boundSceneKey,
  buildOperationKey,
  createStillDispatchHooks,
  UncertainSpendError,
  type StillReservationContext,
} from '../../run-pipeline/spend-reservations';
import type { VisualRepairRecordStore } from '../../models/repositories/visual-repair-record.repository';
import type { LLMResponse, RetryGuard } from '../../llm';
import type { VideoGenerationResult } from './index';

// Sprint 4 Task 9 (R3-R6): the long-form (16:9, chaptered) counterpart of generateVideo. Order of
// work: narration (per chapter), the mixed and loudness-normalised audio, the SRT, the stills (cached
// on disk, paid for one by one), then the picture one chapter at a time, joined and muxed with the
// finished audio. Every paid call is reported through a callback the moment it completes, and
// `guard` is awaited after each one and before each expensive step, so a spend limit stops the run
// between two calls, never in the middle of an unbooked one.

export type LongVideoParams = {
  pipelineRunId: string;
  attemptNumber: number;
  chapters: ScriptChapter[];
  plan: ProductionPlan;
  voice?: string;
  presetKey?: string | null;
  sceneStyle?: SceneStyle;
  visualCardPalette?: EditorialCardPalette | null;
  spend?: VideoSpend;
  onNarrationPaid?: (paid: NarrationPaid) => Promise<void>;
  onStillPaid?: (info: { index: number; costUsd: number; model: string }) => Promise<void>;
  // Throws to stop the run (a spend limit); awaited before narration, before the stills, before the
  // render and after every paid call.
  guard?: (nextCallUsd?: number) => Promise<void>;
  // The channel's weekly budget gate, awaited before the image stage and before the render (as a
  // Short's is before its render). Throws to stop the run.
  weeklyGate?: () => Promise<void>;
  // Sprint 4 Task 12 (R4): stills finished so far (cache hits included), for runs.progress.
  onStillsProgress?: (progress: { done: number; total: number }) => void;
  // Sprint 5 Task 8 (R3): the longest a single picture may stay on screen. When set, the plan is checked
  // against the narration timing before any picture is paid for.
  maxShotSeconds?: number;
  // Sprint 5 Task 8 (R6): look at every picture before the render (logos, text, invented figures, a scene
  // that contradicts its narration). A picture that fails is made again once, with a stronger instruction;
  // one that fails again is flagged, not looped on. Each paid vision call is reported through onCall.
  stillCheck?: {
    direction?: ResolvedDirection;
    visualStyle?: string | null;
    topic: string;
    beforeCall?: () => Promise<void>;
    onCall?: (llm: LLMResponse, info: { batchSize: number }) => Promise<void>;
    retryGuard?: RetryGuard;
  };
  // Sprint 6 Task 7: durable pre-dispatch spend reservations & pre-render repair telemetry.
  spendReservation?: StillReservationContext;
  repairRecordStore?: VisualRepairRecordStore;
  // Sprint 7 Task 6: AbortSignal propagated from pipeline-runner for mid-stage cancellation.
  signal?: AbortSignal;
  // Path B P1-T2: Commodity render backend selection ('ffmpeg' default preserves legacy path).
  renderer?: 'ffmpeg' | 'remotion';
  burnCaptions?: boolean;
};

export async function generateLongVideo(params: LongVideoParams): Promise<VideoGenerationResult> {
  const profile = renderProfileFor('long');
  const plan = params.plan;
  const scenes = plan.longScenes;
  if ((plan.visualSource !== 'ai-stills' && plan.visualSource !== 'hybrid') || !scenes || scenes.length === 0) {
    throw new NonTransientStageError('A long-form video needs an AI-stills or hybrid plan with chapter scenes (plan.longScenes)');
  }
  validateScenePlan(plan, params.chapters);
  for (let ci = 0; ci < params.chapters.length; ci += 1) {
    if (!scenes.some((s) => s.chapterIndex === ci)) {
      throw new NonTransientStageError(`Chapter ${ci + 1} ("${params.chapters[ci].title}") has no scenes in the production plan`);
    }
  }
  const scriptText = joinChapterTexts(params.chapters);
  const spend = params.spend;
  if (spend) spend.bookedSeparately = true;
  const guard = async (nextCallUsd?: number) => {
    await params.guard?.(nextCallUsd);
  };

  const outputDir = path.resolve(DATA_DIR, 'videos', params.pipelineRunId);
  const workDir = path.join(outputDir, 'work');
  await fs.mkdir(workDir, { recursive: true });
  const videoPath = path.join(outputDir, `${params.attemptNumber}.mp4`);

  // 1. Narration, chunk by chunk, each booked as it is paid for.
  await guard();
  const chapterSceneRoles: ChapterSceneRoleSummary[] = params.chapters.map((_, ci) => {
    const chapterMeanings = (plan.sceneMeanings?.scenes ?? []).filter((m) => m.narrationSpan.chapterIndex === ci);
    const purposes = chapterMeanings.map((m) => {
      const raw = m as { purpose?: string; role?: string };
      return raw.role ?? raw.purpose ?? 'unspecified';
    });
    return {
      hasClue: purposes.some((p) => p === 'clue'),
      opensReveal: purposes[0] === 'reveal',
      purposes,
    };
  });
  const narration = await narrateChapters({
    chapters: params.chapters,
    voice: params.voice,
    multiVoice: true,
    presetKey: params.presetKey,
    chapterSceneRoles,
    workDir: path.join(workDir, 'narration'),
    outputPath: path.join(workDir, `narration-${params.attemptNumber}.mp3`),
    signal: params.signal,
    onPaid: async (paid) => {
      if (spend) {
        spend.ttsProvider = resolveMediaPurpose('tts', params.voice).provider;
        spend.ttsModel = resolveMediaPurpose('tts', params.voice).model;
        spend.ttsCharacters += paid.ttsCharacters;
        spend.ttsCostUsd += paid.ttsCostUsd;
        spend.transcriptionModel = resolveMediaPurpose('transcription').model;
        spend.transcriptionSeconds += paid.transcriptionSeconds;
        spend.transcriptionCostUsd += paid.transcriptionCostUsd;
      }
      await params.onNarrationPaid?.(paid);
      await guard();
    },
  });

  const scriptWordCount = countWords(scriptText);
  const pace = measuredWordsPerMinute(scriptWordCount, narration.durationSeconds);
  console.log(
    `[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: narration pace ${pace} words per minute (${scriptWordCount} words in ${narration.durationSeconds.toFixed(1)} s; script planned at ${LONG_WORDS_PER_MINUTE})`,
  );

  // 2. Early license + file validation for the music bed BEFORE paying for any images.
  //    (Actual SFX cue placement and audio mixing happen in Step 5b after shot
  //     rebalancing, card motion timelines, and chapter transitions are finalized.)
  const bedTracks = plan.audioLayer !== 'none' ? pickAudioBedTracks(plan.audioLayer, { seed: params.pipelineRunId }) : undefined;
  const silenceWindows: AudioSilenceWindow[] = [];
  for (let ci = 1; ci < narration.chapterTimings.length; ci += 1) {
    const prevEnd = narration.chapterTimings[ci - 1].endSec;
    const nextStart = narration.chapterTimings[ci].startSec;
    if (nextStart - prevEnd >= 0.8 || chapterSceneRoles[ci]?.opensReveal) {
      silenceWindows.push({ startSec: Math.max(0, nextStart - 1.4), endSec: nextStart, fadeSec: 0.35 });
    }
  }
  const timelineFor = (p: ProductionPlan, durationSec: number) => {
    const base = buildSceneTimeline({
      scenes: p.longScenes!,
      chapterTimings: narration.chapterTimings,
      words: narration.words,
      chapters: params.chapters,
      meanings: p.sceneMeanings?.scenes,
      totalSec: durationSec,
    });
    return applyPacingToTimedScenes(
      base,
      p.longScenes!.map((s, i) => ({
        words: s.words,
        pacingIntent: s.pacingIntent,
        minReadableSeconds: p.editorialCards?.[i] ? minReadableSeconds(p.editorialCards[i]!) : undefined,
        isCritical: isCriticalSceneRequirement(p.sceneRequirements?.[i]) || Boolean(p.editorialCards?.[i]),
      })),
      'long',
    );
  };

  // 3. Subtitles from the exact script text. Fails the run loudly if they cannot be built.
  const { srt, cues: srtCues } = buildSrtFromScript(scriptText, narration.words);
  const srtPath = path.join(outputDir, `${params.attemptNumber}.srt`);
  await fs.writeFile(srtPath, srt, 'utf-8');

  // 3b. The scene timeline is known now (plan + narration timing), before any picture is paid for.
  //     A scene over the shot-length limit is fixed here: first by moving scene starts (free), and only
  //     if a chapter has too few scenes by adding scenes, which are the only new pictures needed.
  const totalSec = narration.durationSeconds + END_TAIL_SECONDS;
  let activePlan: ProductionPlan = plan;
  let timeline = timelineFor(activePlan, totalSec);
  let shotPlan: { longestBefore: number; longestAfter: number; adjustedChapters: number[]; addedScenes: number } | undefined;
  if (params.maxShotSeconds) {
    const longestBefore = Math.max(...timeline.map((t) => t.endSec - t.startSec));
    let balance = rebalanceShotLengths(timeline, params.maxShotSeconds);
    let addedScenes = 0;
    if (balance.splits.length > 0) {
      activePlan = addScenesToChapters(activePlan, params.chapters, balance.splits);
      validateScenePlan(activePlan, params.chapters);
      addedScenes = activePlan.longScenes!.length - scenes.length;
      timeline = timelineFor(activePlan, totalSec);
      balance = rebalanceShotLengths(timeline, params.maxShotSeconds);
    }
    timeline = balance.timeline;
    shotPlan = { longestBefore: Number(longestBefore.toFixed(2)), longestAfter: Number(balance.longestShotSec.toFixed(2)), adjustedChapters: balance.adjustedChapters, addedScenes };
    if (balance.adjustedChapters.length > 0 || addedScenes > 0) {
      console.log(`[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: shot-length check before pictures: longest ${shotPlan.longestBefore}s -> ${shotPlan.longestAfter}s (limit ${params.maxShotSeconds}s), ${balance.adjustedChapters.length} chapter(s) retimed, ${addedScenes} scene(s) added`);
    }
  }
  const finalScenes = activePlan.longScenes!;

  // 4. Hybrid stock-clip resolution (if visualSource === 'hybrid') + AI stills.
  //    Standalone editorial cards (P17/G7) cost $0 and bypass AI still generation.
  const resolvedKinds: VisualKind[] = finalScenes.map((s, i) => {
    const critical = isCriticalSceneRequirement(activePlan.sceneRequirements?.[i]) || Boolean(activePlan.editorialCards?.[i]);
    return resolveSceneVisualKind({
      visualSource: activePlan.visualSource,
      plannedKind: s.visualKind,
      isCritical: critical,
      hasEditorialCard: isStandaloneEditorialCard(activePlan.editorialCards?.[i]),
      allowStockBroll: !critical,
      purpose: activePlan.sceneMeanings?.scenes[i]?.purpose,
    });
  });
  const stockClips: Array<{ sourceId: string; clipPath: string } | undefined> = new Array(finalScenes.length).fill(undefined);
  const stockFallbackReasons: Array<string | undefined> = new Array(finalScenes.length).fill(undefined);
  if (activePlan.visualSource === 'hybrid') {
    const usedStockIds: string[] = [];
    for (let i = 0; i < finalScenes.length; i += 1) {
      if (resolvedKinds[i] !== 'stock-clip') continue;
      params.signal?.throwIfAborted();
      const query = deriveVisualStockQuery({
        stockQuery: finalScenes[i].stockQuery,
        prompt: finalScenes[i].prompt,
        fallbackTopic: activePlan.stockFootageQuery,
      });
      const minDur = Math.max(1, timeline[i].endSec - timeline[i].startSec);
      try {
        const clip = await searchStockFootage({
          query,
          orientation: 'landscape',
          minDurationSeconds: minDur,
          excludeSourceIds: usedStockIds,
          signal: params.signal,
        });
        usedStockIds.push(clip.sourceId);
        stockClips[i] = { sourceId: clip.sourceId, clipPath: clip.clipPath };
      } catch (error) {
        if (params.signal?.aborted || error instanceof RunCancelledError || (error instanceof Error && error.name === 'AbortError')) {
          throw error;
        }
        const reason = error instanceof Error ? error.message : String(error);
        stockFallbackReasons[i] = reason;
        console.warn(
          `[video_generation] long-form hybrid stock fallback scene ${i} (query="${query}") -> ai-still: ${reason}`,
        );
        resolvedKinds[i] = 'ai-still';
      }
    }
  }
  const aiSceneIndexes = finalScenes
    .map((_, i) => i)
    .filter((i) => resolvedKinds[i] !== 'stock-clip' && !isStandaloneEditorialCard(activePlan.editorialCards?.[i]));
  const stillModel = resolveAiVisualsPurpose('still-generation').model;
  const stillPriceUsd = resolvePlanningStillUsd(resolveImagePricing(stillModel), { landscape: true });
  const qualityPlan = planAiSceneQualities({
    aiSceneIndexes,
    isLong: true,
    chapterIndexes: finalScenes.map((s) => s.chapterIndex),
    continuityGroups: activePlan.continuityGroups,
    sceneMeanings: activePlan.sceneMeanings?.scenes,
    sceneRequirements: activePlan.sceneRequirements,
  });
  const qualityByScene = new Map(aiSceneIndexes.map((sIdx, k) => [sIdx, qualityPlan.qualities[k]]));
  const priceByScene = new Map(aiSceneIndexes.map((sIdx, k) => [sIdx, qualityPlan.reservedUsd[k]]));
  if (aiSceneIndexes.length > 0) {
    await guard(qualityPlan.reservedUsd[0] ?? stillPriceUsd);
  }
  await params.weeklyGate?.();
  const styled = buildStyledScenePrompts(
    finalScenes.map((s) => s.prompt),
    params.sceneStyle ?? {},
    activePlan.sceneRequirements,
  );
  const stillHooks = params.spendReservation && aiSceneIndexes.length > 0
    ? createStillDispatchHooks({
        ctx: params.spendReservation,
        operationKind: 'still_generation',
        sceneKeys: aiSceneIndexes.map((i) => timeline[i].sceneId),
        model: stillModel,
        perSceneReservedUsd: qualityPlan.reservedUsd,
      })
    : undefined;
  let stills: Awaited<ReturnType<typeof generateStills>>;
  const onStillGenerated = async (info: { index: number; costUsd: number; model: string; requestId?: string }) => {
    if (spend) {
      spend.stillsModel = info.model;
      spend.stillsCount += 1;
      spend.stillsCostUsd += info.costUsd;
    }
    await stillHooks?.settleStill(info);
    await params.onStillPaid?.(info);
    // The next picture is about to be paid for: stop here if it would pass the limit.
    await guard(qualityPlan.reservedUsd[info.index + 1] ?? stillPriceUsd);
  };
  if (aiSceneIndexes.length === 0) {
    stills = {
      imagePaths: [],
      promptIndexes: [],
      cachedCount: 0,
      provider: 'openai',
      model: stillModel,
      costUsd: '0.000000',
    };
  } else {
    try {
      const generated = await generateStills({
        scenePrompts: aiSceneIndexes.map((i) => styled[i]),
        sceneRefs: activePlan.continuityGroups
          ? aiSceneIndexes.map((i) =>
              activePlan.continuityGroups?.[i] ? { continuityGroup: activePlan.continuityGroups[i]! } : undefined,
            )
          : undefined,
        size: STILL_SIZE_LANDSCAPE,
        perSceneQuality: qualityPlan.qualities,
        cacheDir: stillsCacheDir(params.pipelineRunId),
        idempotencyKeys: stillHooks?.idempotencyKeys,
        onBeforeStillDispatch: stillHooks?.onBeforeStillDispatch,
        onProgress: params.onStillsProgress,
        onStillGenerated,
        signal: params.signal,
      });
      const localIndexes = generated.promptIndexes ?? generated.imagePaths.map((_, k) => k);
      stills = {
        ...generated,
        promptIndexes: localIndexes.map((k) => aiSceneIndexes[k]),
      };
    } catch (error) {
      await stillHooks?.markPendingUncertain(error);
      // A stop between two stills keeps every finished one in the cache; nothing to unwind here.
      const ctx = getStageErrorContext(error);
      if (spend && ctx && typeof ctx.model === 'string') spend.stillsModel = ctx.model;
      throw error;
    }
  }

  // 4b. Every picture is looked at before the render (R6). Pictures with a logo, readable text, an invented
  //     figure or a contradiction are made again once; a second failure is flagged, never looped on.
  let stillCheckSummary: { checked: number; unchecked: number; flaggedFirstPass: number; regenerated: number; stillFlagged: number } | undefined;
  let flaggedStills: Array<{ sceneIndex: number; sceneId: string; issues: StillIssue[] }> | undefined;
  if (params.stillCheck && env.AI_VISUALS_STUB !== '1') {
    const sceneIndexes = stills.promptIndexes ?? stills.imagePaths.map((_, k) => k);
    const narrationFor = (sceneIndex: number): string => {
      const span = activePlan.sceneMeanings?.scenes[sceneIndex]?.narrationSpan;
      const chapterText = span ? params.chapters[span.chapterIndex]?.text : undefined;
      if (span && chapterText) return chapterText.trim().split(/\s+/).slice(span.startWord, span.endWordExclusive).join(' ');
      return finalScenes[sceneIndex].words;
    };
    const cacheDir = stillsCacheDir(params.pipelineRunId);
    const runCheck = (items: Array<{ sceneIndex: number; imagePath: string }>) =>
      checkStills({
        topic: params.stillCheck!.topic,
        direction: params.stillCheck!.direction,
        visualStyle: params.stillCheck!.visualStyle,
        stills: items.map((it) => ({
          ...it,
          narration: narrationFor(it.sceneIndex),
          chapterTitle: params.chapters[finalScenes[it.sceneIndex]?.chapterIndex]?.title,
          purpose: activePlan.sceneMeanings?.scenes[it.sceneIndex]?.purpose,
          requirement: activePlan.sceneRequirements?.[it.sceneIndex],
        })),
        cacheDir,
        retryGuard: params.stillCheck!.retryGuard,
        beforeCall: async () => { await guard(); await params.stillCheck!.beforeCall?.(); },
        onCall: async (llm, info) => { await params.stillCheck!.onCall?.(llm, info); await guard(); },
      });
    const first = await runCheck(sceneIndexes.map((sceneIndex, k) => ({ sceneIndex, imagePath: stills.imagePaths[k] })));
    const failing = first.filter((r) => r.issues.length > 0);
    let regenerated = 0;
    let finalIssues = new Map(failing.map((r) => [r.sceneIndex, r.issues]));
    if (failing.length > 0) {
      await guard(stillPriceUsd);
      const sr = params.spendReservation;
      const verifyEstUsd = sr?.verificationUpperBoundUsd ?? 0.01;
      const repairOpKeys = failing.map((r) =>
        buildOperationKey({
          runId: params.pipelineRunId,
          approvedInputRevision: sr?.approvedInputRevision ?? String(params.attemptNumber),
          operationKind: 'still_repair',
          sceneKey: timeline[r.sceneIndex]?.sceneId ?? `scene_${r.sceneIndex}`,
          authorizedAttempt: params.attemptNumber,
        }),
      );
      const batchSceneKey = boundSceneKey(`batch_${failing.map((f) => f.sceneIndex).join('_')}`) ?? 'batch';
      const verifyOpKey = buildOperationKey({
        runId: params.pipelineRunId,
        approvedInputRevision: sr?.approvedInputRevision ?? String(params.attemptNumber),
        operationKind: 'repair_verification',
        sceneKey: batchSceneKey,
        authorizedAttempt: params.attemptNumber,
      });

      if (sr) {
        // Reserve replacement stills AND verification together atomically before buying either.
        const bundleRes = await sr.store.reserveAtomic(
          [
            ...failing.map((r, fi) => ({
              operationKey: repairOpKeys[fi],
              tenantId: sr.tenantId,
              channelId: sr.channelId,
              pipelineRunId: params.pipelineRunId,
              approvedInputRevision: sr.approvedInputRevision,
              operationKind: 'still_repair' as const,
              sceneKey: timeline[r.sceneIndex]?.sceneId ?? `scene_${r.sceneIndex}`,
              authorizedAttempt: params.attemptNumber,
              reservedUsd: priceByScene.get(r.sceneIndex) ?? stillPriceUsd,
              provider: 'openai',
              model: stillModel,
            })),
            {
              operationKey: verifyOpKey,
              tenantId: sr.tenantId,
              channelId: sr.channelId,
              pipelineRunId: params.pipelineRunId,
              approvedInputRevision: sr.approvedInputRevision,
              operationKind: 'repair_verification' as const,
              sceneKey: batchSceneKey,
              authorizedAttempt: params.attemptNumber,
              reservedUsd: verifyEstUsd,
            },
          ],
          { ...sr.limits, isRetryOrRepair: true },
        );
        if (!bundleRes.ok) {
          if (bundleRes.kind === 'uncertain' || bundleRes.kind === 'already_dispatched') {
            throw new UncertainSpendError(repairOpKeys[0], bundleRes.reason);
          }
          throw new NonTransientStageError(`Pre-render still repair stopped: ${bundleRes.reason}`, undefined, { recoveryKind: 'spend_limit' });
        }
      }

      if (params.repairRecordStore) {
        for (let fi = 0; fi < failing.length; fi += 1) {
          const f = failing[fi];
          const sceneId = timeline[f.sceneIndex]?.sceneId ?? activePlan.sceneMeanings?.scenes[f.sceneIndex]?.sceneId ?? `scene_${f.sceneIndex}`;
          const req = activePlan.sceneRequirements?.[f.sceneIndex];
          await params.repairRecordStore.recordDispatch({
            pipelineRunId: params.pipelineRunId,
            briefRevision: sr?.approvedInputRevision ?? String(params.attemptNumber),
            presetKey: params.presetKey ?? null,
            sceneId,
            defectCategory: f.issues[0]?.kind ?? 'unknown',
            repairReason: f.issues.map((i) => `${i.kind}: ${i.detail}`).join('; '),
            operationKey: repairOpKeys[fi],
            resolvedTextMode: req?.textMode ?? 'none',
            outcome: 'pending',
            actualCostUsd: null,
          });
        }
      }

      const settledRepairCosts = new Map<number, { costUsd: number; model: string }>();
      let retry: Awaited<ReturnType<typeof generateStills>>;
      const anchorPathByGroup = new Map<string, { sceneIndex: number; imagePath: string }>();
      if (activePlan.continuityGroups) {
        const curIndexes = stills.promptIndexes ?? stills.imagePaths.map((_, k) => k);
        curIndexes.forEach((sIdx, k) => {
          const g = activePlan.continuityGroups?.[sIdx];
          if (g && !anchorPathByGroup.has(g)) {
            anchorPathByGroup.set(g, { sceneIndex: sIdx, imagePath: stills.imagePaths[k] });
          }
        });
      }
      try {
        retry = await generateStills({
          scenePrompts: failing.map((r) => strongerPrompt(styled[r.sceneIndex], r.issues, activePlan.sceneRequirements?.[r.sceneIndex])),
          sceneRefs: activePlan.continuityGroups
            ? failing.map((r) => {
                const g = activePlan.continuityGroups?.[r.sceneIndex];
                if (!g) return undefined;
                const anchor = anchorPathByGroup.get(g);
                if (!anchor || anchor.sceneIndex === r.sceneIndex) return { continuityGroup: g, isAnchor: true };
                return { continuityGroup: g, referenceImagePath: anchor.imagePath };
              })
            : undefined,
          size: STILL_SIZE_LANDSCAPE,
          perSceneQuality: failing.map((r) => qualityByScene.get(r.sceneIndex) ?? STILL_QUALITY_DEFAULT),
          cacheDir,
          idempotencyKeys: repairOpKeys,
          onBeforeStillDispatch: async ({ index, idempotencyKey }) => {
            const key = idempotencyKey ?? repairOpKeys[index];
            if (sr && key) await sr.store.markDispatched(key, { provider: 'openai', model: stillModel, providerRequestId: key });
          },
          onStillGenerated: async (info) => {
            const key = repairOpKeys[info.index];
            settledRepairCosts.set(info.index, { costUsd: info.costUsd, model: info.model });
            if (sr && key) {
              await sr.store.settle(key, {
                actualUsd: info.costUsd,
                provider: 'openai',
                model: info.model,
                providerRequestId: info.requestId ?? key,
              });
            }
            await onStillGenerated(info);
          },
        });
      } catch (error) {
        const isUncertain = error instanceof UncertainSpendError;
        if (sr) {
          for (let fi = 0; fi < failing.length; fi += 1) {
            if (!settledRepairCosts.has(fi)) {
              await sr.store.markUncertain(repairOpKeys[fi], error instanceof Error ? error.message : String(error)).catch(() => undefined);
            }
          }
          await sr.store.release(verifyOpKey, 'Replacement failed before verification').catch(() => undefined);
        }
        if (params.repairRecordStore) {
          for (let fi = 0; fi < failing.length; fi += 1) {
            if (!settledRepairCosts.has(fi)) {
              await params.repairRecordStore.settleOutcome({
                pipelineRunId: params.pipelineRunId,
                operationKey: repairOpKeys[fi],
                outcome: isUncertain ? 'uncertain' : 'failed',
                actualCostUsd: null,
              }).catch(() => undefined);
            }
          }
        }
        throw error;
      }

      const retryIndexes = retry.promptIndexes ?? retry.imagePaths.map((_, k) => k);
      const replaced: Array<{ sceneIndex: number; imagePath: string }> = [];
      retryIndexes.forEach((fi, k) => {
        const sceneIndex = failing[fi].sceneIndex;
        const slot = sceneIndexes.indexOf(sceneIndex);
        stills.imagePaths[slot] = retry.imagePaths[k];
        replaced.push({ sceneIndex, imagePath: retry.imagePaths[k] });
      });
      regenerated = replaced.length;
      if (sr) await sr.store.markDispatched(verifyOpKey);
      let verifyCostUsd = 0;
      const second = await checkStills({
        topic: params.stillCheck!.topic,
        direction: params.stillCheck!.direction,
        visualStyle: params.stillCheck!.visualStyle,
        stills: replaced.map((it) => ({
          ...it,
          narration: narrationFor(it.sceneIndex),
          requirement: activePlan.sceneRequirements?.[it.sceneIndex],
        })),
        cacheDir,
        retryGuard: params.stillCheck!.retryGuard,
        beforeCall: async () => { await guard(); await params.stillCheck!.beforeCall?.(); },
        onCall: async (llm, info) => {
          verifyCostUsd += Number(llm.costUsd ?? 0);
          await params.stillCheck!.onCall?.(llm, info);
          await guard();
        },
      });
      if (sr) await sr.store.settle(verifyOpKey, { actualUsd: verifyCostUsd });
      // A picture the provider refused to remake keeps its first image and its first issues.
      for (const r of second) finalIssues.set(r.sceneIndex, r.issues);
      finalIssues = new Map([...finalIssues].filter(([, issues]) => issues.length > 0));

      if (params.repairRecordStore) {
        for (let fi = 0; fi < failing.length; fi += 1) {
          const f = failing[fi];
          const paid = settledRepairCosts.get(fi);
          const remaining = finalIssues.get(f.sceneIndex);
          await params.repairRecordStore.settleOutcome({
            pipelineRunId: params.pipelineRunId,
            operationKey: repairOpKeys[fi],
            outcome: remaining && remaining.length > 0 ? 'unresolved' : 'repaired',
            actualCostUsd: paid ? paid.costUsd : 0,
            provider: 'openai',
            model: paid?.model ?? stillModel,
          });
        }
      }
    }
    flaggedStills = [...finalIssues].map(([sceneIndex, issues]) => ({ sceneIndex, sceneId: activePlan.sceneMeanings?.scenes[sceneIndex]?.sceneId ?? `${finalScenes[sceneIndex].chapterIndex}:${sceneIndex}`, issues }));
    stillCheckSummary = {
      checked: first.filter((r) => r.checked).length,
      unchecked: first.filter((r) => !r.checked).length,
      flaggedFirstPass: failing.length,
      regenerated,
      stillFlagged: flaggedStills.length,
    };
    console.log(`[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: picture check ${JSON.stringify(stillCheckSummary)}`);
    // For critical scenes, a remaining material failure after the allowed pre-render repair pauses before render.
    const unresolvedCritical = flaggedStills.find((f) => isCriticalSceneRequirement(activePlan.sceneRequirements?.[f.sceneIndex]));
    if (unresolvedCritical) {
      throw new UnresolvedCriticalSceneError({
        sceneId: unresolvedCritical.sceneId,
        sceneIndex: unresolvedCritical.sceneIndex,
        reason: `remaining material check failure after repair: ${unresolvedCritical.issues.map((i) => `${i.kind}: ${i.detail}`).join('; ')}`,
      });
    }
  }

  // Deterministic overlay composition for scenes with textMode === 'overlay' (after raw background check).
  const overlayDir = path.join(workDir, 'overlays');
  const overlayBoxes: Array<{ sceneId: string; box: { x: number; y: number; width: number; height: number } }> = [];
  for (let k = 0; k < stills.imagePaths.length; k += 1) {
    const sceneIdx = (stills.promptIndexes ?? stills.imagePaths.map((_, idx) => idx))[k];
    const req = activePlan.sceneRequirements?.[sceneIdx];
    if (req?.textMode === 'overlay' && req.exactText.length > 0) {
      const composedPath = path.join(overlayDir, `attempt-${params.attemptNumber}-scene-${sceneIdx}.png`);
      const composed = await composeTextOverlay({
        inputImagePath: stills.imagePaths[k],
        outputImagePath: composedPath,
        requirement: req,
        format: 'long',
        captionsEnabled: false,
      });
      const verified = await verifyComposedOverlay({
        composedImagePath: composed.outputPath,
        expectedWidth: composed.width,
        expectedHeight: composed.height,
        requirement: req,
        format: 'long',
        captionsEnabled: false,
        placements: composed.placements,
      });
      if (!verified.ok) {
        throw new UnresolvedCriticalSceneError({
          sceneId: req.sceneId,
          sceneIndex: sceneIdx,
          reason: verified.reason ?? 'overlay verification failed',
        });
      }
      for (const p of composed.placements) {
        overlayBoxes.push({ sceneId: req.sceneId, box: p.box });
      }
      stills.imagePaths[k] = composed.outputPath;
    }
  }

  // Snapshot billed AI still count before step 4d merges $0 standalone editorial cards.
  const aiVisualsStillCount = stills.imagePaths.length;

  const useRemotion = params.renderer === 'remotion';
  // 4d. Validate all editorial cards, and assign deterministic $0 PNG assets for standalone
  // card scenes (`over-still` cards never bake onto the still — animated at render time in step 5).
  // When using Remotion, cards are rendered natively as overflow-safe React/SVG components without chopping titles.
  if (activePlan.editorialCards?.some(Boolean)) {
    const cardsDir = path.join(workDir, 'cards');
    const pathByScene = new Map<number, string>();
    const currentIdxs = stills.promptIndexes ?? stills.imagePaths.map((_, k) => k);
    currentIdxs.forEach((sceneIdx, k) => pathByScene.set(sceneIdx, stills.imagePaths[k]));
    const updatedCards = [...activePlan.editorialCards];
    let cardsChanged = false;

    for (let i = 0; i < finalScenes.length; i += 1) {
      let card = updatedCards[i];
      if (!card) continue;
      const dwellSec = timeline[i].endSec - timeline[i].startSec;
      if (useRemotion) {
        if (isStandaloneEditorialCard(card)) {
          await fs.mkdir(cardsDir, { recursive: true });
          const specPath = path.join(cardsDir, `remotion-card-${i}.json`);
          await fs.writeFile(specPath, JSON.stringify(card, null, 2), 'utf8');
          pathByScene.set(i, specPath);
        }
        continue;
      }
      const dwell = validateCardDwell(card, dwellSec);
      if (!dwell.ok) {
        const compacted = compactCardForDwell(card, dwellSec);
        if (compacted) {
          card = compacted;
          updatedCards[i] = compacted;
          cardsChanged = true;
        } else if (!isStandaloneEditorialCard(card)) {
          console.warn(
            `[video_generation] dropping long over-still editorialCard[${i}] (${card.kind}) for ${dwellSec.toFixed(2)}s window: ${dwell.reason}`,
          );
          updatedCards[i] = null;
          cardsChanged = true;
          continue;
        }
      }
      if (isStandaloneEditorialCard(card)) {
        const rendered = await renderEditorialCard({
          card,
          format: 'long',
          outputDir: cardsDir,
          durationSeconds: dwellSec,
          palette: params.visualCardPalette ?? undefined,
        });
        pathByScene.set(i, rendered.imagePath);
      } else {
        const layout = validateCardLayout(card, {
          format: 'long',
          width: profile.width,
          height: profile.height,
          durationSeconds: dwellSec,
        });
        if (!layout.ok) {
          throw new LayoutValidationError(card.kind, layout.reason);
        }
      }
    }
    if (cardsChanged) {
      activePlan = { ...activePlan, editorialCards: updatedCards };
    }

    const orderedEntries = Array.from(pathByScene.entries()).sort((a, b) => a[0] - b[0]);
    stills = {
      ...stills,
      promptIndexes: orderedEntries.map(([idx]) => idx),
      imagePaths: orderedEntries.map(([, p]) => p),
    };
  }

  // Bind actual image bytes to each slot, recording any moderation substitution (prohibited for critical scenes).
  const assets = await bindSceneAssets({
    sceneCount: finalScenes.length,
    imagePaths: stills.imagePaths,
    promptIndexes: stills.promptIndexes,
    sceneRequirements: activePlan.sceneRequirements,
    sceneIds: timeline.map((t) => t.sceneId),
    visualKinds: resolvedKinds,
    stockClips,
    stockFallbackReasons,
  });

  // 5. The picture: one silent segment per chapter, resumable, then joined with the finished audio.
  await guard();
  await params.weeklyGate?.();
  const frames = allocateFrames(timeline.map((t) => t.endSec), profile.fps);
  const totalFramesPlanned = frames.reduce((a, b) => a + b, 0);
  const sceneMapping = {
    ...createSceneMapping({
      plan: activePlan,
      timeline,
      frames,
      assets,
      styledPrompts: styled,
      fps: profile.fps,
      cutIdentity: {
        attemptNumber: params.attemptNumber,
        videoPath,
        frameCount: totalFramesPlanned,
        durationSec: totalSec,
        visualSource: activePlan.visualSource,
        videoKind: 'long',
      },
    }),
    ...(overlayBoxes.length > 0 && { overlayBoxes }),
    ...(silenceWindows.length > 0 && { silenceWindows: silenceWindows.map((w) => ({ startSec: w.startSec, endSec: w.endSec })) }),
    audioDurationSeconds: totalSec,
  };
  const sceneMappingPath = path.join(outputDir, `${params.attemptNumber}.scene-mapping.json`);
  await fs.writeFile(sceneMappingPath, JSON.stringify(sceneMapping, null, 2), 'utf-8');
  for (const scene of sceneMapping.scenes) if (scene.warning) console.warn(`[video_generation] ${scene.warning}`);
  const motionByScene = new Map<number, { layers: MotionCardLayers; timeline: MotionCardTimeline }>();
  const motionTimelineByScene = new Map<number, MotionCardTimeline>();
  if (activePlan.editorialCards?.some(Boolean)) {
    const animDir = path.join(workDir, 'animated-cards');
    for (const t of timeline) {
      const card = activePlan.editorialCards[t.sceneIndex];
      if (!card) continue;
      const durSec = Math.max(0.5, t.endSec - t.startSec);
      const sceneWords = narration.words
        .filter((w) => w.startMs / 1000 >= t.startSec - 0.05 && w.startMs / 1000 < t.endSec)
        .map((w) => ({
          text: w.text,
          startMs: Math.max(0, Math.round(w.startMs - t.startSec * 1000)),
          endMs: Math.max(0, Math.round(w.endMs - t.startSec * 1000)),
        }));
      const timelinePlan = planMotionCardTimeline({
        card,
        durationSec: durSec,
        sceneStartSec: 0,
        wordTimestamps: sceneWords,
      });
      motionTimelineByScene.set(t.sceneIndex, timelinePlan);
      if (!useRemotion) {
        const compositeMode = resolveCardCompositeMode(card);
        const layers = await renderMotionCardLayers({
          card,
          format: 'long',
          compositeMode,
          palette: params.visualCardPalette ?? undefined,
          cacheDir: animDir,
        });
        motionByScene.set(t.sceneIndex, { layers, timeline: timelinePlan });
      }
    }
  }
  let prevMove: FramingMove | undefined;
  const chapterPlans: ChapterSegmentPlan[] = params.chapters.map((_, ci) => ({
    chapterIndex: ci,
    transitionIn: ci > 0 ? (activePlan.chapterTransitions?.[ci] ?? 'dip-to-black') : 'hard-cut',
    transitionOut: ci < params.chapters.length - 1 ? (activePlan.chapterTransitions?.[ci + 1] ?? 'dip-to-black') : 'hard-cut',
    scenes: timeline
      .filter((t) => t.chapterIndex === ci)
      .map((t) => {
        const card = activePlan.editorialCards?.[t.sceneIndex];
        const framingHint = buildSceneFramingHint({
          sceneMeaning: activePlan.sceneMeanings?.scenes[t.sceneIndex],
          sceneRequirement: activePlan.sceneRequirements?.[t.sceneIndex],
          editorialCard: card,
        });
        const focalBox = activePlan.focalBoxes?.[t.sceneIndex] ?? undefined;
        const move = selectFramingMove(t.sceneIndex, framingHint, prevMove);
        prevMove = move;
        const motionLayers = motionByScene.get(t.sceneIndex);
        return {
          sceneIndex: t.sceneIndex,
          imagePath: assets[t.sceneIndex].imagePath,
          imageSha256: assets[t.sceneIndex].imageSha256,
          frames: frames[t.sceneIndex],
          move,
          framingHint,
          ...(focalBox && { focalBox }),
          visualKind: resolvedKinds[t.sceneIndex],
          stockClipPath: stockClips[t.sceneIndex]?.clipPath,
          harmonizeEditorial: activePlan.visualSource === 'hybrid',
          ...(motionLayers && { motionLayers }),
        };
      }),
  }));

  // 5b. Event-synced SFX cues & audio mix (computed strictly AFTER rebalanceShotLengths,
  //     addScenesToChapters, motionByScene card timelines, and chapter transition plans).
  const chapterTransitions = params.chapters.map((_, ci) => {
    const firstScene = timeline.find((t) => t.chapterIndex === ci);
    const startSec = firstScene?.startSec ?? narration.chapterTimings[ci]?.startSec ?? 0;
    return {
      startSec,
      transitionIn: chapterPlans[ci]?.transitionIn,
      hasChapterSlateCard: Boolean(
        firstScene && activePlan.editorialCards?.[firstScene.sceneIndex]?.kind === 'chapter-slate',
      ),
    };
  });
  const audioCues = buildAudioCueSheet({
    chapterTransitions,
    scenes: timeline.map((t) => {
      const chPlan = chapterPlans[t.chapterIndex];
      const renderedScene = chPlan?.scenes.find((s) => s.sceneIndex === t.sceneIndex);
      const hasRevealEvent =
        renderedScene?.move === 'reveal-punch' ||
        renderedScene?.framingHint?.role === 'reveal' ||
        activePlan.longScenes?.[t.sceneIndex]?.pacingIntent === 'reveal-hold';
      const revealOffsetSec =
        renderedScene?.framingHint?.disclosureOffsetMs !== undefined
          ? renderedScene.framingHint.disclosureOffsetMs / 1000
          : 0;
      return {
        startSec: t.startSec,
        endSec: t.endSec,
        motionTimeline: motionTimelineByScene.get(t.sceneIndex),
        hasRevealEvent,
        revealOffsetSec,
      };
    }),
    silenceWindows,
    totalDurationSec: narration.durationSeconds,
  });
  const sfxDir = path.join(workDir, 'sfx');
  const resolvedSfxCues: Array<{ filePath: string; delayMs: number; gainDb: number }> = [];
  const usedSfxAssets: SfxAsset[] = [];
  for (const cue of audioCues) {
    const asset = findSfxAsset(cue.kind);
    if (!asset) continue;
    try {
      const filePath = await ensureSfxAssetFile(asset, sfxDir);
      resolvedSfxCues.push({ filePath, delayMs: Math.round(cue.timestampSec * 1000), gainDb: cue.gainDb });
      usedSfxAssets.push(asset);
    } catch (err) {
      console.warn(
        `[video_generation] optional SFX cue ${cue.assetId} omitted: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const renderStartedAt = Date.now();
  let frameCount: number | null;
  let durationSeconds: number;
  let usedTracksForCredits: NonNullable<typeof bedTracks>;
  let renderNotesPayload: Record<string, unknown>;
  let mixedAudioPathForArtifact: string | undefined;

  if (useRemotion) {
    let runningFrame = 0;
    const remotionScenes: ExplainerSceneInput[] = timeline.map((t, idx) => {
      const chPlan = chapterPlans[t.chapterIndex];
      const chScene = chPlan?.scenes.find((s) => s.sceneIndex === t.sceneIndex);
      const isFirstInChapter = chPlan?.scenes[0]?.sceneIndex === t.sceneIndex;
      const isLastInChapter = chPlan?.scenes[chPlan.scenes.length - 1]?.sceneIndex === t.sceneIndex;
      const card = activePlan.editorialCards?.[t.sceneIndex] ?? null;
      const count = frames[idx];
      const frameStart = runningFrame;
      runningFrame += count;
      return {
        sceneIndex: t.sceneIndex,
        sceneId: t.sceneId,
        chapterIndex: t.chapterIndex,
        chapterTitle: params.chapters[t.chapterIndex]?.title,
        startSec: t.startSec,
        endSec: t.endSec,
        frameStart,
        frameCount: count,
        visualKind: resolvedKinds[t.sceneIndex],
        assetPath: assets[t.sceneIndex].imagePath,
        ...(stockClips[t.sceneIndex]?.clipPath && { videoClipPath: stockClips[t.sceneIndex]!.clipPath }),
        ...(chScene?.focalBox && { focalBox: chScene.focalBox }),
        move: chScene?.move ?? 'hold',
        ...(chScene?.framingHint?.disclosureOffsetMs !== undefined && {
          disclosureOffsetMs: chScene.framingHint.disclosureOffsetMs,
        }),
        ...(card && {
          editorialCard: card,
          cardCompositeMode: resolveCardCompositeMode(card),
        }),
        isChapterStart: isFirstInChapter,
        ...(isFirstInChapter && chPlan?.transitionIn && { chapterTransitionIn: chPlan.transitionIn }),
        ...(isLastInChapter && chPlan?.transitionOut && { chapterTransitionOut: chPlan.transitionOut }),
      };
    });

    const remotionRes = await renderExplainerWithRemotion({
      outputPath: videoPath,
      workDir: path.join(workDir, 'remotion'),
      width: profile.width,
      height: profile.height,
      fps: profile.fps,
      scenes: remotionScenes,
      narrationAudioPath: narration.audioPath,
      narrationDurationSeconds: narration.durationSeconds,
      tailSeconds: END_TAIL_SECONDS,
      bedTracks,
      ...(silenceWindows.length > 0 && { silenceWindows }),
      ...(resolvedSfxCues.length > 0 && { sfxCues: resolvedSfxCues }),
      speechWords: narration.words,
      palette: params.visualCardPalette ?? undefined,
      captions: {
        enabled: Boolean(params.burnCaptions),
        cues: srtCues,
      },
      signal: params.signal,
    });
    frameCount = remotionRes.frameCount;
    durationSeconds = remotionRes.durationSeconds;
    usedTracksForCredits = remotionRes.usedBedTracks;
    renderNotesPayload = {
      renderer: 'remotion',
      frames,
      renderDurationMs: remotionRes.renderDurationMs,
    };
    console.log(
      `[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: remotion render ${timeline.length} scenes, ${durationSeconds.toFixed(1)}s of video in ${(remotionRes.renderDurationMs / 1000).toFixed(1)}s`,
    );
  } else {
    const mixed = await mixLongAudio({
      voicePath: narration.audioPath,
      voiceDurationSeconds: narration.durationSeconds,
      tailSeconds: END_TAIL_SECONDS,
      bedTracks,
      ...(silenceWindows.length > 0 && { silenceWindows }),
      ...(resolvedSfxCues.length > 0 && { sfxCues: resolvedSfxCues }),
      workDir,
      outputPath: path.join(workDir, `mixed-${params.attemptNumber}.m4a`),
      signal: params.signal,
    });
    const chapterPaths = await renderChapterSegments({
      chapters: chapterPlans,
      workDir: path.join(workDir, 'segments'),
      profile,
      signal: params.signal,
      onChapterDone: (ci, resumed) =>
        console.log(`[video_generation] run ${params.pipelineRunId}: chapter ${ci + 1}/${params.chapters.length} ${resumed ? 'already rendered (resumed)' : 'rendered'}`),
    });
    const muxRes = await joinAndMux({
      chapterPaths,
      chapters: chapterPlans,
      profile,
      audioPath: mixed.audioPath,
      workDir,
      outputPath: videoPath,
      signal: params.signal,
    });
    frameCount = muxRes.frameCount;
    durationSeconds = await probeSeconds(videoPath);
    usedTracksForCredits = mixed.usedTracks;
    renderNotesPayload = { renderer: 'ffmpeg', frames, chapterPaths, bedChain: mixed.bedChain, bedGainDb: mixed.bedGainDb };
    mixedAudioPathForArtifact = mixed.audioPath;
    console.log(
      `[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: long-form render ${timeline.length} stills, ${durationSeconds.toFixed(1)}s of video in ${((Date.now() - renderStartedAt) / 1000).toFixed(0)}s`,
    );
  }

  const ttsEntry = resolveMediaPurpose('tts', params.voice);
  const transcriptionEntry = resolveMediaPurpose('transcription');
  const stillsPaidUsd = Number(stills.costUsd);
  const audioBeds = usedTracksForCredits.map((t) => t.label);
  const bedCredits = [...new Set([...creditLinesForBeds(usedTracksForCredits), ...creditLinesForSfx(usedSfxAssets)])];
  return {
    output: {
      videoPath,
      durationSeconds,
      aspectRatio: '16:9',
      plan: activePlan,
      videoKind: 'long',
      width: profile.width,
      height: profile.height,
      fps: profile.fps,
      frameCount,
      chapterTimings: narration.chapterTimings,
      subtitlesPath: srtPath,
      scriptWordCount,
      narrationSeconds: Number(narration.durationSeconds.toFixed(2)),
      measuredWordsPerMinute: pace,
      ...(audioBeds.length > 0 && { audioBeds }),
      ...(bedCredits.length > 0 && { bedCredits }),
      ...(flaggedStills && flaggedStills.length > 0 && { flaggedStills }),
      ...(stillCheckSummary && { stillCheck: stillCheckSummary }),
    },
    usage: {
      provider: 'openai',
      model: `${ttsEntry.model}+${transcriptionEntry.model}`,
      characterCount: narration.ttsCharacters,
      audioDurationSeconds: narration.transcriptionSeconds,
      // Every paid call was booked as it happened; this summary row carries no cost of its own.
      costUsd: '0.000000',
      metadata: {
        videoKind: 'long',
        costsBookedSeparately: true,
        captionsEnabled: false,
        captionStyle: plan.captionStyle,
        visualSource: activePlan.visualSource,
        ...(shotPlan && { shotPlan }),
        ...(stillCheckSummary && { stillCheck: stillCheckSummary }),
        aiVisualsProvider: stills.provider,
        aiVisualsModel: stills.model,
        aiVisualsStillCount,
        ...(stockClips.filter(Boolean).length > 0 && {
          stockFootageProvider: 'pexels',
          stockFootageClipCount: stockClips.filter(Boolean).length,
          stockFootageSourceIds: stockClips.filter((c): c is { sourceId: string; clipPath: string } => Boolean(c)).map((c) => c.sourceId),
        }),
        ...((stills.skippedPromptCount ?? 0) > 0 && { aiVisualsSkippedStills: stills.skippedPromptCount }),
        aiVisualsCostUsd: stillsPaidUsd.toFixed(6),
        audioLayer: plan.audioLayer,
        ttsProvider: ttsEntry.provider,
        ttsModel: ttsEntry.model,
        ttsCharacterCount: narration.ttsCharacters,
        ttsCostUsd: narration.ttsCostUsd.toFixed(6),
        measuredWordsPerMinute: pace,
        narrationCostUsd: (narration.ttsCostUsd + narration.transcriptionCostUsd).toFixed(6),
        transcriptionProvider: transcriptionEntry.provider,
        transcriptionModel: transcriptionEntry.model,
        transcriptionAudioDurationSeconds: narration.transcriptionSeconds,
        transcriptionCostUsd: narration.transcriptionCostUsd.toFixed(6),
        ffmpegCostUsd: 0,
      },
    },
    artifacts: {
      ttsAudioPath: narration.audioPath,
      transcriptJsonPath: await writeTranscript(outputDir, params.attemptNumber, narration.words, narration.durationSeconds),
      planJsonPath: await writePlan(outputDir, params.attemptNumber, plan),
      sceneMappingPath,
      stillImagePaths: stills.imagePaths,
      ...(bedTracks && { audioBedPath: bedTracks[0].filePath }),
      ffmpegArgsJsonPath: await writeRenderNotes(outputDir, params.attemptNumber, renderNotesPayload),
      srtPath,
      ...(mixedAudioPathForArtifact && { mixedAudioPath: mixedAudioPathForArtifact }),
      stubFlags: {
        media: env.MEDIA_STUB === '1',
        stockFootage: env.STOCK_FOOTAGE_STUB === '1',
        aiVisuals: env.AI_VISUALS_STUB === '1',
      },
    },
  };
}

async function writeTranscript(dir: string, attempt: number, words: unknown, audioDurationSeconds: number): Promise<string> {
  const p = path.join(dir, `${attempt}.transcript.json`);
  await fs.writeFile(p, JSON.stringify({ audioDurationSeconds, segments: words }, null, 2), 'utf-8');
  return p;
}

async function writePlan(dir: string, attempt: number, plan: ProductionPlan): Promise<string> {
  const p = path.join(dir, `${attempt}.plan.json`);
  await fs.writeFile(p, JSON.stringify(plan, null, 2), 'utf-8');
  return p;
}

// The long render is many small ffmpeg calls, so this notes the decisions instead of one command line.
async function writeRenderNotes(dir: string, attempt: number, notes: Record<string, unknown>): Promise<string> {
  const p = path.join(dir, `${attempt}.ffmpeg-args.json`);
  await fs.writeFile(p, JSON.stringify({ kind: 'long-form', ...notes }, null, 2), 'utf-8');
  return p;
}
