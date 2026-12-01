# Sprint 7 Task 10: Real Multi-Track Music Library, Audible Editorial SFX & Shorts Cue-Sheet Wiring

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 10's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-01, first issue.

**Objective**: Make 7AI's music variety (`P26`) and cue-sheet sound design (`P27`) actually audible in both Shorts and Long-form by: (1) expanding `studio/data/audio-beds/` and `manifest.ts` from 1 track per mood to multiple license-cleared, `-18 LUFS`-normalized tracks per mood so rotation works across consecutive runs, (2) replacing the inaudible (`-40 dB` double-attenuated) `sine=` placeholder tones in `sfx-manifest.ts` with rich, audible CC0 editorial SFX (`chapter-slate`, `card-tick`, `reveal-swell`, `room-tone`), and (3) wiring `buildAudioCueSheet` + `sfxCues` into Shorts `studio/src/agents/video-generation/index.ts` (preserving `shorts-command.test.ts`).
**Duration**: 2 to 3 days (single backend engineer; offline FFmpeg mastering + loudness + unit tests).
**Depends On**: `main` (Sprint 7 Task 2 `sfx-cues.ts`, `sfx-manifest.ts`, `audio-mix.ts`).
**Owning Component**: Audio Bed & SFX (`studio/src/audio-bed/manifest.ts`, `sfx-manifest.ts`, `studio/data/audio-beds/`, `studio/data/sfx/`), Video Generation (`studio/src/agents/video-generation/sfx-cues.ts`, `audio-mix.ts`, `index.ts`, `long-render.ts`).
**Success Criteria**:
1. `AUDIO_BED_MANIFEST` (`manifest.ts`) contains at least **2–3 distinct, license-cleared tracks per mood** (`calm`, `mysterious`, `tense`, `upbeat`, `inspirational`), each loudness-normalized to `-18 LUFS` (`<= -1.5 dBTP`), so consecutive runs on the same channel rotate tracks instead of repeating the identical MP3.
2. `SFX_MANIFEST` (`sfx-manifest.ts`) replaces raw `sine=` test beeps with rich, audible editorial sound effects (bundled CC0 WAV/MP3s under `studio/data/sfx/` or layered harmonic/filtered procedural synthesis normalized to `-16 LUFS` at source without double attenuation), mixed at audible editorial levels (`-12` to `-18` dB relative) while staying `<= -1.0 dBTP` true-peak.
3. `buildAudioCueSheet` (`sfx-cues.ts`) also schedules subtle `room-tone` ambience (suppressed during `AudioSilenceWindow` intervals) and is wired into **both** Long-form (`long-form.ts` / `long-render.ts`) and **Shorts (`index.ts`)**.
4. Zero channel-specific literals exist in code (`STATUS` rule 4), and `npm run typecheck`, `npm run lint`, `npm run build`, plus focused and full `studio` suites pass.

---

## Task Requirement

### Context
Auditing the post-Sprint-7 audio pipeline revealed why rendered videos still sound identical and lack audible SFX:
1. **1 track per mood:** `studio/src/audio-bed/manifest.ts` only lists 5 files (`upbeat.mp3`, `calm.mp3`, `mysterious.mp3`, `inspirational.mp3`, `tense.mp3`). Even with rotation logic in `audio-bed/client.ts`, there are no alternate tracks to rotate to.
2. **Inaudible `sine=` SFX:** `studio/src/audio-bed/sfx-manifest.ts:25-62` synthesizes `sine=` tones at `-18 dB` to `-20 dB` and then applies `defaultGainDb: -21` to `-34` dB—totaling `-39 dB` to `-44 dB`, which is completely buried under `-14 LUFS` narration and `-18 LUFS` music.
3. **Shorts missing SFX altogether:** `buildAudioCueSheet` and `sfxCues` are wired in `long-form.ts` / `long-render.ts`, but `studio/src/agents/video-generation/index.ts` (Shorts) has zero SFX or `room-tone` wiring.

### Acceptance Criteria
- [ ] `AUDIO_BED_MANIFEST` (`manifest.ts`) has `>= 2` distinct tracks per mood (`calm`, `mysterious`, `tense`, `upbeat`, `inspirational`) with explicit `license` fields cleared for monetized public YouTube use (`long-form-license.test.ts` passes) and verified `-18 LUFS / <= -1.5 dBTP` loudness. *(If external YouTube Audio Library MP3s are not yet supplied in `studio/data/audio-beds/`, document the exact track slots/verification script and ensure all committed tracks pass.)*
- [ ] `SFX_MANIFEST` (`sfx-manifest.ts`) removes double attenuation (source assets normalized cleanly, `defaultGainDb` calibrated between `-12 dB` and `-18 dB` for transient cues and `-26 dB` for `room-tone`) and uses rich multi-harmonic/filtered editorial sound design (or bundled CC0 WAV assets in `studio/data/sfx/`) instead of bare single-frequency `sine=` test tones.
- [ ] `sfx-cues.ts` emits optional `room-tone` ambience alongside `chapter-slate`, `card-tick`, and `reveal-swell`, respecting `AudioSilenceWindow` suppression and `>= 6 s` transient cooldown.
- [ ] Shorts (`index.ts`) calls `buildAudioCueSheet` (using `shortScenes` timings, `editorialCards`, `pacingIntents`, and `totalDurationSec`), passes `sfxCues` into its audio mix, records `sfxCueCount` / `bedCredits` in Shorts telemetry, and keeps video and audio filtergraphs strictly separate (`shorts-command.test.ts`).
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Upgrades audio-bed manifest variety, SFX asset audibility/craft, and Shorts `video_generation` audio mixing.

### Preconditions
- `buildAudioCueSheet` (`sfx-cues.ts`) and `audio-mix.ts` from Sprint 7 Task 2.

### Postconditions
- Consecutive runs on the same mood rotate through distinct `AUDIO_BED_MANIFEST` tracks.
- Both Shorts and Long-form mixes contain audible, non-clipping (`<= -1.0 dBTP`) editorial SFX cues synchronized to `editorial-card` and `reveal-hold` beats.

### Failure Modes & Handling
- Missing optional SFX file must never fail a render after images are generated (log warning, omit cue, record in telemetry).

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/audio-bed/`: `manifest.ts`, `sfx-manifest.ts`, `client.ts`, `types.ts`, `long-form-license.test.ts`.
2. `studio/src/agents/video-generation/`: `sfx-cues.ts`, `audio-mix.ts`, `index.ts`, `long-form.ts`, `long-render.ts`, `shorts-command.test.ts`.
3. `studio/data/audio-beds/` and `.gitignore` (verify `.gitignore` carve-out for `studio/data/audio-beds/` and `studio/data/sfx/`).

---

### R1. Expand `AUDIO_BED_MANIFEST` for Real Multi-Track Rotation

#### Where
- `studio/data/audio-beds/`
- `studio/src/audio-bed/manifest.ts`
- `studio/src/audio-bed/client.test.ts` & `long-form-license.test.ts`

#### Fix
1. Add at least 1–2 additional license-cleared (`No attribution required` / CC0) tracks per mood (`calm`, `mysterious`, `tense`, `upbeat`, `inspirational`) normalized to `-18 LUFS` (`<= -1.5 dBTP`), and register them in `AUDIO_BED_MANIFEST`.
2. Add a test verifying `selectAudioBed` rotates away from `excludeTrackIds` for every mood tag.

---

### R2. Replace Inaudible `sine=` SFX & Calibrate Gain Staging

#### Where
- `studio/src/audio-bed/sfx-manifest.ts`
- `studio/data/sfx/` *(if bundling CC0 WAVs; update `.gitignore` carve-out if needed)*
- `studio/src/agents/video-generation/sfx-cues.ts`

#### Fix
1. Replace raw single-tone `sine=` beeps with rich, subtle editorial SFX (warm low-pass chime/thud for `chapter-slate`, crisp short paper/click transient for `card-tick`, low filtered swell/riser for `reveal-swell`, subtle warm `room-tone`), normalized at source without `-18 dB` pre-attenuation.
2. Calibrate `defaultGainDb` so cues are clearly audible (`-14 dB` to `-18 dB` for transient cues, `-26 dB` for `room-tone`) under `-14 LUFS` narration while keeping mastered output `<= -1.0 dBTP`.
3. Update `buildAudioCueSheet` (`sfx-cues.ts`) to optionally include `room-tone` when `includeRoomTone !== false`.

---

### R3. Wire `buildAudioCueSheet` + `sfxCues` into Shorts (`index.ts`)

#### Where
- `studio/src/agents/video-generation/index.ts`
- `studio/src/agents/video-generation/audio-mix.ts` *(if Shorts uses a shared mix helper)*
- `studio/src/agents/video-generation/shorts-command.test.ts` & `index.test.ts`

#### Fix
1. Call `buildAudioCueSheet` in Shorts `index.ts` using timed `shortScenes` (`editorialCards`, `pacingIntents`, `totalDurationSec`), resolve SFX files via `ensureSfxAssetFile`, and mix them into the Shorts audio graph while keeping video and audio filtergraphs strictly separate (`shorts-command.test.ts`).
2. Add an FFmpeg integration/unit test verifying Shorts mixes `sfxCues` cleanly at `-14 LUFS / <= -1.0 dBTP` and suppresses cues during silence windows.

---

## Testing

1. `npm run typecheck`, `npm run lint`, `npm run build`
2. Focused tests: `audio-bed/client.test.ts`, `long-form-license.test.ts`, `audio-mix.test.ts`, `shorts-command.test.ts`, `index.test.ts`
3. Full `studio` test suite (`npm test`).
