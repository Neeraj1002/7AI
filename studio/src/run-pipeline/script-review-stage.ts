import { prisma } from '../models/prisma-client';
import { z } from 'zod';
import { findPipelineRunById, updatePipelineRun } from '../models/repositories/pipeline-run.repository';
import { findChannelById } from '../models/repositories/channel.repository';
import { createStageAttempt, completeStage, findLatestAttempt, findLatestCompletedAttempt, recordScriptReviewReceipt } from '../models/repositories/pipeline-stage.repository';
import { insertUsageEvent } from '../models/repositories/usage-event.repository';
import { insertReviewLog } from '../models/repositories/review-log.repository';
import { ScriptGenerationStoredSchema } from '../agents/script-generation';
import { reviewScript } from '../agents/script-review';
import { ReviewResultSchema, readReviewResult, reviewResultFromReply, scriptReviewIdentity } from '../agents/script-review/review-result';
import { formatScriptReview } from '../agents/script-review/presentation';
import { ScriptContextSchema, type ScriptContext } from '../content-evidence/script-context';
import { reviewAngleSnapshot, reviewEvidenceSnapshot } from '../content-evidence/stage-snapshot';
import { resolveBriefParts } from '../intake/brief-sections';
import { REASON_LABELS } from '../story-tests/script-check';
import { notRunScriptCheck } from '../story-tests/run-script-check';
import type { StoredScriptCheck } from '../story-tests/schemas';
import { chosenAngleOf, readStoredScriptCheck, readStoredStoryTests } from '../story-tests/view';
import { loadResolvedConfig } from './resolved-config';
import { failureUsageEvents, failureOutputFromError, llmUsageRows, type FailureUsageFields } from './stage-failure';
import { runScriptCheckForRun, type PartBUsageRow } from './story-tests-stage';
import { makeLlmRetryGuard } from './llm-retry-guard';
import { resolvePendingApproval } from '../notifications';
import type { PipelineRun, PipelineStage } from '../types';

export class ScriptReviewConflict extends Error {}
const pending = new Map<string, Promise<PipelineRun>>();
export const scriptReviewInProgress = (runId: string): boolean => pending.has(runId);
export async function scriptReviewBudgetReason(run: PipelineRun): Promise<string | null> {
  try { return await makeLlmRetryGuard(run)({ purpose: 'script-review', reason: 'transient', unbookedCostUsd: 0 }); }
  catch (error) { return error instanceof Error ? error.message : 'The review budget could not be checked. Try again.'; }
}

type Retry = { generationAttemptId: string; reviewAttemptId: string };
const ReceiptUsageRowSchema = z.object({
  provider: z.string(),
  model: z.string(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  costUsd: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const ReceiptSchema = z.object({
  result: ReviewResultSchema,
  usage: z.array(ReceiptUsageRowSchema),
  diagnostic: z.record(z.string(), z.unknown()),
  storyTest: z.custom<StoredScriptCheck>().optional(),
  partBUsage: z.array(ReceiptUsageRowSchema.extend({ agent: z.string() })).optional(),
});
export function runScriptReviewStage(runId: string): Promise<PipelineRun> { return start(runId); }
export function retryScriptReviewStage(runId: string, retry: Retry): Promise<PipelineRun> { return start(runId, retry); }

function start(runId: string, retry?: Retry): Promise<PipelineRun> {
  const existing = pending.get(runId);
  if (existing) return existing;
  const work = execute(runId, retry).finally(() => { pending.delete(runId); });
  pending.set(runId, work);
  return work;
}

function belongsTo(stage: PipelineStage, generationId: string, scriptText: string): boolean {
  const input = stage.input;
  if (typeof input?.generationAttemptId === 'string') return input.generationAttemptId === generationId;
  // Pre-contract history must never acquire another automatic paid assessment.
  return !input?.scriptText || input.scriptText === scriptText;
}

async function execute(runId: string, retry?: Retry): Promise<PipelineRun> {
  const run = await findPipelineRunById(runId);
  if (!run) throw new Error(`PipelineRun ${runId} not found`);
  if (run.profileVersionId) {
    const pathB = await import('./path-b-explainer');
    if (await pathB.isPathBExplainerRun(run)) {
      return pathB.runPathBScriptReviewStage(runId, retry);
    }
  }
  const channel = await findChannelById(run.channelId);
  if (!channel) throw new Error(`Channel ${run.channelId} not found`);
  const generation = await findLatestCompletedAttempt(runId, 'script_generation');
  if (!generation?.output) throw new Error('A saved script is required before review');
  const script = ScriptGenerationStoredSchema.parse(generation.output);
  const previous = await findLatestAttempt(runId, 'script_review');
  const same = previous && belongsTo(previous, generation.id, script.scriptText);
  if (retry) {
    if (run.status !== 'paused_gate1' || generation.id !== retry.generationAttemptId || !same) throw new ScriptReviewConflict('The script or run changed. Refresh this run.');
    // A repeated request carries the original attempt id, even after completion.
    if (previous.input?.retryOf === retry.reviewAttemptId) return run;
    if (previous.id !== retry.reviewAttemptId || readReviewResult(previous.output)?.outcome !== 'unavailable') throw new ScriptReviewConflict('This review is not available for retry. Refresh this run.');
  } else if (same && previous.status === 'completed') {
    // Historical stage/run writes were not always atomic. Reconcile without
    // billing another review or duplicating its log.
    return run.currentStage === 'script_review'
      ? updatePipelineRun(runId, { status: 'paused_gate1', currentStage: 'gate1' }) : run;
  }

  const identity = scriptReviewIdentity(generation.id, script.scriptText);
  const unavailable = () => reviewResultFromReply(generation.id, script.scriptText, undefined, false);
  const config = await loadResolvedConfig(run);
  const evidence = reviewEvidenceSnapshot(generation.input, generation.output);
  const input = generation.input ?? {};
  const intake = await findLatestCompletedAttempt(runId, 'intake');
  const pinnedAngle = chosenAngleOf(intake?.output);
  const storyTestsActive = readStoredStoryTests(intake?.output) !== null;
  const resolvedBriefText = evidence.evidence || evidence.briefText === undefined
    ? evidence.briefText
    : resolveBriefParts({ briefText: evidence.briefText, intakeParsed: run.intakeParsed }).narrativeBrief;
  const scriptContext: ScriptContext = input.scriptContext !== undefined ? ScriptContextSchema.parse(input.scriptContext) : ScriptContextSchema.parse({
    version: 1, direction: input.direction, styleGuide: typeof input.styleGuide === 'string' ? input.styleGuide : null,
    requirements: Array.isArray(input.constraints) ? input.constraints : [],
    chosenAngle: reviewAngleSnapshot(input, pinnedAngle),
    factPolicy: evidence.factPolicy ?? (config.videoKind === 'long' ? 'brief-only' : config.factPolicy),
    permittedInvention: null, audienceGuidance: null,
  });
  const stageInput = { generationAttemptId: generation.id, scriptHash: identity.scriptHash, scriptText: script.scriptText,
    captions: script.captions, nicheDescription: channel.nicheDescription, scriptContext,
    direction: scriptContext.direction, styleGuide: scriptContext.styleGuide,
    factPolicy: scriptContext.factPolicy,
    ...(resolvedBriefText !== undefined && { briefText: resolvedBriefText }),
    ...(evidence.evidence && { evidence: evidence.evidence }), evidenceProvenance: evidence.provenance,
    targetSeconds: typeof input.targetSeconds === 'number' ? input.targetSeconds : config.targetSeconds,
    bannedOpeners: Array.isArray(input.bannedOpeners) ? input.bannedOpeners as string[] : [],
    bannedEndings: Array.isArray(input.bannedEndings) ? input.bannedEndings as string[] : [],
    videoKind: input.videoKind === 'long' ? 'long' as const : config.videoKind,
    chapterTitles: script.chapters?.map(chapter => chapter.title),
    ...(retry && { retryOf: retry.reviewAttemptId }),
  };

  // Persist the claim BEFORE sending. The unique run/stage/attempt key makes a
  // concurrent claimant fail before dispatch. A crash after this point is unknown.
  const budgetReason = await scriptReviewBudgetReason(run);
  if (retry && budgetReason) throw new ScriptReviewConflict(budgetReason);
  let stage: PipelineStage;
  if (!retry && same) stage = previous;
  else {
    try { stage = await createStageAttempt({ pipelineRunId: runId, stageName: 'script_review',
      attemptNumber: (previous?.attemptNumber ?? 0) + 1, input: stageInput }); }
    catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw new ScriptReviewConflict('A script review was already started. Refresh this run.');
      throw error;
    }
  }

  let output = unavailable();
  let diagnostic: Record<string, unknown> = {};
  let usage: FailureUsageFields[] = [];
  let storyTest: StoredScriptCheck | undefined;
  let partBUsage: PartBUsageRow[] = [];
  const promiseUsed = pinnedAngle ? { title: pinnedAngle.title, promise: pinnedAngle.promise } : null;
  const receipt = ReceiptSchema.safeParse(stage.output?.reviewReceipt);
  if (!retry && same && receipt.success && receipt.data.result.generationAttemptId === generation.id && receipt.data.result.scriptHash === identity.scriptHash) {
    output = receipt.data.result; usage = receipt.data.usage; diagnostic = receipt.data.diagnostic;
    storyTest = receipt.data.storyTest; partBUsage = receipt.data.partBUsage ?? [];
  } else if (!retry && same) {
    diagnostic = { dispatchUncertain: true, unavailableReason: 'The previous review may already have been sent. Its outcome is unknown. A retry uses another paid review call.' };
  } else if (budgetReason) {
    diagnostic = { unavailableReason: budgetReason, budgetBlocked: true };
    if (storyTestsActive) {
      storyTest = notRunScriptCheck({ scriptText: script.scriptText, format: stageInput.videoKind, promiseUsed, reason: budgetReason });
    }
  } else {
    // Deliberately no outer retry wrapper. The agent/client also allow zero extras.
    try {
      const result = await reviewScript(stageInput);
      usage = result.calls.flatMap(llmUsageRows);
      output = result.output;
    } catch (error) {
      usage = failureUsageEvents(error);
      diagnostic = { ...failureOutputFromError(error), unavailableReason: error instanceof Error ? error.message : String(error) };
    }
    if (storyTestsActive && output.outcome !== 'unavailable') {
      const existingCheck = retry && same ? readStoredScriptCheck(previous.output) : null;
      if (existingCheck && existingCheck.status === 'ran' && existingCheck.scriptHash === identity.scriptHash) {
        storyTest = existingCheck;
      } else {
        const partB = await runScriptCheckForRun({
          run,
          channel,
          scriptText: script.scriptText,
          format: stageInput.videoKind,
          persona: config.readerPersona,
          promiseUsed,
        });
        storyTest = partB.storyTest;
        partBUsage = partB.usageRows;
      }
    }
    await recordScriptReviewReceipt(stage.id, {
      result: output,
      usage,
      diagnostic,
      ...(storyTest && { storyTest }),
      ...(partBUsage.length && { partBUsage }),
    });
  }
  // A late result cannot overwrite a newer human-authorized attempt.
  const latest = await findLatestAttempt(runId, 'script_review');
  const superseded = latest && latest.id !== stage.id;
  const proseWarnings = script.proseWarnings ?? [];
  const coldReaderFailed = storyTest?.status === 'ran' && storyTest.verdict === 'fail';
  const autoApprove = output.outcome === 'ready'
    && channel.approvalGateConfig.gate1Enabled === false
    && proseWarnings.length === 0
    && !coldReaderFailed;
  const holdNotes: string[] = [];
  if (proseWarnings.length > 0) {
    holdNotes.push(`Spoken-prose warnings (${proseWarnings.length}): ${proseWarnings.join(' ')}`);
  }
  if (coldReaderFailed && storyTest) {
    holdNotes.push(`Cold reader advisory: ${storyTest.reasons.map(r => REASON_LABELS[r]).join('; ')}`);
  }
  const stageOutput = {
    ...output,
    ...diagnostic,
    ...(storyTest && { storyTest }),
    ...(proseWarnings.length > 0 && { proseWarnings }),
  };
  const rationale = holdNotes.length ? [formatScriptReview(stageOutput), ...holdNotes].join('\n\n') : formatScriptReview(stageOutput);
  const previousGate = autoApprove ? await findLatestAttempt(runId, 'gate1') : null;
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM pipeline_stages WHERE id = ${stage.id}::uuid FOR UPDATE`;
    const stored = await tx.pipelineStage.findUnique({ where: { id: stage.id } });
    // Meter and finish atomically under the attempt row lock. This also books a
    // late response once without changing a newer result or human decision.
    if (usage.length && !await tx.usageEvent.findFirst({ where: { stageId: stage.id, agent: 'script-review' } })) {
      for (const row of usage) await insertUsageEvent({ tenantId: run.tenantId, channelId: run.channelId,
        pipelineRunId: runId, stageId: stage.id, agent: 'script-review', ...row }, tx);
    }
    if (partBUsage.length && !await tx.usageEvent.findFirst({ where: { stageId: stage.id, agent: { startsWith: 'story-' } } })) {
      for (const { agent, ...row } of partBUsage) await insertUsageEvent({ tenantId: run.tenantId, channelId: run.channelId,
        pipelineRunId: runId, stageId: stage.id, agent, ...row }, tx);
    }
    if (stored?.status === 'completed' || superseded) return (await findPipelineRunById(runId))!;
    await completeStage(stage.id, stageOutput, tx);
    await insertReviewLog({ tenantId: run.tenantId, channelId: run.channelId, pipelineRunId: runId,
      stageId: stage.id, agent: 'script-review', verdict: output.outcome, rationale }, tx);
    if (autoApprove) {
      const gate = previousGate?.status === 'running' ? previousGate : await createStageAttempt({ pipelineRunId: runId,
        stageName: 'gate1', attemptNumber: (previousGate?.attemptNumber ?? 0) + 1,
        input: { scriptText: script.scriptText, reviewOutcome: output.outcome } }, tx);
      await completeStage(gate.id, { outcome: 'approve', sanctionedScriptText: script.scriptText,
        ...(script.chapters && { chapters: script.chapters }) }, tx);
      await insertReviewLog({ tenantId: run.tenantId, channelId: run.channelId, pipelineRunId: runId,
        stageId: gate.id, agent: 'system', verdict: 'auto-approve', rationale: 'Gate 1 disabled for this channel — automatically approved a ready script.' }, tx);
    }
    return updatePipelineRun(runId, { status: autoApprove ? 'running' : 'paused_gate1',
      currentStage: autoApprove ? 'video_generation' : 'gate1', lastError: null }, tx);
  });
  if (retry) resolvePendingApproval(runId, { reply: '', userId: null, refreshGate: true });
  return result;
}
