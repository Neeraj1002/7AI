# Path B Phase 4 Task 1: Scale to `600s` (8–10 Min) & Re-Integrate into `studio/` Orchestrator

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, `deploy/deploy.sh`, and `.github/workflows/deploy.yml`.** This file states only Phase 4 Task 1's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.

**Objective**: Scale the proven `180s` Explainer engine to full **`600s` (8–10 min)** episodes on `B1`–`B3` (`3/3` blind watch pass) and cleanly re-integrate `ProductionBible` + `Research` + `StoryArchitect ↔ Critic` + `VisualDirector` + `AssetRouter` + `AudioDirector` + `Remotion Compositor` + `MultimodalCritic ↔ Repair` into `studio/src/run-pipeline/`, decomposing the 2,843-line `state-machine.ts` for Explainer/long-form stages and verifying Linux VPS Chromium/Remotion deployment readiness.
**Duration**: 5 to 6 days (senior systems + DevOps engineer; `600s` scale verification, `run-pipeline/` modularization, R2 persistence, CI & deploy verification).
**Depends On**: **Phase 3 Exit Gate (`3/3` `180s` Watch Scorecard PASS in `P3-T2`)**, Founder Actions `N11`, `N14`, `N15`.
**Owning Component**: Pipeline Orchestrator (`studio/src/run-pipeline/`), Remotion Compositor (`studio/src/compositor/`), Deploy/CI (`.github/workflows/deploy.yml`, `deploy/deploy.sh`).
**Success Criteria**:
1. `B1`, `B2`, and `B3` pass the 5-point Watch Scorecard at full **`600s` (8–10 min)** headlessly (`<= $6–$8` COGS per 10-min run via selective generative video caps) with zero mid-video pacing sag or cross-chapter continuity breaks.
2. `studio/src/run-pipeline/` delegates long-form Explainer runs cleanly via focused stage modules (`path-b-stage-runner.ts` + R2/disk `ProductionBible` persistence) without multiplying `state-machine.ts`'s 2,843-line bloat or mutating cross-stage JSON bags (`gate2.output.packaging`, etc.).
3. Cost metering (`UsageEvent`), `SpendReservation`, `CancellationRegistry`, `resumeOnStartup`, R2 upload, and YouTube `publishing` + `.srt` + custom thumbnail upload (`H1` verified) work end-to-end on real runs.
4. CI (`ubuntu-latest`) and VPS (`deploy.sh`) verify Remotion Chromium dependencies cleanly (`npm run typecheck`, `npm run lint`, `npm run build`, full `studio` suite).

---

## Task Requirement

### Context (Existing Behaviour)
1. Legacy `studio/src/run-pipeline/state-machine.ts` (2,843 lines) owns 8 of 9 stage handlers with ad-hoc JSON casts across `intake.output`, `gate1.output`, `video_generation.output`, and `gate2.output`.
2. Legacy `long-form.ts` hits `30m` `RESUME_STALE_WINDOW_MS` limits under sequential 100-still rate limits, loops 91s music beds, and relies on FFmpeg `long-render.ts`.
3. `deploy.yml` (`ubuntu-latest`) currently installs only `ffmpeg` and `fonts-dejavu-core`—not Chromium/Remotion headless dependencies—and `/var/www/7AI` VPS (`deploy/deploy.sh`) runs Node `24.21.0` + PM2 (`RESUME_STALE_WINDOW_MS` = 30 min).

### Required Behaviour & Acceptance Criteria
- [ ] **Step 1 (`600s` Scale & Quality Tuning):**
  - Tune `VisualDirector` rolling `ContinuityBible` + `MultimodalCritic` chapter-chunked evaluation so `600s` runs stay coherent across 5–8 chapters within `--max-usd 8.00` (`maxGenerativeVideoSeconds: 90`).
  - Pass `3/3` blind Watch Scorecard on `B1`–`B3` at `600s` before wiring into production `state-machine.ts`.
- [ ] **Step 2 (`studio/src/run-pipeline/` Modular Cutover):**
  - Add nullable `productionBibleKey` (`String?`) + `productionBibleVersion` (`Int?`) on `PipelineRun` (`schema.prisma`), persisting full `ProductionBible` cleanly in R2 (with local fallback under `DATA_DIR/bibles/`) rather than stuffing 200KB+ blobs into `PipelineStage.output`.
  - Extract clean Path B stage execution (`studio/src/run-pipeline/path-b-explainer.ts`) wired into `pipeline-runner.ts` / `state-machine.ts` for long-form `explainer` runs:
    - `intake` + `research` + `story_architecture` + `script` + `script_critic` → `paused_gate1` (with `sanctionedScriptText` + `chapters` populated cleanly for existing Gate 1 view).
    - `visual_direction` + `asset_router` + `audio_director` + `remotion_render` + `multimodal_critic` + `surgical_repair` → `paused_gate2` (preserving `previewPath`, `srtPath`, `r2PreviewKey`, `r2SrtKey`, `packaging`, and `audioDefects` contracts!).
  - Every `llm`, `ai-video`, `ai-visuals`, and `media` call records `UsageEvent` + respects `checkBudget`, `RETRY_ALLOWANCE_FACTOR`, `isCancellationRequested` (between beats/chunks, addressing `B6` long-stage cancellation!), and `resumeOnStartup` (extend `RESUME_STALE_WINDOW_MS` or emit heartbeat progress during multi-minute Remotion/Veo stages so long runs aren't falsely marked stale).
- [ ] **Step 3 (CI & VPS Deployment Readiness):**
  - Update `.github/workflows/deploy.yml` and `deploy/README.md` (if Chromium/libgbm OS libs are needed on Ubuntu for Remotion) and prove Remotion renders cleanly on `ubuntu-latest` CI.
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

### Tables Modified
- `pipeline_runs` (`PipelineRun` in `studio/src/models/schema.prisma`):
  - `productionBibleKey`: `String? @db.VarChar(255)` (R2/local key for latest `ProductionBible` snapshot; nullable for pre-Path-B runs).
  - `productionBibleVersion`: `Int?`

### Migration File
- `studio/src/models/migrations/YYYYMMDD_add_pipeline_run_bible_key/migration.sql` (strictly additive, nullable columns; zero disruption to existing rows).

### Reference
- [`docs/execution/path-b/SCHEMA.md`](../SCHEMA.md)

---

## Business Logic / State Transition

### What this task implements
Connects the proven headless Path B engine into production `PipelineRun` orchestration, preserving DB durability, cancellation, budget gates, `UsageEvent` metering, R2 storage, and YouTube `publishing`.

### Preconditions
- Phase 3 Exit Gate passed (`3/3` at `180s`).

### Postconditions
- A long-form Explainer run created via `studio/src/api/` (`runs.create`) executes end-to-end through Path B intelligence, lands cleanly at `gate1`/`gate2`, publishes Private to YouTube (video + `.srt` + custom thumbnail), and records retention into `ChannelMemory`.

### Failure Modes & Handling
- **Server restart mid-render or mid-Veo polling:** Because `ProductionBible` + SHA-256 asset caches persist continuously, `resumeOnStartup` resumes from the last completed macro-step without double-billing paid assets.
- **Worker `RESUME_STALE_WINDOW_MS` false positive:** Stage updates `updatedAt` progress heartbeat per chapter/asset batch (`recordStageProgress`), preventing false `[stale-resume-skip]` interruptions on legitimate 10-minute renders.
- **Mid-stage cancellation:** Check `isCancellationRequested(runId)` between `AssetRouter` batches and before `Remotion` render (`abort-exec.ts`), aborting cleanly without leaving zombie Chromium processes.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/run-pipeline/`: `pipeline-runner.ts`, `state-machine.ts`, `resume-on-startup.ts`, `cancellation-registry.ts`, `budget-gate.ts`, `cost-estimate.ts`.
2. `studio/src/api/routers/runs.ts` (verify `runs.get`, `gate1`, `gate2` projection expectations).
3. `.github/workflows/deploy.yml` & `deploy/deploy.sh` & `deploy/README.md`.

### Files to Create
- `studio/src/run-pipeline/path-b-explainer.ts` & `path-b-explainer.test.ts` — Clean `ProductionBible`-backed stage adapters for `PipelineRunner`.
- Prisma migration adding `productionBibleKey` & `productionBibleVersion`.

### Files to Modify
- `studio/src/models/schema.prisma` & `pipeline-run.repository.ts` — Persist `productionBibleKey`.
- `studio/src/run-pipeline/state-machine.ts` / `pipeline-runner.ts` — Route long-form Path B runs through `path-b-explainer.ts` while keeping Shorts/legacy paths intact until explicitly retired.
- `studio/src/run-pipeline/cost-estimate.ts` — Update pre-run cost estimation to reflect selective generative video + ElevenLabs + Gemini Critic pricing (`N15`).
- `.github/workflows/deploy.yml` & `deploy/README.md` — Add Remotion Chromium Linux runtime setup check.

### Non-Goals
- Do **not** build new UI screens in `app/` here (`P4-T2` handles UX simplification cleanly once backend cutover is verified).
- Do **not** expand to Shorts, Hindi, or frozen channels (`AGENTS.md` moratorium still holds until `600s` passes `3/3`).

---

## Testing

### Test Commands
```bash
cd studio
npx prisma generate
npx prisma migrate deploy
npm run typecheck
npm run lint
npm run build
npm test -- --maxWorkers=2 --testTimeout=30000
```

### Expected Results
- Full `studio` suite (including `path-b-explainer.test.ts`, cancellation, restart-resumability, and budget-cap tests) passes on CI `ubuntu-latest`.
- Real `600s` `B1`–`B3` runs (`N11`) achieve **`3/3` PASS** on `NORTH_STAR.md` Watch Scorecard, plus 1 clean Private YouTube upload (video + `.srt` + custom thumbnail `H1` verified).

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P3-T2` (`3/3` at `180s`), `N11`, `N14`, `N15`.
- **Deliverables:** Validated `600s` `B1`–`B3` benchmarks, `path-b-explainer.ts` orchestrator integration, updated `cost-estimate.ts`, CI/VPS Chromium support.
- **Unblocks:** `P4-T2` (Single-Gate UX & Cross-Episode Continuity) and lifting the `AGENTS.md` moratorium.

### Links & References
- [`docs/decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md`](../../../decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md)
- [`docs/NORTH_STAR.md`](../../../NORTH_STAR.md)
- [`deploy/deploy.sh`](../../../../deploy/deploy.sh)
