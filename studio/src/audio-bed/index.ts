// Public surface of the audio-bed capability layer. Call sites import only
// from here — never from client.ts/manifest.ts directly — mirroring every
// other capability layer's import-boundary pattern in this project.

export {
  pickAudioBedTrack,
  pickAudioBedTracks,
  pickTrackByMood,
  pickTrackByPresetAndMood,
  pickTracksByMood,
  listAvailableAudioBedTracks,
  pickDistinctChapterTracks,
  assertMonetisableLicense,
  type PickTrackOptions,
} from './client';
export {
  AUDIO_BED_MANIFEST,
  AUDIO_BEDS_DIR,
  CURATED_MUSIC_SPECS,
  LICENSE_ELEVENLABS_COMMERCIAL,
  OPTIONAL_LONG_AUDIO_BED_SLOTS,
  PRESET_AUDIO_BED_SLOTS,
  type CuratedMusicCategory,
  type CuratedMusicSpec,
} from './manifest';
export {
  CURATED_SFX_SPECS,
  FORBIDDEN_SFX_ADJECTIVES_RE,
  LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  SFX_LIBRARY_DIR,
  SFX_LIBRARY_NORM_VERSION,
  computeSfxSpecHash,
  loadCuratedSfxEntries,
  pickSfxFromLibrary,
  validateSfxSpecPromptHygiene,
  type CuratedSfxCategory,
  type CuratedSfxEntry,
  type CuratedSfxReceipt,
  type CuratedSfxSpec,
  type PickSfxOptions,
} from './sfx-library';
export { MOOD_TAGS } from './types';
export type { MoodTag, AudioBedTrack } from './types';
