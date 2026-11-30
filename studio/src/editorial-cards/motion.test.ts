import { describe, expect, it } from 'vitest';
import { buildMotionOverlayFilterGraph, planMotionCardTimeline } from './motion';
import type { EditorialCardSpec } from './types';

describe('editorial-cards/motion', () => {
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
    expect(plan.entranceSec).toBeGreaterThanOrEqual(0.12);
    expect(plan.entranceSec).toBeLessThanOrEqual(0.35);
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

  it('builds over-still FFmpeg filtergraph with backdrop dim, cubic slide y=, fade, and gte(t)', () => {
    const filter = buildMotionOverlayFilterGraph({
      baseLabel: 'base',
      chromeInputIndex: 1,
      stageInputStartIndex: 2,
      stageStartSecs: [0.35, 1.4, 2.5],
      entranceSec: 0.35,
      compositeMode: 'over-still',
      outLabel: 'outv',
      durationSec: 4.0,
    });
    expect(filter).toContain('eq=brightness=-0.10:saturation=0.85,vignette=PI/5[bg_dim]');
    expect(filter).toContain('fade=t=in:st=0:d=0.350:alpha=1[chrome_in]');
    expect(filter).toContain("y='if(lt(t,0.350),36*(1-pow(1-t/0.350,3)),0)'");
    expect(filter).toContain("enable='gte(t,1.400)'");
    expect(filter).toContain('[outv]');
  });

  it('paints solid backdrop in standalone mode to prevent duplicate card text ghosting during entrance slide', () => {
    const filter = buildMotionOverlayFilterGraph({
      baseLabel: 'base',
      chromeInputIndex: 1,
      stageInputStartIndex: 2,
      stageStartSecs: [0.35, 1.4],
      entranceSec: 0.35,
      compositeMode: 'standalone',
      outLabel: 'outv',
      durationSec: 3.0,
    });
    expect(filter).toContain('[base]drawbox=color=0x0E1117:t=fill[bg_solid]');
    expect(filter).toContain('[bg_solid][chrome_in]overlay=');
  });
});
