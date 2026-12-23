import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { env } from '../../config/env';
import type { ResolvedDirection } from '../../channel-profile/resolve';
import { resolveProfileVisualStyle } from '../../channel-profile/visual-presets';
import { callLLMJson, type CallLLMJsonResult } from '../../llm/json';
import { MAX_GEMINI_FILE_BYTES, type LLMResponse, type RetryGuard } from '../../llm';
import type { TranscriptSegment } from '../../media';
import { buildMultimodalVideoCriticPrompt, buildReferenceTelemetryPrompt } from '../../prompts/system-prompts';
import { summarizeEditorialCard } from '../video-generation/scene-mapping';
import { MotionDiagramSpecSchema, summarizeMotionDiagram } from '../../motion-diagrams';
import { audioTimelineProblem, probeAudioTimeline } from '../video-generation/audio-guards';
import { measureIntegratedLufs } from '../video-generation/audio-mix';
import { qualityProfileFor } from '../video-generation/quality-spec';
import {
  CRITIC_DEFECT_SEVERITIES,
  CRITIC_DIMENSION_KEYS,
  CRITIC_REPAIR_TARGETS,
  type DeterministicQualityReport,
  type MultimodalCriticDefect,
  type MultimodalCriticVerdict,
  type ProductionBible,
  type VisualPlanBeat,
} from '../../types/production-bible';
import {
  canonicalizeYouTubeUrl,
  extractYouTubeVideoId,
  isYouTubeUrl,
  loadReferenceBenchmarkProfile,
  ReferenceTelemetryExtractionSchema,
  type ReferenceBenchmarkProfile,
  type ReferenceTelemetry,
} from './calibration';
import { runAudioQa, probeVolumeStats, type AudioDefect } from './audio-qa';
import { runTechnicalEvidenceChecks, type EvidenceSceneMapping } from './evidence';
import { hardFailureReason, measureQualityMetrics } from './quality-metrics';
import { auditPreCriticLayoutHygiene } from './pre-critic-hygiene';

const execFileAsync = promisify(execFile);

export const MULTIMODAL_LUFS_TARGET = -14;
export const MULTIMODAL_LUFS_TOLERANCE = 1.5;
export const MULTIMODAL_MAX_TRUE_PEAK_DB = -1.0;
export const MIN_SFX_GAIN_DB = -18;
export const MIN_SFX_SOURCE_LUFS = -26;
export const MIN_SFX_EFFECTIVE_LUFS = -38;
export const MIN_VIDEO_CLIP_PLAYBACK_RATE = 0.7;
export const SINGLE_PASS_MAX_DURATION_SEC = 300;
export const CHAPTER_CHUNK_MAX_DURATION_SEC = 240;
export const DEFAULT_REVIEW_PROXY_THRESHOLD_BYTES = 500 * 1024 * 1024; // Encode 720p review proxy above 500 MB (or > 2 GB)

export const GeminiCriticDefectSchema = z.object({
  beatId: z.string().nullable().optional(),
  chapterIndex: z.number().int().min(0).nullable().optional(),
  timestampSec: z.number().nonnegative(),
  endSec: z.number().nonnegative().nullable().optional(),
  category: z.string().min(1),
  severity: z.enum(CRITIC_DEFECT_SEVERITIES),
  repairTarget: z.enum(CRITIC_REPAIR_TARGETS),
  detail: z.string().min(1),
  fixGuidance: z.string().optional(),
});

export const GeminiCriticDimensionScoresSchema = z.object({
  hookPull: z.number().min(1).max(10),
  visualNarrationSync: z.number().min(1).max(10),
  visualConsistency: z.number().min(1).max(10),
  motionQuality: z.number().min(1).max(10),
  cardLegibility: z.number().min(1).max(10),
  narrationProsody: z.number().min(1).max(10),
  musicSfxBalance: z.number().min(1).max(10),
  pacingVariety: z.number().min(1).max(10),
  factualConsistency: z.number().min(1).max(10),
  overallCoherence: z.number().min(1).max(10),
});

export const GeminiCriticResponseSchema = z.object({
  verdict: z.enum(['pass', 'surgical_fix', 'rewrite']),
  overallPass: z.boolean(),
  rationale: z.string().min(1),
  dimensionScores: GeminiCriticDimensionScoresSchema,
  defects: z.array(GeminiCriticDefectSchema).default([]),
});

export type BeatTimingExpectation = {
  beatId: string;
  chapterIndex: number;
  startSec: number;
  endSec: number;
  clauseText: string;
  visualStrategy: VisualPlanBeat['visualStrategy'];
  expectedVisual: string;
};

export type EvaluateExplainerVideoOptions = {
  stub?: boolean;
  direction?: ResolvedDirection;
  retryGuard?: RetryGuard;
  scriptText?: string;
  transcriptWords?: TranscriptSegment[];
  chunkPaths?: string[];
  sceneMapping?: EvidenceSceneMapping;
  narrationSeconds?: number;
  videoKind?: 'long' | 'short';
  enforceLongShotPacing?: boolean;
  /** Enforce playbackRate >= 0.70 stretch bounds on video-clip beats (default true unless skipRenderSpecChecks). */
  enforceVideoClipPacing?: boolean;
  /** Skip strict 7AI render spec gates (1080p/30fps/-14 LUFS/narration match) — used ONLY when calibrating external human reference YouTube downloads. */
  skipRenderSpecChecks?: boolean;
  /** Optional public YouTube URL to evaluate directly via Gemini fileUri without local .mp4 download. */
  youtubeUrl?: string;
  /** Optional ReferenceBenchmarkProfile priors; auto-loads studio/data/calibration/reference-benchmark-profile.json when omitted. Pass null to disable. */
  referenceProfile?: ReferenceBenchmarkProfile | null;
  /** Override byte threshold above which a lightweight 720p review proxy is transcoded. */
  reviewProxyThresholdBytes?: number;
  /** Override duration threshold (seconds) above which multi-chapter chunking is used. */
  singlePassMaxDurationSec?: number;
  /** Persist deterministic + multimodal verdicts directly into `bible.qaReports` (default true). */
  mutateBible?: boolean;
};

export type EvaluateExplainerVideoResult = {
  verdict: MultimodalCriticVerdict;
  deterministic: DeterministicQualityReport;
  deterministicBlockingDefects: MultimodalCriticDefect[];
  audioDefects: AudioDefect[];
  llmCalls: LLMResponse[];
  totalCostUsd: number;
};

function summarizeBeatExpectedVisual(beat: VisualPlanBeat): string {
  if (beat.visualStrategy === 'editorial-card' && beat.cardSpec) {
    try {
      const summary = summarizeEditorialCard(beat.cardSpec as never);
      return `[EDITORIAL CARD: ${summary.kind}] ${summary.summary}`;
    } catch {
      return `[EDITORIAL CARD] ${JSON.stringify(beat.cardSpec).slice(0, 180)}`;
    }
  }
  if (beat.visualStrategy === 'motion-diagram' && beat.motionDiagram) {
    const parsed = MotionDiagramSpecSchema.safeParse(beat.motionDiagram);
    if (parsed.success) {
      const summary = summarizeMotionDiagram(parsed.data);
      return `[MOTION DIAGRAM: ${summary.kind} (${summary.tone})] ${summary.summary}`;
    }
    return `[MOTION DIAGRAM] ${JSON.stringify(beat.motionDiagram).slice(0, 180)}`;
  }
  if (beat.visualStrategy === 'generative-video') {
    return `[GENERATIVE VIDEO: ${beat.videoMode ?? 'text-to-video'}] ${beat.videoPrompt ?? beat.stillPrompt ?? beat.clauseText}`;
  }
  if (beat.visualStrategy === 'stock-clip') {
    return `[STOCK CLIP] ${beat.stockQuery ?? beat.clauseText}`;
  }
  return `[AI STILL] ${beat.stillPrompt ?? beat.clauseText}`;
}

export function buildBeatTimingExpectations(
  bible: Pick<ProductionBible, 'visualPlan' | 'renderedAssets'>,
  sceneMapping?: EvidenceSceneMapping,
): BeatTimingExpectation[] {
  const beats = bible.visualPlan?.beats ?? [];
  if (beats.length === 0) return [];

  const mappedById = new Map((sceneMapping?.scenes ?? []).map((s) => [s.sceneId, s]));
  let cursor = 0;

  return beats.map((beat, idx) => {
    const mapped = mappedById.get(beat.beatId) ?? sceneMapping?.scenes[idx];
    const estDur = beat.estimatedDurationSec ?? 4.0;
    const startSec = mapped ? mapped.startSec : cursor;
    const endSec = mapped ? mapped.endSec : cursor + estDur;
    cursor = endSec;
    return {
      beatId: beat.beatId,
      chapterIndex: beat.chapterIndex,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(endSec.toFixed(2)),
      clauseText: beat.clauseText,
      visualStrategy: beat.visualStrategy,
      expectedVisual: summarizeBeatExpectedVisual(beat),
    };
  });
}

export function resolveBeatIdForTimestamp(
  timestampSec: number,
  beatTimings: BeatTimingExpectation[],
): { beatId?: string; chapterIndex?: number } {
  if (beatTimings.length === 0) return {};
  const exact = beatTimings.find((b) => b.startSec <= timestampSec && timestampSec < b.endSec);
  if (exact) return { beatId: exact.beatId, chapterIndex: exact.chapterIndex };

  let nearest = beatTimings[0];
  let bestDist = Math.abs(timestampSec - (nearest.startSec + nearest.endSec) / 2);
  for (const b of beatTimings) {
    const dist = Math.min(Math.abs(timestampSec - b.startSec), Math.abs(timestampSec - b.endSec));
    if (dist < bestDist) {
      bestDist = dist;
      nearest = b;
    }
  }
  return bestDist <= 10 ? { beatId: nearest.beatId, chapterIndex: nearest.chapterIndex } : {};
}

function extractScriptAndAudioContext(
  bible: ProductionBible,
  options: EvaluateExplainerVideoOptions,
): {
  scriptText: string;
  transcriptWords: TranscriptSegment[];
  chunkPaths: string[];
} {
  const scriptText =
    options.scriptText ??
    bible.script?.sanctionedScriptText ??
    bible.script?.drafts[bible.script.drafts.length - 1]?.text ??
    '';

  const rawWords = options.transcriptWords ?? (bible.renderedAssets?.wordTimestamps as TranscriptSegment[] | undefined) ?? [];
  const transcriptWords = rawWords.filter(
    (w): w is TranscriptSegment =>
      Boolean(w && typeof w.text === 'string' && typeof w.startMs === 'number' && typeof w.endMs === 'number'),
  );

  const segmentChunks = (bible.renderedAssets?.narrationSegments ?? [])
    .flatMap((seg) => {
      const s = seg as { chunkPaths?: unknown; audioPath?: unknown };
      if (Array.isArray(s.chunkPaths)) {
        return s.chunkPaths.filter((p): p is string => typeof p === 'string' && p.length > 0);
      }
      return typeof s.audioPath === 'string' && s.audioPath.length > 0 ? [s.audioPath] : [];
    });
  const chunkPaths = options.chunkPaths ?? segmentChunks;

  return { scriptText, transcriptWords, chunkPaths };
}

export async function runMultimodalDeterministicGate(
  bible: ProductionBible,
  mp4Path: string,
  options: EvaluateExplainerVideoOptions = {},
): Promise<{
  report: DeterministicQualityReport;
  blockingDefects: MultimodalCriticDefect[];
  audioDefects: AudioDefect[];
  durationSec: number;
}> {
  const youtubeTarget = options.youtubeUrl ?? (isYouTubeUrl(mp4Path) ? mp4Path : undefined);
  if (youtubeTarget) {
    const canonical = canonicalizeYouTubeUrl(youtubeTarget);
    return {
      report: {
        passed: true,
        checks: [
          {
            name: 'remote_youtube_target',
            passed: true,
            detail: `Remote YouTube calibration target (${canonical}); skipped local ffprobe/ebur128/audio-hole checks.`,
          },
        ],
      },
      blockingDefects: [],
      audioDefects: [],
      durationSec: bible.targetSeconds,
    };
  }

  const checks: DeterministicQualityReport['checks'] = [];
  const blockingDefects: MultimodalCriticDefect[] = [];
  const videoKind = options.videoKind ?? 'long';
  const profile = qualityProfileFor(videoKind);
  const { scriptText, transcriptWords, chunkPaths } = extractScriptAndAudioContext(bible, options);

  const metrics = await measureQualityMetrics({
    videoPath: mp4Path,
    captionsEnabled: false,
    visualSource: 'hybrid',
    profile,
    ...(options.sceneMapping?.scenes.length
      ? { plannedShotSeconds: options.sceneMapping.scenes.map((s) => s.endSec - s.startSec) }
      : {}),
  });
  const durationSec = metrics.durationSeconds ?? 0;

  if (!options.skipRenderSpecChecks) {
    const hasPlannedScenes = Boolean(
      options.sceneMapping?.scenes.length || bible.visualPlan?.beats.length,
    );
    const hardErr = hardFailureReason(
      metrics,
      profile,
      {
        videoSeconds: durationSec,
        narrationSeconds: options.narrationSeconds,
      },
      { enforceLongShotPacing: options.enforceLongShotPacing ?? (videoKind === 'long' && hasPlannedScenes) },
    );
    const streamPassed = hardErr === null || hardErr.startsWith('Loudness');
    checks.push({
      name: 'ffprobe_stream',
      passed: streamPassed,
      detail: streamPassed ? `${metrics.width}x${metrics.height}@${metrics.fps ?? '?'}fps ${durationSec.toFixed(1)}s` : hardErr ?? undefined,
    });
    if (!streamPassed && hardErr) {
      const isShotHold = hardErr.includes('Longest AI still shot');
      const isDuration = !isShotHold && (hardErr.includes('Duration') || hardErr.includes('narration'));
      const offendingScenes =
        isShotHold && options.sceneMapping?.scenes.length
          ? options.sceneMapping.scenes.filter(
              (s) =>
                s.visualKind !== 'video-clip' &&
                s.endSec - s.startSec > profile.maxShotSeconds + 0.01,
            )
          : [];
      if (offendingScenes.length > 0) {
        for (const s of offendingScenes) {
          const holdSec = s.endSec - s.startSec;
          blockingDefects.push({
            category: 'pacing_hold_exceeded',
            severity: 'blocking',
            repairTarget: 'pacing',
            beatId: s.sceneId,
            chapterIndex: s.chapterIndex,
            timestampSec: Number(s.startSec.toFixed(2)),
            endSec: Number(s.endSec.toFixed(2)),
            detail: `AI still shot '${s.sceneId}' is ${holdSec.toFixed(1)}s (pacing limit: ${profile.maxShotSeconds.toFixed(1)}s); split or tighten still hold`,
          });
        }
      } else {
        blockingDefects.push({
          category: isDuration ? 'duration_mismatch' : isShotHold ? 'pacing_hold_exceeded' : 'stream_spec_error',
          severity: 'blocking',
          repairTarget: isDuration || isShotHold ? 'pacing' : 'video_clip',
          timestampSec: 0,
          detail: hardErr,
        });
      }
    }

    // Strict -14 +/- 1.5 LUFS check
    const lufs = metrics.integratedLufs;
    const lufsPassed =
      lufs !== null && Math.abs(lufs - MULTIMODAL_LUFS_TARGET) <= MULTIMODAL_LUFS_TOLERANCE;
    const lufsDetail =
      lufs === null
        ? 'ebur128 integrated loudness unmeasurable'
        : `Integrated loudness ${lufs.toFixed(1)} LUFS (spec: ${MULTIMODAL_LUFS_TARGET} ±${MULTIMODAL_LUFS_TOLERANCE} LUFS)`;
    checks.push({ name: 'ebur128_loudness', passed: lufsPassed, detail: lufsDetail });
    if (!lufsPassed) {
      blockingDefects.push({
        category: 'lufs_out_of_range',
        severity: 'blocking',
        repairTarget: 'audio_line',
        timestampSec: 0,
        detail: lufsDetail,
      });
    }

    // Strict <= -1.0 dBTP true peak check
    const truePeak = metrics.truePeakDb;
    const truePeakPassed = truePeak !== null && truePeak <= MULTIMODAL_MAX_TRUE_PEAK_DB;
    const truePeakDetail =
      truePeak === null
        ? 'ebur128 true peak unmeasurable'
        : `True peak ${truePeak.toFixed(2)} dBTP (spec: <= ${MULTIMODAL_MAX_TRUE_PEAK_DB} dBTP)`;
    checks.push({ name: 'ebur128_true_peak', passed: truePeakPassed, detail: truePeakDetail });
    if (!truePeakPassed) {
      blockingDefects.push({
        category: 'true_peak_exceeded',
        severity: 'blocking',
        repairTarget: 'audio_line',
        timestampSec: 0,
        detail: truePeakDetail,
      });
    }
  } else {
    checks.push({ name: 'ffprobe_stream', passed: true, detail: `Calibration skip (${durationSec.toFixed(1)}s)` });
  }

  // Audio volume sanity + packet timeline hole check (>0.5s)
  const volumeStats = await probeVolumeStats(mp4Path);
  const notSilent = volumeStats.meanVolumeDb === null || volumeStats.meanVolumeDb >= -45;
  if (!notSilent) {
    checks.push({
      name: 'audio_volume',
      passed: false,
      detail: `Audio is effectively silent (${volumeStats.meanVolumeDb?.toFixed(1)} dB)`,
    });
    blockingDefects.push({
      category: 'silent_audio',
      severity: 'blocking',
      repairTarget: 'audio_line',
      timestampSec: 0,
      detail: `Audio is effectively silent (mean volume ${volumeStats.meanVolumeDb?.toFixed(1)} dB)`,
    });
  }

  let audioTimelineProblemDetail: string | null;
  try {
    const timeline = await probeAudioTimeline(mp4Path);
    audioTimelineProblemDetail = audioTimelineProblem(timeline);
  } catch (error) {
    audioTimelineProblemDetail = `probeAudioTimeline failed: ${error instanceof Error ? error.message : String(error)}`;
  }
  const timelinePassed = audioTimelineProblemDetail === null;
  checks.push({
    name: 'audio_timeline',
    passed: timelinePassed,
    detail: timelinePassed ? 'Zero >0.5s audio packet holes' : audioTimelineProblemDetail ?? undefined,
  });
  if (!timelinePassed && audioTimelineProblemDetail) {
    const tsMatch = audioTimelineProblemDetail.match(/at\s+(\d+(?:\.\d+)?)s/);
    blockingDefects.push({
      category: 'audio_hole',
      severity: 'blocking',
      repairTarget: 'audio_line',
      timestampSec: tsMatch ? Number(tsMatch[1]) : 0,
      detail: audioTimelineProblemDetail,
    });
  }

  // ASR intelligibility + chunk join continuity + clipping check (blocking when failed)
  let audioDefects: AudioDefect[] = [];
  if ((scriptText.trim().length > 0 && transcriptWords.length > 0) || chunkPaths.length > 0) {
    const qa = await runAudioQa({
      scriptText,
      transcriptWords,
      ...(chunkPaths.length > 0 ? { chunkPaths } : {}),
    });
    audioDefects = qa.defects;
    checks.push({
      name: 'audio_qa',
      passed: qa.passed,
      detail: qa.passed
        ? `Audio QA passed (${qa.defects.length} non-blocking notes)`
        : qa.defects
            .filter((d) => d.severity === 'fail')
            .map((d) => d.detail)
            .join('; '),
    });
    if (!qa.passed) {
      for (const defect of qa.defects.filter((d) => d.severity === 'fail')) {
        blockingDefects.push({
          category: `audio_qa_${defect.kind}`,
          severity: 'blocking',
          repairTarget: 'audio_line',
          timestampSec: defect.timestampSec ?? 0,
          detail: defect.detail,
        });
      }
    }
  }

  // Technical evidence checks (critical scene substitution, caption/overlay overlap, clue dwell)
  if (options.sceneMapping) {
    const technical = runTechnicalEvidenceChecks({
      sceneMapping: options.sceneMapping,
      format: videoKind,
      captionsEnabled: false,
      captionCues: transcriptWords,
      videoWidth: metrics.width,
      videoHeight: metrics.height,
      audioDurationSeconds: options.narrationSeconds ?? durationSec,
    });
    checks.push({
      name: 'technical_evidence',
      passed: technical.passed,
      detail: technical.passed
        ? 'Technical evidence checks passed'
        : technical.failures.map((f) => f.message).join('; '),
    });
    if (!technical.passed) {
      for (const failure of technical.failures) {
        blockingDefects.push({
          beatId: failure.sceneId,
          category: failure.code,
          severity: 'blocking',
          repairTarget: failure.code === 'overlay_caption_overlap' ? 'card' : 'still',
          timestampSec: failure.timestampSeconds ?? 0,
          detail: failure.message,
        });
      }
    }
  }

  // SFX audibility check ($0): ensures SFX cues are normalized and mixed above the buried threshold
  const rawSfxCues = Array.isArray(bible.renderedAssets?.sfxCues) ? bible.renderedAssets.sfxCues : [];
  if (!options.skipRenderSpecChecks && rawSfxCues.length > 0) {
    const loudnessCache = new Map<string, number | null>();
    const sfxIssues: string[] = [];
    for (const rawCue of rawSfxCues) {
      const cue = rawCue as {
        filePath?: unknown;
        gainDb?: unknown;
        timestampSec?: unknown;
        kind?: unknown;
        assetId?: unknown;
      };
      const filePath = typeof cue.filePath === 'string' && cue.filePath.trim() ? cue.filePath : undefined;
      const gainDb = typeof cue.gainDb === 'number' && Number.isFinite(cue.gainDb) ? cue.gainDb : undefined;
      const ts = typeof cue.timestampSec === 'number' && Number.isFinite(cue.timestampSec) ? cue.timestampSec : 0;
      const label = String(cue.kind ?? cue.assetId ?? 'sfx');

      let sourceRef: number | null = null;
      if (filePath) {
        if (loudnessCache.has(filePath)) {
          sourceRef = loudnessCache.get(filePath)!;
        } else {
          const lufs = await measureIntegratedLufs(filePath).catch(() => null);
          // EBU R128 returns its -70.0 LUFS floor sentinel for crisp transients shorter than a 400ms block;
          // fall back to RMS mean_volume via volumedetect so legitimate short SFX are measured accurately.
          if (lufs !== null && Number.isFinite(lufs) && lufs > -69) {
            sourceRef = lufs;
          } else {
            const vol = await probeVolumeStats(filePath).catch(() => ({ meanVolumeDb: null, maxVolumeDb: null }));
            sourceRef = vol.meanVolumeDb !== null && Number.isFinite(vol.meanVolumeDb) ? vol.meanVolumeDb : null;
          }
          loudnessCache.set(filePath, sourceRef);
        }
      }

      const effectiveLufs =
        sourceRef !== null && gainDb !== undefined ? Number((sourceRef + gainDb).toFixed(1)) : null;
      const reasons: string[] = [];
      if (gainDb !== undefined && gainDb < MIN_SFX_GAIN_DB) {
        reasons.push(`gainDb=${gainDb} dB (< ${MIN_SFX_GAIN_DB} dB)`);
      }
      if (sourceRef !== null && sourceRef < MIN_SFX_SOURCE_LUFS) {
        reasons.push(`source=${sourceRef.toFixed(1)} LUFS (< ${MIN_SFX_SOURCE_LUFS})`);
      }
      if (effectiveLufs !== null && effectiveLufs < MIN_SFX_EFFECTIVE_LUFS) {
        reasons.push(`effective=${effectiveLufs.toFixed(1)} LUFS (< ${MIN_SFX_EFFECTIVE_LUFS})`);
      }
      if (reasons.length > 0) {
        const msg = `SFX cue '${label}' at ${ts.toFixed(2)}s is too quiet/inaudible (${reasons.join(', ')})`;
        sfxIssues.push(msg);
        blockingDefects.push({
          category: 'sfx_inaudible',
          severity: 'blocking',
          repairTarget: 'audio_line',
          timestampSec: Number(ts.toFixed(2)),
          detail: msg,
        });
      }
    }
    const sfxPassed = sfxIssues.length === 0;
    checks.push({
      name: 'sfx_audibility',
      passed: sfxPassed,
      detail: sfxPassed
        ? `${rawSfxCues.length} SFX cue(s) within audible loudness & mix range`
        : sfxIssues[0],
    });
  }

  // Video-clip stretch pacing check ($0): ensures generative video-clip beats fit >= 0.70x playbackRate stretch
  const shouldCheckVideoClipPacing = options.enforceVideoClipPacing ?? !options.skipRenderSpecChecks;
  if (shouldCheckVideoClipPacing && options.sceneMapping?.scenes.length) {
    const shotDurByBeatId = new Map<string, number>();
    for (const rawAsset of bible.renderedAssets?.shotAssets ?? []) {
      const a = rawAsset as { beatId?: unknown; durationSec?: unknown };
      if (typeof a.beatId === 'string' && typeof a.durationSec === 'number' && a.durationSec > 0) {
        shotDurByBeatId.set(a.beatId, a.durationSec);
      }
    }
    const clipViolations: string[] = [];
    let checkedClips = 0;
    for (const scene of options.sceneMapping.scenes) {
      if (scene.visualKind !== 'video-clip') continue;
      const clipDur = scene.clipDurationSec ?? shotDurByBeatId.get(scene.sceneId);
      if (clipDur === undefined || !Number.isFinite(clipDur) || clipDur <= 0) continue;
      checkedClips += 1;
      const beatDur = scene.endSec - scene.startSec;
      const maxStretchSec = clipDur / MIN_VIDEO_CLIP_PLAYBACK_RATE;
      if (beatDur > maxStretchSec + 0.05) {
        const msg = `Video-clip beat '${scene.sceneId}' (${beatDur.toFixed(2)}s) exceeds 0.70x smooth stretch limit (${maxStretchSec.toFixed(2)}s for ${clipDur.toFixed(2)}s clip)`;
        clipViolations.push(msg);
        blockingDefects.push({
          beatId: scene.sceneId,
          chapterIndex: scene.chapterIndex,
          timestampSec: Number(scene.startSec.toFixed(2)),
          endSec: Number(scene.endSec.toFixed(2)),
          category: 'video_clip_pacing',
          severity: 'blocking',
          repairTarget: 'video_clip',
          detail: msg,
        });
      }
    }
    if (checkedClips > 0) {
      const clipPacingPassed = clipViolations.length === 0;
      checks.push({
        name: 'video_clip_pacing',
        passed: clipPacingPassed,
        detail: clipPacingPassed
          ? `${checkedClips} video-clip scene(s) within 0.70x playback stretch range`
          : clipViolations[0],
      });
    }
  }

  // P4-T4 (AC5): $0 layout hygiene over what was routed to render, before any paid Gemini upload.
  if (!options.skipRenderSpecChecks && bible.visualPlan && (bible.renderedAssets?.shotAssets?.length ?? 0) > 0) {
    const hygiene = auditPreCriticLayoutHygiene(bible, { sceneMapping: options.sceneMapping, checkFiles: true });
    checks.push({ name: 'layout_hygiene', passed: hygiene.passed, detail: hygiene.detail });
    blockingDefects.push(...hygiene.defects);
  }

  // P4-T4 (AC5): the render must carry the whole narration (a truncated mux wastes a Critic pass).
  if (
    !options.skipRenderSpecChecks &&
    typeof options.narrationSeconds === 'number' &&
    options.narrationSeconds > 0 &&
    durationSec > 0
  ) {
    const covers = durationSec + 0.25 >= options.narrationSeconds;
    checks.push({
      name: 'narration_duration_sanity',
      passed: covers,
      detail: covers
        ? `Video ${durationSec.toFixed(2)}s covers narration ${options.narrationSeconds.toFixed(2)}s`
        : `Video ${durationSec.toFixed(2)}s ends before narration ${options.narrationSeconds.toFixed(2)}s`,
    });
    if (!covers) {
      blockingDefects.push({
        category: 'narration_truncated',
        severity: 'blocking',
        repairTarget: 'pacing',
        timestampSec: Math.max(0, durationSec - 0.5),
        detail: `Rendered video (${durationSec.toFixed(2)}s) is shorter than its narration (${options.narrationSeconds.toFixed(2)}s).`,
      });
    }
  }

  return {
    report: { passed: blockingDefects.length === 0, checks },
    blockingDefects,
    audioDefects,
    durationSec,
  };
}

async function encode720pReviewProxy(srcPath: string, dstPath: string): Promise<void> {
  await execFileAsync(env.FFMPEG_PATH, [
    '-y',
    '-i',
    srcPath,
    '-vf',
    'scale=-2:720',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '28',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    dstPath,
  ]);
}

async function extractMp4Segment(srcPath: string, dstPath: string, startSec: number, endSec: number): Promise<void> {
  const durationSec = Math.max(0.5, endSec - startSec);
  await execFileAsync(env.FFMPEG_PATH, [
    '-y',
    '-ss',
    startSec.toFixed(3),
    '-i',
    srcPath,
    '-t',
    durationSec.toFixed(3),
    '-vf',
    'scale=-2:720',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    dstPath,
  ]);
}

type ChapterGroup = {
  startSec: number;
  endSec: number;
  chapters: Array<{ chapterIndex: number; title: string; startSec: number; endSec: number }>;
  beats: BeatTimingExpectation[];
};

export function groupChaptersForChunkedReview(
  chapters: Array<{ chapterIndex: number; title: string; startSec: number; endSec: number }>,
  beatTimings: BeatTimingExpectation[],
  maxChunkDurationSec: number = CHAPTER_CHUNK_MAX_DURATION_SEC,
): ChapterGroup[] {
  if (chapters.length === 0) return [];
  const groups: ChapterGroup[] = [];
  let current: ChapterGroup | null = null;

  for (const ch of chapters) {
    if (!current || (ch.endSec - current.startSec > maxChunkDurationSec && current.chapters.length > 0)) {
      if (current) groups.push(current);
      current = {
        startSec: ch.startSec,
        endSec: ch.endSec,
        chapters: [ch],
        beats: [],
      };
    } else {
      current.endSec = ch.endSec;
      current.chapters.push(ch);
    }
  }
  if (current) groups.push(current);

  for (const group of groups) {
    const chapterSet = new Set(group.chapters.map((c) => c.chapterIndex));
    group.beats = beatTimings.filter((b) => chapterSet.has(b.chapterIndex));
  }
  return groups;
}

function buildCriticUserPrompt(params: {
  bible: ProductionBible;
  scriptText: string;
  beatTimings: BeatTimingExpectation[];
  chapters: Array<{ chapterIndex: number; title: string; startSec: number; endSec: number }>;
  timeOffsetSec: number;
  durationSec: number;
  referenceProfile?: ReferenceBenchmarkProfile | null;
}): string {
  const lines = [
    '<video-context>',
    JSON.stringify(
      {
        runId: params.bible.runId,
        targetSeconds: params.bible.targetSeconds,
        clipDurationSec: Number(params.durationSec.toFixed(2)),
        clipGlobalStartSec: Number(params.timeOffsetSec.toFixed(2)),
        hookParadox: params.bible.storyArchitecture?.hookParadox,
        centralQuestion: params.bible.storyArchitecture?.centralQuestion,
      },
      null,
      2,
    ),
    '</video-context>',
  ];

  if (params.chapters.length > 0) {
    lines.push(
      '<chapter-boundaries>',
      JSON.stringify(
        params.chapters.map((c) => ({
          chapterIndex: c.chapterIndex,
          title: c.title,
          clipStartSec: Number(Math.max(0, c.startSec - params.timeOffsetSec).toFixed(2)),
          clipEndSec: Number(Math.max(0, c.endSec - params.timeOffsetSec).toFixed(2)),
          globalStartSec: Number(c.startSec.toFixed(2)),
          globalEndSec: Number(c.endSec.toFixed(2)),
        })),
        null,
        2,
      ),
      '</chapter-boundaries>',
    );
  }

  if (params.beatTimings.length > 0) {
    lines.push(
      '<beats-context>',
      JSON.stringify(
        params.beatTimings.map((b) => ({
          beatId: b.beatId,
          chapterIndex: b.chapterIndex,
          clipStartSec: Number(Math.max(0, b.startSec - params.timeOffsetSec).toFixed(2)),
          clipEndSec: Number(Math.max(0, b.endSec - params.timeOffsetSec).toFixed(2)),
          visualStrategy: b.visualStrategy,
          clauseText: b.clauseText,
          expectedVisual: b.expectedVisual,
        })),
        null,
        2,
      ),
      '</beats-context>',
    );
  }

  if (params.referenceProfile) {
    lines.push(
      '<reference-benchmark-priors>',
      JSON.stringify(
        {
          sampleCount: params.referenceProfile.sampleCount,
          hookFirst30s: params.referenceProfile.aggregate.hookFirst30s,
          pacing: params.referenceProfile.aggregate.pacing,
          visualMixPercent: params.referenceProfile.aggregate.visualMixPercent,
          audioAndNarration: params.referenceProfile.aggregate.audioAndNarration,
          qualityPriors: params.referenceProfile.aggregate.qualityPriors,
        },
        null,
        2,
      ),
      '</reference-benchmark-priors>',
    );
  }

  const windowSfxCues = (Array.isArray(params.bible.renderedAssets?.sfxCues)
    ? params.bible.renderedAssets.sfxCues
    : []
  )
    .map((raw) => raw as { timestampSec?: unknown; kind?: unknown; assetId?: unknown; gainDb?: unknown; placement?: unknown })
    .filter(
      (c) =>
        typeof c.timestampSec === 'number' &&
        Number.isFinite(c.timestampSec) &&
        c.timestampSec >= params.timeOffsetSec - 0.1 &&
        c.timestampSec <= params.timeOffsetSec + params.durationSec + 0.1,
    )
    .map((c) => ({
      timestampSec: Number(Math.max(0, (c.timestampSec as number) - params.timeOffsetSec).toFixed(2)),
      kind: String(c.kind ?? c.assetId ?? 'sfx'),
      ...(typeof c.gainDb === 'number' ? { gainDb: c.gainDb } : {}),
      ...(typeof c.placement === 'string' ? { placement: c.placement } : {}),
    }));

  if (windowSfxCues.length > 0) {
    lines.push(
      '<sfx-cues-context>',
      JSON.stringify({ count: windowSfxCues.length, cues: windowSfxCues }, null, 2),
      '</sfx-cues-context>',
    );
  }

  if (params.scriptText.trim()) {
    lines.push('<script-data>', params.scriptText, '</script-data>');
  }

  return lines.join('\n\n');
}

function normalizeCriticDefects(
  rawDefects: z.infer<typeof GeminiCriticDefectSchema>[],
  beatTimings: BeatTimingExpectation[],
  timeOffsetSec: number,
): MultimodalCriticDefect[] {
  const validBeatMap = new Map(beatTimings.map((b) => [b.beatId, b]));
  return rawDefects.map((d) => {
    const globalTimestamp = Number((d.timestampSec + timeOffsetSec).toFixed(2));
    const globalEnd = typeof d.endSec === 'number' ? Number((d.endSec + timeOffsetSec).toFixed(2)) : undefined;
    const directBeat = d.beatId ? validBeatMap.get(d.beatId) : undefined;
    const resolved = directBeat
      ? { beatId: directBeat.beatId, chapterIndex: directBeat.chapterIndex }
      : resolveBeatIdForTimestamp(globalTimestamp, beatTimings);
    return {
      ...(resolved.beatId ? { beatId: resolved.beatId } : {}),
      ...(typeof (d.chapterIndex ?? resolved.chapterIndex) === 'number'
        ? { chapterIndex: d.chapterIndex ?? resolved.chapterIndex }
        : {}),
      timestampSec: globalTimestamp,
      ...(globalEnd !== undefined ? { endSec: globalEnd } : {}),
      category: d.category,
      severity: d.severity,
      repairTarget: d.repairTarget,
      detail: d.detail,
      ...(d.fixGuidance ? { fixGuidance: d.fixGuidance } : {}),
    };
  });
}

function normalizeDimensionScores(raw: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of CRITIC_DIMENSION_KEYS) {
    const val = raw[key];
    out[key] = typeof val === 'number' && Number.isFinite(val) ? Math.min(10, Math.max(1, val)) : 5;
  }
  return out;
}

export function mergeChunkCriticResults(
  chunks: Array<{
    parsed: z.infer<typeof GeminiCriticResponseSchema>;
    beatTimings: BeatTimingExpectation[];
    timeOffsetSec: number;
    costUsd: number;
    model: string;
  }>,
  proxyUsed: boolean,
): MultimodalCriticVerdict {
  const allDefects: MultimodalCriticDefect[] = [];
  const scoreSums: Record<string, number> = {};
  const rationales: string[] = [];
  let hasRewrite = false;
  let totalCostUsd = 0;

  for (const ch of chunks) {
    totalCostUsd += ch.costUsd;
    rationales.push(ch.parsed.rationale);
    if (ch.parsed.verdict === 'rewrite') hasRewrite = true;
    const scores = normalizeDimensionScores(ch.parsed.dimensionScores);
    for (const key of CRITIC_DIMENSION_KEYS) {
      scoreSums[key] = (scoreSums[key] ?? 0) + scores[key];
    }
    allDefects.push(...normalizeCriticDefects(ch.parsed.defects, ch.beatTimings, ch.timeOffsetSec));
  }

  const avgScores: Record<string, number> = {};
  for (const key of CRITIC_DIMENSION_KEYS) {
    avgScores[key] = Number((scoreSums[key] / Math.max(1, chunks.length)).toFixed(2));
  }

  const blockingCount = allDefects.filter((d) => d.severity === 'blocking').length;
  const overallPass = blockingCount === 0 && chunks.every((c) => c.parsed.overallPass);
  const verdict: MultimodalCriticVerdict['verdict'] = overallPass
    ? 'pass'
    : hasRewrite
      ? 'rewrite'
      : 'surgical_fix';

  return {
    verdict,
    overallPass,
    rationale: rationales.join(' | '),
    dimensionScores: avgScores,
    defects: allDefects,
    model: chunks[0]?.model,
    costUsd: Number(totalCostUsd.toFixed(6)),
    deterministicPassed: true,
    proxyUsed,
    chunkedReview: chunks.length > 1,
    evaluatedAt: new Date().toISOString(),
  };
}

function recordBibleReports(
  bible: ProductionBible,
  deterministic: DeterministicQualityReport,
  verdict: MultimodalCriticVerdict,
  mutateBible: boolean,
): void {
  if (!mutateBible) return;
  bible.qaReports = {
    deterministic,
    multimodalVerdicts: [...(bible.qaReports?.multimodalVerdicts ?? []), verdict],
    repairHistory: bible.qaReports?.repairHistory ?? [],
  };
}

function isPayloadTooLargeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const ctx = (error as { context?: { statusCode?: number; recoveryKind?: string } }).context;
  return ctx?.statusCode === 413 || ctx?.recoveryKind === 'payload_too_large';
}

export async function evaluateExplainerVideo(
  bible: ProductionBible,
  mp4Path: string,
  options: EvaluateExplainerVideoOptions = {},
): Promise<EvaluateExplainerVideoResult> {
  const mutateBible = options.mutateBible ?? true;

  // 1. Zero-cost deterministic pre-gate (blocks broken renders at $0 LLM cost)
  const gate = await runMultimodalDeterministicGate(bible, mp4Path, options);
  if (!gate.report.passed) {
    const failedNames = gate.report.checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.detail ?? 'failed'}`);
    const verdict: MultimodalCriticVerdict = {
      verdict: gate.blockingDefects.some((d) => d.repairTarget === 'pacing') ? 'rewrite' : 'surgical_fix',
      overallPass: false,
      rationale: `Deterministic pre-gate blocked Gemini review ($0.00): ${failedNames.join('; ')}`,
      defects: gate.blockingDefects,
      costUsd: 0,
      deterministicPassed: false,
      proxyUsed: false,
      evaluatedAt: new Date().toISOString(),
    };
    recordBibleReports(bible, gate.report, verdict, mutateBible);
    return {
      verdict,
      deterministic: gate.report,
      deterministicBlockingDefects: gate.blockingDefects,
      audioDefects: gate.audioDefects,
      llmCalls: [],
      totalCostUsd: 0,
    };
  }

  // 2. Stub short-circuit (for --stub / --render-only zero-spend runs)
  if (options.stub) {
    const verdict: MultimodalCriticVerdict = {
      verdict: 'stub_pass',
      overallPass: true,
      rationale: 'Deterministic pre-gate passed; stub mode skipped Gemini Video+Audio review ($0.00).',
      defects: [],
      costUsd: 0,
      deterministicPassed: true,
      proxyUsed: false,
      evaluatedAt: new Date().toISOString(),
    };
    recordBibleReports(bible, gate.report, verdict, mutateBible);
    return {
      verdict,
      deterministic: gate.report,
      deterministicBlockingDefects: [],
      audioDefects: gate.audioDefects,
      llmCalls: [],
      totalCostUsd: 0,
    };
  }

  // 3. Prepare beat timings, chapter boundaries, & optional ReferenceBenchmarkProfile priors
  const remoteYoutubeUrl =
    options.youtubeUrl || isYouTubeUrl(mp4Path)
      ? canonicalizeYouTubeUrl(options.youtubeUrl ?? mp4Path)
      : undefined;
  const referenceProfile =
    options.referenceProfile === undefined
      ? await loadReferenceBenchmarkProfile().catch(() => null)
      : options.referenceProfile;

  const { scriptText } = extractScriptAndAudioContext(bible, options);
  const beatTimings = buildBeatTimingExpectations(bible, options.sceneMapping);
  const narrationSegments = (bible.renderedAssets?.narrationSegments ?? []) as Array<{
    chapterIndex?: number;
    title?: string;
    startSec?: number;
    endSec?: number;
  }>;
  const chapterTimings = narrationSegments
    .filter((s) => typeof s.startSec === 'number' && typeof s.endSec === 'number')
    .map((s, idx) => ({
      chapterIndex: s.chapterIndex ?? idx,
      title: s.title ?? `Chapter ${(s.chapterIndex ?? idx) + 1}`,
      startSec: s.startSec!,
      endSec: s.endSec!,
    }));

  const tempFilesToClean: string[] = [];
  const llmCalls: LLMResponse[] = [];
  let proxyUsed = false;
  let reviewMp4Path = mp4Path;

  try {
    if (!remoteYoutubeUrl) {
      const stat = await fs.stat(mp4Path);
      const proxyThreshold = options.reviewProxyThresholdBytes ?? DEFAULT_REVIEW_PROXY_THRESHOLD_BYTES;
      if (stat.size > proxyThreshold || stat.size > MAX_GEMINI_FILE_BYTES) {
        const proxyPath = path.join(os.tmpdir(), `critic-proxy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`);
        tempFilesToClean.push(proxyPath);
        await encode720pReviewProxy(mp4Path, proxyPath);
        reviewMp4Path = proxyPath;
        proxyUsed = true;
      }
    }

    const hasSfxPlan =
      Array.isArray(bible.renderedAssets?.sfxCues) && bible.renderedAssets.sfxCues.length > 0;
    const system = buildMultimodalVideoCriticPrompt({
      direction: options.direction,
      visualStyle: resolveProfileVisualStyle(bible.channelProfile.visual).stylePrompt,
      visualNegativePrompt: resolveProfileVisualStyle(bible.channelProfile.visual).negativePrompt,
      hasBeatPlan: beatTimings.length > 0,
      hasSfxPlan,
    });

    const singlePassMaxSec = options.singlePassMaxDurationSec ?? SINGLE_PASS_MAX_DURATION_SEC;
    const chapterGroups =
      !remoteYoutubeUrl && gate.durationSec > singlePassMaxSec && chapterTimings.length > 1
        ? groupChaptersForChunkedReview(chapterTimings, beatTimings)
        : [];

    const runPass = async (passParams: {
      videoFilePath?: string;
      videoFileUri?: string;
      chapters: Array<{ chapterIndex: number; title: string; startSec: number; endSec: number }>;
      beats: BeatTimingExpectation[];
      timeOffsetSec: number;
      durationSec: number;
    }) => {
      const userPrompt = buildCriticUserPrompt({
        bible,
        scriptText,
        beatTimings: passParams.beats,
        chapters: passParams.chapters,
        timeOffsetSec: passParams.timeOffsetSec,
        durationSec: passParams.durationSec,
        referenceProfile,
      });

      const invokeJson = (attachment: { mediaType: string; filePath: string } | { mediaType: string; fileUri: string }): Promise<CallLLMJsonResult<z.infer<typeof GeminiCriticResponseSchema>>> =>
        callLLMJson({
          purpose: 'multimodal-video-critic',
          retryGuard: options.retryGuard,
          schema: GeminiCriticResponseSchema,
          system,
          messages: [
            {
              role: 'user',
              content: userPrompt,
              attachments: [attachment],
            },
          ],
        });

      let jsonRes: CallLLMJsonResult<z.infer<typeof GeminiCriticResponseSchema>>;
      if (passParams.videoFileUri) {
        jsonRes = await invokeJson({ mediaType: 'video/mp4', fileUri: passParams.videoFileUri });
      } else {
        const localFilePath = passParams.videoFilePath!;
        try {
          jsonRes = await invokeJson({ mediaType: 'video/mp4', filePath: localFilePath });
        } catch (error) {
          if (!proxyUsed && isPayloadTooLargeError(error)) {
            const fallbackProxy = path.join(
              os.tmpdir(),
              `critic-413-proxy-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`,
            );
            tempFilesToClean.push(fallbackProxy);
            await encode720pReviewProxy(localFilePath, fallbackProxy);
            proxyUsed = true;
            jsonRes = await invokeJson({ mediaType: 'video/mp4', filePath: fallbackProxy });
          } else {
            throw error;
          }
        }
      }

      llmCalls.push(...jsonRes.calls);
      if (!jsonRes.ok) {
        throw new Error(`Multimodal Video Critic returned unusable JSON: ${jsonRes.reason}`);
      }
      const passCostUsd = jsonRes.calls.reduce((sum, c) => sum + Number(c.costUsd ?? 0), 0);
      const model = jsonRes.calls[jsonRes.calls.length - 1]?.model ?? 'gemini-2.5-pro';
      return {
        parsed: jsonRes.value,
        beatTimings: passParams.beats,
        timeOffsetSec: passParams.timeOffsetSec,
        costUsd: passCostUsd,
        model,
      };
    };

    const chunkResults = [];
    if (remoteYoutubeUrl) {
      chunkResults.push(
        await runPass({
          videoFileUri: remoteYoutubeUrl,
          chapters: chapterTimings,
          beats: beatTimings,
          timeOffsetSec: 0,
          durationSec: gate.durationSec,
        }),
      );
    } else if (chapterGroups.length > 1) {
      for (let gi = 0; gi < chapterGroups.length; gi += 1) {
        const grp = chapterGroups[gi];
        const segPath = path.join(
          os.tmpdir(),
          `critic-chunk-${gi}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`,
        );
        tempFilesToClean.push(segPath);
        await extractMp4Segment(reviewMp4Path, segPath, grp.startSec, grp.endSec);
        chunkResults.push(
          await runPass({
            videoFilePath: segPath,
            chapters: grp.chapters,
            beats: grp.beats,
            timeOffsetSec: grp.startSec,
            durationSec: grp.endSec - grp.startSec,
          }),
        );
      }
    } else {
      chunkResults.push(
        await runPass({
          videoFilePath: reviewMp4Path,
          chapters: chapterTimings,
          beats: beatTimings,
          timeOffsetSec: 0,
          durationSec: gate.durationSec,
        }),
      );
    }

    const verdict = mergeChunkCriticResults(chunkResults, proxyUsed);
    recordBibleReports(bible, gate.report, verdict, mutateBible);

    return {
      verdict,
      deterministic: gate.report,
      deterministicBlockingDefects: [],
      audioDefects: gate.audioDefects,
      llmCalls,
      totalCostUsd: verdict.costUsd ?? 0,
    };
  } finally {
    await Promise.allSettled(tempFilesToClean.map((p) => fs.unlink(p)));
  }
}

export async function extractReferenceTelemetryFromYouTube(params: {
  id: string;
  youtubeUrl: string;
  title: string;
  topic: string;
  retryGuard?: RetryGuard;
}): Promise<ReferenceTelemetry> {
  const canonicalUrl = canonicalizeYouTubeUrl(params.youtubeUrl);
  const videoId = extractYouTubeVideoId(canonicalUrl)!;
  const jsonRes = await callLLMJson({
    purpose: 'multimodal-video-critic',
    retryGuard: params.retryGuard,
    schema: ReferenceTelemetryExtractionSchema,
    system: buildReferenceTelemetryPrompt(),
    messages: [
      {
        role: 'user',
        content: `<reference-context>\n${JSON.stringify({ id: params.id, title: params.title, topic: params.topic, url: canonicalUrl })}\n</reference-context>`,
        attachments: [{ mediaType: 'video/mp4', fileUri: canonicalUrl }],
      },
    ],
  });
  if (!jsonRes.ok) {
    throw new Error(`Reference telemetry extraction failed for ${params.id} (${canonicalUrl}): ${jsonRes.reason}`);
  }
  const costUsd = jsonRes.calls.reduce((sum, c) => sum + Number(c.costUsd ?? 0), 0);
  return {
    ...jsonRes.value,
    id: params.id,
    url: canonicalUrl,
    videoId,
    title: params.title,
    costUsd: Number(costUsd.toFixed(6)),
  };
}
