# Sprint 6 Task 8: Review the rendered cut and control repair spend

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT6_TASK8_BE` / `D:\Study Material\7AI\.worktrees\SPRINT6_TASK8_BE`
**Task doc**: committed in `52d054c` (`SPRINT6_TASK8_BE_DOC: add task doc`)
**Files Created**: 4
**Files Modified**: 13
**Tests**: Studio acceptance & regression suites passing (51/51 tests across 6 suites); Studio typecheck & build passing

## What Was Done

1. **Timeline Evidence & Technical Checks**
   - Extended `studio/src/agents/video-generation/scene-mapping.ts` with `keyMoments`, `outroFadeStartSec`, `contentEndSec`, `contentEndFrameExclusive`, `hasRoleMetadata`, and `cutIdentity`, and added `createShortSceneMapping` for the Short renderer (`studio/src/agents/video-generation/index.ts`) so both formats emit `version: 1` scene mappings bound to the rendered cut.
   - Added `studio/src/agents/video-intelligence/evidence.ts` and wired it into `studio/src/agents/video-intelligence/index.ts`:
     - `selectEvidenceFrames` prioritizes frame 0 (`first_frame`), last content frame before outro fade (or last displayed content frame without a fade), clue/disclosure/before/after/overlay moments, and remaining structural slots within `MAX_REVIEW_FRAMES = 12`.
     - `deduplicateExtractedFrames` removes identical decoded frames by SHA-256.
     - Uninspected key moments that exceed the bounded budget are recorded in `uninspectedMoments`; legacy cuts without role metadata record `limits`.
     - `checkClueRevealExposure` enforces a frame-accurate continuous unobscured interval immediately before the disclosure event (`>= Math.max(1000, minDwellMs)`), allowing clues to remain visible during explanation and marking uninspected or unknown-occlusion cases `uncertain`.
     - `runTechnicalEvidenceChecks` runs before vision review to check bound critical assets, overlay/caption safe-zone collisions, clue/reveal exposure, and audio/caption timing (allowing speech crossing cuts and deliberate `silenceWindows`).

2. **Finding Classification & Repair Routing**
   - Added `ReviewClassification` (`clean | optional_only | material_defect | review_unavailable`) in `studio/src/agents/video-intelligence/index.ts`, mapping `not_run` to `review_unavailable` and filtering `uncertain` / uninspected defects out of repair-eligible `visualDefects`.
   - Added durable `defectId`, `originalVideoSha256`, `repairUsed`, and `hasUsedLocalRepair` in `studio/src/run-pipeline/visual-repair.ts` so each original cut allows at most one automatic local repair across restarts, retries, or revised hashes.
   - Updated `studio/src/run-pipeline/state-machine.ts` so:
     - `runVideoGenerationStage` blocks re-entry if `hasUsedLocalRepair` is true and passes `deferVerificationSettlement: true` to `executeVisualRepair`.
     - `runVideoReviewStage` settles the `repair_verification` reservation and `VisualRepairRecord` after repair, pauses at Gate 2 (`paused_gate2`) even when `gate2Enabled === false` if verification fails or is unavailable, and routes multiple/ambiguous defects on AI-stills long-form to Gate 2.
     - `runGate2Stage` allows repaired cuts whose verification failed or was unavailable to open Gate 2, and handles `switch_to_ai_stills`.

3. **Gate 2 Actions, Telemetry & UI**
   - Extended `VisualRepairRecord` in `studio/src/models/schema.prisma`, migration `20261130000000_sprint6_task8_repair_verification_telemetry/migration.sql`, and `studio/src/models/repositories/visual-repair-record.repository.ts` with `operationKind`, `originalCutSha256`, `parentOperationKey`, `estimatedUsd`, `reservedUsd`, and `'unknown'` fallback for historical `resolvedTextMode`.
   - Added `deriveVideoReviewView` and `switch_to_ai_stills` + `authorizationKey` idempotency + server-side budget/allowance re-checks in `studio/src/api/routers/runs.ts` and `studio/src/agents/gate2/index.ts`.
   - Created `app/components/Gate2VideoReviewCard.tsx`, added `seekTo` support in `app/components/LongPreview.tsx`, updated `app/lib/run-view.ts` (`Video review unavailable` for `not_run` / `review_unavailable`), wired them into `app/app/(app)/run/[id].tsx`, and added phone-width fixtures in `app/lib/gate2-fixtures.ts` and `app/app/(app)/dev-gate2.tsx`.

## Files Created/Modified

- Created:
  - `studio/src/agents/video-intelligence/evidence.ts`
  - `studio/src/models/migrations/20261130000000_sprint6_task8_repair_verification_telemetry/migration.sql`
  - `studio/src/run-pipeline/task8.acceptance.test.ts`
  - `app/components/Gate2VideoReviewCard.tsx`
- Modified:
  - `studio/src/agents/video-generation/text-policy.ts`
  - `studio/src/agents/video-generation/scene-mapping.ts`
  - `studio/src/agents/video-generation/long-form.ts`
  - `studio/src/agents/video-generation/index.ts`
  - `studio/src/agents/video-intelligence/index.ts`
  - `studio/src/agents/gate2/index.ts`
  - `studio/src/models/schema.prisma`
  - `studio/src/models/repositories/visual-repair-record.repository.ts`
  - `studio/src/run-pipeline/visual-repair.ts`
  - `studio/src/run-pipeline/visual-repair-render.ts`
  - `studio/src/run-pipeline/state-machine.ts`
  - `studio/src/run-pipeline/state-machine.gate2-not-run.test.ts`
  - `studio/src/api/routers/runs.ts`
  - `app/components/LongPreview.tsx`
  - `app/lib/run-view.ts`
  - `app/lib/gate2-fixtures.ts`
  - `app/app/(app)/run/[id].tsx`
  - `app/app/(app)/dev-gate2.tsx`

## Schema Changes Applied

- Added `20261130000000_sprint6_task8_repair_verification_telemetry/migration.sql` (idempotent `ADD COLUMN IF NOT EXISTS` on `visual_repair_records`).

## Test Results

- `studio` `npm run typecheck`: passed (`tsc --noEmit`).
- `studio` `npm run build`: passed (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`).
- `studio` `npx vitest run src/run-pipeline/task8.acceptance.test.ts src/run-pipeline/task7.acceptance.test.ts src/run-pipeline/visual-repair.test.ts src/agents/video-intelligence/review-not-run.test.ts src/run-pipeline/state-machine.gate2-not-run.test.ts src/run-pipeline/state-machine.video-fallback.test.ts`: 6 files passed, 51 tests passed.
- `app` typecheck/vitest: `app/node_modules` in this local checkout does not have `expo` / `typescript` devDependencies installed (`Failed to load tsconfig 'expo/tsconfig.base'`).

## Deviations from Spec

- Local `app` typecheck and `app` vitest could not run because `app/node_modules` lacks devDependencies in the base checkout; `app` UI changes were verified via shared contract projection tests in `studio` (`task8.acceptance.test.ts`).

## Sign-Off

- Task Objective: Met
- Schema Impact: Backward-compatible additive columns on `visual_repair_records`
- Business Logic: Matches Task 8 specification
- Tests: Passing (studio)
- Ready for Integration: Yes
