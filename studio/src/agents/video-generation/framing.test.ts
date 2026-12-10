import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import {
  buildSceneFramingHint,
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

  it('builds clamped zoompan expressions for extreme corner focalBox values without out-of-bounds crop', async () => {
    const topLeft = kenBurnsFilter({
      move: 'push-in',
      frames: 60,
      profile: RENDER_PROFILES.long,
      focalBox: { x0: 0.02, y0: 0.02, x1: 0.08, y1: 0.08 },
    });
    expect(topLeft).toContain("x='max(0,min(iw-iw/zoom,iw*0.0500-(iw/zoom/2)))'");
    expect(topLeft).toContain("y='max(0,min(ih-ih/zoom,ih*0.0500-(ih/zoom/2)))'");

    const bottomRight = kenBurnsFilter({
      move: 'pull-out',
      frames: 60,
      profile: RENDER_PROFILES.short,
      focalBox: { x0: 0.92, y0: 0.92, x1: 0.98, y1: 0.98 },
    });
    expect(bottomRight).toContain("x='max(0,min(iw-iw/zoom,iw*0.9500-(iw/zoom/2)))'");
    expect(bottomRight).toContain("y='max(0,min(ih-ih/zoom,ih*0.9500-(ih/zoom/2)))'");

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'focalbox-ffmpeg-'));
    try {
      const srcPng = path.join(dir, 'corner.png');
      const outMp4 = path.join(dir, 'corner.mp4');
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-f', 'lavfi',
        '-i', 'color=c=navy:s=1920x1080,drawbox=x=1750:y=950:w=140:h=100:color=yellow:t=fill',
        '-frames:v', '1', srcPng,
      ]);
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-loop', '1', '-i', srcPng,
        '-vf', kenBurnsFilter({
          move: 'push-in',
          frames: 30,
          profile: RENDER_PROFILES.long,
          focalBox: { x0: 0.92, y0: 0.92, x1: 0.98, y1: 0.98 },
        }),
        '-frames:v', '30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outMp4,
      ]);
      const { stdout: nb } = await execFileAsync(env.FFPROBE_PATH, [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'default=noprint_wrappers=1:nokey=1', outMp4,
      ]);
      expect(parseInt(nb.trim(), 10)).toBe(30);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('supports subtle-drift, reveal-punch with disclosureOffsetMs, and prevents consecutive identical moves', () => {
    const drift = kenBurnsFilter({ move: 'subtle-drift', frames: 90, profile: RENDER_PROFILES.long });
    expect(drift).toContain('zoompan=');
    expect(drift).toContain('format=rgb24,scale=5760:3240');
    expect(drift).toContain('1.05+0.07*(on/90)');
    expect(drift).toContain('max(0,min(iw-iw/zoom');

    const punch = kenBurnsFilter({
      move: 'reveal-punch',
      frames: 90,
      profile: RENDER_PROFILES.long,
      disclosureOffsetMs: 1200,
    });
    expect(punch).toContain('1.02+0.10*');
    expect(punch).toContain('(on-36)');

    expect(selectFramingMove(0, { role: 'reveal', disclosureOffsetMs: 1200 })).toBe('reveal-punch');
    expect(selectFramingMove(0, { role: 'clue' })).toBe('hold');
    expect(selectFramingMove(0, { textMode: 'overlay' })).toBe('hold');

    const moves = [0, 1, 2, 3, 4, 5].reduce<ReturnType<typeof selectFramingMove>[]>((acc, idx) => {
      const prev = acc[acc.length - 1];
      acc.push(selectFramingMove(idx, { role: 'illustration' }, prev));
      return acc;
    }, []);
    for (let i = 1; i < moves.length; i += 1) {
      expect(moves[i]).not.toBe(moves[i - 1]);
    }
  });

  it('forwards sceneRequirements editorialRole & disclosureOffsetMs via buildSceneFramingHint so reveal-punch fires', () => {
    const revealHint = buildSceneFramingHint({
      sceneMeaning: { purpose: 'illustration' },
      sceneRequirement: { editorialRole: 'reveal', textMode: 'none', disclosureOffsetMs: 1400 },
    });
    expect(revealHint?.role).toBe('reveal');
    expect(revealHint?.disclosureOffsetMs).toBe(1400);
    expect(selectFramingMove(2, revealHint)).toBe('reveal-punch');

    const overStillHint = buildSceneFramingHint({
      sceneMeaning: { purpose: 'explanation' },
      editorialCard: { kind: 'stat-chart', compositeMode: 'over-still' },
    });
    expect(selectFramingMove(0, overStillHint)).not.toBe('hold');

    const standaloneHint = buildSceneFramingHint({
      sceneMeaning: { purpose: 'explanation' },
      editorialCard: { kind: 'stat-chart', compositeMode: 'standalone' },
    });
    expect(selectFramingMove(0, standaloneHint)).toBe('hold');
  });

  it('produces 15/15 unique subpixel frames from frame 0->1 onward with zero frozen cosine ramp', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'subpixel-kenburns-'));
    try {
      const texPng = path.join(dir, 'tex.png');
      const outMp4 = path.join(dir, 'out.mp4');
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=1:d=1', '-frames:v', '1', texPng,
      ]);
      const filter = kenBurnsFilter({ move: 'push-in', frames: 15, profile: RENDER_PROFILES.long });
      expect(filter).toContain('format=rgb24');
      expect(filter).toContain('0.35*(on/15)');
      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-loop', '1', '-i', texPng, '-vf', filter, '-frames:v', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', outMp4,
      ]);
      const { stdout } = await execFileAsync(env.FFMPEG_PATH, [
        '-v', 'error', '-i', outMp4, '-f', 'framehash', '-',
      ]);
      const hashes = stdout
        .split('\n')
        .filter((l) => l.trim() && !l.startsWith('#'))
        .map((l) => l.split(',').pop()?.trim());
      expect(hashes).toHaveLength(15);
      // Every single frame is unique (zero frozen frame 0->1 ramp or mod-2 YUV stall)
      expect(new Set(hashes).size).toBe(15);
      expect(hashes[0]).not.toBe(hashes[1]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
