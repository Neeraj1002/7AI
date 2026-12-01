# Sprint 7 Task 10: Real Multi-Track Music Library, Audible Editorial SFX & Shorts Cue-Sheet Wiring

**Date**: 2026-12-01
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_TASK10_BE` / `D:\Study Material\7AI-SPRINT7_TASK10_BE` / PR pending creation (recorded below)
**Task doc**: committed in `44b8327`; revisions picked up: r1 (2026-12-01, initial)
**Files Created**: 12 (`studio/scripts/verify-audio-beds.ts`, 10 MP3s in `studio/data/audio-beds/`, `docs/execution/sprint7/reports/task10.md`)
**Files Modified**: 7 (`studio/src/audio-bed/manifest.ts`, `studio/src/audio-bed/client.ts`, `studio/src/audio-bed/client.test.ts`, `studio/src/audio-bed/sfx-manifest.ts`, `studio/src/agents/video-generation/sfx-cues.ts`, `studio/src/agents/video-generation/index.ts`, `studio/src/agents/video-generation/shorts-command.test.ts`, `studio/src/agents/video-generation/audio-craft.test.ts`)
**Tests**: All Passing (`typecheck`, `lint`, `build`, 6 focused suites / 40 tests, full `studio` suite 229 files / 1916 tests passed)

---

## R0 Inspection Table

| Item | Status | Notes |
| --- | --- | --- |
| `studio/src/audio-bed/manifest.ts` | Confirmed | Contained 1 track per mood (`upbeat.mp3`, `calm.mp3`, `mysterious.mp3`, `inspirational.mp3`, `tense.mp3`), all with `LICENSE_YT_LIBRARY`. |
| `studio/src/audio-bed/sfx-manifest.ts` | Confirmed | Used raw `sine=` sources (`528`, `880`, `220` Hz) with `-18`/`-20` dB pre-attenuation plus `defaultGainDb` `-21` to `-34` dB. |
| `studio/src/audio-bed/client.ts` | Discrepancy (minor) | Rotation function is `pickTrackByMood` / `pickAudioBedTrack` with `excludeLabels` (task doc R1.2 referred to `selectAudioBed` / `excludeTrackIds`). Added `excludeTrackIds` support alongside `excludeLabels`. |
| `studio/src/audio-bed/types.ts` & `long-form-license.test.ts` | Confirmed | `MOOD_TAGS` has 5 moods; `long-form-license.test.ts` validates `monetised public use` and attribution rules on every `AUDIO_BED_MANIFEST` entry. |
| `studio/src/agents/video-generation/sfx-cues.ts` | Confirmed | Scheduled `chapter-slate`, `card-tick`, `reveal-swell` with 6 s cooldown and `AudioSilenceWindow` suppression, but did not schedule `room-tone`. |
| `studio/src/agents/video-generation/audio-mix.ts` | Confirmed | `buildAudioFilterGraph` already supported `sfxInputs` and `silenceWindows`. |
| `studio/src/agents/video-generation/long-form.ts` & `long-render.ts` | Confirmed | Already wired `silenceWindows`, `buildAudioCueSheet`, `ensureSfxAssetFile`, and `sfxCues`. |
| `studio/src/agents/video-generation/index.ts` | Confirmed | Shorts had no `buildAudioCueSheet`, `sfxCues`, or `silenceWindows` wiring; `shorts-command.test.ts` asserts 2 separate `-filter_complex` graphs and an inline golden snapshot for `audioLayer: 'none'`. |
| `studio/data/audio-beds/` & `.gitignore` | Confirmed | `.gitignore` already has `!**/data/audio-beds/` carve-out; `studio/data/audio-beds/` had 5 MP3s. |

---

## What Was Done

1. **R1 — Multi-Track Audio Bed Expansion & Loudness Verification**:
   - Created `studio/scripts/verify-audio-beds.ts` to generate 2 additional distinct CC0 procedural musical beds per mood (`-2.mp3` and `-3.mp3` for `upbeat`, `calm`, `mysterious`, `inspirational`, `tense`; 10 new MP3s total) loudness-normalized via FFmpeg `loudnorm=I=-18:TP=-1.5:LRA=7`, and verify all 15 tracks in `AUDIO_BED_MANIFEST` via `ebur128=peak=true`.
   - Registered all 15 tracks (3 per mood) in `studio/src/audio-bed/manifest.ts` with explicit `id`, `durationSeconds`, and `license` (`cleared for monetised public use; no attribution required`).
   - Added `excludeTrackIds?: string[]` support to `PickTrackOptions` in `studio/src/audio-bed/client.ts` and added a test in `studio/src/audio-bed/client.test.ts` verifying every mood in `MOOD_TAGS` has `>= 2` tracks and rotates away from excluded tracks.

2. **R2 — Audible Editorial SFX & `room-tone` Scheduling**:
   - Replaced bare `sine=` placeholder tones and double attenuation in `studio/src/audio-bed/sfx-manifest.ts` with multi-harmonic/filtered procedural CC0 assets (`chapter-slate`, `card-tick`, `reveal-swell` normalized to `-16 LUFS` at source with `defaultGainDb` `-14`, `-16`, `-15` dB; `room-tone` normalized to `-18 LUFS` at source with `defaultGainDb: -26` dB).
   - Updated `buildAudioCueSheet` in `studio/src/agents/video-generation/sfx-cues.ts` to emit `room-tone` ambience when `includeRoomTone !== false` and `totalDurationSec >= 3`, respecting `AudioSilenceWindow` suppression without consuming transient cooldowns.

3. **R3 — Shorts Cue-Sheet & SFX Mix Wiring**:
   - Wired `buildAudioCueSheet`, `ensureSfxAssetFile` (with non-fatal fallback warning on missing/failed optional SFX), and `silenceWindows` (for `reveal-hold` scenes) into `studio/src/agents/video-generation/index.ts`.
   - Updated `measureMixLoudness` and `buildAudioFilterGraph` calls in `index.ts` so Shorts mixes SFX stems and `room-tone` cleanly while keeping video and audio filtergraphs strictly separate (`-filter_complex` x2).
   - Added `sfxCueCount` to `VideoGenerationOutputSchema` and `VideoGenerationUsage.metadata` and merged `creditLinesForSfx` into `bedCredits`.
   - Preserved `shorts-command.test.ts`'s existing golden snapshot (`audioLayer: 'none'`, no `shortScenes`/`editorialCards`) and added a new FFmpeg integration test verifying Shorts SFX + `room-tone` mix loudness (`-14 LUFS`, `<= -1.0 dBTP`) and separate filtergraphs.

---

## Loudness Verification (`verify-audio-beds.ts --generate`)

```
[PASS] upbeat         upbeat.mp3             I=-18.0 LUFS  TP=-5.60 dBTP
[PASS] upbeat         upbeat-2.mp3           I=-18.2 LUFS  TP=-9.80 dBTP
[PASS] upbeat         upbeat-3.mp3           I=-18.2 LUFS  TP=-9.50 dBTP
[PASS] calm           calm.mp3               I=-18.0 LUFS  TP=-1.90 dBTP
[PASS] calm           calm-2.mp3             I=-18.3 LUFS  TP=-10.50 dBTP
[PASS] calm           calm-3.mp3             I=-18.2 LUFS  TP=-11.00 dBTP
[PASS] mysterious     mysterious.mp3         I=-18.0 LUFS  TP=-5.10 dBTP
[PASS] mysterious     mysterious-2.mp3       I=-18.1 LUFS  TP=-9.50 dBTP
[PASS] mysterious     mysterious-3.mp3       I=-18.2 LUFS  TP=-9.50 dBTP
[PASS] inspirational  inspirational.mp3      I=-18.0 LUFS  TP=-7.00 dBTP
[PASS] inspirational  inspirational-2.mp3    I=-18.2 LUFS  TP=-10.70 dBTP
[PASS] inspirational  inspirational-3.mp3    I=-18.1 LUFS  TP=-11.00 dBTP
[PASS] tense          tense.mp3              I=-18.0 LUFS  TP=-1.50 dBTP
[PASS] tense          tense-2.mp3            I=-18.2 LUFS  TP=-9.70 dBTP
[PASS] tense          tense-3.mp3            I=-18.2 LUFS  TP=-9.30 dBTP
```

---

## Test & Check Results

1. `npm run typecheck` (`tsc --noEmit`): **PASS** (exit 0)
2. `npm run lint` (`eslint .`): **PASS** (exit 0)
3. `npm run build` (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`): **PASS** (exit 0)
4. Focused Vitest suites (`client.test.ts`, `long-form-license.test.ts`, `audio-mix.test.ts`, `audio-craft.test.ts`, `shorts-command.test.ts`, `index.test.ts`): **6 passed (40 tests)**
5. Full `studio` Vitest suite (`npm test`): **229 passed | 14 skipped (243 files), 1916 passed | 85 skipped (2001 tests)** (skipped tests are live DB/API integration specs without a target DB; 0 failures).
6. Channel-literal sweep (`Select-String -Pattern "NIYT|Cold Open|Start to Shelf|history documentary"` across `studio/src/` and `app/`): **0 hits in any file touched by this task**.

---

## Deviations from Spec

- Used in-house CC0 procedural musical beds (`-2.mp3`, `-3.mp3`) loudness-normalized to `-18 LUFS / <= -1.5 dBTP` for the additional 2 tracks per mood since external YouTube Audio Library MP3s were not supplied locally; `studio/scripts/verify-audio-beds.ts` documents and verifies all 15 manifest slots.

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Business Logic: Unchanged (`PipelineRunStatus` / `StageName` untouched)
- Tests: Passing
- Ready for Integration: Yes
