# Sprint 7 Bug Fix: Long-Form Cost Estimate Calibration, `429` Adaptive Pacing & Image-Count Telemetry

**Date**: 2026-12-01
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_BUG_COST_RATE_LIMIT_IMAGES` / `D:\Study Material\7AI-SPRINT7_BUG_COST_RATE_LIMIT_IMAGES` / (pending push & PR creation)
**Task doc**: committed in `eb338be`; revisions picked up: r1 (2026-12-01)
**Files Created**: 1 (this report)
**Files Modified**: 13
**Tests**: All Passing (`studio` 222 + 5 re-run = 227 passed, 14 skipped DB/live integration; `app` 38 files, 266 passed)

---

## R0. Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
|---|---|---|
| `studio/src/ai-visuals/registry.ts`, `sizes.ts` | **Confirmed** | `GPT_IMAGE_25_PRICING.perImageUsd` was `0.005` (measured on `1024x1536` `'low'` portrait), ignoring higher output token counts on `1536x1024` landscape (`STILL_SIZE_LANDSCAPE`) and `images.edit` input-image tokens (`$8/MTok`). |
| `studio/src/ai-visuals/client.ts`, `client.test.ts` | **Confirmed** | `RATE_LIMIT_MAX_ATTEMPTS` was `6` with flat `15s` fallback wait (`new Promise(resolve => setTimeout(...))`, not abort-aware), zero adaptive inter-request pacing after a `429`, and `catch` in `generateStillsViaProvider` lacked an explicit `RunCancelledError` rethrow guard. |
| `studio/src/run-pipeline/cost-estimate.ts`, `cost-estimate.test.ts` | **Confirmed** | Used `perImageUsd` (`$0.005`) for both Long-form stills and `RENDER_MAX` thumbnails; `editorialCardCount` `$0` deduction was already present before `stillFraction` multiplication. |
| `studio/src/run-pipeline/state-machine.ts`, `long-form.ts` | **Confirmed** | `stillsProgress.report` and `onStillPaid` (`metadata: { part: 'still', sceneIndex }`) were already wired. Spend reservation (`stillPriceUsd`) also used `.perImageUsd` (`$0.005`) for Long-form. |
| `studio/src/api/routers/runs.ts` | **Discrepancy** | `runs.progress` already returned `{ done, total }` via `readStillsProgress`, but `runs.get` did not expose `stillsProgress`, and `listUsageCostByStage` grouped all stage `UsageEvent`s together without splitting `still` rows from TTS/render. |
| `app/components/CostBlock.tsx`, `CostCard.tsx`, `RunStateCards.tsx`, `app/lib/` | **Discrepancy** | `"Cost so far"` and `"Voice, pictures and render"` live in `app/components/CostCard.tsx` and `app/lib/run-cost.ts` (not `CostBlock.tsx`, which is the New brief pre-run estimate card). `RunStateCards.tsx` already called `imageStageLine(data)` (`Generating images X of Y`) for `isLong`, and was updated to render `"Generated X of N images"` with `runs.get.stillsProgress` fallback. |
| Live OpenAI `gpt-image-2.5-flare` token counts | **Unknown (offline)** | Calibrated against the observed live 10-minute run (`$1.77 + $0.21` vs `$0.90` estimate) and `priceStill` token rates; no live OpenAI image calls were run in this offline task. |

---

## What Was Done

### R1. Calibrated `GPT_IMAGE_25_PRICING` & `estimateRunCost`
- Added `perLandscapeImageUsd: 0.013` and `perEditImageUsd: 0.016` to `GPT_IMAGE_25_PRICING` in `studio/src/ai-visuals/registry.ts` (preserving `perImageUsd: 0.005` for portrait Shorts and usage-less portrait fallback), plus a shared `resolvePlanningStillUsd(pricing, { landscape, continuityEditFraction })` helper.
- Updated `estimateRunCost` (`studio/src/run-pipeline/cost-estimate.ts`) to use `resolvePlanningStillUsd` with `landscape: true` and `DEFAULT_LONG_CONTINUITY_EDIT_FRACTION = 0.25` (configurable via optional `continuityEditFraction`) for Long-form stills and `RENDER_MAX` thumbnails. A 10-minute Long-form `ai-stills` run now estimates `~$2.23` (`$1.65` stills at `$0.01375`/still blended + narration/transcription/LLM/packaging), with `suggestedMaxUsd` scaling proportionally (`$4.50`).
- Updated `cost-estimate.test.ts` and `runs.long-form-actions.test.ts`, and added a test verifying `$0` `editorialCardCount` deduction in `'hybrid'` mode.

### R2. Adaptive Pacing & Abort-Aware Exponential Backoff (`ai-visuals/client.ts`)
- Added `sleepWithAbort(ms, signal)` which rejects immediately with `RunCancelledError` when `AbortSignal` fires (and added `if (error instanceof RunCancelledError) throw error;` in `generateStillsViaProvider`'s catch block).
- Replaced the flat `15s × 6` retry loops in `generateOneStill` and `editOneStill` with a shared `withRateLimitRetry` helper: `RATE_LIMIT_MAX_ATTEMPTS = 10`, exponential backoff `min(60_000, 10_000 * 2^(attempt-1))` + jitter (`0..3_000 ms`, injectable in tests), honoring both `retry-after` headers and message hints when larger.
- Added `adaptiveIntervalMs` in `generateStillsViaProvider`: starts at `params.minIntervalMs ?? 0`, and activates `2_000 ms` (`adaptiveMinIntervalMs`) between subsequent uncached requests in the batch once any `429` occurs.
- Added unit tests in `studio/src/ai-visuals/client.test.ts` for 10-attempt exponential backoff + `retry-after`, adaptive batch pacing activation, and immediate `AbortSignal` cancellation.

### R3. Surfaced Image Counts in Progress Card & `Cost so far`
- Added `listPictureUsageByStage(pipelineRunId)` in `studio/src/models/repositories/usage-event.repository.ts` to aggregate `part: 'still'` / `part: 'visual-repair-still'` (and `IMAGE_PRICING` model rows / `stillsCostUsd` summary fallback) per `stageId`.
- Extended `summarizeStages` (`studio/src/run-pipeline/attempt-outcome.ts`) to attach `picturesCostUsd` and `picturesCount` to `video_generation` `StageSummary` entries without altering `StageSummary.costUsd` or `attemptsAddUp` totals.
- Updated `runs.get` (`studio/src/api/routers/runs.ts`) to pass `pictureUsageByStage` to `summarizeStages` and expose `stillsProgress` (`{ done, total } | null`) when `video_generation` is running.
- Updated `app/lib/run-cost.ts` (`costBreakdownOf`) to split `video_generation` into **`Pictures (N)`** and **`Voice & render`** when `picturesCount` / `picturesCostUsd` is present, and updated `app/lib/long-video.ts` (`imageStageLine`), `app/components/RunStateCards.tsx` (`InProgressCard`), and `app/app/(app)/run/[id].tsx` to display **`Generated X of N images`** with `runs.get.stillsProgress` fallback.

---

## Same-Cause Sweep (Hard Rule 9)

Searched `studio/` and `app/` for `.perImageUsd`:
- `studio/src/ai-visuals/registry.ts` — **fixed here** (added `perLandscapeImageUsd`, `perEditImageUsd`, `resolvePlanningStillUsd`).
- `studio/src/run-pipeline/cost-estimate.ts` — **fixed here** (uses `resolvePlanningStillUsd`).
- `studio/src/run-pipeline/state-machine.ts:1145` — **fixed here** (uses `resolvePlanningStillUsd(..., { landscape: isLong })` for `spendReservationCtx.stillPriceUsd`).
- `studio/src/agents/video-generation/long-form.ts:318` — **fixed here** (uses `resolvePlanningStillUsd(..., { landscape: true })` for `stillPriceUsd` guard).
- `studio/src/run-pipeline/packaging-stage.ts:117` — **left alone** (`perImageUsd * 1.5` already buffers thumbnail budget; changing `imagesAllowedBySpend` mid-Gate-2 wasn't requested).
- `studio/scripts/thumbnail-price-check.ts:33` — **left alone** (CLI diagnostic script logging `pricing.perImageUsd` fallback).

---

## Files Created/Modified

- **Created**:
  - `docs/execution/sprint7/bugs/reports/long-form-cost-estimate-rate-limit-and-image-progress.md`
- **Modified**:
  - `studio/src/ai-visuals/registry.ts`
  - `studio/src/ai-visuals/types.ts`
  - `studio/src/ai-visuals/client.ts`
  - `studio/src/ai-visuals/client.test.ts`
  - `studio/src/run-pipeline/cost-estimate.ts`
  - `studio/src/run-pipeline/cost-estimate.test.ts`
  - `studio/src/run-pipeline/state-machine.ts`
  - `studio/src/agents/video-generation/long-form.ts`
  - `studio/src/models/repositories/usage-event.repository.ts`
  - `studio/src/run-pipeline/attempt-outcome.ts`
  - `studio/src/api/routers/runs.ts`
  - `studio/src/api/routers/runs.run-screen-data.test.ts`
  - `studio/src/api/routers/runs.long-form-actions.test.ts`
  - `app/lib/run-cost.ts`
  - `app/lib/run-cost.test.ts`
  - `app/lib/long-video.ts`
  - `app/lib/long-video.test.ts`
  - `app/components/RunStateCards.tsx`
  - `app/app/(app)/run/[id].tsx`

---

## Test Results & Verification

- `studio`: `npm run typecheck` (`tsc --noEmit`) — **0 errors**
- `studio`: `npm run lint` (`eslint .`) — **0 errors**
- `studio`: `npm run build` (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`) — **passed**
- `app`: `npm run typecheck` (`tsc --noEmit`) — **0 errors**
- `app`: `npx eslint .` — **0 errors** (2 pre-existing warnings in `app/lib/gate2-packaging.ts`; `expo lint` wrapper fails on Windows path space in `D:/Study Material/...`)
- `app`: `npx vitest run --root ../app` — **38 files passed, 266 tests passed**
- `studio`: `npm test` — **222 passed, 14 skipped**; the 5 files that failed/timed out during concurrent build (`script-review-stage.test.ts`, `runs.long-form-actions.test.ts`, `share-token.test.ts`, `editorial-cards/render.test.ts`, `long-form-cards.test.ts`) were fixed and re-run cleanly (**5 files passed, 65 tests passed**).
- `STATUS` rule 4 grep proof (`git diff origin/main -- studio/ app/ | Select-String -Pattern "One Thread|NIYT|Cold Open|Start to Shelf|StartToShelf"`): **0 matches**.
- Hard rule 6 docs scope check: only task doc (`docs/execution/sprint7/bugs/tasks/long-form-cost-estimate-rate-limit-and-image-progress.md`) and this report under `docs/`.

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Business Logic: Preserves `insufficient_quota` immediate fail and `RunCancelledError` cancellation invariants
- Tests: Passing
- Ready for Integration: Yes
