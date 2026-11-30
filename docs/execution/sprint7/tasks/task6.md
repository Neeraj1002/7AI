# Sprint 7 Task 6: Durable Mid-Stage Cancellation (`B6`) & Deterministic Pipeline E2E Smoke (`P24`)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 6's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue (planned post-Sprint-6 Task 16; note that **Studio CI Test Gate (`P25`)** was pulled forward into Sprint 6 Task 9 `r2`).

**Objective**: Harden operational reliability at scale by (1) replacing in-memory between-stage cancellation with **durable DB-backed + `AbortSignal`-propagated mid-stage cancellation** across FFmpeg, TTS, and still/stock batches (`B6`), and (2) adding a **deterministic, zero-live-spend full-pipeline E2E smoke suite (`P24`)** exercising intake through real FFmpeg render, Gates 1/2, video review, and stubbed publish inside the CI test gate.
**Duration**: 4 to 5 days (single backend engineer; pipeline runner concurrency tests + deterministic E2E fixture harness + CI verification).
**Depends On**: Sprint 6 Task 9 `r2` merged to `main` (provides the base **Studio CI Test Gate** in `.github/workflows/deploy.yml`). Can run after Sprint 7 Tasks 1–2 settle planner/render interfaces, or start cancellation (`R1`) independently once Task 9 merges.
**Owning Component**: Pipeline Runner & Orchestrator (`studio/src/run-pipeline/pipeline-runner.ts`, `cancellation-registry.ts`, `state-machine.ts`), Stage Adapters (`video-generation/`, `media/`, `ai-visuals/`), E2E Smoke Suite & CI (`.github/workflows/deploy.yml`).
**Success Criteria**:
1. Canceling an in-flight Short or Long run while `video_generation` (FFmpeg render, TTS chunk loop, stock download, or AI still batch) or `script_generation` is executing **aborts active child processes and provider calls within seconds** rather than waiting for the whole stage to finish (`B6` in `docs/STATUS.md`), and cancellation intent survives server restart.
2. Process cleanup leaves zero orphan `ffmpeg` processes, releases any uncommitted budget reservations cleanly (`budget-gate.ts`), and transitions cleanly to `'cancelled'` without falsely triggering `'failed'` alerts or `publishing-recovery` retries.
3. A single fast (`< 45 s`), zero-network, deterministic **Full-Pipeline E2E Smoke Test (`P24`)** runs on fixture MP4/PNG/WAV assets through real orchestrator transitions (`intake` -> `script` -> `gate1` approve -> `plan` -> real FFmpeg Short & mini-Long render -> `video_review` -> `gate2` approve -> stubbed `publishing` -> terminal state) inside CI (`Studio CI Test Gate`) with `$0` API spend.
4. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `.github/workflows/deploy.yml` CI checks pass cleanly on PR + push, and all `studio` test suites pass.

---

## Task Requirement

### Context
*(Note: The `Studio CI Test Gate` (`P25`) was prioritized forward into Sprint 6 Task 9 (`r2`, `.github/workflows/deploy.yml`) so backend unit tests already gate PRs. This task completes the remaining reliability floor before scaling channel volume.)*

1. **In-memory between-stage cancellation (`B6`):** `studio/src/run-pipeline/pipeline-runner.ts` checks `isCancellationRequested(runId)` from an **in-memory** `cancellation-registry.ts` only at the top of `driveLoop` between stages. Once `video_generation` enters `generateVideo` or `generateLongVideo` (several minutes of TTS chunks, image fetches, and FFmpeg encodes), clicking Cancel cannot stop active FFmpeg/API work, wastes API/CPU spend, and is forgotten if the worker restarts mid-stage.
2. **No automated full-lifecycle E2E test (`P24`):** Individual modules have strong unit and FFmpeg render tests, yet wiring changes across `parse-brief` -> `script` -> `gate1` -> `video_generation` -> `video_review` -> `gate2` -> `publishing` can drift without an automated `$0` end-to-end smoke harness verifying state transitions and real rendered MP4 artifacts together (`PLAN.md` `P24`).

### Acceptance Criteria
- [ ] Run cancellation state is persisted durably (e.g., existing `PipelineRun` `status` / `cancellationRequestedAt` / stage cancel flag — inspect `schema.prisma` first in `R0` to see what columns already exist vs safe metadata) AND cached locally via `AbortController` registered per active run in `pipeline-runner.ts`.
- [ ] `AbortSignal` propagates cleanly into:
  - FFmpeg/FFprobe `execFile` / `spawn` helpers (killing active FFmpeg child processes promptly on abort without hanging Windows/Linux CI workers),
  - `narrateChapters` / Shorts TTS synthesis & transcription loops,
  - `generateStills` / `stock-shotlist` batch loops (checking `signal?.aborted` before every paid request).
- [ ] Restart / recovery safety: if `studio` restarts mid-run for a run flagged for cancellation, `driveLoop` / startup recovery honors durable cancellation immediately without resuming heavy stages or triggering `publishing-recovery` false stalls (`publishing-recovery.ts`).
- [ ] On abort during `video_generation`, any held spend reservation (`run-budget.ts` / Task 7) reconciles cleanly to actual spent amount and never leaves phantom locked budget.
- [ ] Deterministic E2E smoke test (`pipeline-e2e.smoke.test.ts`) exercises full Short + Long mini-lifecycle using stubbed LLM/TTS/still/YouTube providers (`media/stub.ts`, `ai-visuals/stub.ts`, `publishing/stub.ts` + silent WAV/solid PNG/clip fixture) paired with **real `state-machine.ts` transitions + real FFmpeg render + `video-intelligence` audio/frame probe**.
- [ ] `.github/workflows/deploy.yml` executes the E2E smoke check cleanly inside the Studio CI gate (with explicit timing guardrail `< 60 s`).
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

Inspect `studio/src/models/schema.prisma` (`PipelineRun` columns around `status`, `endReason`, `cancelledAt`, `errorMessage`) during **R0**:
- **Preferred:** Use existing `PipelineRun` status/timestamp/JSON metadata if sufficient (`end-reason.ts`, `cancel` fields already in schema) for **zero schema changes**.
- **If an explicit indexed `cancelRequestedAt` column proves required:** Stop and document/add a clean idempotent Prisma migration and verify both fresh DB deploy (`prisma migrate deploy`) and existing rows cleanly per `TASK_TEMPLATE.md` Schema Impact rules.

---

## Business Logic / State Transition

### What this task implements
Upgrades runtime execution of `cancel` / `AbortSignal` propagation inside `pipeline-runner.ts` -> `state-machine.ts` -> child agents, plus end-to-end lifecycle verification (`P24`).

### Preconditions
- `pipeline-runner.ts` owns single-worker / per-run execution loop (`driveLoop`) and interacts cleanly with `cancellation-registry.ts` and `budget-gate.ts`.

### Postconditions & Cache Invalidation Rules
- **No partial zombie processes:** Aborting a run guarantees spawned FFmpeg child PIDs terminate cleanly (`SIGTERM`, bounded grace -> `SIGKILL` fallback) before transition to `'cancelled'`.
- **Clean stage termination:** An aborted stage throws an internal typed `RunCancelledError` (never counted as a transient retryable provider outage in `retry-with-backoff.ts` and never logged as an unexpected crash alert).
- **Publish safety:** Once `publishing` crosses `beforeBytes` / `youtubeVideoId` upload commit point (`resumable-upload.ts`), respect upload reconciliation guarantees (`B6` must never corrupt an already-committed YouTube upload into a mystery orphan; cancel cleanly stops *before* upload commit or reconciles outcome cleanly afterward).

### Failure Modes & Handling
- **Signal missed inside long FFmpeg command:** Passing `{ signal }` to Node `child_process` (`execFile`/`spawn`) plus explicit kill-tree cleanup ensures Windows & Linux processes exit immediately on cancel.
- **Transient retry loop swallows abort:** Ensure `retry-with-backoff.ts` treats `AbortError` / `RunCancelledError` as immediate non-retryable termination.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/run-pipeline/`: `pipeline-runner.ts`, `cancellation-registry.ts`, `state-machine.ts`, `retry-with-backoff.ts`, `publishing-recovery.ts`, `end-reason.ts`, `pipeline-runner.cancel.test.ts`.
2. `studio/src/models/schema.prisma` (`PipelineRun` cancel/end fields).
3. `studio/src/agents/video-generation/` (`index.ts`, `long-form.ts`, `long-render.ts`, `long-narration.ts` — every `execFile`/`spawn` & batch loop).
4. `studio/src/media/stub.ts`, `studio/src/ai-visuals/stub.ts`, `studio/src/agents/publishing/stub.ts`, and `.github/workflows/deploy.yml`.

---

### R1. Durable Mid-Stage Cancellation & `AbortSignal` Propagation (`B6`)

#### Where
- `studio/src/run-pipeline/cancellation-registry.ts`, `pipeline-runner.ts`, `state-machine.ts`, `retry-with-backoff.ts`
- `studio/src/agents/video-generation/index.ts`, `long-form.ts`, `long-render.ts`, `long-narration.ts`
- `studio/src/ai-visuals/client.ts` & `studio/src/stock-footage/client.ts` *(accept optional `AbortSignal`)*

#### Fix
1. Persist cancel request durably (DB status/flag check in `isCancellationRequested` helper) *and* trigger an active `AbortController` registered in `cancellation-registry.ts` for any live in-process run.
2. Thread `signal: AbortSignal` cleanly from `pipeline-runner.ts` -> `state-machine.ts` stage handlers -> child loops (`narrateChapters`, still batch, stock download, `resumable-upload.ts` already accepts `hooks.signal`, and FFmpeg `execFile`/`spawn` wrappers).
3. Teach `retry-with-backoff.ts` to exit immediately without backoff or retry counting when `signal.aborted` is true or `RunCancelledError` is thrown; confirm `budget-gate` reconciles spent tokens/stills accurately on abort.

#### Verify
- Integration test triggering cancel *during* an active multi-second stubbed TTS/FFmpeg stage: verify child process terminates early (well below full render duration), state settles cleanly to `'cancelled'`, zero retries fire, and spend reconciliation stays exact.
- Simulated restart test: mark run cancel-requested in DB without in-memory registry entry, start `driveLoop`, confirm run transitions cleanly to `'cancelled'` without executing next stage.

---

### R2. Deterministic Full-Pipeline E2E Smoke Suite (`P24`)

#### Where
- `studio/src/run-pipeline/pipeline-e2e.smoke.test.ts` *(new)*
- `.github/workflows/deploy.yml` *(verify CI runs this cleanly within `Studio CI Test Gate`)*

#### Fix
1. Build a self-contained, zero-network fixture harness using existing repo test stubs (`media/stub.ts`, `ai-visuals/stub.ts`, `publishing/stub.ts`, temp SQLite/mocked Prisma store matching existing `run-pipeline` test patterns) + real `ffmpeg`:
   - Exercise a full Short lifecycle AND a compact 2-chapter Long lifecycle: brief intake -> script gen & review -> Gate 1 approval -> plan (including Sprint 7 Task 1 hybrid/card slots if merged) -> real FFmpeg render -> `video_intelligence` probe -> Gate 2 approval -> stubbed publish (`youtubeVideoId` recorded).
2. Assert exact produced artifacts: playable MP4 dimensions (`1080x1920` and `1920x1080`), `-14 LUFS` audio check, `audioTimelineProblem === null`, SRT/ASS outputs present, and expected `PipelineStage` audit trail complete at `$0` external cost.

#### Verify
- `npx vitest run src/run-pipeline/pipeline-e2e.smoke.test.ts` runs deterministically in `< 45 s` offline and passes in GitHub Actions `ubuntu-latest` CI.

---

### R3. Same-Cause Sweep (Hard Rule 9)

Search `studio/` for:
1. All `execFile` / `spawn` / `promisify(execFile)` calls running FFmpeg/FFprobe — verify every long-running render call accepts `{ signal }` and cleans up child processes on abort.
2. All `cancellation-registry` callers & `cancelRun` handlers in `runs.ts` / `pipeline-runner.ts` — confirm Short, Long, and paused Gate runs cancel uniformly.
3. All `stub.ts` implementations (`media`, `ai-visuals`, `publishing`) — ensure E2E smoke test verifies real production schemas without drifting into fake shadow types.

---

## Key Code Patterns to Follow

1. **Upload safety over blind abort (`resumable-upload.ts`):** Notice `resumable-upload.ts` already guards duplicate YouTube video insertions via session reconciliation; abort before bytes commit or let post-commit reconciliation finish safely.
2. **No silent background timers or leaked child processes:** Ensure every FFmpeg test & abort path cleans up temp dirs and child PIDs (`vitest` exits cleanly with zero `--force` hangs).
3. **Real CI parity:** Keep E2E smoke test fast, `$0`, and deterministic so it stays permanently enabled on every PR in `.github/workflows/deploy.yml`.

---

## Not in this task

- Adding the initial Studio Vitest CI workflow itself (completed in Sprint 6 Task 9 `r2`; Task 6 only ensures `pipeline-e2e.smoke.test.ts` runs reliably inside it).
- Feature additions to video pacing, SFX, intake fetcher, animated cards, or publishing extras (`Sprint 7 Tasks 1–5`).

---

## Testing

### Test Commands
Run from `<worktree>/studio`:
```bash
npm run typecheck
npm run lint
npm run build
npx vitest run src/run-pipeline/pipeline-runner.cancel.test.ts
npx vitest run src/run-pipeline/pipeline-e2e.smoke.test.ts
npx vitest run src/run-pipeline/
```
*(Plus full `npm test` solo with no competing heavy processes, matching `.github/workflows/deploy.yml`.)*

### Expected Results
- Typecheck, lint, build: 0 errors/warnings.
- Mid-stage cancel aborts active child processes rapidly cleanly on both local Windows and CI Linux; restart cancel recovers cleanly.
- E2E smoke suite completes Short + Long lifecycles with real FFmpeg verification and `$0` network calls, and CI PR checks pass green.

---

## Report

Write your completion report at: `docs/execution/sprint7/reports/task6.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and exact task doc revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table (including exact Prisma cancel fields & `execFile`/`spawn` audit).
3. Mid-stage cancel timing proof (before vs after abort cutoff) + restart recovery verification.
4. E2E smoke test breakdown (`pipeline-e2e.smoke.test.ts` stage trace, runtime, real FFmpeg probe output).
5. Same-cause sweep table + channel-literal grep proof across `studio/` and `app/`.
6. Full verification + GitHub Actions CI green run confirmation.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/PLAN.md` (`P24`, `P25`) · `docs/STATUS.md` (`B6`)
- `.github/workflows/deploy.yml` · `studio/src/run-pipeline/` · `studio/src/agents/video-generation/`

---

## Revision log
- r1, 2026-11-29: first issue (planned post-Sprint-6 Task 16). Adds durable DB + `AbortSignal` mid-stage cancellation (`B6`) and `$0` deterministic full-pipeline E2E smoke test (`P24`) wired into the Studio CI Test Gate from Sprint 6 Task 9 `r2`.
