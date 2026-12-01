# Sprint 7 Bug Fix: Multi-Defect `targeted_repair` & Still-Cache Reuse on `video_review` Retries (Long-Form + Shorts)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only this bug-fix task's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-02, first issue.

**Objective**: Stop `video_review` retries from regenerating and re-billing all stills from scratch in both **Long-form** and **Shorts** by: (1) extending `targeted_repair` (`state-machine.ts`) to support `1..5` located `visualDefects` on **both** Long-form (`STILL_SIZE_LANDSCAPE`) and Shorts (`STILL_SIZE_PORTRAIT`), and (2) passing `previousPlan` into `planVideoProduction` (`plan.ts`) and `planLongVideoProduction` (`plan-long.ts`) on full-plan `fixNotes` retries so unaffected `scenePrompts` remain byte-identical and hit `stillCacheKey`.
**Duration**: 3 to 4 days (backend engineer; offline unit + `$0` stubbed FFmpeg replay tests).
**Depends On**: `main` (post-`PR #187`).
**Owning Component**: Pipeline State Machine (`studio/src/run-pipeline/state-machine.ts`), Video Planning (`studio/src/agents/video-generation/plan.ts`, `plan-long.ts`), Video Generation (`long-form.ts`, `index.ts`), Planner Prompts (`studio/src/prompts/system-prompts.ts`).
**Success Criteria**:
1. When `video_review` fails with `1..5` located `visualDefects` in **either** Long-form or Shorts, `targeted_repair` regenerates **only** those failing scenes and re-muxes using existing cached stills for all other scenes.
2. When a `video_review` retry falls back to full re-planning (`0` or `> 5` located defects, or structural/caption `fixNotes`), `plan.ts` and `plan-long.ts` receive `previousPlan` and preserve unaffected scene prompts verbatim so `stillCacheKey` (`cache.ts`) reuses all unchanged stills at `$0` image-gen cost.
3. Stubbed replay tests (`MEDIA_STUB=1`, `AI_VISUALS_STUB=1`) prove both a 2-defect Long-form retry and a 1-defect Shorts retry dispatch image generation **only** for the failed scene(s).
4. Zero channel-specific literals exist in code (`STATUS` rule 4), and `npm run typecheck`, `npm run lint`, `npm run build`, plus full `studio` test suite pass.

---

## Task Requirement

### Context
Currently, `state-machine.ts:865` only runs `targeted_repair` when Long-form `video_review` fails with **strictly 1** defect (`reviewOutput.visualDefects?.length === 1`). In all other cases—**all Shorts `video_review` retries**, and **Long-form retries with `0` or `2+` located defects**—`state-machine.ts` re-runs `plan.ts` / `plan-long.ts` with `fixNotes` in the input hash (`plan-long.ts:303`), discarding the prior plan, rewriting every scene prompt, missing `stillCacheKey` on every scene, and re-billing the entire video's stills from scratch.

### Acceptance Criteria
- [ ] `state-machine.ts` supports `targeted_repair` for `1 <= visualDefects.length <= 5` (Long-form) and `1 <= visualDefects.length <= 3` (Shorts), matching `STILL_SIZE_LANDSCAPE` vs. `STILL_SIZE_PORTRAIT` cleanly from `videoKind`.
- [ ] For multi-defect `targeted_repair`, `reserveAtomic` reserves `N` `still_repair` operations + `1` `repair_verification` (using `boundSceneKey`) before dispatching replacements, and `repairBaselineOutput` preserves all unaffected scenes/audio.
- [ ] When `targeted_repair` is not applicable (e.g., `0` located defects or `> 5` defects), `state-machine.ts` passes `previousPlan` into `plan.ts` / `plan-long.ts`.
- [ ] `buildShortPlannerSystemPrompt` and `buildLongPlannerSystemPrompt` (**Layer 2** per `PROMPT_LAYERS.md`, updating `prompt-goldens.json`) instruct the planner on a `fixNotes` retry with `previousPlan` to **keep every unaffected scene prompt byte-identical** and modify only scenes implicated by `fixNotes` (and if `fixNotes` only concerns captions/audio/pacing, keep *all* scene prompts byte-identical).
- [ ] `plan-long.ts` (`longPlanningInputHash` / `planChapter`) forwards `previousPlan` scenes in the user message when `fixNotes` is present so unaffected chapters/scenes retain exact prompt strings.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Extends `video_generation` retry/repair handling in `state-machine.ts`, `plan.ts`, `plan-long.ts`, `long-form.ts`, and `index.ts`.

### Preconditions
- `findLatestCompletedAttempt(runId, 'video_generation')` with valid `VideoGenerationOutput` and `ProductionPlan`.
- `video_review` output with `verdict: 'fail'` and `fixNotes` / optional `visualDefects[]`.

### Postconditions & Cache Invalidation Rules
- Unchanged scene prompts remain byte-identical, hitting `stillsCacheDir(runId)` (`stillCacheKey`).
- `SceneMapping` and `VisualRepairRecord` record every repaired scene cleanly for `video_review` and `Gate 2`.

### Failure Modes & Handling
- If `targeted_repair` fails on any replacement still (e.g. `moderation_blocked` or spend limit), settle/release reservations cleanly per `spend-reservations.ts` and preserve all already-cached stills.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/run-pipeline/state-machine.ts` (lines 855–1220, `targeted_repair`, `repairPrepared`, `STILL_SIZE_LANDSCAPE`).
2. `studio/src/agents/video-generation/plan.ts`, `plan-long.ts`, `index.ts`, `long-form.ts`.
3. `studio/src/prompts/system-prompts.ts` & `studio/src/agents/prompt-goldens.json`.
4. `studio/src/agents/video-generation/long-form.replay.test.ts` & `index.test.ts`.

---

### R1. Multi-Defect `targeted_repair` for Long-Form & Shorts (`state-machine.ts`, `index.ts`, `long-form.ts`)

#### Where
- `studio/src/run-pipeline/state-machine.ts`
- `studio/src/agents/video-generation/index.ts` & `long-form.ts` *(shared repair helper where applicable)*

#### Fix
1. Replace `reviewOutput.visualDefects?.length === 1` with `1..5` (Long-form) / `1..3` (Shorts), selecting the correct `StillSize` (`STILL_SIZE_LANDSCAPE` vs `STILL_SIZE_PORTRAIT`) from `config.videoKind`.
2. Prepare and reserve all `N` `still_repair` entries + `1` `repair_verification` (using `boundSceneKey`), regenerate only the `N` failing scenes, and rebuild/re-mux the video using the baseline's existing cached stills for all other scenes.

#### Verify
- Replay tests in `long-form.replay.test.ts` (2-defect retry) and `index.test.ts` (1-defect Shorts retry) asserting `callsLog.fresh === defectCount` (zero re-generation of passing scenes).

---

### R2. Prior-Plan Prompt Reuse on Full-Plan `fixNotes` Retries (`plan.ts`, `plan-long.ts`, `system-prompts.ts`)

#### Where
- `studio/src/agents/video-generation/plan.ts` & `plan-long.ts`
- `studio/src/prompts/system-prompts.ts` & `studio/src/agents/prompt-goldens.json`
- `studio/src/run-pipeline/state-machine.ts`

#### Fix
1. Pass `previousPlan?: ProductionPlan` from `state-machine.ts` into `planVideoProduction` and `planLongVideoProduction` on `video_review` retries.
2. In **Layer 2** (`buildShortPlannerSystemPrompt`, `buildLongPlannerSystemPrompt`), instruct the planner: when `previousPlan` is supplied with `fixNotes`, **keep every unaffected scene's prompt byte-identical** and edit only the specific scenes/settings implicated by `fixNotes`.
3. Update `prompt-goldens.json` intentionally (`UPDATE_PROMPT_GOLDENS=1`) and verify `prompt-goldens.test.ts`.

#### Verify
- Unit tests in `plan.test.ts` and `plan-long.test.ts` confirming `previousPlan` is serialized into the retry prompt and unchanged scenes preserve their exact `stillCacheKey`.

---

## Testing

1. `npm run typecheck`, `npm run lint`, `npm run build`
2. Focused tests: `prompt-goldens.test.ts`, `long-form.replay.test.ts`, `index.test.ts`, `plan.test.ts`, `plan-long.test.ts`, `state-machine.review-provider-limit.test.ts`
3. Full `studio` test suite (`npm test`).
