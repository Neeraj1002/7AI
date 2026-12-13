import path from 'node:path';
import type { AudioBedTrack } from './types';
import { DATA_DIR } from '../config/paths';

// F1 — a curated local library, deliberately not a paid API: royalty-free tracks
// under data/audio-beds/ (see .gitignore's carve-out for that path), tagged by mood.
// Real music from the YouTube Audio Library, every one under its "no attribution
// required" licence, loudness-normalized to ~-18 LUFS integrated with TP <= -1.5 dBTP.

export const AUDIO_BEDS_DIR = path.resolve(DATA_DIR, 'audio-beds');

const LICENSE_YT_LIBRARY = 'YouTube Audio Library: cleared for monetised public use; no attribution required';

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
