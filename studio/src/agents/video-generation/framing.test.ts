import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import {
  extractSceneFramingHint,
  isCriticalFramingScene,
  kenBurnsFilter,
  selectFramingMove,
} from './framing';
import { RENDER_PROFILES } from './render-profile';
import { buildKenBurnsVideo } from './index';

const execFileAsync = promisify(execFile);

describe('framing planner (Sprint 6 Task 9, R3)', () => {
  it('always returns hold for clue, reveal, overlay, hasExactText, and critical scenes', () => {
    expect(selectFramingMove(0, { role: 'clue' })).toBe('hold');
    expect(selectFramingMove(1, { role: 'reveal' })).toBe('hold');
    expect(selectFramingMove(2, { textMode: 'overlay' })).toBe('hold');
    expect(selectFramingMove(3, { hasExactText: true })).toBe('hold');
    expect(selectFramingMove(4, { critical: true })).toBe('hold');
    expect(isCriticalFramingScene({ purpose: 'clue' })).toBe(true);
    expect(isCriticalFramingScene({ purpose: 'illustration' })).toBe(false);
  });

  it('never repeats the same move consecutively on ordinary scenes', () => {
    let prev = selectFramingMove(0);
    for (let i = 1; i < 20; i += 1) {
      const next = selectFramingMove(i, undefined, prev);
      expect(next).not.toBe(prev);
      expect(next).not.toBe('hold');
      prev = next;
    }
  });

  it('extracts optional Task 7/8 framing hints defensively', () => {
    expect(extractSceneFramingHint(null)).toBeUndefined();
    expect(extractSceneFramingHint({ role: 'clue', textMode: 'overlay', exactText: '1412' })).toEqual({
      role: 'clue',
      purpose: undefined,
      textMode: 'overlay',
      hasExactText: true,
      critical: undefined,
    });
  });

  it('builds centered zoompan filters for Shorts and non-cropping scale/crop for hold', () => {
    const push = kenBurnsFilter({ move: 'push-in', frames: 90, profile: RENDER_PROFILES.short });
    expect(push).toContain("x='iw/2-(iw/zoom/2)'");
    expect(push).toContain("y='ih/2-(ih/zoom/2)'");
    expect(push).toContain('s=1080x1920');

    const hold = kenBurnsFilter({ move: 'hold', frames: 90, profile: RENDER_PROFILES.short });
    expect(hold).not.toContain('zoompan=');
    expect(hold).toContain('scale=1080:1920');
    expect(hold).toContain('crop=1080:1920');
  });

  it('real FFmpeg: hold preserves corner pixels & exact frames; Shorts push-in centers on center marker', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'framing-ffmpeg-'));
    try {
      const longPng = path.join(dir, 'long.png');
      const holdMp4 = path.join(dir, 'hold.mp4');
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-f', 'lavfi',
        '-i', 'color=c=black:s=1920x1080,drawbox=x=10:y=10:w=60:h=60:color=red:t=fill',
        '-frames:v', '1', longPng,
      ]);
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-loop', '1', '-i', longPng,
        '-vf', kenBurnsFilter({ move: 'hold', frames: 30, profile: RENDER_PROFILES.long }),
        '-frames:v', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', holdMp4,
      ]);
      const { stdout: nbHold } = await execFileAsync(env.FFPROBE_PATH, [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'default=noprint_wrappers=1:nokey=1', holdMp4,
      ]);
      expect(parseInt(nbHold.trim(), 10)).toBe(30);
      const { stdout: cornerHex } = await execFileAsync(env.FFMPEG_PATH, [
        '-v', 'error', '-i', holdMp4, '-vf', 'crop=2:2:24:24', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
      ], { encoding: 'buffer' as never });
      const rgbHold = Buffer.from(cornerHex as unknown as Uint8Array);
      expect(rgbHold[0]).toBeGreaterThan(200); // red corner preserved

      const shortPng = path.join(dir, 'short.png');
      const shortMp4 = path.join(dir, 'short.mp4');
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-f', 'lavfi',
        '-i', 'color=c=black:s=1080x1920,drawbox=x=440:y=860:w=200:h=200:color=green:t=fill',
        '-frames:v', '1', shortPng,
      ]);
      await buildKenBurnsVideo({
        stills: [{ imagePath: shortPng, durationSeconds: 1, move: 'push-in' }],
        outputPath: shortMp4,
      });
      const { stdout: nbShort } = await execFileAsync(env.FFPROBE_PATH, [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'default=noprint_wrappers=1:nokey=1', shortMp4,
      ]);
      expect(parseInt(nbShort.trim(), 10)).toBe(30);
      const { stdout: centerHex } = await execFileAsync(env.FFMPEG_PATH, [
        '-v', 'error', '-ss', '0.9', '-i', shortMp4, '-vf', 'crop=2:2:540:960', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
      ], { encoding: 'buffer' as never });
      const rgbCenter = Buffer.from(centerHex as unknown as Uint8Array);
      expect(rgbCenter[1]).toBeGreaterThan(100); // green center preserved (not zoomed to top-left 0,0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
