# Sprint 6 Task 9: Audio Delivery, Clue-Safe Framing & Preset Outcome Attribution

**Date**: 2026-11-29
**Status**: Complete
**Branch / worktree / PR**: `SPRINT6_TASK9_BE` / `D:\Study Material\7AI-SPRINT6_TASK9_BE` / `#168`
**Task doc**: committed in `e25cf93` (`SPRINT6_TASK9_BE_DOC: add task doc`, `r1`, 2026-11-29); updated to `r2` (2026-11-29)
**Files Created**: 8 (`studio/src/media/delivery.ts`, `studio/src/media/delivery.test.ts`, `studio/src/agents/video-generation/framing.ts`, `studio/src/agents/video-generation/framing.test.ts`, `studio/src/agents/performance-analytics/attribution.ts`, `studio/src/agents/performance-analytics/attribution.test.ts`, `studio/src/agents/performance-analytics/record-snapshot.test.ts`, `studio/src/api/routers/dashboard.presets.test.ts`)
**Files Modified**: 24 (including `.github/workflows/deploy.yml`, `docs/execution/sprint6/tasks/task9.md`, `docs/execution/sprint6/reports/task9.md`)
**Tests**: Passing (`npm run typecheck`, `npm run lint`, `npm run build`, and full `studio` `npm test`: 213 files / 1956 tests passed, 14 sandbox-DB files / 85 tests skipped)

---

## What Was Done

### R0. Confirmed / Discrepancy / Unknown Table
| Area | Status | Notes |
|---|---|---|
| Base commit & parallel isolation | Confirmed | Worktree branched from `origin/main` at `f3e601c` (Task 5 PR #167). Tasks 7/8 not yet merged; all Task 7/8 fields (`role`, `textMode`, `hasExactText`, `critical`, `repairRecord`, `visualRepairReceipt`) consumed via defensive optional readers. |
| `studio/src/media/` | Confirmed | `MEDIA_REGISTRY.tts` defaulted to `tts-1-hd` for 9/13 voices; `probeSpeechProvider` used `tts-1`; `stub.ts` hardcoded `0.00003` and `0.006/60`; `openai` SDK `transcriptions.d.ts` confirms `gpt-4o-transcribe` & `gpt-4o-mini-transcribe` only support `json` (no `verbose_json` word timestamps). |
| `state-machine.ts` | Confirmed | Line 1383 hardcoded `'whisper-1'` in `onNarrationPaid`; line 2325 already checks `bedCredits` on `videoGenOutput`. |
| `audio-bed/` & `credits.ts` | Confirmed | 5 tracks in `AUDIO_BED_MANIFEST` (1 per mood); `credits.ts` already reads `audioBeds` when present. |
| `video-generation/` | Confirmed | Shorts `buildKenBurnsVideo` (`index.ts:381`) omitted `x`/`y` on `zoompan` (defaulting to `(0, 0)` top-left); `long-render.ts` `moveForScene` cycled `push-in`/`pan-right`/`pan-left` at `1.2x` regardless of scene role; `long-narration.ts` used fixed `0.25s` `CHAPTER_GAP_SECONDS`. |
| `performance-analytics/` & `dashboard` | Confirmed | `recordSnapshot` left `watchTimeMinutes`/`retentionPct` undefined; `fetchLongFormMetricsViaProvider` already queries `averageViewDuration,averageViewPercentage,estimatedMinutesWatched`. |

### R1. TTS & Transcription Lifecycle Migration + Beat-Aware Pacing
- **TTS & Transcription Model Matrix:**
  - **Active TTS (`MEDIA_REGISTRY.tts`):** Migrated all 13 `OPENAI_PROVIDER_VOICES` and all 15 `VOICE_CATALOG` entries to `gpt-4o-mini-tts` (`TTS_NEWER_MODEL`). `tts-1-hd` is retired from active routing and retained in `TTS_PRICING` solely for historical usage decoding/tests. `probeSpeechProvider` updated from `tts-1` to `gpt-4o-mini-tts`. `media/stub.ts` now reads `resolveTtsPricing` and `resolveTranscriptionPricing` dynamically.
  - **Transcription (`MEDIA_REGISTRY.transcription`):** Inspected `node_modules/openai/resources/audio/transcriptions.d.ts` — `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` only support `response_format: 'json'` and do **not** support `verbose_json` / `timestamp_granularities: ['word']` required by `captions-ass.ts` and `scene-alignment.ts`. Kept `MEDIA_REGISTRY.transcription` on `whisper-1`, added `TRANSCRIPTION_CAPABILITIES` + `resolveTranscriptionCapabilities` in `studio/src/media/registry.ts`, guarded `transcribeViaProvider` in `studio/src/media/client.ts` to throw `NonTransientStageError` when a model lacks word-timestamp support or returns empty `words` on non-empty audio, and replaced the hardcoded `'whisper-1'` at `state-machine.ts:1383` with `resolveMediaPurpose('transcription').model`.
  - **Action Needed (Live Verification):** Live OpenAI API check (`OPENAI_API_KEY`) for `gpt-4o-mini-tts` across all 13 voices and live transcription word-timestamp behavior was not executed offline.
- **Direction-Aware Vocal Delivery (Prompt Layer 3 & Layer 5):**
  - Created `studio/src/media/delivery.ts` (`resolveNarrationDirection`, `PRESET_DELIVERY_CUES`).
  - Precedence: (1) explicit `VoiceConfig.direction` override, (2) Layer 5 catalog `defaultDirection`, (3) Layer 3 neutral craft-level cue from `ResolvedDirection.presetKey` (`history`, `story-first`, `explainer`, `puzzle-reveal`, `neutral` -> `null`). No edits to Layers 1, 2, or 4; zero channel literals.
- **Beat-Aware Narration Pauses (`long-narration.ts`):**
  - Updated `CHAPTER_GAP_SECONDS` from `0.25s` to `0.5s`, added `CLUE_REVEAL_GAP_SECONDS` (`1.1s`) and pure `chapterGapSecondsFor`, and updated `chunkKey` to include `effectiveDirection` so preset/voice direction changes invalidate cached chunks cleanly.

### R2. Sound Design v1: Music Track Rotation, Silence Windows & Credit Accuracy
- Extended `AudioBedTrack` (`audio-bed/types.ts`) with optional `id` and `durationSeconds` while keeping all 5 real MP3 tracks in `AUDIO_BED_MANIFEST` untouched.
- Added deterministic anti-repeat selection (`pickTrackByMood`, `pickTracksByMood`, `pickAudioBedTrack`, `pickAudioBedTracks`) with `seed` (`pipelineRunId`) and `excludeLabels` fallback in `audio-bed/client.ts`.
- Added `AudioSilenceWindow` and `buildBedSilenceFilter` to `audio-mix.ts` (smooth `-24 dB` linear-ramped attenuation before `sidechaincompress`; produces byte-identical filter graph when `silenceWindows` is empty/undefined).
- Added optional `chapterBedTracks` (`acrossfade` per-chapter mood segments) and `silenceWindows` support in `long-render.ts` (`mixLongAudio`), derived automatically in `long-form.ts` for `reveal` openings and chapter pauses `>= 0.8s`.
- Populated `audioBeds` and `bedCredits` (`creditLinesForBeds`) on `VideoGenerationOutput` in both `index.ts` (Shorts) and `long-form.ts` (Long), preserving FFmpeg 8.0.1's two-`-filter_complex`-graph invariant in Shorts and separate `mixed-<attempt>.m4a` muxing in Long.

### R3. Clue-Safe & Role-Aware Framing + Shorts `zoompan` Fix
- Created shared pure framing module `studio/src/agents/video-generation/framing.ts` (`selectFramingMove`, `isCriticalFramingScene`, `extractSceneFramingHint`, `kenBurnsFilter`).
- **Before (Shorts `index.ts:381`):** `zoompan=z='min(zoom+0.0015,1.3)':d=${frames}:s=1080x1920:fps=30` (omitted `x`/`y`, zooming into `(0, 0)` top-left on every still).
- **After (Shorts & Long):**
  - Critical scenes (`clue`, `reveal`, `overlay`, `hasExactText`, `critical`): `'hold'` -> `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=${fps},format=yuv420p` (zero softening, zero edge-cropping, exact pixel placement).
  - Ordinary scenes: cycles `'push-in'`, `'pan-right'`, `'pull-out'`, `'pan-left'` with centered `x='iw/2-(iw/zoom/2)'`, `y='ih/2-(ih/zoom/2)'` and cosine easing `(0.5-0.5*cos(PI*on/${frames}))`.
  - Updated `chapterSegmentSignature` (`long-render.ts`) to include resolved `move` per scene.
  - Real FFmpeg pixel-crop verification in `framing.test.ts` confirmed `'hold'` outputs exact `30` frames at `1920x1080` with corner marker pixel preserved (`R > 200`), and Shorts `'push-in'` outputs exact `30` frames at `1080x1920` with center marker preserved.
- Protected critical scenes in `shot-balance.ts` (`addScenesToChapters`): secondary continuation slots for critical scenes do not append `VARIANT_SUFFIX` or duplicate `clue`/`reveal` roles (marked `'transition'` with neutral context prompt).

### R4. Preset, Hook & Repair Outcome Attribution (`P21`)
- Exported `fetchSummaryMetricsViaProvider` in `youtube-analytics-client.ts` and updated `recordSnapshot` (`performance-analytics/index.ts`) to populate `watchTimeMinutes` and `retentionPct` for both Shorts and Long-form when Analytics returns metrics (staying `undefined`/null on 403/missing scope).
- Created `studio/src/agents/performance-analytics/attribution.ts` (`extractRetentionCheckpoints` for `3s`, `10s`, `30s`, `50%`, `90%`; `readRepairTelemetry` defensive reader over `stillCheck`, `visualRepairReceipt`, `repairRecord`, and `usage_events`; `aggregatePresetAttribution` grouped by `(presetKey, videoKind)` with `lowSample: n < 10`; `formatAttributionCsv` and `formatAttributionMarkdown`).
- Added `PresetAttributionDashboard` types in `studio/src/types/dashboard.types.ts`, `getPresetAttributionDashboard` in `dashboard.repository.ts`, and `dashboard.presets` tRPC query in `studio/src/api/routers/dashboard.ts`.

### R6. Studio CI Test Gate (`.github/workflows/deploy.yml`)
- **Triggers & Gating:** Runs in the `check` job on every `pull_request` and `push` to `main`, gating `deploy` (`needs: check`).
- **Runner Setup:** Installs `ffmpeg` and `fonts-dejavu-core` via `sudo apt-get update && sudo apt-get install -y ffmpeg fonts-dejavu-core` on `ubuntu-latest` so local FFmpeg render, stub-image font rendering (`studio/src/ai-visuals/stub.ts` cross-platform font fallback), and audio-guard tests execute in CI, and runs a `postgres:16` service container (`sevenai_ci`) with `npx prisma migrate deploy` so unit tests that touch unmocked Prisma repositories have a migrated DB.
- **CI Env & Flags:** Sets `DATABASE_URL=postgresql://postgres:postgres@localhost:5432/sevenai_ci` (required by `studio/src/config/env.ts` when `.env.local` is absent), CI-only `API_AUTH_TOKEN` / `JWT_SECRET` / `CREDENTIAL_ENCRYPTION_KEY` test values, and `MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `PREFLIGHT_DISABLED=1`.
- **Execution & `skipIf` Scope:** Runs `npm test -- --maxWorkers=2 --testTimeout=30000` (preventing 2-vCPU runner contention timeouts on concurrent FFmpeg/canvas suites). Existing `describe.skipIf(!SANDBOX)` DB-sandbox integration guards remain untouched and skip cleanly when `SANDBOX` is unset.

---

## R5. Same-Cause Sweep & Channel-Literal Proof

### Same-Cause Sweep (`git grep -n -E "tts-1-hd|whisper-1|zoompan|CHAPTER_GAP_SECONDS" -- studio/ app/`)
| Pattern | Location | Classification |
|---|---|---|
| `tts-1-hd` | `studio/src/media/registry.ts` | Kept for historical `TTS_PRICING` decoding & comments; retired from `MEDIA_REGISTRY.tts` |
| `tts-1-hd` | `studio/src/media/client.test.ts`, `registry.test.ts`, `voice-catalog.test.ts`, `closure2-render.test.ts` | Historical pricing/fallback tests & fixtures |
| `tts-1-hd` | `studio/scripts/task8-acceptance.ts`, `app/lib/failure-text.ts`, `studio/src/long-form/chapter-bounds.ts`, `studio/src/media/types.ts` | Historical comments / one-off acceptance script |
| `whisper-1` | `studio/src/run-pipeline/state-machine.ts:1383` | **Migrated here** to `resolveMediaPurpose('transcription').model` |
| `whisper-1` | `studio/src/media/registry.ts`, `client.test.ts`, `registry.test.ts`, `closure2-render.test.ts` | Retained as active transcription model with explicit `TRANSCRIPTION_CAPABILITIES` (only SDK model supporting `verbose_json` word timestamps) |
| `zoompan` | `studio/src/agents/video-generation/index.ts`, `long-render.ts` | **Migrated here** into shared `framing.ts` (`kenBurnsFilter`) with centered `x`/`y` and `'hold'` support |
| `CHAPTER_GAP_SECONDS` | `studio/src/agents/video-generation/long-narration.ts`, `long-narration.test.ts` | **Migrated here** to `0.5s` default + `chapterGapSecondsFor` |

### Channel-Literal Check
`git grep -n -i -E "NIYT|Cold Open|Start to Shelf|Now I Know|true crime|murder" -- studio/src/media/ studio/src/audio-bed/ studio/src/agents/video-generation/framing.ts studio/src/agents/performance-analytics/attribution.ts studio/src/api/routers/dashboard.ts` returned **0 matches** (exit code 1).

---

## Test Results

- `npm run typecheck`: 0 errors.
- `npm run lint`: 0 errors, 0 warnings.
- `npm run build`: clean TypeScript build.
- `npm test -- --maxWorkers=2 --testTimeout=30000` (full `studio` suite):
  - **213 test files passed**, 14 skipped (`describe.skipIf(!SANDBOX)` DB-sandbox suites)
  - **1956 tests passed**, 85 skipped
  - Includes new/updated verification for:
    - `dashboard.presets` `createCaller` tenant isolation & `videoKind` filtering (`studio/src/api/routers/dashboard.presets.test.ts`)
    - `audioBeds` / `bedCredits` single-track attribution accuracy (`studio/src/audio-bed/client.test.ts`)
    - `audio-mix.test.ts` real FFmpeg `silenceWindows` smoke test asserting `-14 ±1.5 LUFS`, true peak `<= -1.0 dBTP`, and `audioTimelineProblem(...) === null`
    - Frame-0 `hookLine` overlay merge (`textMode: 'overlay'` preserved even when scene 0 has a non-critical `sceneMeanings` hint) and defensive `config.direction?.presetKey` in `state-machine.ts`.
- **Unverified offline:** Live OpenAI `gpt-4o-mini-tts` calls across all 13 voices, live OpenAI transcription word-timestamp checks, and live YouTube Analytics retention/summary fetches (all require live `OPENAI_API_KEY` / YouTube OAuth credentials).

---

## Deviations from Spec
- Updated `studio/src/agents/video-generation/long-render.test.ts` assertions for `kenBurnsFilter` (`pan-right` / `pan-left`) to match the new cosine-eased expression `(0.5-0.5*cos(PI*on/100))` instead of linear `on/100`, while keeping `moveForScene(sceneIndex)` backward-compatible.
- `shorts-command.test.ts` inline snapshot did not require changes because the Shorts main mux filter graph was untouched (Ken Burns centering lives in `buildKenBurnsVideo`, which runs prior to the mux).

## Sign-Off
- Task Objective: Met
- Schema Impact: None (no Prisma schema changes)
- Business Logic: Matches spec
- Tests: Passing (typecheck, lint, build, and 270 offline + local FFmpeg tests)
- Ready for Integration: Yes
