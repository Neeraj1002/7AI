import path from 'node:path';
import type { AudioBedTrack, MoodTag } from './types';
import { DATA_DIR } from '../config/paths';

// F1 — a curated local library, deliberately not a paid API: royalty-free tracks
// under data/audio-beds/ (see .gitignore's carve-out for that path), tagged by mood.
// Real music from the YouTube Audio Library, every one under its "no attribution
// required" licence, loudness-normalized to ~-18 LUFS integrated with TP <= -1.5 dBTP.

export const AUDIO_BEDS_DIR = path.resolve(DATA_DIR, 'audio-beds');

const LICENSE_YT_LIBRARY = 'YouTube Audio Library: cleared for monetised public use; no attribution required';
export const LICENSE_ELEVENLABS_COMMERCIAL =
  'ElevenLabs paid tier commercial license: cleared for monetised public use; no attribution required';

export type CuratedMusicCategory = 'explainer' | 'kids-explainer';

export type CuratedMusicSpec = {
  id: string;
  category: CuratedMusicCategory;
  moodTag: MoodTag;
  presetKeys: readonly string[];
  label: string;
  prompt: string;
  musicLengthMs: number;
  forceInstrumental: true;
  model: string;
  license: string;
  deferred?: boolean;
};

export const CURATED_MUSIC_SPECS: readonly CuratedMusicSpec[] = [
  // Pack A — ACTIVE (`explainer`)
  {
    id: 'exp-calm-02',
    category: 'explainer',
    moodTag: 'calm',
    presetKeys: ['explainer'],
    label: 'Explainer Felt Piano & Muted Pluck Bed (02)',
    prompt:
      'Minimalist modern science documentary underscore, steady soft felt-piano ostinato and gentle warm muted pluck pulse, 88 BPM, seamless loopable bed, spacious uncluttered arrangement leaving vocal frequencies open, no vocals, no lead melody, clean ending',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-calm-03',
    category: 'explainer',
    moodTag: 'calm',
    presetKeys: ['explainer'],
    label: 'Explainer Marimba Arpeggio & Shaker Bed (03)',
    prompt:
      'Clean analytical engineering explainer background track, light marimba arpeggio with subtle brushed shaker rhythm and soft warm synth pad, 94 BPM, seamless loopable groove, sparse mid-range for clear voiceover, no vocals, no sudden drops',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-mysterious-02',
    category: 'explainer',
    moodTag: 'mysterious',
    presetKeys: ['explainer'],
    label: 'Explainer Pizzicato & Glass-Harp Mystery Bed (02)',
    prompt:
      'Curious investigative documentary underscore, soft pizzicato strings and restrained glass-harp harmonics over gentle warm bass pulse, 84 BPM, intriguing wonder without horror, uncluttered vocal pocket, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-mysterious-03',
    category: 'explainer',
    moodTag: 'mysterious',
    presetKeys: ['explainer'],
    label: 'Explainer Kalimba & Analog Pulse Bed (03)',
    prompt:
      'Modern mystery-mechanism explainer background music, delicate muted kalimba motif with soft analog arpeggio pulse, 90 BPM, inquisitive and poised tone, leaves speech frequencies completely clear, seamless loopable bed, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-tense-02',
    category: 'explainer',
    moodTag: 'tense',
    presetKeys: ['explainer'],
    label: 'Explainer Woodblock Pulse & Staccato Synth Tension (02)',
    prompt:
      'Controlled engineering-crisis documentary underscore, crisp muted woodblock clock-tick pulse and tight staccato low-mid synth bass, 102 BPM, focused urgency without cinematic brass or trailer drums, voiceover-friendly sparse mix, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-tense-03',
    category: 'explainer',
    moodTag: 'tense',
    presetKeys: ['explainer'],
    label: 'Explainer String Tremolo & Percussion Tick Tension (03)',
    prompt:
      'Measured structural-failure tension bed, soft rhythmic string tremolo pulses and steady subtle percussion tick, 96 BPM, suspenseful analytical mood, uncluttered mid-range leaving narration intelligible, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-inspirational-02',
    category: 'explainer',
    moodTag: 'inspirational',
    presetKeys: ['explainer'],
    label: 'Explainer Acoustic Harmonics & Marimba Resolution (02)',
    prompt:
      'Uplifting problem-solved documentary underscore, warm acoustic guitar harmonics, soft marimba chords, and gentle forward percussion pulse, 98 BPM, hopeful grounded engineering triumph, never cheesy or overly loud, voiceover-safe mid-range, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },
  {
    id: 'exp-inspirational-03',
    category: 'explainer',
    moodTag: 'inspirational',
    presetKeys: ['explainer'],
    label: 'Explainer Electric Piano & Warm Pad Optimism (03)',
    prompt:
      'Clean optimistic systems-thinking explainer music bed, bright soft electric piano progressions with airy warm pad and steady light shaker beat, 100 BPM, sense of clarity and resolution, uncluttered for narration, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
  },

  // Pack B — DEFERRED (`kids-explainer`, blocked until post-P4-T1 moratorium lift)
  {
    id: 'kids-upbeat-01',
    category: 'kids-explainer',
    moodTag: 'upbeat',
    presetKeys: ['kids-explainer'],
    label: 'Kids Science Ukulele & Marimba Upbeat (01)',
    prompt:
      'Cheerful bright kids science explainer background music, bouncy acoustic ukulele, playful marimba, light hand-claps and shaker rhythm, 112 BPM, warm happy educational tone, uncluttered vocal pocket for kids narrator, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-upbeat-02',
    category: 'kids-explainer',
    moodTag: 'upbeat',
    presetKeys: ['kids-explainer'],
    label: 'Kids Discovery Pizzicato & Xylophone Upbeat (02)',
    prompt:
      "Sunny curious children's discovery underscore, light pizzicato strings, warm wooden xylophone melody, soft tambourine groove, 108 BPM, lively yet gentle for clear voiceover, seamless loop, no vocals",
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-calm-01',
    category: 'kids-explainer',
    moodTag: 'calm',
    presetKeys: ['kids-explainer'],
    label: 'Kids Storybook Acoustic Guitar & Music-Box Calm (01)',
    prompt:
      "Gentle cozy children's storybook background bed, warm soft acoustic guitar fingerpicking and delicate music-box chime accents, 82 BPM, safe soothing bedtime-explainer tone, sparse mid-range for clear voiceover, seamless loop, no vocals",
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-calm-02',
    category: 'kids-explainer',
    moodTag: 'calm',
    presetKeys: ['kids-explainer'],
    label: 'Kids Quiet-Time Felt Piano & Harp Calm (02)',
    prompt:
      'Warm curious quiet-time kids learning music, soft felt piano and gentle harp plucks, 86 BPM, friendly calm wonder, completely clear for narrator speech, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-mysterious-01',
    category: 'kids-explainer',
    moodTag: 'mysterious',
    presetKeys: ['kids-explainer'],
    label: 'Kids Tiptoe Pizzicato & Glockenspiel Mystery (01)',
    prompt:
      'Playful curious tiptoe mystery music for kids explainer, bouncy pizzicato bass, soft bassoon-like woodwind plucks, delicate glockenspiel sparks, 96 BPM, whimsical detective wonder and NEVER scary, voiceover-safe mix, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-mysterious-02',
    category: 'kids-explainer',
    moodTag: 'mysterious',
    presetKeys: ['kids-explainer'],
    label: 'Kids Puzzle Kalimba & Shaker Mystery (02)',
    prompt:
      "Lighthearted children's puzzle-solving underscore, cheerful plucked kalimba and gentle sneaking shaker pulse, 92 BPM, curious adventure mood with zero dark horror tones, seamless loop, no vocals",
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-inspirational-01',
    category: 'kids-explainer',
    moodTag: 'inspirational',
    presetKeys: ['kids-explainer'],
    label: 'Kids Discovery Glockenspiel & Acoustic Inspirational (01)',
    prompt:
      'Joyful uplifting kids discovery wrap-up music, warm glockenspiel chimes, friendly acoustic guitar strums, soft uplifting strings and gentle shaker, 104 BPM, encouraging wonder and pride, voiceover-friendly mix, seamless loop, no vocals',
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-inspirational-02',
    category: 'kids-explainer',
    moodTag: 'inspirational',
    presetKeys: ['kids-explainer'],
    label: 'Kids Science Finale Toy-Piano Inspirational (02)',
    prompt:
      "Bright hopeful children's science finale bed, warm toy-piano chords, light acoustic bass, joyful gentle clapping beat, 106 BPM, warm smile tone leaving narrator clear, seamless loop, no vocals",
    musicLengthMs: 90_000,
    forceInstrumental: true,
    model: 'music_v1',
    license: LICENSE_ELEVENLABS_COMMERCIAL,
    deferred: true,
  },
];

export const PRESET_AUDIO_BED_SLOTS: AudioBedTrack[] = CURATED_MUSIC_SPECS.filter(
  (spec) => spec.deferred,
).map((spec) => ({
  id: spec.id,
  moodTag: spec.moodTag,
  filePath: path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.mp3`),
  label: spec.label,
  durationSeconds: Math.round(spec.musicLengthMs / 1000),
  presetKeys: spec.presetKeys,
  optional: true,
  license: spec.license,
}));

export const EXPLAINER_AUDIO_BEDS: AudioBedTrack[] = CURATED_MUSIC_SPECS.filter(
  (spec) => !spec.deferred && spec.category === 'explainer',
).map((spec) => ({
  id: spec.id,
  moodTag: spec.moodTag,
  filePath: path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.mp3`),
  label: spec.label,
  durationSeconds: Math.round(spec.musicLengthMs / 1000),
  presetKeys: spec.presetKeys,
  license: spec.license,
}));

export const AUDIO_BED_MANIFEST: AudioBedTrack[] = [
  {
    id: 'upbeat-1',
    moodTag: 'upbeat',
    filePath: path.join(AUDIO_BEDS_DIR, 'upbeat.mp3'),
    label: 'AnaCaptainsLogue - Noir Et Blanc Vie',
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'calm-1',
    moodTag: 'calm',
    filePath: path.join(AUDIO_BEDS_DIR, 'calm.mp3'),
    label: 'Far Behind — Silent Partner',
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'mysterious-1',
    moodTag: 'mysterious',
    filePath: path.join(AUDIO_BEDS_DIR, 'mysterious.mp3'),
    label: 'Fun House - Coyote hearing',
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'inspirational-1',
    moodTag: 'inspirational',
    filePath: path.join(AUDIO_BEDS_DIR, 'inspirational.mp3'),
    label: 'Subharmonic Bliss - Loopop',
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'tense-1',
    moodTag: 'tense',
    filePath: path.join(AUDIO_BEDS_DIR, 'tense.mp3'),
    label: 'Dream of Ancestor - Asher Fulero',
    license: LICENSE_YT_LIBRARY,
  },
  ...CURATED_MUSIC_SPECS.filter((spec) => !spec.deferred && spec.category === 'explainer').map((spec) => ({
    id: spec.id,
    moodTag: spec.moodTag,
    filePath: path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.mp3`),
    label: spec.label,
    durationSeconds: Math.round(spec.musicLengthMs / 1000),
    presetKeys: spec.presetKeys,
    license: spec.license,
  })),
];

// Optional Path B N12 4+ minute YouTube Audio Library track slots.
// Drop cleared 240s+ tracks at these paths (or declare additional entries in
// studio/data/audio-beds/extra-manifest.json with explicit `license` metadata)
// and `listAvailableAudioBedTracks()` will automatically pick them up without
// failing runs when these optional files are not yet added.
export const OPTIONAL_LONG_AUDIO_BED_SLOTS: AudioBedTrack[] = [
  {
    id: 'calm-long-1',
    moodTag: 'calm',
    filePath: path.join(AUDIO_BEDS_DIR, 'calm-long-1.mp3'),
    label: 'Extended Calm Bed 1 (YouTube Audio Library)',
    durationSeconds: 240,
    optional: true,
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'calm-long-2',
    moodTag: 'calm',
    filePath: path.join(AUDIO_BEDS_DIR, 'calm-long-2.mp3'),
    label: 'Extended Calm Bed 2 (YouTube Audio Library)',
    durationSeconds: 240,
    optional: true,
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'mysterious-long-1',
    moodTag: 'mysterious',
    filePath: path.join(AUDIO_BEDS_DIR, 'mysterious-long-1.mp3'),
    label: 'Extended Mysterious Bed 1 (YouTube Audio Library)',
    durationSeconds: 240,
    optional: true,
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'tense-long-1',
    moodTag: 'tense',
    filePath: path.join(AUDIO_BEDS_DIR, 'tense-long-1.mp3'),
    label: 'Extended Tense Bed 1 (YouTube Audio Library)',
    durationSeconds: 240,
    optional: true,
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'inspirational-long-1',
    moodTag: 'inspirational',
    filePath: path.join(AUDIO_BEDS_DIR, 'inspirational-long-1.mp3'),
    label: 'Extended Inspirational Bed 1 (YouTube Audio Library)',
    durationSeconds: 240,
    optional: true,
    license: LICENSE_YT_LIBRARY,
  },
  {
    id: 'upbeat-long-1',
    moodTag: 'upbeat',
    filePath: path.join(AUDIO_BEDS_DIR, 'upbeat-long-1.mp3'),
    label: 'Extended Upbeat Bed 1 (YouTube Audio Library)',
    durationSeconds: 240,
    optional: true,
    license: LICENSE_YT_LIBRARY,
  },
];
