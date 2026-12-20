# Path B Phase 4 Task 1: Scale to `600s` (8–10 Min) & Re-Integrate into `studio/` Orchestrator

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, `deploy/deploy.sh`, and `.github/workflows/deploy.yml`.** This file states only Phase 4 Task 1's specifics — the template governs everything else, so do not skip it.

**Revision**: r4, 2026-12-20, recorded `P4-T1A` (`PR #229`) completion (`$0.00` Step 2/3 plumbing, stub `600s`, Chromium CI merged at `33eecc4`) and gated remaining **Step 1 live paid `600s` `B1`–`B3` benchmarks** behind `P3-T4` + `P3-T5`.  
*(r3, 2026-12-20; r2, 2026-12-18; r1, 2026-12-11, first issue.)*

**Objective**: Scale the proven `180s` Explainer engine to full **`600s` (8–10 min)** episodes on `B1`–`B3` (`3/3` blind watch pass) and cleanly re-integrate `ProductionBible` + `Research` + `StoryArchitect ↔ Critic` + `VisualDirector` + `AssetRouter` + `AudioDirector` + `Remotion Compositor` + `MultimodalCritic ↔ Repair` into `studio/src/run-pipeline/`, decomposing the 2,843-line `state-machine.ts` for Explainer/long-form stages and verifying Linux VPS Chromium/Remotion deployment readiness.
**Duration**: 5 to 6 days (senior systems + DevOps engineer; `600s` scale verification, `run-pipeline/` modularization, R2 persistence, CI & deploy verification).
**Depends On**: **Phase 3 Exit Gate (`3/3` `180s` Watch Scorecard PASS in `P3-T2`)**, Founder Actions `N11`, `N14`, `N15`; **Step 1 live paid `600s` runs additionally wait on `P3-T4` (`MotionDiagram`) and `P3-T5` (Editorial Craft & Visual Skins)**. *(Step 2 & Step 3 `$0.00` plumbing/CI shipped cleanly as `P4-T1A` in `PR #229`.)*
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
- [ ] **Step 1 (`600s` Scale & Quality Tuning — Strictly Under Cost-Control Protocol Below):**
  - Tune `VisualDirector` rolling `ContinuityBible` + `MultimodalCritic` chapter-chunked evaluation so `600s` runs stay coherent across 5–8 chapters within `--max-usd 8.00` (`maxGenerativeVideoSeconds: 54`, keeping `DEFAULT_GENERATIVE_VIDEO_FRACTION = 0.09` instead of `90s` unless explicitly overridden).
  - Pass `3/3` blind Watch Scorecard on `B1`–`B3` at `600s` before wiring into production `state-machine.ts`.
- [ ] **Cost-Control & Stage-Gating Protocol (Mandatory — Avoid Repeated Paid `600s` Runs):**
  1. **Zero-Spend Plumbing & Dry-Run First (`$0.00`):** Run `1` full `600s --stub` benchmark pass first (`--seconds 600 --stub --renderer remotion`) to catch Remotion Chromium memory/timeouts, `MultimodalCritic` `240s` chapter-chunking bugs (`> 300s`), and `ContinuityBible` growth at `$0.00`. Complete **Step 2 (`path-b-explainer.ts`, Prisma migration, `UsageEvent`, cancellation, heartbeat)** and **Step 3 (Ubuntu Chromium CI)** using `--stub` / mocked unit & integration tests (`$0.00`) before live runs.
  2. **Tune Prompts on `180s`, Never `600s`:** If a `VisualDirector` or `MultimodalCritic` rule change is needed during `P4-T1`, verify it on `180s` (`~$2.30`) or `--from-stage video_review` (`~$0.06`) first rather than burning `$7–$8` on `600s` retries.
  3. **Gate `B1` (`600s`) Alone Before `B2`/`B3`, With Pre-Media Checkpoints:** Run `--brief B1 --seconds 600` first in stages:
     - `--stop-after script_review` (`~$0.80`): verify script structure, factual grounding, and zero unfixed critic defects before any TTS/asset spend.
     - `--stop-after plan` (`~$1.20`): inspect `production-bible.json` (`continuityBible`, scale/style alignment, `<7s` beat clauses, card specs) before triggering Stage 3 media (`~$5.50+` across TTS + stills + Veo).
     - Execute `video` + `video_review` from the verified checkpoint (`--from-stage video`).
  4. **Never Full-Regenerate for Localized Fixes:** Use `--render-only` (`$0.00`) for card/pacing/render fixes, `--from-stage video_review` (`~$0.06–$0.15`) for critic checks, and `--repair-existing` (`$0.06–$0.50`) for localized beat/audio repairs (preserving SHA-256 cached stills, TTS, and Veo clips).
  5. **Gate `B2` & `B3` + Reuse `B1` for `H1`:** Only run live `600s` on `B2` and `B3` after `B1` (`600s`) passes founder watch inspection, and reuse `B1`'s `600s` output MP4 for the Private YouTube upload check (`H1`) instead of generating a 4th `600s` video.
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
- Full `studio` suite (including `path-b-explainer.test.ts`, cancellation, restart-resumability, and budget-cap tests) and `--stub` `600s` pipeline pass on CI `ubuntu-latest` (`$0.00`).
- Real `600s` `B1`–`B3` runs (`N11`, following the solo-`B1` pre-media gate protocol above) achieve **`3/3` PASS** on `NORTH_STAR.md` Watch Scorecard, plus 1 clean Private YouTube upload reusing the `B1` `600s` artifact (video + `.srt` + custom thumbnail `H1` verified).

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P3-T2` (`3/3` at `180s`), `N11`, `N14`, `N15`; plus `P3-T4` (`MotionDiagram`) and `P3-T5` (Editorial Craft & Visual Skins) before Step 1 live paid `600s` runs (`Step 2` & `Step 3` `$0.00` plumbing/CI shipped in `P4-T1A` `PR #229`).
- **Deliverables:** Validated `600s` `B1`–`B3` benchmarks, `path-b-explainer.ts` orchestrator integration, updated `cost-estimate.ts`, CI/VPS Chromium support.
- **Unblocks:** `P4-T2` (Single-Gate UX & Cross-Episode Continuity) and lifting the `AGENTS.md` moratorium.

### Links & References
- [`docs/decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md`](../../../decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md)
- [`docs/NORTH_STAR.md`](../../../NORTH_STAR.md)
- [`deploy/deploy.sh`](../../../../deploy/deploy.sh)

---

## Revision Log

- **r4 (2026-12-20):** Recorded `P4-T1A` (`PR #229`, `$0.00` Step 2/3 orchestrator cutover & CI) merged at `33eecc4`; updated live paid `600s` gate to wait on both `P3-T4` (`PR #228`) and `P3-T5` (`phase3-task5-editorial-craft-and-visual-skins.md`).
- **r3 (2026-12-20):** Clarified dependency boundary with `P3-T4` (`MotionDiagram` Engine): `$0.00` Step 2 (`path-b-explainer.ts` + Prisma migration + `UsageEvent` + cancellation/heartbeat) and Step 3 (`600s --stub` + Ubuntu Chromium CI) can proceed immediately, while live paid `600s` `B1`–`B3` runs hold until `P3-T4` lands.
- **r2 (2026-12-18):** Tightened `maxGenerativeVideoSeconds` from `90` to `54` (`DEFAULT_GENERATIVE_VIDEO_FRACTION = 0.09`) and added the mandatory 5-step Cost-Control & Stage-Gating Protocol (`$0.00` stub/Step 2–3 verification, `180s`-first prompt tweaks, solo `B1` pre-media checkpoint inspection before `B2`/`B3`, localized `--repair-existing` reuse, and reusing `B1` `600s` for `H1` YouTube verification).
- **r1 (2026-12-11):** First issue.
