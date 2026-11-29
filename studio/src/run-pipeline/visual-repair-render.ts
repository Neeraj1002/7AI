import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env';
import { DATA_DIR } from '../config/paths';
import { renderProfileFor } from '../agents/video-generation/render-profile';
import { buildScenePromptForRequirement, type SceneStyle } from '../agents/video-generation/scene-prompts';
import { composeTextOverlay, verifyComposedOverlay } from '../agents/video-generation/text-overlay';
import { joinAndMux, probeSeconds, renderChapterSegments, type ChapterSegmentPlan } from '../agents/video-generation/long-render';
import type { ProductionPlan } from '../agents/video-generation/plan';
import type { VideoGenerationResult } from '../agents/video-generation';
import {
  type VisualRepairRecordStore,
} from '../models/repositories/visual-repair-record.repository';
import {
  buildOperationKey,
  UncertainSpendError,
  type BudgetLimits,
  type SpendReservationStore,
} from './spend-reservations';
import { NonTransientStageError } from './retry-with-backoff';
import { assertActualUnder, inspectImage, recoverRepairReceipt, saveRepairReceipt, sha256Bytes,
  type PreparedRepair, type RepairReceipt } from './visual-repair';

type Replacement = { path: string; provider: string; model: string; costUsd: number; cached: boolean; usageEventId?: string | null };
export type ExecuteRepairParams = {
  prepared: PreparedRepair;
  baselineOutput: VideoGenerationResult['output'];
  sceneStyle: SceneStyle;
  replacement: (styledPrompt: string, sceneIndex: number) => Promise<Replacement>;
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
  await verifyFile(params.baselineOutput.videoPath, baseline.videoSha256, 'video');
  await verifyFile(path.join(outputDir, `${prepared.receipt.baselineAttempt}.scene-mapping.json`),
    baseline.mappingSha256, 'scene mapping');
  await verifyFile(prepared.audioPath, baseline.audioSha256, 'mixed audio');
  await verifyFile(prepared.subtitlesPath, baseline.subtitlesSha256, 'subtitles');
  await verifyFile(prepared.transcriptPath, baseline.transcriptSha256, 'transcript');
  for (const segment of prepared.unchangedChapters) {
    await verifyFile(segment.path, segment.sha256, 'unchanged chapter');
  }
  for (const scene of mapping.scenes) {
    const image = await assertActualUnder(assetRoot, scene.imagePath);
    if (await inspect(image, { width: 1536, height: 1024 }) !== scene.imageSha256) {
      throw new NonTransientStageError(`Visual repair baseline image changed after eligibility check: ${scene.sceneId}`);
    }
  }
  const sceneIndex = mapping.scenes.findIndex(s => s.sceneId === prepared.receipt.sceneId);
  if (sceneIndex < 0) throw new NonTransientStageError('Repair scene disappeared from baseline mapping');
  const baselineScene = mapping.scenes[sceneIndex];
  const oldPlan = params.baselineOutput.plan;
  if (!oldPlan?.longScenes) throw new NonTransientStageError('Repair baseline plan is absent');
  const oldScenes = oldPlan.longScenes;
  const requirement = oldPlan.sceneRequirements?.[sceneIndex];
  const resolvedTextMode = requirement?.textMode ?? 'none';
  const preserveExact =
    resolvedTextMode === 'generated' && requirement?.exactText.length
      ? ` Preserve exact required text: ${requirement.exactText.map((t) => `"${t.text}"`).join(', ')}.`
      : '';
  const newScenes = oldScenes.map((s, i) => i === sceneIndex
      ? { ...s, prompt: `${s.prompt}\nContinuity repair for this scene only: ${prepared.receipt.defect.requiredVisualConstraints.join('; ')}. ${prepared.receipt.defect.reason}.${preserveExact}` }
      : s);
  const plan: ProductionPlan = { ...oldPlan, longScenes: newScenes,
    stillScenePrompts: newScenes.map(s => s.prompt) };
  const styledPrompt = buildScenePromptForRequirement(plan.longScenes![sceneIndex].prompt, params.sceneStyle, requirement);
  const operationKey =
    params.operationKey ??
    buildOperationKey({
      runId: prepared.receipt.runId,
      approvedInputRevision: params.briefRevision ?? prepared.receipt.baseline.factualFingerprint,
      operationKind: 'targeted_repair',
      sceneKey: prepared.receipt.sceneId,
      authorizedAttempt: prepared.receipt.repairAttempt,
    });
  const recordStore = params.repairRecordStore;
  let receipt = await recoverRepairReceipt(receiptPath, prepared.receipt);
  if (receipt.status === 'intent') {
    await params.guard?.();
    const sr = params.spendReservation;
    const verifyOperationKey = buildOperationKey({
      runId: prepared.receipt.runId,
      approvedInputRevision: params.briefRevision ?? prepared.receipt.baseline.factualFingerprint,
      operationKind: 'repair_verification',
      sceneKey: prepared.receipt.sceneId,
      authorizedAttempt: prepared.receipt.repairAttempt,
    });
    if (sr) {
      // Reserve replacement and verification together before buying either.
      const res = await sr.store.reserveAtomic(
        [
          {
            operationKey,
            tenantId: sr.tenantId,
            channelId: sr.channelId,
            pipelineRunId: prepared.receipt.runId,
            approvedInputRevision: params.briefRevision ?? prepared.receipt.baseline.factualFingerprint,
            operationKind: 'targeted_repair',
            sceneKey: prepared.receipt.sceneId,
            authorizedAttempt: prepared.receipt.repairAttempt,
            reservedUsd: sr.repairUpperBoundUsd,
          },
          {
            operationKey: verifyOperationKey,
            tenantId: sr.tenantId,
            channelId: sr.channelId,
            pipelineRunId: prepared.receipt.runId,
            approvedInputRevision: params.briefRevision ?? prepared.receipt.baseline.factualFingerprint,
            operationKind: 'repair_verification',
            sceneKey: prepared.receipt.sceneId,
            authorizedAttempt: prepared.receipt.repairAttempt,
            reservedUsd: sr.verificationUpperBoundUsd,
          },
        ],
        { ...sr.limits, isRetryOrRepair: true },
      );
      if (!res.ok) {
        if (res.kind === 'uncertain' || res.kind === 'already_dispatched') {
          throw new UncertainSpendError(operationKey, res.reason);
        }
        throw new NonTransientStageError(`Visual repair stopped: ${res.reason}`);
      }
      await sr.store.markDispatched(operationKey);
    }
    await saveRepairReceipt(receiptPath, receipt);
    await params.onReceipt?.(receipt);
    await recordStore?.recordDispatch({
      pipelineRunId: prepared.receipt.runId,
      briefRevision: params.briefRevision ?? prepared.receipt.baseline.factualFingerprint,
      presetKey: params.presetKey ?? null,
      sceneId: prepared.receipt.sceneId,
      defectCategory: prepared.receipt.defect.kind,
      repairReason: prepared.receipt.defect.reason,
      operationKey,
      operationKind: 'targeted_repair',
      originalCutSha256: prepared.receipt.originalVideoSha256 ?? baseline.videoSha256,
      resolvedTextMode,
      outcome: 'pending',
      estimatedUsd: sr?.repairUpperBoundUsd ?? null,
      reservedUsd: sr?.repairUpperBoundUsd ?? null,
      actualCostUsd: null,
    });
    await recordStore?.recordDispatch({
      pipelineRunId: prepared.receipt.runId,
      briefRevision: params.briefRevision ?? prepared.receipt.baseline.factualFingerprint,
      presetKey: params.presetKey ?? null,
      sceneId: prepared.receipt.sceneId,
      defectCategory: prepared.receipt.defect.kind,
      repairReason: `Verification for ${prepared.receipt.defect.reason}`,
      operationKey: verifyOperationKey,
      operationKind: 'repair_verification',
      originalCutSha256: prepared.receipt.originalVideoSha256 ?? baseline.videoSha256,
      parentOperationKey: operationKey,
      resolvedTextMode,
      outcome: 'pending',
      estimatedUsd: sr?.verificationUpperBoundUsd ?? null,
      reservedUsd: sr?.verificationUpperBoundUsd ?? null,
      actualCostUsd: null,
    });
    let made: Replacement;
    try {
      made = await params.replacement(styledPrompt, sceneIndex);
    } catch (error) {
      const isUncertain = error instanceof UncertainSpendError;
      if (sr) {
        if (isUncertain) await sr.store.markUncertain(operationKey, error.message);
        else await sr.store.release(operationKey, error instanceof Error ? error.message : String(error));
        await sr.store.release(verifyOperationKey, 'Replacement failed before verification');
      }
      await recordStore?.settleOutcome({
        pipelineRunId: prepared.receipt.runId,
        operationKey,
        outcome: isUncertain ? 'uncertain' : 'failed',
        actualCostUsd: null,
      });
      throw error;
    }
    const actualCostUsd = made.cached ? 0 : made.costUsd;
    if (sr) {
      await sr.store.settle(operationKey, {
        actualUsd: actualCostUsd,
        usageEventId: made.usageEventId ?? null,
        provider: made.provider,
        model: made.model,
      });
      if (!params.deferVerificationSettlement) {
        // Release verification reservation if no separate verification call is run in this stage.
        await sr.store.release(verifyOperationKey, 'Verification handled in subsequent review stage');
      }
    }
    await recordStore?.settleOutcome({
      pipelineRunId: prepared.receipt.runId,
      operationKey,
      outcome: 'repaired',
      actualCostUsd,
      usageEventId: made.usageEventId ?? null,
      provider: made.provider,
      model: made.model,
    });
    const rawReplacementPath = await assertActualUnder(params.allowedAssetRoot ?? DATA_DIR, made.path);
    await inspect(rawReplacementPath, { width: 1536, height: 1024 });
    let replacementPath = rawReplacementPath;
    if (resolvedTextMode === 'overlay' && requirement?.exactText.length) {
      const composedPath = path.join(outputDir, 'work', 'overlays', `repair-${receipt.repairAttempt}-scene-${sceneIndex}.png`);
      const composed = await composeTextOverlay({
        inputImagePath: rawReplacementPath,
        outputImagePath: composedPath,
        requirement,
        format: 'long',
        captionsEnabled: false,
      });
      const verified = await verifyComposedOverlay({
        composedImagePath: composed.outputPath,
        expectedWidth: composed.width,
        expectedHeight: composed.height,
        requirement,
        format: 'long',
        captionsEnabled: false,
        placements: composed.placements,
      });
      if (!verified.ok) {
        throw new NonTransientStageError(`Repair overlay verification failed: ${verified.reason ?? 'unknown'}`);
      }
      replacementPath = composed.outputPath;
    }
    const replacementSha = await inspect(replacementPath, { width: 1536, height: 1024 });
    if (replacementSha === baselineScene.imageSha256) throw new NonTransientStageError('Repair replacement is identical to the rejected baseline scene');
    receipt = { ...receipt, status: 'replacement-ready',
      replacement: { path: replacementPath, sha256: replacementSha, provider: made.provider,
        costUsd: actualCostUsd } };
    await saveRepairReceipt(receiptPath, receipt);
    await params.onReceipt?.(receipt);
  }
  const replacement = receipt.replacement;
  if (!replacement) throw new NonTransientStageError('Repair receipt has no replacement asset');
  const replacementPath = await assertActualUnder(params.allowedAssetRoot ?? DATA_DIR, replacement.path);
  if (await inspect(replacementPath, { width: 1536, height: 1024 }) !== replacement.sha256) {
    throw new NonTransientStageError('Repair replacement was changed or corrupted after checkpoint');
  }
  await params.guard?.();
  // Task 3's chapter signature includes content SHA-256, so only the selected
  // chapter is rebuilt; existing unaffected chapter segments retain identity.
  const profile = renderProfileFor('long');
  const repairedMapping = { ...mapping, scenes: mapping.scenes.map((scene, i) => i === sceneIndex
    ? { ...scene, imagePath: replacementPath, imageSha256: replacement.sha256,
      sourceSceneId: scene.sceneId, substituted: false,
      promptSha256: sha256Bytes(plan.longScenes![i].prompt), styledPromptSha256: sha256Bytes(styledPrompt) }
    : scene) };
  const chapters = [...new Set(mapping.scenes.map(s => s.chapterIndex))].map(chapterIndex => ({
    chapterIndex,
    scenes: repairedMapping.scenes.flatMap((scene, i) => scene.chapterIndex === chapterIndex
      ? [{ sceneIndex: i, imagePath: scene.imagePath, imageSha256: scene.imageSha256,
        frames: scene.frameEndExclusive - scene.frameStart }]
      : []),
  })) satisfies ChapterSegmentPlan[];
  const chapterPaths = await renderChapterSegments({ chapters,
    workDir: path.join(outputDir, 'work', 'segments'), profile });
  for (const segment of prepared.unchangedChapters) {
    await verifyFile(segment.path, segment.sha256, 'unchanged chapter');
  }
  const videoPath = path.join(outputDir, `${receipt.repairAttempt}.mp4`);
  const { frameCount } = await joinAndMux({ chapterPaths, audioPath: prepared.audioPath,
    workDir: path.join(outputDir, 'work'), outputPath: videoPath });
  if (frameCount !== mapping.scenes[mapping.scenes.length - 1].frameEndExclusive) {
    throw new NonTransientStageError('Repair changed total frame count');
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
  return {
    output: { ...params.baselineOutput, videoPath, durationSeconds, frameCount, plan, subtitlesPath },
    usage: { provider: 'reuse', model: 'visual-repair', characterCount: 0, audioDurationSeconds: 0,
      costUsd: '0.000000', metadata: { captionsEnabled: false, captionStyle: plan.captionStyle,
        visualSource: 'ai-stills', aiVisualsProvider: replacement.provider,
        aiVisualsModel: 'visual-repair', aiVisualsStillCount: 1,
        aiVisualsCostUsd: replacement.costUsd.toFixed(6), videoKind: 'long', costsBookedSeparately: true,
        audioLayer: plan.audioLayer, ttsProvider: 'reuse', ttsModel: 'reuse',
        ttsCharacterCount: 0, ttsCostUsd: '0.000000', transcriptionProvider: 'reuse',
        transcriptionModel: 'reuse', transcriptionAudioDurationSeconds: 0,
        transcriptionCostUsd: '0.000000', ffmpegCostUsd: 0 } },
    artifacts: { ttsAudioPath: path.join(outputDir, 'work', `narration-${receipt.baselineAttempt}.mp3`),
      transcriptJsonPath: prepared.transcriptPath, planJsonPath: planPath,
      sceneMappingPath: mappingPath, stillImagePaths: repairedMapping.scenes.map(s => s.imagePath),
      ffmpegArgsJsonPath: path.join(outputDir, `${receipt.baselineAttempt}.ffmpeg-args.json`),
      srtPath: subtitlesPath, mixedAudioPath: prepared.audioPath,
      stubFlags: { media: env.MEDIA_STUB === '1', stockFootage: env.STOCK_FOOTAGE_STUB === '1',
        aiVisuals: env.AI_VISUALS_STUB === '1' } },
  };
}
