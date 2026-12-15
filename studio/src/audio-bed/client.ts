import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { AUDIO_BED_MANIFEST, AUDIO_BEDS_DIR, OPTIONAL_LONG_AUDIO_BED_SLOTS, PRESET_AUDIO_BED_SLOTS } from './manifest';
import { MOOD_TAGS, type AudioBedTrack, type MoodTag } from './types';

function deterministicIndex(seed: string, length: number): number {
  if (length <= 1) return 0;
  return crypto.createHash('sha256').update(seed).digest().readUInt32BE(0) % length;
}

export type PickTrackOptions = {
  seed?: string;
  presetKey?: string | null;
  excludeLabels?: string[];
  excludeTrackIds?: string[];
};

function filterTracksByPreset(tracks: AudioBedTrack[], presetKey?: string | null): AudioBedTrack[] {
  const normalized = presetKey?.trim();
  if (!normalized) return tracks;
  const matched = tracks.filter((t) => t.presetKeys?.includes(normalized));
  if (matched.length > 0) return matched;
  return tracks.filter((t) => !t.presetKeys || t.presetKeys.length === 0);
}

function validateTrack(track: AudioBedTrack, moodTag: MoodTag): AudioBedTrack {
  if (!track.license) {
    throw new NonTransientStageError(
      `Audio-bed track for mood '${moodTag}' (${track.filePath}) is missing license metadata — refusing to use it. Add a real license value to audio-bed/manifest.ts before this track can be picked.`,
    );
  }
  if (!fs.existsSync(track.filePath)) {
    throw new NonTransientStageError(`Audio-bed file for mood '${moodTag}' is missing on disk: ${track.filePath}`);
  }
  return track;
}

export function pickTrackByMood(
  manifest: AudioBedTrack[],
  moodTag: MoodTag,
  options?: PickTrackOptions,
): AudioBedTrack {
  const candidates = manifest.filter((t) => t.moodTag === moodTag);
  if (candidates.length === 0) {
    throw new NonTransientStageError(`No audio-bed track found for mood '${moodTag}' in the manifest`);
  }
  const excludedLabels = options?.excludeLabels?.length ? new Set(options.excludeLabels) : null;
  const excludedIds = options?.excludeTrackIds?.length ? new Set(options.excludeTrackIds) : null;
  const filtered = excludedLabels || excludedIds
    ? candidates.filter((t) => !(excludedLabels?.has(t.label)) && !(t.id && excludedIds?.has(t.id)))
    : candidates;
  const pool = filtered.length > 0 ? filtered : candidates;
  const index = options?.seed ? deterministicIndex(`${moodTag}:${options.seed}`, pool.length) : 0;
  return validateTrack(pool[index], moodTag);
}

export function pickTrackByPresetAndMood(
  manifest: AudioBedTrack[],
  moodTag: MoodTag,
  options?: PickTrackOptions,
): AudioBedTrack {
  const availableForMood = manifest.filter(
    (t) => t.moodTag === moodTag && (!t.optional || fs.existsSync(t.filePath)),
  );
  const scoped = filterTracksByPreset(availableForMood, options?.presetKey);
  if (scoped.length === 0) {
    throw new NonTransientStageError(
      `No audio-bed track found for mood '${moodTag}'${options?.presetKey ? ` (preset '${options.presetKey}')` : ''} in the manifest`,
    );
  }
  return pickTrackByMood(scoped, moodTag, options);
}

export function assertMonetisableLicense(track: AudioBedTrack): void {
  const license = (track.license ?? '').toLowerCase();
  if (!license.includes('monetised public use') && !license.includes('monetized public use')) {
    throw new NonTransientStageError(
      `Audio-bed track '${track.label}' (${track.moodTag}) is not marked as cleared for monetised public use in audio-bed/manifest.ts — refusing to use it in a long-form video.`,
    );
  }
  const needsCredit = license.includes('attribution required') && !license.includes('no attribution required');
  if (!needsCredit && !license.includes('no attribution required')) {
    throw new NonTransientStageError(
      `Audio-bed track '${track.label}' (${track.moodTag}): its license must say whether attribution is required.`,
    );
  }
  if (needsCredit && !track.attribution) {
    throw new NonTransientStageError(
      `Audio-bed track '${track.label}' (${track.moodTag}) requires attribution but has no 'attribution' credit text in audio-bed/manifest.ts.`,
    );
  }
}

function loadExtraAudioBedManifest(bedsDir = AUDIO_BEDS_DIR): AudioBedTrack[] {
  const extraManifestPath = path.join(bedsDir, 'extra-manifest.json');
  if (!fs.existsSync(extraManifestPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(extraManifestPath, 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    const valid: AudioBedTrack[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Partial<AudioBedTrack>;
      if (!obj.moodTag || !(MOOD_TAGS as readonly string[]).includes(obj.moodTag)) continue;
      if (!obj.filePath || !obj.label || !obj.license) continue;
      const resolvedPath = path.isAbsolute(obj.filePath) ? obj.filePath : path.resolve(bedsDir, obj.filePath);
      const track: AudioBedTrack = {
        ...obj,
        moodTag: obj.moodTag,
        filePath: resolvedPath,
        label: obj.label,
        optional: true,
      };
      if (!fs.existsSync(track.filePath)) continue;
      try {
        assertMonetisableLicense(track);
        valid.push(track);
      } catch {
        // Ignore unverified optional extra manifest entries rather than failing the run.
      }
    }
    return valid;
  } catch {
    return [];
  }
}

/**
 * Lists all verified audio-bed tracks available on disk, scanning both the core
 * manifest and optional N12 4+ minute cleared track slots without failing if
 * optional tracks have not been downloaded yet.
 */
export function listAvailableAudioBedTracks(options?: {
  moodTag?: MoodTag;
  presetKey?: string | null;
  manifest?: AudioBedTrack[];
  bedsDir?: string;
}): AudioBedTrack[] {
  const base = options?.manifest ?? [
    ...AUDIO_BED_MANIFEST,
    ...PRESET_AUDIO_BED_SLOTS,
    ...OPTIONAL_LONG_AUDIO_BED_SLOTS,
    ...loadExtraAudioBedManifest(options?.bedsDir),
  ];

  const available: AudioBedTrack[] = [];
  const seenPaths = new Set<string>();

  for (const track of base) {
    if (options?.moodTag && track.moodTag !== options.moodTag) continue;
    const normPath = path.resolve(track.filePath);
    if (seenPaths.has(normPath)) continue;
    if (!fs.existsSync(track.filePath)) {
      if (track.optional) continue;
      // Core non-optional entries are still validated loudly when picked via pickTracksByMood.
      continue;
    }
    try {
      assertMonetisableLicense(track);
      seenPaths.add(normPath);
      available.push(track);
    } catch {
      if (!track.optional) throw new NonTransientStageError(`Invalid license on required track '${track.label}'`);
    }
  }

  const scoped = options?.presetKey ? filterTracksByPreset(available, options.presetKey) : available;
  // Prefer longer 4+ minute tracks first when multiple tracks exist for a mood.
  return scoped.sort((a, b) => (b.durationSeconds ?? 0) - (a.durationSeconds ?? 0));
}

export function pickTracksByMood(
  manifest: AudioBedTrack[],
  moodTag: MoodTag,
  options?: { seed?: string },
): AudioBedTrack[] {
  const tracks = manifest.filter((t) => t.moodTag === moodTag && (!t.optional || fs.existsSync(t.filePath)));
  if (tracks.length === 0) {
    throw new NonTransientStageError(`No audio-bed track found for mood '${moodTag}' in the manifest`);
  }
  for (const t of tracks) {
    validateTrack(t, moodTag);
    assertMonetisableLicense(t);
  }
  if (!options?.seed || tracks.length <= 1) return tracks;
  const start = deterministicIndex(`${moodTag}:${options.seed}`, tracks.length);
  return [...tracks.slice(start), ...tracks.slice(0, start)];
}

/**
 * Selects distinct cleared tracks across chapter moods so consecutive chapters
 * rotate across tracks/moods instead of looping a single 90s track endlessly.
 */
export function pickDistinctChapterTracks(params: {
  chapterMoods: Array<MoodTag | 'none'>;
  seed?: string;
  presetKey?: string | null;
  manifest?: AudioBedTrack[];
}): Array<AudioBedTrack | null> {
  const poolSource = params.manifest
    ? params.manifest.filter((t) => (!t.optional || fs.existsSync(t.filePath)) && Boolean(t.license))
    : listAvailableAudioBedTracks();

  const normalizedPreset = params.presetKey?.trim() || undefined;
  const resolved: Array<AudioBedTrack | null> = [];
  let prevTrackKey: string | undefined;

  for (let ci = 0; ci < params.chapterMoods.length; ci += 1) {
    const mood = params.chapterMoods[ci];
    if (mood === 'none') {
      resolved.push(null);
      continue;
    }

    const moodTracks = poolSource.filter((t) => t.moodTag === mood);
    let scopedTracks: AudioBedTrack[];
    if (normalizedPreset) {
      const presetMatched = moodTracks.filter((t) => t.presetKeys?.includes(normalizedPreset));
      const untagged = moodTracks.filter((t) => !t.presetKeys || t.presetKeys.length === 0);
      if (presetMatched.length > 0) {
        const nonRepeatingPreset = presetMatched.filter((t) => (t.id ?? t.label) !== prevTrackKey);
        scopedTracks = nonRepeatingPreset.length > 0 ? presetMatched : untagged.length > 0 ? untagged : presetMatched;
      } else {
        scopedTracks = untagged;
      }
    } else {
      scopedTracks = moodTracks;
    }

    const fallbackTracks =
      scopedTracks.length > 0
        ? scopedTracks
        : pickTracksByMood(
            filterTracksByPreset(AUDIO_BED_MANIFEST, normalizedPreset),
            mood,
            { seed: params.seed },
          );
    const nonRepeating = fallbackTracks.filter((t) => (t.id ?? t.label) !== prevTrackKey);
    const pool = nonRepeating.length > 0 ? nonRepeating : fallbackTracks;

    const idx = params.seed
      ? deterministicIndex(`${normalizedPreset ?? 'default'}:${mood}:${ci}:${params.seed}`, pool.length)
      : ci % pool.length;
    const chosen = pool[idx];
    validateTrack(chosen, chosen.moodTag);
    assertMonetisableLicense(chosen);
    prevTrackKey = chosen.id ?? chosen.label;
    resolved.push(chosen);
  }

  return resolved;
}

export function pickAudioBedTracks(
  moodTag: MoodTag,
  options?: { seed?: string; presetKey?: string | null },
): AudioBedTrack[] {
  const discovered = listAvailableAudioBedTracks({ moodTag, presetKey: options?.presetKey });
  const pool = discovered.length > 0 ? discovered : filterTracksByPreset(AUDIO_BED_MANIFEST, options?.presetKey);
  return pickTracksByMood(pool, moodTag, options);
}

export function pickAudioBedTrack(moodTag: MoodTag, options?: PickTrackOptions): AudioBedTrack {
  const discovered = listAvailableAudioBedTracks({ moodTag, presetKey: options?.presetKey });
  const pool = discovered.length > 0 ? discovered : filterTracksByPreset(AUDIO_BED_MANIFEST, options?.presetKey);
  return pickTrackByPresetAndMood(pool, moodTag, options);
}
