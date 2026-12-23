import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../models/prisma-client';
import { env } from '../config/env';
import { DATA_DIR } from '../config/paths';
import { resolveCommit } from '../api/system-info';
import { findChannelById } from '../models/repositories/channel.repository';
import { findPipelineRunById, updatePipelineRun, CANCELLED_BY_USER } from '../models/repositories/pipeline-run.repository';
import {
  completeStage,
  createSkippedStageAttempt,
  createStageAttempt,
  failStage,
  findLatestAttempt,
  findLatestCompletedAttempt,
  patchStageOutput,
  recordStageProgress,
} from '../models/repositories/pipeline-stage.repository';
import { insertReviewLog, listReviewLogsForRun, updateReviewLogRationale } from '../models/repositories/review-log.repository';
import { insertUsageEvent } from '../models/repositories/usage-event.repository';
import { getObjectText, isR2Configured, uploadToR2 } from '../storage/r2-client';
import { resolveAiVisualsPurpose } from '../ai-visuals';
import { sharedStillsCacheDir } from '../ai-visuals/cache';
import { pickAudioBedTracks, type MoodTag } from '../audio-bed';
import { resolveCardCompositeMode, type EditorialCardSpec } from '../editorial-cards';
import {
  DetailLoupeSpecSchema,
  MotionDiagramSpecSchema,
  resolveStudioVisualSkin,
  summarizeMotionDiagram,
  validateDetailLoupeLayout,
  validateMotionDiagramWithFallback,
  type DetailLoupeSpec,
  type MotionDiagramLayoutAdjustment,
  type MotionDiagramSpec,
  type VisualSkinKey,
} from '../motion-diagrams';
import { resolveBriefParts } from '../intake/brief-sections';
import { extractUrlsFromText } from './brief-preflight';
import { checkBudget, describeBudgetRefusal } from './budget-gate';
import {
  getRunAbortSignal,
  isCancellationRequested,
  RunCancelledError,
  throwIfCancelled,
} from './cancellation-registry';
import { RETRY_ALLOWANCE_FACTOR } from './cost-estimate';
import { makeLlmRetryGuard } from './llm-retry-guard';
import { parseBrief, stubParseBrief } from './parse-brief';
import { preflightGate } from './preflight-gate';
import { loadResolvedConfig } from './resolved-config';
import {
  CircuitBreakerTrippedError,
  withRetryAndCircuitBreaker,
} from './retry-with-backoff';
import { assertWithinRunLimit } from './run-budget';
import { sumCommittedRunSpendUsd } from './spend-reservations';
import { failureOutputFromError, failureUsageEvents, llmUsageRows } from './stage-failure';
import { runAngleStepForRun } from './story-tests-stage';
import {
  AUTONOMY_REVIEW_AGENT,
  decideGate1Autonomy,
  isCalibratedAutonomy,
  pickAutonomousAngle,
  type AutonomousAngleDecision,
} from './autonomy-policy';
import { applyAngleChoice } from '../story-tests/choice';
import { callLLM, resolvePurpose, type LLMResponse } from '../llm';
import {
  ELEVENLABS_SFX_MODEL,
  generateSfx,
  resolveMediaPurpose,
  resolveSfxPricing,
  type MediaProvider,
  type TranscriptSegment,
} from '../media';
import {
  findActiveProfileForChannel,
  findProfileVersionById,
} from '../models/repositories/channel-profile-version.repository';
import type { ResolvedChannelConfig } from '../channel-profile';
import { PostgresChannelMemoryStore, toChannelMemorySnapshot } from '../channel-memory';
import { fetchSourceExcerpt, type FetchedSourceResult } from '../content-evidence/fetcher';
import { ScriptContextSchema } from '../content-evidence/script-context';
import { evidenceRef } from '../content-evidence/packet';
import { generationEvidenceSnapshot, reviewEvidenceSnapshot } from '../content-evidence/stage-snapshot';
import {
  buildStubResearchDossier,
  conductResearch,
  researchDossierToEvidencePacket,
  type ResearchDossier,
} from '../research';
import { buildStubStorySpine, designStorySpine } from '../story-tests/story-architect';
import { buildPipelineTags } from '../story-tests/learning';
import { chosenAngleOf, readStoredStoryTests } from '../story-tests/view';
import { generateScript, constraintsWithAngle, ScriptGenerationStoredSchema, type ScriptGenerationOutput } from '../agents/script-generation';
import { joinChapterTexts, type ScriptChapter } from '../agents/script-generation/long-form';
import { runScriptCriticLoop } from '../agents/script-review/critic-loop';
import { scriptReviewIdentity } from '../agents/script-review/review-result';
import { formatScriptReview, presentScriptReview } from '../agents/script-review/presentation';
import { planVisualsForBible } from '../agents/visual-director';
import { applyAssetRouterResultToBible, resolveAssetsForVisualPlan } from '../agents/asset-router';
import {
  applyAudioDirectionToBible,
  planAudioDirection,
  scheduleSpeechAwareSfxCues,
} from '../agents/audio-director';
import { narrateChapters } from '../agents/video-generation/long-narration';
import { alignSceneStarts } from '../agents/video-generation/scene-alignment';
import { buildSrtFromScript } from '../agents/video-generation/subtitles-srt';
import { AUDIO_LAYERS, type AudioLayer } from '../agents/video-generation/plan';
import { END_TAIL_SECONDS, qualityProfileFor } from '../agents/video-generation/quality-spec';
import { summarizeEditorialCard } from '../agents/video-generation/scene-mapping';
import { evaluateExplainerVideo } from '../agents/video-intelligence/multimodal-critic';
import { MAX_VIDEO_REPAIR_LOOPS, runSurgicalRepairLoop, type RepairChapterTiming } from '../agents/repair-controller';
import { allocateSceneFrames } from '../remotion/math';
import { renderExplainerWithRemotion } from '../remotion/render';
import { buildChapterList } from '../long-form/chapters';
import { prepareLongFormGate2Artifacts } from '../long-form/gate2-artifacts';
import { chapterBoundsForBrief } from '../long-form/brief-chapter-plan';
import {
  loadProductionBible,
  ProductionBibleSchema,
  saveProductionBible,
  scriptOutputToBibleScript,
  storySpineToStoryArchitecture,
  type MultimodalCriticVerdict,
  type ProductionBible,
  type ShotAssetManifest,
  type VisualPlanBeat,
} from '../types/production-bible';
import type { IntakeParsed, PipelineRun, StageName } from '../types';

export function isPathBExplainerConfig(
  config: Pick<ResolvedChannelConfig, 'videoKind' | 'direction'>,
): boolean {
  return config.videoKind === 'long' && config.direction.presetKey === 'explainer';
}

export async function isPathBExplainerRun(run: Pick<PipelineRun, 'profileVersionId' | 'creationOptions'>): Promise<boolean> {
  if (!run.profileVersionId || run.creationOptions?.videoKind === 'short') {
    return false;
  }
  const config = await loadResolvedConfig(run);
  return isPathBExplainerConfig(config);
}

export async function isPathBExplainerRunId(runId: string): Promise<boolean> {
  const run = await findPipelineRunById(runId);
  if (!run) return false;
  return isPathBExplainerRun(run);
}

export function bibleFilePathForRun(runId: string): string {
  return path.join(DATA_DIR, 'bibles', `${runId}.json`);
}

export function bibleR2KeyForRun(run: Pick<PipelineRun, 'id' | 'tenantId'>, version: number): string {
  return `bibles/${env.NODE_ENV}/${run.tenantId}/${run.id}/v${version}.json`;
}

export async function persistRunProductionBible(
  run: PipelineRun,
  bible: ProductionBible,
): Promise<{ bible: ProductionBible; key: string; version: number; localPath: string }> {
  const latest = (await findPipelineRunById(run.id)) ?? run;
  const version = Math.max(1, (latest.productionBibleVersion ?? 0) + 1);
  const localPath = bibleFilePathForRun(run.id);
  const saved = await saveProductionBible(localPath, bible);

  let persistedKey = `local:bibles/${run.id}/v${version}.json`;
  if (isR2Configured()) {
    const r2Key = bibleR2KeyForRun(run, version);
    try {
      await uploadToR2({ key: r2Key, filePath: localPath, contentType: 'application/json' });
      persistedKey = r2Key;
    } catch (error) {
      console.warn(
        `[path-b] run ${run.id}: R2 upload of ProductionBible v${version} failed (keeping local copy): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  await updatePipelineRun(run.id, {
    productionBibleKey: persistedKey,
    productionBibleVersion: version,
  });

  return { bible: saved, key: persistedKey, version, localPath };
}

export async function loadRunProductionBible(
  run: Pick<PipelineRun, 'id' | 'productionBibleKey'>,
): Promise<ProductionBible | null> {
  const localPath = bibleFilePathForRun(run.id);
  try {
    return await loadProductionBible(localPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  if (run.productionBibleKey && !run.productionBibleKey.startsWith('local:') && isR2Configured()) {
    const raw = await getObjectText(run.productionBibleKey);
    const parsed = ProductionBibleSchema.parse(JSON.parse(raw));
    await saveProductionBible(localPath, parsed);
    return parsed;
  }

  return null;
}

function assertNotCancelled(runId: string, signal?: AbortSignal): void {
  throwIfCancelled(runId);
  if (signal?.aborted) {
    throw new RunCancelledError(`Run ${runId} aborted via signal`);
  }
}

async function emitHeartbeat(stageId: string, partial: Record<string, unknown>): Promise<void> {
  await recordStageProgress(stageId, {
    ...partial,
    heartbeatAt: new Date().toISOString(),
  });
}

async function recordLlmCalls(params: {
  run: PipelineRun;
  stageId: string;
  agent: string;
  calls: LLMResponse[];
  metadata?: Record<string, unknown>;
}): Promise<void> {
  const rows = params.calls.flatMap(llmUsageRows);
  for (const row of rows) {
    await insertUsageEvent({
      tenantId: params.run.tenantId,
      channelId: params.run.channelId,
      pipelineRunId: params.run.id,
      stageId: params.stageId,
      agent: params.agent,
      ...row,
      ...(params.metadata || row.metadata
        ? { metadata: { ...(row.metadata ?? {}), ...(params.metadata ?? {}) } }
        : {}),
    });
  }
}

async function recordFailureCalls(params: {
  run: PipelineRun;
  stageId: string;
  agent: string;
  error: unknown;
}): Promise<void> {
  for (const spent of failureUsageEvents(params.error)) {
    await insertUsageEvent({
      tenantId: params.run.tenantId,
      channelId: params.run.channelId,
      pipelineRunId: params.run.id,
      stageId: params.stageId,
      agent: params.agent,
      ...spent,
    });
  }
}

function describeStageError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof CircuitBreakerTrippedError && error.lastError !== undefined) {
    const cause = error.lastError instanceof Error ? error.lastError.message : String(error.lastError);
    return `${message}: ${cause}`;
  }
  return message;
}

async function handlePathBStageFailure(
  stageId: string,
  runId: string,
  error: unknown,
  preservedOutput?: Record<string, unknown>,
): Promise<PipelineRun> {
  if (error instanceof RunCancelledError || isCancellationRequested(runId)) {
    const msg = CANCELLED_BY_USER;
    return prisma.$transaction(async (tx) => {
      await failStage(stageId, msg, tx, preservedOutput);
      return updatePipelineRun(runId, { status: 'failed', lastError: msg }, tx);
    });
  }

  const message = describeStageError(error);
  return prisma.$transaction(async (tx) => {
    const diagnostics = failureOutputFromError(error);
    await failStage(
      stageId,
      message,
      tx,
      preservedOutput ? { ...preservedOutput, ...diagnostics } : diagnostics,
    );
    return updatePipelineRun(runId, { status: 'needs_attention', lastError: message }, tx);
  });
}

function resolveEffectiveRetryAllowanceUsd(run: Pick<PipelineRun, 'creationOptions'>): number | undefined {
  const maxCost = run.creationOptions?.maxCostUsd;
  const retryAllowance = run.creationOptions?.retryAllowanceUsd;
  const estimateUsd = (run.creationOptions as { estimateUsd?: number } | null | undefined)?.estimateUsd;
  const derivedFromEstimate = typeof estimateUsd === 'number' ? estimateUsd * RETRY_ALLOWANCE_FACTOR : undefined;
  const candidate = retryAllowance ?? derivedFromEstimate ?? maxCost;
  if (candidate === undefined) return undefined;
  if (maxCost !== undefined) return Math.min(maxCost, candidate);
  return candidate;
}

async function assertRunSpendCeiling(run: PipelineRun, extraEstimatedUsd = 0): Promise<void> {
  const cap = resolveEffectiveRetryAllowanceUsd(run);
  if (cap !== undefined) {
    await assertWithinRunLimit(run.id, cap, undefined, extraEstimatedUsd);
  }
}

function cameraIntentToFramingMove(
  cameraIntent?: string,
  focalBox?: { x0: number; y0: number; x1: number; y1: number },
): 'hold' | 'push-in' | 'pull-out' | 'pan-right' | 'pan-left' {
  switch (cameraIntent) {
    case 'push-in':
      return 'push-in';
    case 'pull-out':
      return 'pull-out';
    case 'pan-to-focal':
      return focalBox && (focalBox.x0 + focalBox.x1) / 2 < 0.48 ? 'pan-left' : 'pan-right';
    default:
      return 'hold';
  }
}

function buildStubChapters(topic: string, targetSeconds: number, spineChapters: Array<{ title: string; turn: string; payoff: string }>): ScriptChapter[] {
  const plan = chapterBoundsForBrief(topic, targetSeconds);
  const count = Math.max(plan.min, Math.min(plan.max, Math.max(3, spineChapters.length)));
  const totalWords = Math.max(240, Math.round((targetSeconds / 60) * 145));
  const perChapterWords = Math.max(40, Math.round(totalWords / count));
  const chapters: ScriptChapter[] = [];
  for (let i = 0; i < count; i += 1) {
    const title = spineChapters[i]?.title ?? `Chapter ${i + 1}: System Mechanism`;
    const turn = spineChapters[i]?.turn ?? `How ${topic} handles load step ${i + 1}`;
    const payoff = spineChapters[i]?.payoff ?? `Verified physical outcome for stage ${i + 1}`;
    const baseSentence = `${title}. ${turn}. ${payoff}. Every transition across this stage depends on measured pressure, structural flow, and timing margins.`;
    const words = baseSentence.split(/\s+/);
    const expanded: string[] = [];
    while (expanded.length < perChapterWords) {
      expanded.push(...words);
    }
    chapters.push({
      title,
      text: expanded.slice(0, perChapterWords).join(' '),
    });
  }
  return chapters;
}

export async function runPathBIntakeStage(runId: string): Promise<PipelineRun> {
  const run = await findPipelineRunById(runId);
  if (!run) throw new Error(`PipelineRun ${runId} not found`);

  await updatePipelineRun(runId, {
    status: 'running',
    currentStage: 'intake',
    startedAt: run.startedAt ?? new Date(),
  });
  const preflightBlocked = await preflightGate(run, 'intake');
  if (preflightBlocked) return preflightBlocked;

  const previousAttempt = await findLatestAttempt(runId, 'intake');
  const attemptNumber = previousAttempt ? previousAttempt.attemptNumber + 1 : 1;
  const stage = await createStageAttempt({
    pipelineRunId: runId,
    stageName: 'intake',
    attemptNumber,
    input: { briefText: run.briefText },
  });

  const signal = getRunAbortSignal(runId);
  const intakeProcessor = env.INTAKE_STAGE_STUB === '1' ? stubParseBrief : parseBrief;

  try {
    assertNotCancelled(runId, signal);
    const intakeOut: IntakeParsed = await withRetryAndCircuitBreaker(async () => {
      try {
        const { output, llm } = await intakeProcessor(run.briefText, makeLlmRetryGuard(run));
        await recordLlmCalls({ run, stageId: stage.id, agent: 'intake', calls: [llm] });
        return output;
      } catch (err) {
        await recordFailureCalls({ run, stageId: stage.id, agent: 'intake', error: err });
        throw err;
      }
    });

    await emitHeartbeat(stage.id, { phase: 'intake_parsed' });
    assertNotCancelled(runId, signal);

    const channel = await findChannelById(run.channelId);
    const config = await loadResolvedConfig(run);
    const extractedSources = extractUrlsFromText(run.briefText, run.creationOptions?.sources ?? []);
    const briefParts = resolveBriefParts({ briefText: run.briefText, intakeParsed: intakeOut });

    let dossier: ResearchDossier;
    if (env.INTAKE_STAGE_STUB === '1' || env.RESEARCH_STUB === '1') {
      dossier = buildStubResearchDossier({
        topic: intakeOut.topic,
        briefText: briefParts.narrativeBrief,
        factPolicy: config.factPolicy,
        urls: extractedSources,
        sources: run.creationOptions?.sources,
      });
    } else {
      const researchCalls: LLMResponse[] = [];
      try {
        dossier = await conductResearch(
          {
            topic: intakeOut.topic,
            briefText: briefParts.narrativeBrief,
            factPolicy: config.factPolicy,
            urls: extractedSources,
            sources: run.creationOptions?.sources,
          },
          {
            fetchSourceExcerpt,
            callLLM: async (callParams) => {
              const res = await callLLM(callParams);
              researchCalls.push(res);
              return res;
            },
          },
        );
        await recordLlmCalls({ run, stageId: stage.id, agent: 'research-grounding', calls: researchCalls });
      } catch (err) {
        if (researchCalls.length > 0) {
          await recordLlmCalls({ run, stageId: stage.id, agent: 'research-grounding', calls: researchCalls });
        } else {
          await recordFailureCalls({ run, stageId: stage.id, agent: 'research-grounding', error: err });
        }
        throw err;
      }
    }

    await emitHeartbeat(stage.id, { phase: 'research_grounded', facts: dossier.verifiedFacts.length });

    const profileVersion = run.profileVersionId
      ? await findProfileVersionById(run.profileVersionId)
      : await findActiveProfileForChannel(run.channelId);
    const memoryStore = new PostgresChannelMemoryStore({ tenantId: run.tenantId });
    const rawMemory = channel ? await memoryStore.load(channel.id).catch(() => null) : null;
    const channelMemory = rawMemory ? toChannelMemorySnapshot(rawMemory) : undefined;

    const initialBible: ProductionBible = ProductionBibleSchema.parse({
      version: 1,
      runId: run.id,
      targetSeconds: config.targetSeconds,
      ...(run.creationOptions?.maxCostUsd !== undefined && { budgetUsd: run.creationOptions.maxCostUsd }),
      channelProfile: profileVersion?.data ?? {},
      ...(channelMemory && { channelMemory }),
      research: dossier,
    });
    await persistRunProductionBible(run, initialBible);

    let storyTests = await runAngleStepForRun({ run, stageId: stage.id, intake: intakeOut });
    // P4-T2: a calibrated channel ('single_gate' / 'autonomous_private') does not wait on the angle choice. The pick and
    // its rationale are written to the ReviewLog with the intake completion below.
    let autonomousAngle: AutonomousAngleDecision | null = null;
    if (storyTests && isCalibratedAutonomy(config.autonomyMode)) {
      autonomousAngle = pickAutonomousAngle(storyTests);
      if (autonomousAngle) {
        const applied = applyAngleChoice(storyTests, autonomousAngle.angleId, new Date());
        if (applied.ok) storyTests = applied.next;
        else autonomousAngle = null;
      }
    }
    const pauseForAngle = storyTests?.angleStep.status === 'waiting';
    const pipelineTags = buildPipelineTags({
      storyTestsOn: true,
      buildCommit: await resolveCommit(),
      direction: config.direction,
    });

    const fetchedSources: FetchedSourceResult[] | undefined =
      dossier.sources.length > 0
        ? dossier.sources.map((s): FetchedSourceResult =>
            s.status === 'approved-excerpt' && s.excerpt && s.fetchedAt && s.excerptHash
              ? {
                  citation: s.citation,
                  status: 'approved-excerpt',
                  ...(s.url && { url: s.url }),
                  excerpt: s.excerpt,
                  fetchedAt: s.fetchedAt,
                  excerptHash: s.excerptHash,
                  authorizedBy: 'content-evidence-fetcher',
                }
              : {
                  citation: s.citation,
                  status: 'citation-only',
                  availability: s.availability === 'fetch-blocked' ? 'fetch-blocked' : 'unfetched',
                  reason: 'Unavailable in research dossier',
                },
          )
        : undefined;

    return await prisma.$transaction(async (tx) => {
      await completeStage(
        stage.id,
        {
          ...intakeOut,
          ...(extractedSources.length > 0 && { extractedSources }),
          ...(fetchedSources && { fetchedSources }),
          researchDossier: dossier,
          pipelineTags,
          ...(storyTests && { storyTests }),
        },
        tx,
      );
      if (autonomousAngle) {
        await insertReviewLog(
          {
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: stage.id,
            agent: AUTONOMY_REVIEW_AGENT,
            verdict: autonomousAngle.angleId ? 'auto-angle' : 'auto-angle-brief',
            rationale: autonomousAngle.rationale,
          },
          tx,
        );
      }
      return updatePipelineRun(
        runId,
        {
          status: pauseForAngle ? 'paused_angle' : 'running',
          currentStage: pauseForAngle ? 'intake' : 'script_generation',
          intakeParsed: intakeOut,
          lastError: null,
        },
        tx,
      );
    });
  } catch (error) {
    return handlePathBStageFailure(stage.id, runId, error);
  }
}

export async function runPathBScriptGenerationStage(runId: string): Promise<PipelineRun> {
  const run = await findPipelineRunById(runId);
  if (!run) throw new Error(`PipelineRun ${runId} not found`);
  if (!run.intakeParsed) throw new Error(`PipelineRun ${runId} has no intakeParsed output — run intake first`);

  const channel = await findChannelById(run.channelId);
  if (!channel) throw new Error(`Channel ${run.channelId} not found`);

  await updatePipelineRun(runId, { status: 'running', currentStage: 'script_generation' });

  const previousAttempt = await findLatestAttempt(runId, 'script_generation');
  const attemptNumber = previousAttempt ? previousAttempt.attemptNumber + 1 : 1;
  const config = await loadResolvedConfig(run);
  const intakeStage = await findLatestCompletedAttempt(runId, 'intake');
  const intakeOut = (intakeStage?.output ?? {}) as {
    extractedSources?: string[];
    fetchedSources?: FetchedSourceResult[];
    researchDossier?: ResearchDossier;
  };
  const briefParts = resolveBriefParts(run);
  const chosenAngle = chosenAngleOf(intakeStage?.output);
  const evidenceSelection = generationEvidenceSnapshot({
    previousInput: previousAttempt?.input,
    previousOutput: previousAttempt?.output,
    briefText: briefParts.narrativeBrief,
    factPolicy: config.factPolicy,
    sources: intakeOut.extractedSources ?? run.creationOptions?.sources,
    fetchedSources: intakeOut.fetchedSources,
    videoKind: 'long',
  });

  const stageInput = {
    topic: briefParts.topic,
    constraints: constraintsWithAngle(briefParts.constraints, chosenAngle),
    chosenAngle,
    scriptContext: ScriptContextSchema.parse({
      version: 1,
      direction: config.direction,
      styleGuide: config.scriptGuide,
      requirements: briefParts.constraints,
      chosenAngle,
      factPolicy: evidenceSelection.factPolicy ?? config.factPolicy,
      permittedInvention: null,
      audienceGuidance: null,
    }),
    styleGuide: config.scriptGuide,
    direction: config.direction,
    targetSeconds: config.targetSeconds,
    fixNotes: null,
    ...(evidenceSelection.briefText !== undefined && { briefText: evidenceSelection.briefText }),
    ...(evidenceSelection.factPolicy !== undefined && { factPolicy: evidenceSelection.factPolicy }),
    ...(evidenceSelection.sources !== undefined && { sources: evidenceSelection.sources }),
    ...(evidenceSelection.evidence && { evidence: evidenceSelection.evidence }),
    evidenceProvenance: evidenceSelection.provenance,
    bannedOpeners: config.bannedOpeners,
    bannedEndings: config.bannedEndings,
    scriptStructure: config.formatScriptStructure,
    videoKind: 'long' as const,
  };

  const budget = await checkBudget(run.tenantId, channel.id, channel.platform);
  if (!budget.ok) {
    const budgetText = describeBudgetRefusal(budget);
    await createSkippedStageAttempt({
      pipelineRunId: runId,
      stageName: 'script_generation',
      attemptNumber,
      input: stageInput,
      reason: budgetText,
    });
    const lastDraft = attemptNumber > 1 ? await findLatestCompletedAttempt(runId, 'script_generation') : null;
    const reviewLogs = lastDraft ? await listReviewLogsForRun(runId) : [];
    const latestReview = [...reviewLogs].reverse().find((l) => l.agent === 'script-review');
    if (lastDraft && latestReview) {
      await updateReviewLogRationale(
        latestReview.id,
        `${latestReview.rationale} [Budget ceiling reached during auto-retry — sent to Gate 1 with the last available draft despite low score.]`,
      );
      return updatePipelineRun(runId, { status: 'paused_gate1', currentStage: 'gate1' });
    }
    return updatePipelineRun(runId, {
      status: 'needs_attention',
      lastError: `Script Generation refused: ${budgetText}`,
    });
  }

  const stage = await createStageAttempt({
    pipelineRunId: runId,
    stageName: 'script_generation',
    attemptNumber,
    input: stageInput,
  });

  const signal = getRunAbortSignal(runId);

  try {
    await assertRunSpendCeiling(run);
    assertNotCancelled(runId, signal);

    const existingBible = await loadRunProductionBible(run);
    const dossier =
      existingBible?.research ??
      intakeOut.researchDossier ??
      buildStubResearchDossier({
        topic: briefParts.topic,
        briefText: briefParts.narrativeBrief,
        factPolicy: stageInput.factPolicy ?? config.factPolicy,
        urls: intakeOut.extractedSources,
        sources: stageInput.sources,
      });
    const evidencePacket = researchDossierToEvidencePacket(dossier);
    const isStub = process.env.SCRIPT_STAGE_STUB === '1';

    let storySpine = buildStubStorySpine({
      topic: briefParts.topic,
      briefText: briefParts.narrativeBrief,
      targetSeconds: config.targetSeconds,
      evidence: evidencePacket,
    });
    if (!isStub) {
      try {
        const archRes = await withRetryAndCircuitBreaker(async () =>
          designStorySpine({
            topic: briefParts.topic,
            constraints: stageInput.constraints,
            briefText: stageInput.briefText,
            evidence: evidencePacket,
            factPolicy: stageInput.factPolicy,
            sources: stageInput.sources,
            direction: config.direction,
            styleGuide: config.scriptGuide,
            scriptContext: stageInput.scriptContext,
            targetSeconds: config.targetSeconds,
            videoKind: 'long',
            bannedOpeners: config.bannedOpeners,
            chosenAngle,
            researchDossier: dossier,
            channelMemory: existingBible?.channelMemory ?? null,
            retryGuard: makeLlmRetryGuard(run),
          }),
        );
        storySpine = archRes.storySpine;
        await recordLlmCalls({ run, stageId: stage.id, agent: 'story-architect', calls: archRes.calls });
      } catch (err) {
        await recordFailureCalls({ run, stageId: stage.id, agent: 'story-architect', error: err });
        throw err;
      }
    }

    await emitHeartbeat(stage.id, { phase: 'story_architecture', beats: storySpine.beats.length });
    assertNotCancelled(runId, signal);
    await assertRunSpendCeiling(run);

    let scriptOut: ScriptGenerationOutput;
    if (isStub) {
      const chapters = buildStubChapters(
        briefParts.topic,
        config.targetSeconds,
        storySpine.beats.map((b, idx) => ({
          title: b.chapterTitle ?? `Chapter ${idx + 1}`,
          turn: b.turn,
          payoff: b.payoff,
        })),
      );
      scriptOut = {
        scriptText: joinChapterTexts(chapters),
        chapters,
        captions: `${briefParts.topic} explained step by step.`,
        hashtags: [...config.hashtagsBase, '#explainer'],
      };
    } else {
      try {
        const genRes = await withRetryAndCircuitBreaker(async () =>
          generateScript({
            retryGuard: makeLlmRetryGuard(run),
            scriptContext: stageInput.scriptContext,
            topic: briefParts.topic,
            constraints: stageInput.constraints,
            styleGuide: config.scriptGuide,
            direction: config.direction,
            hashtagsBase: config.hashtagsBase,
            targetSeconds: config.targetSeconds,
            briefText: stageInput.briefText,
            factPolicy: stageInput.factPolicy,
            bannedOpeners: config.bannedOpeners,
            bannedEndings: config.bannedEndings,
            scriptStructure: config.formatScriptStructure,
            exactMandates: briefParts.exactMandates,
            evidence: evidencePacket,
            researchDossier: dossier,
            storySpine,
            sources: stageInput.sources,
            videoKind: 'long',
          }),
        );
        scriptOut = genRes.output;
        await recordLlmCalls({ run, stageId: stage.id, agent: 'script-generation', calls: genRes.calls });
      } catch (err) {
        await recordFailureCalls({ run, stageId: stage.id, agent: 'script-generation', error: err });
        throw err;
      }
    }

    const storedOutput: ScriptGenerationOutput = {
      ...scriptOut,
      storySpine,
      ...(evidenceSelection.evidence ? { evidenceRef: evidenceRef(evidenceSelection.evidence) } : {}),
    };

    const profileVersion = run.profileVersionId
      ? await findProfileVersionById(run.profileVersionId)
      : await findActiveProfileForChannel(run.channelId);
    const nextBible: ProductionBible = ProductionBibleSchema.parse({
      ...(existingBible ?? {
        version: 1 as const,
        runId: run.id,
        targetSeconds: config.targetSeconds,
        channelProfile: profileVersion?.data ?? {},
      }),
      research: dossier,
      storyArchitecture: storySpineToStoryArchitecture(storySpine, {
        centralQuestion: briefParts.topic,
        targetSeconds: config.targetSeconds,
      }),
      script: scriptOutputToBibleScript(storedOutput, 'drafting'),
    });
    await persistRunProductionBible(run, nextBible);

    return await prisma.$transaction(async (tx) => {
      await completeStage(stage.id, storedOutput, tx);
      return updatePipelineRun(
        runId,
        {
          currentStage: 'script_review',
          lastError: null,
        },
        tx,
      );
    });
  } catch (error) {
    return handlePathBStageFailure(stage.id, runId, error);
  }
}

export async function runPathBScriptReviewStage(
  runId: string,
  retry?: { generationAttemptId: string; reviewAttemptId: string },
): Promise<PipelineRun> {
  const run = await findPipelineRunById(runId);
  if (!run) throw new Error(`PipelineRun ${runId} not found`);
  const channel = await findChannelById(run.channelId);
  if (!channel) throw new Error(`Channel ${run.channelId} not found`);

  const generation = await findLatestCompletedAttempt(runId, 'script_generation');
  if (!generation?.output) throw new Error('A saved script is required before script review');
  const script = ScriptGenerationStoredSchema.parse(generation.output);

  const previous = await findLatestAttempt(runId, 'script_review');
  const scriptHash = crypto.createHash('sha256').update(script.scriptText).digest('hex');
  if (
    !retry &&
    previous &&
    previous.status === 'completed' &&
    previous.input?.generationAttemptId === generation.id &&
    previous.input?.scriptHash === scriptHash
  ) {
    return run.currentStage === 'script_review'
      ? updatePipelineRun(runId, { status: 'paused_gate1', currentStage: 'gate1' })
      : run;
  }

  const config = await loadResolvedConfig(run);
  const intakeStage = await findLatestCompletedAttempt(runId, 'intake');
  const pinnedAngle = chosenAngleOf(intakeStage?.output);
  const briefParts = resolveBriefParts(run);
  const evidence = reviewEvidenceSnapshot(generation.input, generation.output);
  const scriptContext = ScriptContextSchema.parse({
    version: 1,
    direction: config.direction,
    styleGuide: config.scriptGuide,
    requirements: briefParts.constraints,
    // ScriptContextSchema requires the angle's id (same shape the generation stage stores); dropping it made every
    // Path B run with a chosen angle fail script review.
    chosenAngle: pinnedAngle ? { id: pinnedAngle.id, title: pinnedAngle.title, promise: pinnedAngle.promise } : null,
    factPolicy: evidence.factPolicy ?? config.factPolicy,
    permittedInvention: null,
    audienceGuidance: null,
  });

  const stage = await createStageAttempt({
    pipelineRunId: runId,
    stageName: 'script_review',
    attemptNumber: (previous?.attemptNumber ?? 0) + 1,
    input: {
      generationAttemptId: generation.id,
      scriptHash,
      scriptText: script.scriptText,
      videoKind: 'long' as const,
      chapterTitles: script.chapters?.map((c) => c.title),
    },
  });

  const signal = getRunAbortSignal(runId);

  try {
    assertNotCancelled(runId, signal);
    const budget = await checkBudget(run.tenantId, channel.id, channel.platform);
    const priorSpentUsd = await sumCommittedRunSpendUsd(runId);
    const allowanceCap = resolveEffectiveRetryAllowanceUsd(run);
    const isStub = process.env.SCRIPT_STAGE_STUB === '1' || env.MEDIA_STUB === '1';

    let finalScript: ScriptGenerationOutput = script;
    let outcome: 'ready' | 'needs_attention' | 'unavailable' = 'ready';
    let reviewNotes = 'Explainer script passed deterministic audit & critic loop.';
    const factualConcerns: string[] = [];
    const styleGuideViolations: string[] = [];
    let storyTestResult: Record<string, unknown> | undefined;

    if (!budget.ok) {
      outcome = 'unavailable';
      reviewNotes = `Script review skipped by budget gate: ${describeBudgetRefusal(budget)}`;
    } else if (allowanceCap !== undefined && priorSpentUsd >= allowanceCap) {
      outcome = 'unavailable';
      reviewNotes = `Script review paused at run spend limit ($${priorSpentUsd.toFixed(2)} >= $${allowanceCap.toFixed(2)}).`;
    } else if (isStub) {
      const dummyLlm: LLMResponse = {
        text: '{}',
        provider: 'anthropic',
        model: 'stub',
        usage: { inputTokens: 0, outputTokens: 0 },
        costUsd: '0.000000',
        stopReason: 'end_turn',
        maxOutputTokens: resolvePurpose('script-generation').maxOutputTokens,
      };
      const loopRes = await runScriptCriticLoop({
        writerParams: {
          topic: briefParts.topic,
          constraints: briefParts.constraints,
          styleGuide: config.scriptGuide,
          direction: config.direction,
          hashtagsBase: config.hashtagsBase,
          targetSeconds: config.targetSeconds,
          briefText: briefParts.narrativeBrief,
          factPolicy: scriptContext.factPolicy,
          videoKind: 'long',
          storySpine: script.storySpine,
        },
        nicheDescription: channel.nicheDescription,
        readerPersona: config.readerPersona,
        promiseUsed: scriptContext.chosenAngle ?? null,
        maxIterations: 1,
        maxTotalUsd: allowanceCap,
        priorSpentUsd,
        runColdReader: false,
        initialScript: { output: script, llm: dummyLlm, calls: [] },
        deps: {
          reviewScript: async (reviewParams) => {
            const revId = scriptReviewIdentity(generation.id, reviewParams.scriptText);
            return {
              output: {
                version: 1 as const,
                generationAttemptId: revId.generationAttemptId,
                scriptHash: revId.scriptHash,
                outcome: 'ready' as const,
                findings: [],
              },
              llm: dummyLlm,
              calls: [],
            };
          },
        },
      });
      finalScript = loopRes.finalScript;
      outcome = loopRes.passed ? 'ready' : 'needs_attention';
      reviewNotes = `Stub critic loop finished (${loopRes.stopReason}) in ${loopRes.iterationsCompleted} round(s).`;
    } else {
      const dummyLlm: LLMResponse = {
        text: '',
        provider: 'anthropic',
        model: 'unknown',
        usage: { inputTokens: 0, outputTokens: 0 },
        costUsd: '0.000000',
        stopReason: 'end_turn',
        maxOutputTokens: resolvePurpose('script-generation').maxOutputTokens,
      };
      const loopRes = await runScriptCriticLoop({
        writerParams: {
          retryGuard: makeLlmRetryGuard(run),
          scriptContext,
          topic: briefParts.topic,
          constraints: briefParts.constraints,
          styleGuide: config.scriptGuide,
          direction: config.direction,
          hashtagsBase: config.hashtagsBase,
          targetSeconds: config.targetSeconds,
          briefText: briefParts.narrativeBrief,
          factPolicy: scriptContext.factPolicy,
          bannedOpeners: config.bannedOpeners,
          bannedEndings: config.bannedEndings,
          scriptStructure: config.formatScriptStructure,
          exactMandates: briefParts.exactMandates,
          ...(evidence.evidence && { evidence: evidence.evidence }),
          storySpine: script.storySpine,
          videoKind: 'long',
        },
        nicheDescription: channel.nicheDescription,
        readerPersona: config.readerPersona,
        promiseUsed: scriptContext.chosenAngle ?? null,
        maxIterations: 2,
        maxTotalUsd: allowanceCap,
        priorSpentUsd,
        runColdReader: readStoredStoryTests(intakeStage?.output) !== null,
        initialScript: { output: script, llm: dummyLlm, calls: [] },
      });

      assertNotCancelled(runId, signal);
      await emitHeartbeat(stage.id, {
        phase: 'script_critic_complete',
        iterations: loopRes.iterationsCompleted,
        passed: loopRes.passed,
      });

      await recordLlmCalls({ run, stageId: stage.id, agent: 'script-generation', calls: loopRes.scriptCalls });
      await recordLlmCalls({ run, stageId: stage.id, agent: 'script-review', calls: loopRes.reviewCalls });
      for (const cr of loopRes.coldReaderCalls) {
        if (cr.costUsd > 0) {
          await insertUsageEvent({
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: stage.id,
            agent: 'story-cold-reader',
            provider: resolvePurpose(cr.purpose).provider,
            model: cr.model,
            inputTokens: cr.inputTokens,
            outputTokens: cr.outputTokens,
            costUsd: cr.costUsd.toFixed(6),
          });
        }
      }

      finalScript = loopRes.finalScript;
      outcome = loopRes.passed ? 'ready' : loopRes.finalReview?.outcome ?? 'needs_attention';
      if (loopRes.finalReview) {
        for (const f of loopRes.finalReview.findings) {
          const line = `${f.title}: ${f.explanation}`;
          if (f.severity === 'attention') factualConcerns.push(line);
          else styleGuideViolations.push(line);
        }
        reviewNotes =
          loopRes.finalReview.findings.map((f) => f.explanation).join('; ') || reviewNotes;
      }
      if (loopRes.finalColdReader) {
        storyTestResult = loopRes.finalColdReader as unknown as Record<string, unknown>;
      }
    }

    if (finalScript.scriptText !== script.scriptText) {
      await patchStageOutput(generation.id, {
        scriptText: finalScript.scriptText,
        ...(finalScript.chapters && { chapters: finalScript.chapters }),
        captions: finalScript.captions,
        hashtags: finalScript.hashtags,
      });
    }

    const bible = await loadRunProductionBible(run);
    const channelGate1Off = outcome === 'ready' && channel.approvalGateConfig.gate1Enabled === false;
    // P4-T2: calibrated autonomy skips Gate 1 only on a clean critic pass with fully grounded research. A run with no
    // research dossier at all counts as ungrounded, so it pauses.
    const dossierForGate =
      bible?.research ?? (intakeStage?.output as { researchDossier?: ResearchDossier } | null | undefined)?.researchDossier;
    const gate1Autonomy = channelGate1Off
      ? ({ action: 'not_applicable' } as const)
      : decideGate1Autonomy({
          mode: config.autonomyMode,
          reviewOutcome: outcome,
          blockingFindings: factualConcerns,
          researchGaps: dossierForGate ? dossierForGate.gaps : ['no research dossier was recorded for this run'],
        });
    const autoApprove = channelGate1Off || gate1Autonomy.action === 'auto_approve';
    if (bible) {
      const drafts = [
        ...(bible.script?.drafts ?? [{ attempt: 1, text: script.scriptText, chapters: script.chapters ?? [] }]),
        ...(finalScript.scriptText !== script.scriptText
          ? [{ attempt: 2, text: finalScript.scriptText, chapters: finalScript.chapters ?? [] }]
          : []),
      ];
      bible.script = scriptOutputToBibleScript(finalScript, autoApprove ? 'approved' : 'drafting', { drafts });
      await persistRunProductionBible(run, bible);
    }

    const stageOutput = {
      outcome,
      factualConcerns,
      styleGuideViolations,
      notes: reviewNotes,
      ...(storyTestResult && { storyTest: storyTestResult }),
    };
    const rationale = formatScriptReview(stageOutput) || presentScriptReview(stageOutput).summary;
    const previousGate = autoApprove ? await findLatestAttempt(runId, 'gate1') : null;

    return await prisma.$transaction(async (tx) => {
      await completeStage(stage.id, stageOutput, tx);
      await insertReviewLog(
        {
          tenantId: run.tenantId,
          channelId: run.channelId,
          pipelineRunId: runId,
          stageId: stage.id,
          agent: 'script-review',
          verdict: outcome,
          rationale,
        },
        tx,
      );
      if (autoApprove) {
        const gate =
          previousGate?.status === 'running'
            ? previousGate
            : await createStageAttempt(
                {
                  pipelineRunId: runId,
                  stageName: 'gate1',
                  attemptNumber: (previousGate?.attemptNumber ?? 0) + 1,
                  input: { scriptText: finalScript.scriptText, reviewOutcome: outcome },
                },
                tx,
              );
        await completeStage(
          gate.id,
          {
            outcome: 'approve',
            sanctionedScriptText: finalScript.scriptText,
            ...(finalScript.chapters && { chapters: finalScript.chapters }),
          },
          tx,
        );
        await insertReviewLog(
          {
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: gate.id,
            agent: 'system',
            verdict: 'auto-approve',
            rationale:
              gate1Autonomy.action === 'auto_approve'
                ? gate1Autonomy.rationale
                : 'Gate 1 disabled for this channel — automatically approved Path B Explainer script.',
          },
          tx,
        );
      }
      if (gate1Autonomy.action === 'pause') {
        await insertReviewLog(
          {
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: stage.id,
            agent: AUTONOMY_REVIEW_AGENT,
            verdict: 'paused-gate1',
            rationale: gate1Autonomy.rationale,
          },
          tx,
        );
      }
      return updatePipelineRun(
        runId,
        {
          status: autoApprove ? 'running' : 'paused_gate1',
          currentStage: autoApprove ? 'video_generation' : 'gate1',
          lastError: null,
        },
        tx,
      );
    });
  } catch (error) {
    return handlePathBStageFailure(stage.id, runId, error);
  }
}

type BuiltSceneTimeline = {
  remotionScenes: Parameters<typeof renderExplainerWithRemotion>[0]['scenes'];
  sceneMapping: {
    version: 1;
    fps: number;
    audioDurationSeconds: number;
    silenceWindows: Array<{ startSec: number; endSec: number }>;
    scenes: Array<Record<string, unknown>>;
  };
  srtPath: string;
  srtCues: ReturnType<typeof buildSrtFromScript>['cues'];
  silenceWindows: Array<{ startSec: number; endSec: number; fadeSec: number }>;
  sfxCuesForRender: Array<{ filePath: string; delayMs: number; gainDb: number; durationSeconds: number }>;
  persistedSfxCues: Array<Record<string, unknown>>;
  totalDurationSec: number;
};

async function buildAndRenderFromBible(params: {
  run: PipelineRun;
  stageId: string;
  attemptNumber: number;
  bible: ProductionBible;
  chapters: ScriptChapter[];
  scriptText: string;
  narrationAudioPath: string;
  narrationDurationSec: number;
  chapterTimings: RepairChapterTiming[];
  validatedWords: TranscriptSegment[];
  chapterBedTracks: Array<{ chapterIndex: number; startSec: number; endSec: number; track: import('../audio-bed').AudioBedTrack }>;
  palette?: import('../editorial-cards').EditorialCardPalette | null;
  visualSkin?: VisualSkinKey | null;
  targetSecondsPerStill?: number | null;
  presetKey: string;
  outputMp4Path: string;
  subtitlesPath: string;
  sceneMappingPath: string;
  signal?: AbortSignal;
}): Promise<{
  videoPath: string;
  durationSeconds: number;
  srtPath: string;
  sceneMapping: BuiltSceneTimeline['sceneMapping'];
  silenceWindows: BuiltSceneTimeline['silenceWindows'];
  persistedSfxCues: Array<Record<string, unknown>>;
  usedBedTracks: unknown[];
  sfxCostUsd: number;
}> {
  const { bible, chapters, chapterTimings, validatedWords } = params;
  const beats = (bible.visualPlan?.beats ?? []) as VisualPlanBeat[];
  const shotAssets = (bible.renderedAssets?.shotAssets ?? []) as ShotAssetManifest[];

  const { srt, cues: srtCues } = buildSrtFromScript(params.scriptText, validatedWords);
  await fs.mkdir(path.dirname(params.subtitlesPath), { recursive: true });
  await fs.writeFile(params.subtitlesPath, srt, 'utf8');

  const totalDurationSec = params.narrationDurationSec + END_TAIL_SECONDS;
  const aligned = alignSceneStarts({
    scenes: beats.map((b) => ({ chapterIndex: b.chapterIndex, words: b.spokenAnchor })),
    chapterTimings,
    words: validatedWords,
    chapters,
  });
  const timedBeats = aligned.map((a, idx) => ({
    ...a,
    endSec: idx + 1 < aligned.length ? aligned[idx + 1].startSec : totalDurationSec,
  }));
  const matchedAssets = beats.map((b, idx) => shotAssets.find((s) => s.beatId === b.beatId) ?? shotAssets[idx]);

  const complementCam = (cam?: string) => {
    const c = (cam ?? '').toLowerCase();
    if (c.includes('push-in')) return 'pull-out';
    if (c.includes('pull-out') || c.includes('pull-back')) return 'push-in';
    return 'pull-out';
  };
  const expanded: Array<{
    startSec: number;
    endSec: number;
    sceneId: string;
    matchKind: 'exact' | 'aligned' | 'fallback';
    beat: VisualPlanBeat;
    asset: ShotAssetManifest | undefined;
    cameraIntentOverride?: string;
  }> = [];

  for (let i = 0; i < timedBeats.length; i += 1) {
    assertNotCancelled(params.run.id, params.signal);
    const tb = timedBeats[i];
    const beat = beats[i];
    const asset = matchedAssets[i];
    const dur = tb.endSec - tb.startSec;
    const beatCap = Math.min(beat?.maxHoldSec ?? 7.2, 7.2);
    if (asset?.strategy !== 'generative-video' && dur > beatCap + 0.01) {
      const splits = Math.max(2, Math.ceil(dur / beatCap));
      for (let s = 0; s < splits; s += 1) {
        const segStart = Number((tb.startSec + (dur * s) / splits).toFixed(3));
        const segEnd = s === splits - 1 ? tb.endSec : Number((tb.startSec + (dur * (s + 1)) / splits).toFixed(3));
        expanded.push({
          startSec: segStart,
          endSec: segEnd,
          sceneId: s === 0 ? beat.beatId : `${beat.beatId}__s${s + 1}`,
          matchKind: tb.matchKind,
          beat,
          asset,
          ...(s % 2 === 1 ? { cameraIntentOverride: complementCam(beat.cameraIntent) } : {}),
        });
      }
    } else {
      expanded.push({
        startSec: tb.startSec,
        endSec: tb.endSec,
        sceneId: beat.beatId,
        matchKind: tb.matchKind,
        beat,
        asset,
      });
    }
  }

  const profileSpec = qualityProfileFor('long', params.targetSecondsPerStill);
  const fps = profileSpec.fps;
  const frames = allocateSceneFrames(
    expanded.map((e) => e.endSec),
    fps,
  );

  const silenceWindows: Array<{ startSec: number; endSec: number; fadeSec: number }> = [];
  const rawAudioDir = bible.visualPlan?.audioDirection as
    | { chapters?: Array<{ chapterIndex?: number; arcStage?: string }> }
    | undefined;
  const audioChapters = Array.isArray(rawAudioDir?.chapters) ? rawAudioDir.chapters : [];
  const arcMap = new Map<number, string>();
  for (const ch of audioChapters) {
    if (typeof ch.chapterIndex === 'number' && typeof ch.arcStage === 'string') {
      arcMap.set(ch.chapterIndex, ch.arcStage);
    }
  }
  for (let ci = 1; ci < chapterTimings.length; ci += 1) {
    const prevEnd = chapterTimings[ci - 1].endSec;
    const nextStart = chapterTimings[ci].startSec;
    const chIdx = chapterTimings[ci].chapterIndex ?? ci;
    if (arcMap.get(chIdx) === 'turning-point' && nextStart - prevEnd >= 0.85) {
      silenceWindows.push({ startSec: Math.max(0, nextStart - 1.25), endSec: nextStart, fadeSec: 0.3 });
    }
  }

  let runningFrame = 0;
  const remotionScenes: Parameters<typeof renderExplainerWithRemotion>[0]['scenes'] = expanded.map((item, idx) => {
    const beat = item.beat;
    const asset = item.asset;
    const isFirstInChapter = idx === 0 || beat.chapterIndex !== expanded[idx - 1].beat.chapterIndex;
    const isLastInChapter = idx === expanded.length - 1 || beat.chapterIndex !== expanded[idx + 1].beat.chapterIndex;
    const card = asset?.strategy === 'editorial-card' && beat.cardSpec ? (beat.cardSpec as EditorialCardSpec) : null;
    const compositeMode = card ? resolveCardCompositeMode(card) : undefined;
    const parsedDiagramRes =
      asset?.strategy === 'motion-diagram' && beat.motionDiagram
        ? MotionDiagramSpecSchema.safeParse(beat.motionDiagram)
        : null;
    const rawMotionDiagram =
      parsedDiagramRes && parsedDiagramRes.success ? (parsedDiagramRes.data as MotionDiagramSpec) : null;
    let motionDiagram: MotionDiagramSpec | null = rawMotionDiagram;
    let motionDiagramAdjustments: MotionDiagramLayoutAdjustment[] | undefined;
    if (rawMotionDiagram) {
      const checked = validateMotionDiagramWithFallback(rawMotionDiagram, {
        format: 'long',
        durationSeconds: Math.max(1.5, item.endSec - item.startSec),
      });
      const lockedTone = resolveStudioVisualSkin(params.visualSkin).baseTone;
      motionDiagram = { ...checked.diagram, tone: lockedTone };
      if (checked.layout.ok && checked.layout.resolvedAdjustments.length > 0) {
        motionDiagramAdjustments = checked.layout.resolvedAdjustments;
      }
    }
    const visualKind =
      asset?.strategy === 'generative-video'
        ? ('video-clip' as const)
        : asset?.strategy === 'stock-clip'
          ? ('stock-clip' as const)
          : asset?.strategy === 'motion-diagram' && motionDiagram
            ? ('motion-diagram' as const)
            : asset?.strategy === 'editorial-card'
              ? ('editorial-card' as const)
              : ('ai-still' as const);
    let detailLoupe: DetailLoupeSpec | undefined;
    if (visualKind === 'motion-diagram' && beat.detailLoupe) {
      const parsedLoupe = DetailLoupeSpecSchema.safeParse(beat.detailLoupe);
      if (parsedLoupe.success) {
        const hasHeaderTitle = Boolean(motionDiagram?.title || motionDiagram?.subtitle);
        if (
          validateDetailLoupeLayout(parsedLoupe.data, {
            format: 'long',
            hasHeaderTitle,
            diagram: motionDiagram ?? undefined,
          }).ok
        ) {
          detailLoupe = parsedLoupe.data;
        }
      }
    }
    const frameCount = frames[idx];
    const frameStart = runningFrame;
    runningFrame += frameCount;
    const prevBeat = idx > 0 ? expanded[idx - 1].beat : undefined;
    const transitionIn =
      isFirstInChapter && beat.chapterIndex > 0
        ? prevBeat?.transitionOut === 'dip-to-black'
          ? ('dip-to-black' as const)
          : ('cross-dissolve' as const)
        : ('hard-cut' as const);
    const transitionOut =
      isLastInChapter && beat.chapterIndex < chapters.length - 1
        ? beat.transitionOut === 'dip-to-black'
          ? ('dip-to-black' as const)
          : ('cross-dissolve' as const)
        : ('hard-cut' as const);

    return {
      sceneIndex: idx,
      sceneId: item.sceneId,
      chapterIndex: beat.chapterIndex,
      chapterTitle: chapters[beat.chapterIndex]?.title,
      startSec: item.startSec,
      endSec: item.endSec,
      frameStart,
      frameCount,
      visualKind,
      assetPath:
        (visualKind === 'editorial-card' && compositeMode === 'standalone') || visualKind === 'motion-diagram'
          ? ''
          : (asset?.stillFallbackPath ?? asset?.filePath ?? ''),
      ...((visualKind === 'video-clip' || visualKind === 'stock-clip') && asset?.filePath
        ? {
            videoClipPath: asset.filePath,
            ...(asset.durationSec && { clipDurationSec: asset.durationSec }),
          }
        : {}),
      ...(beat.focalBox && { focalBox: beat.focalBox }),
      ...((visualKind === 'video-clip' || visualKind === 'stock-clip') &&
        beat.videoCropOverride && { videoCropOverride: beat.videoCropOverride }),
      move: cameraIntentToFramingMove(item.cameraIntentOverride ?? beat.cameraIntent, beat.focalBox),
      ...(card && { editorialCard: card, cardCompositeMode: compositeMode }),
      ...(visualKind === 'motion-diagram' &&
        motionDiagram && {
          motionDiagram,
          ...(motionDiagramAdjustments && { motionDiagramAdjustments }),
        }),
      ...(detailLoupe && { detailLoupe }),
      isChapterStart: isFirstInChapter,
      ...(isFirstInChapter && { chapterTransitionIn: transitionIn }),
      ...(isLastInChapter && { chapterTransitionOut: transitionOut }),
    };
  });

  const chapterTransitions = chapters.map((_, ci) => {
    const firstScene = remotionScenes.find((s) => s.chapterIndex === ci);
    return {
      chapterIndex: ci,
      startSec: firstScene?.startSec ?? chapterTimings[ci]?.startSec ?? 0,
      transitionIn: firstScene?.chapterTransitionIn,
      hasChapterSlateCard: Boolean(firstScene?.editorialCard?.kind === 'chapter-slate'),
    };
  });

  const scheduledSfx = scheduleSpeechAwareSfxCues({
    words: validatedWords,
    beats: remotionScenes.map((rs, idx) => ({
      beatId: rs.sceneId,
      chapterIndex: rs.chapterIndex,
      startSec: rs.startSec,
      endSec: rs.endSec,
      visualStrategy: expanded[idx]?.beat.visualStrategy,
      pacingIntent: expanded[idx]?.beat.pacingIntent,
      spokenAnchor: expanded[idx]?.beat.spokenAnchor,
      sfxHint: expanded[idx]?.beat.sfxHint,
    })),
    chapterTransitions,
    silenceWindows,
    totalDurationSec: params.narrationDurationSec,
    presetKey: params.presetKey,
    seed: params.run.id,
  });

  const sfxCuesForRender: BuiltSceneTimeline['sfxCuesForRender'] = [];
  const persistedSfxCues: Array<Record<string, unknown>> = [];
  let sfxCostUsd = 0;

  for (const cue of scheduledSfx) {
    assertNotCancelled(params.run.id, params.signal);
    if (cue.filePath) {
      sfxCuesForRender.push({
        filePath: cue.filePath,
        delayMs: Math.round(cue.timestampSec * 1000),
        gainDb: cue.gainDb,
        durationSeconds: cue.durationSeconds,
      });
      persistedSfxCues.push({
        assetId: cue.assetId,
        kind: cue.kind,
        timestampSec: cue.timestampSec,
        gainDb: cue.gainDb,
        durationSeconds: cue.durationSeconds,
        placement: cue.placement,
        provider: 'curated-library',
        cached: true,
        filePath: cue.filePath,
      });
      continue;
    }

    if (env.MEDIA_STUB === '1') continue;
    const sfxRes = await generateSfx({
      prompt: cue.prompt,
      kind: cue.kind,
      durationSeconds: cue.durationSeconds,
    }).catch(() => undefined);
    if (sfxRes?.audioPath) {
      const paid = Number(sfxRes.costUsd || 0);
      if (paid > 0) {
        sfxCostUsd += paid;
        const unitUsd = resolveSfxPricing(ELEVENLABS_SFX_MODEL).perSecondUsd;
        await insertUsageEvent({
          tenantId: params.run.tenantId,
          channelId: params.run.channelId,
          pipelineRunId: params.run.id,
          stageId: params.stageId,
          agent: 'sfx',
          provider: sfxRes.provider,
          model: ELEVENLABS_SFX_MODEL,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: paid.toFixed(6),
          metadata: { durationSeconds: sfxRes.durationSeconds, unitUsd, part: 'sfx' },
        });
      }
      sfxCuesForRender.push({
        filePath: sfxRes.audioPath,
        delayMs: Math.round(cue.timestampSec * 1000),
        gainDb: cue.gainDb,
        durationSeconds: sfxRes.durationSeconds > 0 ? sfxRes.durationSeconds : cue.durationSeconds,
      });
      persistedSfxCues.push({
        assetId: cue.assetId,
        kind: cue.kind,
        timestampSec: cue.timestampSec,
        gainDb: cue.gainDb,
        durationSeconds: sfxRes.durationSeconds > 0 ? sfxRes.durationSeconds : cue.durationSeconds,
        placement: cue.placement,
        provider: sfxRes.provider,
        cached: sfxRes.cached,
        filePath: sfxRes.audioPath,
      });
    }
  }

  const audioLayerRaw = String(bible.visualPlan?.audioDirection?.audioLayer ?? 'calm');
  const audioLayer = (AUDIO_LAYERS as readonly string[]).includes(audioLayerRaw)
    ? (audioLayerRaw as AudioLayer)
    : 'calm';
  const fallbackBeds =
    params.chapterBedTracks.length === 0 && audioLayer !== 'none'
      ? pickAudioBedTracks(audioLayer, { seed: params.run.id })
      : undefined;

  let lastProgressBucket = -1;
  const remotionRes = await renderExplainerWithRemotion({
    outputPath: params.outputMp4Path,
    workDir: path.join(DATA_DIR, 'videos', params.run.id, `remotion-work-a${params.attemptNumber}`),
    width: profileSpec.width,
    height: profileSpec.height,
    fps,
    scenes: remotionScenes,
    narrationAudioPath: params.narrationAudioPath,
    narrationDurationSeconds: params.narrationDurationSec,
    tailSeconds: END_TAIL_SECONDS,
    ...(params.chapterBedTracks.length > 0 ? { chapterBedTracks: params.chapterBedTracks } : { bedTracks: fallbackBeds }),
    ...(silenceWindows.length > 0 && { silenceWindows }),
    ...(sfxCuesForRender.length > 0 && { sfxCues: sfxCuesForRender }),
    speechWords: validatedWords,
    palette: params.palette ?? undefined,
    visualSkin: params.visualSkin ?? resolveStudioVisualSkin(params.visualSkin).key,
    captions: { enabled: false, cues: srtCues },
    signal: params.signal,
    onProgress: (p) => {
      const bucket = Math.floor(p * 10);
      if (bucket > lastProgressBucket) {
        lastProgressBucket = bucket;
        void emitHeartbeat(params.stageId, {
          phase: 'remotion_render',
          progress: Number(p.toFixed(2)),
        }).catch(() => undefined);
      }
    },
  });

  const sceneMapping: BuiltSceneTimeline['sceneMapping'] = {
    version: 1,
    fps,
    audioDurationSeconds: remotionRes.durationSeconds,
    silenceWindows: silenceWindows.map((w) => ({ startSec: w.startSec, endSec: w.endSec })),
    scenes: remotionScenes.map((rs, idx) => {
      const beat = expanded[idx].beat;
      const asset = expanded[idx].asset;
      return {
        sceneId: rs.sceneId,
        chapterIndex: rs.chapterIndex,
        purpose: 'illustration',
        anchor: beat.spokenAnchor,
        plannedPrompt: beat.stillPrompt ?? beat.videoPrompt ?? beat.clauseText,
        visualKind: rs.visualKind,
        ...(rs.editorialCard && { editorialCard: summarizeEditorialCard(rs.editorialCard) }),
        ...(rs.motionDiagram && { motionDiagram: summarizeMotionDiagram(rs.motionDiagram) }),
        startSec: rs.startSec,
        endSec: rs.endSec,
        matchKind: expanded[idx].matchKind,
        imagePath: rs.assetPath,
        ...(rs.videoClipPath && { videoClipPath: rs.videoClipPath }),
        ...(remotionRes.probedClipDurationSecBySceneId?.[rs.sceneId] !== undefined
          ? { clipDurationSec: remotionRes.probedClipDurationSecBySceneId[rs.sceneId] }
          : rs.clipDurationSec !== undefined
            ? { clipDurationSec: rs.clipDurationSec }
            : {}),
        ...(asset?.contentHash && { imageSha256: asset.contentHash }),
        frameStart: rs.frameStart,
        frameEndExclusive: rs.frameStart + rs.frameCount,
      };
    }),
  };

  await fs.mkdir(path.dirname(params.sceneMappingPath), { recursive: true });
  await fs.writeFile(params.sceneMappingPath, JSON.stringify(sceneMapping, null, 2), 'utf8');

  return {
    videoPath: remotionRes.videoPath,
    durationSeconds: remotionRes.durationSeconds,
    srtPath: params.subtitlesPath,
    sceneMapping,
    silenceWindows,
    persistedSfxCues,
    usedBedTracks: remotionRes.usedBedTracks,
    sfxCostUsd,
  };
}

export async function runPathBVideoGenerationStage(runId: string): Promise<PipelineRun> {
  const run = await findPipelineRunById(runId);
  if (!run) throw new Error(`PipelineRun ${runId} not found`);
  const channel = await findChannelById(run.channelId);
  if (!channel) throw new Error(`Channel ${run.channelId} not found`);

  const gate1Stage = await findLatestAttempt(runId, 'gate1');
  if (!gate1Stage || gate1Stage.status !== 'completed' || !gate1Stage.output) {
    throw new Error(`PipelineRun ${runId} has no completed gate1 output — cannot generate video`);
  }
  const gate1Out = gate1Stage.output as {
    outcome?: string;
    sanctionedScriptText?: string;
    chapters?: ScriptChapter[];
  };
  if (gate1Out.outcome !== 'approve' && gate1Out.outcome !== 'edit') {
    throw new Error(`PipelineRun ${runId} gate1 outcome '${gate1Out.outcome}' did not approve production`);
  }
  const scriptText = gate1Out.sanctionedScriptText;
  const chapters = gate1Out.chapters;
  if (!scriptText || !chapters?.length) {
    throw new Error(`PipelineRun ${runId} gate1 output is missing sanctionedScriptText or chapters`);
  }

  await updatePipelineRun(runId, { status: 'running', currentStage: 'video_generation' });
  const preflightBlocked = await preflightGate(run, 'video_generation');
  if (preflightBlocked) return preflightBlocked;

  const previousAttempt = await findLatestAttempt(runId, 'video_generation');
  const attemptNumber = previousAttempt ? previousAttempt.attemptNumber + 1 : 1;
  const config = await loadResolvedConfig(run);
  const resolvedVoice = config.audioDefaultVoice;

  const stageInput = {
    scriptText,
    brandAssets: channel.brandAssets,
    resolvedVoice,
    videoKind: 'long' as const,
  };

  const budget = await checkBudget(run.tenantId, channel.id, channel.platform);
  if (!budget.ok) {
    const budgetText = describeBudgetRefusal(budget);
    await createSkippedStageAttempt({
      pipelineRunId: runId,
      stageName: 'video_generation',
      attemptNumber,
      input: stageInput,
      reason: budgetText,
    });
    return updatePipelineRun(runId, {
      status: 'needs_attention',
      lastError: `Video Generation refused: ${budgetText}`,
    });
  }

  const stage = await createStageAttempt({
    pipelineRunId: runId,
    stageName: 'video_generation',
    attemptNumber,
    input: stageInput,
  });

  const signal = getRunAbortSignal(runId);

  try {
    await assertRunSpendCeiling(run);
    assertNotCancelled(runId, signal);

    const profileVersion = run.profileVersionId
      ? await findProfileVersionById(run.profileVersionId)
      : await findActiveProfileForChannel(run.channelId);
    let bible =
      (await loadRunProductionBible(run)) ??
      ProductionBibleSchema.parse({
        version: 1 as const,
        runId: run.id,
        targetSeconds: config.targetSeconds,
        channelProfile: profileVersion?.data ?? {},
      });

    bible.script = scriptOutputToBibleScript({ scriptText, chapters }, 'approved', {
      drafts: bible.script?.drafts,
    });

    const isVisualStub =
      env.MEDIA_STUB === '1' || env.AI_VIDEO_STUB === '1' || process.env.VIDEO_REVIEW_STUB === '1';
    const isMediaStub = env.MEDIA_STUB === '1';
    const effectiveCap = resolveEffectiveRetryAllowanceUsd(run);

    // 1. Visual Director
    const visualRes = await planVisualsForBible({
      bible,
      defaultVideoModel: 'veo-lite',
      stub: isVisualStub,
      channelMemory: bible.channelMemory ?? null,
      retryGuard: makeLlmRetryGuard(run),
      beforeCall: async () => {
        assertNotCancelled(runId, signal);
        await assertRunSpendCeiling(run);
      },
      onCall: async (llm, chapterIndex) => {
        await recordLlmCalls({ run, stageId: stage.id, agent: 'visual-director', calls: [llm], metadata: { chapterIndex } });
        await emitHeartbeat(stage.id, { phase: 'visual_director', chapterIndex });
      },
    });
    bible = { ...bible, visualPlan: visualRes.visualPlan };
    await persistRunProductionBible(run, bible);

    // 2. Audio Director + Narration
    assertNotCancelled(runId, signal);
    const useElevenLabs = Boolean(env.ELEVENLABS_API_KEY) && !isMediaStub;
    const ttsProvider: MediaProvider = useElevenLabs ? 'elevenlabs' : resolveMediaPurpose('tts').provider;
    const transcriptionProvider: MediaProvider = useElevenLabs
      ? 'elevenlabs'
      : resolveMediaPurpose('transcription').provider;
    const validMoods = new Set<MoodTag>(['upbeat', 'calm', 'mysterious', 'inspirational', 'tense']);
    const defaultMoodTag =
      config.audioDefaultMoodTag && validMoods.has(config.audioDefaultMoodTag as MoodTag)
        ? (config.audioDefaultMoodTag as MoodTag)
        : null;

    const audioPlan = planAudioDirection({
      storyArchitecture: bible.storyArchitecture,
      chapters,
      visualPlan: bible.visualPlan,
      presetKey: config.direction.presetKey,
      defaultVoice: resolvedVoice,
      defaultMoodTag,
      ttsProvider,
      transcriptionProvider,
      seed: run.id,
    });
    bible = applyAudioDirectionToBible(bible, audioPlan);

    const runDir = path.join(DATA_DIR, 'videos', runId);
    const narrationAudioPath = path.join(runDir, `${attemptNumber}.narration.mp3`);
    const narrationWorkDir = path.join(runDir, 'narration-work');
    const resolvedTtsModel = resolveMediaPurpose(
      'tts',
      audioPlan.voice,
      audioPlan.ttsProvider,
      config.audioTtsModelTier,
    ).model;
    const resolvedSttModel = resolveMediaPurpose('transcription', audioPlan.voice, audioPlan.transcriptionProvider).model;

    const narration = await narrateChapters({
      chapters,
      voice: audioPlan.voice,
      presetKey: config.direction.presetKey,
      direction: config.direction.parts.persona,
      ttsProvider: audioPlan.ttsProvider,
      ttsModelTier: config.audioTtsModelTier,
      transcriptionProvider: audioPlan.transcriptionProvider,
      chapterDirections: audioPlan.chapters.map((ch) => ({
        direction: ch.deliveryCue,
        voiceSettings: ch.voiceSettings,
        gapBeforeSec: ch.gapBeforeSec,
      })),
      passChunkContext: true,
      allowOpenAiFallback: false,
      workDir: narrationWorkDir,
      outputPath: narrationAudioPath,
      signal,
      onPaid: async (paid) => {
        assertNotCancelled(runId, signal);
        if (paid.ttsCostUsd > 0) {
          await insertUsageEvent({
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: stage.id,
            agent: 'video-generation',
            provider: audioPlan.ttsProvider,
            model: resolvedTtsModel,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: paid.ttsCostUsd.toFixed(6),
            metadata: { part: 'tts', chapterIndex: paid.chapterIndex },
          });
        }
        if (paid.transcriptionCostUsd > 0) {
          await insertUsageEvent({
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: stage.id,
            agent: 'video-generation',
            provider: audioPlan.transcriptionProvider,
            model: resolvedSttModel,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: paid.transcriptionCostUsd.toFixed(6),
            metadata: { part: 'transcription', chapterIndex: paid.chapterIndex },
          });
        }
        await emitHeartbeat(stage.id, { phase: 'narration', chapterIndex: paid.chapterIndex });
      },
    });

    await emitHeartbeat(stage.id, { phase: 'narration_complete', durationSeconds: narration.durationSeconds });
    assertNotCancelled(runId, signal);
    await assertRunSpendCeiling(run);

    // 3. Asset Router (Stills + Diagrams + Selective Generative Video)
    const priorSpentUsd = await sumCommittedRunSpendUsd(runId);
    const assetRes = await resolveAssetsForVisualPlan(bible, {
      stub: isMediaStub || env.AI_VIDEO_STUB === '1',
      maxRunCostUsd: effectiveCap,
      priorSpentUsd,
      videoCacheDir: path.join(runDir, 'video-clips'),
      stillsCacheDir: path.join(runDir, 'stills'),
      // P4-T4 (AC3): identical (prompt, model, size, quality, refs) stills are reused across this channel's runs.
      sharedStillsCacheDir: sharedStillsCacheDir(run.channelId),
      signal,
      onProgress: (p) => {
        void emitHeartbeat(stage.id, { phase: `asset_${p.stage}`, done: p.done, total: p.total }).catch(() => undefined);
      },
      onSpend: async (deltaUsd, kind) => {
        if (deltaUsd <= 0) return;
        await insertUsageEvent({
          tenantId: run.tenantId,
          channelId: run.channelId,
          pipelineRunId: runId,
          stageId: stage.id,
          agent: kind === 'video' ? 'ai-video' : 'video-generation',
          provider: kind === 'video' ? 'fal' : 'openai',
          model: kind === 'video' ? 'veo-lite' : resolveAiVisualsPurpose('still-generation').model,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: deltaUsd.toFixed(6),
          metadata: { part: kind === 'still' ? 'still' : 'video-clip' },
        });
      },
    });
    bible = applyAssetRouterResultToBible(bible, assetRes);

    const chapterBedTracks = audioPlan.chapters
      .map((ch, idx) => {
        if (!ch.bedTrack) return null;
        const timing = narration.chapterTimings[idx];
        return {
          chapterIndex: ch.chapterIndex,
          startSec: timing?.startSec ?? 0,
          endSec: timing?.endSec ?? narration.durationSeconds,
          track: ch.bedTrack,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const outputMp4Path = path.join(runDir, `${attemptNumber}.mp4`);
    const subtitlesPath = path.join(runDir, `${attemptNumber}.srt`);
    const sceneMappingPath = path.join(runDir, `${attemptNumber}.scene-mapping.json`);

    const rendered = await buildAndRenderFromBible({
      run,
      stageId: stage.id,
      attemptNumber,
      bible,
      chapters,
      scriptText,
      narrationAudioPath: narration.audioPath,
      narrationDurationSec: narration.durationSeconds,
      chapterTimings: narration.chapterTimings,
      validatedWords: narration.words,
      chapterBedTracks,
      palette: config.visualCardPalette,
      visualSkin: config.visualSkin,
      targetSecondsPerStill: config.visualSecondsPerStill,
      presetKey: config.direction.presetKey,
      outputMp4Path,
      subtitlesPath,
      sceneMappingPath,
      signal,
    });

    const chunkPaths = narration.chunks.map((c) => c.audioPath);
    bible.renderedAssets = {
      narrationSegments: narration.chapterTimings.map((ct, idx) => ({
        chapterIndex: idx,
        title: ct.title,
        startSec: ct.startSec,
        endSec: ct.endSec,
        audioPath: narration.audioPath,
        chunkPaths,
        ...(audioPlan.chapters[idx]?.moodTag && { moodTag: audioPlan.chapters[idx].moodTag }),
      })),
      wordTimestamps: narration.words as unknown as Array<Record<string, unknown>>,
      shotAssets: assetRes.shotAssets,
      musicTracks: chapterBedTracks.map((cb) => ({
        chapterIndex: cb.chapterIndex,
        startSec: cb.startSec,
        endSec: cb.endSec,
        id: cb.track.id,
        moodTag: cb.track.moodTag,
        label: cb.track.label,
        filePath: cb.track.filePath,
        license: cb.track.license,
      })),
      sfxCues: rendered.persistedSfxCues,
    };

    const totalCostUsd = await sumCommittedRunSpendUsd(runId);
    bible.finalArtifact = {
      mp4Path: rendered.videoPath,
      srtPath: rendered.srtPath,
      totalCostUsd,
    };
    await persistRunProductionBible(run, bible);

    let r2DraftKey: string | undefined;
    let r2SubtitlesKey: string | undefined;
    if (isR2Configured()) {
      const prefix = `videos/${env.NODE_ENV}/drafts/${run.tenantId}/${runId}/${attemptNumber}`;
      try {
        await uploadToR2({ key: `${prefix}.mp4`, filePath: rendered.videoPath, contentType: 'video/mp4' });
        r2DraftKey = `${prefix}.mp4`;
        await uploadToR2({ key: `${prefix}.srt`, filePath: rendered.srtPath, contentType: 'application/x-subrip' });
        r2SubtitlesKey = `${prefix}.srt`;
      } catch (err) {
        console.warn(`[path-b] run ${runId}: draft R2 upload failed (non-blocking): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const aiStillCount = assetRes.shotAssets.filter((s) => s.strategy === 'ai-still').length;
    const stageOutput = {
      videoPath: rendered.videoPath,
      subtitlesPath: rendered.srtPath,
      ...(r2DraftKey && { r2DraftKey }),
      ...(r2SubtitlesKey && { r2SubtitlesKey }),
      durationSeconds: rendered.durationSeconds,
      chapterTimings: narration.chapterTimings,
      narrationAudioPath: narration.audioPath,
      narrationDurationSeconds: narration.durationSeconds,
      plan: {
        visualSource: 'hybrid' as const,
        longScenes: rendered.sceneMapping.scenes,
      },
      metadata: {
        visualSource: 'hybrid' as const,
        aiVisualsStillCount: aiStillCount,
        generativeVideoSeconds: assetRes.generativeVideoSecondsUsed,
        renderer: 'remotion' as const,
        bedTracks: rendered.usedBedTracks,
      },
    };

    return await prisma.$transaction(async (tx) => {
      await completeStage(stage.id, stageOutput, tx);
      return updatePipelineRun(
        runId,
        {
          currentStage: 'video_review',
          lastError: null,
        },
        tx,
      );
    });
  } catch (error) {
    return handlePathBStageFailure(stage.id, runId, error);
  }
}

export async function runPathBVideoReviewStage(runId: string): Promise<PipelineRun> {
  const run = await findPipelineRunById(runId);
  if (!run) throw new Error(`PipelineRun ${runId} not found`);
  const channel = await findChannelById(run.channelId);
  if (!channel) throw new Error(`Channel ${run.channelId} not found`);

  const videoGenStage = await findLatestAttempt(runId, 'video_generation');
  if (!videoGenStage || videoGenStage.status !== 'completed' || !videoGenStage.output) {
    throw new Error(`PipelineRun ${runId} has no completed video_generation output — cannot run video_review`);
  }
  const videoOutput = videoGenStage.output as {
    videoPath?: string;
    subtitlesPath?: string;
    r2DraftKey?: string;
    r2SubtitlesKey?: string;
    narrationAudioPath?: string;
    narrationDurationSeconds?: number;
    chapterTimings?: RepairChapterTiming[];
    plan?: { visualSource?: string };
  };
  if (!videoOutput.videoPath) {
    throw new Error(`PipelineRun ${runId} video_generation output has no videoPath`);
  }

  const gate1Stage = await findLatestAttempt(runId, 'gate1');
  const gate1Out = (gate1Stage?.output ?? {}) as {
    sanctionedScriptText?: string;
    chapters?: ScriptChapter[];
  };
  if (!gate1Out.sanctionedScriptText) {
    throw new Error(`PipelineRun ${runId} has no sanctionedScriptText from gate1`);
  }

  await updatePipelineRun(runId, { status: 'running', currentStage: 'video_review' });

  const previousAttempt = await findLatestAttempt(runId, 'video_review');
  const attemptNumber = previousAttempt ? previousAttempt.attemptNumber + 1 : 1;
  const stage = await createStageAttempt({
    pipelineRunId: runId,
    stageName: 'video_review',
    attemptNumber,
    input: {
      videoPath: videoOutput.videoPath,
      topic: run.intakeParsed?.topic ?? 'Explainer',
      visualSource: 'hybrid',
    },
  });

  const signal = getRunAbortSignal(runId);

  try {
    assertNotCancelled(runId, signal);
    const config = await loadResolvedConfig(run);
    const runDir = path.join(DATA_DIR, 'videos', runId);
    const sceneMappingPath = path.join(runDir, `${videoGenStage.attemptNumber}.scene-mapping.json`);
    const sceneMapping = await fs
      .readFile(sceneMappingPath, 'utf8')
      .then((text) => JSON.parse(text))
      .catch(() => ({ version: 1, fps: 30, scenes: [] }));

    let bible =
      (await loadRunProductionBible(run)) ??
      ProductionBibleSchema.parse({
        version: 1 as const,
        runId: run.id,
        targetSeconds: config.targetSeconds,
        channelProfile: {},
      });

    const isStub = process.env.VIDEO_REVIEW_STUB === '1' || env.MEDIA_STUB === '1';
    const initialCritic = await evaluateExplainerVideo(bible, videoOutput.videoPath, {
      stub: isStub,
      direction: config.direction,
      retryGuard: makeLlmRetryGuard(run),
      scriptText: gate1Out.sanctionedScriptText,
      sceneMapping,
      narrationSeconds: videoOutput.narrationDurationSeconds,
      enforceLongShotPacing: true,
    });

    await recordLlmCalls({ run, stageId: stage.id, agent: 'multimodal-video-critic', calls: initialCritic.llmCalls });
    await emitHeartbeat(stage.id, { phase: 'initial_critic_done', verdict: initialCritic.verdict.verdict });

    let finalVerdict: MultimodalCriticVerdict = initialCritic.verdict;
    let finalMp4Path = videoOutput.videoPath;
    let finalSrtPath = videoOutput.subtitlesPath;
    let finalAudioDefects = initialCritic.audioDefects;
    let finalDeterministicPassed = initialCritic.deterministic.passed;

    const hasBlocking = finalVerdict.defects.some((d) => d.severity === 'blocking');
    const allowanceCap = resolveEffectiveRetryAllowanceUsd(run);
    const priorSpent = await sumCommittedRunSpendUsd(runId);

    if (
      !isStub &&
      hasBlocking &&
      finalVerdict.verdict !== 'pass' &&
      videoOutput.narrationAudioPath &&
      gate1Out.chapters?.length
    ) {
      const validatedWords = (bible.renderedAssets?.wordTimestamps ?? []) as unknown as TranscriptSegment[];
      const chapterTimings = videoOutput.chapterTimings ?? [];
      const chapterBedTracks = (bible.renderedAssets?.musicTracks ?? [])
        .map((m) => {
          const item = m as { chapterIndex?: number; startSec?: number; endSec?: number; id?: string; moodTag?: string; label?: string; filePath?: string; license?: string };
          if (!item.id || !item.filePath) return null;
          return {
            chapterIndex: item.chapterIndex ?? 0,
            startSec: item.startSec ?? 0,
            endSec: item.endSec ?? (videoOutput.narrationDurationSeconds ?? 600),
            track: {
              id: item.id,
              moodTag: item.moodTag ?? 'calm',
              label: item.label ?? item.id,
              filePath: item.filePath,
              license: item.license ?? 'royalty-free',
            } as import('../audio-bed').AudioBedTrack,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const repairRes = await runSurgicalRepairLoop(
        bible,
        async (rCtx) => {
          assertNotCancelled(runId, signal);
          await assertRunSpendCeiling(run);
          const repairMp4 = path.join(runDir, `${videoGenStage.attemptNumber}.r${rCtx.round}.mp4`);
          const repairSrt = path.join(runDir, `${videoGenStage.attemptNumber}.r${rCtx.round}.srt`);
          const repairMapPath = path.join(runDir, `${videoGenStage.attemptNumber}.r${rCtx.round}.scene-mapping.json`);
          const nextNarrPath = rCtx.narrationAudioPath ?? videoOutput.narrationAudioPath!;
          const nextTimings = rCtx.chapterTimings ?? chapterTimings;
          const nextWords = rCtx.words ?? validatedWords;
          const nextDur =
            nextTimings[nextTimings.length - 1]?.endSec ?? videoOutput.narrationDurationSeconds ?? config.targetSeconds;

          const rendered = await buildAndRenderFromBible({
            run,
            stageId: stage.id,
            attemptNumber: videoGenStage.attemptNumber,
            bible: rCtx.bible,
            chapters: gate1Out.chapters!,
            scriptText: gate1Out.sanctionedScriptText!,
            narrationAudioPath: nextNarrPath,
            narrationDurationSec: nextDur,
            chapterTimings: nextTimings,
            validatedWords: nextWords,
            chapterBedTracks,
            palette: config.visualCardPalette,
            visualSkin: config.visualSkin,
            targetSecondsPerStill: config.visualSecondsPerStill,
            presetKey: config.direction.presetKey,
            outputMp4Path: repairMp4,
            subtitlesPath: repairSrt,
            sceneMappingPath: repairMapPath,
            signal,
          });

          const reEval = await evaluateExplainerVideo(rCtx.bible, rendered.videoPath, {
            stub: false,
            direction: config.direction,
            retryGuard: makeLlmRetryGuard(run),
            scriptText: gate1Out.sanctionedScriptText,
            transcriptWords: nextWords,
            chunkPaths: rCtx.chunkPaths,
            sceneMapping: rendered.sceneMapping as never,
            narrationSeconds: nextDur,
            enforceLongShotPacing: true,
          });
          await recordLlmCalls({ run, stageId: stage.id, agent: 'multimodal-video-critic', calls: reEval.llmCalls });
          await emitHeartbeat(stage.id, {
            phase: 'surgical_repair_round',
            round: rCtx.round,
            verdict: reEval.verdict.verdict,
          });
          finalAudioDefects = reEval.audioDefects;
          return {
            mp4Path: rendered.videoPath,
            srtPath: rendered.srtPath,
            verdict: reEval.verdict,
            deterministicPassed: reEval.deterministic.passed,
            criticCostUsd: reEval.totalCostUsd,
            sceneMapping: rendered.sceneMapping as never,
            narrationAudioPath: nextNarrPath,
            chapterTimings: nextTimings,
            words: nextWords,
            chunkPaths: rCtx.chunkPaths,
          };
        },
        {
          maxRepairLoops: MAX_VIDEO_REPAIR_LOOPS,
          maxRunCostUsd: allowanceCap ?? env.LONGFORM_MAX_RUN_USD_LIMIT,
          priorSpentUsd: priorSpent,
          initialRenderResult: {
            mp4Path: videoOutput.videoPath,
            srtPath: videoOutput.subtitlesPath,
            verdict: initialCritic.verdict,
            deterministicPassed: initialCritic.deterministic.passed,
            criticCostUsd: initialCritic.totalCostUsd,
            sceneMapping,
            narrationAudioPath: videoOutput.narrationAudioPath,
            chapterTimings,
            words: validatedWords,
          },
          chapters: gate1Out.chapters,
          chapterTimings,
          voice: config.audioDefaultVoice,
          ttsModelTier: config.audioTtsModelTier ?? undefined,
          presetKey: config.direction.presetKey,
          audioWorkDir: path.join(runDir, 'narration-work'),
        },
      );

      bible = repairRes.bible;
      finalVerdict = repairRes.bestCut.verdict;
      finalMp4Path = repairRes.bestCut.mp4Path;
      finalSrtPath = repairRes.bestCut.srtPath ?? videoOutput.subtitlesPath;
      finalDeterministicPassed = repairRes.bestCut.verdict.deterministicPassed ?? finalDeterministicPassed;

      if (finalMp4Path !== videoOutput.videoPath) {
        await patchStageOutput(videoGenStage.id, {
          videoPath: finalMp4Path,
          ...(finalSrtPath && { subtitlesPath: finalSrtPath }),
          pathBRepairHistory: repairRes.history,
        });
        await fs
          .writeFile(
            path.join(runDir, `${videoGenStage.attemptNumber}.mp4`),
            await fs.readFile(finalMp4Path),
          )
          .catch(() => undefined);
      }
    }

    const totalCostUsd = await sumCommittedRunSpendUsd(runId);
    bible.finalArtifact = {
      mp4Path: finalMp4Path,
      ...(finalSrtPath && { srtPath: finalSrtPath }),
      totalCostUsd,
    };
    await persistRunProductionBible(run, bible);

    const artifacts = await prepareLongFormGate2Artifacts({
      runId,
      tenantId: run.tenantId,
      attemptNumber: videoGenStage.attemptNumber,
      videoPath: finalMp4Path,
      videoGenOutput: {
        ...videoOutput,
        subtitlesPath: finalSrtPath,
      },
    });
    const chapterList = buildChapterList(videoOutput.chapterTimings);

    const passed = finalVerdict.verdict === 'pass' || finalVerdict.verdict === 'stub_pass';
    const blockingDefects = finalVerdict.defects.filter((d) => d.severity === 'blocking');
    const optionalDefects = finalVerdict.defects.filter((d) => d.severity !== 'blocking');

    const visualDefects = blockingDefects.map((d) => ({
      ...(d.beatId && { sceneId: d.beatId }),
      ...(d.timestampSec !== undefined && { timestampSeconds: d.timestampSec }),
      kind: d.category,
      reason: d.detail,
    }));
    const optionalSuggestions = optionalDefects.map((d) => ({
      ...(d.beatId && { sceneId: d.beatId }),
      ...(d.timestampSec !== undefined && { timestampSeconds: d.timestampSec }),
      message: d.detail,
    }));
    const classification = !passed
      ? 'material_defect'
      : optionalSuggestions.length > 0
        ? 'optional_only'
        : 'clean';

    const reviewStageOutput = {
      verdict: passed ? 'pass' : 'fail',
      classification,
      rationale: finalVerdict.rationale,
      visualDefects,
      optionalSuggestions,
      audioDefects: finalAudioDefects,
      deterministicPassed: finalDeterministicPassed,
      ...(finalVerdict.dimensionScores && { dimensionScores: finalVerdict.dimensionScores }),
      previewPath: artifacts.previewPath,
      srtPath: artifacts.srtPath,
      ...(artifacts.r2PreviewKey && { r2PreviewKey: artifacts.r2PreviewKey }),
      ...(artifacts.r2SrtKey && { r2SrtKey: artifacts.r2SrtKey }),
      ...(!chapterList.ok && { chapterWarning: chapterList.warning }),
    };

    const autoApprove = passed && channel.approvalGateConfig.gate2Enabled === false;
    const defaultPrivacy = channel.defaultPrivacyStatus ?? 'private';

    return await prisma.$transaction(async (tx) => {
      await completeStage(stage.id, reviewStageOutput, tx);
      await insertReviewLog(
        {
          tenantId: run.tenantId,
          channelId: run.channelId,
          pipelineRunId: runId,
          stageId: stage.id,
          agent: 'video-review',
          verdict: passed ? 'pass' : 'fail',
          rationale: finalVerdict.rationale,
        },
        tx,
      );
      if (autoApprove) {
        const prevGate2 = await findLatestAttempt(runId, 'gate2');
        const gate2 =
          prevGate2?.status === 'running'
            ? prevGate2
            : await createStageAttempt(
                {
                  pipelineRunId: runId,
                  stageName: 'gate2',
                  attemptNumber: (prevGate2?.attemptNumber ?? 0) + 1,
                  input: { videoPath: finalMp4Path, verdict: 'pass', rationale: finalVerdict.rationale },
                },
                tx,
              );
        await completeStage(gate2.id, { outcome: 'approve', privacyStatus: defaultPrivacy }, tx);
        await insertReviewLog(
          {
            tenantId: run.tenantId,
            channelId: run.channelId,
            pipelineRunId: runId,
            stageId: gate2.id,
            agent: 'system',
            verdict: 'auto-approve',
            rationale: 'Gate 2 disabled for this channel — automatically approved Path B Explainer video.',
          },
          tx,
        );
      }
      return updatePipelineRun(
        runId,
        {
          status: autoApprove ? 'running' : 'paused_gate2',
          currentStage: autoApprove ? 'publishing' : 'gate2',
          lastError: null,
        },
        tx,
      );
    });
  } catch (error) {
    return handlePathBStageFailure(stage.id, runId, error);
  }
}

export function clearStageMappingForTests(_stageName?: StageName): void {
  // No-op module helper reserved for Path B stage lifecycle symmetry.
}
