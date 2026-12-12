import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { transcribe, resolveMediaPurpose, resolveNarrationDirection, type TranscriptSegment } from '../../media';
import { synthesizeSegmentedNarration } from './long-narration';
import { buildStockShotList, normalizeStockClipToSegment } from './stock-shotlist';
import { searchStockFootage } from '../../stock-footage';
import { generateStills } from '../../ai-visuals';
import { stillsCacheDir } from '../../ai-visuals/cache';
import { alignShortScenes } from './scene-alignment';
import { execFileWithAbort } from '../../run-pipeline/abort-exec';
import { RunCancelledError } from '../../run-pipeline/cancellation-registry';
import { buildStyledScenePrompts, type SceneStyle } from './scene-prompts';
import { bindSceneAssets, createShortSceneMapping, UnresolvedCriticalSceneError, type BoundSceneAsset } from './scene-mapping';
import { composeTextOverlay, verifyComposedOverlay } from './text-overlay';
import { createStillDispatchHooks, type StillReservationContext } from '../../run-pipeline/spend-reservations';
import { pickAudioBedTrack } from '../../audio-bed';
import { creditLinesForSfx, ensureSfxAssetFile, findSfxAsset, type SfxAsset } from '../../audio-bed/sfx-manifest';
import { creditLinesForBeds } from '../../long-form/credits';
import { buildAudioCueSheet } from './sfx-cues';
import { env } from '../../config/env';
import { NonTransientStageError, getStageErrorContext } from '../../run-pipeline/retry-with-backoff';
import type { VideoSpend } from './spend';
import type { BrandAssets } from '../../types';
import { deriveVisualStockQuery, isStandaloneEditorialCard, planAiSceneQualities, ProductionPlanSchema, resolveSceneVisualKind, type AudioLayer, type CaptionStyle, type ProductionPlan, type VisualKind, type VisualSource } from './plan';
import {
  buildMotionCardSceneSpec,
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
  type MotionCardTimeline,
} from '../../editorial-cards';
import { DATA_DIR } from '../../config/paths';
import { QUALITY_SPEC, END_TAIL_SECONDS } from './quality-spec';
import { probeMediaSeconds, voiceLengthMismatch, finalLengthMismatch, shortDurationExceededReason, SHORTS_MAX_DURATION_SECONDS } from './duration-guards';
import { audioTimelineProblem, probeAudioTimeline } from './audio-guards';
import { alignScriptToWhisper, assertCaptionFontPresent, buildAss, groupCaptionCues, FONTS_DIR, type TimedWord } from './captions-ass';
import { HOOK_SECONDS } from '../../packaging/constants';
import { applyFrameZero } from '../../packaging/opening';
import { RENDER_PROFILES } from './render-profile';
import {
  buildSceneFramingHint,
  kenBurnsFilter,
  selectFramingMove,
  type FocalBox,
  type FramingMove,
  type SceneFramingHint,
} from './framing';
import { planSegmentTransitions, stitchSegmentsWithXfades } from './xfade';
import {
  buildAudioFilterGraph,
  computeBedGainDb,
  measureIntegratedLufs,
  parseLoudnormJson,
  type AudioSilenceWindow,
  type MeasuredLoudness,
} from './audio-mix';

// Video Generation agent — AGENT_FLEET_DESIGN.md Section 4.6. TTS voiceover +
// burned captions + a real visual source, assembled with FFmpeg scripted
// directly — no rendering SaaS, per Task 8's toolchain choice. Two visual
// sources as of Sprint 2 Task 2 (E2): real stock footage (Week 4 Task 1,
// Path A of docs/decisions/VIDEO_GENERATION_LOOP_AND_VISUAL_STRATEGY.md,
// still the default) and AI-generated stills animated Ken-Burns-style (Path
// B, studio/src/ai-visuals/) — full generative AI video is deliberately not
// a third option, see KNOWN_ISSUES_AND_BLOCKERS.md §6. The production plan
// (visual source, caption style, footage/scene prompts) comes from plan.ts's
// LLM call, made by the caller (state-machine.ts) — this file is the
// deterministic assembly half only.

const execFileAsync = promisify(execFile);

export const VideoGenerationOutputSchema = z.object({
  videoPath: z.string().min(1),
  durationSeconds: z.number(),
  aspectRatio: z.string(),
  plan: ProductionPlanSchema.optional(),
  // Sprint 4 Task 9: set only by a long-form render (long-form.ts). A Short's output is unchanged.
  videoKind: z.enum(['short', 'long']).optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  fps: z.number().optional(),
  frameCount: z.number().nullable().optional(),
  chapterTimings: z.array(z.object({ title: z.string(), startSec: z.number(), endSec: z.number() })).optional(),
  subtitlesPath: z.string().optional(),
  voice: z.string().optional(),
  quoteVoice: z.string().optional(),
  usedQuoteVoice: z.boolean().optional(),
  // Long-form: the narration pace actually measured, to keep the script-length target calibrated.
  scriptWordCount: z.number().optional(),
  narrationSeconds: z.number().optional(),
  measuredWordsPerMinute: z.number().optional(),
  audioBeds: z.array(z.string()).optional(),
  bedCredits: z.array(z.string()).optional(),
  sfxCueCount: z.number().int().optional(),
  // Sprint 5 Task 8 (R6): pictures that still showed a logo, readable text, an invented figure or a scene
  // against its narration after their one regeneration. Shown at Video Review and Gate 2.
  flaggedStills: z.array(z.object({
    sceneIndex: z.number().int(),
    sceneId: z.string(),
    issues: z.array(z.object({ kind: z.string(), detail: z.string() })),
  })).optional(),
  stillCheck: z.object({
    checked: z.number().int(),
    unchecked: z.number().int(),
    flaggedFirstPass: z.number().int(),
    regenerated: z.number().int(),
    stillFlagged: z.number().int(),
  }).optional(),
});
export type VideoGenerationOutput = z.infer<typeof VideoGenerationOutputSchema>;

// One aggregated UsageEvent per invocation for the TTS+transcription+footage
// half (FFmpeg/Pexels cost $0) — docs/execution/week3/SCHEMA.md's "one row
// per agent invocation, not three" design. The production-planning LLM call
// is metered separately by the caller (its own agent='video-production-planning'
// row), since it's a distinct purpose or may be skipped entirely (test
// overrides) — see state-machine.ts's runVideoGenerationStage.
export type VideoGenerationUsage = {
  provider: string;
  model: string;
  characterCount: number;
  audioDurationSeconds: number;
  costUsd: string;
  metadata: {
    captionsEnabled: boolean;
    captionStyle: CaptionStyle;
    // Sprint 2 Task 2 (E2) — always present; which of the two groups below
    // is populated depends on it.
    visualSource: VisualSource;
    // 'stock-footage' only.
    stockFootageProvider?: string;
    stockFootageQuery?: string;
    stockFootageSourceId?: string;
    // Sprint 4 Task 8 (R5) — the shot list: one entry per beat, in order.
    stockFootageQueries?: string[];
    stockFootageSourceIds?: string[];
    stockFootageClipCount?: number;
    stockFootageCostUsd?: string;
    // 'ai-stills' only.
    aiVisualsProvider?: string;
    aiVisualsModel?: string;
    aiVisualsStillCount?: number;
    // Sprint 4 Task 8 (R6) — scene prompts the provider's safety system refused.
    aiVisualsSkippedStills?: number;
    aiVisualsCostUsd?: string;
    // Sprint 4 Task 9: long-form only. Narration and stills are booked per call as they are paid
    // for, so this aggregated row carries $0 and these figures are for information only.
    videoKind?: 'short' | 'long';
    costsBookedSeparately?: boolean;
    narrationCostUsd?: string;
    measuredWordsPerMinute?: number;
    // Sprint 5 Task 8 (R3): the shot-length check made on the plan before any picture.
    shotPlan?: { longestBefore: number; longestAfter: number; adjustedChapters: number[]; addedScenes: number };
    // Sprint 2 Task 3 (F1) — always present ('none' is a real, valid value,
    // not an absent field). No real cost: the audio-bed library is local
    // and free, unlike every other per-run media cost here.
    audioLayer: AudioLayer;
    sfxCueCount?: number;
    ttsProvider: string;
    ttsModel: string;
    ttsCharacterCount: number;
    ttsCostUsd: string;
    ttsVoice?: string;
    quoteVoice?: string;
    usedQuoteVoice?: boolean;
    transcriptionProvider: string;
    transcriptionModel: string;
    transcriptionAudioDurationSeconds: number;
    transcriptionCostUsd: string;
    ffmpegCostUsd: 0;
  };
};

// Sprint 3 Task 13 (R2) — every intermediate generateVideo used to drop. Not
// part of the persisted VideoGenerationOutputSchema; returned alongside
// output/usage so the orchestrator can upload a per-attempt debug bundle.
export type VideoArtifacts = {
  ttsAudioPath: string;
  transcriptJsonPath: string;
  // Sprint 4 Task 8 (R2): the burned-in caption file is now .ass (was .srt).
  captionsPath?: string;
  planJsonPath: string;
  sceneMappingPath?: string;
  // Sprint 4 Task 8 (R5): the assembled stock shot list (individual clips are tmp).
  stockVideoPath?: string;
  stillImagePaths?: string[];
  stillsVideoPath?: string;
  audioBedPath?: string;
  ffmpegArgsJsonPath: string;
  stubFlags: { media: boolean; stockFootage: boolean; aiVisuals: boolean };
  // Sprint 4 Task 9: long-form extras for the debug bundle.
  srtPath?: string;
  bedAudioPath?: string;
  mixedAudioPath?: string;
};

export type VideoGenerationResult = {
  output: VideoGenerationOutput;
  usage: VideoGenerationUsage;
  artifacts: VideoArtifacts;
};

const VIDEO_WIDTH = QUALITY_SPEC.video.width;
const VIDEO_HEIGHT = QUALITY_SPEC.video.height;
const VIDEO_FPS = QUALITY_SPEC.video.fps;

// Caption cues per the production plan's captionStyle (plan.ts) — the concrete
// mechanism a regen attempt has to produce a different result, per
// docs/decisions/VIDEO_GENERATION_LOOP_AND_VISUAL_STRATEGY.md Section 2.
// Grouping lives in captions-ass.ts (Sprint 4 Task 8, R2), shared by the ASS
// writer and the still-window distribution below.
function buildCaptionSegments(segments: TranscriptSegment[], style: CaptionStyle): TranscriptSegment[] {
  return groupCaptionCues(segments, style).map(({ text, startMs, endMs }) => ({ text, startMs, endMs }));
}

// Sprint 2 Task 2 (E1/E2) — distributes N stills across the caption cues
// already computed from the TTS transcript, so a still transition lands
// exactly on a caption-cue boundary rather than mid-cue. Pure and
// input-only (no DB, no I/O), exported for direct unit testing.
//
// If there are more stills than cues, the excess stills are simply unused
// (one cue can't meaningfully be split across multiple stills without
// timing data finer than word-level ASR gives us) — a still-count decision
// this far off from the script's real cue count is an LLM-planning quality
// issue, not something this function should paper over by inventing
// sub-cue timing. If there are no cues at all (e.g. captionsEnabled path
// never applies, or ASR returned nothing), falls back to equal-duration
// time slices over the full audio.
export function distributeStillWindows(params: {
  captionCues: TranscriptSegment[];
  stillCount: number;
  totalDurationMs: number;
}): Array<{ startMs: number; endMs: number }> {
  const stillCount = Math.max(1, params.stillCount);

  if (params.captionCues.length === 0) {
    const sliceMs = params.totalDurationMs / stillCount;
    return Array.from({ length: stillCount }, (_, i) => ({
      startMs: Math.round(i * sliceMs),
      endMs: Math.round((i + 1) * sliceMs),
    }));
  }

  const cues = params.captionCues;
  const effectiveCount = Math.min(stillCount, cues.length);

  // Sprint 4 Task 8 (R6) — boundaries are chosen by TIME, not by an equal
  // number of cues per still: a still ends at the cue end nearest to its ideal
  // equal-time slice. Equal cue counts let a slow stretch of speech hold one
  // still well past the ~2.5s pacing target (measured: 4.3s shots). Every
  // window still contains at least one whole cue, and cuts still land on cue
  // boundaries. With uniform cues this reduces to the old even split.
  const lastCueIdxOfWindow: number[] = [];
  for (let i = 0; i < effectiveCount - 1; i += 1) {
    const target = ((i + 1) * params.totalDurationMs) / effectiveCount;
    const lo = i === 0 ? 0 : lastCueIdxOfWindow[i - 1] + 1;
    const hi = cues.length - (effectiveCount - i);
    let best = lo;
    for (let idx = lo; idx <= hi; idx += 1) {
      if (Math.abs(cues[idx].endMs - target) < Math.abs(cues[best].endMs - target)) best = idx;
    }
    lastCueIdxOfWindow.push(best);
  }
  lastCueIdxOfWindow.push(cues.length - 1);

  const windows: Array<{ startMs: number; endMs: number }> = [];
  for (let i = 0; i < effectiveCount; i += 1) {
    const startIdx = i === 0 ? 0 : lastCueIdxOfWindow[i - 1] + 1;
    windows.push({ startMs: cues[startIdx].startMs, endMs: cues[lastCueIdxOfWindow[i]].endMs });
  }

  // Contiguous windows: each still stays up until the next one's first cue
  // begins. Spanning only [first cue start, last cue end] dropped every pause
  // between windows from the timeline, leaving the stills video shorter than
  // the audio (measured: 36.2s vs 39.9s with word-flash) — and the final mux
  // then looped the video back to its first still for the remaining seconds.
  for (let i = 0; i < windows.length - 1; i += 1) {
    windows[i].endMs = windows[i + 1].startMs;
  }

  // The first/last window always spans the full real audio duration,
  // regardless of ASR's first/last word timestamps — so the assembled
  // stills video always covers exactly [0, totalDurationMs], never leaving
  // a silent gap for -shortest to expose.
  windows[0].startMs = 0;
  windows[windows.length - 1].endMs = Math.max(windows[windows.length - 1].endMs, params.totalDurationMs);
  return windows;
}

// Sprint 4 Task 8 (R1) — loudnorm pass 1: runs the same ducking/mix graph on
// audio alone (no video decode, a second or two) and returns the measured
// integrated loudness/true peak/LRA for pass 2's linear normalisation.
async function measureMixLoudness(params: {
  voicePath: string;
  bedPath?: string;
  bedGainDb?: number;
  tailSeconds?: number;
  voiceDurationSeconds?: number;
  silenceWindows?: AudioSilenceWindow[];
  sfxCues?: Array<{ filePath: string; delayMs: number; gainDb: number }>;
}): Promise<MeasuredLoudness | undefined> {
  const sfxStartIndex = params.bedPath ? 2 : 1;
  const sfxInputs = (params.sfxCues ?? []).map((c, idx) => ({
    inputIndex: sfxStartIndex + idx,
    delayMs: c.delayMs,
    gainDb: c.gainDb,
  }));
  const graph = buildAudioFilterGraph({
    voiceInputIndex: 0,
    bedInputIndex: params.bedPath ? 1 : undefined,
    bedGainDb: params.bedGainDb,
    measureOnly: true,
    tailSeconds: params.tailSeconds,
    voiceDurationSeconds: params.voiceDurationSeconds,
    silenceWindows: params.silenceWindows,
    ...(sfxInputs.length > 0 && { sfxInputs }),
  });
  try {
    const { stderr } = await execFileAsync(env.FFMPEG_PATH, [
      '-hide_banner',
      '-i',
      params.voicePath,
      ...(params.bedPath ? ['-stream_loop', '-1', '-i', params.bedPath] : []),
      ...(params.sfxCues ?? []).flatMap((c) => ['-i', c.filePath]),
      '-filter_complex',
      graph,
      '-map',
      '[outa]',
      '-f',
      'null',
      '-',
    ]);
    return parseLoudnormJson(stderr);
  } catch (error) {
    console.error(`[video_generation] loudnorm measuring pass failed, falling back to single-pass: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

async function probeDurationSeconds(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    filePath,
  ]);
  return parseFloat(stdout.trim());
}

const KEN_BURNS_FPS = 30;

// Sprint 2 Task 2 (E1) — assembles N stills into ONE silent base video: each
// still becomes its own independently-encoded Ken Burns (zoompan) segment,
// then all segments are joined via ffmpeg's concat DEMUXER (a fast stream
// copy, not a re-encode). Output feeds into the exact same downstream
// scale/crop/subtitles/watermark/audio-mux pipeline a stock-footage clip
// already goes through — everything past "a clip is ready" stays shared,
// not duplicated per visual-source branch.
//
// Deliberately NOT one giant `-filter_complex` with N looped inputs feeding
// a single zoompan+concat filter graph — an earlier version of this
// function did exactly that and it was a real, live-verified bug: combining
// `-loop 1 -t <duration>` (which already emits <duration>*fps duplicate
// input frames) with zoompan's own `d=<duration*fps>` (which expands EACH
// incoming frame into `d` more output frames) multiplies frame count
// instead of adding it — a 3-second segment silently became tens of
// thousands of frames, taking hours and producing a many-hundred-MB file
// for what should be a ~50-second video. The per-segment approach avoids
// this entirely: each segment's own `-t` bounds its encoded OUTPUT length
// directly (not the zoompan input), so there is exactly one multiplication,
// not two.
export async function buildKenBurnsVideo(params: {
  stills: Array<{
    imagePath: string;
    durationSeconds: number;
    framingHint?: SceneFramingHint;
    move?: FramingMove;
    focalBox?: import('./framing').FocalBox;
  }>;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  const segmentPaths: string[] = [];
  const profile = RENDER_PROFILES.short;
  const rawFrames = params.stills.map((s) => Math.max(1, Math.round(s.durationSeconds * KEN_BURNS_FPS)));
  const transitions = planSegmentTransitions({ frames: rawFrames, fps: KEN_BURNS_FPS });

  try {
    let prevMove: FramingMove | undefined;
    for (let i = 0; i < params.stills.length; i += 1) {
      const still = params.stills[i];
      const segmentPath = `${params.outputPath}.segment-${i}.mp4`;
      const frames = transitions.renderFrames[i];
      const move = still.move ?? selectFramingMove(i, still.framingHint, prevMove);
      prevMove = move;
      await execFileWithAbort(env.FFMPEG_PATH, [
        '-y',
        '-loop',
        '1',
        '-i',
        still.imagePath,
        '-vf',
        kenBurnsFilter({
          move,
          frames,
          profile,
          focalBox: still.focalBox ?? still.framingHint?.focalBox,
          disclosureOffsetMs: still.framingHint?.disclosureOffsetMs,
        }),
        '-frames:v',
        String(frames),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(KEN_BURNS_FPS),
        segmentPath,
      ], { signal: params.signal });
      segmentPaths.push(segmentPath);
    }

    await stitchSegmentsWithXfades({
      segmentPaths,
      frames: rawFrames,
      overlapAfterFrames: transitions.overlapAfterFrames,
      fps: KEN_BURNS_FPS,
      profile,
      preset: 'veryfast',
      outputPath: params.outputPath,
      workDir: path.dirname(params.outputPath),
      signal: params.signal,
    });
  } finally {
    // Intermediate artifacts, not needed once the concatenated video exists
    // (or the attempt failed) — cleaned up either way, not left to
    // accumulate in data/videos/ across attempts/regens.
    await Promise.all(segmentPaths.map((p) => fs.unlink(p).catch(() => undefined)));
  }
}

export async function renderShortStillOrCardSegment(params: {
  imagePath: string;
  segPath: string;
  tempStillVideoPath: string;
  animCacheDir: string;
  durSec: number;
  frames: number;
  framingHint?: SceneFramingHint;
  focalBox?: FocalBox;
  move?: FramingMove;
  card?: NonNullable<ProductionPlan['editorialCards']>[number];
  cardPalette?: EditorialCardPalette | null;
  captionsEnabled?: boolean;
  windowStartMs: number;
  windowEndMs: number;
  timedWords: TimedWord[];
  signal?: AbortSignal;
}): Promise<MotionCardTimeline | undefined> {
  await buildKenBurnsVideo({
    stills: [{
      imagePath: params.imagePath,
      durationSeconds: params.durSec,
      framingHint: params.framingHint,
      ...(params.move && { move: params.move }),
      ...(params.focalBox && { focalBox: params.focalBox }),
    }],
    outputPath: params.tempStillVideoPath,
    signal: params.signal,
  });
  try {
    const card = params.card;
    if (card) {
      const compositeMode = resolveCardCompositeMode(card);
      const layers = await renderMotionCardLayers({
        card,
        format: 'short',
        compositeMode,
        palette: params.cardPalette ?? undefined,
        captionsEnabled: params.captionsEnabled,
        cacheDir: params.animCacheDir,
      });
      const winStartSec = params.windowStartMs / 1000;
      const winEndSec = params.windowEndMs / 1000;
      const sceneWords = params.timedWords
        .filter((w) => w.startMs / 1000 >= winStartSec - 0.05 && w.startMs / 1000 < winEndSec)
        .map((w) => ({
          text: w.text,
          startMs: Math.max(0, Math.round(w.startMs - params.windowStartMs)),
          endMs: Math.max(0, Math.round(w.endMs - params.windowStartMs)),
        }));
      const timelinePlan = planMotionCardTimeline({
        card,
        durationSec: params.durSec,
        sceneStartSec: 0,
        wordTimestamps: sceneWords,
      });
      const spec = buildMotionCardSceneSpec({
        layers,
        timeline: timelinePlan,
        baseLabel: '0:v',
        startInputIndex: 1,
        fps: VIDEO_FPS,
        durationSec: params.durSec,
        outLabel: 'outv',
      });
      await execFileWithAbort(env.FFMPEG_PATH, [
        '-y',
        '-i', params.tempStillVideoPath,
        ...spec.inputArgs,
        '-filter_complex', spec.filterGraph,
        '-map', '[outv]',
        '-frames:v', String(params.frames),
        '-an',
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '18',
        '-pix_fmt', QUALITY_SPEC.video.pixFmt,
        '-r', String(VIDEO_FPS),
        '-fps_mode', 'cfr',
        '-video_track_timescale', String(QUALITY_SPEC.video.trackTimescale),
        params.segPath,
      ], { signal: params.signal });
      return timelinePlan;
    } else {
      await normalizeStockClipToSegment({
        clipPath: params.tempStillVideoPath,
        outputPath: params.segPath,
        width: VIDEO_WIDTH,
        height: VIDEO_HEIGHT,
        fps: VIDEO_FPS,
        frames: params.frames,
        signal: params.signal,
      });
    }
    return undefined;
  } finally {
    await fs.unlink(params.tempStillVideoPath).catch(() => undefined);
  }
}

export class ShortDurationExceededError extends NonTransientStageError {
  readonly measuredSeconds: number;
  readonly limitSeconds = SHORTS_MAX_DURATION_SECONDS;

  constructor(measuredSeconds: number) {
    super(shortDurationExceededReason(measuredSeconds, 0) ?? `Voiceover (${measuredSeconds.toFixed(1)}s) exceeds the ${SHORTS_MAX_DURATION_SECONDS}s Shorts limit.`);
    this.name = 'ShortDurationExceededError';
    this.measuredSeconds = measuredSeconds;
  }
}

export async function generateVideo(params: {
  pipelineRunId: string;
  attemptNumber: number;
  scriptText: string;
  brandAssets: BrandAssets;
  plan: ProductionPlan;
  // Sprint 2 Task 1 (D2) — already resolved by the caller (state-machine.ts's
  // three-step creation-option resolution order) into a concrete voice key;
  // this function never applies its own default, it just threads through
  // whatever it's given.
  voice?: string;
  presetKey?: string | null;
  // Sprint 4 Task 3: resolved visual style for ai-stills scene prompts.
  sceneStyle?: SceneStyle;
  // Bugs Closure R6 — stock clip ids this run's earlier attempts used (see stock-shotlist.ts).
  excludeStockSourceIds?: string[];
  // Bugs Closure 2 (P5) - filled in as each paid call completes, so the caller can
  // book the real cost of a render that fails part-way (see spend.ts).
  spend?: VideoSpend;
  // Sprint 4 Task 12 (R4): stills finished so far, for runs.progress.
  onStillsProgress?: (progress: { done: number; total: number }) => void;
  // Sprint 6 Task 1 R7: the opening built from the curiosity brief. `hookLine` is drawn on the first frame; `firstStillPrompt`
  // replaces the first scene prompt (frame zero) of an ai-stills video. Either may be absent.
  opening?: { hookLine?: string | null; firstStillPrompt?: string | null };
  // Channel-configured editorial card palette override (falls back to DEFAULT_CARD_PALETTE).
  visualCardPalette?: EditorialCardPalette | null;
  // Sprint 6 Task 7: durable pre-dispatch spend reservations for Short stills.
  spendReservation?: StillReservationContext;
  // Sprint 7 Task 6: AbortSignal propagated from pipeline-runner for mid-stage cancellation.
  signal?: AbortSignal;
  // Option B: 1-shot auto-trim callback when a Short's narration exceeds 60s before generating visuals.
  onShortDurationExceeded?: (info: {
    measuredSeconds: number;
    voiceSeconds: number;
    tailSeconds: number;
    scriptText: string;
  }) => Promise<{ trimmedScriptText: string } | null>;
}): Promise<VideoGenerationResult> {
  // The production plan (plan.ts, called by state-machine.ts before this
  // function) is what makes a regen attempt actually different now — the
  // caption style, visual source, and footage/scene prompts all come from
  // it, per docs/decisions/VIDEO_GENERATION_LOOP_AND_VISUAL_STRATEGY.md
  // Section 2 and Sprint 2 Task 2 (E2).
  const outputDir = path.resolve(DATA_DIR, 'videos', params.pipelineRunId);
  await fs.mkdir(outputDir, { recursive: true });

  const effectiveDirection = resolveNarrationDirection({
    voice: params.voice,
    presetKey: params.presetKey,
  });
  const narrateAndMeasure = async (scriptText: string) => {
    const narrationKey = crypto
      .createHash('sha256')
      .update([params.voice ?? '', effectiveDirection ?? '', scriptText].join('\u0000'))
      .digest('hex')
      .slice(0, 16);
    const tts = await synthesizeSegmentedNarration({
      text: scriptText,
      voice: params.voice,
      multiVoice: true,
      direction: effectiveDirection,
      workDir: path.join(outputDir, 'narration'),
      outputPath: path.join(outputDir, `${params.attemptNumber}-narration-${narrationKey}.mp3`),
      signal: params.signal,
    });
    if (tts.usedQuoteVoice) {
      console.log(
        `[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: Short narration multi-voice (${tts.segments.length} segments, voice=${tts.primaryVoice ?? 'default'}, quoteVoice=${tts.quoteVoice})`,
      );
    }
    if (params.spend) {
      const entry = resolveMediaPurpose('tts', params.voice);
      params.spend.ttsProvider = entry.provider;
      params.spend.ttsModel = entry.model;
      params.spend.ttsCharacters = (params.spend.ttsCharacters ?? 0) + (tts.paidCharacters ?? tts.characterCount);
      params.spend.ttsCostUsd = (params.spend.ttsCostUsd ?? 0) + (tts.paidCostUsd ?? Number(tts.costUsd));
    }
    const hasAudioFile = await fs.access(tts.audioPath).then(() => true, () => false);
    const asrCachePath = path.join(outputDir, 'narration', `asr-${narrationKey}.json`);
    let asr: Awaited<ReturnType<typeof transcribe>> | undefined;
    let asrCached = false;
    if (hasAudioFile) {
      try {
        const cachedAsr = JSON.parse(await fs.readFile(asrCachePath, 'utf-8')) as Awaited<ReturnType<typeof transcribe>>;
        if (Array.isArray(cachedAsr?.segments) && typeof cachedAsr?.audioDurationSeconds === 'number') {
          asr = { ...cachedAsr, costUsd: '0.000000' };
          asrCached = true;
        }
      } catch {
        asr = undefined;
      }
    }
    if (!asr) {
      asr = await transcribe(tts.audioPath);
      if (hasAudioFile) {
        await fs.mkdir(path.dirname(asrCachePath), { recursive: true }).catch(() => undefined);
        await fs.writeFile(asrCachePath, JSON.stringify(asr), 'utf-8').catch(() => undefined);
      }
    }
    if (params.spend) {
      params.spend.transcriptionModel = resolveMediaPurpose('transcription').model;
      params.spend.transcriptionSeconds = (params.spend.transcriptionSeconds ?? 0) + (asrCached ? 0 : asr.audioDurationSeconds);
      params.spend.transcriptionCostUsd = (params.spend.transcriptionCostUsd ?? 0) + (asrCached ? 0 : Number(asr.costUsd));
    }
    // The picture is built to the transcription's length, so the voice file's own length must agree with it before anything is rendered.
    const voiceSeconds = await probeMediaSeconds(tts.audioPath);
    const voiceMismatch = voiceLengthMismatch(voiceSeconds, asr.audioDurationSeconds);
    if (voiceMismatch) throw new NonTransientStageError(voiceMismatch);
    return { tts, asr, voiceSeconds };
  };

  let activeScriptText = params.scriptText;
  let { tts, asr, voiceSeconds } = await narrateAndMeasure(activeScriptText);
  // Bugs Closure 2 (P8): the short hold after the last spoken word.
  const tailSeconds = END_TAIL_SECONDS;
  if (shortDurationExceededReason(voiceSeconds, tailSeconds) && params.onShortDurationExceeded) {
    const trimmed = await params.onShortDurationExceeded({
      measuredSeconds: voiceSeconds + tailSeconds,
      voiceSeconds,
      tailSeconds,
      scriptText: activeScriptText,
    });
    const nextText = trimmed?.trimmedScriptText?.trim();
    if (nextText && nextText !== activeScriptText.trim()) {
      activeScriptText = nextText;
      ({ tts, asr, voiceSeconds } = await narrateAndMeasure(activeScriptText));
    }
  }
  if (shortDurationExceededReason(voiceSeconds, tailSeconds)) {
    throw new ShortDurationExceededError(voiceSeconds + tailSeconds);
  }

  const assFilename = `${params.attemptNumber}.ass`;
  const videoFilename = `${params.attemptNumber}.mp4`;

  // B5 fix (KNOWN_ISSUES_AND_BLOCKERS.md §2/§3): captions are optional per
  // channel, default on (BrandAssets.captionsEnabled defaults to true if
  // unset — see channel.types.ts). When off, no caption file is written and
  // no `ass` stage is added to the filter graph at all — not just an
  // empty/invisible caption track — and cue boundaries come from Whisper's own
  // words exactly as before Sprint 4 Task 8.
  const captionsEnabled = params.brandAssets.captionsEnabled !== false;

  // Sprint 4 Task 8 (R2) — with captions on, the text is the sanctioned
  // script's own words (punctuation, casing, proper nouns intact) timed by
  // Whisper's word timestamps; Whisper's own spelling is never shown.
  // Computed unconditionally in shape — 'ai-stills' needs these cue
  // boundaries to sync still transitions to, regardless of whether captions
  // end up burned in.
  const timedWords: TimedWord[] = captionsEnabled ? alignScriptToWhisper(activeScriptText, asr.segments) : asr.segments;
  const captionSegments = buildCaptionSegments(timedWords, params.plan.captionStyle);
  const hookLine = params.opening?.hookLine?.trim() || null;
  // One .ass file carries the captions and, when there is one, the hook line; a hook with captions off still gets its own file.
  const hasAss = captionsEnabled || Boolean(hookLine);
  if (hasAss) {
    assertCaptionFontPresent();
    const { ass } = buildAss({
      words: captionsEnabled ? timedWords : [],
      style: params.plan.captionStyle,
      holdLastCueMs: Math.round(tailSeconds * 1000),
      ...(hookLine && { hook: { text: hookLine, seconds: HOOK_SECONDS } }),
    });
    await fs.writeFile(path.join(outputDir, assFilename), ass, 'utf-8');
  }

  const transcriptJsonPath = path.join(outputDir, `${params.attemptNumber}.transcript.json`);
  await fs.writeFile(
    transcriptJsonPath,
    JSON.stringify({ audioDurationSeconds: asr.audioDurationSeconds, segments: asr.segments }, null, 2),
    'utf-8',
  );
  const planJsonPath = path.join(outputDir, `${params.attemptNumber}.plan.json`);
  await fs.writeFile(planJsonPath, JSON.stringify(params.plan, null, 2), 'utf-8');

  // Sprint 2 Task 2 (E2) — the one branch point. Both paths converge on a
  // single `visualPath`: everything from here down (scale/crop, subtitles,
  // watermark overlay, audio mux) is identical regardless of which one ran.
  let visualPath: string;
  let stockFootageMeta:
    | { provider: string; query: string; sourceId: string; costUsd: string; queries: string[]; sourceIds: string[] }
    | undefined;
  let aiVisualsMeta: { provider: string; model: string; stillCount: number; costUsd: string; skipped: number } | undefined;
  let stockVideoPathArtifact: string | undefined;
  let stillImagePaths: string[] | undefined;
  let stillsVideoPathArtifact: string | undefined;
  let shortWindows: Array<{ startMs: number; endMs: number }>;
  let shortAssets: BoundSceneAsset[] | undefined;
  let shortStyledPrompts: string[] | undefined;
  const shortOverlayBoxes: Array<{ sceneId: string; box: { x: number; y: number; width: number; height: number } }> = [];
  const shortMotionTimelines = new Map<number, MotionCardTimeline>();
  const shortRevealInfo = new Map<number, { isReveal: boolean; revealOffsetSec?: number }>();

  if (params.plan.visualSource === 'ai-stills') {
    // R7: frame zero is the brief's one thing to look at, when the script names it; every other still is the planner's.
    const planned = params.plan.stillScenePrompts ?? [];
    const scenePrompts = applyFrameZero(planned, params.opening?.firstStillPrompt);
    if (scenePrompts.length === 0) {
      // plan.ts's own schema refinement should make this unreachable in
      // practice, but this function takes `plan` as a plain parameter (e.g.
      // scripts/dry-run.ts's forcedPlan test override), so it's defended
      // here too rather than trusting every caller re-validates.
      throw new NonTransientStageError("ProductionPlan.visualSource is 'ai-stills' but stillScenePrompts is empty");
    }
    const aiSceneIndexes = scenePrompts
      .map((_, i) => i)
      .filter((i) => !isStandaloneEditorialCard(params.plan.editorialCards?.[i]));
    const shortQualityPlan = planAiSceneQualities({
      aiSceneIndexes,
      isLong: false,
      continuityGroups: params.plan.continuityGroups,
      sceneMeanings: params.plan.sceneMeanings?.scenes,
      sceneRequirements: params.plan.sceneRequirements,
    });
    const stillHooks = params.spendReservation && aiSceneIndexes.length > 0
      ? createStillDispatchHooks({
          ctx: params.spendReservation,
          operationKind: 'still_generation',
          sceneKeys: aiSceneIndexes.map((i) => params.plan.sceneRequirements?.[i]?.sceneId ?? `short:${i}`),
          perSceneReservedUsd: shortQualityPlan.reservedUsd,
        })
      : undefined;
    const styledShortPrompts = buildStyledScenePrompts(scenePrompts, params.sceneStyle ?? {}, params.plan.sceneRequirements);
    shortStyledPrompts = styledShortPrompts;
    let stills: Awaited<ReturnType<typeof generateStills>>;
    if (aiSceneIndexes.length === 0) {
      stills = {
        imagePaths: [],
        promptIndexes: [],
        cachedCount: 0,
        provider: 'openai',
        model: 'editorial-cards-only',
        costUsd: '0.000000',
      };
    } else {
      try {
        // Sprint 4 Task 3 (R9/R11): style, negative and safety text ride on each scene prompt.
        // Sprint 6 Task 7: pass resolved scene requirements so textMode ('none' | 'generated' | 'overlay') is respected.
        const generated = await generateStills({
          scenePrompts: aiSceneIndexes.map((i) => styledShortPrompts[i]),
          perSceneQuality: shortQualityPlan.qualities,
          cacheDir: stillsCacheDir(params.pipelineRunId),
          sceneRefs: params.plan.continuityGroups
            ? aiSceneIndexes.map((i) =>
                params.plan.continuityGroups?.[i] ? { continuityGroup: params.plan.continuityGroups[i]! } : undefined,
              )
            : undefined,
          idempotencyKeys: stillHooks?.idempotencyKeys,
          onBeforeStillDispatch: stillHooks?.onBeforeStillDispatch,
          onStillGenerated: stillHooks ? (info) => stillHooks.settleStill(info) : undefined,
          onProgress: params.onStillsProgress,
        });
        const localIdxs = generated.promptIndexes ?? generated.imagePaths.map((_, k) => k);
        stills = {
          ...generated,
          promptIndexes: localIdxs.map((k) => aiSceneIndexes[k]),
        };
      } catch (error) {
        await stillHooks?.markPendingUncertain(error);
        // Stills generated before the failure were billed (ai-visuals/client.ts reports them).
        const ctx = getStageErrorContext(error);
        if (params.spend && ctx) {
          if (typeof ctx.model === 'string') params.spend.stillsModel = ctx.model;
          params.spend.stillsCount += Number(ctx.partialStillCount ?? 0);
          params.spend.stillsCostUsd += Number(ctx.partialCostUsd ?? 0);
        }
        throw error;
      }
    }
    const aiVisualsStillCount = stills.imagePaths.length;
    if (params.spend) {
      params.spend.stillsModel = stills.model;
      params.spend.stillsCount = aiVisualsStillCount;
      params.spend.stillsCostUsd = Number(stills.costUsd);
    }

    // Over-still cards (`place-date-lower-third` or `compositeMode: 'over-still'`) are animated dynamically
    // over raw stills via `renderMotionCardLayers` below — never pre-baked onto the image file.
    const cardsDir = path.join(outputDir, 'cards');
    if (params.plan.editorialCards?.some(Boolean)) {
      const pathByScene = new Map<number, string>();
      const curIdxs = stills.promptIndexes ?? stills.imagePaths.map((_, k) => k);
      curIdxs.forEach((sceneIdx, k) => pathByScene.set(sceneIdx, stills.imagePaths[k]));

      for (let i = 0; i < scenePrompts.length; i += 1) {
        const card = params.plan.editorialCards[i];
        if (!card) continue;
        if (isStandaloneEditorialCard(card)) {
          const rendered = await renderEditorialCard({
            card,
            format: 'short',
            outputDir: cardsDir,
            palette: params.visualCardPalette ?? undefined,
            captionsEnabled,
          });
          pathByScene.set(i, rendered.imagePath);
        } else {
          const layout = validateCardLayout(card, {
            format: 'short',
            width: RENDER_PROFILES.short.width,
            height: RENDER_PROFILES.short.height,
            captionsEnabled,
          });
          if (!layout.ok) {
            throw new LayoutValidationError(card.kind, layout.reason);
          }
        }
      }

      const orderedEntries = Array.from(pathByScene.entries()).sort((a, b) => a[0] - b[0]);
      stills = {
        ...stills,
        promptIndexes: orderedEntries.map(([idx]) => idx),
        imagePaths: orderedEntries.map(([, p]) => p),
      };
    }

    // Sprint 6 Task 7: Deterministic overlay composition for Short scenes with textMode === 'overlay',
    // respecting caption and player-control safe zones at phone width, plus critical asset binding.
    const rawPaths = [...stills.imagePaths];
    const overlayDir = path.join(outputDir, 'overlays');
    const promptIdxs = stills.promptIndexes ?? rawPaths.map((_, k) => k);
    for (let k = 0; k < rawPaths.length; k += 1) {
      const sceneIdx = promptIdxs[k];
      const req = params.plan.sceneRequirements?.[sceneIdx];
      if (req?.textMode === 'overlay' && req.exactText.length > 0) {
        const composedPath = path.join(overlayDir, `${params.attemptNumber}-scene-${sceneIdx}.png`);
        const composed = await composeTextOverlay({
          inputImagePath: rawPaths[k],
          outputImagePath: composedPath,
          requirement: req,
          format: 'short',
          captionsEnabled,
        });
        const verified = await verifyComposedOverlay({
          composedImagePath: composed.outputPath,
          expectedWidth: composed.width,
          expectedHeight: composed.height,
          requirement: req,
          format: 'short',
          captionsEnabled,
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
          shortOverlayBoxes.push({ sceneId: req.sceneId, box: p.box });
        }
        rawPaths[k] = composed.outputPath;
      }
    }
    const boundShortAssets = await bindSceneAssets({
      sceneCount: scenePrompts.length,
      imagePaths: rawPaths,
      promptIndexes: stills.promptIndexes,
      sceneRequirements: params.plan.sceneRequirements,
      sceneIds: scenePrompts.map((_, i) => params.plan.sceneRequirements?.[i]?.sceneId ?? `short:${i}`),
    });
    const resolvedStillPaths = boundShortAssets.map((a) => a.imagePath);
    shortAssets = boundShortAssets;

    // Sprint 4 Task 8 (R6) — with the faster default pacing there can be more
    // stills than caption cues (e.g. sentence-grouped on a short script).
    // distributeStillWindows would silently drop the excess stills — paid-for
    // images never shown — so fall back to word-level boundaries then.
    const windows = params.plan.shortScenes?.length && timedWords.length > 0
      ? alignShortScenes({
          scenes: params.plan.shortScenes.map((s, i) => ({
            words: s.words,
            pacingIntent: s.pacingIntent,
            minReadableSeconds:
              s.minReadableSeconds ??
              (params.plan.editorialCards?.[i] ? minReadableSeconds(params.plan.editorialCards[i]!) : undefined),
            isCritical: Boolean(
              params.plan.editorialCards?.[i] ||
                params.plan.sceneRequirements?.[i]?.editorialRole === 'clue' ||
                params.plan.sceneRequirements?.[i]?.editorialRole === 'reveal',
            ),
          })),
          totalDurationSec: asr.audioDurationSeconds,
          words: timedWords,
        }).slice(0, resolvedStillPaths.length).map((a) => ({
          startMs: Math.round(a.startSec * 1000),
          endMs: Math.round(a.endSec * 1000),
        }))
      : distributeStillWindows({
          captionCues: captionSegments.length >= resolvedStillPaths.length ? captionSegments : timedWords,
          stillCount: resolvedStillPaths.length,
          totalDurationMs: asr.audioDurationSeconds * 1000,
        });
    const activeShortCards = params.plan.editorialCards ? [...params.plan.editorialCards] : undefined;
    if (activeShortCards?.some(Boolean)) {
      for (let i = 0; i < resolvedStillPaths.length; i += 1) {
        const card = activeShortCards[i];
        if (!card) continue;
        const windowSec = Math.max(0.1, (windows[i].endMs - windows[i].startMs) / 1000);
        const dwell = validateCardDwell(card, windowSec);
        if (!dwell.ok) {
          const compacted = compactCardForDwell(card, windowSec);
          if (compacted) {
            activeShortCards[i] = compacted;
            if (isStandaloneEditorialCard(compacted)) {
              const rerendered = await renderEditorialCard({
                card: compacted,
                format: 'short',
                outputDir: cardsDir,
                palette: params.visualCardPalette ?? undefined,
                captionsEnabled,
              });
              resolvedStillPaths[i] = rerendered.imagePath;
            }
          } else {
            console.warn(
              `[video_generation] dropping short editorialCard[${i}] (${card.kind}) for ${windowSec.toFixed(2)}s window: ${dwell.reason}`,
            );
            activeShortCards[i] = null;
          }
        }
      }
    }
    shortWindows = windows;
    const stillsVideoPath = path.join(outputDir, `${params.attemptNumber}-stills.mp4`);
    // Sprint 4 Task 8 (R6) — the still count fed into buildKenBurnsVideo now
    // scales with script length; log wall time and intermediate size so a
    // superlinear blow-up (Sprint 2 Task 2's zoompan bug) is visible at a glance.
    const kenBurnsStartedAt = Date.now();
    const hasMotionCards = Boolean(activeShortCards?.some(Boolean));
    if (hasMotionCards) {
      const nominalFrames = resolvedStillPaths.map((_, i) =>
        Math.max(1, Math.round(Math.max(0.1, (windows[i].endMs - windows[i].startMs) / 1000) * VIDEO_FPS)),
      );
      const transitions = planSegmentTransitions({ frames: nominalFrames, fps: VIDEO_FPS });
      const segmentPaths: string[] = [];
      const animCacheDir = path.join(outputDir, 'animated-cards');
      let prevMove: FramingMove | undefined;
      for (let i = 0; i < resolvedStillPaths.length; i += 1) {
        const segPath = path.join(outputDir, `${params.attemptNumber}-stills-seg-${i}.mp4`);
        const tempStillPath = path.join(outputDir, `${params.attemptNumber}-stills-base-${i}.mp4`);
        const frames = transitions.renderFrames[i];
        const durSec = frames / VIDEO_FPS;
        const framingHint = buildSceneFramingHint({
          sceneMeaning: params.plan.sceneMeanings?.scenes[i],
          sceneRequirement: params.plan.sceneRequirements?.[i],
          editorialCard: activeShortCards?.[i],
        });
        const move = selectFramingMove(i, framingHint, prevMove);
        prevMove = move;
        if (move === 'reveal-punch' || framingHint?.role === 'reveal') {
          shortRevealInfo.set(i, {
            isReveal: true,
            ...(framingHint?.disclosureOffsetMs !== undefined && { revealOffsetSec: framingHint.disclosureOffsetMs / 1000 }),
          });
        }
        const renderedTimeline = await renderShortStillOrCardSegment({
          imagePath: resolvedStillPaths[i],
          segPath,
          tempStillVideoPath: tempStillPath,
          animCacheDir,
          durSec,
          frames,
          framingHint,
          move,
          focalBox: params.plan.focalBoxes?.[i] ?? undefined,
          card: activeShortCards?.[i],
          cardPalette: params.visualCardPalette,
          captionsEnabled,
          windowStartMs: windows[i].startMs,
          windowEndMs: windows[i].endMs,
          timedWords,
          signal: params.signal,
        });
        if (renderedTimeline) shortMotionTimelines.set(i, renderedTimeline);
        segmentPaths.push(segPath);
      }
      await stitchSegmentsWithXfades({
        segmentPaths,
        frames: nominalFrames,
        overlapAfterFrames: transitions.overlapAfterFrames,
        fps: VIDEO_FPS,
        profile: RENDER_PROFILES.short,
        preset: 'veryfast',
        outputPath: stillsVideoPath,
        workDir: outputDir,
        signal: params.signal,
      });
      await Promise.all(segmentPaths.map((p) => fs.unlink(p).catch(() => undefined)));
    } else {
      await buildKenBurnsVideo({
        stills: resolvedStillPaths.map((imagePath, i) => ({
          imagePath,
          durationSeconds: Math.max(0.1, (windows[i].endMs - windows[i].startMs) / 1000),
          framingHint: buildSceneFramingHint({
            sceneMeaning: params.plan.sceneMeanings?.scenes[i],
            sceneRequirement: params.plan.sceneRequirements?.[i],
            editorialCard: params.plan.editorialCards?.[i],
          }),
          ...(params.plan.focalBoxes?.[i] && { focalBox: params.plan.focalBoxes[i]! }),
        })),
        outputPath: stillsVideoPath,
        signal: params.signal,
      });
    }
    const stillsVideoBytes = (await fs.stat(stillsVideoPath)).size;
    console.log(
      `[video_generation] run ${params.pipelineRunId} attempt ${params.attemptNumber}: ken-burns ${resolvedStillPaths.length} stills in ${((Date.now() - kenBurnsStartedAt) / 1000).toFixed(1)}s, intermediate ${(stillsVideoBytes / 1e6).toFixed(1)}MB`,
    );
    visualPath = stillsVideoPath;
    stillsVideoPathArtifact = stillsVideoPath;
    stillImagePaths = resolvedStillPaths;
    aiVisualsMeta = { provider: stills.provider, model: stills.model, stillCount: aiVisualsStillCount, costUsd: stills.costUsd, skipped: stills.skippedPromptCount ?? 0 };
  } else if (params.plan.visualSource === 'hybrid') {
    const shortScenes: NonNullable<ProductionPlan['shortScenes']> = params.plan.shortScenes ?? (params.plan.stillScenePrompts ?? []).map((prompt, i) => ({
      words: params.plan.stockFootageQueries?.[i] ?? prompt.slice(0, 60),
      prompt,
      stockQuery: params.plan.stockFootageQueries?.[i],
      visualKind: (
        isStandaloneEditorialCard(params.plan.editorialCards?.[i])
          ? 'editorial-card'
          : params.plan.stockFootageQueries?.[i] && !params.plan.sceneRequirements?.[i]?.editorialRole && !params.plan.editorialCards?.[i]
            ? 'stock-clip'
            : 'ai-still'
      ) as VisualKind,
    }));
    if (shortScenes.length === 0) {
      throw new NonTransientStageError("ProductionPlan.visualSource is 'hybrid' but no scenes or queries were planned");
    }
    const windows = timedWords.length > 0
      ? alignShortScenes({
          scenes: shortScenes.map((s, i) => ({
            words: s.words,
            pacingIntent: s.pacingIntent,
            minReadableSeconds:
              s.minReadableSeconds ??
              (params.plan.editorialCards?.[i] ? minReadableSeconds(params.plan.editorialCards[i]!) : undefined),
            isCritical: Boolean(
              params.plan.editorialCards?.[i] ||
                params.plan.sceneRequirements?.[i]?.editorialRole === 'clue' ||
                params.plan.sceneRequirements?.[i]?.editorialRole === 'reveal',
            ),
          })),
          totalDurationSec: asr.audioDurationSeconds,
          words: timedWords,
        }).map((a) => ({ startMs: Math.round(a.startSec * 1000), endMs: Math.round(a.endSec * 1000) }))
      : distributeStillWindows({
          captionCues: captionSegments.length >= shortScenes.length ? captionSegments : timedWords,
          stillCount: shortScenes.length,
          totalDurationMs: asr.audioDurationSeconds * 1000,
        });
    shortWindows = windows;

    const resolvedKinds: VisualKind[] = shortScenes.map((s, i) => {
      const req = params.plan.sceneRequirements?.[i];
      const critical = Boolean(
        params.plan.editorialCards?.[i] ||
          req?.editorialRole === 'clue' ||
          req?.editorialRole === 'reveal' ||
          req?.textMode === 'overlay' ||
          req?.exactText?.length,
      );
      return resolveSceneVisualKind({
        visualSource: 'hybrid',
        plannedKind: s.visualKind,
        isCritical: critical,
        hasEditorialCard: isStandaloneEditorialCard(params.plan.editorialCards?.[i]),
        allowStockBroll: !critical,
        purpose: params.plan.sceneMeanings?.scenes[i]?.purpose,
      });
    });

    const usedStockIds: string[] = [...(params.excludeStockSourceIds ?? [])];
    const stockClips: Array<{ sourceId: string; clipPath: string } | undefined> = new Array(shortScenes.length).fill(undefined);
    const stockFallbackReasons: Array<string | undefined> = new Array(shortScenes.length).fill(undefined);
    const stockQueriesUsed: string[] = [];
    const stockIdsUsed: string[] = [];
    for (let i = 0; i < shortScenes.length; i += 1) {
      if (resolvedKinds[i] !== 'stock-clip') continue;
      params.signal?.throwIfAborted();
      const query = deriveVisualStockQuery({
        stockQuery: shortScenes[i].stockQuery ?? params.plan.stockFootageQueries?.[i],
        prompt: shortScenes[i].prompt ?? params.plan.stillScenePrompts?.[i],
        fallbackTopic: params.plan.stockFootageQuery,
      });
      const winSec = Math.max(1, (windows[i].endMs - windows[i].startMs) / 1000);
      try {
        const clip = await searchStockFootage({
          query,
          orientation: 'portrait',
          minDurationSeconds: winSec,
          excludeSourceIds: usedStockIds,
          signal: params.signal,
        });
        usedStockIds.push(clip.sourceId);
        stockIdsUsed.push(clip.sourceId);
        stockQueriesUsed.push(query);
        stockClips[i] = { sourceId: clip.sourceId, clipPath: clip.clipPath };
      } catch (error) {
        if (params.signal?.aborted || error instanceof RunCancelledError || (error instanceof Error && error.name === 'AbortError')) {
          throw error;
        }
        const reason = error instanceof Error ? error.message : String(error);
        stockFallbackReasons[i] = reason;
        console.warn(
          `[video_generation] hybrid stock fallback scene ${i} (query="${query}") -> ai-still: ${reason}`,
        );
        resolvedKinds[i] = 'ai-still';
      }
    }

    const aiIdx = resolvedKinds
      .map((k, i) => (k !== 'stock-clip' && !isStandaloneEditorialCard(params.plan.editorialCards?.[i]) ? i : -1))
      .filter((i) => i >= 0);
    const aiPrompts = applyFrameZero(
      aiIdx.map((i) => shortScenes[i].prompt ?? params.plan.stillScenePrompts?.[i] ?? shortScenes[i].words),
      aiIdx[0] === 0 ? params.opening?.firstStillPrompt : undefined,
    );
    const hybridQualityPlan = planAiSceneQualities({
      aiSceneIndexes: aiIdx,
      isLong: false,
      continuityGroups: params.plan.continuityGroups,
      sceneMeanings: params.plan.sceneMeanings?.scenes,
      sceneRequirements: params.plan.sceneRequirements,
    });
    const stillHooks = params.spendReservation && aiIdx.length > 0
      ? createStillDispatchHooks({
          ctx: params.spendReservation,
          operationKind: 'still_generation',
          sceneKeys: aiIdx.map((i) => params.plan.sceneRequirements?.[i]?.sceneId ?? `short:${i}`),
          perSceneReservedUsd: hybridQualityPlan.reservedUsd,
        })
      : undefined;
    const styledSub = buildStyledScenePrompts(
      aiPrompts,
      params.sceneStyle ?? {},
      aiIdx.map((i) => params.plan.sceneRequirements?.[i]),
    );
    let stills: Awaited<ReturnType<typeof generateStills>> | undefined;
    if (styledSub.length > 0) {
      try {
        stills = await generateStills({
          scenePrompts: styledSub,
          perSceneQuality: hybridQualityPlan.qualities,
          cacheDir: stillsCacheDir(params.pipelineRunId),
          sceneRefs: params.plan.continuityGroups
            ? aiIdx.map((sceneIdx) => {
                const group = params.plan.continuityGroups?.[sceneIdx];
                if (!group) return undefined;
                const firstInGroup = params.plan.continuityGroups!.indexOf(group);
                return { continuityGroup: group, isAnchor: firstInGroup === sceneIdx };
              })
            : undefined,
          idempotencyKeys: stillHooks?.idempotencyKeys,
          onBeforeStillDispatch: stillHooks?.onBeforeStillDispatch,
          onStillGenerated: stillHooks ? (info) => stillHooks.settleStill(info) : undefined,
          onProgress: params.onStillsProgress,
          signal: params.signal,
        });
      } catch (error) {
        await stillHooks?.markPendingUncertain(error);
        const ctx = getStageErrorContext(error);
        if (params.spend && ctx) {
          if (typeof ctx.model === 'string') params.spend.stillsModel = ctx.model;
          params.spend.stillsCount += Number(ctx.partialStillCount ?? 0);
          params.spend.stillsCostUsd += Number(ctx.partialCostUsd ?? 0);
        }
        throw error;
      }
      if (params.spend) {
        params.spend.stillsModel = stills.model;
        params.spend.stillsCount = stills.imagePaths.length;
        params.spend.stillsCostUsd = Number(stills.costUsd);
      }
    }

    const pathByScene = new Map<number, string>();
    const localIdx = stills?.promptIndexes ?? (stills?.imagePaths.map((_, k) => k) ?? []);
    localIdx.forEach((li, k) => pathByScene.set(aiIdx[li], stills!.imagePaths[k]));

    const cardsDir = path.join(outputDir, 'cards');
    if (params.plan.editorialCards?.some(Boolean)) {
      for (let i = 0; i < shortScenes.length; i += 1) {
        const card = params.plan.editorialCards[i];
        if (!card) continue;
        if (isStandaloneEditorialCard(card)) {
          const rendered = await renderEditorialCard({
            card,
            format: 'short',
            outputDir: cardsDir,
            palette: params.visualCardPalette ?? undefined,
            captionsEnabled,
          });
          pathByScene.set(i, rendered.imagePath);
        } else {
          const layout = validateCardLayout(card, {
            format: 'short',
            width: RENDER_PROFILES.short.width,
            height: RENDER_PROFILES.short.height,
            captionsEnabled,
          });
          if (!layout.ok) {
            throw new LayoutValidationError(card.kind, layout.reason);
          }
        }
      }
    }

    const overlayDir = path.join(outputDir, 'overlays');
    for (const [sceneIdx, imgPath] of pathByScene.entries()) {
      const req = params.plan.sceneRequirements?.[sceneIdx];
      if (req?.textMode === 'overlay' && req.exactText.length > 0) {
        const composedPath = path.join(overlayDir, `${params.attemptNumber}-scene-${sceneIdx}.png`);
        const composed = await composeTextOverlay({
          inputImagePath: imgPath,
          outputImagePath: composedPath,
          requirement: req,
          format: 'short',
          captionsEnabled,
        });
        const verified = await verifyComposedOverlay({
          composedImagePath: composed.outputPath,
          expectedWidth: composed.width,
          expectedHeight: composed.height,
          requirement: req,
          format: 'short',
          captionsEnabled,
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
          shortOverlayBoxes.push({ sceneId: req.sceneId, box: p.box });
        }
        pathByScene.set(sceneIdx, composed.outputPath);
      }
    }

    const activeHybridCards = params.plan.editorialCards ? [...params.plan.editorialCards] : undefined;
    if (activeHybridCards?.some(Boolean)) {
      for (let i = 0; i < shortScenes.length; i += 1) {
        const card = activeHybridCards[i];
        if (!card) continue;
        const windowSec = Math.max(0.1, (windows[i].endMs - windows[i].startMs) / 1000);
        const dwell = validateCardDwell(card, windowSec);
        if (!dwell.ok) {
          const compacted = compactCardForDwell(card, windowSec);
          if (compacted) {
            activeHybridCards[i] = compacted;
            if (isStandaloneEditorialCard(compacted)) {
              const rerendered = await renderEditorialCard({
                card: compacted,
                format: 'short',
                outputDir: cardsDir,
                palette: params.visualCardPalette ?? undefined,
                captionsEnabled,
              });
              pathByScene.set(i, rerendered.imagePath);
            }
          } else {
            console.warn(
              `[video_generation] dropping hybrid editorialCard[${i}] (${card.kind}) for ${windowSec.toFixed(2)}s window: ${dwell.reason}`,
            );
            activeHybridCards[i] = null;
          }
        }
      }
    }

    const combinedEntries = Array.from(pathByScene.entries()).sort((a, b) => a[0] - b[0]);
    const boundShortAssets = await bindSceneAssets({
      sceneCount: shortScenes.length,
      imagePaths: combinedEntries.map(([, p]) => p),
      promptIndexes: combinedEntries.map(([idx]) => idx),
      sceneRequirements: params.plan.sceneRequirements,
      sceneIds: shortScenes.map((_, i) => params.plan.sceneRequirements?.[i]?.sceneId ?? `short:${i}`),
      visualKinds: resolvedKinds,
      stockClips,
      stockFallbackReasons,
    });
    shortAssets = boundShortAssets;

    const animCacheDir = path.join(outputDir, 'animated-cards');
    const nominalFrames = shortScenes.map((_, i) =>
      Math.max(1, Math.round(Math.max(0.1, (windows[i].endMs - windows[i].startMs) / 1000) * VIDEO_FPS)),
    );
    const transitions = planSegmentTransitions({ frames: nominalFrames, fps: VIDEO_FPS });
    const segmentPaths: string[] = [];
    let prevMove: FramingMove | undefined;
    for (let i = 0; i < shortScenes.length; i += 1) {
      const segPath = path.join(outputDir, `${params.attemptNumber}-hybrid-${resolvedKinds[i] === 'stock-clip' ? 'harmonized-' : ''}${i}.mp4`);
      const frames = transitions.renderFrames[i];
      const durSec = frames / VIDEO_FPS;
      const card = activeHybridCards?.[i];
      if (resolvedKinds[i] === 'stock-clip' && stockClips[i]) {
        let stockMotionLayers: { layers: Awaited<ReturnType<typeof renderMotionCardLayers>>; timeline: ReturnType<typeof planMotionCardTimeline> } | undefined;
        if (card) {
          const compositeMode = resolveCardCompositeMode(card);
          const layers = await renderMotionCardLayers({
            card,
            format: 'short',
            compositeMode,
            palette: params.visualCardPalette ?? undefined,
            captionsEnabled,
            cacheDir: animCacheDir,
          });
          const winStartSec = windows[i].startMs / 1000;
          const winEndSec = windows[i].endMs / 1000;
          const sceneWords = timedWords
            .filter((w) => w.startMs / 1000 >= winStartSec - 0.05 && w.startMs / 1000 < winEndSec)
            .map((w) => ({
              text: w.text,
              startMs: Math.max(0, Math.round(w.startMs - windows[i].startMs)),
              endMs: Math.max(0, Math.round(w.endMs - windows[i].startMs)),
            }));
          const timelinePlan = planMotionCardTimeline({
            card,
            durationSec: durSec,
            sceneStartSec: 0,
            wordTimestamps: sceneWords,
          });
          shortMotionTimelines.set(i, timelinePlan);
          stockMotionLayers = { layers, timeline: timelinePlan };
        }
        await normalizeStockClipToSegment({
          clipPath: stockClips[i]!.clipPath,
          outputPath: segPath,
          width: VIDEO_WIDTH,
          height: VIDEO_HEIGHT,
          fps: VIDEO_FPS,
          frames,
          harmonizeEditorial: true,
          ...(stockMotionLayers && { motionLayers: stockMotionLayers }),
          signal: params.signal,
        });
      } else {
        const singlePath = path.join(outputDir, `${params.attemptNumber}-hybrid-still-${i}.mp4`);
        const framingHint = buildSceneFramingHint({
          sceneMeaning: params.plan.sceneMeanings?.scenes[i],
          sceneRequirement: params.plan.sceneRequirements?.[i],
          editorialCard: card,
        });
        const move = selectFramingMove(i, framingHint, prevMove);
        prevMove = move;
        if (move === 'reveal-punch' || framingHint?.role === 'reveal') {
          shortRevealInfo.set(i, {
            isReveal: true,
            ...(framingHint?.disclosureOffsetMs !== undefined && { revealOffsetSec: framingHint.disclosureOffsetMs / 1000 }),
          });
        }
        const renderedTimeline = await renderShortStillOrCardSegment({
          imagePath: boundShortAssets[i].imagePath,
          segPath,
          tempStillVideoPath: singlePath,
          animCacheDir,
          durSec,
          frames,
          framingHint,
          move,
          focalBox: params.plan.focalBoxes?.[i] ?? undefined,
          card,
          cardPalette: params.visualCardPalette,
          captionsEnabled,
          windowStartMs: windows[i].startMs,
          windowEndMs: windows[i].endMs,
          timedWords,
          signal: params.signal,
        });
        if (renderedTimeline) shortMotionTimelines.set(i, renderedTimeline);
      }
      segmentPaths.push(segPath);
    }
    const hybridVideoPath = path.join(outputDir, `${params.attemptNumber}-hybrid.mp4`);
    await stitchSegmentsWithXfades({
      segmentPaths,
      frames: nominalFrames,
      overlapAfterFrames: transitions.overlapAfterFrames,
      fps: VIDEO_FPS,
      profile: RENDER_PROFILES.short,
      preset: 'veryfast',
      outputPath: hybridVideoPath,
      workDir: outputDir,
      signal: params.signal,
    });
    await Promise.all(segmentPaths.map((p) => fs.unlink(p).catch(() => undefined)));

    visualPath = hybridVideoPath;
    stillImagePaths = boundShortAssets.filter((a) => a.visualKind !== 'stock-clip').map((a) => a.imagePath);
    if (stills) {
      aiVisualsMeta = { provider: stills.provider, model: stills.model, stillCount: aiIdx.length, costUsd: stills.costUsd, skipped: stills.skippedPromptCount ?? 0 };
    }
    if (stockIdsUsed.length > 0) {
      stockFootageMeta = {
        provider: 'pexels',
        query: stockQueriesUsed.join(' | '),
        sourceId: stockIdsUsed.join(','),
        costUsd: '0.000000',
        queries: stockQueriesUsed,
        sourceIds: stockIdsUsed,
      };
    }
  } else {
    // Sprint 4 Task 8 (R5) — a shot list, one clip per story beat. Old stage
    // outputs / the regen path without stockFootageQueries fall back to the
    // single query (one clip, held on its last frame if short — never looped).
    const queries = params.plan.stockFootageQueries?.length ? params.plan.stockFootageQueries : [params.plan.stockFootageQuery];
    const windows = distributeStillWindows({
      captionCues: captionSegments.length >= queries.length ? captionSegments : timedWords,
      stillCount: queries.length,
      totalDurationMs: asr.audioDurationSeconds * 1000,
    });
    shortWindows = windows;
    const stockVideoPath = path.join(outputDir, `${params.attemptNumber}-stock.mp4`);
    const shots = await buildStockShotList({
      queries,
      windows,
      totalDurationMs: asr.audioDurationSeconds * 1000,
      outputPath: stockVideoPath,
      previouslyUsedSourceIds: params.excludeStockSourceIds,
    });
    visualPath = stockVideoPath;
    stockVideoPathArtifact = stockVideoPath;
    stockFootageMeta = {
      provider: 'pexels',
      query: shots.queries.join(' | '),
      sourceId: shots.sourceIds.join(','),
      costUsd: '0.000000',
      queries: shots.queries,
      sourceIds: shots.sourceIds,
    };
  }

  const watermarkPath = params.brandAssets.watermarkUrl;
  const hasLocalWatermark = Boolean(watermarkPath && fsSync.existsSync(watermarkPath));

  // Sprint 2 Task 3 (F1) — the picked track's own license is confirmed at
  // pick time (audio-bed/client.ts refuses a track missing license
  // metadata before any FFmpeg work starts), not re-checked here.
  const audioBedTrack = params.plan.audioLayer !== 'none'
    ? pickAudioBedTrack(params.plan.audioLayer, { seed: params.pipelineRunId })
    : undefined;

  // Scaled/cropped to fill the 9:16 frame exactly (a Pexels clip's native
  // size rarely matches 1080x1920; an ai-stills render is already exactly
  // 1080x1920 from buildKenBurnsVideo, so this is a no-op crop in that
  // case), looped if shorter than the voiceover — `-shortest` still cuts the
  // output to the audio's real length, so looping never over-extends the
  // video (and is harmless on an ai-stills input that's already exactly the
  // right length). Run from `outputDir` as cwd so the caption file can be
  // referenced by its plain filename, avoiding FFmpeg's notoriously fiddly
  // colon/backslash escaping for the `ass` filter's path argument on
  // Windows.
  // No setpts after fps: the stock shot list is already built at a constant frame rate, `-r`/`-fps_mode cfr` below pin the output, and
  // on the production ffmpeg (8.0.1) any setpts here cut a 36 s picture to 13 s.
  const scaleCropFilter = `[0:v]scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:force_original_aspect_ratio=increase,crop=${VIDEO_WIDTH}:${VIDEO_HEIGHT},fps=${VIDEO_FPS}` +
    // P8: hold the last frame through the tail (generous pad; -shortest trims it to the audio).
    (tailSeconds > 0 ? `,tpad=stop_mode=clone:stop_duration=${(tailSeconds + 0.5).toFixed(2)}` : '');
  // fontsdir relative to the ffmpeg cwd (outputDir): no drive-letter colon to
  // escape in the filtergraph, identical on Windows and the Linux VPS.
  const fontsDirArg = path.relative(outputDir, FONTS_DIR).split(path.sep).join('/');
  const baseFilter = hasAss
    ? `${scaleCropFilter},ass=${assFilename}:fontsdir=${fontsDirArg}`
    : scaleCropFilter;
  const videoFilterChain = hasLocalWatermark
    ? `${baseFilter}[framed];[framed][2:v]overlay=W-w-40:40[outv]`
    : `${baseFilter}[outv]`;

  // The bed input's index depends on whether the (also optional) watermark
  // input came before it — visual=0, tts=1, [watermark=2], bed=next, sfx=after.
  const audioBedInputIndex = hasLocalWatermark ? 3 : 2;
  const sfxStartInputIndex = (hasLocalWatermark ? 3 : 2) + (audioBedTrack ? 1 : 0);

  const shortScenesForCues = (shortWindows ?? []).map((w, i) => {
    const rev = shortRevealInfo.get(i);
    return {
      startSec: w.startMs / 1000,
      endSec: w.endMs / 1000,
      motionTimeline: shortMotionTimelines.get(i),
      hasRevealEvent: Boolean(rev?.isReveal || params.plan.shortScenes?.[i]?.pacingIntent === 'reveal-hold'),
      revealOffsetSec: rev?.revealOffsetSec ?? 0,
    };
  });
  const silenceWindows: AudioSilenceWindow[] = [];
  for (let i = 1; i < shortScenesForCues.length; i += 1) {
    if (params.plan.shortScenes?.[i]?.pacingIntent === 'reveal-hold') {
      const nextStart = shortScenesForCues[i].startSec;
      silenceWindows.push({ startSec: Math.max(0, nextStart - 0.8), endSec: nextStart, fadeSec: 0.25 });
    }
  }
  const audioCues = buildAudioCueSheet({
    scenes: shortScenesForCues,
    silenceWindows: silenceWindows.length > 0 ? silenceWindows : undefined,
    totalDurationSec: asr.audioDurationSeconds,
  });
  const sfxDir = path.join(outputDir, 'sfx');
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
        `[video_generation] optional Shorts SFX cue ${cue.assetId} omitted: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const sfxInputs = resolvedSfxCues.map((c, idx) => ({
    inputIndex: sfxStartInputIndex + idx,
    delayMs: c.delayMs,
    gainDb: c.gainDb,
  }));

  // Sprint 4 Task 8 (R1) — always an audio chain now: sidechain-ducked bed
  // (when there is one) + loudnorm to -14 LUFS on every render. Two-pass: a
  // fast audio-only measuring run first, then loudnorm applies the measured
  // values linearly (linear mode hits the target without dynamic gain riding). Falls back to single-pass if the measurement can't be parsed.
  // The bed is levelled against the measured voice (not a fixed constant), so it
  // sits the same distance under narration whatever track is picked.
  const bedGainDb = audioBedTrack
    ? computeBedGainDb(
        await measureIntegratedLufs(tts.audioPath),
        await measureIntegratedLufs(audioBedTrack.filePath, { cache: true }),
      )
    : undefined;
  const measured = await measureMixLoudness({
    voicePath: tts.audioPath,
    bedPath: audioBedTrack?.filePath,
    bedGainDb,
    tailSeconds,
    voiceDurationSeconds: asr.audioDurationSeconds,
    silenceWindows: silenceWindows.length > 0 ? silenceWindows : undefined,
    ...(resolvedSfxCues.length > 0 && { sfxCues: resolvedSfxCues }),
  });
  const audioFilterChain = buildAudioFilterGraph({
    voiceInputIndex: 1,
    bedInputIndex: audioBedTrack ? audioBedInputIndex : undefined,
    bedGainDb,
    measured,
    tailSeconds,
    voiceDurationSeconds: asr.audioDurationSeconds,
    silenceWindows: silenceWindows.length > 0 ? silenceWindows : undefined,
    ...(sfxInputs.length > 0 && { sfxInputs }),
  });

  const ffmpegArgs = [
    '-y',
    // ai-stills keeps the (harmless, sub-frame) loop it always had; the stock
    // shot list is built to cover the voiceover and must never loop.
    // (With a tail the last frame is held by tpad instead: looping would flash the first still.)
    ...(params.plan.visualSource === 'ai-stills' && tailSeconds <= 0 ? ['-stream_loop', '-1'] : []),
    '-i',
    visualPath,
    '-i',
    tts.audioPath,
    ...(hasLocalWatermark ? ['-i', watermarkPath as string] : []),
    ...(audioBedTrack ? ['-stream_loop', '-1', '-i', audioBedTrack.filePath] : []),
    ...resolvedSfxCues.flatMap((c) => ['-i', c.filePath]),
    // Two graphs, not one: on the production ffmpeg (8.0.1) a single graph holding both chains dropped about 3 s chunks of
    // audio whenever the picture was a real stock file (the AI-stills picture was unaffected). The filters are unchanged.
    '-filter_complex',
    videoFilterChain,
    '-filter_complex',
    audioFilterChain,
    '-map',
    '[outv]',
    '-map',
    '[outa]',
    '-c:v',
    'libx264',
    '-preset',
    QUALITY_SPEC.video.preset,
    '-crf',
    String(QUALITY_SPEC.video.crf),
    '-profile:v',
    'high',
    '-pix_fmt',
    QUALITY_SPEC.video.pixFmt,
    '-r',
    String(VIDEO_FPS),
    '-fps_mode',
    'cfr',
    '-video_track_timescale',
    String(QUALITY_SPEC.video.trackTimescale),
    '-movflags',
    '+faststart',
    '-c:a',
    QUALITY_SPEC.audio.codec,
    '-b:a',
    `${QUALITY_SPEC.audio.bitrateKbps}k`,
    '-ar',
    String(QUALITY_SPEC.audio.sampleRate),
    '-shortest',
    videoFilename,
  ];

  // Written before the FFmpeg call so it exists for debugging even if FFmpeg throws.
  const ffmpegArgsJsonPath = path.join(outputDir, `${params.attemptNumber}.ffmpeg-args.json`);
  await fs.writeFile(
    ffmpegArgsJsonPath,
    JSON.stringify({ ffmpegPath: env.FFMPEG_PATH, cwd: outputDir, args: ffmpegArgs, filterGraphs: { video: videoFilterChain, audio: audioFilterChain } }, null, 2),
    'utf-8',
  );

  await execFileWithAbort(env.FFMPEG_PATH, ffmpegArgs, { cwd: outputDir, signal: params.signal });

  const videoPath = path.join(outputDir, videoFilename);
  const durationSeconds = await probeDurationSeconds(videoPath);
  const finalMismatch = finalLengthMismatch(durationSeconds, voiceSeconds, tailSeconds);
  if (finalMismatch) throw new NonTransientStageError(finalMismatch);
  // The audio must be all there: packet timestamps with no hole, and the packet count the audio's length needs.
  const audioProblem = audioTimelineProblem(await probeAudioTimeline(videoPath));
  if (audioProblem) throw new NonTransientStageError(audioProblem);

  const shortSceneMapping = {
    ...createShortSceneMapping({
      plan: params.plan,
      windows: shortWindows,
      assets: shortAssets,
      styledPrompts: shortStyledPrompts,
      fps: VIDEO_FPS,
      cutIdentity: {
        attemptNumber: params.attemptNumber,
        videoPath,
        frameCount: Math.max(1, Math.round(durationSeconds * VIDEO_FPS)),
        durationSec: durationSeconds,
        visualSource: params.plan.visualSource,
        videoKind: 'short',
      },
    }),
    ...(captionsEnabled && captionSegments.length > 0 && {
      captionCues: captionSegments.map((c) => ({ startMs: c.startMs, endMs: c.endMs, text: c.text })),
    }),
    ...(shortOverlayBoxes.length > 0 && { overlayBoxes: shortOverlayBoxes }),
    audioDurationSeconds: durationSeconds,
  };
  const sceneMappingPath = path.join(outputDir, `${params.attemptNumber}.scene-mapping.json`);
  await fs.writeFile(sceneMappingPath, JSON.stringify(shortSceneMapping, null, 2), 'utf-8');

  const ttsEntry = resolveMediaPurpose('tts', params.voice);
  const transcriptionEntry = resolveMediaPurpose('transcription');
  const visualCostUsd = stockFootageMeta ? Number(stockFootageMeta.costUsd) : Number(aiVisualsMeta?.costUsd ?? '0');
  const costUsd = (Number(tts.costUsd) + Number(asr.costUsd) + visualCostUsd).toFixed(6);

  const bedCredits = [
    ...(audioBedTrack ? creditLinesForBeds([audioBedTrack]) : []),
    ...creditLinesForSfx(usedSfxAssets),
  ];
  return {
    output: {
      videoPath,
      durationSeconds,
      // The voice's own length, so Video Review can reject a Short that is shorter than it.
      narrationSeconds: Number(voiceSeconds.toFixed(2)),
      aspectRatio: '9:16',
      plan: params.plan,
      ...(tts.primaryVoice && { voice: tts.primaryVoice }),
      ...(tts.usedQuoteVoice && tts.quoteVoice && { quoteVoice: tts.quoteVoice }),
      usedQuoteVoice: tts.usedQuoteVoice,
      ...(audioBedTrack && { audioBeds: [audioBedTrack.label] }),
      ...(bedCredits.length > 0 && { bedCredits }),
      ...(resolvedSfxCues.length > 0 && { sfxCueCount: resolvedSfxCues.length }),
    },
    usage: {
      provider: 'openai',
      model: `${ttsEntry.model}+${transcriptionEntry.model}`,
      characterCount: tts.characterCount,
      audioDurationSeconds: asr.audioDurationSeconds,
      costUsd,
      metadata: {
        captionsEnabled,
        captionStyle: params.plan.captionStyle,
        visualSource: params.plan.visualSource,
        ...(stockFootageMeta && {
          stockFootageProvider: stockFootageMeta.provider,
          stockFootageQuery: stockFootageMeta.query,
          stockFootageSourceId: stockFootageMeta.sourceId,
          stockFootageQueries: stockFootageMeta.queries,
          stockFootageSourceIds: stockFootageMeta.sourceIds,
          stockFootageClipCount: stockFootageMeta.sourceIds.length,
          stockFootageCostUsd: stockFootageMeta.costUsd,
        }),
        ...(aiVisualsMeta && {
          aiVisualsProvider: aiVisualsMeta.provider,
          aiVisualsModel: aiVisualsMeta.model,
          aiVisualsStillCount: aiVisualsMeta.stillCount,
          ...(aiVisualsMeta.skipped > 0 && { aiVisualsSkippedStills: aiVisualsMeta.skipped }),
          aiVisualsCostUsd: aiVisualsMeta.costUsd,
        }),
        audioLayer: params.plan.audioLayer,
        ...(resolvedSfxCues.length > 0 && { sfxCueCount: resolvedSfxCues.length }),
        ttsProvider: ttsEntry.provider,
        ttsModel: ttsEntry.model,
        ttsCharacterCount: tts.characterCount,
        ttsCostUsd: tts.costUsd,
        ...(tts.primaryVoice && { ttsVoice: tts.primaryVoice }),
        ...(tts.usedQuoteVoice && tts.quoteVoice && { quoteVoice: tts.quoteVoice }),
        usedQuoteVoice: tts.usedQuoteVoice,
        transcriptionProvider: transcriptionEntry.provider,
        transcriptionModel: transcriptionEntry.model,
        transcriptionAudioDurationSeconds: asr.audioDurationSeconds,
        transcriptionCostUsd: asr.costUsd,
        ffmpegCostUsd: 0,
      },
    },
    artifacts: {
      ttsAudioPath: tts.audioPath,
      transcriptJsonPath,
      ...(hasAss && { captionsPath: path.join(outputDir, assFilename) }),
      planJsonPath,
      sceneMappingPath,
      ...(stockVideoPathArtifact && { stockVideoPath: stockVideoPathArtifact }),
      ...(stillImagePaths && { stillImagePaths }),
      ...(stillsVideoPathArtifact && { stillsVideoPath: stillsVideoPathArtifact }),
      ...(audioBedTrack && { audioBedPath: audioBedTrack.filePath }),
      ffmpegArgsJsonPath,
      stubFlags: {
        media: env.MEDIA_STUB === '1',
        stockFootage: env.STOCK_FOOTAGE_STUB === '1',
        aiVisuals: env.AI_VISUALS_STUB === '1',
      },
    },
  };
}
