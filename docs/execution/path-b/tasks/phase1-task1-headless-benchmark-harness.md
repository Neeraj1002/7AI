# Path B Phase 1 Task 1: Headless Explainer Benchmark Harness & Baseline Capture

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md`, `AGENTS.md`, and `docs/NORTH_STAR.md`.** The template defines the Git Workflow, Hard rules (1 to 9), the `STATUS.md` ownership rule, and the report shape. This file states only Phase 1 Task 1's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.
**Status**: **Implemented** (PR `#208` on `PATH_B_P1_T1_BE`; `B1` `180s` baseline watch verdict in PR `#210` — see [`reports/phase1-task1.md`](../reports/phase1-task1.md)).

**Objective**: Decouple creative quality R&D from `studio/src/run-pipeline/state-machine.ts` and `app/` gates by creating a standalone headless CLI benchmark runner (`studio/scripts/benchmark-explainer.ts`) that runs the existing Explainer pipeline at `180s` (`3 min`) on `B1`–`B3`, writes reproducible local manifests/cost logs without touching Postgres stage gates, fixes the `brief-sections.ts` inline `Visuals:` leakage bug if encountered, and captures the `B1` baseline cut.
**Duration**: 2 days (single backend engineer; CLI orchestration + offline unit tests + 1 controlled `180s` baseline run).
**Depends On**: `main` (repo `b8f54b7`), `NORTH_STAR.md` locked `ChannelProfileData`, Founder Actions `N4`, `N6`, `N10`.
**Owning Component**: Benchmark CLI (`studio/scripts/benchmark-explainer.ts`), Intake Brief Partitioner (`studio/src/intake/brief-sections.ts`).
**Success Criteria**:
1. Running `npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180` executes Intake → Script Generation → Script Review → Long-Form Video Generation (`180s`) → Video Review headlessly, saving `mp4`, `srt`, `script.txt`, `manifest.json`, and exact itemized USD cost under `studio/data/benchmarks/<benchmarkId>/<timestamp>/` without requiring `paused_angle`, `Gate 1`, `Gate 2`, or `app/`.
2. Supports `--stub` mode (zero API spend using existing `MEDIA_STUB`/`AI_VISUALS_STUB`/`INTAKE_STAGE_STUB` or deterministic mocks) and `--from-stage` replay from a saved manifest JSON.
3. Fixes `studio/src/intake/brief-sections.ts` so blank lines inside a multi-paragraph `Visuals:` block or inline `Topic: ... Visuals:` headers do not leak visual directives into `narrativeBrief`.
4. Zero channel-specific literals added to `studio/src/` (`STATUS` rule 4 / Key Principle 11); benchmark topics (`B1`–`B3`) live strictly in fixture files/docs (`studio/data/benchmarks/briefs/`).

---

## Task Requirement

### Context (Existing Behaviour)
1. Today, `studio/scripts/long-form-real-run.ts` directly imports `createRun`, `runIntakeStage`, `runScriptGenerationStage`, `runScriptReviewStage`, `runVideoGenerationStage`, and `runVideoReviewStage` from `studio/src/run-pipeline/state-machine.ts` (2,843 lines). Running a single test requires live Postgres, creates `PipelineRun`/`PipelineStage` rows, writes synthetic `gate1` approvals, triggers R2 uploads, and defaults to `600s` (`10 min`) or hardcoded Eiffel Tower test briefs (`long-form-real-run.ts:21-51`).
2. `studio/src/intake/brief-sections.ts` (`partitionBriefText`) uses `^`-anchored `VISUAL_HEADER_RE` and resets `mode = 'narrative'` on blank lines (`brief-sections.ts:93`), causing multi-paragraph `Visuals:` blocks or inline headers to leak into `narrativeBrief`.
3. No baseline `180s` Explainer cut exists yet on `B1` (*Why Mexico City Is Sinking*) in `docs/NORTH_STAR.md` §4.

### Required Behaviour & Acceptance Criteria
- [ ] `studio/scripts/benchmark-explainer.ts` parses `--brief <B1|B2|B3|path>`, `--seconds <number>` (default `180`), `--from-stage <stage>`, `--manifest <path>`, `--stub`, and `--max-usd <number>` (hard pre-dispatch spend cap, default `2.50` for `180s`).
- [ ] Loads the `ChannelProfileData` JSON cleanly from `docs/NORTH_STAR.md` (or an explicit `--profile <jsonPath>` override), resolves config via `resolveChannelConfig`, and runs pure stage functions (`parseBrief`, `fetchSourceExcerpt`, `generateLongScript`, `reviewScript`, `planLongVideoProduction`, `generateLongVideo`, `reviewVideo`) directly without touching Postgres `PipelineRun` / `PipelineStage` tables or R2.
- [ ] Emits a deterministic run directory `studio/data/benchmarks/<briefId>/<runTag>/` containing `output.mp4`, `subtitles.srt`, `script.txt`, `run-summary.json` (per-stage latency, token/image/TTS costs, `reviewVideo` metrics), and `checkpoint.json` for `--from-stage` replay.
- [ ] `studio/src/intake/brief-sections.ts` preserves `mode = 'visual'` across blank lines inside `Visuals:` sections until an explicit narrative/constraint header appears, and strips inline `Visuals:` suffixes cleanly.
- [ ] `--stub` mode runs end-to-end in CI / dev with zero external API calls (`$0.00`).
- [ ] Live `B1` (`180s`) baseline run executes once (within `--max-usd 2.50`) and outputs an inspectable MP4 + scorecard template for the founder to grade in `docs/NORTH_STAR.md` §4.
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4): report includes grep proof.

---

## Schema Impact

**No schema changes.**  
Headless runs persist artifacts solely to `studio/data/benchmarks/` (gitignored except tracked fixture briefs under `studio/data/benchmarks/briefs/`).

---

## Business Logic / State Transition

### What this task implements
A local CLI driver that sequences existing pure stage functions sequentially without mutating Postgres state machines (`PipelineRun.status`, `Gate 1`, `Gate 2`, `paused_angle`).

### Preconditions
- `studio/.env.local` configured (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`; plus `FFMPEG_PATH`/`FFPROBE_PATH`).
- Benchmark brief fixture files (`B1.txt`, `B2.txt`, `B3.txt`) created with verified source URLs from `docs/channel_bibles/INFRASTRUCTURE_ENGINEERING_CONTENT_PLAN.md` and `docs/NORTH_STAR.md`.

### Postconditions
- Output folder under `studio/data/benchmarks/` contains complete video, subtitles, script, and telemetry even if `reviewVideo` returns `'fail'` (failed cuts are saved as evidence rather than discarded).
- Running `--from-stage video --manifest <path>` reuses saved script/plan data without re-spending LLM script tokens.

### Failure Modes & Handling
- **Cost cap exceeded (`--max-usd`):** Abort before dispatching the next paid step; save partial `checkpoint.json` and partial `run-summary.json` with spent USD to disk.
- **Stage failure (e.g., `LayoutValidationError` or `ShortDurationExceededError`):** Catch, write error stack + partial artifacts into `run-summary.json`, exit non-zero cleanly without leaving orphan FFmpeg processes.
- **Idempotency:** Each invocation generates a timestamped folder (or resumes explicitly via `--manifest`); disk-cached AI stills in `ai-visuals/cache.ts` naturally avoid double-paying across retries.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/scripts/long-form-real-run.ts` (current operator runner and `generateLongVideo` arguments).
2. `studio/src/intake/brief-sections.ts` & `studio/src/intake/brief-sections.test.ts`.
3. `studio/src/channel-profile/resolve.ts`, `studio/src/agents/script-generation/index.ts`, `studio/src/agents/video-generation/long-form.ts`, `studio/src/agents/video-intelligence/index.ts`.
4. `.gitignore` (ensure `studio/data/benchmarks/*` outputs/MP4s are ignored while `briefs/*.txt` can be tracked).

### Files to Create
- `studio/scripts/benchmark-explainer.ts` — Headless CLI benchmark harness.
- `studio/data/benchmarks/briefs/B1-mexico-city.txt`, `B2-netherlands.txt`, `B3-panama.txt` — Fixed benchmark brief fixtures matching `docs/NORTH_STAR.md`.
- `studio/src/intake/brief-sections.ts` *(modify)* & `studio/src/intake/brief-sections.test.ts` *(modify)* — Fix multi-paragraph `Visuals:` reset and inline directive leak.

### Files to Modify
- `.gitignore` — Ignore `studio/data/benchmarks/` generated outputs (`*.mp4`, `*.srt`, `runs/`) while keeping `studio/data/benchmarks/briefs/` tracked.

### Architecture, Contracts & Interfaces
```ts
// CLI contract inside studio/scripts/benchmark-explainer.ts
export type BenchmarkStage = 'intake' | 'script' | 'script_review' | 'plan' | 'video' | 'video_review';
export type BenchmarkRunSummary = {
  runTag: string;
  briefId: string;
  targetSeconds: number;
  stages: Record<BenchmarkStage, { status: 'ok' | 'fail' | 'skipped'; durationMs: number; costUsd: number; error?: string }>;
  totalCostUsd: number;
  outputMp4Path?: string;
  reviewVerdict?: string;
};
```
- **Non-Goals:** Do **not** modify `state-machine.ts`, `long-form.ts`, `pacing.ts`, `framing.ts`, `app/`, or `schema.prisma` in this task. Do **not** auto-publish to YouTube.

### Detailed Steps
1. **R1 — Fix `brief-sections.ts`:** Update `partitionBriefText` so blank lines inside `Visuals:` preserve `mode` until an explicit narrative/constraint header (`^Topic:`, `^Constraint:`, `^Sources:`, etc.) and handle inline `Visuals:` segments. Add regression tests in `brief-sections.test.ts`.
2. **R2 — Benchmark Brief Fixtures:** Create `B1`–`B3` brief fixtures with verified URLs (`FactPolicy = 'brief-only'`).
3. **R3 — Build `benchmark-explainer.ts`:** Parse CLI flags, load profile from `NORTH_STAR.md` via `ChannelProfileDataSchema.parse`, wire pure stage functions sequentially with per-stage timing and USD metering (`--max-usd` guard), support `--stub` and `--from-stage`, and write `run-summary.json`.
4. **R4 — Baseline Capture:** Run `--stub` verification first, then execute 1 live `180s` run on `B1` (`--max-usd 2.50`) and record exact output path, cost, latency, and observed failures for founder watch grading.

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/intake/brief-sections.test.ts
npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --stub
```

### Expected Results
- Typecheck, lint, build, and `brief-sections.test.ts` pass cleanly.
- `--stub` execution produces a complete `run-summary.json` and stub `.mp4` at `$0.00` without Postgres connection errors.
- Live `B1` `180s` run stays `<= $2.50` and produces an inspectable `.mp4` (and logs exact failure reason cleanly if an existing bug like `long-form.ts` card dwell triggers—providing hard evidence rather than masking it).

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `main` (`b8f54b7`), `NORTH_STAR.md`, `N4`/`N6`/`N10`.
- **Deliverables:** `studio/scripts/benchmark-explainer.ts`, `B1`–`B3` brief fixtures, `brief-sections.ts` fix + tests, baseline `B1` MP4 & cost log.
- **Blocks:** `P1-T2` (`ProductionBible` integration target) and `P1-1` Baseline Scorecard entry.

### Links & References
- [`AGENTS.md`](../../../../AGENTS.md)
- [`docs/NORTH_STAR.md`](../../../NORTH_STAR.md)
- [`docs/execution/path-b/MASTER_IMPLEMENTATION_PLAN.md`](../MASTER_IMPLEMENTATION_PLAN.md)
- [`docs/execution/path-b/BUSINESS_LOGIC.md`](../BUSINESS_LOGIC.md)
