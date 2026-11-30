# Sprint 6 Task 10: Editorial Graphics (`P17`/`G7`), Reference-Anchored Continuity (`G8`) & Focal-Point Framing

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Task 10's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue.

**Objective**: Break the "100% AI slideshow" ceiling by (1) adding deterministic, code-drawn editorial cards and slates (`P17`/`G7`) using `@napi-rs/canvas`, (2) introducing reference-anchored visual continuity (`G8`) for recurring characters, objects, and puzzle clues in `ai-visuals/`, and (3) adding optional focal-point-aware framing (`subjectBox`) on top of Task 9's `framing.ts` and Task 7/8's scene contracts.
**Duration**: 5 to 7 days (single backend engineer; offline unit + local FFmpeg/Canvas verification).
**Depends On**: Tasks 7, 8, and 9 merged to `main` (or read-only compatibility with Task 7's `visualRequirements`/overlay contract and Task 9's `framing.ts`). Unlike Task 9, Task 10 builds directly on Task 7's scene requirements and Task 9's `framing.ts`; start after Tasks 7–9 land on `main`.
**Owning Component**: Editorial Graphics (`studio/src/editorial-cards/` or shared `packaging/lettering.ts` canvas core), AI Visuals (`studio/src/ai-visuals/`), Video Generation (`studio/src/agents/video-generation/`).
**Success Criteria**:
1. One shared, deterministic `@napi-rs/canvas` renderer generates high-contrast, phone-readable (`>= 360px` legible) editorial cards: **Chapter Title Slate**, **Place/Date Lower-Third**, **Highlighted Quote / Evidence Card**, **Prompt-and-Output / Comparison Card**, and **Annotated Timeline Card**, with automatic dwell-time & caption safe-zone validation.
2. Editorial cards render at `$0` image-gen API cost, plug cleanly into `long-form.ts` and `index.ts` as `'hold'` scenes (never cropped by Ken Burns), and respect channel text-ban policies (`no-text` vs `no-generated-lettering`).
3. `ai-visuals/` supports optional `continuityGroup` / `referenceImagePath` conditioning via OpenAI's image-edit/reference endpoint (`gpt-image-2.5-flare-2026-09-08`), keyed into `stillCacheKey` (including the reference image SHA-256), with spend-limit / moderation / fallback accounting intact.
4. `framing.ts` optionally consumes normalized `focalBox` (`{ x0, y0, x1, y1 }`) on non-critical scenes so `push-in` targets the subject instead of dead center.
5. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), and `npm run typecheck`, `npm run lint`, `npm run build`, and focused + full `studio` test suites pass.

---

## Task Requirement

### Context
After Tasks 5–9, 7AI has reliable script review, verifiable scene assets, targeted final-cut QA, expressive TTS/sound design, clue-safe framing, and preset retention attribution. Two major visual-production ceilings remain (Priority 3 & deferred Priority 4):

1. **Every scene is still a passive AI painting:** A 10-minute `explainer`, `history`, or `puzzle-reveal` video renders 120+ full-bleed AI illustrations with zero structural punctuation—no chapter title cards, no date/place orientation slates, no highlighted quote/evidence cards, and no prompt/comparison cards (`P17` in `docs/execution/sprint6/PLAN.md` and `G7` in `NIYT_CHANNEL_CONFIG.md §13`). Note that `@napi-rs/canvas` and bundled fonts are **already** installed and used in `studio/src/packaging/lettering.ts`.
2. **Stateless AI stills morph recurring subjects (`G8`):** `studio/src/ai-visuals/client.ts` calls `images.generate` independently per prompt. A recurring character, workshop, ship, or puzzle clue can change appearance across shots—breaking visual continuity in `story-first` and `puzzle-reveal` runs.
3. **Center-only `push-in` framing:** Even after Task 9 fixes Shorts top-left cropping and protects `clue`/`overlay` scenes with `'hold'`, ordinary `push-in` zooms still target dead center `(iw/2, ih/2)`, missing off-center subjects.

### Acceptance Criteria
- [ ] Code-drawn editorial cards (`chapter-slate`, `place-date-lower-third`, `quote-highlight`, `prompt-output`, `timeline`) render deterministically at `1920x1080` (Long) and `1080x1920` (Short) using `@napi-rs/canvas` and bundled fonts (`studio/data/fonts/`), passing readability/overflow checks before video render.
- [ ] Editorial cards cost `$0` in image-generation API calls, bypass `still-generation` billing, and automatically use `'hold'` framing (`framing.ts`).
- [ ] Long-form & Shorts safe-zone checks verify that Shorts captions (`bandTopFraction`–`bandBottomFraction` in `quality-spec.ts`) and hook lines do not collide with lower-thirds or cards, and dwell time meets a minimum readable floor (`words / maxReadingWpm`).
- [ ] `ai-visuals/` accepts per-scene `referenceImagePath` / `continuityAnchorId`, routes anchored follow-up scenes through the provider's image-reference/edit API when enabled, includes reference SHA-256 in `stillCacheKey`, and meters actual `image_tokens` + `output_tokens` cost via `priceStill`.
- [ ] If a continuity anchor still fails moderation or generation, the scene degrades explicitly (or triggers Task 7/8's unresolved-critical-scene guard when critical) rather than silently attaching an unrelated neighbour's image.
- [ ] `framing.ts` / `kenBurnsFilter` supports optional `focalBox` clamping so `push-in` smoothly zooms toward the subject without exposing frame edges.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.
- [ ] Every prompt/planner change names its layer per `docs/decisions/PROMPT_LAYERS.md`.

---

## Schema Impact

**No schema changes.**
All card specs, continuity anchor IDs, and focal boxes live inside the `ProductionPlan` / `SceneMapping` JSON payloads and on-disk run cache/work directories (`DATA_DIR`).

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Extends `video_generation` planning/asset-resolution/rendering with zero-cost code-rendered editorial cards and optional reference-anchored still generation.

### Preconditions
- Tasks 7, 8, and 9 are merged (`visualRequirements`, `textMode`, `framing.ts`, `spend` reservations).

### Postconditions & Cache Invalidation Rules
- **Editorial card cache:** Card PNGs are deterministic from `(cardSpec, width, height, theme/palette)` and hashed on disk (`<cacheDir>/card-<sha256>.png`), incurring `$0` provider spend.
- **Anchored still cache (`stillCacheKey`):** Must include `referenceImageSha256` alongside `(model, size, quality, prompt)` so changing the anchor image invalidates every dependent scene automatically.
- **Anchor generation order:** Anchor stills (e.g., first appearance of `continuityGroup: "protagonist"`) must resolve **before** dependent follow-up scenes in that group; independent scenes remain eligible for normal ordering.
- **Dwell floor:** Any editorial card with readable body text checks `dwellSeconds >= minReadableSeconds(wordCount)` at preflight/plan validation so cards never flash past unreadably.

### Failure Modes & Handling
- **Card text overflow / unreadable size:** Fail fast during deterministic pre-render layout validation (`NonTransientStageError` or fallback to plain still if non-critical) before any FFmpeg render starts.
- **Reference-edit provider error / moderation block:** Reuse `ai-visuals/client.ts` rate-limit wait (`RATE_LIMIT_MAX_ATTEMPTS`), partial-cost reporting (`onStillGenerated`), and `moderation_blocked` handling; never silently substitute a different character/scene if the scene is marked critical.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/packaging/lettering.ts` & `studio/src/packaging/constants.ts` (how `@napi-rs/canvas` and `studio/data/fonts/` are loaded and tested in CI).
2. `studio/src/ai-visuals/`: `client.ts`, `cache.ts`, `registry.ts`, `types.ts`, `stub.ts`, `sizes.ts`, and installed `openai` SDK types for `client.images.edit`.
3. `studio/src/agents/video-generation/`: `plan.ts`, `plan-long.ts`, `index.ts`, `long-form.ts`, `long-render.ts`, `framing.ts` (from Task 9), `quality-spec.ts`, `captions-ass.ts`, `scene-mapping.ts`.
4. `studio/src/run-pipeline/cost-estimate.ts` (confirm how `stillCount` vs zero-cost cards and `images.edit` `imageInputPerMTokUsd` pricing affect estimates).

---

### R1. Shared Deterministic Editorial Card Renderer (`P17` / `G7`)

#### Where
- `studio/src/editorial-cards/types.ts` *(new)*
- `studio/src/editorial-cards/render.ts` *(new — shares font loading / Canvas helpers with `packaging/lettering.ts` where practical without breaking packaging tests)*
- `studio/src/editorial-cards/layout.ts` *(new — pure text wrapping, overflow, dwell-time, and safe-zone checks)*
- `studio/src/editorial-cards/index.ts` *(new barrel)*

#### Fix
1. **Define 5 typed, channel-agnostic card primitives:**
   - `chapter-slate`: Chapter number/label + title + optional 1-line subtitle (used cleanly at Long-form chapter openings).
   - `place-date-lower-third`: Transparent/overlay PNG (`RGBA`) with dark scrim pill for `place` and/or `date` positioned outside Shorts caption band (`quality-spec.ts:69-76`) and YouTube player controls.
   - `quote-highlight`: Verbatim quote + attribution + optional `highlightSpan` substring rendered in accent colour.
   - `prompt-output`: Side-by-side or stacked comparison card (`labelA` / `textA` vs `labelB` / `textB`, e.g., weak vs improved prompt or myth vs fact).
   - `timeline`: Ordered `items: Array<{ marker: string; label: string; highlight?: boolean }>` (2–6 nodes) drawn cleanly with connecting track and legible labels.
2. **Enforce legibility & safe-zone invariants in pure `layout.ts`:**
   - Minimum effective font size scaled to `360px`-wide preview legibility (matching `P17` spec in `PLAN.md`).
   - Exact-match text preservation (no silent truncation; wrap within max lines or return a structured `LayoutValidationError` before rendering).
   - `minReadableSeconds(card)`: deterministic dwell-time check (`baseSeconds + wordCount / maxWordsPerSecond`) validated against scene duration.
   - Safe-zone check for Shorts (`9:16`): ensure lower-third / overlay cards never overlap the `45%–70%` caption band or top `Hook` area (`captions-ass.ts`).
3. **Render with `@napi-rs/canvas`:**
   - Neutral, dark-editorial default palette + optional theme colours derived from channel `Visual` config (never channel names).
   - Register bundled fonts from `studio/data/fonts/` (`Montserrat-ExtraBold.ttf`, and thumbnail serif/display fonts where appropriate) with an explicit missing-font error.

#### Verify
- Unit tests (`studio/src/editorial-cards/layout.test.ts`, `render.test.ts`):
  - Every card kind renders valid PNG bytes at both `1920x1080` and `1080x1920` (and transparent RGBA for `place-date-lower-third`).
  - Long text that overflows max box fails `validateCardLayout` loudly instead of clipping silently.
  - Dwell-time check flags a 1.0s card carrying 35 words.
  - Shorts safe-zone test verifies lower-third bounding boxes stay outside the caption band.

---

### R2. Wire Editorial Cards into Planning, Costing & Assembly

#### Where
- `studio/src/agents/video-generation/plan.ts` & `plan-long.ts`
- `studio/src/prompts/system-prompts.ts` (Layer 2 planner contract only — no channel literals)
- `studio/src/agents/video-generation/index.ts` & `long-form.ts`
- `studio/src/agents/video-generation/scene-mapping.ts`
- `studio/src/run-pipeline/cost-estimate.ts`

#### Fix
1. **Extend `ProductionPlan` with optional `editorialCard` per scene:**
   - Keep `editorialCard` optional and restricted by channel text policy (if the channel forbids *all* on-screen text, planner/validator forbids cards; if it only forbids *generated lettering in AI art*, code-drawn cards are allowed).
   - Add deterministic schema validation so an `editorialCard` scene does not pay for an AI still (unless it is a `place-date-lower-third` composited over a scene still).
2. **Integrate into `generateVideo` (Shorts) and `generateLongVideo` (Long-form):**
   - Render card PNGs via `editorial-cards/` (0 USD), skip `ai-visuals` generation for standalone cards, skip `still-check` on code-rendered cards (or verify text placement deterministically), and pass `critical: true` + `'hold'` move to `framing.ts` so cards are never cropped by Ken Burns.
   - For `place-date-lower-third`, composite the transparent RGBA slate cleanly onto the scene's still before `zoompan` (or post-`zoompan` `'hold'` segment) in FFmpeg.
   - Update `cost-estimate.ts` / `VideoGenerationUsage` so standalone card scenes are counted accurately (`aiVisualsStillCount` counts only billed AI stills).

#### Verify
- Planner schema tests verify standalone `editorialCard` scenes validate without requiring AI image generation, and reject invalid card payloads.
- End-to-end stubbed Short + Long render tests produce a playable MP4 containing a `chapter-slate` + `quote-highlight` + AI stills, with exact frame count and `$0` image cost for the card scenes.

---

### R3. Reference-Anchored Visual Continuity (`G8`)

#### Where
- `studio/src/ai-visuals/types.ts`
- `studio/src/ai-visuals/cache.ts`
- `studio/src/ai-visuals/client.ts`
- `studio/src/ai-visuals/stub.ts`
- `studio/src/agents/video-generation/plan.ts` & `plan-long.ts`
- `studio/src/agents/video-generation/long-form.ts` & `index.ts`

#### Fix
1. **Plan-level continuity grouping:**
   - Allow optional `continuityGroup?: string` (e.g., `"protagonist"`, `"vault-door"`, `"workshop"`) on planned scenes (Short & Long).
   - Keep groups sparse and optional: ordinary scenes leave `continuityGroup` unset and run unchanged.
2. **Provider reference-image conditioning in `ai-visuals/client.ts`:**
   - Extend `GenerateStillsParams` with optional `sceneRefs?: Array<{ continuityGroup?: string; isAnchor?: boolean }>`.
   - For the **first** scene in each `continuityGroup` (the anchor), generate normally via `images.generate` and record its `imagePath` + SHA-256.
   - For **subsequent** scenes in the same `continuityGroup`, pass the anchor `imagePath` as the reference input to OpenAI's `images.edit` API (`model: params.model`, `size`, `quality`, `prompt` instructing to preserve the subject/object/setting appearance from the reference image while depicting the new scene action).
   - **Cache key:** Include `referenceImageSha256` in `stillCacheKey` (`cache.ts`) so a regenerated anchor invalidates all dependent shots in that group.
   - **Cost & Spend Guard:** `priceStill` (`ai-visuals/registry.ts:85`) already supports `imageInputPerMTokUsd` (`$8 / 1M` tokens)! Verify `response.usage.input_tokens_details.image_tokens` is metered accurately and passed into `onStillGenerated` / `guard(stillPriceUsd)`.
   - **Failure / Moderation Safety:** If the anchor itself is `moderation_blocked`, do not silently invent a different anchor; mark dependent scenes unresolved if critical (honouring Task 7's critical-asset rule). If a follow-up `images.edit` fails moderation, record it cleanly without silent neighbour substitution on critical scenes.

#### Verify
- Unit tests (`studio/src/ai-visuals/client.test.ts`, `cache.test.ts`):
  - Anchor scene calls `images.generate`; dependent scene in same `continuityGroup` calls `images.edit` with the anchor image and meters `image_tokens` + `output_tokens`.
  - Changing the anchor image bytes changes `stillCacheKey` for dependent scenes.
  - `AI_VISUALS_STUB=1` exercises the `continuityGroup` path cleanly offline.

---

### R4. Focal-Point-Aware Framing (Deferred Priority 4 Polish)

#### Where
- `studio/src/agents/video-generation/framing.ts` (created in Task 9)
- `studio/src/agents/video-generation/long-render.ts`
- `studio/src/agents/video-generation/index.ts`

#### Fix
1. Extend `framing.ts` and `kenBurnsFilter` to accept an optional normalized `focalBox?: { x0: number; y0: number; x1: number; y1: number }` (`[0, 1]`).
2. For `'push-in'` and `'pull-out'` moves when `focalBox` is present:
   - Compute target center `(cx, cy) = ((x0 + x1) / 2, (y0 + y1) / 2)`.
   - Clamp `x` and `y` expressions strictly inside `[0, iw - iw/zoom]` and `[0, ih - ih/zoom]` so the zoom **never** reveals black borders or out-of-bounds pixels, while smoothly converging toward the subject instead of dead center.
3. Critical `clue` / `reveal` / `overlay` / `editorialCard` scenes continue using `'hold'` (Task 9 rule unchanged).

#### Verify
- Unit tests in `framing.test.ts` and `long-render.test.ts` verifying clamped `x`/`y` FFmpeg expressions for extreme corner `focalBox` values (`(0.05, 0.05)` and `(0.95, 0.95)`) never go out of bounds (`0 <= x <= iw - iw/zoom`).

---

### R5. Same-Cause Sweep (Hard Rule 9)

1. Verify `studio/src/packaging/lettering.ts` and `studio/src/editorial-cards/` share font-registration/safety patterns without duplicating broken paths.
2. Verify `stillCacheKey` has no stale callers ignoring `referenceImageSha256` when a reference image is passed.
3. Run channel/niche literal grep across all touched files in `studio/` and `app/`.

---

## Not in this task

- **Generative AI Video / Talking Host (`P28`), 2.5D depth parallax, or dense SFX foley.**
- **Automated `P10` One Intake Box / `P18` Brief Builder** (per-video pasted prompt blocks arrive with `P10`; Task 10 builds the renderer & plan primitives first, matching `PLAN.md` `P17` split).
- **Mobile app UI screens (`app/`)** beyond any minimal type compatibility if needed.
- **Cross-run global asset cache** (still caches stay per-run under `DATA_DIR/ai-visuals-cache/<runId>`).

---

## Testing

### Test Commands
Run from the task worktree's `studio/` directory:
```bash
npm run typecheck
npm run lint
npm run build

npx vitest run src/editorial-cards/
npx vitest run src/ai-visuals/
npx vitest run src/agents/video-generation/
npx vitest run src/run-pipeline/cost-estimate.test.ts
npx vitest run src/agents/prompt-goldens.test.ts
```

### Expected Results
- `npm run typecheck`, `npm run lint`, `npm run build`: 0 errors.
- Editorial card tests pass at both `1920x1080` and `1080x1920`, including overflow rejection, dwell-time checks, and Shorts safe-zone checks.
- `ai-visuals` tests confirm `images.generate` → `images.edit` anchor chaining, cache-key invalidation on anchor change, and token pricing (`image_tokens`).
- Real local FFmpeg + `@napi-rs/canvas` integration test renders a multi-scene video mixing AI stills, a `chapter-slate`, a `quote-highlight` card, and a `place-date-lower-third` overlay at exact frame count and valid `-14 LUFS` audio.
- Explicitly label mocked/stubbed vs live provider checks in the report (note: live `gpt-image-2.5-flare-2026-09-08` `images.edit` visual continuity quality requires a small live check once merged).

---

## Report

Write your completion report at: `docs/execution/sprint6/reports/task10.md` (following `TASK_TEMPLATE.md` + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and task doc commit/revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table (including exact `openai` SDK `images.edit` signature check).
3. Sample rendered PNG checks for all 5 editorial card types (dimensions, dwell validation, Shorts safe-zone verification).
4. Continuity anchor cache-key & metering proof.
5. Focal-point `zoompan` boundary test results.
6. Same-cause sweep + channel-literal grep proof + snapshot diffs reviewed.
7. Exact test commands, results, and what remains unverified offline.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/PLAN.md` (`P17`)
- `docs/channel_bibles/NIYT_CHANNEL_CONFIG.md` (§13 `G7`, `G8`)
- `docs/execution/sprint6/tasks/task7.md` & `docs/execution/sprint6/tasks/task9.md`
- `studio/src/packaging/lettering.ts` · `studio/src/ai-visuals/` · `studio/src/agents/video-generation/`

---

## Revision log
- r1, 2026-11-29: first issue. Covers deterministic `@napi-rs/canvas` editorial cards (`P17`/`G7`), reference-anchored visual continuity (`G8`) via `images.edit` + `image_tokens` metering, and clamped `focalBox` framing on top of Task 9's `framing.ts`.
