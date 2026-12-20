import { describe, it, expect } from 'vitest';
import {
  extractPronunciationHints,
  findSpeechGaps,
  planAudioDirection,
  scheduleSpeechAwareSfxCues,
  sfxPromptForKind,
} from './index';
import type { StoryArchitecture, VisualPlan } from '../../types/production-bible';

const sampleStoryArchitecture: StoryArchitecture = {
  hookParadox: 'A city of 20 million sinks while sitting on a drained ancient lake.',
  centralQuestion: 'Why does groundwater pumping collapse clay foundations irreversibly?',
  chapters: [
    {
      chapterIndex: 0,
      title: 'The Sinking Paradox',
      causalRole: 'Hook puzzle: surface elevation drops despite flood walls',
      turn: 'The clay bed itself compacts permanently as pore water leaves.',
      mechanismVisualAnchor: 'Cross-section of volcanic clay layers',
      factIds: [],
      targetSeconds: 45,
    },
    {
      chapterIndex: 1,
      title: 'Clay Pore Collapse',
      causalRole: 'Physical mechanism: aquifer pressure drops by 80 kPa',
      turn: 'Microscopic clay platelets flatten permanently like a crushed sponge.',
      mechanismVisualAnchor: 'Microscopic platelet collapse animation',
      factIds: [],
      targetSeconds: 50,
    },
    {
      chapterIndex: 2,
      title: 'Sewer Slope Reversal',
      causalRole: 'Failure consequence: gravity drainage reverses uphill',
      turn: 'Pipes that flowed 12 m³/s downhill now require massive pump stations.',
      mechanismVisualAnchor: 'Reversed gradient pipe elevation',
      factIds: [],
      targetSeconds: 45,
    },
    {
      chapterIndex: 3,
      title: 'Deep Interceptor Fix',
      causalRole: 'Engineering synthesis: deep rock tunnel protects the basin',
      turn: 'Moving outflow 150 m below the clay prevents future slope loss.',
      mechanismVisualAnchor: 'Deep bedrock tunnel bypass',
      factIds: [],
      targetSeconds: 40,
    },
  ],
  verifiedAnchors: [],
  consistencyRules: [],
  channelMemoryApplied: [],
};

const sampleChapters = [
  { title: 'The Sinking Paradox', text: 'Tenochtitlan sat on a basin sinking 40 cm/yr under modern pumps.' },
  { title: 'Clay Pore Collapse', text: 'Aquifer pressure drops by 80 kPa while volcanic clay compresses.' },
  { title: 'Sewer Slope Reversal', text: 'Drainage flow of 12 m³/s reversed slope as downtown sank below the canal.' },
  { title: 'Deep Interceptor Fix', text: 'Engineers bored deep tunnels through solid rock to restore reliable gravity flow.' },
];

const sampleVisualPlan: VisualPlan = {
  continuityBible: {},
  audioDirection: {},
  beats: [
    {
      beatId: 'b1',
      chapterIndex: 0,
      clauseText: 'A city sinking into clay.',
      spokenAnchor: 'sinking basin',
      visualStrategy: 'generative-video',
    },
    {
      beatId: 'b2',
      chapterIndex: 1,
      clauseText: 'Pressure drops 80 kPa.',
      spokenAnchor: 'pressure drops',
      visualStrategy: 'editorial-card',
    },
    {
      beatId: 'b3',
      chapterIndex: 2,
      clauseText: 'Drainage reverses uphill.',
      spokenAnchor: 'reversed slope',
      visualStrategy: 'editorial-card',
      purpose: 'reveal',
    },
    {
      beatId: 'b4',
      chapterIndex: 3,
      clauseText: 'Deep rock tunnel bypasses clay.',
      spokenAnchor: 'deep tunnels',
      visualStrategy: 'ai-still',
    },
  ],
};

describe('AudioDirector (P2-T3)', () => {
  it('varies delivery cues, ElevenLabs voice settings, and music moods across narrative arc chapters', () => {
    const plan = planAudioDirection({
      storyArchitecture: sampleStoryArchitecture,
      chapters: sampleChapters,
      visualPlan: sampleVisualPlan,
      presetKey: 'explainer',
      defaultVoice: 'cedar',
      defaultMoodTag: 'calm',
      ttsProvider: 'elevenlabs',
      seed: 'test-seed-1',
    });

    expect(plan.chapters).toHaveLength(4);
    expect(plan.chapters.map((c) => c.arcStage)).toEqual([
      'hook',
      'mechanism',
      'turning-point',
      'synthesis',
    ]);

    // Delivery cues must not be identical across chapters
    const uniqueCues = new Set(plan.chapters.map((c) => c.deliveryCue));
    expect(uniqueCues.size).toBe(4);

    // Expressive voice settings vary by arc stage (hook/turn lower stability & higher style vs mechanism)
    expect(plan.chapters[0].voiceSettings.stability).toBeLessThan(plan.chapters[1].voiceSettings.stability!);
    expect(plan.chapters[2].voiceSettings.style).toBeGreaterThan(plan.chapters[1].voiceSettings.style!);

    // Routine chapter breaks use crisp 0.65s breath; turning-point pauses >= 1.0s reserve heavy music dip
    expect(plan.chapters[0].gapBeforeSec).toBe(0);
    expect(plan.chapters[1].gapBeforeSec).toBeCloseTo(0.65, 2);
    expect(plan.chapters[2].gapBeforeSec).toBeGreaterThanOrEqual(1.0);
    expect(plan.chapters[3].gapBeforeSec).toBeCloseTo(0.65, 2);

    // Multi-track bed rotation avoids one static mood/track across all 4 chapters
    expect(plan.summary.moodSequence).toEqual(['mysterious', 'calm', 'tense', 'inspirational']);
    expect(plan.summary.distinctBedTrackCount).toBe(4);
    for (let i = 1; i < plan.chapters.length; i += 1) {
      expect(plan.chapters[i].bedTrack?.label).not.toBe(plan.chapters[i - 1].bedTrack?.label);
    }
  });

  it('extracts unit and accented-term pronunciation hints without altering script text', () => {
    const hints = extractPronunciationHints(
      'Flow dropped from 12 m³/s at Teotihuacán under 80 kPa pressure.',
    );
    expect(hints.some((h) => h.term === 'm³/s' && h.spokenHint.includes('cubic meters per second'))).toBe(true);
    expect(hints.some((h) => h.term === 'kPa' && h.spokenHint.includes('kilopascals'))).toBe(true);
    expect(hints.some((h) => h.term === 'Teotihuacán' && h.reason === 'proper-or-accented')).toBe(true);
  });

  it('schedules speech-aware SFX cues with <= 4 cues/min, >= 6s cooldown, gap snapping, and speech ducking', () => {
    const words = [
      { text: 'Water', startMs: 100, endMs: 400 },
      { text: 'drops', startMs: 450, endMs: 800 },
      // 0.4s speech gap at 0.8 -> 1.2s
      { text: 'downward', startMs: 1200, endMs: 1650 },
      { text: 'through', startMs: 1680, endMs: 2050 },
      { text: 'dense', startMs: 2080, endMs: 2400 },
      { text: 'clay.', startMs: 2450, endMs: 2800 },
      // Continuous speech around t=10..12s (no gap near 10.1s)
      { text: 'Continuous', startMs: 9900, endMs: 10500 },
      { text: 'explanation', startMs: 10520, endMs: 11200 },
      { text: 'continues.', startMs: 11220, endMs: 11900 },
    ];

    const gaps = findSpeechGaps(words);
    expect(gaps.length).toBeGreaterThanOrEqual(2);

    const cues = scheduleSpeechAwareSfxCues({
      words,
      beats: [
        {
          beatId: 'b-gap',
          chapterIndex: 0,
          startSec: 0.55, // overlaps 'drops', should snap to 0.8s gap
          endSec: 3.0,
          visualStrategy: 'editorial-card',
        },
        {
          beatId: 'b-too-soon',
          chapterIndex: 0,
          startSec: 3.5, // within 6s cooldown -> skipped
          endSec: 6.0,
          visualStrategy: 'editorial-card',
        },
        {
          beatId: 'b-speech-duck',
          chapterIndex: 1,
          startSec: 10.1, // during continuous speech -> ducked -3 dB
          endSec: 12.5,
          visualStrategy: 'editorial-card',
        },
      ],
      chapterTransitions: [
        { chapterIndex: 0, startSec: 0 },
        { chapterIndex: 1, startSec: 9.0, transitionIn: 'hard-cut' },
      ],
      totalDurationSec: 60,
    });

    // Density cap (4/min on 60s = max 4) and cooldown (>= 6s) enforced
    expect(cues.length).toBeLessThanOrEqual(4);
    for (let i = 1; i < cues.length; i += 1) {
      expect(cues[i].timestampSec - cues[i - 1].timestampSec).toBeGreaterThanOrEqual(6);
    }

    const snapped = cues.find((c) => c.reason.includes('b-gap'));
    expect(snapped).toBeDefined();
    expect(snapped!.placement).toBe('speech-gap');
    expect(snapped!.timestampSec).toBeGreaterThanOrEqual(0.8);
    expect(snapped!.gainDb).toBe(-11); // card-tick baseGainDb

    const ducked = cues.find((c) => c.reason.includes('b-speech-duck'));
    expect(ducked).toBeDefined();
    expect(ducked!.placement).toBe('speech-ducked');
    expect(ducked!.gainDb).toBe(-13); // card-tick base (-11) + SPEECH_OVERLAP_DUCK_DB (-2)
    expect(ducked!.gainDb).toBeLessThan(snapped!.gainDb);

    // b-too-soon was suppressed by 6s cooldown
    expect(cues.find((c) => c.reason.includes('b-too-soon'))).toBeUndefined();
  });

  it('uses crisp high-harmonic SFX prompts without muffled adjectives and prefers sfxHint over spoken narration', () => {
    const slate = sfxPromptForKind('chapter-slate');
    const swell = sfxPromptForKind('reveal-swell');
    const mechFallback = sfxPromptForKind('mechanism', {
      beatId: 'b-mech',
      chapterIndex: 0,
      startSec: 10,
      endSec: 14,
      spokenAnchor: 'raw narration phrase must not appear',
    });
    const mechHint = sfxPromptForKind('mechanism', {
      beatId: 'b-mech-2',
      chapterIndex: 0,
      startSec: 10,
      endSec: 14,
      spokenAnchor: 'raw narration phrase must not appear',
      sfxHint: 'heavy steel sluice gate sliding and water rushing',
    });
    const card = sfxPromptForKind('card-tick');

    expect(slate.baseGainDb).toBe(-8);
    expect(swell.baseGainDb).toBe(-8);
    expect(mechHint.baseGainDb).toBe(-9);
    expect(card.baseGainDb).toBe(-11);

    for (const spec of [slate, swell, mechFallback, mechHint, card]) {
      expect(spec.prompt).not.toMatch(/\b(subtle|low|understated|restrained)\b/i);
    }
    expect(swell.prompt).toContain('bowed-glass');
    expect(mechFallback.prompt).not.toContain('raw narration phrase');
    expect(mechHint.prompt).toContain('heavy steel sluice gate sliding and water rushing');
    expect(mechHint.prompt).not.toContain('raw narration phrase');

    // reveal-swell snaps into a nearby transition pause within the expanded 1.2s window
    const revealCues = scheduleSpeechAwareSfxCues({
      words: [
        { text: 'Before', startMs: 0, endMs: 500 },
        { text: 'gap.', startMs: 500, endMs: 900 },
        // 0.6s pause at 0.90 -> 1.50
        { text: 'Reveal', startMs: 1500, endMs: 2100 },
        { text: 'happens', startMs: 2120, endMs: 2600 },
        { text: 'right', startMs: 2620, endMs: 3000 },
        { text: 'now.', startMs: 3020, endMs: 3500 },
      ],
      beats: [
        {
          beatId: 'b-reveal',
          chapterIndex: 1,
          startSec: 1.9,
          endSec: 4.5,
          pacingIntent: 'reveal-hold',
        },
      ],
      chapterTransitions: [],
      totalDurationSec: 60,
    });
    expect(revealCues[0]?.kind).toBe('reveal-swell');
    expect(revealCues[0]?.placement).toBe('speech-gap');
    expect(revealCues[0]?.timestampSec).toBeCloseTo(0.94, 2);
  });

  it('resolves curated explainer SFX library at $0.00, rotates variants, and falls back to live SFX only for unmatched bespoke hints', () => {
    const words = [
      { text: 'Intro', startMs: 100, endMs: 400 },
      { text: 'Chart', startMs: 15000, endMs: 15500 },
      { text: 'Next', startMs: 30000, endMs: 30500 },
    ];
    const cues = scheduleSpeechAwareSfxCues({
      words,
      presetKey: 'explainer',
      seed: 'lib-test',
      beats: [
        {
          beatId: 'b-map',
          chapterIndex: 0,
          startSec: 1.0,
          endSec: 5.0,
          visualStrategy: 'editorial-card',
          cardKind: 'map-route',
          spokenAnchor: 'basin route',
        },
        {
          beatId: 'b-tick-1',
          chapterIndex: 0,
          startSec: 10.0,
          endSec: 14.0,
          visualStrategy: 'editorial-card',
          spokenAnchor: 'data card one',
        },
        {
          beatId: 'b-tick-2',
          chapterIndex: 1,
          startSec: 19.0,
          endSec: 23.0,
          visualStrategy: 'editorial-card',
          spokenAnchor: 'data card two',
        },
        {
          beatId: 'b-bespoke',
          chapterIndex: 1,
          startSec: 28.0,
          endSec: 32.0,
          visualStrategy: 'generative-video',
          spokenAnchor: 'custom horn',
          sfxHint: 'vintage brass foghorn blast over harbour',
        },
      ],
      chapterTransitions: [{ chapterIndex: 0, startSec: 0 }],
      totalDurationSec: 60,
    });

    const mapCue = cues.find((c) => c.reason.includes('b-map'));
    expect(mapCue?.source).toBe('library');
    expect(mapCue?.assetId).toBe('exp-map-ping-01');
    expect(mapCue?.filePath).toBeTruthy();

    const tick1 = cues.find((c) => c.reason.includes('b-tick-1'));
    const tick2 = cues.find((c) => c.reason.includes('b-tick-2'));
    expect(tick1?.source).toBe('library');
    expect(tick2?.source).toBe('library');
    expect(tick1?.assetId).not.toBe(tick2?.assetId);

    const bespoke = cues.find((c) => c.reason.includes('b-bespoke'));
    expect(bespoke?.source).toBe('live');
    expect(bespoke?.filePath).toBeUndefined();
    expect(bespoke?.prompt).toContain('foghorn');
  });

  it('schedules curated library SFX cues at $0.00 for motion-diagram primitives', () => {
    const cues = scheduleSpeechAwareSfxCues({
      words: [],
      presetKey: 'explainer',
      seed: 'diagram-sfx-test',
      beats: [
        {
          beatId: '0:0',
          chapterIndex: 0,
          startSec: 1.0,
          endSec: 6.0,
          visualStrategy: 'motion-diagram',
          motionDiagramKind: 'dynamic-chart',
          spokenAnchor: 'peak rate rises',
        },
        {
          beatId: '0:1',
          chapterIndex: 0,
          startSec: 9.0,
          endSec: 14.0,
          visualStrategy: 'motion-diagram',
          motionDiagramKind: 'chamber-and-barrier',
          spokenAnchor: 'gate barrier closes',
        },
        {
          beatId: '0:2',
          chapterIndex: 1,
          startSec: 17.0,
          endSec: 23.0,
          visualStrategy: 'motion-diagram',
          motionDiagramKind: 'sequenced-matrix',
          spokenAnchor: 'tradeoff matrix',
        },
      ],
      chapterTransitions: [{ chapterIndex: 0, startSec: 0 }],
      totalDurationSec: 60,
    });

    const chartCue = cues.find((c) => c.reason.includes('dynamic-chart'));
    const mechCue = cues.find((c) => c.reason.includes('chamber-and-barrier'));
    const matrixCue = cues.find((c) => c.reason.includes('sequenced-matrix'));

    expect(chartCue?.source).toBe('library');
    expect(chartCue?.assetId).toBe('exp-chart-pop-01');
    expect(mechCue?.source).toBe('library');
    expect(mechCue?.kind).toBe('mechanism');
    expect(matrixCue?.source).toBe('library');
    expect(matrixCue?.assetId).toBe('exp-paper-slide-01');
  });
});
