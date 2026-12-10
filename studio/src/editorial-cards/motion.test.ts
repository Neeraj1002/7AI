import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../config/env';
import {
  buildMotionCardSceneSpec,
  buildMotionOverlayFilterGraph,
  planMotionCardTimeline,
} from './motion';
import { renderMotionCardLayers } from './render';
import type { EditorialCardSpec } from './types';

const execFileAsync = promisify(execFile);

describe('editorial-cards/motion', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  const chartCard: EditorialCardSpec = {
    kind: 'stat-chart',
    title: 'Output Share',
    compositeMode: 'over-still',
    items: [
      { label: 'Alpha', value: 40, displayValue: '40%' },
      { label: 'Beta', value: 65, displayValue: '65%', highlight: true },
      { label: 'Gamma', value: 25, displayValue: '25%' },
    ],
  };

  it('produces strictly monotonic stageStartSecs with >= 0.50s hold buffer even on 1.2s short scene', () => {
    const plan = planMotionCardTimeline({
      card: chartCard,
      durationSec: 1.2,
    });
    expect(plan.entranceSec).toBeGreaterThanOrEqual(0.14);
    expect(plan.entranceSec).toBeLessThanOrEqual(0.42);
    expect(plan.stageStartSecs).toHaveLength(3);
    for (let i = 1; i < plan.stageStartSecs.length; i += 1) {
      expect(plan.stageStartSecs[i]).toBeGreaterThan(plan.stageStartSecs[i - 1]);
    }
    expect(plan.stageStartSecs[plan.stageStartSecs.length - 1]).toBeLessThanOrEqual(1.2 - 0.50 + 1e-6);
  });

  it('clamps ultra-short < 1.0s scenes without dividing by zero or inverting bounds', () => {
    const plan = planMotionCardTimeline({
      card: chartCard,
      durationSec: 0.7,
    });
    expect(plan.entranceSec).toBeGreaterThan(0);
    expect(plan.entranceSec).toBeLessThanOrEqual(0.25);
    expect(plan.stageStartSecs).toHaveLength(3);
    for (let i = 1; i < plan.stageStartSecs.length; i += 1) {
      expect(plan.stageStartSecs[i]).toBeGreaterThan(plan.stageStartSecs[i - 1]);
    }
    expect(plan.stageStartSecs[plan.stageStartSecs.length - 1]).toBeLessThan(0.7);
  });

  it('aligns stages to whisper-1 word timestamps when provided', () => {
    const plan = planMotionCardTimeline({
      card: chartCard,
      durationSec: 5.0,
      sceneStartSec: 10.0,
      wordTimestamps: [
        { text: 'Alpha', startMs: 10300, endMs: 10600 },
        { text: 'Beta', startMs: 11800, endMs: 12100 },
        { text: 'Gamma', startMs: 13400, endMs: 13700 },
      ],
    });
    expect(plan.stageStartSecs[1]).toBeCloseTo(1.8, 2);
    expect(plan.stageStartSecs[2]).toBeCloseTo(3.4, 2);
  });

  it('builds vector wiperight filtergraph for stat-chart over-still with backdrop dim, accent rule wipe, callout pop, and cubic chrome float', () => {
    const filter = buildMotionOverlayFilterGraph({
      baseLabel: 'base',
      chromeInputIndex: 1,
      accentInputIndex: 2,
      calloutInputIndex: 3,
      stageInputStartIndex: 4,
      stageStartSecs: [0.35, 1.4, 2.5],
      entranceSec: 0.35,
      accentWipeSec: 0.32,
      calloutStartSec: 1.55,
      compositeMode: 'over-still',
      cardKind: 'stat-chart',
      outLabel: 'outv',
      durationSec: 4.0,
    });
    expect(filter).toContain('[base]eq=brightness=-0.10:saturation=0.85,vignette=PI/5[bg_dim]');
    expect(filter).toContain('fade=t=in:st=0:d=0.350:alpha=1[chrome_in]');
    expect(filter).toContain("y='if(lt(t,0.350),110*pow(1-t/0.350,3),0)'");
    expect(filter).toContain('xfade=transition=wiperight');
    expect(filter).toContain('[acc_wiped]');
    expect(filter).toContain('[callout_in]');
    expect(filter).toContain('[outv]');
  });

  it('paints resolved palette backdrop in standalone mode, opposes split panels, and applies postFadeFilter AFTER overlays', () => {
    const filter = buildMotionOverlayFilterGraph({
      baseLabel: 'base',
      chromeInputIndex: 1,
      accentInputIndex: 2,
      stageInputStartIndex: 3,
      stageStartSecs: [0.35, 1.4],
      entranceSec: 0.35,
      compositeMode: 'standalone',
      cardKind: 'split-compare',
      format: 'long',
      paletteBg: '#102030',
      postFadeFilter: 'fade=t=in:st=0:d=0.300',
      outLabel: 'outv',
      durationSec: 3.0,
    });
    expect(filter).toContain('[base]drawbox=color=0x102030:t=fill[bg_solid]');
    expect(filter).toContain('[bg_solid][chrome_in]overlay=');
    expect(filter).toContain('xfade=transition=wipedown');
    expect(filter).toContain('-140*pow');
    expect(filter).toContain('140*pow');
    expect(filter).toMatch(/\[pre_post_fade\]fade=t=in:st=0:d=0\.300\[outv\]$/);
  });

  it('builds FFmpeg-executable vector wipe & slide graphs and executes postFadeFilter after standalone drawbox', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-motion-ffmpeg-'));
    dirs.push(tmp);

    // 1. Standalone chapter-slate with chapter fade-in (proves drawbox never overwrites postFadeFilter)
    const slateCard: EditorialCardSpec = {
      kind: 'chapter-slate',
      chapterNumber: 1,
      title: 'Signal Zero',
      subtitle: 'Measured over forty frames',
    };
    const slateLayers = await renderMotionCardLayers({ card: slateCard, format: 'long', cacheDir: tmp });
    const slateTimeline = planMotionCardTimeline({ card: slateCard, durationSec: 2.0 });
    const slateSpec = buildMotionCardSceneSpec({
      layers: slateLayers,
      timeline: slateTimeline,
      baseLabel: '0:v',
      startInputIndex: 1,
      fps: 30,
      durationSec: 2.0,
      postFadeFilter: 'fade=t=in:st=0:d=0.350',
      outLabel: 'outv',
    });
    const slateMp4 = path.join(tmp, 'slate.mp4');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x111827:s=1920x1080:r=30:d=2.0',
      ...slateSpec.inputArgs,
      '-filter_complex', slateSpec.filterGraph,
      '-map', '[outv]',
      '-frames:v', '60', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', slateMp4,
    ]);

    const readFrameCenterBrightness = async (mp4Path: string, n: number) => {
      const { stdout } = await execFileAsync(
        env.FFMPEG_PATH,
        ['-v', 'error', '-i', mp4Path, '-vf', `select=eq(n\\,${n}),crop=120:120:900:480`, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { encoding: 'buffer' as never, maxBuffer: 4 * 1024 * 1024 },
      );
      const buf = Buffer.from(stdout as unknown as Uint8Array);
      let sum = 0;
      for (let i = 0; i < buf.length; i += 1) sum += buf[i];
      return sum / buf.length;
    };
    // Frame 0 is nearly black due to fade=t=in applied after drawbox; Frame 24 has bright slate typography
    expect(await readFrameCenterBrightness(slateMp4, 0)).toBeLessThan(8);
    expect(await readFrameCenterBrightness(slateMp4, 24)).toBeGreaterThan(20);

    // 2. Place-date-lower-third over moving colored backdrop proves background remains vivid (not opaque) and pill animates
    const lowerCard: EditorialCardSpec = { kind: 'place-date-lower-third', place: 'Hamburg Quay', date: '1938' };
    const lowerLayers = await renderMotionCardLayers({ card: lowerCard, format: 'long', cacheDir: tmp });
    const lowerTimeline = planMotionCardTimeline({ card: lowerCard, durationSec: 2.5 });
    const lowerSpec = buildMotionCardSceneSpec({
      layers: lowerLayers,
      timeline: lowerTimeline,
      baseLabel: '0:v',
      startInputIndex: 1,
      fps: 30,
      durationSec: 2.5,
      outLabel: 'outv',
    });
    const lowerMp4 = path.join(tmp, 'lower.mp4');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=2.5',
      ...lowerSpec.inputArgs,
      '-filter_complex', lowerSpec.filterGraph,
      '-map', '[outv]',
      '-frames:v', '75', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', lowerMp4,
    ]);
    const readFrameHash = async (n: number) => {
      const { stdout } = await execFileAsync(env.FFMPEG_PATH, [
        '-v', 'error', '-i', lowerMp4, '-vf', `select=eq(n\\,${n})`, '-vframes', '1', '-f', 'framehash', '-',
      ]);
      return stdout.trim().split('\n').pop() ?? '';
    };
    const [h0, h8, h30, h72] = await Promise.all([readFrameHash(0), readFrameHash(8), readFrameHash(30), readFrameHash(72)]);
    expect(new Set([h0, h8, h30, h72]).size).toBe(4);
  }, 45_000);
});
