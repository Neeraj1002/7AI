import { describe, it, expect } from 'vitest';
import { estimateRunCost, suggestMaxUsd, longFormStillCount } from './cost-estimate';
import { resolveAiVisualsPurpose, resolveImagePricing, resolvePlanningStillUsd } from '../ai-visuals/registry';
import { MAX_HERO_STILLS_LONG, MAX_HERO_STILLS_SHORT } from '../ai-visuals/sizes';

describe('suggestMaxUsd', () => {
  it('is the retry allowance (2 x the estimate, decision D1) rounded up to the next fifty cents', () => {
    expect(suggestMaxUsd(2.0)).toBe(4);
    expect(suggestMaxUsd(2.1)).toBe(4.5);
    expect(suggestMaxUsd(0.5)).toBe(1);
    expect(suggestMaxUsd(0.24)).toBe(0.5);
    expect(suggestMaxUsd(1.0)).toBe(2);
  });
});

describe('longFormStillCount', () => {
  it('is ceil(seconds / secondsPerStill) clamped to 12..200', () => {
    expect(longFormStillCount(600, 5)).toBe(120);
    expect(longFormStillCount(120, 5)).toBe(24);
    expect(longFormStillCount(120, 10)).toBe(12);
    expect(longFormStillCount(900, 1)).toBe(200);
  });
});

describe('estimateRunCost (long)', () => {
  it('prices stills through resolveImagePricing and lands near the calibrated 10-minute figure', () => {
    const e = estimateRunCost({ videoKind: 'long', targetSeconds: 600 });
    const pricing = resolveImagePricing(resolveAiVisualsPurpose('still-generation').model);
    expect(e.breakdown.stillCount).toBe(120);
    // stillsUsd is reported rounded to 4 dp, so compare against the same rounding.
    expect(e.breakdown.stillsUsd).toBe(
      Math.round(
        120 *
          resolvePlanningStillUsd(pricing, {
            landscape: true,
            continuityEditFraction: 0.25,
            heroFraction: MAX_HERO_STILLS_LONG / 120,
          }) *
          10_000,
      ) / 10_000,
    );
    expect(e.estimateUsd).toBeGreaterThan(2.0);
    expect(e.estimateUsd).toBeLessThan(2.9);
    expect(e.suggestedMaxUsd).toBeGreaterThanOrEqual(e.estimateUsd * 2);
  });
  it('deducts $0 editorialCardCount before applying hybrid visualSource fraction', () => {
    const full = estimateRunCost({ videoKind: 'long', targetSeconds: 600, visualSource: 'hybrid' });
    const withCards = estimateRunCost({ videoKind: 'long', targetSeconds: 600, visualSource: 'hybrid', editorialCardCount: 20 });
    expect(full.breakdown.stillCount).toBe(60);
    expect(withCards.breakdown.stillCount).toBe(50);
    expect(withCards.breakdown.stillsUsd).toBeLessThan(full.breakdown.stillsUsd);
  });
  it('states a range that includes retries: one clean attempt up to twice that (R8.1)', () => {
    const e = estimateRunCost({ videoKind: 'long', targetSeconds: 120, secondsPerStill: 5 });
    expect(e.rangeUsd).toEqual({ minUsd: e.estimateUsd, maxUsd: e.retryAllowanceUsd });
    expect(e.retryAllowanceUsd).toBeCloseTo(e.estimateUsd * 2, 3);
    expect(e.suggestedMaxUsd).toBeGreaterThanOrEqual(e.retryAllowanceUsd);
  });
  it('worst case pays script generation and review once while video work can repeat', () => {
    const e = estimateRunCost({ videoKind: 'long', targetSeconds: 600 });
    const rest = e.estimateUsd - e.breakdown.stillsUsd - e.breakdown.packagingUsd - e.breakdown.scriptWorkUsd;
    expect(e.worstCaseUsd).toBeCloseTo(e.breakdown.stillsUsd + e.breakdown.packagingUsd + e.breakdown.scriptWorkUsd + rest * 3, 3);
  });
  it('packaging is part of the estimate of a long video (Sprint 6 Task 1 decision 4) and a Short pays only for its opening', () => {
    const long = estimateRunCost({ videoKind: 'long', targetSeconds: 600 });
    // Three thumbnail pictures at the stills' price plus the brief, the concepts and the cold reader.
    expect(long.breakdown.packagingUsd).toBeGreaterThan(0.03);
    expect(long.breakdown.packagingUsd).toBeLessThan(0.2);
    // A Short pays only for its opening: the brief and one cold-reader read.
    const short = estimateRunCost({ videoKind: 'short', targetSeconds: 45 }).breakdown.packagingUsd;
    expect(short).toBeGreaterThan(0.005);
    expect(short).toBeLessThan(0.03);
  });
  it('grows with length and with a shorter secondsPerStill', () => {
    const two = estimateRunCost({ videoKind: 'long', targetSeconds: 120 }).estimateUsd;
    const ten = estimateRunCost({ videoKind: 'long', targetSeconds: 600 }).estimateUsd;
    const denser = estimateRunCost({ videoKind: 'long', targetSeconds: 600, secondsPerStill: 2.5 }).estimateUsd;
    expect(two).toBeLessThan(ten);
    expect(ten).toBeLessThan(denser);
  });
});

describe('estimateRunCost (short)', () => {
  it('is far below a long video', () => {
    expect(estimateRunCost({ videoKind: 'short', targetSeconds: 45 }).estimateUsd).toBeLessThan(0.5);
  });

  it('caps hero medium-quality uplift to MAX_HERO_STILLS_SHORT for Short runs', () => {
    const e = estimateRunCost({ videoKind: 'short', targetSeconds: 45 });
    const pricing = resolveImagePricing(resolveAiVisualsPurpose('still-generation').model);
    const lowOnly = e.breakdown.stillCount * resolvePlanningStillUsd(pricing, { landscape: false });
    const heroFraction = Math.min(e.breakdown.stillCount, MAX_HERO_STILLS_SHORT) / e.breakdown.stillCount;
    const withHero =
      e.breakdown.stillCount *
      resolvePlanningStillUsd(pricing, { landscape: false, heroFraction });
    expect(e.breakdown.stillsUsd).toBeCloseTo(withHero, 6);
    expect(e.breakdown.stillsUsd).toBeGreaterThan(lowOnly);
    expect(e.estimateUsd).toBeLessThan(0.5);
  });
});

describe('estimateRunCost (Path B Explainer)', () => {
  it('prices Path B Explainer runs with selective generative video, ElevenLabs audio, SFX, and Multimodal Critic within budget cap', () => {
    const e = estimateRunCost({ videoKind: 'long', targetSeconds: 600, presetKey: 'explainer' });
    expect(e.breakdown.generativeVideoUsd).toBeCloseTo(0.9, 2);
    expect(e.breakdown.sfxUsd).toBeGreaterThan(0);
    expect(e.breakdown.narrationUsd).toBeGreaterThan(1.0);
    expect(e.estimateUsd).toBeGreaterThan(3.5);
    expect(e.suggestedMaxUsd).toBeGreaterThanOrEqual(e.retryAllowanceUsd);
    expect(e.suggestedMaxUsd).toBeLessThanOrEqual(10);
  });
});

describe('estimateRunCost (Path B Explainer, P4-T4 recalibration)', () => {
  it('prices native ElevenLabs alignment at $0 transcription and the Scribe fallback only when asked', () => {
    const native = estimateRunCost({ videoKind: 'long', targetSeconds: 600, presetKey: 'explainer' });
    const scribe = estimateRunCost({ videoKind: 'long', targetSeconds: 600, presetKey: 'explainer', nativeAlignment: false });
    expect(native.breakdown.transcriptionUsd).toBe(0);
    expect(scribe.breakdown.transcriptionUsd).toBeGreaterThan(0);
    expect(scribe.estimateUsd).toBeGreaterThan(native.estimateUsd);
  });

  it('halves narration on the flash tier', () => {
    const multi = estimateRunCost({ videoKind: 'long', targetSeconds: 600, presetKey: 'explainer', ttsModelTier: 'multilingual' });
    const flash = estimateRunCost({ videoKind: 'long', targetSeconds: 600, presetKey: 'explainer', ttsModelTier: 'flash' });
    expect(flash.breakdown.narrationUsd).toBeCloseTo(multi.breakdown.narrationUsd / 2, 3);
    expect(flash.estimateUsd).toBeLessThan(multi.estimateUsd);
  });
});
