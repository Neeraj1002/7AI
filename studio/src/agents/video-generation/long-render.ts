import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import { execFileWithAbort } from '../../run-pipeline/abort-exec';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import { alignSceneStarts, type SceneAlignment } from './scene-alignment';
import type { ChapterTransition, SceneMeaning, VisualKind } from './plan';
import {
  buildMotionOverlayFilterGraph,
  buildTimedOverlayFilter,
  type MotionCardLayers,
  type MotionCardTimeline,
  type TimedCardLayer,
} from '../../editorial-cards';
import { normalizeStockClipToSegment } from './stock-shotlist';
import { renderProfileFor, type RenderProfile } from './render-profile';
import { QUALITY_SPEC } from './quality-spec';
import {
  buildAudioFilterGraph,
  computeBedGainDb,
  measureIntegratedLufs,
  parseLoudnormJson,
  type AudioSilenceWindow,
  type MeasuredLoudness,
} from './audio-mix';
import type { AudioBedTrack } from '../../audio-bed';
import type { ChapterTiming } from './long-narration';
import type { TranscriptSegment } from '../../media';
import {
  kenBurnsFilter as sharedKenBurnsFilter,
  selectFramingMove,
  type FramingMove,
  type SceneFramingHint,
} from './framing';

const execFileAsync = promisify(execFile);
const FFMPEG_BUFFER = 32 * 1024 * 1024;

// Sprint 4 Task 9 (R6): the long-form (16:9) render. The pure parts (scene timeline, frame
// allocation, Ken Burns moves) are exported for unit tests; the ffmpeg parts follow.

// ---------------------------------------------------------------------------------------------
// Scene timeline
// ---------------------------------------------------------------------------------------------

export type LongScene = { chapterIndex: number; words: string; prompt: string };
export type TimedScene = SceneAlignment & { endSec: number };

// Match each scene against its approved chapter, with provenance for review and QA.
export function locateSceneStarts(params: {
  scenes: LongScene[];
  chapterTimings: ChapterTiming[];
  words: TranscriptSegment[];
  chapters?: Array<{ text: string }>;
  meanings?: SceneMeaning[];
}): number[] {
  return alignSceneStarts(params).map(scene => scene.startSec);
}

// Each chapter's video covers its narration plus the silence after it, so chapter segments tile
// [0, totalSec] exactly; the last scene runs to totalSec (which includes the end tail).
export function buildSceneTimeline(params: {
  scenes: LongScene[];
  chapterTimings: ChapterTiming[];
  words: TranscriptSegment[];
  totalSec: number;
  chapters?: Array<{ text: string }>;
  meanings?: SceneMeaning[];
}): TimedScene[] {
  const out: TimedScene[] = alignSceneStarts(params).map(scene => ({ ...scene, endSec: 0 }));
  if (out.length === 0) throw new NonTransientStageError('The production plan has no scenes to render');
  out[0].startSec = 0;
  for (let i = 0; i < out.length; i += 1) {
    if (!Number.isFinite(out[i].startSec)) throw new NonTransientStageError(`Scene ${i + 1} could not be placed on the narration timeline`);
    out[i].endSec = i + 1 < out.length ? out[i + 1].startSec : params.totalSec;
  }
  return out;
}

// Integer frames per scene from cumulative rounding, so the video has exactly round(total x fps)
// frames however many scenes there are (per-scene rounding drifts by up to half a frame each).
export function allocateFrames(sceneEndSecs: number[], fps: number): number[] {
  let prev = 0;
  return sceneEndSecs.map((end) => {
    const target = Math.round(end * fps);
    const frames = Math.max(1, target - prev);
    prev += frames;
    return frames;
  });
}

// ---------------------------------------------------------------------------------------------
// Ken Burns
// ---------------------------------------------------------------------------------------------

export type KenBurnsMove = FramingMove;

// Alternates a push-in and a lateral pan (the pan direction flips each time), so the same move
// never runs twice in a row.
export function moveForScene(sceneIndex: number): KenBurnsMove {
  if (sceneIndex % 2 === 0) return 'push-in';
  return Math.floor(sceneIndex / 2) % 2 === 0 ? 'pan-right' : 'pan-left';
}

export const kenBurnsFilter = sharedKenBurnsFilter;

export function videoEncodeArgs(profile: RenderProfile): string[] {
  return [
    '-c:v', 'libx264',
    '-preset', QUALITY_SPEC.video.preset,
    '-crf', String(QUALITY_SPEC.video.crf),
    '-profile:v', 'high',
    '-pix_fmt', QUALITY_SPEC.video.pixFmt,
    ...(profile.maxrateKbps ? ['-maxrate', `${profile.maxrateKbps}k`, '-bufsize', `${profile.bufsizeKbps}k`] : []),
    '-r', String(profile.fps),
    '-g', String(profile.fps * 2),
  ];
}

// ---------------------------------------------------------------------------------------------
// ffmpeg steps
// ---------------------------------------------------------------------------------------------

async function ffmpeg(args: string[], cwd?: string, signal?: AbortSignal): Promise<void> {
  await execFileWithAbort(env.FFMPEG_PATH, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { cwd, maxBuffer: FFMPEG_BUFFER, signal });
}

function concatList(paths: string[]): string {
  return paths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
}

async function concatCopy(paths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  const listPath = `${outputPath}.list.txt`;
  await fs.writeFile(listPath, concatList(paths), 'utf-8');
  try {
    await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outputPath], undefined, signal);
  } finally {
    await fs.unlink(listPath).catch(() => undefined);
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).size > 0;
  } catch {
    return false;
  }
}

export type ChapterSegmentPlan = {
  chapterIndex: number;
  transitionIn?: ChapterTransition;
  transitionOut?: ChapterTransition;
  transitionDurationSec?: number;
  scenes: Array<{
    sceneIndex: number;
    imagePath: string;
    imageSha256?: string;
    frames: number;
    move?: FramingMove;
    framingHint?: SceneFramingHint;
    focalBox?: import('./framing').FocalBox;
    visualKind?: VisualKind;
    stockClipPath?: string;
    harmonizeEditorial?: boolean;
    animatedLayers?: TimedCardLayer[];
    motionLayers?: { layers: MotionCardLayers; timeline: MotionCardTimeline };
  }>;
};

export const DEFAULT_CHAPTER_TRANSITION_SEC = 0.25;

export function clampTransitionDuration(durationSec: number, sceneFrames: number, fps: number): number {
  if (!(durationSec > 0) || !(sceneFrames > 0) || !(fps > 0)) return 0;
  const maxByScene = Math.floor(sceneFrames * 0.25) / fps;
  return Math.max(0, Math.min(0.4, durationSec, maxByScene));
}

export function chapterSegmentSignature(chapter: ChapterSegmentPlan, profile: RenderProfile): string {
  return crypto
    .createHash('sha1')
    .update(
      JSON.stringify(
        chapter.scenes.map((s) => [
          s.sceneIndex,
          s.imagePath,
          s.imageSha256,
          s.frames,
          s.move ?? selectFramingMove(s.sceneIndex, s.framingHint),
          s.focalBox ?? s.framingHint?.focalBox ?? null,
          s.visualKind ?? 'ai-still',
          s.stockClipPath ?? null,
          s.harmonizeEditorial ?? false,
          s.animatedLayers?.map((l) => [l.stageIndex, l.pngPath, l.startSec, l.endSec]) ?? null,
          s.motionLayers
            ? [
                s.motionLayers.layers.compositeMode,
                s.motionLayers.layers.chromePath,
                s.motionLayers.layers.stagePaths,
                s.motionLayers.timeline.entranceSec,
                s.motionLayers.timeline.stageStartSecs,
              ]
            : null,
        ]),
      ) +
        JSON.stringify({
          transitionIn: chapter.transitionIn ?? 'hard-cut',
          transitionOut: chapter.transitionOut ?? 'hard-cut',
          transitionDurationSec: chapter.transitionDurationSec ?? 0,
        }) +
        JSON.stringify(profile),
    )
    .digest('hex')
    .slice(0, 12);
}

export function chapterSegmentPath(chapter: ChapterSegmentPlan, workDir: string, profile: RenderProfile): string {
  return path.join(workDir, `chapter-${chapter.chapterIndex}-${chapterSegmentSignature(chapter, profile)}.mp4`);
}

// One silent video file per chapter. A finished chapter file is kept (with a hash of what built it
// in its name), so a crash or a retry resumes at the first chapter that is not on disk.
export async function renderChapterSegments(params: {
  chapters: ChapterSegmentPlan[];
  workDir: string;
  profile: RenderProfile;
  onChapterDone?: (chapterIndex: number, resumed: boolean) => void;
  signal?: AbortSignal;
}): Promise<string[]> {
  await fs.mkdir(params.workDir, { recursive: true });
  const out: string[] = [];
  for (const chapter of params.chapters) {
    const chapterPath = chapterSegmentPath(chapter, params.workDir, params.profile);
    const signature = chapterSegmentSignature(chapter, params.profile);
    if (await exists(chapterPath)) {
      params.onChapterDone?.(chapter.chapterIndex, true);
      out.push(chapterPath);
      continue;
    }
    const scenePaths: string[] = [];
    let prevMove: FramingMove | undefined;
    const transitionBaseSec = chapter.transitionDurationSec ?? DEFAULT_CHAPTER_TRANSITION_SEC;
    for (let idx = 0; idx < chapter.scenes.length; idx += 1) {
      const scene = chapter.scenes[idx];
      const scenePath = path.join(params.workDir, `scene-${scene.sceneIndex}-${signature}.mp4`);
      const isFirstInChapter = idx === 0;
      const isLastInChapter = idx === chapter.scenes.length - 1;
      const fadeFilters: string[] = [];
      if (isFirstInChapter && (chapter.transitionIn === 'dip-to-black' || chapter.transitionIn === 'cross-dissolve')) {
        const d = clampTransitionDuration(transitionBaseSec, scene.frames, params.profile.fps);
        if (d > 0) fadeFilters.push(`fade=t=in:st=0:d=${d.toFixed(3)}`);
      }
      if (isLastInChapter && (chapter.transitionOut === 'dip-to-black' || chapter.transitionOut === 'cross-dissolve')) {
        const d = clampTransitionDuration(transitionBaseSec, scene.frames, params.profile.fps);
        const sceneDur = scene.frames / params.profile.fps;
        if (d > 0 && sceneDur > d) fadeFilters.push(`fade=t=out:st=${(sceneDur - d).toFixed(3)}:d=${d.toFixed(3)}`);
      }
      const extraFade = fadeFilters.length > 0 ? fadeFilters.join(',') : undefined;

      if (scene.visualKind === 'stock-clip' && scene.stockClipPath) {
        await normalizeStockClipToSegment({
          clipPath: scene.stockClipPath,
          outputPath: scenePath,
          width: params.profile.width,
          height: params.profile.height,
          fps: params.profile.fps,
          frames: scene.frames,
          harmonizeEditorial: scene.harmonizeEditorial,
          extraFilter: extraFade,
        });
      } else {
        const isOverStillMotion = scene.motionLayers?.layers.compositeMode === 'over-still';
        const move = scene.visualKind === 'editorial-card' && !isOverStillMotion
          ? 'hold'
          : (scene.move ?? selectFramingMove(scene.sceneIndex, scene.framingHint, prevMove));
        prevMove = move;
        const vf = [
          kenBurnsFilter({
            move,
            frames: scene.frames,
            profile: params.profile,
            focalBox: scene.focalBox ?? scene.framingHint?.focalBox,
            disclosureOffsetMs: scene.framingHint?.disclosureOffsetMs,
          }),
          ...(extraFade ? [extraFade] : []),
        ].join(',');
        if (scene.motionLayers) {
          const { layers, timeline } = scene.motionLayers;
          const overlayChain = buildMotionOverlayFilterGraph({
            baseLabel: 'base',
            chromeInputIndex: 1,
            stageInputStartIndex: 2,
            stageStartSecs: timeline.stageStartSecs,
            entranceSec: timeline.entranceSec,
            compositeMode: layers.compositeMode,
            outLabel: 'outv',
            durationSec: scene.frames / params.profile.fps,
          });
          await ffmpeg([
            '-loop', '1', '-i', scene.imagePath,
            '-loop', '1', '-i', layers.chromePath,
            ...layers.stagePaths.flatMap((p) => ['-loop', '1', '-i', p]),
            '-filter_complex', `[0:v]${vf}[base];${overlayChain}`,
            '-map', '[outv]',
            '-frames:v', String(scene.frames),
            '-an',
            ...videoEncodeArgs(params.profile),
            scenePath,
          ], undefined, params.signal);
        } else if (scene.animatedLayers && scene.animatedLayers.length > 0) {
          const overlayChain = buildTimedOverlayFilter({
            baseLabel: 'base',
            overlayStartIndex: 1,
            layers: scene.animatedLayers,
            outLabel: 'outv',
          });
          await ffmpeg([
            '-loop', '1', '-i', scene.imagePath,
            ...scene.animatedLayers.flatMap((l) => ['-loop', '1', '-i', l.pngPath]),
            '-filter_complex', `[0:v]${vf}[base];${overlayChain}`,
            '-map', '[outv]',
            '-frames:v', String(scene.frames),
            '-an',
            ...videoEncodeArgs(params.profile),
            scenePath,
          ], undefined, params.signal);
        } else {
          await ffmpeg([
            '-loop', '1', '-i', scene.imagePath,
            '-vf', vf,
            '-frames:v', String(scene.frames),
            '-an',
            ...videoEncodeArgs(params.profile),
            scenePath,
          ], undefined, params.signal);
        }
      }
      scenePaths.push(scenePath);
    }
    // Written under a temp name, then renamed, so a crash never leaves a half-written chapter that
    // looks finished.
    const partial = `${chapterPath}.partial.mp4`;
    await concatCopy(scenePaths, partial, params.signal);
    await fs.rename(partial, chapterPath);
    await Promise.all(scenePaths.map((p) => fs.unlink(p).catch(() => undefined)));
    params.onChapterDone?.(chapter.chapterIndex, false);
    out.push(chapterPath);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Audio: music bed chain and the mix
// ---------------------------------------------------------------------------------------------

export const BED_CROSSFADE_SECONDS = 3;

export async function probeSeconds(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath]);
  return parseFloat(stdout.trim());
}

// The ordered list of track files to chain so the bed covers `durationSec`: every track of the mood
// once, in manifest order, then the LAST track again for as long as more is needed (each join is a
// 3-second crossfade, so each join costs 3 seconds of length).
export function planBedChain(trackLengths: number[], durationSec: number, crossfade = BED_CROSSFADE_SECONDS): number[] {
  if (trackLengths.length === 0) throw new NonTransientStageError('No music tracks to chain');
  const chain: number[] = [];
  let covered = 0;
  const add = (i: number) => {
    covered += trackLengths[i] - (chain.length > 0 ? crossfade : 0);
    chain.push(i);
  };
  trackLengths.forEach((_, i) => {
    if (covered < durationSec) add(i);
  });
  const last = trackLengths.length - 1;
  while (covered < durationSec) {
    if (trackLengths[last] <= crossfade) throw new NonTransientStageError('The last music track is too short to loop with a crossfade');
    add(last);
  }
  return chain;
}

export type ChapterBedSegment = {
  startSec: number;
  endSec: number;
  tracks: AudioBedTrack[];
};

async function buildBedAudio(
  tracks: AudioBedTrack[],
  durationSec: number,
  outputPath: string,
): Promise<{ chain: string[]; usedTracks: AudioBedTrack[] }> {
  const lengths = await Promise.all(tracks.map((t) => probeSeconds(t.filePath)));
  const order = planBedChain(lengths, durationSec);
  const usedTracks: AudioBedTrack[] = [];
  const seenLabels = new Set<string>();
  for (const idx of order) {
    const t = tracks[idx];
    if (!seenLabels.has(t.label)) {
      seenLabels.add(t.label);
      usedTracks.push(t);
    }
  }
  const files = order.map((i) => tracks[i].filePath);
  if (files.length === 1) {
    await ffmpeg(['-i', files[0], '-t', durationSec.toFixed(3), '-ar', '48000', '-ac', '2', '-c:a', 'flac', outputPath]);
    return { chain: files, usedTracks };
  }
  const prep = files.map((_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=stereo[b${i}]`);
  const joins: string[] = [];
  let label = 'b0';
  for (let i = 1; i < files.length; i += 1) {
    const out = i === files.length - 1 ? 'bedall' : `x${i}`;
    joins.push(`[${label}][b${i}]acrossfade=d=${BED_CROSSFADE_SECONDS}:c1=tri:c2=tri[${out}]`);
    label = out;
  }
  await ffmpeg([
    ...files.flatMap((f) => ['-i', f]),
    '-filter_complex', [...prep, ...joins].join(';'),
    '-map', '[bedall]', '-t', durationSec.toFixed(3), '-c:a', 'flac', outputPath,
  ]);
  return { chain: files, usedTracks };
}

async function buildChapterBedAudio(
  segments: ChapterBedSegment[],
  totalDurationSec: number,
  workDir: string,
  outputPath: string,
): Promise<{ chain: string[]; usedTracks: AudioBedTrack[] }> {
  if (segments.length === 1) {
    return buildBedAudio(segments[0].tracks, totalDurationSec, outputPath);
  }
  const segPaths: string[] = [];
  const chain: string[] = [];
  const usedTracks: AudioBedTrack[] = [];
  const seenLabels = new Set<string>();
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const isLast = i === segments.length - 1;
    const segDur = Math.max(BED_CROSSFADE_SECONDS + 0.5, seg.endSec - seg.startSec + (isLast ? 0 : BED_CROSSFADE_SECONDS));
    const segPath = path.join(workDir, `bed-seg-${i}.flac`);
    const built = await buildBedAudio(seg.tracks, segDur, segPath);
    segPaths.push(segPath);
    chain.push(...built.chain);
    for (const t of built.usedTracks) {
      if (!seenLabels.has(t.label)) {
        seenLabels.add(t.label);
        usedTracks.push(t);
      }
    }
  }
  const prep = segPaths.map((_, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=stereo[s${i}]`);
  const joins: string[] = [];
  let label = 's0';
  for (let i = 1; i < segPaths.length; i += 1) {
    const out = i === segPaths.length - 1 ? 'bedall' : `sx${i}`;
    joins.push(`[${label}][s${i}]acrossfade=d=${BED_CROSSFADE_SECONDS}:c1=tri:c2=tri[${out}]`);
    label = out;
  }
  await ffmpeg([
    ...segPaths.flatMap((p) => ['-i', p]),
    '-filter_complex', [...prep, ...joins].join(';'),
    '-map', '[bedall]', '-t', totalDurationSec.toFixed(3), '-c:a', 'flac', outputPath,
  ]);
  await Promise.all(segPaths.map((p) => fs.unlink(p).catch(() => undefined)));
  return { chain, usedTracks };
}

export type MixedAudio = {
  audioPath: string;
  durationSeconds: number;
  bedChain: string[];
  usedTracks: AudioBedTrack[];
  bedGainDb?: number;
  measured?: MeasuredLoudness;
};

// The full mixed, loudness-normalised audio, built BEFORE the picture: the narration plus the end
// tail, with the chained music bed ducked under it, loudnorm to -14 LUFS (two passes), AAC 192k/48 kHz.
export async function mixLongAudio(params: {
  voicePath: string;
  voiceDurationSeconds: number;
  tailSeconds: number;
  bedTracks?: AudioBedTrack[];
  chapterBedTracks?: ChapterBedSegment[];
  silenceWindows?: AudioSilenceWindow[];
  sfxCues?: Array<{ filePath: string; delayMs: number; gainDb: number }>;
  workDir: string;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<MixedAudio> {
  let bedPath: string | undefined;
  let bedChain: string[] = [];
  let usedTracks: AudioBedTrack[] = [];
  let bedGainDb: number | undefined;
  const totalSec = params.voiceDurationSeconds + params.tailSeconds;
  if (params.chapterBedTracks && params.chapterBedTracks.length > 0) {
    bedPath = path.join(params.workDir, 'bed.flac');
    const built = await buildChapterBedAudio(params.chapterBedTracks, totalSec + 1, params.workDir, bedPath);
    bedChain = built.chain;
    usedTracks = built.usedTracks;
    bedGainDb = computeBedGainDb(await measureIntegratedLufs(params.voicePath), await measureIntegratedLufs(bedPath));
  } else if (params.bedTracks && params.bedTracks.length > 0) {
    bedPath = path.join(params.workDir, 'bed.flac');
    const built = await buildBedAudio(params.bedTracks, totalSec + 1, bedPath);
    bedChain = built.chain;
    usedTracks = built.usedTracks;
    bedGainDb = computeBedGainDb(await measureIntegratedLufs(params.voicePath), await measureIntegratedLufs(bedPath));
  }
  const sfxStartIndex = bedPath ? 2 : 1;
  const sfxInputs = (params.sfxCues ?? []).map((c, idx) => ({
    inputIndex: sfxStartIndex + idx,
    delayMs: c.delayMs,
    gainDb: c.gainDb,
  }));
  const graphBase = {
    voiceInputIndex: 0,
    bedInputIndex: bedPath ? 1 : undefined,
    bedGainDb,
    tailSeconds: params.tailSeconds,
    voiceDurationSeconds: params.voiceDurationSeconds,
    silenceWindows: params.silenceWindows,
    ...(sfxInputs.length > 0 && { sfxInputs }),
  };
  const inputs = [
    '-i',
    params.voicePath,
    ...(bedPath ? ['-i', bedPath] : []),
    ...(params.sfxCues ?? []).flatMap((c) => ['-i', c.filePath]),
  ];

  let measured: MeasuredLoudness | undefined;
  try {
    const { stderr } = await execFileAsync(
      env.FFMPEG_PATH,
      ['-hide_banner', ...inputs, '-filter_complex', buildAudioFilterGraph({ ...graphBase, measureOnly: true }), '-map', '[outa]', '-f', 'null', '-'],
      { maxBuffer: FFMPEG_BUFFER },
    );
    measured = parseLoudnormJson(stderr);
  } catch (error) {
    console.error(`[long-render] loudnorm measuring pass failed, falling back to single-pass: ${error instanceof Error ? error.message : String(error)}`);
  }
  await ffmpeg([
    ...inputs,
    '-filter_complex', buildAudioFilterGraph({ ...graphBase, measured }),
    '-map', '[outa]',
    '-c:a', QUALITY_SPEC.audio.codec, '-b:a', `${QUALITY_SPEC.audio.bitrateKbps}k`, '-ar', String(QUALITY_SPEC.audio.sampleRate),
    params.outputPath,
  ], undefined, params.signal);
  return { audioPath: params.outputPath, durationSeconds: await probeSeconds(params.outputPath), bedChain, usedTracks, bedGainDb, measured };
}

// ---------------------------------------------------------------------------------------------
// Join + mux
// ---------------------------------------------------------------------------------------------

export async function joinAndMux(params: {
  chapterPaths: string[];
  audioPath: string;
  workDir: string;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<{ frameCount: number | null }> {
  const silentPath = path.join(params.workDir, 'video-silent.mp4');
  await concatCopy(params.chapterPaths, silentPath, params.signal);
  await ffmpeg([
    '-i', silentPath, '-i', params.audioPath,
    '-map', '0:v', '-map', '1:a', '-c', 'copy',
    '-movflags', '+faststart',
    params.outputPath,
  ], undefined, params.signal);
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'default=noprint_wrappers=1:nokey=1', params.outputPath,
  ]);
  const frames = parseInt(stdout.trim(), 10);
  await fs.unlink(silentPath).catch(() => undefined);
  return { frameCount: Number.isFinite(frames) ? frames : null };
}

export const LONG_PROFILE = renderProfileFor('long');
