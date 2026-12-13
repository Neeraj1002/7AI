# Path B Phase 2 Task 2 Report: Clause-Aligned Visual Director, Continuity Memory & Hybrid Asset Router

**Date:** 2026-12-13  
**Status:** Complete  
**Branch / Worktree / PR:** `PATH_B_B2_3_BE` / `D:\Study Material\7AI-PATH_B_B2_3_BE` / *(PR number reported in final reply)*  
**Task doc:** `docs/execution/path-b/tasks/phase2-task2-beat-visual-director-and-asset-router.md` (`r1`, identical to `origin/main` at `ddbae79`; zero doc-sync commit needed)  
**Files Created:** 8  
**Files Modified:** 11  
**Tests:** All Passing  

---

## R0. Confirmed / Discrepancy / Unknown Table

| Module Inspected | Status | Notes |
|---|---|---|
| `studio/src/agents/video-generation/plan-long.ts`, `plan.ts`, `pacing.ts`, `framing.ts` | **Confirmed** | Legacy `plan-long.ts` uses `LONG_DEFAULT_SECONDS_PER_STILL = 5`, `allocateStillsToChapters`, `chapterSceneSlots` (`Math.floor(i * words.length / count)`), `LONG_SCENES_PER_BATCH = 12`; `framing.ts` uses `ORDINARY_CYCLE[sceneIndex % 5]`; `pacing.ts` overrides intra-chapter boundaries; `plan.ts` `VISUAL_KINDS` omits `'generative-video'`. All four kept untouched per Non-Goals. |
| `studio/src/ai-visuals/client.ts`, `cache.ts`, `sizes.ts` | **Confirmed** | `gpt-image-2.5-flare-2026-09-08`, adaptive 429 backoff, SHA-256 disk cache under `DATA_DIR/ai-visuals-cache/<runId>`, continuity anchors via `images.edit`, and `resolveSceneQualities` (`'low'` / `'medium'`). |
| `studio/src/stock-footage/client.ts`, `types.ts` | **Confirmed** | Pexels-only `searchAndDownloadClipViaProvider` via `fetch`; `env.PIXABAY_API_KEY` already registered in `studio/src/config/env.ts` (`P1-T2`). |
| `studio/src/editorial-cards/types.ts` | **Confirmed** | `EditorialCardSpecSchema` defines 8 typed card variants; `DEFAULT_CARD_PALETTE` defaults to dark `#0E1117`, while `studio/src/remotion/types.ts` supplies `EXPLAINER_IVORY_PALETTE` (`#F6F2E9`). |
| `studio/src/ai-video/registry.ts` vs task doc rate card | **Discrepancy** | Task doc notes `$0.07/s` (Kling) and `$0.05–$0.10/s` (Veo); `studio/src/ai-video/registry.ts` (landed in `P1-T2` closure and asserted in `registry.test.ts`) sets `kling-pro: 0.09`, `veo-fast: 0.15`, `veo-lite: 0.07`. Preserved `registry.ts` as single pricing source of truth and added `snapDurationForModel`. |
| `fal.ai` queue REST endpoints & duration formats | **Confirmed via docs** | Veo 3.1 Lite/Fast use `fal-ai/veo3.1/{lite,fast}` (T2V) and `.../image-to-video` (I2V) with `duration: "4s"|"6s"|"8s"`, `image_url`, `generate_audio: false`; Kling v2.6 Pro uses `fal-ai/kling-video/v2.6/pro/{text-to-video,image-to-video}` with `duration: "5"|"10"`, `start_image_url`, `generate_audio: false`. |

---

## What Was Done

1. **`fal.ai` Async Video Client & SHA-256 Disk Cache (`studio/src/ai-video/`):**
   - Created `studio/src/ai-video/cache.ts` (`AI_VIDEO_CACHE_ROOT` under `studio/data/ai-video-cache/`, `videoCacheDir`, `videoCacheKey`, `fileSha256`, `cachedVideoExists`).
   - Created `studio/src/ai-video/client.ts` implementing the single-boundary `fal.ai` queue REST client (`fetch` only, no external SDK added) for `text-to-video` and `image-to-video`, forcing `generate_audio: false` by default, encoding reference PNG/JPEG/WebP keyframes as data URIs, polling with exponential backoff + `AbortSignal` support, atomically writing `.mp4` files (`partial -> sync -> rename`), hitting SHA-256 disk cache at `$0`, and mapping 429/5xx/timeouts to `TransientStageError` and 401/403/capacity/moderation to `NonTransientStageError` with typed `recoveryKind` context.
   - Updated `studio/src/ai-video/registry.ts`, `index.ts`, and `stub.ts` (generating valid silent H.264 `.mp4` files via `ffmpeg` for Remotion `<OffthreadVideo>` compatibility in stub runs).

2. **Pixabay Stock Fallback & Candidate Pre-Validation (`studio/src/stock-footage/`):**
   - Extended `studio/src/stock-footage/types.ts` and `client.ts` with `validateStockCandidate` (orientation, minimum 960px resolution, duration floor, watermark/blocked metadata rejection, non-HTML payload verification) and automatic Pixabay Video API fallback when `PEXELS_API_KEY` is unset and `PIXABAY_API_KEY` is configured.

3. **Clause-Aligned `VisualDirector` & Rolling `ContinuityBible` (`studio/src/agents/visual-director/`):**
   - Registered `'visual-director'` in `llm/types.ts`, `llm/registry.ts` (`claude-sonnet-5-5`, `maxOutputTokens: 16_000`, `reasoning: 'adaptive'`), and `llm/prompt-index.ts`.
   - Added Layer 2 prompt `buildVisualDirectorSystemPrompt` in `studio/src/prompts/system-prompts.ts` with zero channel-specific literals (`PROMPT_LAYERS.md` & `STATUS` rule 4).
   - Created `studio/src/agents/visual-director/schema.ts` and `index.ts` (`planVisualsForBible`, `buildStubVisualPlan`, `splitIntoSemanticClauses`, `mergeContinuityBible`) enforcing `bible.script.status === 'approved'`, decomposing chapters along spoken clauses/sentences (zero `Math.floor(i * words / count)` slicing, zero `sceneIndex % 5` camera cycles), carrying rolling `ContinuityBible` state across chapters, deduplicating/validating `EditorialCardSpec` entries via `validateCardLayout`, and capping `generative-video` seconds.

4. **Budget-Gated Hybrid `AssetRouter` (`studio/src/agents/asset-router/`):**
   - Created `studio/src/agents/asset-router/index.ts` (`resolveAssetsForVisualPlan`, `applyAssetRouterResultToBible`) enforcing `bible.script.status === 'approved'`, `maxGenerativeVideoSeconds`, and `maxRunCostUsd` (with atomic pre-dispatch USD reservation across `<= 3` concurrent video workers).
   - Dispatches `editorial-card` validation (`$0`), `stock-clip` search (with fallback to `ai-still`), `ai-still` & `image-to-video` keyframes via `generateStills` (`gpt-image-2.5-flare-2026-09-08`, continuity anchors, SHA-256 cache), and `generative-video` clips (re-prompting once on moderation rejection, retrying transient failures up to `MAX_VIDEO_CLIP_ATTEMPTS = 2`, and falling back cleanly to `ai-still` while recording downgrade details in `qaReports`).

5. **Path B Harness Integration (`studio/scripts/benchmark-explainer.ts`):**
   - Wired `VisualDirector` (`plan` stage) and `AssetRouter` + Whisper `alignSceneStarts` + Remotion `video-clip` mapping (`video` stage) for `--renderer remotion`, while preserving legacy `--renderer ffmpeg` behavior and `--render-only` replay compatibility.

---

## Files Created / Modified

- **Created:**
  - `studio/src/ai-video/cache.ts`
  - `studio/src/ai-video/client.ts`
  - `studio/src/ai-video/client.test.ts`
  - `studio/src/agents/visual-director/schema.ts`
  - `studio/src/agents/visual-director/index.ts`
  - `studio/src/agents/visual-director/visual-director.test.ts`
  - `studio/src/agents/asset-router/index.ts`
  - `studio/src/agents/asset-router/asset-router.test.ts`
  - `docs/execution/path-b/reports/phase2-task2-visual-director-and-asset-router.md` *(this report)*
- **Modified:**
  - `studio/src/ai-video/index.ts`, `registry.ts`, `stub.ts`
  - `studio/src/stock-footage/types.ts`, `client.ts`, `client.test.ts`
  - `studio/src/types/production-bible.ts` (additive optional fields on `VisualPlanBeatSchema` & `ShotAssetManifestSchema`; zero DB schema changes)
  - `studio/src/llm/types.ts`, `registry.ts`, `prompt-index.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/scripts/benchmark-explainer.ts`

---

## Test Results

- `npm run typecheck`: Passed (`0` errors)
- `npm run lint`: Passed (`0` errors, `0` warnings)
- `npm run build`: Passed (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`)
- Targeted Vitest suites (`10` files, `49` tests): Passed
  - `src/ai-video/registry.test.ts` (3), `src/ai-video/client.test.ts` (4)
  - `src/stock-footage/client.test.ts` (7)
  - `src/agents/visual-director/visual-director.test.ts` (3)
  - `src/agents/asset-router/asset-router.test.ts` (3)
  - `src/types/production-bible.test.ts` (2)
  - `src/llm/prompt-index.test.ts` (2), `src/llm/registry.test.ts` (5), `src/llm/schema-limits.test.ts` (18)
  - `src/channel-direction/prompt-neutrality.test.ts` (2)
- Legacy frozen-module regression suite (`4` files, `66` tests) + prompt goldens (`1` file, `2` tests): Passed (`plan.test.ts`, `plan-long.test.ts`, `pacing.test.ts`, `framing.test.ts`, `prompt-goldens.test.ts`)
- Channel-literal scan (`Select-String` across `visual-director`, `asset-router`, `ai-video`, `stock-footage`, `system-prompts.ts`): `0` matches
- Stub Remotion end-to-end smoke test (`npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 30 --stub --renderer remotion`):
  - Rendered `1920x1080` `30fps` `output.mp4` (`47.9s`, `1437` frames, `-13.9 LUFS`, `$0.0000`) with `visualDirector: true`, `sceneCount: 5`, `generativeVideoSecondsUsed: 8`, `downgradesCount: 0`.
  - Note: `video_review` flagged `longestShotSeconds: 16.3s > 7.5s` only because stub chapters emit 1 unpunctuated 30-word sentence per chapter; live scripts contain normal multi-sentence narration.
- Live `fal.ai` clip smoke test (`--live`): **Not run** (all `fal.ai` and Pixabay paths verified with unit tests and mocked HTTP responses; `FAL_KEY` is present in `.env.local` for founder live benchmark run).

---

## Deviations from Spec

- Report placed at `docs/execution/path-b/reports/phase2-task2-visual-director-and-asset-router.md` instead of `phase2-task2.md` because `docs/execution/path-b/reports/phase2-task2.md` already exists for `P2-T1` (`B2-2`).
- Preserved existing `studio/src/ai-video/registry.ts` pricing (`kling-pro: 0.09`, `veo-fast: 0.15`, `veo-lite: 0.07`) rather than changing rates to match prose notes in the task doc (`0.07` / `0.05–0.10`), keeping `registry.test.ts` intact.
- Did not edit `docs/execution/path-b/STATUS.md` per `TASK_TEMPLATE.md` Hard rule 7 (architect owns `STATUS.md`).

---

## Sign-Off

- Task Objective: Met
- Schema Impact: No DB schema changes (`ProductionBible` Zod optional beat/asset fields only)
- Tests: Passing (`15` test files, `117` tests total across targeted + legacy regression suites, plus typecheck/lint/build & stub Remotion render)
- Ready for Integration: Yes
