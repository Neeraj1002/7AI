# Sprint 7 Bug Fix: Long-Form Cost Estimate Calibration, `429` Adaptive Pacing & Image-Count Telemetry

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only this bug-fix task's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-01, first issue (observed on live 10-minute `One Thread History` Long-form run: `$0.90` estimate vs. `$1.77 + $0.21` actuals, two `429` `waiting for provider` pauses, and opaque `"Voice, pictures and render"` cost bucket).

**Objective**: Eliminate Long-form budget surprises, mid-batch OpenAI `429` pauses, and opaque image-generation telemetry by: (1) calibrating `cost-estimate.ts` and `ai-visuals/registry.ts` (`GPT_IMAGE_25_PRICING`) against real token-billed `images.generate` (landscape vs. portrait) and `images.edit` continuity costs so pre-run estimates match reality within ~15%, (2) adding adaptive inter-request pacing + abort-aware exponential backoff with jitter (`RATE_LIMIT_MAX_ATTEMPTS = 10`) in `studio/src/ai-visuals/client.ts` so 120-image batches complete without pausing mid-run, and (3) surfacing live `Generated X / N images` progress and splitting **`Pictures (N)`** out from `"Voice, pictures and render"` in `runs.get` / `CostBlock`.
**Duration**: 2 to 3 days (backend + light frontend engineer; offline unit + stubbed progress/backoff tests).
**Depends On**: `main`.
**Owning Component**: AI Visuals (`studio/src/ai-visuals/registry.ts`, `client.ts`), Cost Estimation (`studio/src/run-pipeline/cost-estimate.ts`), Pipeline Telemetry & API (`studio/src/run-pipeline/state-machine.ts`, `studio/src/api/routers/runs.ts`), App Cost & Status UI (`app/components/CostBlock.tsx`, `app/components/RunStateCards.tsx`, `app/lib/`).
**Success Criteria**:
1. `estimateRunCost` (`cost-estimate.ts`) uses calibrated per-still planning rates reflecting landscape (`1536x1024`) token usage and `images.edit` (`continuityGroup`) input-image overhead (plus `editorialCardCount` `$0` deduction for `'hybrid'`), bringing 10-minute Long-form estimates within ~15% of observed single-attempt spend.
2. `ai-visuals/client.ts` (`generateStills`) implements adaptive inter-request pacing (activating automatically after any `429` in the batch) plus abort-aware exponential backoff with jitter (`RATE_LIMIT_MAX_ATTEMPTS = 10`, capped at `60s` per wait), preventing premature `rate_limit_exhausted` pauses across 120-still batches while keeping `AbortSignal` cancellation immediate.
3. The `"Generating images..."` status card displays live **`X of N images`** progress (reusing `stillsProgress` in `state-machine.ts`), and `Cost so far` splits **`Pictures (N generated)`** from **`Voice & render`** per attempt.
4. Zero channel-specific literals exist in code (`STATUS` rule 4), and `npm run typecheck`, `npm run lint`, `npm run build`, plus full `studio` and `app` test suites pass.

---

## Task Requirement

### Context
Live testing on a 10-minute `One Thread History` Long-form run exposed three coupled issues:
1. **>100% Cost Estimate Undercount:** `cost-estimate.ts` estimated `$0.90` total (`120 × $0.005 = $0.60` for stills), whereas Attempt 2 alone spent **`$1.77`** before hitting a rate limit (and Attempt 3 spent another **`$0.21`**). `GPT_IMAGE_25_PRICING.perImageUsd = 0.005` reflects a basic portrait `1024x1536` `'low'` still (`158` image tokens), ignoring higher token counts on `1536x1024` landscape stills and `images.edit` reference-image input tokens (`$8/MTok`).
2. **Repeated `429` Pauses Mid-Batch:** `generateStills` (`ai-visuals/client.ts:161-217`) fires ~120 sequential `images.generate` / `images.edit` calls with zero pacing delay between successful calls, and gives up after `RATE_LIMIT_MAX_ATTEMPTS = 6` (`15s` flat wait), causing Long-form runs to pause twice with `"waiting for provider, retry this step"`.
3. **Opaque Progress & Cost Breakdown:** `state-machine.ts:1249,1277` already wires `stillsProgress.report`, yet the `"Generating images..."` card shows no `X of N` count, and `Cost so far` lumps all image spend into `"Voice, pictures and render"` with zero image count.

### Acceptance Criteria
- [ ] `GPT_IMAGE_25_PRICING` (`ai-visuals/registry.ts`) and `estimateRunCost` (`cost-estimate.ts`) distinguish/calibrate realistic planning rates for landscape vs. portrait stills and optional `continuityEditFraction` (`images.edit` input-token overhead), with unit tests verifying 10-minute Long-form estimates land in realistic alignment with `priceStill` token math (within ~15% of observed `~$0.013–$0.015`/still blended rate, unless `'hybrid'` cards reduce `stillCount`).
- [ ] `ai-visuals/client.ts` replaces the flat `15s × 6` retry loop with:
  - Exponential backoff with deterministic/bounded jitter (`min(60_000, baseMs * 2^(attempt-1)) + jitter`, honoring `retry-after` header when larger) and `RATE_LIMIT_MAX_ATTEMPTS = 10`.
  - **Adaptive batch pacing:** Once any `429` occurs in a `generateStills` batch, enforce a `minIntervalMs` cooldown (e.g., `2_000 ms`, configurable via optional param/env) between subsequent API calls in that batch so the loop stays under OpenAI's sliding-window IPM/TPM ceiling.
  - **Abort-aware sleep:** Passing `params.signal` into the wait helper so user cancellation (`AbortSignal`) aborts immediately instead of waiting up to `60s`.
- [ ] `runs.get` / `CostBlock` splits image-generation `UsageEvent`s (`purpose: 'still-generation'` or `ai-visuals` events) into **`Pictures (N)`** separately from **`Voice & render`**, and `RunStateCards` displays **`Generated X of N images`** when `stillsProgress` is present during `video_generation`.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**
`UsageEvent` already records per-still events (`purpose`, `costUsd`, `attemptNumber`), and `stillsProgress` already writes stage progress metadata in `PipelineStage.output` / run status payloads.

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Updates `cost-estimate.ts` math, `ai-visuals/client.ts` retry/pacing behaviour, and `runs.get` + `app/` cost/progress presentation.

### Preconditions
- `onStillGenerated` in `long-form.ts` / `index.ts` emits one `UsageEvent` per paid still.
- `stillsProgress.report` in `state-machine.ts` receives `{ done, total }`.

### Postconditions
- Retrying after a pause continues to skip cached stills (`stillsCacheDir`) and displays accurate per-attempt `Pictures (N)` counts.
- `estimateRunCost` updates `suggestedMaxUsd` (`retryAllowanceUsd = 2 × estimateUsd`) proportionally so 10-minute Long-form runs do not immediately trip the default spend limit on Attempt 1.

### Failure Modes & Handling
- **Real `insufficient_quota` (billing exhausted):** Must still fail immediately without retrying (`error.code !== 'insufficient_quota'` guard preserved).
- **Run cancelled during `429` backoff:** `sleepWithAbort(ms, signal)` rejects immediately with `RunCancelledError` (`S7T6` invariant).

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/ai-visuals/`: `registry.ts`, `client.ts`, `sizes.ts`, `client.test.ts`.
2. `studio/src/run-pipeline/`: `cost-estimate.ts`, `cost-estimate.test.ts`, `state-machine.ts` (`stillsProgress`, `insertUsageEvent`).
3. `studio/src/api/routers/runs.ts` (how `CostBlock` buckets and `stillsProgress` are serialized).
4. `app/components/CostBlock.tsx`, `app/components/RunStateCards.tsx`, and `app/lib/` cost/state helpers.

---

### R1. Calibrate `GPT_IMAGE_25_PRICING` & `estimateRunCost`

#### Where
- `studio/src/ai-visuals/registry.ts`
- `studio/src/run-pipeline/cost-estimate.ts` & `cost-estimate.test.ts`

#### Fix
1. Inspect `priceStill` token rates vs. actual `gpt-image-2.5-flare` responses (`1536x1024` landscape + `images.edit` continuity calls). Add realistic planning defaults on `ImagePricingEntry`:
   - `perImageUsd` (calibrated for standard `images.generate`, e.g. `~$0.012`–`$0.014` for landscape or separate `perLandscapeImageUsd` / `perEditImageUsd` if portrait stays lower).
   - In `estimateRunCost`, use the landscape rate when `videoKind === 'long'` (and factor `continuityEditFraction` if applicable), while preserving `$0` for `editorialCardCount` in `'hybrid'` mode.
2. Update `cost-estimate.test.ts` expectations cleanly and add a sanity test verifying a 10-minute Long-form `ai-stills` estimate reflects realistic token-billed still costs (avoiding the `$0.90` vs `$1.77+` >100% miss).

#### Verify
- `cost-estimate.test.ts` passes with calibrated Long-form and Short-form estimates.

---

### R2. Adaptive Pacing & Abort-Aware Exponential Backoff (`ai-visuals/client.ts`)

#### Where
- `studio/src/ai-visuals/client.ts` & `client.test.ts`

#### Fix
1. Add `sleepWithAbort(ms: number, signal?: AbortSignal)` that listens to `signal` and throws `RunCancelledError` immediately if aborted during a backoff wait.
2. In `generateOneStill` and `editOneStill`:
   - Increase `RATE_LIMIT_MAX_ATTEMPTS` from `6` to `10`.
   - Compute `waitMs = Math.max(retryAfterMs, Math.min(60_000, 10_000 * 2 ** (attempt - 1))) + jitterMs` (where `jitterMs` is `0..3_000 ms`, injectable/deterministic in tests).
3. In `generateStills`:
   - Track `adaptiveIntervalMs`: starts at `0` (or optional `minIntervalMs`), and if **any** `429` is encountered during `generateOneStill` / `editOneStill` in the batch, set `adaptiveIntervalMs = Math.max(adaptiveIntervalMs, 2_000)` for all remaining uncached stills in that batch.

#### Verify
- Unit tests in `client.test.ts` (with mocked timers/clock and mocked `OpenAI.APIError(429)`):
  - Verifies exponential backoff up to `10` attempts and `retry-after` honoring.
  - Verifies `adaptiveIntervalMs` activates after a `429` in a multi-still batch.
  - Verifies `AbortSignal` aborts a `429` wait immediately without waiting `60s`.

---

### R3. Surface Image Counts in Progress Card & `Cost so far`

#### Where
- `studio/src/api/routers/runs.ts`
- `app/components/CostBlock.tsx`, `app/components/RunStateCards.tsx`, and `app/lib/` cost/state helpers

#### Fix
1. **Live image count on `"Generating images..."`:** Ensure `runs.get` exposes `stillsProgress: { done: number; total: number } | null` (from `state-machine.ts`'s `stillsProgress.report`) and `RunStateCards.tsx` renders `"Generated X of N images"` inside the `"Generating images..."` card when available.
2. **Split `Pictures (N)` in `Cost so far`:** In `runs.ts` / `CostBlock.tsx` (where `"Voice, pictures and render"` is currently aggregated), split `still-generation` usage events into their own line item **`Pictures (${pictureCount})`** while keeping **`Voice & render`** for TTS/Whisper/LLM/FFmpeg.

#### Verify
- Unit/component tests in `studio` (`runs` router) and `app` (`CostBlock` + `RunStateCards`) verifying:
  - `"Generated 42 of 120 images"` renders when `stillsProgress` is `{ done: 42, total: 120 }`.
  - Attempt breakdown displays `Pictures (N)` separately from `Voice & render`.

---

## Testing

1. `npm run typecheck` (`studio` and `app`)
2. `npm run lint`
3. `npm run build`
4. Focused tests: `cost-estimate.test.ts`, `ai-visuals/client.test.ts`, `CostBlock` / `RunStateCards` tests
5. Full `studio` and `app` Vitest suites.
