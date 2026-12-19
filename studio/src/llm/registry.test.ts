import { describe, it, expect } from 'vitest';
import { resolvePurpose, resolvePricing, LLM_REGISTRY, MODEL_PRICING } from './registry';
import { MODEL_FACTS } from './models';
import { LLM_PROVIDERS } from './types';

describe('resolvePurpose', () => {
  it('resolves every registered purpose to a provider+model', () => {
    for (const purpose of Object.keys(LLM_REGISTRY) as (keyof typeof LLM_REGISTRY)[]) {
      const entry = resolvePurpose(purpose);
      expect(LLM_PROVIDERS).toContain(entry.provider);
      expect(entry.model.length).toBeGreaterThan(0);
    }
  });

  // Week 5 Task 4 (C1) — the regression test this task's own acceptance
  // criteria explicitly ask for: intake-parsing had inherited Week 1's
  // premium-tier default unchanged, never a deliberate choice
  // (KNOWN_ISSUES_AND_BLOCKERS.md). This locks the fix in so the exact same
  // deviation can't silently reappear.
  it('resolves intake-parsing to the cheap/fast tier (claude-haiku-4-5), not the premium tier', () => {
    expect(resolvePurpose('intake-parsing')).toMatchObject({ provider: 'anthropic', model: 'claude-haiku-4-5' });
  });

  it('keeps script-generation on the premium tier — the one place quality directly drives views', () => {
    expect(resolvePurpose('script-generation')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
    expect(resolvePurpose('video-production-planning')).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
  });
});

describe('resolvePricing', () => {
  it('resolves pricing for every model actually used in the registry', () => {
    const modelsInUse = new Set(Object.values(LLM_REGISTRY).map((entry) => entry.model));
    for (const model of modelsInUse) {
      const pricing = resolvePricing(model);
      expect(pricing.inputPerMillionUsd).toBeGreaterThan(0);
      expect(pricing.outputPerMillionUsd).toBeGreaterThan(0);
    }
  });

  it('throws a clear error for an unknown model rather than silently costing $0', () => {
    expect(() => resolvePricing('not-a-real-model')).toThrow(/No pricing entry for model/);
  });

  it('defines valid Anthropic cacheWritePerMillionUsd and cacheReadPerMillionUsd rates', () => {
    for (const [model, facts] of Object.entries(MODEL_FACTS)) {
      const pricing = resolvePricing(model);
      if (facts.provider === 'anthropic') {
        expect(pricing.cacheWritePerMillionUsd).toBeGreaterThan(pricing.inputPerMillionUsd);
        expect(pricing.cacheReadPerMillionUsd).toBeGreaterThan(0);
        expect(pricing.cacheReadPerMillionUsd!).toBeLessThan(pricing.inputPerMillionUsd);
      } else if (pricing.cacheWritePerMillionUsd !== undefined || pricing.cacheReadPerMillionUsd !== undefined) {
        expect(pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd).toBeGreaterThanOrEqual(pricing.inputPerMillionUsd);
        expect(pricing.cacheReadPerMillionUsd ?? 0).toBeGreaterThanOrEqual(0);
      }
    }
    expect(MODEL_PRICING['claude-sonnet-5-5']).toMatchObject({
      inputPerMillionUsd: 2.0,
      outputPerMillionUsd: 10.0,
      cacheWritePerMillionUsd: 2.5,
      cacheReadPerMillionUsd: 0.1,
    });
    expect(MODEL_PRICING['claude-opus-5-5']).toMatchObject({
      inputPerMillionUsd: 4.0,
      outputPerMillionUsd: 20.0,
      cacheWritePerMillionUsd: 5.0,
      cacheReadPerMillionUsd: 0.2,
    });
    expect(MODEL_PRICING['gemini-3.8-flash']).toEqual({ inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75 });
    expect(MODEL_PRICING['gemini-3.5-flash-lite']).toEqual({ inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 });
    expect(MODEL_PRICING['gpt-5.4']).toEqual({ inputPerMillionUsd: 2.5, outputPerMillionUsd: 15.0 });
  });
});
