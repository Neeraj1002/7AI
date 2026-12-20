# Phase 4 Task 1A Report — Studio Orchestrator Cutover & CI Readiness

- **Branch:** `PATH_B_P4_T1A_BE`
- **Worktree:** `D:/Study Material/7AI-PATH_B_P4_T1A_BE`
- **Synced With:** `origin/main` (`e21c4fe`, fast-forwarded before final checks and PR creation)
- **Scope:** `phase4-task1-scale-longform-600s-and-reintegrate.md` (r3) — **Step 2 (`studio/src/run-pipeline/` Modular Cutover)**, **Step 3 (CI & VPS Deployment Readiness)**, and **`$0.00` `--stub` `600s` dry-run** only.
- **Spend Lock:** `$0.00` external API spend (live paid `600s` runs `B1`–`B3` held until `P3-T4` `MotionDiagram` merges).

---

## 1. R0 Inspection Table (Confirmed / Discrepancy / Unknown)

| Component | Confirmed | Discrepancy / Gap | Unknown |
| :--- | :--- | :--- | :--- |
| `studio/src/run-pipeline/pipeline-runner.ts` | `driveLoop` loops stages sequentially up to Gate 1/Gate 2 pauses, checks `isCancellationRequested`, and registers `AbortController` via `registerRunAbortController(runId)` / `getRunAbortSignal(runId)`. | None blocking; routing Path B runs at stage boundaries inside `state-machine.ts` and `script-review-stage.ts` automatically covers `pipeline-runner.ts`, `resume-on-startup.ts`, and retry routes uniformly. | — |
| `studio/src/run-pipeline/state-machine.ts` & `script-review-stage.ts` | Exposes `runIntakeStage`, `runScriptGenerationStage`, `runScriptReviewStage`, `runVideoGenerationStage`, `runVideoReviewStage`, `runGate1Stage`, `runGate2Stage`, `runPublishingStage`, `runAnalyticsStage`. Reuses existing `STAGE_NAMES`. | Legacy paths handled long-form runs only via legacy planning/production/single-pass critic paths (`runGate1Stage` reads `script_generation.output` and `ReviewLog`; `runGate2Stage` requires `video_generation.output.videoPath` and `video_review.output.{verdict, rationale}`). Needed lazy-imported cutover for `videoKind === 'long' && direction.presetKey === 'explainer'` into `path-b-explainer.ts` while syncing critic-revised scripts back into `script_generation.output`. | — |
| `studio/src/run-pipeline/resume-on-startup.ts` & `pipeline-stage.repository.ts` | `resumeStaleWindowMs` expands `RESUME_STALE_WINDOW_MS` to `LONG_FORM_RESUME_STALE_WINDOW_MS` (`3 * 60 * 60 * 1000`) when `videoKind === 'long'` and stage is `running`. | **Heartbeat bug found & fixed:** `recordStageProgress` and `patchStageOutput` in `pipeline-stage.repository.ts` did not update `updatedAt`, and `latestStageTimestamp()` in `resume-on-startup.ts` ignored `stage.updatedAt`. Both now update and inspect `updatedAt` so heartbeats extend freshness during long renders. | — |
| `studio/src/run-pipeline/cancellation-registry.ts`, `abort-exec.ts` & `studio/src/remotion/render.ts` | `cancellation-registry.ts` provides `RunCancelledError`, `isCancellationRequested`, `throwIfCancelled`, `registerRunAbortController`, `getRunAbortSignal`; `abort-exec.ts` provides `execFileWithAbort`. | `studio/src/remotion/render.ts` previously used `execFileAsync` inside `normalizeMuxedLoudness` / `probeMediaDuration` and let `renderMedia` spawn an unmanaged browser. Updated to `openBrowser('chrome')` + `registerAbortCleanup` + `execFileWithAbort` for clean Chromium/FFmpeg shutdown on abort. | — |
| `studio/src/run-pipeline/budget-gate.ts`, `usage-event.repository.ts` & `run-budget.ts` | `checkBudget`, `describeBudgetRefusal`, `assertWithinRunLimit`, and `makeLlmRetryGuard` enforce tenant/run spend limits; `sumUsageCostForRun` aggregates `UsageEvent`; `listPictureUsageByStage` counts stills tagged `metadata.part === 'still'`. | Path B orchestrator stages needed explicit `UsageEvent` metering across `intake`, `research-grounding`, `story-architect`, `script-generation`, `script-review`, `story-cold-reader`, `visual-director`, `video-generation` (`part: 'still'`/`'tts'`/`'transcription'`), `ai-video`, `sfx`, and `multimodal-video-critic`, plus `checkBudget` and `RETRY_ALLOWANCE_FACTOR` cap guards. | — |
| `studio/src/run-pipeline/cost-estimate.ts` & `cost-estimate.test.ts` | Exports `estimateRunCost`, `suggestMaxUsd`, and `RETRY_ALLOWANCE_FACTOR = 2`. Used by `runs.create` and `runs.estimateCost`. | Previously priced only legacy OpenAI stills + OpenAI TTS + Whisper. Extended with Path B Explainer pricing (`research-grounding`, `story-architect`, `visual-director`, selective generative video `DEFAULT_GENERATIVE_VIDEO_FRACTION = 0.09`, ElevenLabs TTS/Scribe/SFX, `multimodal-video-critic`) while preserving legacy long/short compatibility, and wired `presetKey` from `runs.ts`. | — |
| `studio/src/api/routers/runs.ts` | Gate 1 projections (`deriveScriptVersions`, `deriveScriptReview`) and Gate 2 projections (`deriveVideoReviewView`, `deriveLongFormRunFields`, `lastProgressAt`) are preserved. | `runs.create` and `runs.estimateCost` now pass `presetKey: request.profile?.direction?.preset` to `estimateRunCost`. Existing Gate 1/2 contracts required no breaking changes. | — |
| `.github/workflows/deploy.yml`, `deploy/deploy.sh`, `deploy/README.md` | `deploy.yml` runs `check` on `ubuntu-latest`; `deploy.sh` runs Node `24.21.0`, PM2 `sevenai`, `npm ci`, `prisma:generate`, `prisma:migrate:deploy`, `npm run build`, and health check. | `deploy.yml` and `deploy/README.md` lacked Linux Chromium/Remotion OS shared library prerequisites (`libnss3`, `libgbm1`, `libasound2t64` / `libasound2`, `fonts-liberation`, etc.) and `npx remotion browser ensure` guidance. Both are now updated. | Exact runtime Chromium launch on Ubuntu VPS must still be verified on the live VPS after deploy; `ubuntu-latest` package install will run in CI on PR open. |

---

## 2. Changes Implemented

### Schema & Additive Migration
- **`studio/src/models/schema.prisma`**: Added nullable `productionBibleKey String? @db.VarChar(255)` and `productionBibleVersion Int?` on `PipelineRun`.
- **`studio/src/models/migrations/20261220000000_add_pipeline_run_bible_key/migration.sql`**: Strictly additive idempotent SQL (`ALTER TABLE "pipeline_runs" ADD COLUMN IF NOT EXISTS ...`).
- **`studio/src/types/pipeline.types.ts` & `studio/src/models/repositories/pipeline-run.repository.ts`**: Mapped and patch-enabled `productionBibleKey` and `productionBibleVersion`.

### Orchestrator Cutover, Heartbeat, Cancellation, & Cost Estimation
- **`studio/src/run-pipeline/path-b-explainer.ts`**:
  - Implements `isPathBExplainerConfig`, `isPathBExplainerRun`, `persistRunProductionBible` / `loadRunProductionBible` (R2 + `DATA_DIR/bibles/${runId}.json` fallback), and the 5 stage handlers (`runPathBIntakeStage`, `runPathBScriptGenerationStage`, `runPathBScriptReviewStage`, `runPathBVideoGenerationStage`, `runPathBVideoReviewStage`).
  - Wires `conductResearch`, `designStorySpine`, `generateScript`, `runScriptCriticLoop`, `planVisualsForBible`, `planAudioDirection` + `narrateChapters`, `resolveAssetsForVisualPlan`, `renderExplainerWithRemotion`, `evaluateExplainerVideo`, and `runSurgicalRepairLoop`.
  - Records full `UsageEvent` metering (`part: 'still'` tags preserved for CostCard counts), enforces `checkBudget` + `RETRY_ALLOWANCE_FACTOR` spend caps, checks `isCancellationRequested` + `AbortSignal` between beats/chunks/rounds, emits `recordStageProgress` heartbeats, and preserves all Gate 1 & Gate 2 projections (`sanctionedScriptText`, `chapters`, `previewPath`, `srtPath`, `r2PreviewKey`, `r2SrtKey`, `audioDefects`, `visualDefects`).
- **`studio/src/run-pipeline/state-machine.ts` & `studio/src/run-pipeline/script-review-stage.ts`**: Minimal lazy-imported stage boundary cutover delegating long-form `explainer` runs to `path-b-explainer.ts`.
- **`studio/src/models/repositories/pipeline-stage.repository.ts` & `studio/src/run-pipeline/resume-on-startup.ts`**: Updated `recordStageProgress` and `patchStageOutput` to refresh `updatedAt: new Date()`, and updated `latestStageTimestamp()` to read `Math.max(completedAt, updatedAt, startedAt, createdAt)`.
- **`studio/src/run-pipeline/abort-exec.ts` & `studio/src/remotion/render.ts`**: Added `registerAbortCleanup` and wired `openBrowser('chrome')` (`puppeteerInstance`) + `execFileWithAbort` inside `render.ts` so mid-render cancellation closes Chromium and terminates FFmpeg cleanly.
- **`studio/src/run-pipeline/cost-estimate.ts` & `studio/src/api/routers/runs.ts`**: Added calibrated Path B Explainer cost estimation using real registries and passed `presetKey` from `runs.create` / `runs.estimateCost`.

### CI & VPS Readiness
- **`.github/workflows/deploy.yml`**: Updated `check` job to install Ubuntu Chromium/Remotion OS shared libraries (`libnss3`, `libgbm1`, `libatk1.0-0`, `libasound2t64 || libasound2`, `fonts-liberation`, etc.) alongside `ffmpeg` and `fonts-dejavu-core`.
- **`deploy/README.md`**: Documented VPS Chromium/Remotion apt prerequisites and `cd /var/www/7AI/studio && npx remotion browser ensure`.

### Tests Added / Updated
- **`studio/src/run-pipeline/path-b-explainer.test.ts`**: Unit/integration tests covering `isPathBExplainerConfig`, R2 + local disk `ProductionBible` round-trip/fallback, `$0.00` E2E flow (`intake -> script_generation -> script_review -> paused_gate1 -> video_generation -> video_review -> paused_gate2`), Gate 1/2 projection preservation (`deriveScriptVersions`, `deriveLongFormRunFields`, `deriveVideoReviewView`), `UsageEvent` metering, `checkBudget` + `RETRY_ALLOWANCE_FACTOR` refusals, `isCancellationRequested` + abort cleanup, and `resumeStaleWindowMs`.
- **`studio/src/run-pipeline/cost-estimate.test.ts`**: Added Path B Explainer cost breakdown and ceiling check.
- **`studio/src/run-pipeline/resume-on-startup.test.ts`**: Added test verifying `recordStageProgress` `updatedAt` keeps long-running stages fresh past a stale `startedAt`.

---

## 3. Verification Evidence (`$0.00` Spend)

### Scratch DB Migration Verification
- Created fresh scratch database `sevenai_scratch_p4_t1a` and ran `npx prisma migrate deploy` **twice**:
  - Pass 1: applied all 29 migrations cleanly including `20261220000000_add_pipeline_run_bible_key`.
  - Pass 2: reported `No pending migrations to apply.` (idempotent).
  - Verified `information_schema.columns` returned nullable `productionBibleKey` (`character varying`) and `productionBibleVersion` (`integer`).
  - Dropped scratch DB `sevenai_scratch_p4_t1a` afterward and applied `20261220000000_add_pipeline_run_bible_key` to `sevenai_dev`.

### `$0.00` `600s` Stub Benchmark Dry-Run
- Command: `npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 600 --stub --renderer remotion`
- Result: Exit code `0` (`34m12s` including first-time Chrome Headless Shell download `131.1 MB`):
  - `[benchmark] video (remotion + VisualDirector/AssetRouter) ok duration=793.3s beats=149 genVideoSec=20s`
  - `[benchmark] DONE totalCostUsd=$0.0000 output=D:\Study Material\7AI-PATH_B_P4_T1A_BE\studio\data\benchmarks\B1\2026-12-19_20-42-56\output.mp4`
  - Confirmed all `chrome-headless-shell` browser processes exited cleanly post-render.

### Full Studio Verification Suite (Post-Final Code Edit)
- `npx prisma generate` -> passed
- `npm run typecheck` (`tsc --noEmit`) -> passed (`0` errors)
- `npm run lint` (`eslint .`) -> passed (`0` errors)
- `npm run build` (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`) -> passed
- `npx prisma migrate deploy` -> passed (`No pending migrations to apply`)
- `npm test -- --maxWorkers=2 --testTimeout=30000` (with `MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `PREFLIGHT_DISABLED=1`):
  - **Test Files:** `256 passed | 14 skipped (270)` (14 skipped files are DB-gated integration suites when integration env flag is unset)
  - **Tests:** `2213 passed | 85 skipped (2298)`
  - **`0` failed tests** (including `no-output-cap-outside-llm.test.ts` `3/3`, `ai-video/client.test.ts` `4/4`, `runs.long-form.test.ts` `30/30`, `cost-estimate.test.ts` `11/11`, `path-b-explainer.test.ts` `6/6`, `resume-on-startup.test.ts` `11/11`).

### Channel-Literal Check (`STATUS` Rule 4)
- Searched `studio/src/**/*.ts` for frozen channel literals (`NIYT`, `COLD_OPEN`, `START_TO_SHELF`, `MARGIN_AND_MOTIVE`, `CURB_TO_CREEK`): `0` matches in any file added or modified by this task.
