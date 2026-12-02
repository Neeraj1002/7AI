# Sprint 7 Bug Fix: Multi-Defect `targeted_repair` & Still-Cache Reuse on `video_review` Retries (Long-Form + Shorts)

**Date**: 2026-12-02
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_BUG_VIDEO_REVIEW_RETRY_STILL_REUSE` / `D:\Study Material\7AI-SPRINT7_BUG_VIDEO_REVIEW_RETRY_STILL_REUSE` / PR pending creation
**Task doc**: committed in `06ad1f3`; revisions picked up: none (`r1`, identical to source)
**Files Created**: 1 (report)
**Files Modified**: 16
**Tests**: Passing (`npm run typecheck`, `npm run lint`, `npm run build`, focused unit + replay tests, and `studio` test suite)

## R0. Code Inspection Summary

| Area | Status | Notes |
|---|---|---|
| `studio/src/run-pipeline/state-machine.ts` (`855-1220`, `1701-1708`) | Confirmed / Discrepancy | Confirmed `isLong` gate and `visualDefects?.length === 1` check, plus `STILL_SIZE_LANDSCAPE` hardcoded in replacement callback. Also found `pauseForMultipleOrAmbiguousDefect` (`1701-1708`) paused Long-form AI-stills at Gate 2 unless `visualDefects?.length === 1`. |
| `studio/src/agents/video-intelligence/index.ts` & `system-prompts.ts` | Discrepancy | `MultimodalVerdictSchema` capped `visualDefects` at `.max(2)` and `outcomeFromJson` sliced `rawDefects.slice(0, 1)`; `buildFrameReviewSystemPrompt` omitted `visualDefects` for Shorts and instructed "Only name one visual defect". |
| `studio/src/run-pipeline/visual-repair.ts` & `visual-repair-render.ts` | Discrepancy | `SceneMappingSchema` used `.strict()`, rejecting Shorts' `createShortSceneMapping` extra top-level fields (`cutIdentity`, `contentEndSec`, etc.). `prepareVisualRepair` also built bare `ChapterSegmentPlan`s without `transitionIn`/`transitionOut`/`move`/`framingHint`, mismatching `long-form.ts` cached chapter hashes. |
| `studio/src/agents/video-generation/plan.ts` & `plan-long.ts` | Confirmed | Neither accepted `previousPlan`; `fixNotes` retries discarded prior scene prompts. |
| `studio/src/prompts/system-prompts.ts` & `prompt-goldens.json` | Confirmed | Layer 2 planner prompts needed `previousPlan` byte-identity instructions; goldens updated via `UPDATE_PROMPT_GOLDENS=1`. |
| `long-form.replay.test.ts` & `index.test.ts` | Confirmed | Both use `MEDIA_STUB=1` and `AI_VISUALS_STUB=1` with real FFmpeg; extended with 2-defect Long-form and 1-defect Shorts replay tests. |

## What Was Done

1. **Multi-Defect `targeted_repair` for Long-Form & Shorts (`visual-repair.ts`, `visual-repair-render.ts`, `state-machine.ts`, `video-intelligence/index.ts`, `system-prompts.ts`)**:
   - Extended `MultimodalVerdictSchema` (`.max(5)`) and `outcomeFromJson` (`maxDefects`: `5` for Long-form, `3` for Shorts), and updated `buildFrameReviewSystemPrompt` (Layer 2) so both Long-form (`1..5`) and Shorts (`1..3`) can report located `visualDefects`.
   - Updated `state-machine.ts` to route `1..5` Long-form defects and `1..3` Shorts defects through `prepareVisualRepair` / `executeVisualRepair`, selecting `STILL_SIZE_LANDSCAPE` (`1536x1024`) vs `STILL_SIZE_PORTRAIT` (`1024x1536`) via `stillSizeForKind(repairVideoKind)` / `stillDimensionsForKind(repairVideoKind)`, and updated `pauseForMultipleOrAmbiguousDefect` to allow `1..maxReviewDefects`.
   - Updated `visual-repair.ts` (`resolveDefects`, `RepairReceiptSchema`, `SceneMappingSchema.passthrough()`, `buildLongRepairChapterPlans`) and `visual-repair-render.ts` to atomically reserve `N` `targeted_repair` operations + `1` `repair_verification` (using `boundSceneKey`) via `reserveAtomic`, regenerate only the `N` failing scenes, rebuild Long-form via `renderChapterSegments` + `joinAndMux` (reusing unchanged chapter segments) and Shorts via `buildKenBurnsVideo` + FFmpeg audio stream copy (`-map 1:a -c:a copy`) from the baseline video.
2. **Prior-Plan Prompt Reuse on Full-Plan `fixNotes` Retries (`state-machine.ts`, `plan.ts`, `plan-long.ts`, `system-prompts.ts`, `prompt-goldens.json`)**:
   - Passed `previousPlan` from `state-machine.ts` into `planVideoProduction` (`plan.ts`) and `planLongVideoProduction` (`plan-long.ts`) on `fixNotes` retries.
   - Serialized `<previous_plan>` (Shorts) and `<previous_plan_scenes>` (Long-form, per batch) as delimited Layer 8 stage context, and included `previousPlan` scenes in `longPlanningInputHash`.
   - Updated `buildShortPlannerSystemPrompt` and `buildLongPlannerSystemPrompt` (**Layer 2** per `PROMPT_LAYERS.md`) to instruct the planner to keep every unaffected scene prompt byte-identical when `previousPlan` is supplied with `fixNotes`, and updated `prompt-goldens.json` and `prompt.test.ts.snap` with `UPDATE_PROMPT_GOLDENS=1`.

## Same-Cause Sweep & Channel-Literal Proof

- **Same-cause sweep** (`git grep -n -E "visualDefects\?\.length\s*===\s*1|visualDefects\?\.length\s*!==\s*1|rawDefects\.slice\(0,\s*1\)" studio/ app/`): 0 remaining hits across `studio/` and `app/`.
- **Channel-literal check (STATUS rule 4)**: No channel-specific literals added to `studio/` or `app/` (verified via `git diff origin/main -- studio/`).

## Files Modified

- `studio/src/prompts/system-prompts.ts`
- `studio/src/agents/prompt-goldens.json`
- `studio/src/agents/script-generation/__snapshots__/prompt.test.ts.snap`
- `studio/src/agents/video-intelligence/index.ts`
- `studio/src/agents/video-intelligence/review-not-run.test.ts`
- `studio/src/agents/video-generation/plan.ts`
- `studio/src/agents/video-generation/plan.test.ts`
- `studio/src/agents/video-generation/plan-long.ts`
- `studio/src/agents/video-generation/plan-long.test.ts`
- `studio/src/agents/video-generation/long-form.replay.test.ts`
- `studio/src/agents/video-generation/index.test.ts`
- `studio/src/run-pipeline/visual-repair.ts`
- `studio/src/run-pipeline/visual-repair-render.ts`
- `studio/src/run-pipeline/visual-repair.test.ts`
- `studio/src/run-pipeline/state-machine.ts`
- `studio/src/run-pipeline/state-machine.plan-recovery.test.ts`

## Test Results

- `npm run typecheck`: Passed (0 errors)
- `npm run lint`: Passed (0 errors)
- `npm run build`: Passed
- Focused tests (`prompt-goldens.test.ts`, `plan.test.ts`, `plan-long.test.ts`, `visual-repair.test.ts`, `state-machine.plan-recovery.test.ts`, `state-machine.review-provider-limit.test.ts`, `review-not-run.test.ts`): 7/7 files, 74/74 tests passed
- Replay tests (`long-form.replay.test.ts`, `index.test.ts`):
  - `index.test.ts`: 12/12 passed (`callsLog.fresh === 1` at `STILL_SIZE_PORTRAIT`)
  - `long-form.replay.test.ts`: 3/3 passed (`callsLog.fresh === 2` for 2-defect Long-form retry)
- Full `studio` test suite (`npm test`): 227 passed, 14 skipped (243 files); 2 unrelated tests (`share-token.test.ts`, `long-form-cards.test.ts`) timed out at 5000ms under full parallel CPU load and both passed when re-run individually (`3/3` tests passed in 4.53s).

## Deviations from Spec

- Also updated `SceneMappingSchema` from `.strict()` to `.passthrough()` and added `buildLongRepairChapterPlans` in `visual-repair.ts` so Shorts `scene-mapping.json` and Long-form cached chapter segments match production artifacts during real FFmpeg replay.

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Prompt Layer: Layer 2 (`buildShortPlannerSystemPrompt`, `buildLongPlannerSystemPrompt`, `buildFrameReviewSystemPrompt`) + Layer 8 delimited stage context (`<previous_plan>`, `<previous_plan_scenes>`)
- Tests: Passing
- Ready for Integration: Yes
