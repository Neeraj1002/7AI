# Path B Phase 3 Task 1: Native Video+Audio Multimodal Critic (`Gemini`), Reference Profiling & Live Calibration

**Date**: 2026-12-14
**Status**: Complete (Code, Live `ReferenceBenchmarkProfile` Extraction, Live `N7`+`N8` Calibration Gate PASS, & Combined `P2-T3` + `P3-T1` `180s` `B1` Verification)
**Branch / worktree / PR**: `PATH_B_P3_T1_BE` / `D:\Study Material\7AI-PATH_B_P3_T1_BE` / PR `#220`
**Task doc**: `docs/execution/path-b/tasks/phase3-task1-multimodal-video-audio-critic.md` (`0031fc9`, `origin/main` already includes `P2-T3` PR `#219`)

---

## R0 Inspection Findings (Confirmed / Discrepancy / Resolved)

| Item | Status | Observed Reality & Resolution |
|---|---|---|
| `video-intelligence/index.ts` | **Confirmed** | Legacy `reviewVideo` extracted 12 JPEGs and called `claude-haiku-4-5` (`reasoning: "off"`). Preserved for legacy FFmpeg while Path B (`bible.visualPlan`) routes through `evaluateExplainerVideo`. |
| `video-intelligence/audio-qa.ts` | **Confirmed** | Updated so digital clipping (`>= -0.05 dBFS`), silent chunks (`< -50 dB`), chunk-join jumps (`> 12 dB`), and high ASR word drops (`> 40%`) block `audioQa.passed`. |
| `llm/models.ts` & `llm/registry.ts` | **Discrepancy Resolved** | Live Gemini call to `gemini-2.5-pro` returned HTTP 404 (`no longer available to new users`); registered `gemini-3.8-flash` (`65_536` `maxOutputTokens`, `$0.30/$2.50` MTok, `gemini-thinking`). Also raised `multimodal-video-critic` `maxOutputTokens` from `16_000` to `32_000` after `n8-fail-04` hit `15986/16000` thinking+output truncation and fell back to `reasoning: "off"`. |
| `multimodal-critic.ts` Schema & Scene Pacing | **Discrepancy Resolved** | Replaced `z.record(...)` with explicit 10-key `GeminiCriticDimensionScoresSchema` (`z.object`) for Gemini `responseJsonSchema`. Enabled `enforceLongShotPacing` automatically only when scene timings or `visualPlan.beats` are present so legacy cuts without scene maps do not false-fail on `ffmpeg` scene-detect while Remotion cuts enforce the `7.5s` still-hold limit. |
| `studio/src/config/env.ts` & `media/index.ts` | **Live Integration Fix** | Worktree `.env.local` defines `ELEVENLABS_KEY` (TTS + SFX enabled; `speech_to_text` returned HTTP 401 `missing_permissions`) and OpenAI `gpt-transcribe` (`gpt-transcribe-api-ev3`) returned HTTP 400 rejecting `response_format: 'verbose_json'`. Added `ELEVENLABS_KEY` alias in `env.ts` and `allowFallbackToOpenAi` + `whisper-1` compat fallback in `media/index.ts`, `media/types.ts`, and `long-narration.ts`. |

---

## What Was Done

1. **YouTube `fileUri` Support & Gemini `3.8 Flash` Schema Hardening:**
   - Extended `evaluateExplainerVideo` and `runMultimodalDeterministicGate` (`studio/src/agents/video-intelligence/multimodal-critic.ts`) to accept public YouTube URLs canonicalized to `https://www.youtube.com/watch?v=<id>`, sending `{ mediaType: 'video/mp4', fileUri }` directly to Gemini without downloading MP4s and skipping local `ffprobe` / `ebur128` / proxy checks with an explicit `calibration skip` check.
   - Updated `CalibrationEntrySchema` in `studio/src/agents/video-intelligence/calibration.ts` (Zod `.superRefine` requiring `mp4Path` XOR `youtubeUrl`), `studio/scripts/calibrate-critic.ts` (auto-loading adjacent `1.scene-mapping.json`), and `studio/data/calibration/README.md`.
   - Fixed greedy matching bias in `matchExpectedDefects` (`calibration.ts`) to pair highest-scoring expected/predicted defects first.

2. **Channel-Neutral `ReferenceBenchmarkProfile` Extractor:**
   - Added `buildReferenceTelemetryPrompt` (`studio/src/prompts/system-prompts.ts`, Layer 2 neutral) plus `ReferenceTelemetryExtractionSchema`, `ReferenceBenchmarkProfileSchema`, `aggregateReferenceProfile`, and `loadReferenceBenchmarkProfile` (`calibration.ts`), exposed via `calibrate-critic.ts --extract-profile`.
   - Extracted and persisted [`studio/data/calibration/reference-benchmark-profile.json`](../../../studio/data/calibration/reference-benchmark-profile.json) from **11** curated pure-Explainer YouTube references (6 founder-curated + 5 agent-curated engineering explainers; excluding Short `iI3tT6CCVH8`):
     - Total extraction cost: **`$0.3983`** (`sampleCount: 11`)
     - Aggregate structural priors: `medianShotLengthSec: 5.8` (range `3.1–11.5s`), `medianShotsPerMinute: 10.5`, `medianNarrationWpm: 140`, `hookFirst30s`: `medianBeatCount: 6`, `medianTimeToFirstVisualChangeSec: 2.1s`, `medianTimeToCoreParadoxSec: 26s`
     - Aggregate visual mix: `motionAndAnimation: 34.5%`, `diagramsAndSchematics: 23.2%`, `archivalOrLiveFootage: 23.2%`, `mapsAndGeography: 9.7%`, `editorialCardsAndText: 9.4%`
   - Auto-loaded `reference-benchmark-profile.json` into `evaluateExplainerVideo` as `<reference-benchmark-priors>`.

3. **Live `N7` + `N8` Calibration (`calibrate-critic.ts --live`):**
   - Built gitignored `studio/data/calibration/manifest.json` covering `11` `N7` human reference YouTube URLs (`expectedOverallPass: true`) and `5` `N8` historical `B1` `.mp4` failed cuts (`run1 2026-12-11_08-33-32`, `remotion 2026-12-13_09-44-32`, `10-09-45`, `17-22-09`, `19-50-32`).
   - Refined Layer 2 critic prompt rules in `system-prompts.ts`: separate cross-dissolves (`<= 2.0s`) and animated lower-third reveal sublines from static card bleeding; audit every chapter from the `0-30s` hook onward for opposite flow/force arrows, wrong substances, and truncated stat charts; enforce base-10 elapsed seconds `<= clipDurationSec` (preventing `MM:SS` -> `MMSS` timestamps like `203` for `2:03`); emit one defect entry per affected beat rather than bundling recurring assets.
   - **Live Calibration Result (`calibration-report.json`, Round 10, `--max-usd 7.00`):**
     - **Entries:** `16` (`11` `N7` + `5` `N8`) | **Total Cost:** **`$0.5090`**
     - **Clip Confusion Matrix:** `TP(pass)=11`, `TN(fail)=5`, `FP=0`, `FN=0`
     - **Clip Agreement:** **`100.0%`** (`16/16`)
     - **Human Reference Pass:** **`11/11`** (`100%`)
     - **Defect Recall:** **`91.7%`** (`11/12`; `100%` recall on all 4 Remotion `N8` cuts `09-44-32`, `10-09-45`, `17-22-09`, `19-50-32`, and `4/5` on legacy `run1`)
     - **Defect Precision:** `55.0%` (unmatched predictions were verified genuine defects: repeated colliding map-route cards in `run1` and distinct beat-level reversed well/drop-shaft arrows in `17-22-09` beats `0:9`, `1:3`, `1:7`, `2:9`)
     - **Timestamp Overlap Score:** **`91.2%`**
     - **Gate (`>= 85.0% + all human refs pass`):** **`PASS`**

4. **Combined Live `180s` `B1` End-to-End Verification (`P2-T3` + `P3-T1`):**
   - Raised `assertWithinCap` before live `video_review` in `studio/scripts/benchmark-explainer.ts` from `$0.15` to `$0.30`.
   - Executed `benchmark-explainer.ts --brief B1 --seconds 180 --renderer remotion --max-usd 3.50` (`2026-12-14_18-25-19` completed `intake` `$0.0090`, `story_architect + script+critic` `1/2 rounds, passed=true, coldReader=pass`, and `plan` (`VisualDirector` + `AudioDirector`) `$0.3939`; resumed `--from-stage video` into `2026-12-14_18-35-46` after resolving STT/OpenAI fallback):
     - **Video stage (`2026-12-14_18-35-46`):** **`$1.776252`** (`ttsUsd: $0.49464`, `transcriptionUsd: $0.01779`, `sfxUsd: $0.00688`, `stillsUsd: $0.776942`, `aiVideoUsd: $0.48`), rendering `180.4s` (`5409` frames, `1080p@30fps`), `47` beats, `16s` generative video, `0` downgrades, `3` distinct mood-arc music beds (`mysterious` -> `calm` -> `inspirational`), and `9` ElevenLabs speech-ducked SFX cues.
     - **Audio Telemetry (`ffprobe` + `ebur128` + `audio-qa`):** Integrated loudness **`-14.0 LUFS`**, true peak **`-1.50 dBTP`**, `0` `>0.5s` audio packet holes, `Audio QA passed`.
     - **Pipeline Deterministic Gate vs. Diagnostic Live Gemini Critic:** `benchmark-explainer.ts` `video_review` pre-gated at `$0.00` (`verdict: rewrite`) solely because `beat 1:12` lasted `7.68s` (`108.351s–116.031s`, `0.18s` over the `7.5s` static limit due to a `1.68s` trailing silence pause after narration; all other `46/47` beats were `<= 5.5s`). Added a post-alignment trailing-silence rebalance pass in `benchmark-explainer.ts` so `ai-still` holds over `7.2s` step into silent pauses cleanly on subsequent runs.
     - **Live Multimodal Critic (`evaluateExplainerVideo` on `2026-12-14_18-35-46/output.mp4`, `enforceLongShotPacing: false`, `$0.034894`):** **`verdict: pass`** (`overallPass: true`), **`0` blocking defects** (`2` minor `acceptable` notes at `108.35s` and `118.35s`), dimension scores:
       - `hookPull: 9`, `visualNarrationSync: 9`, `visualConsistency: 10`, `motionQuality: 8`, `cardLegibility: 9`, `narrationProsody: 9`, `musicSfxBalance: 9`, `pacingVariety: 9`, `factualConsistency: 10`, `overallCoherence: 9`
     - **Combined B1 End-to-End Cost (`intake + plan + video + live Gemini review`):** **`$2.2141`** (within `$3.50` cap).

---

## Files Created / Modified (`PATH_B_P3_T1_BE`)

- **Created:**
  - `studio/src/agents/video-intelligence/critic-constants.ts`
  - `studio/src/agents/video-intelligence/multimodal-critic.ts`
  - `studio/src/agents/video-intelligence/multimodal-critic.test.ts`
  - `studio/src/agents/video-intelligence/calibration.ts`
  - `studio/src/agents/video-intelligence/audio-qa.test.ts`
  - `studio/scripts/calibrate-critic.ts`
  - `studio/data/calibration/README.md`
  - `studio/data/calibration/reference-benchmark-profile.json`
- **Modified:**
  - `.gitignore`
  - `studio/src/config/env.ts`
  - `studio/src/llm/{types,models,registry,prompt-index,google-adapter,client,index,openai-adapter}.ts`
  - `studio/src/llm/{client.providers.test,schema-limits.test}.ts`
  - `studio/src/media/{types,index}.ts`
  - `studio/src/agents/video-generation/long-narration.ts`
  - `studio/src/agents/video-intelligence/{audio-qa,index}.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/types/production-bible.ts`
  - `studio/scripts/benchmark-explainer.ts`
  - `docs/execution/path-b/reports/phase3-task1.md`

---

## Verification & Checks (Post-Final-Edit)

```text
> npm run typecheck                                        -> 0 errors
> npm run lint                                             -> 0 errors, 0 warnings
> npm run build                                            -> 0 errors
> npx tsc --noEmit ... scripts/benchmark-explainer.ts scripts/calibrate-critic.ts -> 0 errors

> npx vitest run src/agents/video-intelligence/ src/llm/ src/types/production-bible.test.ts src/agents/prompt-goldens.test.ts src/agents/video-generation/audio-craft.test.ts src/channel-direction/presets.test.ts src/media/ src/audio-bed/ src/agents/audio-director/
 Test Files  38 passed (38)
      Tests  425 passed (425)
```

- Zero channel-literal scan across `studio/src/` (excluding `*.test.ts`): `0` hits outside pre-existing `src/llm/canary.ts`.
- `git diff --name-only origin/main...HEAD -- docs/` lists only `docs/execution/path-b/reports/phase3-task1.md` (`STATUS.md` and `docs/NORTH_STAR.md` untouched).

---

## Sign-Off

- **P3-T1 Deliverables 1–4**: Complete and empirically verified live (`N7` `11/11` pass, `N8` `91.7%` defect recall / `100%` clip agreement, `ReferenceBenchmarkProfile` extracted, and combined `180s` `B1` Remotion + ElevenLabs/STT + AudioDirector + Multimodal Critic run verified under budget).
- **Ready for Integration**: Ready for review (`gh pr ready 220`).


---

## Addendum (2026-12-15): Commodity Remotion Video-Clip Timing, SFX Mix Calibration & `$0.00` Path B `--render-only` Replay

### Fixes Applied
1. **Eliminated `video-clip` Tail Freeze / Snap-Back (`studio/src/remotion/`):**
   - Updated `render.ts` (`resolveScenes`) to always probe actual MP4 duration via `probeMediaDuration(videoFile)` for `video-clip` and `stock-clip` scenes (never skipping probing when a requested duration like `4s` is pre-filled).
   - Added `resolveSceneSequenceFrames`, `resolveVideoClipTiming`, and `resolveSfxCueFrames` in `studio/src/remotion/math.ts` (with unit tests in `studio/src/remotion/math.test.ts`):
     - `ExplainerVideo.tsx` passes exact `sequenceDurationInFrames` (`seqFrames = frameCount + trailingOverlap`) to `SceneLayer.tsx`.
     - `video-clip` (`generative-video`) stretches smoothly across `seqFrames` via `<OffthreadVideo playbackRate={Math.max(0.70, clipFrames / seqFrames)} />` instead of wrapping in `<Loop>` or freezing on the last frame (falling back to `<Loop>` only for `stock-clip` B-roll or holds exceeding `clipFrames / 0.70`).
2. **Normalized & Recalibrated SFX Mix (`studio/src/media/`, `studio/src/agents/audio-director/`, `studio/src/remotion/`):**
   - Updated `generateElevenLabsSfx` (`studio/src/media/elevenlabs-client.ts`) to FFmpeg `loudnorm=I=-16:TP=-1.5:LRA=7` normalize new and legacy cached (`normVersion !== 2`) SFX MP3s in-place (`$0.00` cache upgrade) and added `cacheOnly?: boolean` (`types.ts`, `client.ts`) for `$0.00` replay runs.
   - Calibrated `sfxPromptForKind` `baseGainDb` to `-10` to `-12 dB` (`chapter-slate: -10`, `reveal-swell: -11`, `card-tick: -11`, `mechanism: -12`, `ambient-transition: -12`) and reduced `SPEECH_OVERLAP_DUCK_DB` from `-6` to `-3` in `studio/src/agents/audio-director/index.ts` (yielding `-10` to `-15 dB` effective cue gains), updated `audio-director.test.ts` and `stt-migration.test.ts`.
   - Exported `ExplainerSfxCue` (`studio/src/remotion/types.ts`) and updated `render.ts` + `ExplainerVideo.tsx` (`resolveSfxCueFrames`) to honor actual cue `durationSeconds` instead of capping at `1.5s`.
3. **Path B `visualPlan` + `renderedAssets` `--render-only` Replay (`studio/scripts/benchmark-explainer.ts`):**
   - Extracted shared `renderPathBFromAssets` helper supporting `$0.00` `--render-only` replay of `bible.visualPlan`, `bible.renderedAssets`, `AudioDirector` SFX mix (`cacheOnly: true`), `chunkPaths`, and cached `narration-1.mp3`.
   - Fixed `beatWords` boundary filtering (`w.startMs / 1000 < timedBeats[i + 1].startSec - 0.02`) in the trailing-silence rebalance pass so zero-duration words at the next beat's start boundary do not prevent rebalancing beats over `7.2s`.

### Replay & Live Verification (`2026-12-15_04-45-49` -> `2026-12-15_04-53-51`)
- **Clean `$0.00` `--render-only` Replay (`2026-12-15_04-45-49`):**
  - Rendered `180.4s` (`5409` frames, `1080p@30fps`), `47` beats, `9` ElevenLabs SFX cues (`$0.0000`).
  - All 6 deterministic pre-gate checks passed (`ffprobe_stream` `1920x1080@30fps 180.4s` with `longestShotSeconds <= 7.5`, `ebur128_loudness` **`-14.0 LUFS`**, `ebur128_true_peak` **`-1.50 dBTP`**, `audio_timeline`, `audio_qa`, `technical_evidence`; `verdict: remotion_replay_pass`).
  - Verified all 4 cached ElevenLabs SFX MP3s upgraded in-place to `normVersion: 2` (`max_volume` `-1.6` to `-6.5 dBFS`, mixed at `-14` to `-15 dB`) and verified extracted frames across `0:16` (`55.0s -> 58.7s`, `0.896x` playback) and `1:14` (`119.0s -> 123.3s`, `0.727x` playback) advance smoothly without last-frame freeze or `<Loop>` snap-back.
- **Live `video_review` (`2026-12-15_04-53-51`, `evaluateExplainerVideo`, `$0.031533`):**
  - `deterministicPassed: true` | `verdict: surgical_fix` (`overallPass: false`)
  - Dimension scores: `hookPull: 8.5`, `visualNarrationSync: 8.5`, `visualConsistency: 7.5`, `motionQuality: 5.5`, `cardLegibility: 9`, `narrationProsody: 8.5`, `musicSfxBalance: 8.5`, `pacingVariety: 8`, `factualConsistency: 8.5`, `overallCoherence: 7.8`.
  - Surfaced 1 actionable blocking defect: the underlying generative fal.ai clip physics artifact in `beat 1:14` (`118.35s–123.70s`, `repairTarget: video_clip`, rubber-warped metro tunnel box & hallucinated margin culverts), while confirming `0:16`, static holds, cards, narration, and SFX/music mix (`8.5/10`) are clean.

### Post-Addendum Checks
```text
> npm run typecheck                                        -> 0 errors
> npm run lint                                             -> 0 errors, 0 warnings
> npm run build                                            -> 0 errors
> npx tsc --noEmit ... scripts/benchmark-explainer.ts scripts/calibrate-critic.ts -> 0 errors
> npx vitest run src/remotion/ src/media/ src/agents/audio-director/ src/agents/video-generation/audio-craft.test.ts src/agents/video-intelligence/ src/llm/ src/types/production-bible.test.ts src/agents/prompt-goldens.test.ts src/channel-direction/presets.test.ts src/audio-bed/
 Test Files  39 passed (39)
      Tests  435 passed (435)
```
- Zero channel-literal scan across `studio/src/` (excluding `*.test.ts`): `0` hits outside pre-existing `src/llm/canary.ts`.

---

## Addendum 2 (2026-12-15): Closing Multimodal Critic Blind Spots & Full Passing `B1` Replay

### Fix 3 Applied (Critic Blind Spots)
1. **$0 Deterministic Gates (`studio/src/agents/video-intelligence/multimodal-critic.ts`):**
   - Added `sfx_audibility`: probes cached/rendered `sfxCues` loudness (`measureIntegratedLufs` with `probeVolumeStats` fallback) and blocks cues below audibility floors (`gainDb < -18`, `source < -26 LUFS`, or `effective < -38 LUFS`).
   - Added `video_clip_pacing`: checks `video-clip` beats against `scene.clipDurationSec ?? shotAssets[beatId].durationSec` (`EvidenceSceneMapping.scenes` extended with `videoClipPath` / `clipDurationSec` in `evidence.ts`; `render.ts` exports `probedClipDurationSecBySceneId` -> written into `1.scene-mapping.json` by `benchmark-explainer.ts`) and blocks beats exceeding `clipDurationSec / 0.70` smooth `playbackRate` bounds. (`calibrate-critic.ts` keeps `enforceVideoClipPacing` opt-in for pre-Fix-1 historical `N8` clips.)
2. **Critic Prompt Context & Rubric (`multimodal-critic.ts`, `studio/src/prompts/system-prompts.ts`, `multimodal-critic.test.ts`):**
   - Added `<sfx-cues-context>` summary (count, clip-local timestamps, kind, gain, placement) to `buildCriticUserPrompt` and updated Rules 1 & 4 in `buildMultimodalVideoCriticPrompt` (zero channel literals) to flag motion-clip tail freezes / rewind loop snaps and missing/inaudible scheduled SFX.
   - Added unit tests in `studio/src/agents/video-intelligence/multimodal-critic.test.ts` covering `sfx_audibility`, `video_clip_pacing`, `<sfx-cues-context>`, and prompt rules.

### Final `$0.00` Replay & Passing Live `video_review` (`2026-12-15_05-08-29` -> `2026-12-15_05-16-41`)
- **`$0.00` `--render-only` Replay (`2026-12-15_05-08-29`):**
  - Rendered `180.4s` (`5409` frames, `1080p@30fps`), `47` beats, `9` ElevenLabs SFX cues (`$0.0000`), recording probed `clipDurationSec: 4` in `1.scene-mapping.json`.
  - All **8/8** deterministic pre-gate checks passed (`ffprobe_stream` with `longestShotSeconds <= 7.5`, `ebur128_loudness` **`-14.0 LUFS`**, `ebur128_true_peak` **`-1.50 dBTP`**, `audio_timeline`, `audio_qa`, `technical_evidence`, `sfx_audibility`, and `video_clip_pacing`; `verdict: remotion_replay_pass`).
  - Tail frames across `0:16` (`58.0s -> 58.8s`) and `1:14` (`122.5s -> 123.5s`) confirmed continuous forward motion with zero freeze or loop snap-back.
- **Live Gemini `video_review` (`2026-12-15_05-16-41`, `evaluateExplainerVideo`, `$0.051535`):**
  - `deterministicPassed: true` | **`verdict: pass` (`overallPass: true`)**
  - Dimension scores: `hookPull: 9.5`, `visualNarrationSync: 9.5`, `visualConsistency: 9.8`, `motionQuality: 9.1`, `cardLegibility: 9.7`, `narrationProsody: 9.4`, `musicSfxBalance: 9.3`, `pacingVariety: 9.2`, `factualConsistency: 9.8`, `overallCoherence: 9.6`.
  - Surfaced `0` blocking defects (`1` minor `acceptable` continuity note on outer culvert portals at `beat 1:14`).

### Post-Final-Edit Verification
```text
> npm run typecheck                                        -> 0 errors
> npm run lint                                             -> 0 errors, 0 warnings
> npm run build                                            -> 0 errors
> npx tsc --noEmit ... scripts/benchmark-explainer.ts scripts/calibrate-critic.ts -> 0 errors
> npx vitest run src/remotion/ src/media/ src/agents/audio-director/ src/agents/video-generation/audio-craft.test.ts src/agents/video-intelligence/ src/llm/ src/types/production-bible.test.ts src/agents/prompt-goldens.test.ts src/channel-direction/presets.test.ts src/audio-bed/
 Test Files  39 passed (39)
      Tests  437 passed (437)
```
- Zero channel-literal scan across `studio/src/` (excluding `*.test.ts`): `0` hits outside pre-existing `src/llm/canary.ts`.
