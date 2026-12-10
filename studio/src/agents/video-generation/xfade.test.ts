import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../../config/env';
import { joinAndMux, renderChapterSegments, type ChapterSegmentPlan } from './long-render';
import { renderProfileFor } from './render-profile';
import {
  DEFAULT_SCENE_XFADE_FRAMES,
  MAX_XFADE_BATCH_SIZE,
  planSegmentTransitions,
  stitchSegmentsWithXfades,
} from './xfade';

const execFileAsync = promisify(execFile);

async function probeFrameCount(videoPath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=nb_read_frames', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath,
  ]);
  return parseInt(stdout.trim(), 10);
}

describe('Sprint 9 Task 9.3: frame-exact xfade transitions & multi-chapter cross-dissolve', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('plans overlaps only across >= 1.25s boundaries, respects batch size caps, and preserves exact output frame sums', () => {
    const plan = planSegmentTransitions({
      frames: [60, 20, 60, 60], // index 1 is < 38 frames so boundaries (0->1) and (1->2) stay crisp hard cuts
      fps: 30,
    });
    expect(plan.overlapAfterFrames).toEqual([0, 0, DEFAULT_SCENE_XFADE_FRAMES, 0]);
    expect(plan.renderFrames).toEqual([60, 20, 70, 60]);
    expect(plan.totalOutputFrames).toBe(200);
    const totalRendered = plan.renderFrames.reduce((a, b) => a + b, 0);
    const totalOverlap = plan.overlapAfterFrames.reduce((a, b) => a + b, 0);
    expect(totalRendered - totalOverlap).toBe(200);

    // 10 scenes split cleanly across MAX_XFADE_BATCH_SIZE without losing any frame
    const many = Array.from({ length: 10 }, () => 50);
    const batched = planSegmentTransitions({ frames: many, fps: 30, trailingOverlapFrames: 8 });
    expect(batched.overlapAfterFrames[MAX_XFADE_BATCH_SIZE - 1]).toBe(0);
    const batRendered = batched.renderFrames.reduce((a, b) => a + b, 0);
    const batOverlap = batched.overlapAfterFrames.reduce((a, b) => a + b, 0) + 8;
    expect(batRendered - batOverlap).toBe(500);
  });

  it('real FFmpeg: stitches 10 scenes across mixed xfade groups with zero frame drift', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-xfade-10-'));
    dirs.push(tmp);
    const profile = renderProfileFor('short');
    const nominal = [45, 45, 45, 45, 45, 45, 45, 45, 25, 45]; // index 8 is < 38 so hard cut + batch split!
    const expectedTotal = nominal.reduce((a, b) => a + b, 0);
    const plan = planSegmentTransitions({ frames: nominal, fps: profile.fps });

    const colors = ['0xef4444', '0x3b82f6', '0x10b981', '0xf59e0b', '0x8b5cf6'];
    const segs = await Promise.all(
      nominal.map(async (_, i) => {
        const segPath = path.join(tmp, `seg-${i}.mp4`);
        const rf = plan.renderFrames[i];
        await execFileAsync(env.FFMPEG_PATH, [
          '-y', '-f', 'lavfi', '-i', `color=c=${colors[i % colors.length]}:s=1080x1920:r=30:d=${(rf / 30).toFixed(4)}`,
          '-frames:v', String(rf), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', segPath,
        ]);
        return segPath;
      }),
    );

    const stitchedPath = path.join(tmp, 'stitched.mp4');
    await stitchSegmentsWithXfades({
      segmentPaths: segs,
      frames: nominal,
      overlapAfterFrames: plan.overlapAfterFrames,
      fps: profile.fps,
      profile,
      preset: 'veryfast',
      outputPath: stitchedPath,
      workDir: tmp,
    });

    expect(await probeFrameCount(stitchedPath)).toBe(expectedTotal);
  }, 90_000);

  it('real FFmpeg: renders real cross-dissolve between two chapters (blended color midpoint, exact frames, no black dip)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-chapter-dissolve-'));
    dirs.push(tmp);
    const profile = renderProfileFor('long');
    const imgRed = path.join(tmp, 'red.png');
    const imgBlue = path.join(tmp, 'blue.png');
    await execFileAsync(env.FFMPEG_PATH, ['-y', '-f', 'lavfi', '-i', 'color=c=0xdc2626:s=1920x1080:d=1', '-frames:v', '1', imgRed]);
    await execFileAsync(env.FFMPEG_PATH, ['-y', '-f', 'lavfi', '-i', 'color=c=0x2563eb:s=1920x1080:d=1', '-frames:v', '1', imgBlue]);

    const chapters: ChapterSegmentPlan[] = [
      {
        chapterIndex: 0,
        transitionIn: 'hard-cut',
        transitionOut: 'cross-dissolve',
        transitionDurationSec: 0.3,
        scenes: [{ sceneIndex: 0, imagePath: imgRed, frames: 60, move: 'hold' }],
      },
      {
        chapterIndex: 1,
        transitionIn: 'cross-dissolve',
        transitionOut: 'hard-cut',
        transitionDurationSec: 0.3,
        scenes: [{ sceneIndex: 1, imagePath: imgBlue, frames: 60, move: 'hold' }],
      },
    ];

    const chapterPaths = await renderChapterSegments({
      chapters,
      workDir: path.join(tmp, 'work'),
      profile,
    });
    expect(await probeFrameCount(chapterPaths[0])).toBeGreaterThan(60); // carries trailing dissolve overlap frames

    const audioPath = path.join(tmp, 'tone.m4a');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '4.0', '-c:a', 'aac', audioPath,
    ]);
    const finalPath = path.join(tmp, 'final.mp4');
    const joined = await joinAndMux({
      chapterPaths,
      chapters,
      profile,
      audioPath,
      workDir: path.join(tmp, 'work'),
      outputPath: finalPath,
    });

    expect(joined.frameCount).toBe(120);
    expect(await probeFrameCount(finalPath)).toBe(120);

    // Inspect midpoint of boundary dissolve (frame 64): must blend Red + Blue into purple (both R > 60 and B > 60, not black!)
    const { stdout: midBuf } = await execFileAsync(
      env.FFMPEG_PATH,
      ['-v', 'error', '-i', finalPath, '-vf', 'select=eq(n\\,64),crop=4:4:960:540', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      { encoding: 'buffer' as never },
    );
    const rgb = Buffer.from(midBuf as unknown as Uint8Array);
    expect(rgb[0]).toBeGreaterThan(60);
    expect(rgb[2]).toBeGreaterThan(60);
  }, 60_000);
});
