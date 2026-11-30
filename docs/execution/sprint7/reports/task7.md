# Sprint 7 Task 7: Stock-Footage Downgrade, Hybrid Refocus & Sophisticated 2D Motion Graphics

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_TASK7_BE` / `D:/Study Material/7AI-SPRINT7_TASK7_BE` / PR #177
**Task doc**: committed in `c599999` (`SPRINT7_TASK7_BE_DOC: add task doc`); revisions picked up: `r1` (identical to source)
**Files Created**: 2 (`studio/src/editorial-cards/motion.ts`, `studio/src/editorial-cards/motion.test.ts`)
**Files Modified**: 19 (including `prompt-goldens.json` and report)
**Tests**: All Passing (`226` test files / `1866` tests passed, `0` failed; `14` DB-gated suites / `85` tests skipped)

---

## R0: Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
| --- | --- | --- |
| `studio/src/editorial-cards/animate.ts` & `map-render.ts` | **Confirmed (already on `main`)** | Sprint 7 Task 4 (`PR #176`, commit `54aedd7`) already landed `animate.ts` and `map-render.ts`. Per Task 7 R2/R3, we did not duplicate `map-route` or `studio/data/geo/`, and instead added `motion.ts` cleanly alongside `animate.ts` and wired `map-route` into `renderMotionCardLayers` + `over-still` support. |
| `studio/src/agents/video-generation/plan.ts` | **Discrepancy** | `VISUAL_SOURCES = ['hybrid', 'stock-footage', 'ai-stills']` existed, but `resolveSceneVisualKind` lacked `allowStockBroll?: boolean` / `purpose` gating, and `isStandaloneEditorialCard` treated all non-lower-third cards as standalone (blocking `over-still` AI stills). |
| `studio/src/run-pipeline/state-machine.ts` | **Discrepancy** | Lines 1048–1051 (`visualSourceOverride`), 1472 (`video_review` `visualSource`), and 1534 (`enforceLongShotPacing`) narrowed `'hybrid'` out. |
| `studio/src/prompts/system-prompts.ts` | **Discrepancy** | `buildShortPlannerSystemPrompt` omitted `'hybrid'`; `buildLongPlannerSystemPrompt` lacked hybrid `visualKind` guidance; `visualContextInstruction` and `SAFETY_CHECK_INSTRUCTION` fell back to stock-footage for `'hybrid'`. |
| `studio/src/agents/video-generation/stock-shotlist.ts` | **Confirmed** | `normalizeStockClipToSegment` existed without `harmonizeEditorial?: boolean`. |
| `studio/src/agents/video-generation/framing.ts` | **Confirmed** | Had `hold`, `push-in`, `pull-out`, `pan-right`, `pan-left` and `prevMove` support; lacked `subtle-drift`, `reveal-punch`, and `disclosureOffsetMs` support. |
| `studio/src/api/routers/runs.ts` & `video-intelligence/index.ts` | **Same-cause finding** | `runs.ts:265,317` and `video-intelligence/index.ts:183,380` narrowed `'hybrid'` out; fixed in same-cause sweep. |
| `app/` typecheck | **Unknown / Not Run** | `app/node_modules/.bin/tsc` is not present in the base checkout junction (`npm ci` not run in `app/`); no files in `app/` were modified. |

---

## What Was Done

1. **R1 — Stock-Footage Downgrade, Safety Lock & Editorial Harmonizer**:
   - Tightened `resolveSceneVisualKind` (`plan.ts`) with `allowStockBroll?: boolean` and `purpose?: ScenePurpose`: in `'hybrid'` mode, `'stock-clip'` is blocked unless `allowStockBroll === true` or `purpose` is `'context' | 'transition'` (with `allowStockBroll !== false`) and `isCritical` is `false`.
   - Updated `state-machine.ts` (lines 1048–1052, 1472, 1534) to preserve `'hybrid'` cleanly across `visualSourceOverride`, `video_review`, and `enforceLongShotPacing`.
   - Updated **Layer 2: Task Mechanics** (`studio/src/prompts/system-prompts.ts`) in `buildShortPlannerSystemPrompt`, `buildLongPlannerSystemPrompt`, and `visualContextInstruction` / `SAFETY_CHECK_INSTRUCTION` to document `'hybrid'` and guide `editorial-card` / `ai-still` / `stock-clip` selection with neutral wording (no channel/niche words; `prompt-neutrality.test.ts` passes). Updated `prompt-goldens.json` via `UPDATE_PROMPT_GOLDENS=1`.
   - Added `EDITORIAL_HARMONIZE_FILTER` (`eq=saturation=0.82:contrast=1.06:brightness=-0.04,vignette=PI/5`) and `harmonizeEditorial?: boolean` to `normalizeStockClipToSegment` (`stock-shotlist.ts`), enabled for `'hybrid'` runs in `index.ts` and `long-form.ts` / `long-render.ts` with distinct cache/output signatures.
   - Added `stockFallbackReason` telemetry in `scene-mapping.ts`, `index.ts`, and `long-form.ts` with structured `console.warn` on empty/failed Pexels search in `'hybrid'` mode.

2. **R2 & R3 — Multi-Layer Eased Motion Engine (`motion.ts`), 2.5D `over-still` Compositing & New Card Primitives**:
   - Added `CARD_COMPOSITE_MODES = ['standalone', 'over-still']`, `resolveCardCompositeMode`, `StatChartCardSchema` (`stat-chart`), and `SplitCompareCardSchema` (`split-compare`) in `editorial-cards/types.ts`.
   - Updated `editorial-cards/layout.ts` with exhaustive `countCardWords` and `validateCardLayout` (`>= 8.0px` at 360px phone preview, finite positive values for `stat-chart`, 2-column/stacked wrapping for `split-compare`).
   - Implemented `renderStatChart`, `renderSplitCompare`, `over-still` translucent dark-editorial glass panels (`rgba(14, 17, 23, 0.84)` + `1px` border + shadow), and `renderMotionCardLayers` in `editorial-cards/render.ts` (plus `transparentBg` support in `map-render.ts` and `stat-chart`/`split-compare` stage support in `animate.ts`).
   - Created `studio/src/editorial-cards/motion.ts` (`planMotionCardTimeline`, `buildMotionOverlayFilterGraph`) producing clamped cubic-eased entrance slides, `eq=brightness=-0.10:saturation=0.85,vignette=PI/5` backdrop dimming for `'over-still'`, and word-synced progressive stage overlays with `>= 0.50 s` hold buffer.
   - Wired `motionLayers` into `long-render.ts`, `long-form.ts`, and `index.ts`, and updated `isStandaloneEditorialCard` (`plan.ts`) so `'over-still'` cards still receive an AI still backdrop.

3. **R4 — Camera Choreography (`framing.ts`)**:
   - Expanded `FRAMING_MOVES` with `'subtle-drift'` and `'reveal-punch'` (anchored to `disclosureOffsetMs`).
   - Updated `ORDINARY_CYCLE` to `['push-in', 'pan-right', 'subtle-drift', 'pan-left', 'pull-out']` and `selectFramingMove` to prevent consecutive identical non-hold moves while keeping `clue` / `overlay` / `exactText` locked to `'hold'`.
   - Passed `disclosureOffsetMs` through `index.ts` (`buildKenBurnsVideo`) and `long-render.ts`.

4. **R5 — Cost Estimate & Same-Cause Sweep (Hard Rule 9)**:
   - Verified `cost-estimate.ts` deducts `editorialCardCount` at `$0` image-gen cost.
   - Swept `studio/src/` and `app/` for `VISUAL_SOURCES` and `visualSource ===`: fixed `'hybrid'` narrowing in `studio/src/api/routers/runs.ts` (lines 265, 272, 321), `studio/src/agents/video-intelligence/index.ts` (lines 183, 380), and `studio/src/run-pipeline/state-machine.ts` (line 1534).

---

## Files Created/Modified

- **Created**:
  - `studio/src/editorial-cards/motion.ts`
  - `studio/src/editorial-cards/motion.test.ts`
  - `docs/execution/sprint7/reports/task7.md`
- **Modified**:
  - `studio/src/editorial-cards/types.ts`
  - `studio/src/editorial-cards/layout.ts`
  - `studio/src/editorial-cards/render.ts`
  - `studio/src/editorial-cards/map-render.ts`
  - `studio/src/editorial-cards/animate.ts`
  - `studio/src/editorial-cards/index.ts`
  - `studio/src/editorial-cards/layout.test.ts`
  - `studio/src/editorial-cards/render.test.ts`
  - `studio/src/agents/video-generation/plan.ts`
  - `studio/src/agents/video-generation/framing.ts`
  - `studio/src/agents/video-generation/stock-shotlist.ts`
  - `studio/src/agents/video-generation/scene-mapping.ts`
  - `studio/src/agents/video-generation/long-render.ts`
  - `studio/src/agents/video-generation/long-form.ts`
  - `studio/src/agents/video-generation/index.ts`
  - `studio/src/agents/video-generation/framing.test.ts`
  - `studio/src/agents/video-generation/pacing.test.ts`
  - `studio/src/agents/video-generation/stock-shotlist.test.ts`
  - `studio/src/agents/video-generation/hybrid-render.test.ts`
  - `studio/src/agents/video-intelligence/index.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/agents/prompt-goldens.json`
  - `studio/src/run-pipeline/state-machine.ts`
  - `studio/src/api/routers/runs.ts`

---

## Prompt Layer Declaration (`PROMPT_LAYERS.md`)

- **Changed Layer**: **Layer 2 (Task prompt)** in `studio/src/prompts/system-prompts.ts` (`buildShortPlannerSystemPrompt`, `buildLongPlannerSystemPrompt`, and `visualContextInstruction` / `SAFETY_CHECK_INSTRUCTION`).
- **Ownership**: Layer 2 owns the job mechanics, output JSON schema, and visual-source selection rules (`hybrid` / `ai-stills` / `stock-footage` / `editorial-card`).
- **Verification**: `studio/src/channel-direction/prompt-neutrality.test.ts` (`2/2` passed) and `studio/src/agents/prompt-goldens.test.ts` (`2/2` passed) confirm zero channel/niche words and byte-exact golden alignment.

---

## Zero Channel-Specific Literals Proof (STATUS rule 4)

```text
git -C "D:\Study Material\7AI-SPRINT7_TASK7_BE" diff origin/main -- studio/src app/ | Select-String -Pattern "niyt|cold open|start to shelf|mary celeste|salarium|denarii|histor" -CaseSensitive:$false
# Exit code 0, 0 matches
```

---

## Test Results

- `cd studio && npm run typecheck`: **Passed** (`0` errors)
- `cd studio && npm run lint`: **Passed** (`0` errors, `0` warnings)
- `cd studio && npm run build`: **Passed**
- `cd studio && npx vitest run src/editorial-cards/render.test.ts`: **Passed** (`4/4` tests)
- `cd studio && npx vitest run src/agents/prompt-goldens.test.ts src/agents/video-intelligence/long-form-quality.test.ts src/agents/video-generation/long-render.test.ts`: **Passed** (`3` files, `40/40` tests)
- `cd studio && npx vitest run --maxWorkers=2`: **Passed** (`226` test files passed, `14` DB-gated skipped; `1866` tests passed, `85` skipped)
  - Includes `hybrid-render.test.ts` real FFmpeg `over-still` 3.0s (`90` frames exact at `30 fps`) `stat-chart` render verifying `nb_read_frames === 90` and distinct raw RGB24 pixel buffers at frames `5`, `45`, and `80`.
  - Includes post-review fixes: `buildSceneFramingHint` forwarding `sceneRequirements` (`editorialRole` + `disclosureOffsetMs`) in `long-form.ts` and `index.ts`, shared `renderShortStillOrCardSegment` in both Shorts `'ai-stills'` and `'hybrid'`, `drawbox=color=0x0E1117:t=fill[bg_solid]` in `motion.ts` `'standalone'` mode, and `stat-chart` `displayValue` pixel/char width clamping in `layout.ts` & `render.ts`.

---

## Deviations from Spec

1. `animate.ts` and `map-render.ts` were already landed on `origin/main` by Sprint 7 Task 4 (`PR #176`), so `map-route` and `studio/data/geo/` were not duplicated; `map-route` was wired into `renderMotionCardLayers` and `over-still` compositing instead.
2. Full `vitest run` without worker limit hit Windows `libx264` parallel memory exhaustion (`x264 malloc failed`); running with `--maxWorkers=2` completed all 226 active test files cleanly with 0 failures.
3. `app/` `npm run typecheck` could not execute because `tsc` is not installed in `app/node_modules/.bin` in this worktree (no files in `app/` were modified).

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Business Logic: Matches spec (`allowStockBroll`, `harmonizeEditorial`, `over-still`, `motion.ts`, `framing.ts`)
- Tests: Passing (`studio` typecheck, lint, build, and 226/226 active test suites)
- Ready for Integration: Yes
