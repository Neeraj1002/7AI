import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import { renderProfileFor } from './render-profile';
import { renderChapterSegments, allocateFrames } from './long-render';
import { alignShortScenes } from './scene-alignment';
import { planMotionCardTimeline, renderMotionCardLayers } from '../../editorial-cards';

const execFileAsync = promisify(execFile);

describe('Sprint 7 Task 1: Shorts semantic alignment & real FFmpeg hybrid chapter render', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('aligns Short scenes to spoken transcript cues with fast-hook -> slower-payoff and falls back cleanly on empty transcript', () => {
    const words = [
      { text: 'First', startMs: 0, endMs: 400 },
      { text: 'hook', startMs: 400, endMs: 900 },
      { text: 'line.', startMs: 900, endMs: 1400 },
      { text: 'Then', startMs: 1600, endMs: 2100 },
      { text: 'evidence', startMs: 2100, endMs: 2800 },
      { text: 'arrives.', startMs: 2800, endMs: 3600 },
      { text: 'Finally', startMs: 3800, endMs: 4400 },
      { text: 'the', startMs: 4400, endMs: 4700 },
      { text: 'reveal', startMs: 4700, endMs: 5600 },
      { text: 'lands.', startMs: 5600, endMs: 7000 },
    ];
    const aligned = alignShortScenes({
      scenes: [
        { words: 'First hook line', pacingIntent: 'hook-fast' },
        { words: 'Then evidence arrives', pacingIntent: 'standard' },
        { words: 'Finally the reveal', pacingIntent: 'reveal-hold', minReadableSeconds: 2.5, isCritical: true },
      ],
      totalDurationSec: 8.0,
      words,
    });

    expect(aligned).toHaveLength(3);
    expect(aligned[0].startSec).toBe(0);
    expect(aligned[0].matchKind).toBe('exact');
    expect(aligned[1].startSec).toBeCloseTo(1.6, 2);
    expect(aligned[2].startSec).toBeCloseTo(3.8, 2);
    expect(aligned[2].endSec).toBe(8.0);
    // Hook is shorter than reveal payoff
    expect(aligned[0].endSec - aligned[0].startSec).toBeLessThan(aligned[2].endSec - aligned[2].startSec);

    const fallback = alignShortScenes({
      scenes: [
        { words: 'Hook beat', pacingIntent: 'hook-fast' },
        { words: 'Payoff beat', pacingIntent: 'reveal-hold' },
      ],
      totalDurationSec: 6.0,
      words: [],
    });
    expect(fallback).toHaveLength(2);
    expect(fallback[0].startSec).toBe(0);
    expect(fallback[1].endSec).toBe(6.0);
    expect(fallback.every((s) => s.matchKind === 'fallback')).toBe(true);
  });

  it('renders a 3-scene hybrid chapter (stock MP4 + AI still + editorial card hold + dip-to-black) with exact frame count via FFmpeg', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 's7-t1-hybrid-'));
    dirs.push(tmp);
    const profile = renderProfileFor('long');

    const stockClipPath = path.join(tmp, 'stock.mp4');
    const stillImgPath = path.join(tmp, 'still.png');
    const cardImgPath = path.join(tmp, 'card.png');

    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=navy:s=1280x720:r=24:d=2.5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', stockClipPath,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=darkred:s=1920x1080:d=1',
      '-frames:v', '1', stillImgPath,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=darkgreen:s=1920x1080:d=1',
      '-frames:v', '1', cardImgPath,
    ]);

    const frames = allocateFrames([1.5, 3.5, 6.0], profile.fps);
    const expectedTotalFrames = frames.reduce((a, b) => a + b, 0);

    const chapterPaths = await renderChapterSegments({
      workDir: path.join(tmp, 'work'),
      profile,
      chapters: [
        {
          chapterIndex: 0,
          transitionIn: 'dip-to-black',
          transitionOut: 'dip-to-black',
          transitionDurationSec: 0.2,
          scenes: [
            { sceneIndex: 0, imagePath: stillImgPath, frames: frames[0], visualKind: 'stock-clip', stockClipPath },
            { sceneIndex: 1, imagePath: stillImgPath, frames: frames[1], visualKind: 'ai-still', move: 'push-in' },
            { sceneIndex: 2, imagePath: cardImgPath, frames: frames[2], visualKind: 'editorial-card', move: 'hold' },
          ],
        },
      ],
    });

    expect(chapterPaths).toHaveLength(1);
    const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-count_frames',
      '-show_entries', 'stream=width,height,r_frame_rate,pix_fmt,nb_read_frames',
      '-of', 'json',
      chapterPaths[0],
    ]);
    const parsed = JSON.parse(stdout) as { streams: Array<{ width: number; height: number; r_frame_rate: string; pix_fmt: string; nb_read_frames: string }> };
    const stream = parsed.streams[0];
    expect(stream.width).toBe(1920);
    expect(stream.height).toBe(1080);
    expect(stream.r_frame_rate).toBe('30/1');
    expect(stream.pix_fmt).toBe('yuv420p');
    expect(Number(stream.nb_read_frames)).toBe(expectedTotalFrames);
  }, 60_000);

  it('renders a 3.0s (90 frames) over-still motion stat-chart with distinct pixels at frames 5, 45, and 80', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-overstill-motion-'));
    dirs.push(tmp);

    const profile = renderProfileFor('long');
    const stillImgPath = path.join(tmp, 'still.png');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x1e3a5f:s=1920x1080:d=0.1',
      '-frames:v', '1', stillImgPath,
    ]);

    const card = {
      kind: 'stat-chart' as const,
      title: 'Production Breakdown',
      unit: 'scenes',
      compositeMode: 'over-still' as const,
      items: [
        { label: 'AI Stills', value: 8, displayValue: '8' },
        { label: 'Motion Cards', value: 4, displayValue: '4', highlight: true },
        { label: 'B-Roll', value: 2, displayValue: '2' },
      ],
    };

    const layers = await renderMotionCardLayers({
      card,
      format: 'long',
      compositeMode: 'over-still',
      cacheDir: path.join(tmp, 'cards'),
    });
    const timeline = planMotionCardTimeline({ card, durationSec: 3.0 });

    const chapterPaths = await renderChapterSegments({
      workDir: path.join(tmp, 'work'),
      profile,
      chapters: [
        {
          chapterIndex: 0,
          scenes: [
            {
              sceneIndex: 0,
              imagePath: stillImgPath,
              frames: 90,
              visualKind: 'editorial-card',
              move: 'subtle-drift',
              motionLayers: { layers, timeline },
            },
          ],
        },
      ],
    });

    expect(chapterPaths).toHaveLength(1);
    const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
      '-v', 'error', '-select_streams', 'v:0', '-count_frames',
      '-show_entries', 'stream=nb_read_frames', '-of', 'default=noprint_wrappers=1:nokey=1',
      chapterPaths[0],
    ]);
    expect(parseInt(stdout.trim(), 10)).toBe(90);

    const sampleFrame = async (frameIndex: number) => {
      const { stdout: buf } = await execFileAsync(
        env.FFMPEG_PATH,
        ['-v', 'error', '-i', chapterPaths[0], '-vf', `select=eq(n\\,${frameIndex})`, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { encoding: 'buffer' as never, maxBuffer: 16 * 1024 * 1024 },
      );
      return Buffer.from(buf as unknown as Uint8Array);
    };

    const [f5, f45, f80] = await Promise.all([sampleFrame(5), sampleFrame(45), sampleFrame(80)]);
    expect(f5.equals(f45)).toBe(false);
    expect(f45.equals(f80)).toBe(false);
    expect(f5.equals(f80)).toBe(false);
  }, 60_000);

  it('renders progressive accent wipe and animated place-date-lower-third over moving stock-clip with exact frames', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-stock-lowerthird-'));
    dirs.push(tmp);
    const profile = renderProfileFor('long');
    const stockClipPath = path.join(tmp, 'stock-moving.mp4');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24:d=3.0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', stockClipPath,
    ]);

    const lowerCard = { kind: 'place-date-lower-third' as const, place: 'North Pier', date: '1924' };
    const layers = await renderMotionCardLayers({
      card: lowerCard,
      format: 'long',
      compositeMode: 'over-still',
      cacheDir: path.join(tmp, 'cards'),
    });
    const timeline = planMotionCardTimeline({ card: lowerCard, durationSec: 2.5 });
    expect(layers.accentPath).toBeTruthy();
    expect(layers.stagePaths).toHaveLength(1);

    const chapterPaths = await renderChapterSegments({
      workDir: path.join(tmp, 'work'),
      profile,
      chapters: [
        {
          chapterIndex: 0,
          scenes: [
            {
              sceneIndex: 0,
              imagePath: stockClipPath,
              frames: 75,
              visualKind: 'stock-clip',
              stockClipPath,
              harmonizeEditorial: true,
              motionLayers: { layers, timeline },
            },
          ],
        },
      ],
    });
    expect(chapterPaths).toHaveLength(1);
    const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
      '-v', 'error', '-select_streams', 'v:0', '-count_frames',
      '-show_entries', 'stream=nb_read_frames', '-of', 'default=noprint_wrappers=1:nokey=1',
      chapterPaths[0],
    ]);
    expect(parseInt(stdout.trim(), 10)).toBe(75);
  }, 45_000);
});
