import type { ResolvedDirection } from '../../channel-profile/resolve';
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { env } from "../../config/env";
import {
  checkAsrScriptIntelligibility,
  checkChunkJoinContinuity,
  extractHighSignalProperNouns,
  runAudioQa,
  type AudioDefect,
} from "./audio-qa";
export {
  checkAsrScriptIntelligibility,
  checkChunkJoinContinuity,
  extractHighSignalProperNouns,
  runAudioQa,
  type AudioDefect,
};
import { type LLMResponse, type RetryGuard } from "../../llm";
import { callLLMJson, type CallLLMJsonResult, type JsonAttemptFailure } from "../../llm/json";
import type { ChapterTiming } from "../../long-form/chapters";
import { withRetryAndCircuitBreaker } from "../../run-pipeline/retry-with-backoff";
import type { ProductionPlan, VisualSource } from "../video-generation/plan";
import { summarizeEditorialCard } from "../video-generation/scene-mapping";
import {
  qualityProfileFor,
  FRAME_REVIEW_SAMPLE_FRACTIONS,
  type QualityMetrics,
} from "../video-generation/quality-spec";
import { classifyHardFailure, hardFailureReason, measureQualityMetrics, type HardFailureCode } from "./quality-metrics";
import { VisualDefectSchema, type VisualDefect } from '../../run-pipeline/visual-repair';
import { buildFrameReviewSystemPrompt as buildSystemPrompt } from '../../prompts/system-prompts';
import type { Box } from '../video-generation/text-overlay';
import {
  deduplicateExtractedFrames,
  runTechnicalEvidenceChecks,
  selectEvidenceFrames,
  type ClueExposureResult,
  type EvidenceSceneMapping,
  type TechnicalFinding,
  type UncertainCheck,
  type UninspectedMoment,
} from './evidence';
export { SAFETY_CHECK_INSTRUCTION, buildFrameReviewSystemPrompt as buildSystemPrompt } from '../../prompts/system-prompts';
export * from './evidence';
export * from './calibration';
export * from './multimodal-critic';

// Video Intelligence agent, own-draft mode — AGENT_FLEET_DESIGN.md Section
// 4.2. Deterministic checks (ffprobe/FFmpeg, zero LLM cost) run first and
// gate the materially more expensive multimodal pass — a video that's
// obviously wrong never reaches the LLM at all. Resolves 4.2's own open
// question ("how much of the own-draft rubric can be deterministic") in
// favor of "as much as possible, cheaply."

const execFileAsync = promisify(execFile);

// Proposed per docs/execution/week3/BUSINESS_LOGIC.md Section 1 — flagged
// for confirmation, same treatment as Week 2 Task 4's AgentQuota ceiling.
// This is the number of *regenerations* allowed, not total attempts — up to
// 3 total video_generation attempts per run before the circuit breaker trips.
export const MAX_VIDEO_REGEN_ATTEMPTS = 2;

const MAX_DURATION_SECONDS = 60;
const EXPECTED_ASPECT_RATIO_VALUE = 9 / 16;
const ASPECT_RATIO_TOLERANCE = 0.02;
const MIN_MEAN_VOLUME_DB = -45;

type VideoMeta = { durationSeconds: number; width: number; height: number };

export type DeterministicCheckResult =
  | { passed: true; meta: VideoMeta; metrics: QualityMetrics }
  | { passed: false; reason: string; metrics?: QualityMetrics };

async function probeVideoMeta(videoPath: string): Promise<VideoMeta> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height:format=duration",
    "-of",
    "json",
    videoPath,
  ]);
  const parsed = JSON.parse(stdout) as {
    streams?: { width?: number; height?: number }[];
    format?: { duration?: string };
  };
  const stream = parsed.streams?.[0];
  if (!stream?.width || !stream.height || !parsed.format?.duration) {
    throw new Error(
      `ffprobe did not return expected video metadata for ${videoPath}`,
    );
  }
  return {
    durationSeconds: parseFloat(parsed.format.duration),
    width: stream.width,
    height: stream.height,
  };
}

async function probeMeanVolumeDb(videoPath: string): Promise<number> {
  // ffmpeg writes volumedetect's stats to stderr, not stdout, and exits 0
  // (the null muxer produces no real output file, which is expected here).
  const { stderr } = await execFileAsync(env.FFMPEG_PATH, [
    "-i",
    videoPath,
    "-af",
    "volumedetect",
    "-f",
    "null",
    "-",
  ]);
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) {
    throw new Error(
      "Could not parse mean_volume from ffmpeg volumedetect output",
    );
  }
  return parseFloat(match[1]);
}

// Zero LLM cost, zero UsageEvent row for this part — the cost-gate behavior
// this task exists to prove.
export async function runDeterministicChecks(
  videoPath: string,
  options: {
    captionsEnabled?: boolean;
    visualSource?: VisualSource;
    // Sprint 4 Task 9/10: 'long' = 16:9 with its own profile; absent = a Short.
    videoKind?: "short" | "long";
    // Task 10: planned seconds per still (sets the longest-shot allowance) and the narration length
    // the video must follow within 2%.
    secondsPerStill?: number | null;
    // Optional long-form AI-stills pacing gate. Omitted callers retain the
    // warning-only behavior shown at Gate 2.
    enforceLongShotPacing?: boolean;
    narrationSeconds?: number;
    // The rendered length of each scene (long AI-stills), used for the shot figures instead of cut detection.
    plannedShotSeconds?: number[];
  } = {},
): Promise<DeterministicCheckResult> {
  const meta = await probeVideoMeta(videoPath);
  const profile = qualityProfileFor(options.videoKind, options.secondsPerStill);
  const isLong = profile.videoKind === "long";

  if (!isLong && meta.durationSeconds > MAX_DURATION_SECONDS) {
    return {
      passed: false,
      reason: `Duration ${meta.durationSeconds.toFixed(1)}s exceeds the ${MAX_DURATION_SECONDS}s Shorts limit`,
    };
  }

  const expectedRatio = isLong ? 16 / 9 : EXPECTED_ASPECT_RATIO_VALUE;
  const actualRatio = meta.width / meta.height;
  if (
    Math.abs(actualRatio - expectedRatio) >
    ASPECT_RATIO_TOLERANCE * (isLong ? 16 / 9 : 1)
  ) {
    return {
      passed: false,
      reason: isLong
        ? `Aspect ratio ${meta.width}x${meta.height} is not 16:9 (expected a landscape long-form video)`
        : `Aspect ratio ${meta.width}x${meta.height} is not 9:16 (expected vertical Shorts format)`,
    };
  }

  // Sprint 4 Task 8 (R7) — measure the whole quality spec (LUFS/true peak,
  // fps/resolution/codec, longest shot, caption presence). Only HARD failures
  // block; everything else rides along in `metrics` to be recorded and shown
  // at Gate 2.
  const metrics = await measureQualityMetrics({
    videoPath,
    captionsEnabled: options.captionsEnabled ?? false,
    visualSource: options.visualSource,
    profile,
    plannedShotSeconds: options.plannedShotSeconds,
  });
  const hardFailure = hardFailureReason(metrics, profile, {
    videoSeconds: meta.durationSeconds,
    narrationSeconds: options.narrationSeconds,
  }, { enforceLongShotPacing: options.enforceLongShotPacing && (options.visualSource === 'ai-stills' || options.visualSource === 'hybrid') });
  if (hardFailure) {
    return { passed: false, reason: hardFailure, metrics };
  }

  const meanVolumeDb = await probeMeanVolumeDb(videoPath);
  if (meanVolumeDb < MIN_MEAN_VOLUME_DB) {
    return {
      passed: false,
      reason: `Audio is effectively silent (mean volume ${meanVolumeDb.toFixed(1)}dB)`,
      metrics,
    };
  }

  return { passed: true, meta, metrics };
}

// B5 fix, part 2 (KNOWN_ISSUES_AND_BLOCKERS.md §3, the caption/frame-sampling
// conflict): a single midpoint frame is a single point of failure — a
// caption cue's own timing landing that exact instant can show a partial
// word even when the video as a whole is fine, and word-flash is still a
// selectable (if discouraged) choice in plan.ts. The real fix is sampling
// multiple frames spread across the video and having the multimodal prompt
// judge the whole set, not further suppressing one caption style — that
// only reduces the odds of tripping the bug, it doesn't fix the underlying
// single-frame vulnerability, and doesn't help if a *different* momentary
// artifact (a stock-footage transition, a dropped frame) lands on the one
// sampled instant.

// Sprint 4 Task 10 (R2): long-form frames are taken inside every chapter (its midpoint), so no
// chapter goes unseen. Capped so a many-chapter video does not send an unbounded number of images;
// when over the cap the chapters are thinned evenly (first and last always kept).
export const MAX_REVIEW_FRAMES = 12;
export function locatedVisualDefects(defects: VisualDefect[] | undefined, sampleTimestamps: number[],
  sceneMap?: Array<{ sceneId: string; startSec: number; endSec: number }>): VisualDefect[] {
  return defects?.filter(defect => !defect.uncertain && defect.sceneId && defect.timestampSeconds !== undefined &&
    sampleTimestamps.some(t => Math.abs(t - defect.timestampSeconds!) <= 0.25) &&
    sceneMap?.some(scene => scene.sceneId === defect.sceneId &&
      scene.startSec <= defect.timestampSeconds! && defect.timestampSeconds! < scene.endSec)) ?? [];
}
export function chapterSampleTimestamps(
  chapters: ChapterTiming[],
  durationSeconds: number,
): number[] {
  const mids = chapters.map((c) =>
    Math.min(
      Math.max(0, (c.startSec + c.endSec) / 2),
      Math.max(0, durationSeconds - 0.1),
    ),
  );
  if (mids.length <= MAX_REVIEW_FRAMES) return mids;
  return Array.from(
    { length: MAX_REVIEW_FRAMES },
    (_, i) =>
      mids[Math.round((i * (mids.length - 1)) / (MAX_REVIEW_FRAMES - 1))],
  );
}

async function extractSampleFramesBase64(
  videoPath: string,
  durationSeconds: number,
  timestamps?: number[],
): Promise<{ framesBase64: string[]; uniqueTimestamps: number[] }> {
  const points = timestamps ?? FRAME_REVIEW_SAMPLE_FRACTIONS.map((f) => durationSeconds * f);
  const extracted: Array<{ dataBase64: string; timestampSec: number; frameIndex: number; reason: string }> = [];
  const safeMaxTs = Math.max(0, durationSeconds - 0.25);
  for (const [index, point] of points.entries()) {
    let timestamp = Math.max(0, Math.min(point, safeMaxTs));
    const framePath = `${videoPath}.frame${index}.jpg`;
    try {
      await execFileAsync(env.FFMPEG_PATH, [
        "-y",
        "-ss",
        timestamp.toFixed(2),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-q:v",
        "3",
        framePath,
      ]);
    } catch (err) {
      if (timestamp <= 0) throw err;
      timestamp = Math.max(0, timestamp - 0.5);
      await execFileAsync(env.FFMPEG_PATH, [
        "-y",
        "-ss",
        timestamp.toFixed(2),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-q:v",
        "3",
        framePath,
      ]);
    }
    const buffer = await fs.readFile(framePath);
    extracted.push({
      dataBase64: buffer.toString("base64"),
      timestampSec: timestamp,
      frameIndex: Math.round(timestamp * 30),
      reason: `sample_${index}`,
    });
  }
  const { uniqueFrames } = deduplicateExtractedFrames(extracted);
  return {
    framesBase64: uniqueFrames.map((f) => f.dataBase64),
    uniqueTimestamps: uniqueFrames.map((f) => f.timestampSec),
  };
}

export const OptionalSuggestionSchema = z.object({
  sceneId: z.string().max(80).optional(),
  timestampSeconds: z.number().finite().nonnegative().optional(),
  message: z.string().min(1).max(300),
});
export type OptionalSuggestion = z.infer<typeof OptionalSuggestionSchema>;

export const MultimodalVerdictSchema = z.object({
  verdict: z.enum(["pass", "fail"]),
  notes: z.string().min(1),
  visualDefects: z.array(VisualDefectSchema).max(5).optional(),
  optionalSuggestions: z.array(OptionalSuggestionSchema).max(5).optional(),
});

// Sprint 2 Task 2 (E3) — the rubric was written and tuned entirely against
// real photographic stock footage; an 'ai-stills' render needs a different
// visual-quality bar, same shape as the caption-style word-flash carve-out
// above (don't fail a video for a known, expected characteristic of the
// visual style it deliberately chose).
// Sprint 4 Task 3 (R11): only for AI-generated stills. Real stock footage can
// legitimately show real people, so none of this applies there.
// Sprint 6 Task 1 (PR 2): 'not_run' means the automated review could not be completed (the model's reply was
// still unusable after the one re-ask). It is never 'pass' and never 'fail': a reader that treats it as either
// is a bug, so every reader switches on this type.
export const REVIEW_VERDICTS = ["pass", "fail", "not_run"] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];

export type ReviewClassification = 'clean' | 'optional_only' | 'material_defect' | 'review_unavailable';

export type VideoIntelligenceOutcome = {
  verdict: ReviewVerdict;
  classification: ReviewClassification;
  rationale: string;
  multimodalRan: boolean;
  llm?: LLMResponse;
  // Every billed model call (the first, and the re-ask when there was one); `llm` is the last of them.
  llmCalls?: LLMResponse[];
  // Each unusable reply, capped, kept in the stage output (the whole reason a verdict is 'not_run').
  reviewFailures?: JsonAttemptFailure[];
  // Sprint 4 Task 8 (R7) — present whenever measurement ran (including on a
  // deterministic fail); undefined only when the failure came before it.
  qualityMetrics?: QualityMetrics;
  visualDefects?: VisualDefect[];
  audioDefects?: AudioDefect[];
  multipleDefects?: boolean;
  optionalSuggestions?: OptionalSuggestion[];
  technicalFindings?: TechnicalFinding[];
  uninspectedMoments?: UninspectedMoment[];
  uncertainChecks?: UncertainCheck[];
  clueExposureResults?: ClueExposureResult[];
  limits?: string[];
  sampledTimestamps?: number[];
  // Sprint 5 Task 8 (R3/R5): why a deterministic check failed, as a stable code. Absent when the
  // verdict came from the multimodal pass.
  reasonCode?: HardFailureCode;
};

export type SampledFrameExpectation = {
  frame: number;
  timestampSec: number;
  sceneId?: string;
  spokenLine?: string;
  plannedVisual?: string;
};

/**
 * Aligns each sampled review image (1-based) to its rendered scene's spoken narration line
 * and planned prompt / editorial card summary so Video Review can catch visual mismatches
 * (e.g. a blank slab or unrelated still shown during a timeline/stat-chart cue).
 */
export function buildSampledFrameExpectations(params: {
  sampleTimestamps: number[];
  sceneMapping?: EvidenceSceneMapping;
  sampledSceneMap?: Array<{ sceneId: string; startSec: number; endSec: number }>;
  captionCues?: Array<{ startMs: number; endMs: number; text: string }>;
  plan?: Pick<ProductionPlan, 'visualSource' | 'stillScenePrompts' | 'longScenes' | 'shortScenes' | 'editorialCards' | 'stockFootageQueries'>;
}): SampledFrameExpectation[] {
  const { sampleTimestamps, sceneMapping, sampledSceneMap, captionCues, plan } = params;
  return sampleTimestamps.map((rawTs, idx) => {
    const ts = Number(rawTs.toFixed(2));
    const scenes = sceneMapping?.scenes ?? [];
    const mappedIdx = scenes.findIndex((s) => s.startSec <= rawTs && rawTs < s.endSec);
    const mapped = mappedIdx >= 0 ? scenes[mappedIdx] : undefined;
    const fallbackScene = sampledSceneMap?.find((s) => s.startSec <= rawTs && rawTs < s.endSec);
    const sceneId = mapped?.sceneId ?? fallbackScene?.sceneId;
    const startSec = mapped?.startSec ?? fallbackScene?.startSec ?? Math.max(0, rawTs - 2);
    const endSec = mapped?.endSec ?? fallbackScene?.endSec ?? rawTs + 2;

    let spokenLine: string | undefined;
    if (captionCues?.length) {
      const winStartMs = Math.max(startSec * 1000, (rawTs - 2.0) * 1000);
      const winEndMs = Math.min(endSec * 1000, (rawTs + 2.0) * 1000);
      const nearWords = captionCues
        .filter((c) => c.endMs > winStartMs && c.startMs < winEndMs)
        .map((c) => c.text.trim())
        .filter(Boolean);
      const sceneWords =
        nearWords.length > 0
          ? nearWords
          : captionCues
              .filter((c) => c.endMs > startSec * 1000 && c.startMs < endSec * 1000)
              .map((c) => c.text.trim())
              .filter(Boolean);
      if (sceneWords.length > 0) {
        const joined = sceneWords.join(' ').replace(/\s+/g, ' ').trim();
        spokenLine = joined.length > 220 ? `${joined.slice(0, 217)}...` : joined;
      }
    }
    if (!spokenLine) {
      const planWords =
        mappedIdx >= 0
          ? (plan?.longScenes?.[mappedIdx]?.words ?? plan?.shortScenes?.[mappedIdx]?.words)
          : undefined;
      const anchor = mapped?.anchor ?? planWords;
      if (anchor) spokenLine = anchor.length > 220 ? `${anchor.slice(0, 217)}...` : anchor;
    }

    const card =
      mapped?.editorialCard ??
      (mappedIdx >= 0 && plan?.editorialCards?.[mappedIdx]
        ? summarizeEditorialCard(plan.editorialCards[mappedIdx]!)
        : undefined);
    const prompt =
      mapped?.plannedPrompt ??
      (mappedIdx >= 0
        ? (plan?.longScenes?.[mappedIdx]?.prompt ??
           plan?.shortScenes?.[mappedIdx]?.prompt ??
           plan?.stillScenePrompts?.[mappedIdx] ??
           plan?.stockFootageQueries?.[mappedIdx])
        : undefined);
    const visualKind = mapped?.visualKind;

    let plannedVisual: string | undefined;
    if (card) {
      const cardDesc = `[EDITORIAL CARD: ${card.kind}] ${card.summary}`;
      plannedVisual = prompt ? `${cardDesc} (scene prompt: ${prompt})` : cardDesc;
    } else if (visualKind === 'stock-clip' && prompt) {
      plannedVisual = `[STOCK B-ROLL] ${prompt}`;
    } else if (prompt) {
      plannedVisual = prompt;
    }

    return {
      frame: idx + 1,
      timestampSec: ts,
      ...(sceneId && { sceneId }),
      ...(spokenLine && { spokenLine }),
      ...(plannedVisual && { plannedVisual }),
    };
  });
}

export async function reviewVideo(params: {
  direction?: ResolvedDirection;
  visualStyle?: string | null;
  // LLM Registry task (R5): the stage's budget check, asked before every extra provider call.
  retryGuard?: RetryGuard;
  videoPath: string;
  topic: string;
  scriptText: string;
  // Sprint 2 Task 2 (E3) — which rubric variant to apply. Required, not
  // defaulted: the caller (state-machine.ts) always has a completed
  // video_generation stage's plan.visualSource by this point, and silently
  // defaulting here risks judging an 'ai-stills' render against the
  // stock-footage bar by accident.
  visualSource: VisualSource;
  // Sprint 4 Task 8 (R7) — whether this channel burns captions in; drives the
  // caption-presence measurement. Defaults to true, matching BrandAssets.
  captionsEnabled?: boolean;
  // Sprint 4 Task 3 (R11): the platform safety-negatives flag; applies to
  // ai-stills only.
  safetyChecks?: boolean;
  // Sprint 4 Task 10 (R2): long-form only. Absent for a Short, which then behaves exactly as before.
  videoKind?: "short" | "long";
  secondsPerStill?: number | null;
  // Opt-in: fail an overlong AI-stills shot so the bounded regen can adjust
  // scene placement. Defaults off for existing callers.
  enforceLongShotPacing?: boolean;
  chapterTimings?: ChapterTiming[];
  narrationSeconds?: number;
  sceneMap?: Array<{ sceneId: string; startSec: number; endSec: number }>;
  sceneMapping?: EvidenceSceneMapping;
  plan?: Pick<ProductionPlan, 'visualSource' | 'stillScenePrompts' | 'longScenes' | 'shortScenes' | 'editorialCards' | 'stockFootageQueries'>;
  captionCues?: Array<{ startMs: number; endMs: number; text: string }>;
  overlayBoxes?: Array<{ sceneId: string; box: Box }>;
  audioDurationSeconds?: number;
  silenceWindows?: Array<{ startSec: number; endSec: number }>;
  // Sprint 5 Task 8 (R6): pictures the pre-render check still flagged after their one regeneration. The
  // sampled frames cannot see them all, so the reviewer is told.
  flaggedStills?: Array<{ sceneId: string; issues: Array<{ kind: string; detail: string }> }>;
}): Promise<VideoIntelligenceOutcome> {
  const deterministic = await runDeterministicChecks(params.videoPath, {
    captionsEnabled: params.captionsEnabled ?? true,
    visualSource: params.visualSource,
    videoKind: params.videoKind,
    secondsPerStill: params.secondsPerStill,
    enforceLongShotPacing: params.enforceLongShotPacing,
    narrationSeconds: params.narrationSeconds,
    ...(params.videoKind === 'long' && (params.visualSource === 'ai-stills' || params.visualSource === 'hybrid') && params.sceneMap && params.sceneMap.length > 0 && {
      plannedShotSeconds: params.sceneMap.map((scene) => scene.endSec - scene.startSec),
    }),
  });
  if (!deterministic.passed) {
    return {
      verdict: "fail",
      classification: "material_defect",
      rationale: deterministic.reason,
      reasonCode: classifyHardFailure(deterministic.reason),
      multimodalRan: false,
      qualityMetrics: deterministic.metrics,
    };
  }

  const selection = selectEvidenceFrames({
    durationSeconds: deterministic.meta.durationSeconds,
    fps: params.sceneMapping?.fps ?? 30,
    maxFrames: MAX_REVIEW_FRAMES,
    sceneMapping: params.sceneMapping,
    chapterTimings: params.videoKind === "long" ? params.chapterTimings : undefined,
  });

  const technical = runTechnicalEvidenceChecks({
    sceneMapping: params.sceneMapping,
    format: params.videoKind === "long" ? "long" : "short",
    captionsEnabled: params.captionsEnabled ?? true,
    captionCues: params.captionCues,
    overlayBoxes: params.overlayBoxes,
    videoWidth: deterministic.meta.width,
    videoHeight: deterministic.meta.height,
    audioDurationSeconds: params.audioDurationSeconds ?? params.narrationSeconds ?? deterministic.meta.durationSeconds,
    silenceWindows: params.silenceWindows,
    uninspectedMoments: selection.uninspectedMoments,
  });
  const audioQa = params.captionCues?.length
    ? await runAudioQa({
        scriptText: params.scriptText,
        transcriptWords: params.captionCues,
      })
    : undefined;

  if (!technical.passed) {
    return {
      verdict: "fail",
      classification: "material_defect",
      rationale: technical.failures.map((f) => f.message).join("; "),
      multimodalRan: false,
      qualityMetrics: deterministic.metrics,
      technicalFindings: technical.failures,
      clueExposureResults: technical.clueExposureResults,
      ...(technical.uncertainChecks.length > 0 && { uncertainChecks: technical.uncertainChecks }),
      ...(selection.uninspectedMoments.length > 0 && { uninspectedMoments: selection.uninspectedMoments }),
      ...(selection.limits.length > 0 && { limits: selection.limits }),
    };
  }

  const plannedTimestamps = selection.samples.map((s) => s.timestampSec);
  const { framesBase64, uniqueTimestamps } = await extractSampleFramesBase64(
    params.videoPath,
    deterministic.meta.durationSeconds,
    plannedTimestamps,
  );
  const sampleTimestamps = uniqueTimestamps;
  const effectiveSceneMap =
    params.sceneMap ??
    params.sceneMapping?.scenes.map((s) => ({ sceneId: s.sceneId, startSec: s.startSec, endSec: s.endSec }));
  const sampledSceneMap = effectiveSceneMap?.filter((s) =>
    sampleTimestamps.some((t) => s.startSec <= t && t < s.endSec),
  );
  const frameExpectations = buildSampledFrameExpectations({
    sampleTimestamps,
    sceneMapping: params.sceneMapping,
    sampledSceneMap,
    captionCues: params.captionCues,
    plan: params.plan,
  });

  // B3 fix (KNOWN_ISSUES_AND_BLOCKERS.md §2): only this one call is wrapped,
  // not the whole function — runDeterministicChecks above returns a result
  // object rather than throwing, which is exactly why a whole-function wrap
  // wouldn't compose with withRetryAndCircuitBreaker's retry-on-throw
  // semantics. A transient provider error here retries with backoff; a real
  // 'fail' verdict never throws at all (unaffected); an unusable reply is
  // callLLMJson's one re-ask and then a 'not_run' verdict, not a throw.
  const json = await withRetryAndCircuitBreaker(() =>
    callLLMJson({
      purpose: "video-intelligence-own-draft",
      retryGuard: params.retryGuard,
      schema: MultimodalVerdictSchema,
      system: buildSystemPrompt(
        params.visualSource,
        params.safetyChecks,
        params.videoKind === "long"
          ? { frameCount: framesBase64.length }
          : undefined,
        params.direction,
        params.visualStyle,
      ),
      messages: [
        {
          role: "user",
          content: `Topic: ${params.topic}
Script: ${params.scriptText}${params.flaggedStills?.length ? `
Pictures flagged before the render and not fixed (mention them in your notes if a sampled frame shows one): ${JSON.stringify(params.flaggedStills)}` : ''}${sampledSceneMap ? `
Scene map for sampled frames (actual rendered seconds): ${JSON.stringify(sampledSceneMap)}
Sampled frame timestamps: ${JSON.stringify(sampleTimestamps)}` : ''}${frameExpectations.some((f) => f.spokenLine || f.plannedVisual) ? `
Sampled frame expectations (verify Image i depicts its plannedVisual / editorialCard for the spokenLine at timestampSec): ${JSON.stringify(frameExpectations)}` : ''}`,
          attachments: framesBase64.map((dataBase64) => ({
            mediaType: "image/jpeg",
            dataBase64,
          })),
        },
      ],
    }),
  );
  const outcome = outcomeFromJson(json, deterministic.metrics, sampleTimestamps, sampledSceneMap, {
    uninspectedMoments: selection.uninspectedMoments,
    uncertainChecks: technical.uncertainChecks,
    limits: selection.limits,
    clueExposureResults: technical.clueExposureResults,
    maxDefects: params.videoKind === 'long' ? 5 : 3,
  });
  return {
    ...outcome,
    ...(audioQa && audioQa.defects.length > 0 && { audioDefects: audioQa.defects }),
  };
}

// The model's reply (or its absence) as an outcome. Pure, so the not_run and re-ask paths are testable without a render.
export function outcomeFromJson(
  json: CallLLMJsonResult<z.infer<typeof MultimodalVerdictSchema>>,
  qualityMetrics: QualityMetrics | undefined,
  sampleTimestamps: number[],
  sampledSceneMap?: Array<{ sceneId: string; startSec: number; endSec: number }>,
  evidenceMeta?: {
    uninspectedMoments?: UninspectedMoment[];
    uncertainChecks?: UncertainCheck[];
    limits?: string[];
    clueExposureResults?: ClueExposureResult[];
    maxDefects?: number;
  },
): VideoIntelligenceOutcome {
  const llm = json.calls[json.calls.length - 1];
  // Still unusable after the one re-ask: no throw. The review did not run, and every reader of the verdict
  // decides what that means (it is never a pass and never an automatic approval).
  if (!json.ok) {
    return {
      verdict: "not_run",
      classification: "review_unavailable",
      rationale: `Automated review did not run: the reviewer's reply could not be used after one retry (${json.reason}).`,
      multimodalRan: true,
      llm,
      llmCalls: json.calls,
      reviewFailures: json.failures,
      qualityMetrics,
      sampledTimestamps: sampleTimestamps,
      ...(evidenceMeta?.uninspectedMoments?.length && { uninspectedMoments: evidenceMeta.uninspectedMoments }),
      ...(evidenceMeta?.uncertainChecks?.length && { uncertainChecks: evidenceMeta.uncertainChecks }),
      ...(evidenceMeta?.limits?.length && { limits: evidenceMeta.limits }),
      ...(evidenceMeta?.clueExposureResults?.length && { clueExposureResults: evidenceMeta.clueExposureResults }),
    };
  }
  const optionalSuggestions = json.value.optionalSuggestions ?? [];
  const rawDefects = json.value.visualDefects ?? [];
  const maxDefects = evidenceMeta?.maxDefects ?? 5;
  const multipleDefects = rawDefects.length > maxDefects;
  const locatedDefects = locatedVisualDefects(rawDefects.slice(0, maxDefects), sampleTimestamps, sampledSceneMap);
  const uncertainFromModel: UncertainCheck[] = rawDefects
    .filter((d) => d.uncertain)
    .map((d) => ({
      check: 'vision_review',
      sceneId: d.sceneId,
      timestampSeconds: d.timestampSeconds,
      reason: d.reason,
    }));
  const allUncertain = [...(evidenceMeta?.uncertainChecks ?? []), ...uncertainFromModel];
  const classification: ReviewClassification =
    json.value.verdict === 'fail'
      ? 'material_defect'
      : optionalSuggestions.length > 0
        ? 'optional_only'
        : 'clean';
  return {
    verdict: json.value.verdict,
    classification,
    rationale: json.value.notes,
    ...(json.value.verdict === 'fail' && locatedDefects.length > 0 && { visualDefects: locatedDefects }),
    ...(multipleDefects && { multipleDefects: true }),
    ...(optionalSuggestions.length > 0 && { optionalSuggestions }),
    multimodalRan: true,
    llm,
    llmCalls: json.calls,
    ...(json.failures.length > 0 && { reviewFailures: json.failures }),
    qualityMetrics,
    sampledTimestamps: sampleTimestamps,
    ...(evidenceMeta?.uninspectedMoments?.length && { uninspectedMoments: evidenceMeta.uninspectedMoments }),
    ...(allUncertain.length > 0 && { uncertainChecks: allUncertain }),
    ...(evidenceMeta?.limits?.length && { limits: evidenceMeta.limits }),
    ...(evidenceMeta?.clueExposureResults?.length && { clueExposureResults: evidenceMeta.clueExposureResults }),
  };
}
