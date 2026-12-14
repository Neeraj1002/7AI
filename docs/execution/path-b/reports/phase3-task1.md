# Path B Phase 3 Task 1: Native Video+Audio Multimodal Critic (`Gemini`) & Calibration Suite

**Date**: 2026-12-14
**Status**: Complete (Code & Mocked/FFmpeg Verification) — Action Needed (`N7`/`N8` Live Calibration)
**Branch / worktree / PR**: `PATH_B_P3_T1_BE` / `D:\Study Material\7AI-PATH_B_P3_T1_BE` / Draft PR created on push
**Task doc**: Identical to `origin/main` (`0031fc9`, `r1`, 2026-12-11)
**Files Created**: 5 (`critic-constants.ts`, `multimodal-critic.ts`, `multimodal-critic.test.ts`, `calibration.ts`, `audio-qa.test.ts`, plus `studio/scripts/calibrate-critic.ts` and `studio/data/calibration/README.md`)
**Files Modified**: 11 (`.gitignore`, `studio/src/llm/{types,registry,prompt-index,google-adapter,client,index,openai-adapter}.ts`, `studio/src/llm/{client.providers.test,schema-limits.test}.ts`, `studio/src/agents/video-intelligence/{audio-qa,index}.ts`, `studio/src/prompts/system-prompts.ts`, `studio/src/types/production-bible.ts`, `studio/scripts/benchmark-explainer.ts`)
**Tests**: All 350 tests across 29 files passing (`typecheck`, `lint`, `build`, `vitest`)

---

## R0 Inspection Findings (Confirmed / Discrepancy / Unknown)

| Item | Status | Observed Reality |
|---|---|---|
| `video-intelligence/index.ts` | **Confirmed** | `MAX_REVIEW_FRAMES = 12` extracts static JPEGs and calls `claude-haiku-4-5` (`reasoning: "off"`). `runAudioQa` is called without `chunkPaths` (`index.ts:530-535`) and `audioQa.passed` does not block `reviewVideo`. |
| `video-intelligence/audio-qa.ts` | **Confirmed** | `checkAsrScriptIntelligibility` flagged missing words (>45% fail) and proper nouns (warn); `checkChunkJoinContinuity` emitted only `warn` on >8 dB jumps and did not check clipping or silent chunks. |
| `video-intelligence/quality-metrics.ts` & `evidence.ts` | **Confirmed** | `measureQualityMetrics` runs `ffprobe` + `ffmpeg -af ebur128=peak=true`; `hardFailureReason` allows `±3 LUFS` (`QUALITY_SPEC.loudness.hardToleranceLufs`) rather than the stricter `-14 ±1.5 LUFS` / `<= -1.0 dBTP` pre-gate. |
| `llm/client.ts` & `google-adapter.ts` | **Discrepancy** | `@ai-sdk/google` is not installed in `studio/package.json`; `google-adapter.ts` uses Gemini REST `v1beta` directly via `fetch` (`x-goog-api-key`). `LLMAttachment` had `dataBase64` and `fileUri`, not local `filePath`. |
| `types/production-bible.ts` | **Discrepancy** | `MultimodalCriticVerdictSchema` held only the `P1-T2` stub (`verdict`, `rationale`, `defects: [{ beatId?, category, detail }]`) without `overallPass`, `dimensionScores`, `severity`, `repairTarget`, or `timestampSec`. |
| `studio/data/calibration/manifest.json` (`N7` / `N8`) | **Unknown / Pending Founder** | No calibration MP4s or `manifest.json` exist locally yet; live `--live` calibration awaits founder-supplied `N7` (3 human reference Explainers) and `N8` (5–10 failed 7AI cuts with timestamps). |

---

## What Was Done

1. **Google Files API MP4 Ingestion & `multimodal-video-critic` Registry (`studio/src/llm/`):**
   - Added `'multimodal-video-critic'` (`google` / `gemini-2.5-pro`, `maxOutputTokens: 16_000`, `reasoning: 'adaptive'`) to `PURPOSES`, `LLM_REGISTRY`, and `PROMPT_INDEX`.
   - Extended `LLMAttachment` in `types.ts` with `{ mediaType, filePath }`.
   - Implemented `uploadGeminiFile` (resumable upload, `PROCESSING -> ACTIVE` polling, strict `2 GB` `MAX_GEMINI_FILE_BYTES` guard, `413` / Paid-tier `429` error normalization to `NonTransientStageError`/`TransientStageError`) and `deleteGeminiFile` in `google-adapter.ts` with `finally` cleanup orchestrated inside `client.ts`. Zero external Google SDK imports added.

2. **Blocking `audio-qa.ts` & Extended `MultimodalCriticVerdictSchema` (`studio/src/types/production-bible.ts`):**
   - Updated `audio-qa.ts` (`probeVolumeStats`, `checkChunkJoinContinuity`, `runAudioQa`) so digital clipping (`maxVolumeDb >= -0.05 dBFS`), silent chunks (`meanVolumeDb < -50 dB`), severe chunk-join jumps (`> 12 dB`), and high ASR word drops (`> 40%`) emit `severity: 'fail'` and cause `audioQa.passed === false`.
   - Extended `MultimodalCriticVerdictSchema` backward-compatibly with `overallPass`, 10-dimension `dimensionScores`, `timestampSec`, `severity` (`'blocking' | 'acceptable'`), `repairTarget` (`'video_clip' | 'still' | 'card' | 'audio_line' | 'pacing' | 'script'`), and `fixGuidance`.

3. **Prompt Layer (`studio/src/prompts/system-prompts.ts`) & Native Video+Audio Critic (`studio/src/agents/video-intelligence/multimodal-critic.ts`):**
   - Added Layer 2 `buildMultimodalVideoCriticPrompt` (neutral instructions, 10-dimension rubric, strict `'blocking'` vs `'acceptable'` threshold, zero channel literals, no duplication with Layer 3 `visualReviewTone`).
   - Built `evaluateExplainerVideo(bible, mp4Path, options?)`:
     - **Deterministic Pre-Gate ($0 LLM):** Enforces `ffprobe` stream/duration specs, `ebur128` `-14 ±1.5 LUFS` and `<= -1.0 dBTP`, `probeAudioTimeline` zero `>0.5s` audio holes, blocking `runAudioQa` with `chunkPaths`, and `runTechnicalEvidenceChecks`. Short-circuits with `0` LLM calls on failure.
     - **Video+Audio Inspection:** Single-pass MP4 evaluation for `<= 300s` cuts and chapter-grouped chunked evaluation (`groupChaptersForChunkedReview` / `mergeChunkCriticResults`) for `> 300s` cuts, with automatic `720p` review-proxy transcode on oversized files or HTTP `413`.
     - Maps defects back to valid `beatId`s (via direct match or `resolveBeatIdForTimestamp`), persists `bible.qaReports.deterministic` and `bible.qaReports.multimodalVerdicts[]`, and leaves legacy `reviewVideo` intact.

4. **Calibration Suite & Path B Benchmark Wiring:**
   - Added `studio/src/agents/video-intelligence/calibration.ts`, `studio/scripts/calibrate-critic.ts`, and `studio/data/calibration/README.md` (with `.gitignore` carve-out keeping `.mp4` files ignored).
   - Wired `evaluateExplainerVideo` into `studio/scripts/benchmark-explainer.ts` for Path B (`bible.visualPlan`) runs while preserving legacy `reviewVideo` for legacy `--renderer ffmpeg` runs.

---

## Files Created/Modified

- **Created:**
  - `studio/src/agents/video-intelligence/critic-constants.ts`
  - `studio/src/agents/video-intelligence/multimodal-critic.ts`
  - `studio/src/agents/video-intelligence/multimodal-critic.test.ts`
  - `studio/src/agents/video-intelligence/calibration.ts`
  - `studio/src/agents/video-intelligence/audio-qa.test.ts`
  - `studio/scripts/calibrate-critic.ts`
  - `studio/data/calibration/README.md`
- **Modified:**
  - `.gitignore`
  - `studio/src/llm/types.ts`, `registry.ts`, `prompt-index.ts`, `google-adapter.ts`, `client.ts`, `index.ts`, `openai-adapter.ts`
  - `studio/src/llm/client.providers.test.ts`, `schema-limits.test.ts`
  - `studio/src/agents/video-intelligence/audio-qa.ts`, `index.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/types/production-bible.ts`
  - `studio/scripts/benchmark-explainer.ts`

---

## Schema Changes Applied

None (no Prisma/Postgres schema migrations; `ProductionBible` Zod contract `MultimodalCriticVerdictSchema` extended backward-compatibly in TypeScript).

---

## Verification & Checks

### `STATUS` Rule 4 & `PROMPT_LAYERS.md` Check
- Searched all new and modified files in `studio/src/` for channel/topic literals (`NIYT|Cold Open|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK|Mexico City|Tenochtitlan|Panama|Netherlands|Curb to Creek`) -> **`0` matches**.
- `buildMultimodalVideoCriticPrompt` belongs strictly to Layer 2 (task prompt + JSON schema + neutral rubric) and consumes Layer 3 `visualReviewTone` via `directionBlock`.

### Test & Build Output (Post-Final-Edit)
```text
> npm run typecheck  -> 0 errors
> npm run lint       -> 0 errors, 0 warnings
> npm run build      -> 0 errors

> npx vitest run src/agents/video-intelligence/ src/llm/ src/types/production-bible.test.ts src/agents/prompt-goldens.test.ts src/agents/video-generation/audio-craft.test.ts src/channel-direction/presets.test.ts

 Test Files  29 passed (29)
      Tests  350 passed (350)
```
- Also verified `npx tsx scripts/calibrate-critic.ts --help` and `npx tsx scripts/benchmark-explainer.ts --help` execute cleanly (`exit 0`).

---

## Deviations from Spec / Action Needed

- **Pending Founder Inputs (`N7` / `N8`):** `studio/data/calibration/manifest.json` and the local MP4 clips (`5–10` historical failed 7AI cuts with timestamps + `3` human reference Explainer clips) are not yet present in `studio/data/calibration/`. Mocked unit tests cover deterministic gating, Files API upload/`finally` cleanup, beat mapping, and calibration confusion-matrix/overlap scoring, while the live calibration command (`npx tsx scripts/calibrate-critic.ts --live`) remains to be run once `N7` and `N8` are placed per `studio/data/calibration/README.md`.
- **No external `@ai-sdk/google` import:** Reused `studio/src/llm/google-adapter.ts`'s native `fetch` REST integration (zero external SDK imports outside `client.ts`).

---

## Sign-Off

- Task Objective: Code & unit verification complete; live calibration awaiting `N7`/`N8` clips
- Schema Impact: None (backward-compatible `ProductionBible` Zod update only)
- Tests: 29/29 test files (350/350 tests) passing; `typecheck`, `lint`, `build` clean
- Ready for Integration: Draft PR (pending `N7`/`N8` live calibration run)
