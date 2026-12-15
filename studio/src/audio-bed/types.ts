// This project's own audio-bed types. No underlying provider to mirror the
// boundary of — F1's whole point is a curated local library, not an API.

export const MOOD_TAGS = ['upbeat', 'calm', 'mysterious', 'inspirational', 'tense'] as const;
export type MoodTag = (typeof MOOD_TAGS)[number];

export type AudioBedTrack = {
  id?: string;
  moodTag: MoodTag;
  filePath: string;
  label: string;
  durationSeconds?: number;
  // Path B P3-T3: optional preset scoping (e.g. ['explainer'], ['kids-explainer']).
  presetKeys?: readonly string[];
  // Optional N12 4+ minute track slots: scanned when present on disk, skipped cleanly when absent.
  optional?: boolean;
  // Required in practice for every real manifest entry — typed optional
  // specifically so F2's license gate (client.ts's pickTrackByMood) has a
  // real, representable "missing" case to refuse.
  license?: string;
  // Sprint 4 Task 9 (R6.4): the credit line a video using this track must carry in its description.
  // Required when `license` says attribution is required; absent for 'no attribution required' tracks.
  attribution?: string;
};
