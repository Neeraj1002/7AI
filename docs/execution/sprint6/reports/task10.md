# Sprint 6 Task 10: Editorial Graphics (`P17`/`G7`), Reference-Anchored Continuity (`G8`) & Focal-Point Framing

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT6_TASK10_BE` / `D:/Study Material/7AI-SPRINT6_TASK10_BE` / PR #173 (`https://github.com/Neeraj1002/7AI/pull/173`)
**Task doc**: committed in `8a7a351` (`SPRINT6_TASK10_BE_DOC: add task doc`); revisions picked up: `r1` (2026-11-29, identical to `D:/Study Material/7AI/docs/execution/sprint6/tasks/task10.md`)
**Files Created**: 7
**Files Modified**: 17
**Tests**: All Passing (offline / stubbed + real local FFmpeg & `@napi-rs/canvas`; live OpenAI `images.edit` continuity check deferred until merge)

---

## What Was Done

1. **Deterministic `@napi-rs/canvas` Editorial Card Renderer (`P17`/`G7` — `studio/src/editorial-cards/`)**:
   - Implemented 5 typed, channel-agnostic card primitives: `chapter-slate`, `place-date-lower-third` (transparent RGBA overlay), `quote-highlight` (with `highlightSpan` accenting), `prompt-output` (side-by-side in 16:9, stacked in 9:16), and `timeline` (2–6 nodes, horizontal in 16:9, vertical in 9:16).
   - Built pure pre-render layout validation in `layout.ts`: word-wrapping overflow rejection (`LayoutValidationError` instead of silent clipping), `>= 360px` preview legibility floor (`effectivePhone360Px >= 8.0px` body / `10.0px` heading), dwell-time floor (`minReadableSeconds`), and Shorts safe-zone checks (`QUALITY_SPEC.captions` `45%–70%` band, Hook band, and top/bottom player controls).
   - Added deterministic disk caching (`card-<sha256>.png`) at `$0` image-gen cost and `compositeCardOverlay` for `place-date-lower-third` over scene stills.

2. **Planning, Costing & Pipeline Wiring (`R2`)**:
   - Extended `ProductionPlanSchema` (`plan.ts`) and `planLongVideoProduction` (`plan-long.ts`) with optional per-scene `editorialCards`, `continuityGroups`, and `focalBoxes`, plus `countBilledAiStills` and `validateEditorialPlanCards` (enforcing `banAllOnScreenText` vs `banGeneratedArtText` policy).
   - Updated `long-form.ts` and `index.ts` so standalone editorial cards bypass `generateStills` (`$0` spend, `aiVisualsStillCount` counts only billed AI stills) and use `'hold'` framing, while `place-date-lower-third` composites cleanly onto the scene still.
   - Updated `estimateRunCost` (`cost-estimate.ts`) with optional `editorialCardCount` subtracting `$0` standalone cards from billed `stillCount`.
   - Updated Layer 2 planner prompts in `system-prompts.ts` (neutral JSON field documentation only) and refreshed `prompt-goldens.json`.

3. **Reference-Anchored Visual Continuity (`G8` — `studio/src/ai-visuals/`)**:
   - Added `sceneRefs` (`continuityGroup`, `isAnchor`, `referenceImagePath`) to `GenerateStillsParams` (`types.ts`).
   - Updated `stillCacheKey` (`cache.ts`) to include `referenceImageSha256` when conditioned on a reference image (and added `fileSha256`).
   - Updated `client.ts` so the first scene in a `continuityGroup` generates via `images.generate`, and subsequent scenes in that group call `images.edit` (`OpenAI.toFile`) with the anchor image, metering `image_tokens` + `text_tokens` + `output_tokens` via `priceStill`, and skipping dependent scenes if the anchor is `moderation_blocked` (no silent fallback to an unrelated anchor).
   - Updated `stub.ts` so `AI_VISUALS_STUB=1` exercises `continuityGroup` offline.

4. **Focal-Point-Aware Framing (`R4` — `studio/src/agents/video-generation/framing.ts`, `long-render.ts`, `index.ts`)**:
   - Added `FocalBox` (`{ x0, y0, x1, y1 }`) and `normalizeFocalBox` to `framing.ts`.
   - Updated `kenBurnsFilter` so `push-in` / `pull-out` smoothly converge on `(cx, cy)` while clamping `x` and `y` strictly inside `[0, iw - iw/zoom]` and `[0, ih - ih/zoom]`, keeping critical/overlay/editorialCard scenes on `'hold'`.

---

## R0 Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
|---|---|---|
| `@napi-rs/canvas` & bundled fonts (`studio/src/packaging/lettering.ts`, `constants.ts`, `studio/data/fonts/`) | **Confirmed** | `@napi-rs/canvas` `createCanvas`/`GlobalFonts`/`loadImage` already used in `lettering.ts`; `Montserrat-ExtraBold.ttf` present at `studio/data/fonts/` and thumbnail fonts under `studio/data/fonts/thumbnails/`. |
| OpenAI SDK `images.edit` (`node_modules/openai/resources/images.d.ts`) | **Confirmed** | `client.images.edit(body: ImageEditParamsNonStreaming, options?: RequestOptions)` accepts `image: Uploadable` (`OpenAI.toFile`), `prompt`, `model`, `size`, `quality`, `n`. |
| `ai-visuals/` (`client.ts`, `cache.ts`, `registry.ts`, `types.ts`, `stub.ts`, `sizes.ts`) | **Confirmed** | `priceStill` in `registry.ts` already meters `usage.input_tokens_details.image_tokens` at `imageInputPerMTokUsd: 8` (`gpt-image-2.5-flare-2026-09-08`). `stillCacheKey` previously hashed `(model, size, quality, prompt)` only; extended with optional `referenceImageSha256`. |
| `video-generation/` (`plan.ts`, `plan-long.ts`, `index.ts`, `long-form.ts`, `long-render.ts`, `framing.ts`, `quality-spec.ts`, `captions-ass.ts`, `scene-mapping.ts`) | **Confirmed** | Task 7 `sceneRequirements` + `text-policy.ts` and Task 9 `framing.ts` landed on `origin/main` as expected. |
| `run-pipeline/cost-estimate.ts` | **Confirmed** | `estimateRunCost` derives `stillsUsd` from `stillCount * perImageUsd`; extended with optional `editorialCardCount`. |
| Live `gpt-image-2.5-flare-2026-09-08` `images.edit` visual continuity quality | **Unknown (unverified offline)** | SDK signature, token metering, and cache invalidation verified via mocked unit tests; live visual fidelity check deferred until merge. |

---

## Sample Rendered PNG & Validation Checks

- **All 5 editorial card types** (`chapter-slate`, `place-date-lower-third`, `quote-highlight`, `prompt-output`, `timeline`) verified at both `1920x1080` (`long`) and `1080x1920` (`short`) in `src/editorial-cards/render.test.ts` and `layout.test.ts`:
  - Valid PNG signature and exact dimensions confirmed via `@napi-rs/canvas` `loadImage`.
  - `place-date-lower-third` confirmed transparent RGBA (`alpha === 0` at `(0, 0)`).
  - Overflow rejection (`title` exceeding max lines) throws `LayoutValidationError` instead of silent clipping.
  - Dwell-time floor (`validateCardDwell`) rejects a 1.0s card carrying 35 words (`minReadableSec > 10s`).
  - Shorts safe-zone verification confirms `place-date-lower-third` (`top` and `bottom`) does not overlap `QUALITY_SPEC.captions` (`45%–70%`), Hook area (`330px..550px`), or top/bottom player controls.

---

## Continuity Anchor Cache-Key & Metering Proof

- `src/ai-visuals/cache.test.ts`: confirms `stillCacheKey` produces 7 distinct SHA-256 keys across `model`, `size`, `quality`, `prompt`, and two different `referenceImageSha256` values.
- `src/ai-visuals/client.test.ts`:
  - Anchor scene (`continuityGroup: 'protagonist'`) calls `images.generate`; dependent scene calls `images.edit` with the anchor image and meters `image_tokens: 200`, `text_tokens: 30`, `output_tokens: 160` (`$0.00655` + `$0.00465` anchor = `$0.0112`). Re-running hits disk cache (`cachedCount: 2`, `$0`).
  - When anchor is `moderation_blocked`, dependent scene is skipped (`skippedPromptCount: 2`) without inventing a new anchor.

---

## Focal-Point `zoompan` Boundary Test Results

- `src/agents/video-generation/framing.test.ts`:
  - Top-left (`{ x0: 0.02, y0: 0.02, x1: 0.08, y1: 0.08 }`) and bottom-right (`{ x0: 0.92, y0: 0.92, x1: 0.98, y1: 0.98 }`) emit clamped `max(0,min(iw-iw/zoom,...))` and `max(0,min(ih-ih/zoom,...))` expressions.
  - Real FFmpeg render of `1920x1080` with bottom-right `focalBox` completes cleanly at exact 30 frames.

---

## Same-Cause Sweep, Channel-Literal Grep & Prompt Layers

- **Same-cause sweep (Hard rule 9)**:
  - Font loading in `editorial-cards/render.ts` follows `packaging/lettering.ts` (`GlobalFonts.registerFromPath` with explicit missing-font error).
  - `stillCacheKey` in `ai-visuals/cache.ts` preserves backward-compatible hashing when `referenceImageSha256` is omitted and includes it whenever a reference image is used; no other callers compute still cache keys.
- **Channel-literal grep** across `studio/src/editorial-cards`, `studio/src/ai-visuals`, and `studio/src/agents/video-generation` (`*.ts`, excluding `*.test.ts`) for `NIYT|Cold Open|Start to Shelf|Now In Your Town`: **0 matches**.
- **Prompt layers (`docs/decisions/PROMPT_LAYERS.md`)**:
  - Only **Layer 2** (`buildShortPlannerSystemPrompt`, `buildLongPlannerSystemPrompt` in `studio/src/prompts/system-prompts.ts`) was updated to document the optional JSON fields (`editorialCards`/`editorialCard`, `continuityGroups`/`continuityGroup`, `focalBoxes`/`focalBox`) in neutral terms with zero channel/niche/real-topic words.
  - `prompt-goldens.json` updated and diff reviewed (`2` lines added to planner prompts across presets).

---

## Files Created/Modified

- **Created**:
  - `studio/src/editorial-cards/types.ts`
  - `studio/src/editorial-cards/layout.ts`
  - `studio/src/editorial-cards/render.ts`
  - `studio/src/editorial-cards/index.ts`
  - `studio/src/editorial-cards/layout.test.ts`
  - `studio/src/editorial-cards/render.test.ts`
  - `studio/src/editorial-cards/integration.test.ts`
  - `studio/src/agents/video-generation/plan-editorial.test.ts`
  - `studio/src/agents/video-generation/long-form-cards.test.ts`
  - `docs/execution/sprint6/reports/task10.md`
- **Modified**:
  - `studio/src/ai-visuals/types.ts`, `cache.ts`, `client.ts`, `stub.ts`, `cache.test.ts`, `client.test.ts`
  - `studio/src/agents/video-generation/framing.ts`, `framing.test.ts`, `long-render.ts`, `plan.ts`, `plan-long.ts`, `scene-mapping.ts`, `shot-balance.ts`, `long-form.ts`, `index.ts`
  - `studio/src/prompts/system-prompts.ts`, `studio/src/agents/prompt-goldens.json`
  - `studio/src/run-pipeline/cost-estimate.ts`
  - `docs/execution/sprint6/tasks/task10.md` (synced in `8a7a351`)

---

## Test Commands & Results

All commands run in `D:/Study Material/7AI-SPRINT6_TASK10_BE/studio`:

- `npm run typecheck`: **0 errors**
- `npm run lint`: **0 errors / 0 warnings**
- `npm run build`: **0 errors**
- `npx vitest run src/editorial-cards/ src/ai-visuals/ src/agents/video-generation/plan-editorial.test.ts src/agents/video-generation/long-form-cards.test.ts src/agents/video-generation/framing.test.ts src/agents/video-generation/shot-balance.test.ts src/run-pipeline/cost-estimate.test.ts src/agents/prompt-goldens.test.ts`: **12 files, 68 tests passed** (including `long-form-cards.test.ts` verifying `usage.metadata.aiVisualsStillCount === 1` with 1 standalone card + 1 AI still, `plan-editorial.test.ts` verifying `countBilledAiStills` long-form fallback and `addScenesToChapters` array remapping, `layout.test.ts` verifying title/marker wrapping rejection, and real FFmpeg + `@napi-rs/canvas` 13s multi-scene render at exact 390 frames and `-14 LUFS`)
- `npx vitest run src/agents/video-generation/`: **all existing suites passed** (including `long-form.replay.test.ts`, `long-render.test.ts`, `plan-long.test.ts`, `still-check.test.ts`)
- **PR #173 GitHub Actions CI** (`64ab444`): **All passing** — `https://github.com/Neeraj1002/7AI/actions/runs/46345779986`
  - `App typecheck, lint and tests`: **pass** (1m16s)
  - `Typecheck, lint, build and studio tests`: **pass** (6m26s)

**What remains unverified offline**:
- Live OpenAI `gpt-image-2.5-flare-2026-09-08` `images.edit` visual continuity quality (to be checked with a small live run after merge).

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None (all new fields live in `ProductionPlan` / `SceneMapping` JSON)
- Business Logic: Matches Task 10 spec
- Tests: Passing
- Ready for Integration: Yes
