// Run with the server's vitest: cd studio && npx vitest run --root ../app
import { describe, it, expect } from 'vitest';
import { HYBRID_VISUAL_HELPER, LENGTHS, MUSIC_MOODS, VISUAL_SOURCES, VISUAL_SOURCE_LABELS } from './pipeline-options';
import {
  BY_SCRIPT_MOOD_LABEL,
  buildCreateRunPayload,
  musicSheetOptions,
  resolveInitialBriefOptions,
  resolveVisualForKind,
  visualOptionsForKind,
} from './new-brief-options';

describe('pipeline-options labeling', () => {
  it('labels hybrid as AI + Motion everywhere', () => {
    expect(VISUAL_SOURCES.find((v) => v.value === 'hybrid')?.label).toBe('AI + Motion');
    expect(VISUAL_SOURCE_LABELS.hybrid).toBe('AI + Motion');
    expect(JSON.stringify(VISUAL_SOURCES)).not.toContain('Hybrid (AI + Stock)');
    expect(HYBRID_VISUAL_HELPER).toBe('AI stills with animated cards, maps & charts.');
  });
});

describe('New brief option lists & defaults', () => {
  it('Shorts Visuals renders 3 chips without Auto and Shorts Length renders 30s/45s/60s without Auto', () => {
    const shortVisuals = visualOptionsForKind(VISUAL_SOURCES, false);
    expect(shortVisuals.map((v) => v.label)).toEqual(['AI + Motion', 'Stock footage', 'AI images']);
    expect(shortVisuals.some((v) => v.value === 'auto' || v.label === 'Auto')).toBe(false);
    expect(LENGTHS).toEqual([30, 45, 60]);
  });

  it('Long-form Visuals renders AI + Motion and AI images only, excluding stock-footage', () => {
    const longVisuals = visualOptionsForKind(VISUAL_SOURCES, true);
    expect(longVisuals.map((v) => v.value)).toEqual(['hybrid', 'ai-stills']);
    expect(longVisuals.map((v) => v.label)).toEqual(['AI + Motion', 'AI images']);
    expect(longVisuals.some((v) => v.value === 'stock-footage')).toBe(false);
  });

  it('pre-selects channel defaults directly and falls back cleanly when unset', () => {
    const channelA = {
      defaultVisualSource: 'ai-stills',
      defaultVoice: 'onyx',
      defaultAudioLayer: 'calm',
      defaultShortLength: 30,
    };
    const channelB = {
      defaultVisualSource: 'hybrid',
      defaultVoice: 'nova',
      defaultAudioLayer: null,
      defaultShortLength: 60,
    };

    expect(resolveInitialBriefOptions({ channel: channelA, isLong: false })).toEqual({
      visual: 'ai-stills',
      length: 30,
      voice: 'onyx',
      music: 'calm',
    });
    expect(resolveInitialBriefOptions({ channel: channelB, isLong: false })).toEqual({
      visual: 'hybrid',
      length: 60,
      voice: 'nova',
      music: null,
    });
    expect(resolveInitialBriefOptions({ channel: undefined, isLong: false })).toEqual({
      visual: 'hybrid',
      length: 45,
      voice: 'alloy',
      music: null,
    });
  });

  it('coerces stock-footage to hybrid on Long-form', () => {
    expect(resolveVisualForKind('stock-footage', true)).toBe('hybrid');
    expect(resolveVisualForKind('auto', false)).toBe('hybrid');
    expect(
      resolveInitialBriefOptions({
        channel: { defaultVisualSource: 'stock-footage', defaultVoice: 'echo' },
        isLong: true,
      }).visual,
    ).toBe('hybrid');
  });

  it('Background music options omit By script mood when channel defines a default mood', () => {
    const withDefault = musicSheetOptions(MUSIC_MOODS, 'calm');
    expect(withDefault.some((o) => o.value === null)).toBe(false);
    expect(withDefault.some((o) => o.label === BY_SCRIPT_MOOD_LABEL)).toBe(false);

    const withoutDefault = musicSheetOptions(MUSIC_MOODS, null);
    expect(withoutDefault[0]).toEqual({ value: null, label: 'By script mood' });
  });

  it('builds explicit runs.create payloads for both Shorts and Long-form', () => {
    const longPayload = buildCreateRunPayload({
      channelId: 'c1',
      briefText: 'Test brief',
      sources: [],
      activeKey: null,
      formats: [],
      voice: 'onyx',
      visual: 'hybrid',
      music: 'calm',
      length: 45,
      kind: 'long',
      minutes: 10,
      formatLocksLength: false,
      maxSpendUsd: 3.5,
    });
    expect(longPayload).toMatchObject({
      channelId: 'c1',
      briefText: 'Test brief',
      voice: 'onyx',
      visualSource: 'hybrid',
      audioLayer: 'calm',
      videoKind: 'long',
      targetDurationSec: 600,
      maxCostUsd: 3.5,
    });

    const shortPayload = buildCreateRunPayload({
      channelId: 'c1',
      briefText: 'Short brief',
      sources: [],
      activeKey: null,
      formats: [],
      voice: 'alloy',
      visual: 'ai-stills',
      music: null,
      length: 30,
      kind: 'short',
      minutes: 10,
      formatLocksLength: false,
      maxSpendUsd: null,
    });
    expect(shortPayload).toEqual({
      channelId: 'c1',
      briefText: 'Short brief',
      voice: 'alloy',
      visualSource: 'ai-stills',
      targetDurationSec: 30,
    });
  });
});

describe('P4-T4: narration tier in the create payload', () => {
  const base = {
    channelId: 'c1',
    briefText: 'Brief',
    sources: [],
    activeKey: null,
    formats: [],
    voice: 'el-brian',
    visual: 'hybrid',
    music: null,
    length: 45 as const,
    minutes: 10,
    formatLocksLength: false,
    maxSpendUsd: 6,
  };
  it('sends ttsModelTier for a Video only when one is picked, never for a Short', () => {
    expect(buildCreateRunPayload({ ...base, kind: 'long', ttsModelTier: 'flash' })).toMatchObject({ ttsModelTier: 'flash', voice: 'el-brian' });
    expect(buildCreateRunPayload({ ...base, kind: 'long', ttsModelTier: null })).not.toHaveProperty('ttsModelTier');
    expect(buildCreateRunPayload({ ...base, kind: 'short', ttsModelTier: 'flash' })).not.toHaveProperty('ttsModelTier');
  });
});
