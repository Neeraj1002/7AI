import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { env } from '../config/env';
import { DATA_DIR } from '../config/paths';
import { renderProfileFor } from '../agents/video-generation/render-profile';
import { buildScenePromptForRequirement, type SceneStyle } from '../agents/video-generation/scene-prompts';
import { composeTextOverlay, verifyComposedOverlay } from '../agents/video-generation/text-overlay';
import { joinAndMux, probeSeconds, renderChapterSegments } from '../agents/video-generation/long-render';
import { buildKenBurnsVideo, renderShortStillOrCardSegment, type VideoGenerationResult } from '../agents/video-generation';
import {
  planMotionCardTimeline,
  renderMotionCardLayers,
  resolveCardCompositeMode,
  type EditorialCardPalette,
} from '../editorial-cards';
import { buildSceneFramingHint } from '../agents/video-generation/framing';
import { QUALITY_SPEC } from '../agents/video-generation/quality-spec';
import type { ProductionPlan } from '../agents/video-generation/plan';
import {
  type VisualRepairRecordStore,
} from '../models/repositories/visual-repair-record.repository';
import {
  boundSceneKey,
  buildOperationKey,
  UncertainSpendError,
  type BudgetLimits,
  type SpendReservationStore,
} from './spend-reservations';
import { NonTransientStageError } from './retry-with-backoff';
import { assertActualUnder, buildLongRepairChapterPlans, inspectImage, recoverRepairReceipt, saveRepairReceipt, sha256Bytes, stillDimensionsForKind,
  type PreparedRepair, type RepairReceipt } from './visual-repair';

const execFileAsync = promisify(execFile);

type Replacement = { path: string; provider: string; model: string; costUsd: number; cached: boolean; usageEventId?: string | null };
export type ExecuteRepairParams = {
  prepared: PreparedRepair;
  baselineOutput: VideoGenerationResult['output'];
  sceneStyle: SceneStyle;
  visualCardPalette?: EditorialCardPalette | null;
  replacement: (styledPrompt: string, sceneIndex: number, sceneId?: string) => Promise<Replacement>;
  guard?: () => Promise<void>;
  onReceipt?: (receipt: RepairReceipt) => Promise<void>;
  inspect?: typeof inspectImage;
  allowedAssetRoot?: string;
  // Sprint 6 Task 7: telemetry record store + brief/preset context + durable spend reservation.
  repairRecordStore?: VisualRepairRecordStore;
  briefRevision?: string;
  presetKey?: string | null;
  operationKey?: string;
  deferVerificationSettlement?: boolean;
  spendReservation?: {
    store: SpendReservationStore;
    tenantId: string;
    channelId: string;
    limits: BudgetLimits;
    repairUpperBoundUsd: number;
    verificationUpperBoundUsd: number;
  };
};

export async function executeVisualRepair(params: ExecuteRepairParams): Promise<VideoGenerationResult> {
  const { prepared } = params;
  const { receiptPath, outputDir, mapping } = prepared;
  const inspect = params.inspect ?? inspectImage;
  const baseline = prepared.receipt.baseline;
  const assetRoot = params.allowedAssetRoot ?? DATA_DIR;
  const verifyFile = async (file: string, expected: string, label: string) => {
    const resolved = await assertActualUnder(assetRoot, file);
    if (sha256Bytes(await fs.readFile(resolved)) !== expected) {
      throw new NonTransientStageError(`Visual repair baseline ${label} changed after eligibility check`);
    }
  };
  const videoKind: 'short' | 'long' = prepared.receipt.videoKind ?? (params.baselineOutput.videoKind === 'long' ? 'long' : 'short');
  const isLong = videoKind === 'long';
  const imgDims = stillDimensionsForKind(videoKind);
  await verifyFile(params.baselineOutput.videoPath, baseline.videoSha256, 'video');
  await verifyFile(path.join(outputDir, `${prepared.receipt.baselineAttempt}.scene-mapping.json`),
    baseline.mappingSha256, 'scene mapping');
  if (isLong) {
    await verifyFile(prepared.audioPath, baseline.audioSha256, 'mixed audio');
  }
  if (prepared.subtitlesPath) {
    await verifyFile(prepared.subtitlesPath, baseline.subtitlesSha256, 'subtitles');
  }
  await verifyFile(prepared.transcriptPath, baseline.transcriptSha256, 'transcript');
  for (const segment of prepared.unchangedChapters) {
    await verifyFile(segment.path, segment.sha256, 'unchanged chapter');
  }
  for (const scene of mapping.scenes) {
    const image = await assertActualUnder(assetRoot, scene.imagePath);
    if (await inspect(image, imgDims) !== scene.imageSha256) {
      throw new NonTransientStageError(`Visual repair baseline image changed after eligibility check: ${scene.sceneId}`);
    }
  }
  const defects = prepared.receipt.defects ?? [prepared.receipt.defect];
  const targetSceneIds = prepared.receipt.sceneIds ?? [prepared.receipt.sceneId];
  const targets = targetSceneIds.map((sceneId, idx) => {
    const sceneIndex = mapping.scenes.findIndex(s => s.sceneId === sceneId);
    if (sceneIndex < 0) throw new NonTransientStageError(`Repair scene disappeared from baseline mapping: ${sceneId}`);
    return { sceneId, sceneIndex, baselineScene: mapping.scenes[sceneIndex], defect: defects[idx] ?? prepared.receipt.defect };
  });
  const oldPlan = params.baselineOutput.plan;
  if (!oldPlan || (isLong && !oldPlan.longScenes) || (!isLong && !oldPlan.stillScenePrompts?.length)) {
    throw new NonTransientStageError('Repair baseline plan is absent');
  }
  const targetByIndex = new Map(targets.map(t => [t.sceneIndex, t]));
  const repairPromptFor = (basePrompt: string, sceneIndex: number, defect: typeof defects[number]) => {
    const requirement = oldPlan.sceneRequirements?.[sceneIndex];
    const resolvedTextMode = requirement?.textMode ?? 'none';
    const preserveExact =
      resolvedTextMode === 'generated' && requirement?.exactText.length
        ? ` Preserve exact required text: ${requirement.exactText.map((t) => `"${t.text}"`).join(', ')}.`
        : '';
    return `${basePrompt}\nContinuity repair for this scene only: ${defect.requiredVisualConstraints.join('; ')}. ${defect.reason}.${preserveExact}`;
  };
  let plan: ProductionPlan;
  if (isLong) {
    const newScenes = oldPlan.longScenes!.map((s, i) => {
      const t = targetByIndex.get(i);
      return t ? { ...s, prompt: repairPromptFor(s.prompt, i, t.defect) } : s;
    });
    plan = { ...oldPlan, longScenes: newScenes, stillScenePrompts: newScenes.map(s => s.prompt) };
  } else {
    const newPrompts = oldPlan.stillScenePrompts!.map((p, i) => {
      const t = targetByIndex.get(i);
      return t ? repairPromptFor(p, i, t.defect) : p;
    });
    const newShortScenes = oldPlan.shortScenes?.map((s, i) => {
      const t = targetByIndex.get(i);
      return t && s.prompt ? { ...s, prompt: newPrompts[i] } : s;
    });
    plan = {
      ...oldPlan,
      stillScenePrompts: newPrompts,
      ...(newShortScenes && { shortScenes: newShortScenes }),
    };
  }
  const styledByIndex = new Map(targets.map(t => {
    const rawPrompt = isLong ? plan.longScenes![t.sceneIndex].prompt : plan.stillScenePrompts![t.sceneIndex];
    return [t.sceneIndex, buildScenePromptForRequirement(rawPrompt, params.sceneStyle, oldPlan.sceneRequirements?.[t.sceneIndex])];
  }));
  const recordStore = params.repairRecordStore;
  let receipt = await recoverRepairReceipt(receiptPath, prepared.receipt);
  if (receipt.status === 'intent') {
    await params.guard?.();
    const sr = params.spendReservation;
    const approvedInputRevision = params.briefRevision ?? prepared.receipt.baseline.factualFingerprint;
    const opKeys = targets.map((t, idx) =>
      idx === 0 && params.operationKey
        ? params.operationKey
        : buildOperationKey({
            runId: prepared.receipt.runId,
            approvedInputRevision,
            operationKind: 'targeted_repair',
            sceneKey: boundSceneKey(t.sceneId) ?? t.sceneId,
            authorizedAttempt: prepared.receipt.repairAttempt,
          }),
    );
    const verifySceneKey = boundSceneKey(
      targetSceneIds.length === 1 ? targetSceneIds[0] : `batch_${targetSceneIds.join('_')}`,
    ) ?? 'batch';
    const verifyOperationKey = buildOperationKey({
      runId: prepared.receipt.runId,
      approvedInputRevision,
      operationKind: 'repair_verification',
      sceneKey: verifySceneKey,
      authorizedAttempt: prepared.receipt.repairAttempt,
    });
    if (sr) {
      // Reserve all N still_repair operations and 1 repair_verification together before buying any.
      const res = await sr.store.reserveAtomic(
        [
          ...targets.map((t, idx) => ({
            operationKey: opKeys[idx],
            tenantId: sr.tenantId,
            channelId: sr.channelId,
            pipelineRunId: prepared.receipt.runId,
            approvedInputRevision,
            operationKind: 'targeted_repair' as const,
            sceneKey: boundSceneKey(t.sceneId) ?? t.sceneId,
            authorizedAttempt: prepared.receipt.repairAttempt,
            reservedUsd: sr.repairUpperBoundUsd,
          })),
          {
            operationKey: verifyOperationKey,
            tenantId: sr.tenantId,
            channelId: sr.channelId,
            pipelineRunId: prepared.receipt.runId,
            approvedInputRevision,
            operationKind: 'repair_verification' as const,
            sceneKey: verifySceneKey,
            authorizedAttempt: prepared.receipt.repairAttempt,
            reservedUsd: sr.verificationUpperBoundUsd,
          },
        ],
        { ...sr.limits, isRetryOrRepair: true },
      );
      if (!res.ok) {
        if (res.kind === 'uncertain' || res.kind === 'already_dispatched') {
          throw new UncertainSpendError(opKeys[0], res.reason);
        }
        throw new NonTransientStageError(`Visual repair stopped: ${res.reason}`);
      }
    }
    await saveRepairReceipt(receiptPath, receipt);
    await params.onReceipt?.(receipt);
    const savedReplacements: NonNullable<RepairReceipt['replacements']> = [];
    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      const opKey = opKeys[idx];
      const requirement = oldPlan.sceneRequirements?.[t.sceneIndex];
      const resolvedTextMode = requirement?.textMode ?? 'none';
      const styledPrompt = styledByIndex.get(t.sceneIndex)!;
      if (sr) await sr.store.markDispatched(opKey);
      await recordStore?.recordDispatch({
        pipelineRunId: prepared.receipt.runId,
        briefRevision: approvedInputRevision,
        presetKey: params.presetKey ?? null,
        sceneId: t.sceneId,
        defectCategory: t.defect.kind,
        repairReason: t.defect.reason,
        operationKey: opKey,
        operationKind: 'targeted_repair',
        originalCutSha256: prepared.receipt.originalVideoSha256 ?? baseline.videoSha256,
        resolvedTextMode,
        outcome: 'pending',
        estimatedUsd: sr?.repairUpperBoundUsd ?? null,
        reservedUsd: sr?.repairUpperBoundUsd ?? null,
        actualCostUsd: null,
      });
      if (idx === 0) {
        await recordStore?.recordDispatch({
          pipelineRunId: prepared.receipt.runId,
          briefRevision: approvedInputRevision,
          presetKey: params.presetKey ?? null,
          sceneId: verifySceneKey,
          defectCategory: t.defect.kind,
          repairReason: `Verification for ${targets.map(x => x.defect.reason).join('; ').slice(0, 200)}`,
          operationKey: verifyOperationKey,
          operationKind: 'repair_verification',
          originalCutSha256: prepared.receipt.originalVideoSha256 ?? baseline.videoSha256,
          parentOperationKey: opKey,
          resolvedTextMode,
          outcome: 'pending',
          estimatedUsd: sr?.verificationUpperBoundUsd ?? null,
          reservedUsd: sr?.verificationUpperBoundUsd ?? null,
          actualCostUsd: null,
        });
      }
      let made: Replacement;
      try {
        made = await params.replacement(styledPrompt, t.sceneIndex, t.sceneId);
      } catch (error) {
        const isUncertain = error instanceof UncertainSpendError;
        if (sr) {
          if (isUncertain) await sr.store.markUncertain(opKey, error.message);
          else await sr.store.release(opKey, error instanceof Error ? error.message : String(error));
          for (let rem = idx + 1; rem < opKeys.length; rem += 1) {
            await sr.store.release(opKeys[rem], 'Earlier replacement failed');
          }
          await sr.store.release(verifyOperationKey, 'Replacement failed before verification');
        }
        await recordStore?.settleOutcome({
          pipelineRunId: prepared.receipt.runId,
          operationKey: opKey,
          outcome: isUncertain ? 'uncertain' : 'failed',
          actualCostUsd: null,
        });
        throw error;
      }
      const actualCostUsd = made.cached ? 0 : made.costUsd;
      if (sr) {
        await sr.store.settle(opKey, {
          actualUsd: actualCostUsd,
          usageEventId: made.usageEventId ?? null,
          provider: made.provider,
          model: made.model,
        });
      }
      await recordStore?.settleOutcome({
        pipelineRunId: prepared.receipt.runId,
        operationKey: opKey,
        outcome: 'repaired',
        actualCostUsd,
        usageEventId: made.usageEventId ?? null,
        provider: made.provider,
        model: made.model,
      });
      const rawReplacementPath = await assertActualUnder(params.allowedAssetRoot ?? DATA_DIR, made.path);
      await inspect(rawReplacementPath, imgDims);
      let replacementPath = rawReplacementPath;
      if (resolvedTextMode === 'overlay' && requirement?.exactText.length) {
        const composedPath = path.join(outputDir, 'work', 'overlays', `repair-${receipt.repairAttempt}-scene-${t.sceneIndex}.png`);
        const composed = await composeTextOverlay({
          inputImagePath: rawReplacementPath,
          outputImagePath: composedPath,
          requirement,
          format: videoKind,
          captionsEnabled: !isLong && Boolean(prepared.subtitlesPath),
        });
        const verified = await verifyComposedOverlay({
          composedImagePath: composed.outputPath,
          expectedWidth: composed.width,
          expectedHeight: composed.height,
          requirement,
          format: videoKind,
          captionsEnabled: !isLong && Boolean(prepared.subtitlesPath),
          placements: composed.placements,
        });
        if (!verified.ok) {
          throw new NonTransientStageError(`Repair overlay verification failed: ${verified.reason ?? 'unknown'}`);
        }
        replacementPath = composed.outputPath;
      }
      const replacementSha = await inspect(replacementPath, imgDims);
      if (replacementSha === t.baselineScene.imageSha256) throw new NonTransientStageError('Repair replacement is identical to the rejected baseline scene');
      savedReplacements.push({ sceneId: t.sceneId, path: replacementPath, sha256: replacementSha, provider: made.provider, costUsd: actualCostUsd });
    }
    if (sr && !params.deferVerificationSettlement) {
      // Release verification reservation if no separate verification call is run in this stage.
      await sr.store.release(verifyOperationKey, 'Verification handled in subsequent review stage');
    }
    receipt = {
      ...receipt,
      status: 'replacement-ready',
      replacement: {
        path: savedReplacements[0].path,
        sha256: savedReplacements[0].sha256,
        provider: savedReplacements[0].provider,
        costUsd: savedReplacements.reduce((sum, r) => sum + r.costUsd, 0),
      },
      ...(savedReplacements.length > 1 || !isLong ? { replacements: savedReplacements } : {}),
    };
    await saveRepairReceipt(receiptPath, receipt);
    await params.onReceipt?.(receipt);
  }
  const replacementsList = receipt.replacements ?? (receipt.replacement ? [{ sceneId: receipt.sceneId, ...receipt.replacement }] : []);
  if (replacementsList.length !== targets.length) throw new NonTransientStageError('Repair receipt is missing replacement assets');
  const replacementBySceneId = new Map(replacementsList.map(r => [r.sceneId, r]));
  for (const r of replacementsList) {
    const rPath = await assertActualUnder(params.allowedAssetRoot ?? DATA_DIR, r.path);
    if (await inspect(rPath, imgDims) !== r.sha256) {
      throw new NonTransientStageError('Repair replacement was changed or corrupted after checkpoint');
    }
  }
  await params.guard?.();
  const profile = renderProfileFor(videoKind);
  const repairedMapping = {
    ...mapping,
    scenes: mapping.scenes.map((scene, i) => {
      const rep = replacementBySceneId.get(scene.sceneId);
      if (!rep) return scene;
      const rawPrompt = isLong ? plan.longScenes![i].prompt : plan.stillScenePrompts![i];
      return {
        ...scene,
        imagePath: rep.path,
        imageSha256: rep.sha256,
        sourceSceneId: scene.sceneId,
        substituted: false,
        promptSha256: sha256Bytes(rawPrompt),
        styledPromptSha256: sha256Bytes(styledByIndex.get(i)!),
      };
    }),
  };
  const videoPath = path.join(outputDir, `${receipt.repairAttempt}.mp4`);
  const parsedTranscript = await fs.readFile(prepared.transcriptPath, 'utf8')
    .then((t) => JSON.parse(t) as { segments?: Array<{ text: string; startMs: number; endMs: number }> })
    .catch(() => ({ segments: [] }));
  const transcriptWords = parsedTranscript.segments ?? [];
  let frameCount: number;
  if (isLong) {
    // Task 3's chapter signature includes content SHA-256, so only the selected
    // chapter(s) are rebuilt; existing unaffected chapter segments retain identity.
    const chapters = buildLongRepairChapterPlans({ mapping: repairedMapping, plan });
    if (plan.editorialCards?.some(Boolean)) {
      const animDir = path.join(outputDir, 'work', 'animated-cards');
      for (const ch of chapters) {
        for (const sc of ch.scenes) {
          const card = plan.editorialCards[sc.sceneIndex];
          if (!card) continue;
          const mapped = repairedMapping.scenes[sc.sceneIndex];
          const durSec = mapped ? Math.max(0.5, mapped.endSec - mapped.startSec) : sc.frames / profile.fps;
          const sceneWords = mapped
            ? transcriptWords
                .filter((w) => w.startMs / 1000 >= mapped.startSec - 0.05 && w.startMs / 1000 < mapped.endSec)
                .map((w) => ({
                  text: w.text,
                  startMs: Math.max(0, Math.round(w.startMs - mapped.startSec * 1000)),
                  endMs: Math.max(0, Math.round(w.endMs - mapped.startSec * 1000)),
                }))
            : [];
          const compositeMode = resolveCardCompositeMode(card);
          const layers = await renderMotionCardLayers({
            card,
            format: 'long',
            compositeMode,
            palette: params.visualCardPalette ?? undefined,
            cacheDir: animDir,
          });
          const timelinePlan = planMotionCardTimeline({
            card,
            durationSec: durSec,
            sceneStartSec: 0,
            wordTimestamps: sceneWords,
          });
          sc.motionLayers = { layers, timeline: timelinePlan };
        }
      }
    }
    const chapterPaths = await renderChapterSegments({ chapters,
      workDir: path.join(outputDir, 'work', 'segments'), profile });
    for (const segment of prepared.unchangedChapters) {
      await verifyFile(segment.path, segment.sha256, 'unchanged chapter');
    }
    const joined = await joinAndMux({ chapterPaths, chapters, profile, audioPath: prepared.audioPath,
      workDir: path.join(outputDir, 'work'), outputPath: videoPath });
    if (joined.frameCount !== mapping.scenes[mapping.scenes.length - 1].frameEndExclusive) {
      throw new NonTransientStageError('Repair changed total frame count');
    }
    frameCount = joined.frameCount;
  } else {
    const stillsVideoPath = path.join(outputDir, `${receipt.repairAttempt}-stills.mp4`);
    if (plan.editorialCards?.some(Boolean)) {
      const animCacheDir = path.join(outputDir, 'animated-cards');
      const segPaths: string[] = [];
      for (let i = 0; i < repairedMapping.scenes.length; i += 1) {
        const scene = repairedMapping.scenes[i];
        const segPath = path.join(outputDir, `${receipt.repairAttempt}-repair-seg-${i}.mp4`);
        const tempStillVideoPath = path.join(outputDir, `${receipt.repairAttempt}-repair-base-${i}.mp4`);
        const durSec = Math.max(0.1, scene.endSec - scene.startSec);
        const frames = Math.max(1, scene.frameEndExclusive - scene.frameStart);
        await renderShortStillOrCardSegment({
          imagePath: scene.imagePath,
          segPath,
          tempStillVideoPath,
          animCacheDir,
          durSec,
          frames,
          framingHint: buildSceneFramingHint({
            sceneMeaning: plan.sceneMeanings?.scenes[i],
            sceneRequirement: plan.sceneRequirements?.[i],
            editorialCard: plan.editorialCards?.[i],
          }),
          focalBox: plan.focalBoxes?.[i] ?? undefined,
          card: plan.editorialCards?.[i],
          cardPalette: params.visualCardPalette,
          captionsEnabled: Boolean(prepared.subtitlesPath),
          windowStartMs: Math.round(scene.startSec * 1000),
          windowEndMs: Math.round(scene.endSec * 1000),
          timedWords: transcriptWords,
        });
        segPaths.push(segPath);
      }
      const listPath = `${stillsVideoPath}.concat.txt`;
      await fs.writeFile(listPath, segPaths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n'), 'utf-8');
      await execFileAsync(env.FFMPEG_PATH, ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', stillsVideoPath]);
      await fs.unlink(listPath).catch(() => undefined);
      await Promise.all(segPaths.map((p) => fs.unlink(p).catch(() => undefined)));
    } else {
      await buildKenBurnsVideo({
        stills: repairedMapping.scenes.map((scene, i) => ({
          imagePath: scene.imagePath,
          durationSeconds: Math.max(0.1, scene.endSec - scene.startSec),
          framingHint: buildSceneFramingHint({
            sceneMeaning: plan.sceneMeanings?.scenes[i],
            sceneRequirement: plan.sceneRequirements?.[i],
            editorialCard: plan.editorialCards?.[i],
          }),
          ...(plan.focalBoxes?.[i] && { focalBox: plan.focalBoxes[i]! }),
        })),
        outputPath: stillsVideoPath,
      });
    }
    const savedArgs = prepared.ffmpegArgsPath
      ? await fs.readFile(prepared.ffmpegArgsPath, 'utf8').then(t => JSON.parse(t) as { filterGraphs?: { video?: string } }).catch(() => undefined)
      : undefined;
    const videoFilter = savedArgs?.filterGraphs?.video && !savedArgs.filterGraphs.video.includes('[2:v]')
      ? savedArgs.filterGraphs.video
      : `[0:v]scale=${profile.width}:${profile.height}:force_original_aspect_ratio=increase,crop=${profile.width}:${profile.height},fps=${profile.fps}[outv]`;
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-i', stillsVideoPath,
      '-i', params.baselineOutput.videoPath,
      '-filter_complex', videoFilter,
      '-map', '[outv]',
      '-map', '1:a',
      '-c:v', 'libx264',
      '-preset', QUALITY_SPEC.video.preset,
      '-crf', String(QUALITY_SPEC.video.crf),
      '-profile:v', 'high',
      '-pix_fmt', QUALITY_SPEC.video.pixFmt,
      '-r', String(profile.fps),
      '-fps_mode', 'cfr',
      '-movflags', '+faststart',
      '-c:a', 'copy',
      '-shortest',
      videoPath,
    ], { cwd: outputDir });
    frameCount = mapping.scenes[mapping.scenes.length - 1].frameEndExclusive;
  }
  const durationSeconds = await probeSeconds(videoPath);
  const mappingPath = path.join(outputDir, `${receipt.repairAttempt}.scene-mapping.json`);
  const planPath = path.join(outputDir, `${receipt.repairAttempt}.plan.json`);
  await fs.writeFile(mappingPath, JSON.stringify(repairedMapping, null, 2));
  await fs.writeFile(planPath, JSON.stringify(plan, null, 2));
  receipt = { ...receipt, status: 'rendered', videoSha256: sha256Bytes(await fs.readFile(videoPath)) };
  await saveRepairReceipt(receiptPath, receipt);
  await params.onReceipt?.(receipt);
  const subtitlesPath = prepared.subtitlesPath;
  const totalCostUsd = replacementsList.reduce((sum, r) => sum + r.costUsd, 0);
  return {
    output: { ...params.baselineOutput, videoPath, durationSeconds, frameCount, plan, ...(subtitlesPath && { subtitlesPath }) },
    usage: { provider: 'reuse', model: 'visual-repair', characterCount: 0, audioDurationSeconds: 0,
      costUsd: '0.000000', metadata: { captionsEnabled: !isLong && Boolean(subtitlesPath), captionStyle: plan.captionStyle,
        visualSource: plan.visualSource, aiVisualsProvider: replacementsList[0].provider,
        aiVisualsModel: 'visual-repair', aiVisualsStillCount: replacementsList.length,
        aiVisualsCostUsd: totalCostUsd.toFixed(6), videoKind, costsBookedSeparately: true,
        audioLayer: plan.audioLayer, ttsProvider: 'reuse', ttsModel: 'reuse',
        ttsCharacterCount: 0, ttsCostUsd: '0.000000', transcriptionProvider: 'reuse',
        transcriptionModel: 'reuse', transcriptionAudioDurationSeconds: 0,
        transcriptionCostUsd: '0.000000', ffmpegCostUsd: 0 } },
    artifacts: { ttsAudioPath: path.join(outputDir, 'work', `narration-${receipt.baselineAttempt}.mp3`),
      transcriptJsonPath: prepared.transcriptPath, planJsonPath: planPath,
      sceneMappingPath: mappingPath, stillImagePaths: repairedMapping.scenes.map(s => s.imagePath),
      ffmpegArgsJsonPath: path.join(outputDir, `${receipt.baselineAttempt}.ffmpeg-args.json`),
      ...(isLong ? { srtPath: subtitlesPath, mixedAudioPath: prepared.audioPath } : (subtitlesPath ? { captionsPath: subtitlesPath } : {})),
      stubFlags: { media: env.MEDIA_STUB === '1', stockFootage: env.STOCK_FOOTAGE_STUB === '1',
        aiVisuals: env.AI_VISUALS_STUB === '1' } },
  };
}
