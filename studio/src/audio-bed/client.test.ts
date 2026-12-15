import { describe, it, expect } from 'vitest';
import {
  assertMonetisableLicense,
  listAvailableAudioBedTracks,
  pickDistinctChapterTracks,
  pickTrackByMood,
  pickTrackByPresetAndMood,
  pickTracksByMood,
} from './client';
import { AUDIO_BED_MANIFEST, PRESET_AUDIO_BED_SLOTS } from './manifest';
import { MOOD_TAGS, type AudioBedTrack } from './types';

// Sprint 2 Task 3 (F2) — the license gate is a manifest-integrity check
// (does the entry this project curated carry a license field), not a live
// Content-ID API call. Exercised here against a synthetic fixture manifest
// with a deliberately-missing license, without needing to ship an actually
// broken real entry to prove the gate works — same "pure function,
// injectable manifest" pattern computeChannelBudgetCeilings (Week 5 Task 4)
// used for its own testability.

describe('pickTrackByMood', () => {
  it('returns the matching track when the mood exists and carries a license', () => {
    const track = pickTrackByMood(AUDIO_BED_MANIFEST, 'calm');
    expect(track.moodTag).toBe('calm');
    expect(track.license).toBeTruthy();
  });

  it('every real manifest entry carries a license — the manifest never ships broken', () => {
    for (const track of AUDIO_BED_MANIFEST) {
      expect(track.license, `${track.moodTag} track is missing a license`).toBeTruthy();
    }
  });

  it('throws for a mood tag with no matching entry in the manifest', () => {
    const emptyManifest: AudioBedTrack[] = [];
    expect(() => pickTrackByMood(emptyManifest, 'calm')).toThrow(/No audio-bed track found/);
  });

  it('refuses (throws) a track that is missing license metadata, never silently using it', () => {
    const fixtureManifest: AudioBedTrack[] = [
      { moodTag: 'tense', filePath: '/fake/path/tense.mp3', label: 'Tense (test fixture)' },
    ];
    expect(() => pickTrackByMood(fixtureManifest, 'tense')).toThrow(/missing license metadata/);
  });

  it('does not confuse a track for a different mood with the requested one', () => {
    const fixtureManifest: AudioBedTrack[] = [
      { moodTag: 'calm', filePath: '/fake/path/calm.mp3', label: 'Calm', license: 'CC0' },
    ];
    expect(() => pickTrackByMood(fixtureManifest, 'upbeat')).toThrow(/No audio-bed track found for mood 'upbeat'/);
  });

  it('deterministically rotates across multiple tracks per mood and respects excludeLabels with fallback', () => {
    const existingCalm = AUDIO_BED_MANIFEST.find((t) => t.moodTag === 'calm')!;
    const multi: AudioBedTrack[] = [
      { ...existingCalm, id: 'calm-1', label: 'Calm Track A' },
      { ...existingCalm, id: 'calm-2', label: 'Calm Track B' },
      { ...existingCalm, id: 'calm-3', label: 'Calm Track C' },
    ];

    const pickedA1 = pickTrackByMood(multi, 'calm', { seed: 'run-alpha' });
    const pickedA2 = pickTrackByMood(multi, 'calm', { seed: 'run-alpha' });
    expect(pickedA1.label).toBe(pickedA2.label);

    const pickedLabels = new Set(
      ['run-1', 'run-2', 'run-3', 'run-4', 'run-5', 'run-6', 'run-7', 'run-8'].map(
        (seed) => pickTrackByMood(multi, 'calm', { seed }).label,
      ),
    );
    expect(pickedLabels.size).toBeGreaterThan(1);

    const excluded = pickTrackByMood(multi, 'calm', {
      seed: 'run-alpha',
      excludeLabels: ['Calm Track A', 'Calm Track B'],
    });
    expect(excluded.label).toBe('Calm Track C');

    const fallback = pickTrackByMood(multi, 'calm', {
      seed: 'run-alpha',
      excludeLabels: ['Calm Track A', 'Calm Track B', 'Calm Track C'],
    });
    expect(['Calm Track A', 'Calm Track B', 'Calm Track C']).toContain(fallback.label);

    const rotated = pickTracksByMood(multi, 'calm', { seed: 'run-2' });
    expect(rotated).toHaveLength(3);
  });

  it('bedsUsed and creditLinesForBeds only credit the track(s) actually selected in audioBeds', async () => {
    const { bedsUsed, creditLinesForBeds } = await import('../long-form/credits');
    const manifest: AudioBedTrack[] = [
      {
        moodTag: 'calm',
        filePath: '/fake/a.mp3',
        label: 'Calm Track A',
        license: 'CC BY 4.0: cleared for monetised public use; attribution required',
        attribution: 'Music: Calm Track A by Artist A',
      },
      {
        moodTag: 'calm',
        filePath: '/fake/b.mp3',
        label: 'Calm Track B',
        license: 'CC BY 4.0: cleared for monetised public use; attribution required',
        attribution: 'Music: Calm Track B by Artist B',
      },
    ];
    const used = bedsUsed({ audioBeds: ['Calm Track B'], plan: { audioLayer: 'calm' } }, manifest);
    expect(used.map((t) => t.label)).toEqual(['Calm Track B']);
    expect(creditLinesForBeds(used)).toEqual(['Music: Calm Track B by Artist B']);
  });

  it('AUDIO_BED_MANIFEST has real non-procedural tracks per mood and rotates away from excludeTrackIds / excludeLabels', () => {
    for (const mood of MOOD_TAGS) {
      const tracks = AUDIO_BED_MANIFEST.filter((t) => t.moodTag === mood);
      expect(tracks.length, `mood '${mood}' should have at least 1 real track`).toBeGreaterThanOrEqual(1);
      for (const t of tracks) {
        expect(t.label).not.toContain('7AI Studio');
      }

      const synth: AudioBedTrack[] = [
        tracks[0],
        { ...tracks[0], id: `${mood}-alt`, label: `Alt ${mood} Track` },
      ];
      const first = pickTrackByMood(synth, mood, { seed: `rotate-${mood}` });
      const rotatedById = pickTrackByMood(synth, mood, {
        seed: `rotate-${mood}`,
        excludeTrackIds: first.id ? [first.id] : [],
        excludeLabels: first.id ? undefined : [first.label],
      });
      expect(rotatedById.label).not.toBe(first.label);

      const rotatedByLabel = pickTrackByMood(synth, mood, {
        seed: `rotate-${mood}`,
        excludeLabels: [first.label],
      });
      expect(rotatedByLabel.label).not.toBe(first.label);
    }
  });

  it('skips missing optional N12 4+ min track slots gracefully and rotates distinct chapter tracks', () => {
    const existingCalm = AUDIO_BED_MANIFEST.find((t) => t.moodTag === 'calm')!;
    const existingTense = AUDIO_BED_MANIFEST.find((t) => t.moodTag === 'tense')!;
    const withMissingOptional: AudioBedTrack[] = [
      existingCalm,
      existingTense,
      {
        id: 'calm-long-1',
        moodTag: 'calm',
        filePath: '/does/not/exist/calm-long-1.mp3',
        label: 'Missing Optional Long Track',
        durationSeconds: 260,
        optional: true,
        license: existingCalm.license,
      },
    ];

    const available = listAvailableAudioBedTracks({ manifest: withMissingOptional });
    expect(available.some((t) => t.id === 'calm-long-1')).toBe(false);
    expect(available).toHaveLength(2);

    const chapterPicks = pickDistinctChapterTracks({
      chapterMoods: ['calm', 'tense', 'none', 'calm'],
      seed: 'chapter-rotation-seed',
      manifest: withMissingOptional,
    });
    expect(chapterPicks).toHaveLength(4);
    expect(chapterPicks[0]?.moodTag).toBe('calm');
    expect(chapterPicks[1]?.moodTag).toBe('tense');
    expect(chapterPicks[2]).toBeNull();
    expect(chapterPicks[3]?.moodTag).toBe('calm');
  });

  it('prefers presetKey-matched tracks and falls back to untagged legacy tracks without leaking other presets', () => {
    const legacyCalm = AUDIO_BED_MANIFEST.find((t) => t.id === 'calm-1')!;
    const legacyUpbeat = AUDIO_BED_MANIFEST.find((t) => t.id === 'upbeat-1')!;
    const explainerCalm = AUDIO_BED_MANIFEST.find((t) => t.id === 'exp-calm-02')!;
    const kidsCalm: AudioBedTrack = {
      ...legacyCalm,
      id: 'kids-calm-01',
      label: 'Kids Calm Track',
      presetKeys: ['kids-explainer'],
    };

    const syntheticManifest: AudioBedTrack[] = [legacyCalm, legacyUpbeat, explainerCalm, kidsCalm];

    const pickedExplainer = pickTrackByPresetAndMood(syntheticManifest, 'calm', {
      presetKey: 'explainer',
      seed: 'p-seed',
    });
    expect(pickedExplainer.id).toBe('exp-calm-02');

    // No explainer-tagged upbeat track -> falls back to untagged legacy upbeat-1
    const fallbackUpbeat = pickTrackByPresetAndMood(syntheticManifest, 'upbeat', {
      presetKey: 'explainer',
      seed: 'p-seed',
    });
    expect(fallbackUpbeat.id).toBe('upbeat-1');

    // Different preset with no own tracks falls back to untagged legacyCalm, never kidsCalm or explainerCalm
    const historyCalm = pickTrackByPresetAndMood(syntheticManifest, 'calm', {
      presetKey: 'history',
      seed: 'p-seed',
    });
    expect(historyCalm.id).toBe('calm-1');

    const chapterPicks = pickDistinctChapterTracks({
      chapterMoods: ['calm', 'upbeat', 'calm'],
      presetKey: 'explainer',
      seed: 'p-seed',
      manifest: syntheticManifest,
    });
    expect(chapterPicks[0]?.id).toBe('exp-calm-02');
    expect(chapterPicks[1]?.id).toBe('upbeat-1');
    expect(chapterPicks[2]?.id).not.toBe('kids-calm-01');
  });

  it('has 3 distinct monetisable tracks per explainer mood (calm, mysterious, tense, inspirational)', () => {
    for (const mood of ['calm', 'mysterious', 'tense', 'inspirational'] as const) {
      const tracks = AUDIO_BED_MANIFEST.filter((t) => t.moodTag === mood);
      expect(tracks).toHaveLength(3);
    }
    for (const track of [...AUDIO_BED_MANIFEST, ...PRESET_AUDIO_BED_SLOTS]) {
      expect(() => assertMonetisableLicense(track)).not.toThrow();
    }
  });
});
