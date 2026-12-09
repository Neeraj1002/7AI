import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileWithAbort } from '../../run-pipeline/abort-exec';
import { env } from '../../config/env';
import type { RenderProfile } from './render-profile';
import { QUALITY_SPEC } from './quality-spec';

export const DEFAULT_SCENE_XFADE_FRAMES = 10;
export const MIN_XFADE_SCENE_SECONDS = 1.25;
export const MAX_XFADE_BATCH_SIZE = 8;

export type PlannedTransitions = {
  /** Overlap frames emitted after scene `i` into scene `i + 1` (`0` = crisp hard cut). */
  overlapAfterFrames: number[];
  /** Total frames segment `i` must render so xfade output matches nominal `frames` sum exactly. */
  renderFrames: number[];
  totalOutputFrames: number;
};

/**
 * Computes frame-compensated `xfade` overlaps across a scene sequence.
 * Only transitions where BOTH adjacent scenes are at least `MIN_XFADE_SCENE_SECONDS`
 * receive a smooth dissolve overlap (shorter scenes remain crisp cuts). Contiguous
 * xfade runs are bounded by `MAX_XFADE_BATCH_SIZE` so FFmpeg memory usage stays flat.
 * Output frame count is invariant: `sum(renderFrames) - sum(overlapAfterFrames) === sum(frames)`.
 */
export function planSegmentTransitions(params: {
  frames: number[];
  fps: number;
  overlapFrames?: number;
  transitionKinds?: Array<'xfade' | 'hard-cut'>;
  trailingOverlapFrames?: number;
}): PlannedTransitions {
  const { frames, fps } = params;
  const n = frames.length;
  const overlapAfterFrames = new Array<number>(n).fill(0);
  if (n > 1 && fps > 0) {
    const requested = Math.max(0, Math.round(params.overlapFrames ?? DEFAULT_SCENE_XFADE_FRAMES));
    const minFrames = Math.ceil(MIN_XFADE_SCENE_SECONDS * fps);
    let batchLen = 1;
    for (let i = 0; i < n - 1; i += 1) {
      if (batchLen >= MAX_XFADE_BATCH_SIZE) {
        batchLen = 1;
        continue;
      }
      if (params.transitionKinds?.[i] === 'hard-cut') {
        batchLen = 1;
        continue;
      }
      if (frames[i] < minFrames || frames[i + 1] < minFrames || requested === 0) {
        batchLen = 1;
        continue;
      }
      const maxSafeOverlap = Math.floor(Math.min(frames[i], frames[i + 1]) * 0.4);
      const ov = Math.min(requested, maxSafeOverlap);
      if (ov >= 2) {
        overlapAfterFrames[i] = ov;
        batchLen += 1;
      } else {
        batchLen = 1;
      }
    }
  }
  const trailing = Math.max(0, Math.round(params.trailingOverlapFrames ?? 0));
  const renderFrames = frames.map((f, i) => f + overlapAfterFrames[i] + (i === n - 1 ? trailing : 0));
  const totalOutputFrames = frames.reduce((sum, f) => sum + f, 0);
  return { overlapAfterFrames, renderFrames, totalOutputFrames };
}

export function buildXfadeBatchFilterGraph(params: {
  frames: number[];
  overlapAfterFrames: number[];
  fps: number;
  transition?: string;
}): { filterGraph: string; outLabel: string } | null {
  const { frames, overlapAfterFrames, fps } = params;
  if (frames.length < 2) return null;
  const transition = params.transition ?? 'dissolve';
  const prep = frames.map(
    (_, i) => `[${i}:v]settb=1/${fps},fps=${fps},setpts=PTS-STARTPTS,format=${QUALITY_SPEC.video.pixFmt}[xs${i}]`,
  );
  const steps: string[] = [];
  let prev = 'xs0';
  let cumNominalFrames = frames[0];
  for (let i = 1; i < frames.length; i += 1) {
    const ov = overlapAfterFrames[i - 1];
    if (!(ov > 0)) {
      throw new Error(`buildXfadeBatchFilterGraph requires positive overlap at index ${i - 1}`);
    }
    const offsetSec = (cumNominalFrames / fps).toFixed(6);
    const durSec = (ov / fps).toFixed(6);
    const next = i === frames.length - 1 ? 'xfout' : `xf${i}`;
    steps.push(`[${prev}][xs${i}]xfade=transition=${transition}:duration=${durSec}:offset=${offsetSec}[${next}]`);
    prev = next;
    cumNominalFrames += frames[i];
  }
  return {
    filterGraph: [...prep, ...steps].join(';'),
    outLabel: 'xfout',
  };
}

function escapeConcatPath(p: string): string {
  return `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;
}

async function concatStreamCopy(paths: string[], outputPath: string, signal?: AbortSignal): Promise<void> {
  const listPath = `${outputPath}.concat-list.txt`;
  await fs.writeFile(listPath, paths.map(escapeConcatPath).join('\n'), 'utf-8');
  try {
    await execFileWithAbort(
      env.FFMPEG_PATH,
      ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outputPath],
      { signal },
    );
  } finally {
    await fs.unlink(listPath).catch(() => undefined);
  }
}

/**
 * Stitches segment MP4s into `outputPath`, executing real FFmpeg `xfade=transition=dissolve`
 * across boundaries where `overlapAfterFrames[i] > 0` and fast stream-copy `concat` across
 * `0`-overlap hard cuts. Guarantees exact frame-count preservation (`sum(frames) + trailingOverlapFrames`).
 */
export async function stitchSegmentsWithXfades(params: {
  segmentPaths: string[];
  frames: number[];
  overlapAfterFrames: number[];
  trailingOverlapFrames?: number;
  fps: number;
  profile: RenderProfile;
  preset?: string;
  outputPath: string;
  workDir: string;
  transition?: string;
  signal?: AbortSignal;
}): Promise<void> {
  const { segmentPaths, frames, overlapAfterFrames, fps, profile, outputPath, workDir, signal } = params;
  if (segmentPaths.length === 0) {
    throw new Error('stitchSegmentsWithXfades requires at least one segment');
  }
  if (segmentPaths.length !== frames.length || overlapAfterFrames.length !== frames.length) {
    throw new Error('stitchSegmentsWithXfades arrays must have matching length');
  }

  const hasAnyOverlap = overlapAfterFrames.some((ov, i) => i < frames.length - 1 && ov > 0);
  if (!hasAnyOverlap) {
    await concatStreamCopy(segmentPaths, outputPath, signal);
    return;
  }

  // Partition into contiguous runs connected by `overlapAfterFrames > 0`.
  const groups: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (let i = 0; i < segmentPaths.length; i += 1) {
    const connectsNext = i < segmentPaths.length - 1 && overlapAfterFrames[i] > 0;
    if (!connectsNext) {
      groups.push({ start, end: i });
      start = i + 1;
    }
  }

  const trailing = Math.max(0, Math.round(params.trailingOverlapFrames ?? 0));
  const piecePaths: string[] = [];
  const tempGroupFiles: string[] = [];
  await fs.mkdir(workDir, { recursive: true });

  try {
    for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
      const { start: gs, end: ge } = groups[gIdx];
      if (gs === ge) {
        piecePaths.push(segmentPaths[gs]);
        continue;
      }
      const groupPaths = segmentPaths.slice(gs, ge + 1);
      const groupFrames = frames.slice(gs, ge + 1);
      const groupOverlaps = overlapAfterFrames.slice(gs, ge + 1);
      const expectedGroupFrames =
        groupFrames.reduce((a, b) => a + b, 0) + (ge === segmentPaths.length - 1 ? trailing : 0);
      const built = buildXfadeBatchFilterGraph({
        frames: groupFrames,
        overlapAfterFrames: groupOverlaps,
        fps,
        transition: params.transition,
      })!;
      const directToOutput = groups.length === 1;
      const outFile = directToOutput
        ? outputPath
        : path.join(workDir, `xfade-group-${gIdx}-${Date.now()}.mp4`);
      if (!directToOutput) tempGroupFiles.push(outFile);

      await execFileWithAbort(
        env.FFMPEG_PATH,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          ...groupPaths.flatMap((p) => ['-i', p]),
          '-filter_complex',
          built.filterGraph,
          '-map',
          `[${built.outLabel}]`,
          '-frames:v',
          String(expectedGroupFrames),
          '-an',
          '-c:v',
          'libx264',
          '-preset',
          params.preset ?? QUALITY_SPEC.video.preset,
          '-crf',
          String(QUALITY_SPEC.video.crf),
          '-profile:v',
          'high',
          '-pix_fmt',
          QUALITY_SPEC.video.pixFmt,
          ...(profile.maxrateKbps ? ['-maxrate', `${profile.maxrateKbps}k`, '-bufsize', `${profile.bufsizeKbps}k`] : []),
          '-r',
          String(fps),
          '-fps_mode',
          'cfr',
          '-g',
          String(fps * 2),
          '-video_track_timescale',
          String(QUALITY_SPEC.video.trackTimescale),
          outFile,
        ],
        { signal },
      );
      piecePaths.push(outFile);
    }

    if (groups.length > 1) {
      await concatStreamCopy(piecePaths, outputPath, signal);
    }
  } finally {
    await Promise.all(tempGroupFiles.map((p) => fs.unlink(p).catch(() => undefined)));
  }
}
