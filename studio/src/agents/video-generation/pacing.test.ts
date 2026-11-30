import { describe, expect, it } from 'vitest';
import { computeSceneTargetDurations } from './pacing';
import { ProductionPlanSchema, resolveSceneVisualKind } from './plan';
import { clampTransitionDuration, chapterSegmentSignature, allocateFrames } from './long-render';
import { renderProfileFor } from './render-profile';
import { estimateRunCost } from '../../run-pipeline/cost-estimate';
import { deriveContainsSyntheticMedia } from '../../run-pipeline/state-machine';

describe('Sprint 7 Task 1: variable beat-driven pacing', () => {
  it('allocates shorter durations to hook-fast than explanatory-hold / reveal-hold while summing exactly', () => {
    const durations = computeSceneTargetDurations({
      videoKind: 'short',
      totalDurationSec: 18.0,
      scenes: [
        { pacingIntent: 'hook-fast', wordCount: 6 },
        { pacingIntent: 'escalation', wordCount: 8 },
        { pacingIntent: 'standard', wordCount: 8 },
        { pacingIntent: 'explanatory-hold', wordCount: 10 },
        { pacingIntent: 'reveal-hold', wordCount: 10, minReadableSeconds: 3.5, isCritical: true },
      ],
    });

    expect(durations).toHaveLength(5);
    const sum = durations.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 18.0)).toBeLessThanOrEqual(1e-6);
    expect(durations[0]).toBeLessThan(durations[2]);
    expect(durations[3]).toBeGreaterThan(durations[0]);
    expect(durations[4]).toBeGreaterThanOrEqual(3.5 - 1e-6);
  });

  it('allocates long-form variable pacing respecting editorial card readability floors', () => {
    const durations = computeSceneTargetDurations({
      videoKind: 'long',
      totalDurationSec: 30.0,
      scenes: [
        { pacingIntent: 'hook-fast', wordCount: 7 },
        { pacingIntent: 'standard', wordCount: 12 },
        { pacingIntent: 'standard', wordCount: 12 },
        { pacingIntent: 'explanatory-hold', wordCount: 14 },
        { pacingIntent: 'reveal-hold', wordCount: 12, minReadableSeconds: 5.5, isCritical: true },
      ],
    });

    const sum = durations.reduce((a, b) => a + b, 0);
    expect(Math.abs(sum - 30.0)).toBeLessThanOrEqual(1e-6);
    expect(durations[0]).toBeGreaterThanOrEqual(1.8 - 1e-6);
    expect(durations[0]).toBeLessThan(durations[3]);
    expect(durations[4]).toBeGreaterThanOrEqual(5.5 - 1e-6);
  });

  it('scales proportionally when totalDurationSec is tighter than sum of floors', () => {
    const durations = computeSceneTargetDurations({
      videoKind: 'short',
      totalDurationSec: 3.0,
      scenes: [
        { pacingIntent: 'hook-fast', wordCount: 5 },
        { pacingIntent: 'standard', wordCount: 5 },
        { pacingIntent: 'reveal-hold', wordCount: 5 },
      ],
    });
    expect(Math.abs(durations.reduce((a, b) => a + b, 0) - 3.0)).toBeLessThanOrEqual(1e-6);
    expect(durations.every((d) => d > 0)).toBe(true);
  });
});

describe('Sprint 7 Task 1: hybrid visualKind guardrails, cost & synthetic disclosure', () => {
  it('never swaps critical scenes to stock-clip in hybrid mode unless explicitly overridden', () => {
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'stock-clip', isCritical: true })).toBe('ai-still');
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'editorial-card', isCritical: true })).toBe('editorial-card');
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'stock-clip', isCritical: false })).toBe('ai-still');
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'stock-clip', isCritical: false, allowStockBroll: true })).toBe('stock-clip');
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'stock-clip', isCritical: false, purpose: 'context' })).toBe('stock-clip');
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'stock-clip', isCritical: false, purpose: 'context', allowStockBroll: false })).toBe('ai-still');
    expect(resolveSceneVisualKind({ visualSource: 'hybrid', plannedKind: 'stock-clip', hasEditorialCard: true })).toBe('editorial-card');
  });

  it('validates hybrid ProductionPlan with shortScenes and chapterTransitions', () => {
    const parsed = ProductionPlanSchema.safeParse({
      visualSource: 'hybrid',
      stockFootageQuery: 'ocean waves',
      stockFootageQueries: ['ocean waves', 'stormy sky', 'lighthouse'],
      shortScenes: [
        { words: 'First hook line', pacingIntent: 'hook-fast', visualKind: 'ai-still', prompt: 'dramatic lighthouse' },
        { words: 'Middle beat', pacingIntent: 'standard', visualKind: 'stock-clip', stockQuery: 'stormy sky' },
        { words: 'Final reveal', pacingIntent: 'reveal-hold', visualKind: 'editorial-card', minReadableSeconds: 3.5 },
      ],
      chapterTransitions: ['hard-cut', 'dip-to-black'],
      captionStyle: 'phrase-grouped',
      audioLayer: 'tense',
      pacingNotes: 'Fast hook, slower reveal.',
      rationale: 'Hybrid mix.',
    });
    expect(parsed.success).toBe(true);
  });

  it('prices hybrid runs proportionally between stock-footage and ai-stills', () => {
    const ai = estimateRunCost({ videoKind: 'long', targetSeconds: 300, visualSource: 'ai-stills' });
    const hybrid = estimateRunCost({ videoKind: 'long', targetSeconds: 300, visualSource: 'hybrid', hybridStillFraction: 0.5 });
    const stock = estimateRunCost({ videoKind: 'long', targetSeconds: 300, visualSource: 'stock-footage' });

    expect(stock.breakdown.stillCount).toBe(0);
    expect(hybrid.breakdown.stillCount).toBeGreaterThan(0);
    expect(hybrid.breakdown.stillCount).toBeLessThan(ai.breakdown.stillCount);
    expect(hybrid.breakdown.stillsUsd).toBeLessThan(ai.breakdown.stillsUsd);
  });

  it('marks containsSyntheticMedia true for hybrid runs with AI stills', () => {
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'hybrid' } })).toBe(true);
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'hybrid' }, metadata: { visualSource: 'hybrid', aiVisualsStillCount: 3 } })).toBe(true);
    expect(deriveContainsSyntheticMedia({ plan: { visualSource: 'hybrid' }, metadata: { visualSource: 'hybrid', aiVisualsStillCount: 0 } })).toBe(false);
  });
});

describe('Sprint 7 Task 1: chapter transition clamping & signature', () => {
  it('clamps transition duration to <= 0.4s and <= 25% of scene length', () => {
    expect(clampTransitionDuration(0.25, 90, 30)).toBe(0.25);
    expect(clampTransitionDuration(1.5, 90, 30)).toBe(0.4);
    expect(clampTransitionDuration(0.3, 12, 30)).toBeCloseTo(0.1, 6);
  });

  it('invalidates chapterSegmentSignature when transitionIn or visualKind changes while preserving exact frame allocation', () => {
    const profile = renderProfileFor('long');
    const base = {
      chapterIndex: 1,
      transitionIn: 'hard-cut' as const,
      scenes: [
        { sceneIndex: 0, imagePath: '/tmp/a.png', imageSha256: 'abc', frames: 60, visualKind: 'ai-still' as const },
      ],
    };
    const withDip = { ...base, transitionIn: 'dip-to-black' as const };
    const withStock = {
      ...base,
      scenes: [{ ...base.scenes[0], visualKind: 'stock-clip' as const, stockClipPath: '/tmp/clip.mp4' }],
    };
    expect(chapterSegmentSignature(base, profile)).not.toBe(chapterSegmentSignature(withDip, profile));
    expect(chapterSegmentSignature(base, profile)).not.toBe(chapterSegmentSignature(withStock, profile));

    const frames = allocateFrames([1.5, 4.2, 10.0], 30);
    expect(frames.reduce((a, b) => a + b, 0)).toBe(Math.round(10.0 * 30));
  });
});
