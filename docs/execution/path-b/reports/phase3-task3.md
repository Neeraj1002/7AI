# Path B Phase 3 Task 3: Preset-Scoped Curated SFX & Music Library (`explainer` Active · `kids-explainer` Deferred)

**Date**: 2026-12-15
**Status**: Complete
**Branch / worktree / PR**: `PATH_B_P3_T3_BE` · `D:/Study Material/7AI-PATH_B_P3_T3_BE` · PR pending
**Task doc**: `docs/execution/path-b/tasks/phase3-task3-audio-and-sfx-library.md` (identical on `origin/main` at `21ee879`, `r1`)
**Files Created**: 49 (`studio/scripts/build-audio-library.ts`, `studio/src/audio-bed/sfx-library.ts`, `studio/src/audio-bed/sfx-library.test.ts`, `docs/execution/path-b/reports/phase3-task3.md`, `15` SFX `.mp3` + `15` `.json` receipts, `8` music `.mp3` + `8` `.json` receipts — note `.json` receipts + `.mp3` files under `studio/data/sfx-library/explainer/` and `studio/data/audio-beds/explainer/` are tracked via `.gitignore` carve-outs)
**Files Modified**: 9 (`.gitignore`, `studio/src/audio-bed/types.ts`, `studio/src/audio-bed/manifest.ts`, `studio/src/audio-bed/client.ts`, `studio/src/audio-bed/index.ts`, `studio/src/audio-bed/client.test.ts`, `studio/src/agents/audio-director/index.ts`, `studio/src/agents/audio-director/audio-director.test.ts`, `studio/scripts/benchmark-explainer.ts`)
**Tests**: All Passing (`typecheck`, `lint`, `build`, `vitest run src/audio-bed/ src/agents/audio-director/` `24/24`, `verify-audio-beds.ts` `13/13`, idempotent re-run `0` HTTP calls)

---

## R0 Inspection Findings

- **Confirmed**: `studio/src/audio-bed/manifest.ts` had 1 YouTube Audio Library bed per mood (`upbeat-1`, `calm-1`, `mysterious-1`, `inspirational-1`, `tense-1`), `assertMonetisableLicense` required `'monetised public use'` + `'no attribution required'` (or explicit `attribution`), and `.gitignore` already used the `**/data/*` + `!**/data/audio-beds/` carve-out convention.
- **Confirmed**: `studio/src/agents/audio-director/index.ts` hardcoded muffled SFX fallback prompts (`"Subtle low..."`, `"Subtle restrained..."`, `"Crisp subtle..."`) and passed no `presetKey` to `pickDistinctChapterTracks` or curated library lookup to `scheduleSpeechAwareSfxCues`.
- **Discrepancy / Operational Finding**:
  1. `GET /v1/user/subscription` on the configured scoped `ELEVENLABS_KEY` returned `HTTP 401` (`missing_permissions: user_read`), whereas the key passed identity validation (not `invalid_api_key`) and held active `sound_generation` and `music_generation` permissions (`POST /v1/sound-generation` and `POST /v1/music` both succeeded). Pre-flight handles `missing_permissions: user_read` gracefully while still failing immediately (`0` retries) on `invalid_api_key` or any `401/403` from `/v1/sound-generation` or `/v1/music`.
  2. ElevenLabs `POST /v1/music` restricts `seed` to `composition_plan` requests in prompt mode, so `build-audio-library.ts` omits `seed` when sending `prompt` + `force_instrumental: true` + `music_length_ms: 90000` (`model_id: "music_v1"`).

---

## What Was Done

1. **Preset-Scoped Audio Bed & SFX Library (`studio/src/audio-bed/`):**
   - Extended `AudioBedTrack` ([types.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/src/audio-bed/types.ts)) with `presetKeys?: readonly string[]`.
   - Registered the `8` active `explainer` beds (`presetKeys: ['explainer']`, `90s`, paid commercial license) in `AUDIO_BED_MANIFEST` and kept the `8` deferred `kids-explainer` slots (`optional: true`, `deferred: true`) in `PRESET_AUDIO_BED_SLOTS` inside [manifest.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/src/audio-bed/manifest.ts), yielding **3 distinct monetisable tracks per mood** across `calm`, `mysterious`, `tense`, and `inspirational`.
   - Added `pickTrackByPresetAndMood` and preset-scoped `pickDistinctChapterTracks(..., { presetKey })` in [client.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/src/audio-bed/client.ts), preferring `presetKey`-matched tracks first and falling back to untagged legacy tracks only when no preset-matched track exists (never leaking another preset's tracks).
   - Created [sfx-library.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/src/audio-bed/sfx-library.ts) with canonical Pack A (`15` `explainer` SFX) + deferred Pack B (`12` `kids-explainer` SFX) specs, SHA-256 `computeSfxSpecHash`, `validateSfxSpecPromptHygiene`, receipt loader `loadCuratedSfxEntries`, and deterministic tag/hint-aware selector `pickSfxFromLibrary`.
   - Added `!**/data/sfx-library/` carve-out to [.gitignore](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/.gitignore) while keeping `studio/data/sfx-cache/` ignored.
2. **Runtime Wiring (`AudioDirector` & Benchmark Runner):**
   - Updated [audio-director/index.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/src/agents/audio-director/index.ts) so `planAudioDirection` passes `presetKey` to `pickDistinctChapterTracks`, and `scheduleSpeechAwareSfxCues` resolves curated library clips first (`$0.00`, deterministic variant rotation via `excludeIds`) and falls back to live `generateSfx` (`source: 'live'`) only for unmatched bespoke `sfxHint`s or unpopulated presets. Removed muffled adjectives from fallback prompts.
   - Updated [benchmark-explainer.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/scripts/benchmark-explainer.ts) to pass `presetKey`, `seed`, and `cardKind` to `scheduleSpeechAwareSfxCues`, consuming `cue.filePath` directly at `$0.00` without calling `generateSfx`.
3. **Idempotent, Acoustic-Gated Builder CLI ([build-audio-library.ts](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/scripts/build-audio-library.ts)):**
   - Supports `--dry-run`, `--category <explainer|kids-explainer>`, `--kind <sfx|music|all>`, `--only <id1,id2>`, `--max-retries <0|1>`, `--reprocess-local`, and `--allow-deferred` (hard moratorium guard refusing `kids-explainer` without `--allow-deferred`).
   - Enforces explicit `duration_seconds` on 100% of `/v1/sound-generation` calls, `force_instrumental: true` + `music_length_ms: 90000` on 100% of `/v1/music` calls, zero retry burn on `401/403`, and deterministic `.json` receipt skip on re-runs.
   - Applies `$0` FFmpeg normalization + `ebur128` + `200 Hz–5 kHz` `volumedetect` phone-audibility gating + music `silencedetect` gating.

---

## Audition Sheet — Pack A (`explainer`)

### A1. Curated SFX (`15` Clips · `studio/data/sfx-library/explainer/` · Total Estimated Credits: `836` incl. `max-retries=1` brightened retries)

| ID | File | Kind | Dur (s) | LUFS | `200 Hz–5 kHz` Mean (dB) | True Peak (dBTP) | Retries | Est. Credits | Gate Status |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `exp-chapter-chime-01` | [exp-chapter-chime-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-chapter-chime-01.mp3) | `chapter-slate` | `0.600` | `-16.3` | `-18.3` | `-3.8` | `0` | `32` | `ok` |
| `exp-chapter-chime-02` | [exp-chapter-chime-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-chapter-chime-02.mp3) | `chapter-slate` | `0.406` | `-16.2` | `-18.8` | `-7.8` | `1` | `64` | `ok` |
| `exp-reveal-riser-01` | [exp-reveal-riser-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-reveal-riser-01.mp3) | `reveal-swell` | `1.246` | `-14.8` | `-26.8` | `-6.7` | `1` | `104` | `needs_human_audition` (`midBand -26.8 < -26 dB`) |
| `exp-reveal-riser-02` | [exp-reveal-riser-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-reveal-riser-02.mp3) | `reveal-swell` | `1.023` | `-16.2` | `-19.6` | `-6.3` | `0` | `56` | `ok` |
| `exp-card-tick-01` | [exp-card-tick-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-card-tick-01.mp3) | `card-tick` | `0.071` | `-70.0` *(1)* | `-31.2` | `-2.2` | `1` | `40` | `needs_human_audition` (`midBand -31.2 < -26 dB`) |
| `exp-card-tick-02` | [exp-card-tick-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-card-tick-02.mp3) | `card-tick` | `0.105` | `-70.0` *(1)* | `-18.4` | `-2.3` | `1` | `40` | `ok` |
| `exp-map-ping-01` | [exp-map-ping-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-map-ping-01.mp3) | `card-tick` | `0.600` | `-15.0` | `-33.3` | `-2.1` | `1` | `48` | `needs_human_audition` (`midBand -33.3 < -26 dB`, >5 kHz chime) |
| `exp-chart-pop-01` | [exp-chart-pop-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-chart-pop-01.mp3) | `card-tick` | `0.344` | `-70.0` *(1)* | `-19.5` | `-2.3` | `0` | `20` | `ok` |
| `exp-paper-slide-01` | [exp-paper-slide-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-paper-slide-01.mp3) | `ambient-transition` | `0.553` | `-15.1` | `-26.4` | `-7.3` | `1` | `56` | `needs_human_audition` (`midBand -26.4 < -26 dB`) |
| `exp-air-whoosh-01` | [exp-air-whoosh-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-air-whoosh-01.mp3) | `ambient-transition` | `0.499` | `-16.2` | `-23.1` | `-5.1` | `0` | `32` | `ok` |
| `exp-earth-settle-01` | [exp-earth-settle-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-earth-settle-01.mp3) | `mechanism` | `0.870` | `-15.5` | `-26.9` | `-6.0` | `1` | `88` | `needs_human_audition` (`midBand -26.9 < -26 dB`) |
| `exp-water-flow-01` | [exp-water-flow-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-water-flow-01.mp3) | `mechanism` | `0.997` | `-16.2` | `-22.5` | `-3.1` | `0` | `48` | `ok` |
| `exp-water-drip-01` | [exp-water-drip-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-water-drip-01.mp3) | `mechanism` | `0.067` | `-70.0` *(1)* | `-9.0` | `-2.3` | `1` | `56` | `ok` |
| `exp-mechanical-latch-01` | [exp-mechanical-latch-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-mechanical-latch-01.mp3) | `mechanism` | `0.218` | `-70.0` *(1)* | `-27.7` | `-2.3` | `1` | `56` | `needs_human_audition` (`midBand -27.7 < -26 dB`) |
| `exp-electric-pulse-01` | [exp-electric-pulse-01.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/sfx-library/explainer/exp-electric-pulse-01.mp3) | `mechanism` | `1.200` | `-16.3` | `-21.2` | `-2.7` | `1` | `96` | `ok` |

*(1) Clips `<0.40s` after trailing-silence trim fall below EBU R128's `400 ms` momentary gating window (`ebur128` returns `-70.0`); validated instead via `volumedetect` broadband mean (`[-24, -6] dBFS`) + `midBand >= -26 dB` + `truePeak <= -1.0 dBTP`.*

### A2. Curated Music Beds (`8` New `90s` Tracks · `studio/data/audio-beds/explainer/` · `/v1/music` Plan-Metered)

| ID | File | Mood | Dur (s) | LUFS | `200 Hz–5 kHz` Mean (dB) | True Peak (dBTP) | `>2s` Silences | Credit Cost | Gate Status |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| `exp-calm-02` | [exp-calm-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-calm-02.mp3) | `calm` | `80.803` | `-18.5` | `-22.7` | `-2.3` | `0` | Plan-metered | `needs_human_audition` (`dur 80.8s`, `0.2s` under `81s` after `7.3s` dead-tail trim) |
| `exp-calm-03` | [exp-calm-03.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-calm-03.mp3) | `calm` | `88.618` | `-18.3` | `-21.7` | `-4.9` | `0` | Plan-metered | `ok` |
| `exp-mysterious-02` | [exp-mysterious-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-mysterious-02.mp3) | `mysterious` | `89.720` | `-17.7` | `-23.9` | `-2.2` | `0` | Plan-metered | `ok` |
| `exp-mysterious-03` | [exp-mysterious-03.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-mysterious-03.mp3) | `mysterious` | `89.197` | `-18.3` | `-21.7` | `-3.1` | `0` | Plan-metered | `ok` |
| `exp-tense-02` | [exp-tense-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-tense-02.mp3) | `tense` | `89.235` | `-18.2` | `-27.0` | `-2.4` | `0` | Plan-metered | `ok` |
| `exp-tense-03` | [exp-tense-03.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-tense-03.mp3) | `tense` | `89.639` | `-18.5` | `-24.5` | `-1.8` | `0` | Plan-metered | `ok` |
| `exp-inspirational-02` | [exp-inspirational-02.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-inspirational-02.mp3) | `inspirational` | `89.221` | `-18.2` | `-23.1` | `-7.6` | `0` | Plan-metered | `ok` |
| `exp-inspirational-03` | [exp-inspirational-03.mp3](file:///D:/Study%20Material/7AI-PATH_B_P3_T3_BE/studio/data/audio-beds/explainer/exp-inspirational-03.mp3) | `inspirational` | `89.859` | `-18.2` | `-22.3` | `-2.4` | `0` | Plan-metered | `ok` |

---

## Test & Verification Results

```text
> npx tsx scripts/build-audio-library.ts --category kids-explainer
[moratorium-guard] Refusing '--category kids-explainer' while Path B moratorium is active. Pass '--allow-deferred' only after P4-T1 lifts the moratorium.
Exit code: 1

> npx tsx scripts/build-audio-library.ts --category explainer --dry-run
[dry-run] category=explainer kind=all http_calls=0
[dry-run] SFX: count=15 cached=0 pending=15 totalDuration=12.8s estCreditsAll=512 estCreditsPending=512
[dry-run] Music: count=8 cached=0 pending=8 totalDuration=720s (plan-metered /v1/music, force_instrumental=true, music_length_ms=90000)

> npx tsx scripts/build-audio-library.ts --category explainer   # Immediate re-run
[build-audio-library] 100% cached (15 SFX, 8 music). http_calls=0 credits_spent=0

> npm run typecheck   # tsc --noEmit -> 0 errors
> npm run lint        # eslint . -> 0 errors, 0 warnings
> npm run build       # tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json -> 0 errors

> npx vitest run src/audio-bed/ src/agents/audio-director/
 ✓ src/audio-bed/long-form-license.test.ts (5 tests)
 ✓ src/audio-bed/client.test.ts (11 tests)
 ✓ src/agents/audio-director/audio-director.test.ts (4 tests)
 ✓ src/audio-bed/sfx-library.test.ts (4 tests)
 Test Files  4 passed (4)
      Tests  24 passed (24)

> npx tsx scripts/verify-audio-beds.ts
13/13 tracks PASS (5 YouTube Audio Library + 8 explainer ElevenLabs tracks: I=-18.5..-17.7 LUFS, TP=-7.60..-1.50 dBTP)

> git grep -n -E "NIYT|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK" -- src/ scripts/build-audio-library.ts
0 matches in any file created or modified by P3-T3 (pre-existing hits only in multimodal-critic.test.ts, llm/canary.ts, packaging/build.test.ts, llm-retry-guard.test.ts).
```

---

## Deviations from Spec

1. **Scoped Pre-Flight Handling**: Because the active `ELEVENLABS_KEY` is a scoped key lacking `user_read` (`HTTP 401 missing_permissions: user_read` on `/v1/user/subscription`), `runPreflightSubscriptionCheck` distinguishes `missing_permissions: user_read` from `invalid_api_key` and falls through to the live endpoint permission gate (`0` retries on `401/403`).
2. **`/v1/music` Payload**: `seed` was omitted from `POST /v1/music` requests because ElevenLabs restricts `seed` to `composition_plan` requests in prompt mode; receipts record `seed: null`.
3. **FFmpeg `--reprocess-local` & `alimiter=level=0`**: Added `--reprocess-local` (`$0` API cost) to re-normalize cached MP3s using `alimiter=level=0:limit=0.75` (disabling FFmpeg's default auto-makeup gain), trim `exp-calm-02`'s `7.3s` trailing dead air (`silences=0`), and accurately gate `<0.40s` short transients where EBU R128 returns `-70 LUFS`.
4. **Honest `needs_human_audition` Preservation**: `6` SFX clips and `exp-calm-02` (`80.803s`) remain marked `needs_human_audition` in their receipts and Audition Sheet rather than relaxing acoustic thresholds.

---

## Sign-Off

- Task Objective: Met (`explainer` Pack A live + `kids-explainer` Pack B deferred/blocked)
- Schema Impact: None (local disk assets + receipts only)
- Business Logic: Preset-scoped selection + `$0.00` runtime SFX/music lookup + fallback verified
- Tests: Passing (`typecheck`, `lint`, `build`, `24/24` Vitest tests, `13/13` `verify-audio-beds.ts`, `0`-call re-run)
- `STATUS.md` / `docs/NORTH_STAR.md`: Untouched
- Ready for Integration: Yes
