import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../config/env';
import { renderChapterSegments } from '../agents/video-generation/long-render';
import { renderProfileFor } from '../agents/video-generation/render-profile';
import { assessOpeningPromiseAlignment, selectDiversePackagingHypotheses } from '../packaging/hypotheses';
import {
  LayoutValidationError,
  planMotionCardTimeline,
  renderMapRouteCard,
  renderMotionCardLayers,
  resolveCardLayerTimings,
  validateMapWaypoints,
} from './index';

const execFileAsync = promisify(execFile);

describe('Sprint 7 Task 4: animated editorial-cards, map-route & packaging hypotheses', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  it('aligns progressive card layers to whisper-1 words and clamps monotonically', () => {
    const timings = resolveCardLayerTimings({
      items: ['1910: Charter', '1929: Crash', '1935: Recovery', '1950: Expansion'],
      startSec: 0,
      endSec: 4,
      words: [
        { text: 'Charter', startMs: 200, endMs: 500 },
        { text: 'Crash', startMs: 1200, endMs: 1600 },
        { text: 'Recovery', startMs: 2300, endMs: 2700 },
        { text: 'Expansion', startMs: 3200, endMs: 3600 },
      ],
    });
    expect(timings).toHaveLength(4);
    expect(timings[0].startSec).toBe(0);
    expect(timings[3].endSec).toBe(4);
    for (let i = 1; i < timings.length; i += 1) {
      expect(timings[i].startSec).toBeGreaterThan(timings[i - 1].startSec);
    }
  });

  it('validates map-route coordinates loudly and renders deterministic offline PNGs', async () => {
    expect(() => validateMapWaypoints([])).toThrow(LayoutValidationError);
    expect(() => validateMapWaypoints([{ label: 'Bad', lat: 95, lon: 0 }])).toThrow(LayoutValidationError);
    expect(() => validateMapWaypoints([{ label: 'Bad', lat: 0, lon: 185 }])).toThrow(LayoutValidationError);

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-map-'));
    dirs.push(dir);
    const out1 = path.join(dir, 'map1.png');
    const out2 = path.join(dir, 'map2.png');
    const waypoints = [
      { label: 'Lisbon', lat: 38.72, lon: -9.14 },
      { label: 'Cape Town', lat: -33.92, lon: 18.42 },
    ];
    await renderMapRouteCard({ title: 'Sea Route', waypoints, width: 1280, height: 720, outputPath: out1 });
    await renderMapRouteCard({ title: 'Sea Route', waypoints, width: 1280, height: 720, outputPath: out2 });
    const [b1, b2] = await Promise.all([fs.readFile(out1), fs.readFile(out2)]);
    expect(b1.equals(b2)).toBe(true);
    expect(b1.length).toBeGreaterThan(1000);
  });

  it('renders progressive 4-node timeline via FFmpeg at exact frame count with visible progression', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-anim-'));
    dirs.push(dir);
    const baseImg = path.join(dir, 'base.png');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x111827:s=1920x1080:d=0.1', '-frames:v', '1', baseImg,
    ]);

    const timelineCard = {
      kind: 'timeline' as const,
      title: 'Milestones',
      items: [
        { marker: '1910', label: 'Charter' },
        { marker: '1929', label: 'Crash' },
        { marker: '1935', label: 'Recovery' },
        { marker: '1950', label: 'Expansion' },
      ],
    };
    const layers = await renderMotionCardLayers({
      card: timelineCard,
      format: 'long',
      cacheDir: path.join(dir, 'cache'),
    });
    const timeline = planMotionCardTimeline({ card: timelineCard, durationSec: 4 });
    expect(layers.stagePaths).toHaveLength(4);
    expect(timeline.stageStartSecs).toHaveLength(4);

    const profile = renderProfileFor('long');
    const chapterPaths = await renderChapterSegments({
      chapters: [
        {
          chapterIndex: 0,
          scenes: [
            {
              sceneIndex: 0,
              imagePath: baseImg,
              frames: 120,
              visualKind: 'editorial-card',
              motionLayers: { layers, timeline },
            },
          ],
        },
      ],
      workDir: path.join(dir, 'segments'),
      profile,
    });
    expect(chapterPaths).toHaveLength(1);

    const { stdout: nbFrames } = await execFileAsync(env.FFPROBE_PATH, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'default=noprint_wrappers=1:nokey=1', chapterPaths[0],
    ]);
    expect(parseInt(nbFrames.trim(), 10)).toBe(120);

    // Sample frame at t=0.5s (stage 0) vs t=3.5s (stage 3) and prove bytes differ.
    const fEarly = path.join(dir, 'early.png');
    const fLate = path.join(dir, 'late.png');
    await execFileAsync(env.FFMPEG_PATH, ['-y', '-ss', '0.5', '-i', chapterPaths[0], '-frames:v', '1', fEarly]);
    await execFileAsync(env.FFMPEG_PATH, ['-y', '-ss', '3.5', '-i', chapterPaths[0], '-frames:v', '1', fLate]);
    const [bEarly, bLate] = await Promise.all([fs.readFile(fEarly), fs.readFile(fLate)]);
    expect(bEarly.equals(bLate)).toBe(false);
  }, 30_000);

  it('maximizes curiosity device diversity and detects opening-promise misalignment', () => {
    const picked = selectDiversePackagingHypotheses(
      [
        { id: 'c1', device: 'mystery', score: 9 },
        { id: 'c2', device: 'mystery', score: 8 },
        { id: 'c3', device: 'stake', score: 7 },
        { id: 'c4', device: 'scale', score: 6 },
      ],
      3,
    );
    expect(picked.map((p) => p.id)).toEqual(['c1', 'c3', 'c4']);

    const ok = assessOpeningPromiseAlignment({
      title: 'Why Mechanical Clocks Kept Winning',
      scriptText: 'Mechanical clocks changed how sailors measured longitude at sea.',
      videoKind: 'long',
    });
    expect(ok.aligned).toBe(true);

    const bad = assessOpeningPromiseAlignment({
      title: 'Hidden Submarine Treasures',
      scriptText: 'Mechanical clocks changed how sailors measured longitude at sea.',
      videoKind: 'long',
    });
    expect(bad.aligned).toBe(false);
    expect(bad.mismatchNote).toContain('Hidden Submarine Treasures');
  });
});
