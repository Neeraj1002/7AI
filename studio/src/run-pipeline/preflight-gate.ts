import { findByChannel } from '../models/repositories/agent-credential.repository';
import { findChannelById } from '../models/repositories/channel.repository';
import { updatePipelineRun } from '../models/repositories/pipeline-run.repository';
import { sumUsageCostForRun } from '../models/repositories/usage-event.repository';
import { findLatestAttempt, findLatestCompletedAttempt } from '../models/repositories/pipeline-stage.repository';
import { countCachedStills, hasCachedNarration } from '../ai-visuals/cache';
import type { VideoKind } from '../formats/manifest';
import { env } from '../config/env';
import { loadResolvedConfig } from './resolved-config';
import { checkBriefReadiness } from './brief-preflight';
import {
  defaultPreflightDeps,
  describePreflightIssues,
  type PreflightIssue,
  runPreflight,
  STAGE_PROVIDERS,
  type PreflightDeps,
  type PreflightStage,
} from './preflight';
import type { CreationOptions, PipelineRun } from '../types';

// A finished video attempt or cached assets on disk means a retry reuses what was already generated.
async function videoAttemptCacheState(runId: string, videoKind: VideoKind): Promise<{
  videoAttempted: boolean;
  cachedStills: number;
  plannedStillCount?: number;
  hasCachedNarration: boolean;
  hasReusablePlan: boolean;
}> {
  let completed: boolean;
  try {
    completed = Boolean(await findLatestCompletedAttempt(runId, 'video_generation'));
  } catch {
    completed = false;
  }
  let hasReusablePlan = false;
  let plannedStillCount: number | undefined;
  try {
    const latest = await findLatestAttempt(runId, 'video_generation');
    if (latest?.status === 'failed') {
      const savedPlan = (latest.output as { recoveryPlan?: { plan?: unknown } } | null)?.recoveryPlan?.plan as
        | { visualSource?: string; longScenes?: Array<{ visualKind?: string }>; stillScenePrompts?: unknown[] }
        | undefined;
      if (savedPlan) {
        hasReusablePlan = true;
        if (Array.isArray(savedPlan.longScenes) && savedPlan.longScenes.length > 0) {
          plannedStillCount = savedPlan.visualSource === 'hybrid'
            ? savedPlan.longScenes.filter((s) => s.visualKind !== 'stock-clip').length
            : savedPlan.longScenes.length;
        } else if (Array.isArray(savedPlan.stillScenePrompts) && savedPlan.stillScenePrompts.length > 0) {
          plannedStillCount = savedPlan.stillScenePrompts.length;
        }
      }
    }
  } catch {
    // Tests that only mock findLatestCompletedAttempt fall through cleanly.
  }
  const [cachedStills, cachedNarration] = await Promise.all([
    countCachedStills(runId),
    hasCachedNarration(runId, videoKind),
  ]);
  return {
    videoAttempted: completed,
    cachedStills,
    ...(plannedStillCount !== undefined && { plannedStillCount }),
    hasCachedNarration: cachedNarration,
    hasReusablePlan,
  };
}

// Sprint 5 Task 8 (R2): the database-facing half of preflight. Runs the checks for `stage` and
// either returns null (go ahead; a block left by an earlier try is cleared) or parks the run in
// Needs attention with the plain message and returns it. No stage row is written: nothing ran, so
// the attempt count and the regeneration allowance stay exactly as they were.
export async function preflightGate(
  run: PipelineRun,
  stage: PreflightStage,
  deps: PreflightDeps = { ...defaultPreflightDeps, spentUsd: () => sumUsageCostForRun(run.id) },
  disabled: boolean = env.PREFLIGHT_DISABLED === '1',
): Promise<PipelineRun | null> {
  if (disabled) return null;
  const channel = await findChannelById(run.channelId);
  if (!channel) return null; // the stage reports a missing channel itself
  const config = await loadResolvedConfig(run);
  if (stage === 'intake') {
    const readiness = checkBriefReadiness({
      briefText: run.briefText,
      sources: run.creationOptions?.sources,
      factPolicy: config.factPolicy,
    });
    for (const warning of readiness.warnings) {
      console.warn(`[preflight] run ${run.id}: ${warning}`);
    }
  }
  const credential = stage === 'intake' || stage === 'publishing' ? await findByChannel(channel.id) : null;
  const cacheState = stage === 'video_generation' ? await videoAttemptCacheState(run.id, config.videoKind) : undefined;
  const issues = await runPreflight(
    {
      stage,
      voice: config.audioDefaultVoice,
      videoKind: config.videoKind,
      targetSeconds: config.targetSeconds,
      secondsPerStill: config.visualSecondsPerStill,
      audioLayer: config.audioDefaultMoodTag,
      maxCostUsd: run.creationOptions?.maxCostUsd,
      publishes: true,
      youtube: { connected: stage === 'video_generation' ? true : Boolean(credential), needsReconnect: Boolean(channel.brandAssets.youtubeAuthError) },
      providers: STAGE_PROVIDERS[stage],
      ...(cacheState ?? { videoAttempted: false }),
    },
    deps,
  );
  if (issues.length === 0) {
    if (run.creationOptions?.preflightBlock) {
      await updatePipelineRun(run.id, { creationOptionsMerge: { preflightBlock: null } });
    }
    return null;
  }
  const message = describePreflightIssues(issues);
  console.warn(`[preflight] run ${run.id} stage ${stage} blocked: ${message}`);
  return updatePipelineRun(run.id, {
    status: 'needs_attention',
    currentStage: stage,
    lastError: message,
    creationOptionsMerge: { preflightBlock: { stage, at: new Date().toISOString(), issues } },
  });
}

// Sprint 5 Task 8 (R13): the same checks, for settings a person is about to save, with nothing written. Run against
// the options as they WOULD be, for each stage the change touches. The voice check is left out: runs.updateSettings
// has already applied run creation's own voice check and returns its message.
export async function settingsPreflightIssues(
  run: PipelineRun,
  stages: PreflightStage[],
  creationOptions: CreationOptions | null,
  deps: PreflightDeps = { ...defaultPreflightDeps, spentUsd: () => sumUsageCostForRun(run.id) },
  disabled: boolean = env.PREFLIGHT_DISABLED === '1',
): Promise<PreflightIssue[]> {
  if (disabled || stages.length === 0) return [];
  const channel = await findChannelById(run.channelId);
  if (!channel) return [];
  const config = await loadResolvedConfig({ ...run, creationOptions });
  const credential = stages.includes('intake') || stages.includes('publishing') ? await findByChannel(channel.id) : null;
  const issues: PreflightIssue[] = [];
  const videoCacheState = stages.includes('video_generation')
    ? await videoAttemptCacheState(run.id, config.videoKind)
    : undefined;
  for (const stage of stages) {
    const found = await runPreflight(
      {
        stage,
        voice: config.audioDefaultVoice,
        videoKind: config.videoKind,
        targetSeconds: config.targetSeconds,
        secondsPerStill: config.visualSecondsPerStill,
        audioLayer: config.audioDefaultMoodTag,
        maxCostUsd: creationOptions?.maxCostUsd,
        publishes: true,
        youtube: { connected: stage === 'video_generation' ? true : Boolean(credential), needsReconnect: Boolean(channel.brandAssets.youtubeAuthError) },
        providers: STAGE_PROVIDERS[stage],
        ...(stage === 'video_generation' && videoCacheState ? videoCacheState : { videoAttempted: false }),
      },
      deps,
    );
    for (const issue of found) if (issue.check !== 'voice' && !issues.some((i) => i.message === issue.message)) issues.push(issue);
  }
  return issues;
}
