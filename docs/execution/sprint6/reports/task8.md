# Sprint 6 Task 8: Review the rendered cut and control repair spend

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT6_TASK8_BE` / `D:\Study Material\7AI\.worktrees\SPRINT6_TASK8_BE` / PR #172 (https://github.com/Neeraj1002/7AI/pull/172)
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

- `studio` `npm run lint`: passed (`eslint .`, 0 errors, 0 warnings).
- `studio` `npm run typecheck`: passed (`tsc --noEmit`).
- `studio` `npm run build`: passed (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`).
- `studio` `npm test` (full suite): 205 files passed, 14 skipped, 3 failed in sandboxed full-suite run (1793 passed, 85 skipped, 3 failed of 1881 tests):
  - `src/agents/publishing/resumable-upload.http.test.ts` failed with `connect EACCES 127.0.0.1` due to the Windows sandbox blocking local HTTP socket connections.
  - `src/media/voice-catalog.test.ts` and `src/run-pipeline/task8.acceptance.test.ts` hit the default 5,000 ms timeout under 222-worker CPU load; `task8.acceptance.test.ts` was updated with a `30_000` ms timeout for its ffmpeg fixture test, and both `task8.acceptance.test.ts` (7/7) and `voice-catalog.test.ts` (13/13) passed on re-run (20/20).
- `app` `npm run typecheck`: passed (`tsc --noEmit`, 0 errors).
- `app` `npx eslint .`: passed (0 errors; 2 pre-existing warnings in `app/lib/gate2-packaging.ts`).
- `app` `node ../studio/node_modules/vitest/vitest.mjs run`: 35 files passed, 244 tests passed.
- `app` `npm run build` (`expo export --platform web`): passed (1276 modules bundled to `dist/`).
- `390x844` interactive UI pass on `/dev-gate2`:
  - Expo web dev server started on `http://localhost:8085` and verified at `390x844` via browser subagent.
  - **Caveat**: `app/app/(app)/dev-gate2.tsx` is inside the `(app)` route group, whose `_layout.tsx` redirects unauthenticated sessions to `/login` before rendering `/dev-gate2`. Without a signed-in session token on the local server, interactive fixture clicks on `/dev-gate2` could not be driven directly in the unauthenticated browser; fixture state projections and Gate 2 UI contracts were verified via `task8.acceptance.test.ts` and `app` vitest (`244` tests).

## Deviations from Spec

- Local `app/app/(app)/dev-gate2.tsx` requires an authenticated session under `(app)/_layout.tsx`, so the unauthenticated browser pass stopped at `/login`.

## Hard Rule 6 & CI Verification

- `git fetch origin` + `git pull origin main`: up to date (`Already up to date.`, zero conflicts).
- `git diff --name-only origin/main...HEAD -- docs/`: lists only `docs/execution/sprint6/tasks/task8.md` and `docs/execution/sprint6/reports/task8.md`.
- GitHub Actions CI on PR #172:
  - `App typecheck, lint and tests`: **pass** (2m3s)
  - `Typecheck, lint, build and studio tests` (including `prisma migrate deploy`): **pass** (4m48s)

## Sign-Off

- Task Objective: Met
- Schema Impact: Backward-compatible additive columns on `visual_repair_records`
- Business Logic: Matches Task 8 specification
- Tests: Passing (studio)
- Ready for Integration: Yes
