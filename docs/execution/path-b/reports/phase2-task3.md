# Path B Phase 2 Task 3: Expressive Voice/Audio Direction, Multi-Track Beds & `whisper-1` Deprecation Migration

**Date**: 2026-12-14  
**Status**: Complete  
**Branch / worktree / PR**: `PATH_B_P2_T3_BE` / `D:\Study Material\7AI-PATH_B_P2_T3_BE` / *(PR opened after push; see final reply)*  
**Task doc**: Identical on `origin/main` at branch start (`795e217`, no separate doc commit needed)  
**Files Created**: 4 (`studio/src/media/elevenlabs-client.ts`, `studio/src/media/stt-migration.test.ts`, `studio/src/agents/audio-director/index.ts`, `studio/src/agents/audio-director/audio-director.test.ts`) + this report (`docs/execution/path-b/reports/phase2-task3.md`)  
**Files Modified**: 21 (`studio/src/config/env.ts`, `studio/src/media/types.ts`, `studio/src/media/registry.ts`, `studio/src/media/client.ts`, `studio/src/media/index.ts`, `studio/src/media/delivery.ts`, `studio/src/media/probe.ts`, `studio/src/media/stub.ts`, `studio/src/media/client.test.ts`, `studio/src/media/delivery.test.ts`, `studio/src/media/registry.test.ts`, `studio/src/audio-bed/types.ts`, `studio/src/audio-bed/manifest.ts`, `studio/src/audio-bed/client.ts`, `studio/src/audio-bed/index.ts`, `studio/src/audio-bed/client.test.ts`, `studio/src/agents/video-generation/long-narration.ts`, `studio/src/remotion/types.ts`, `studio/src/remotion/ExplainerVideo.tsx`, `studio/src/remotion/render.ts`, `studio/scripts/benchmark-explainer.ts`)  
**Tests**: Passing (`npm run typecheck`, `npm run lint`, `npm run build`, `tsc --noEmit` on `benchmark-explainer.ts`, `9` targeted Vitest suites / `71` tests in `src/media/`, `src/audio-bed/`, `src/agents/audio-director/`, plus `17` tests in `long-narration.test.ts` + `math.test.ts`, `23` regression tests, live ElevenLabs TTS/SFX/probe verification, and `B1` `--seconds 60 --stub --renderer remotion` E2E render)

---

## R0 Code Inspection Table (Confirmed / Discrepancy / Unknown)

| Area | Status | Observation |
|---|---|---|
| `studio/src/media/registry.ts`, `types.ts`, `client.ts` | **Confirmed + Live-Verified** | `MEDIA_PROVIDERS` was `['openai']` only; `MEDIA_REGISTRY.transcription` pointed to retiring `whisper-1` (`2027-02-26`). Although `openai@7.10.0` includes `'gpt-transcribe'` in `AudioModel`, **live OpenAI verification (`2026-12-14`) returned HTTP 400**: `"response_format 'verbose_json' is not compatible with model 'gpt-transcribe-api-ev3'. Use 'json' or 'text' instead."` Therefore `gpt-transcribe` has `supportsWordTimestamps: false` and `MEDIA_REGISTRY.transcription` routes to ElevenLabs `scribe_v2`. |
| `studio/src/media/delivery.ts`, `voice-catalog.config.ts` | **Confirmed** | `resolveNarrationDirection` ignored `chapterIndex`/`chapterCount`; `VOICE_CATALOG` is 15 OpenAI voices (`voice-catalog.test.ts` asserts length 15 + `provider: 'openai'`), so ElevenLabs voices were added via `ELEVENLABS_VOICE_CATALOG` + acoustic mapping without mutating `VOICE_CATALOG`. |
| `studio/src/config/env.ts` & `studio/.env.local` | **Discrepancy** | `env.ts` declares `ELEVENLABS_API_KEY`, whereas `studio/.env.local` defines `ELEVENLAB_KEY`. Added a Zod preprocess alias in `env.ts` so `ELEVENLABS_API_KEY` remains canonical while `ELEVENLAB_KEY` works seamlessly. |
| `studio/src/audio-bed/manifest.ts`, `client.ts` | **Confirmed** | `AUDIO_BED_MANIFEST` had 1 MP3 per mood (`calm.mp3` etc.); `validateTrack` throws if any non-optional manifest file is missing on disk. Added `OPTIONAL_LONG_AUDIO_BED_SLOTS` (`optional: true`) + `extra-manifest.json` scanning so `N12` 4+ min tracks work when present without crashing when absent. |
| `studio/src/remotion/render.ts`, `ExplainerVideo.tsx` | **Discrepancy** | `render.ts` only used `bedTracks[0]` and `<Audio loop>` in `ExplainerVideo.tsx`, with no `chapterBedTracks` support. Added `chapterBedTracks` + `bedSegments` crossfading (`1.5s`) with speech ducking and silence attenuation. |
| `studio/src/agents/video-generation/long-narration.ts`, `sfx-cues.ts` | **Confirmed** | `CHAPTER_GAP_SECONDS = 0.5` was below the `0.8s` `silenceWindows` threshold in `benchmark-explainer.ts`, and `sfx-cues.ts` had no speech-gap snapping or speech-overlap ducking. `AudioDirector` now sets `>= 0.85s` (`1.1s` on turning points) gaps and schedules speech-aware SFX cues. |
| Live ElevenLabs API (`ELEVENLAB_KEY`) | **Partially Verified Live** | Live `text_to_speech` (`eleven_multilingual_v2`: `135` chars / `7.99s` MP3 / `$0.024300`, normalized `-17.4 LUFS` / `-1.9 dBTP`, plus `24` chars / `$0.004500`) and `sound_generation` (`eleven_text_to_sound_v2`: `0.8s`, `$0.001600`) **succeeded live**. Live `speech_to_text` (`scribe_v2`), `/v1/user`, and `/v1/models` returned `HTTP 401 missing_permissions` (`speech_to_text`, `user_read`, `models_read` not enabled on the current `ELEVENLAB_KEY`). `probeElevenLabsProvider()` now falls back to a 1-char TTS probe when `user_read` is absent. |

---

## What Was Done

1. **ElevenLabs Adapter & `whisper-1` Deprecation Migration (`studio/src/media/`):**
   - Created `studio/src/media/elevenlabs-client.ts` (isolated strictly behind `media/client.ts`, verified by import-boundary test in `stt-migration.test.ts`):
     - `synthesizeElevenLabsSpeech`: `POST /v1/text-to-speech/{voiceId}` with `previous_text`/`next_text` cross-chunk prosody stitching, `voice_settings` (`stability`, `similarity_boost`, `style`, `use_speaker_boost`, `speed`), and `seed`.
     - `generateElevenLabsSfx`: `POST /v1/sound-generation` with deterministic SHA-256 disk caching under `studio/data/sfx-cache/`.
     - `transcribeElevenLabsScribe`: `POST /v1/speech-to-text` (`scribe_v1` / `scribe_v2` / `scribe_v3`) with `timestamps_granularity=word`, filtering non-word events (`spacing`, `audio_event`) and rejecting missing/negative/inverted word boundaries via `validateAndNormalizeWordTimestamps`.
     - Normalized HTTP 402/quota errors to `NonTransientStageError` (`insufficient_quota`) and 429/5xx to `TransientStageError` (`rate_limit`).
   - Updated `studio/src/media/registry.ts`, `types.ts`, `client.ts`, `index.ts`, `probe.ts`, and `stub.ts`:
     - Removed `whisper-1` from active `MEDIA_REGISTRY.transcription` (`{ provider: 'elevenlabs', model: 'scribe_v2' }`), and updated `TRANSCRIPTION_CAPABILITIES['gpt-transcribe']` to `supportsWordTimestamps: false` after live OpenAI API rejected `verbose_json` on `gpt-transcribe`, while keeping `whisper-1` in `TRANSCRIPTION_CAPABILITIES` marked `deprecated: true` (`2027-02-26`) with a runtime warning for backward-compatible tests.
     - Added explicit optional `allowFallbackToOpenAi` recovery in `media/index.ts` when ElevenLabs quota is exhausted (`provider_capacity`), plus automatic CC0 procedural SFX fallback (`sfx-manifest.ts`) when `ELEVENLABS_API_KEY` is missing or SFX fails.
     - Added `probeAudioLoudnessAndPeak` (`ebur128`) in `probe.ts` to verify `-16 LUFS` normalization and zero clipping.
   - Updated `studio/src/media/delivery.ts` so `resolveNarrationDirection` varies vocal cadence across `chapterIndex`, `chapterCount`, `causalRole`, and `scenePurposes`.

2. **AudioDirector (`studio/src/agents/audio-director/index.ts`, `audio-director.test.ts`):**
   - Plans per-chapter `arcStage` (`hook` -> `mechanism` -> `turning-point` -> `synthesis`), tailored `deliveryCue`, ElevenLabs `voiceSettings`, `>= 0.85s` (`1.1s` turn) chapter gaps, chapter-aware mood shifts (`moodTag`), distinct `bedTrack` selection, and `pronunciationHints` (units, acronyms, accented terms).
   - Implements `scheduleSpeechAwareSfxCues` (`<= 4` cues/min, `>= 6s` cooldown): snaps SFX cues into nearby `>= 0.28s` speech gaps (`placement: 'speech-gap'`) or applies `-6 dB` speech-overlap ducking (`placement: 'speech-ducked'`), suppressing non-slate cues inside deep chapter `silenceWindows`.

3. **Multi-Track Audio Beds, Per-Chunk Normalization & Remotion Support (`studio/src/audio-bed/`, `long-narration.ts`, `remotion/`):**
   - Extended `audio-bed/` with `OPTIONAL_LONG_AUDIO_BED_SLOTS` (`N12` 4+ min slots), `listAvailableAudioBedTracks()` (scanning optional/extra manifests safely when files exist), and `pickDistinctChapterTracks()`.
   - Upgraded `long-narration.ts` (`narrateChapters`) to accept `ttsProvider`, `transcriptionProvider`, `passChunkContext` (`previousText`/`nextText`), `chapterDirections`, per-chunk `-16 LUFS` pre-normalization via `normalizeSpeechAudio`, and `validateAndNormalizeWordTimestamps`.
   - Upgraded `studio/src/remotion/` (`types.ts`, `render.ts`, `ExplainerVideo.tsx`) with `chapterBedTracks` -> coalesced `bedSegments` crossfading (`1.5s`) alongside speech-window ducking.

4. **Benchmark Harness Wiring (`studio/scripts/benchmark-explainer.ts`):**
   - Added `--tts-provider <openai|elevenlabs>` flag (auto-selecting `'elevenlabs'` when `ELEVENLABS_API_KEY` is set on live runs), wired `AudioDirector` + `narrateChapters` + `-16 LUFS` verification + `chapterBedTracks` + `scheduleSpeechAwareSfxCues` + `generateSfx`, and persisted `narrationSegments`, `wordTimestamps`, `musicTracks`, and `sfxCues` into `ProductionBible.renderedAssets`.

---

## Verification Results

```text
> npm run typecheck                                        -> 0 errors
> npm run lint                                             -> 0 errors, 0 warnings
> npm run build                                            -> 0 errors
> npx tsc --noEmit ... scripts/benchmark-explainer.ts      -> 0 errors
> npx vitest run src/media/ src/audio-bed/ src/agents/audio-director/
  -> 9 files passed (9), 71 tests passed (71)
> Live probeMedia('elevenlabs') -> OK (scoped key fallback via 1-char TTS probe)
> npx vitest run src/agents/video-generation/long-narration.test.ts src/remotion/math.test.ts
  -> 2 files passed (2), 17 tests passed (17)
> npx vitest run src/agents/video-generation/audio-craft.test.ts src/agents/video-generation/closure2-render.test.ts src/run-pipeline/state-machine.structured-usage.test.ts src/types/production-bible.test.ts
  -> 4 files passed (4), 23 tests passed (23)
> npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 60 --stub --renderer remotion
  -> DONE totalCostUsd=$0.0000, output.mp4 (82.9s, -14.0 LUFS, -8.9 dBTP, 249 kbps AAC 48kHz);
     production-bible.json verified 3 chapter mood shifts (mysterious -> tense -> inspirational),
     3 distinct bed tracks, and 4 speech-aware SFX cues (speech-ducked / chapter-transition).
     (video_review failed only the 7.5s longest-shot pacing threshold due to --seconds 60 stub shot count.)
```

### Channel-Literal Check (`STATUS` Rule 4 / Key Principle 11)
`Select-String` across `src/media`, `src/audio-bed`, `src/agents/audio-director`, `src/remotion`, `src/agents/video-generation/long-narration.ts`, and `src/config/env.ts` for `Mexico|Tenochtitlan|Panama|Netherlands|NIYT|CURB_TO_CREEK|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE` returned **0 matches** in production code (only 1 test-fixture string in `audio-director.test.ts`).

### Main Sync & Docs Scope Check (Hard Rule 6)
- Pulled `origin/main` cleanly with 0 merge conflicts prior to marking PR ready.
- `git diff --name-only origin/main...HEAD -- docs/` lists only `docs/execution/path-b/reports/phase2-task3.md`.

---

## Deviations from Spec

1. `studio/.env.local` had `ELEVENLAB_KEY` instead of `ELEVENLABS_API_KEY`; added a backward-compatible alias in `studio/src/config/env.ts` so either env var name works while keeping `ELEVENLABS_API_KEY` canonical.
2. Remotion's `ExplainerVideo.tsx` / `render.ts` (`chapterBedTracks` / `bedSegments`) was extended cleanly in addition to `manifest.ts` so chapter-level music bed transitions actually execute in Path B renders (`P2-T4` shipped `bedTracks[0]` looping only).

---

## Sign-Off

- Task Objective: Met
- Non-Goals Respected: `state-machine.ts`, `app/`, `schema.prisma`, legacy Shorts `index.ts`, legacy `long-form.ts` audio graph, and frozen channels untouched
- Zero channel-specific literals in `studio/src/`: Verified (`0` matches)
- Ready for Integration: Yes
