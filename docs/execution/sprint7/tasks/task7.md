# Sprint 7 Task 7: Stock-Footage Downgrade, Hybrid Refocus & Sophisticated 2D Motion Graphics

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 7's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-30, first issue (post-PR #174 / #175 strategic visual pivot).

**Objective**: Refocus 7AI's visual production strategy away from generic free stock footage toward a cohesive, distinctive **AI Stills + Sophisticated 2D Motion Graphics** system by: (1) downgrading Pexels `stock-clip` usage to an opt-in, harmonized, zero-failure B-roll supplement for non-critical contemporary/atmospheric beats, (2) upgrading `studio/src/editorial-cards/` from flat single-PNG plates into a **multi-layer, eased-motion, 2.5D-composited (`over-still` + `standalone`) motion-graphics engine**, (3) adding animated `stat-chart` and `split-compare` primitives (plus `map-route` if not already landed by Task 4), and (4) upgrading `framing.ts` camera choreography (`subtle-drift`, `reveal-punch`, backdrop dimming) across both Shorts (`index.ts`) and Long-form (`long-render.ts`).
**Duration**: 6 to 8 days (single backend engineer; offline Canvas/FFmpeg render + unit + integration tests).
**Depends On**: Sprint 7 Task 1 (`PR #174` merged — `pacing.ts`, `VISUAL_SOURCES` `'hybrid'`, `chapterTransitions`, Shorts `scene-alignment.ts`) and Sprint 6 Task 10 (`editorial-cards/`, `framing.ts`). *Note: Check in `R0` whether Sprint 7 Task 4 (`animate.ts`, `map-render.ts`) is already merged on your base branch and extend rather than duplicate it if present.*
**Owning Component**: Editorial Graphics (`studio/src/editorial-cards/`), Video Generation (`studio/src/agents/video-generation/`), Stock Footage (`studio/src/stock-footage/`), Planner Prompts (`studio/src/prompts/system-prompts.ts`), Orchestrator (`studio/src/run-pipeline/state-machine.ts`).
**Success Criteria**:
1. **Stock footage is strictly demoted, never deleted:** `stock-clip` is disabled by default for critical scenes (`clue`, `reveal`, `evidence`, `callout`, `exactText`), narrative/historical/person beats, and `allowStockBroll === false` runs; when used in `hybrid` mode, clips receive deterministic editorial color/vignette harmonization and fall back cleanly to `ai-still` or `editorial-card` with zero stage failures on empty/irrelevant Pexels responses.
2. **Multi-layer eased 2D motion graphics (`motion.ts`):** Editorial cards decompose into independent RGBA layers (`backdrop`, `chrome`, `stages[]`) composited with smooth cubic-eased FFmpeg slide/fade/wipe expressions synchronized to `whisper-1` word timestamps (with `>= 0.5 s` final-state hold buffer) at `$0` image-gen API cost.
3. **2.5D `over-still` compositing:** Cards support `compositeMode: 'standalone' | 'over-still'`, rendering translucent dark-editorial glass panels over a gently dimmed, slow-moving AI still (`framing.ts`) while preserving `>= 4.5:1` text contrast and Shorts caption/hook safe zones (`layout.ts`).
4. **Sophisticated card primitives:** `stat-chart` (animated multi-bar/metric comparison) and `split-compare` (animated A/B divider & sequential highlight) work deterministically in `1920x1080` and `1080x1920` (plus `map-route` if not yet present from Task 4).
5. **Upgraded camera choreography (`framing.ts`):** `subtle-drift` and `reveal-punch` (synchronized to `disclosureOffsetMs`) work without cropping critical elements, and adjacent non-critical scenes never repeat the same directional move.
6. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `Studio CI Test Gate` stays green, and `npm run typecheck`, `npm run lint`, `npm run build`, plus focused and full `studio` test suites pass.

---

## Task Requirement

### Context
Auditing the merged Sprint 7 codebase (`PR #174`, `PR #175`) and `studio/src/stock-footage/client.ts` confirms a structural mismatch in 7AI's visual pipeline:

1. **Free stock footage (`pexels` only) cannot carry narrative or explainer beats:** `studio/src/stock-footage/client.ts` (`pickUnusedVideo`) takes the first unused clip from `per_page=15` with **zero semantic relevance scoring**. As documented in `KNOWN_ISSUES_AND_BLOCKERS.md §413`, retries simply cycle through unrelated generic clips until the run fails. Moreover, cutting from stylized AI stills to ungraded DSLR stock footage creates jarring visual whiplash.
2. **Planner prompts and state-machine narrowing lag behind `plan.ts`:** `plan.ts:45` defines `VISUAL_SOURCES = ['hybrid', 'stock-footage', 'ai-stills']`, yet `studio/src/prompts/system-prompts.ts:177-216` (`buildShortPlannerSystemPrompt`) still omits `'hybrid'`, and `studio/src/run-pipeline/state-machine.ts:1047-1048,1471` narrows `visualSource` to `'ai-stills' | 'stock-footage'`, silently dropping `'hybrid'`.
3. **Current 2D editorial cards are static, opaque, and visually flat:** `studio/src/editorial-cards/render.ts` renders a single opaque `1920x1080` or `1080x1920` PNG per scene (except `place-date-lower-third`). Replacing a scene with a static dark rectangle loses visual momentum during 4–7 s holds and lacks data-visualization (`stat-chart`), comparison (`split-compare`), and smooth eased entrance/progression choreography.

### Acceptance Criteria
- [ ] **Stock downgrade & safety lock:** `resolveSceneVisualKind` in `plan.ts` blocks `stock-clip` whenever `isCritical` is true OR `allowStockBroll !== true` (when `visualSource === 'hybrid'`), and `bindSceneAssets` / `index.ts` / `long-render.ts` fall back deterministically to `ai-still` or `editorial-card` if stock search returns no clip—never throwing a fatal error on empty Pexels results in `hybrid` mode.
- [ ] **Stock visual harmonizer:** `stock-shotlist.ts` (`normalizeStockClipToSegment`) applies an optional `harmonizeEditorial: boolean` filter (`eq=saturation=0.82:contrast=1.06,vignette=PI/5`) enabled for `'hybrid'` runs so stock B-roll blends into the AI-still/editorial-card palette.
- [ ] **State-machine & prompt alignment:** `state-machine.ts` preserves `'hybrid'` cleanly in both `visualSourceOverride` and `video_review` input; `buildShortPlannerSystemPrompt` and `buildLongPlannerSystemPrompt` (`system-prompts.ts`, Layer 2) document `'hybrid'` as **AI Stills + 2D Motion Graphics + optional non-critical B-roll**, guiding the planner to choose `editorial-card` for stats/quotes/timelines/comparisons/geography/chapter openings.
- [ ] **Multi-layer eased motion engine (`studio/src/editorial-cards/motion.ts`):** Pure timing & FFmpeg filter-expression builder producing:
  - Cubic ease-out slide + alpha fade-in (`0.35 s` entrance) for `chrome` / `panel` layers.
  - Accent rule draw-in wipe (`0.40 s`) and word-synced progressive `stages[]` timed from `whisper-1` `TranscriptSegment[]` (falling back to even spacing with `>= 0.50 s` final-state hold).
  - Exact frame count preservation (`allocateFrames` invariant) and zero audio-graph coupling (`shorts-command.test.ts` invariant).
- [ ] **2.5D `over-still` compositing:** `EditorialCardSpec` / `EditorialCardRenderOptions` supports `compositeMode?: 'standalone' | 'over-still'`. In `'over-still'` mode, `render.ts` draws translucent dark-editorial glass panels (`rgba(14,17,23,0.84)` + `1px` border + subtle shadow) on a transparent canvas, and `long-render.ts` / `index.ts` composites them over a dimmed (`eq=brightness=-0.10:saturation=0.85`), slow-moving AI still.
- [ ] **New card primitives (`stat-chart`, `split-compare`, plus `map-route` if absent):**
  - `stat-chart`: 2–5 bars/metrics with progressive bar-growth stages, value labels, optional unit, and 360px readability validation (`layout.ts`).
  - `split-compare`: side-by-side (Long) or stacked (Short) A/B comparison with animated center divider and sequential A -> B highlight border.
  - `map-route` *(implement only if `R0` confirms Task 4 has not landed `map-render.ts`)*: offline bundled coastline JSON (`studio/data/geo/`), `{ name, lat, lon }` validation, graticule, progressive route line.
- [ ] **Upgraded camera choreography (`framing.ts`):** Adds `'subtle-drift'` and `'reveal-punch'` (anchored to `disclosureOffsetMs`), prevents consecutive identical non-hold directional moves via `selectFramingMove(..., previousMove)`, and preserves focal-box clamping + critical-scene `'hold'` protection.
- [ ] **No channel-specific literal added to code (`STATUS` rule 4):** Report includes grep proof across `studio/` and `app/`.
- [ ] **Every prompt change names its exact layer (`1`..`8`)** per `docs/decisions/PROMPT_LAYERS.md`.

---

## Schema Impact

**No schema changes.**
All new card kinds (`stat-chart`, `split-compare`), `compositeMode`, `allowStockBroll`, `harmonizeEditorial`, and `FramingMove` values live inside existing `ProductionPlan` / `SceneMapping` / `PipelineStage.output` JSON columns and deterministic `DATA_DIR` disk caches.

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Refines `video_generation` planning (`plan.ts`, `plan-long.ts`, `system-prompts.ts`), asset binding (`scene-mapping.ts`, `stock-shotlist.ts`), and FFmpeg rendering (`editorial-cards/`, `framing.ts`, `long-render.ts`, `index.ts`), plus `state-machine.ts` `visualSource` pass-through.

### Preconditions
- `ProductionPlan` with optional `visualKinds`, `editorialCards`, `pacingIntents`, `focalBoxes`, `sceneRequirements` (`disclosureOffsetMs`).
- `whisper-1` aligned `TranscriptSegment[]` word timestamps (optional; graceful evenly-spaced fallback when empty).

### Postconditions & Cache Invalidation Rules
- **Motion plate cache (`editorial-cards/`):** Cache key hashes `(cardSpec, compositeMode, stageIndex, width, height, palette)` under `<cacheDir>/card-<sha256>-m<mode>-s<k>.png` (`$0` AI cost).
- **Harmonized stock cache (`stock-shotlist.ts`):** `normalizeStockClipToSegment` includes `harmonizeEditorial` in its output signature/temp path so harmonized and raw clips never collide.
- **Exact frame budget:** Every rendered scene segment produces **exactly** `allocatedFrames` frames at `profile.fps` (`30`), regardless of entrance/stage animation count.

### Failure Modes & Handling
- **Stock search empty / rate-limited / aspect mismatch in `'hybrid'` mode:** Never fail the stage. Log a structured warning, fall back to `'ai-still'` (if spend reservation allows) or `'editorial-card'` (`$0` fallback slate/quote if budget is tight), and record `stockFallbackReason` in `SceneMapping` / stage output telemetry.
- **Invalid `stat-chart` or `split-compare` data (e.g., `NaN`, negative/all-zero chart values, text overflow):** Reject cleanly in `validateCardLayout` (`LayoutValidationError`) before image generation or FFmpeg render; if non-critical, fall back to `'ai-still'`.
- **FFmpeg filter expression edge case on ultra-short scene (`durationSec < 1.0`):** Clamp entrance duration `D = min(0.35, durationSec * 0.25)` and stage timestamps strictly within `[0, max(0.1, durationSec - 0.50)]` so expressions never divide by zero or invert `between(t, s, e)`.

---

## Implementation

### R0. Read the real code first and confirm
Before modifying any file, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/editorial-cards/`: `types.ts`, `layout.ts`, `render.ts`, `index.ts` (confirm whether `animate.ts` / `map-render.ts` from Sprint 7 Task 4 exist on your base branch).
2. `studio/src/agents/video-generation/`: `plan.ts`, `plan-long.ts`, `framing.ts`, `long-render.ts`, `index.ts`, `scene-mapping.ts`, `stock-shotlist.ts`, `quality-spec.ts`, `shorts-command.test.ts`.
3. `studio/src/stock-footage/`: `client.ts`, `index.ts`, `types.ts`.
4. `studio/src/prompts/system-prompts.ts`, `studio/src/run-pipeline/state-machine.ts`, and `studio/src/run-pipeline/cost-estimate.ts`.

---

### R1. Stock-Footage Downgrade, Safety Lock & Editorial Harmonizer

#### Where
- `studio/src/agents/video-generation/plan.ts` (`resolveSceneVisualKind`, `ProductionPlanSchema`)
- `studio/src/agents/video-generation/stock-shotlist.ts` (`normalizeStockClipToSegment`)
- `studio/src/agents/video-generation/scene-mapping.ts` & `index.ts` & `long-render.ts`
- `studio/src/run-pipeline/state-machine.ts`
- `studio/src/prompts/system-prompts.ts` (Layer 2)

#### Fix
1. **Tighten `resolveSceneVisualKind` (`plan.ts`):**
   - Add optional `allowStockBroll?: boolean` (default `false` in `'hybrid'` unless explicitly enabled by run/channel options or scene `purpose` is `'context' | 'transition'` and `isCritical` is `false`).
   - Never allow `'stock-clip'` when `hasEditorialCard` is true, `isCritical` is true, or `visualSource === 'ai-stills'`.
2. **Preserve `'hybrid'` in `state-machine.ts`:**
   - Update lines ~1047–1048 and ~1471 so `'hybrid'` is accepted alongside `'ai-stills'` and `'stock-footage'` instead of narrowing `'hybrid'` down to `'stock-footage'` or `undefined`.
3. **Update Layer 2 Planner Prompts (`system-prompts.ts`):**
   - In `buildShortPlannerSystemPrompt` and `buildLongPlannerSystemPrompt` (**Layer 2: Task Mechanics** per `PROMPT_LAYERS.md`):
     - Expose `"hybrid"` in `Visual sources available` and JSON schema docs, defining it explicitly as **AI stills + deterministic 2D editorial/motion cards + optional non-critical stock B-roll**.
     - Instruct the planner: *"Use `editorial-card` for statistics, timelines, verbatim quotes, side-by-side comparisons, geographic routes, and chapter slates. Use `ai-still` for specific people, historical settings, objects, and narrative scenes. Use `stock-clip` ONLY for generic, contemporary establishing B-roll or atmospheric texture (never for specific people, historical eras, or critical clue/reveal beats)."*
4. **Editorial Harmonizer (`stock-shotlist.ts`):**
   - Add `harmonizeEditorial?: boolean` to `normalizeStockClipToSegment`. When `true` (default for `'hybrid'` runs), append `eq=saturation=0.82:contrast=1.06:brightness=-0.04,vignette=PI/5` to the FFmpeg `-vf` chain after scaling/cropping to target dimensions.
5. **Zero-Failure Hybrid Stock Fallback (`index.ts`, `long-render.ts`):**
   - In `'hybrid'` mode, wrap stock clip resolution per scene so an empty Pexels result or aspect/duration rejection logs a warning, marks `stockFallbackReason` on the scene mapping, and falls back deterministically to `'ai-still'` (within spend reservation) or `'editorial-card'` (`$0`), never failing the run.

#### Verify
- Unit tests in `plan.test.ts` proving `resolveSceneVisualKind` rejects `stock-clip` on critical scenes and when `allowStockBroll === false`.
- Unit test in `stock-shotlist.test.ts` verifying `harmonizeEditorial: true` emits `eq=` and `vignette=` in the FFmpeg args.
- Test in `state-machine` / `plan.test.ts` verifying `'hybrid'` is preserved end-to-end.

---

### R2. Multi-Layer Eased 2D Motion Graphics Engine & 2.5D `over-still` Compositing

#### Where
- `studio/src/editorial-cards/types.ts`
- `studio/src/editorial-cards/motion.ts` *(new pure timing & FFmpeg filter-expression module; if Task 4's `animate.ts` exists on your branch, integrate/replace cleanly without duplicate exports)*
- `studio/src/editorial-cards/render.ts`
- `studio/src/agents/video-generation/long-render.ts` & `index.ts`

#### Fix
1. **Add `compositeMode` to card specs/render options (`types.ts`):**
   - `export const CARD_COMPOSITE_MODES = ['standalone', 'over-still'] as const;`
   - Allow optional `compositeMode?: 'standalone' | 'over-still'` on `EditorialCardSpec` (default `'standalone'` for `chapter-slate`, `'over-still'` allowed on `quote-highlight`, `timeline`, `prompt-output`, `stat-chart`, `split-compare`, and always transparent for `place-date-lower-third`).
2. **Decomposed Multi-Layer Rendering (`render.ts`):**
   - Add `renderMotionCardLayers(params: { card: EditorialCardSpec; format: CardFormat; compositeMode: CardCompositeMode; palette?: EditorialCardPalette; cacheDir: string }): Promise<MotionCardLayers>`:
     - Returns `{ backdropPath?: string; chromePath: string; stagePaths: string[]; width: number; height: number; mainBox: CardBox }`.
     - `chromePath`: transparent RGBA PNG containing the glass panel (`rgba(14,17,23,0.84)` in `over-still` mode, solid `#171C26` in `standalone` mode), `1px` border, subtle drop shadow, title/header, and static axes/chrome.
     - `stagePaths[]`: 1..N progressive transparent RGBA PNGs (e.g., node 1..k of `timeline`, Panel A then Panel B highlight of `split-compare`, bar 1..k growth of `stat-chart`, or `highlightSpan` glow of `quote-highlight`).
3. **Pure Eased FFmpeg Expression Planner (`motion.ts`):**
   - Implement `planMotionCardTimeline(params: { card: EditorialCardSpec; durationSec: number; sceneStartSec: number; wordTimestamps?: TranscriptSegment[] })`:
     - Clamps entrance duration `entranceSec = Math.min(0.35, Math.max(0.12, durationSec * 0.22))`.
     - Computes `stageStartSecs: number[]` monotonically inside `[entranceSec, Math.max(entranceSec, durationSec - 0.50)]` by matching item keywords/markers against `wordTimestamps` when available, else evenly spacing across `[entranceSec, durationSec - 0.60]`.
   - Implement `buildMotionOverlayFilterGraph(params)` generating clean FFmpeg filtergraph steps:
     - **If `compositeMode === 'over-still'`:** Take the moving AI still stream `[bg]`, apply subtle backdrop dimming `eq=brightness=-0.10:saturation=0.85,vignette=PI/5` -> `[bg_dim]`.
     - **Entrance ease-out slide + fade on `chromePath`:** `format=rgba,fade=t=in:st=0:d=${entranceSec}:alpha=1` overlaid onto base with `y='if(lt(t,${entranceSec}), 36*(1-pow(1-t/${entranceSec},3)), 0)'`.
     - **Staged progressive overlays (`stagePaths[k]`):** Composite each stage plate using `overlay=0:0:enable='gte(t,${stageStartSecs[k]})'` with a `0.18 s` alpha fade-in (`fade=t=in:st=${stageStartSecs[k]}:d=0.18:alpha=1`) so elements glide in smoothly rather than snapping abruptly.
   - Keep **all** video overlays strictly inside the video filtergraph (`shorts-command.test.ts` separate-audio-graph invariant).

#### Verify
- Unit tests in `motion.test.ts`:
  - `planMotionCardTimeline` produces strictly monotonic `stageStartSecs` clamped with `>= 0.50 s` hold buffer, even on a `1.2 s` short scene.
  - `buildMotionOverlayFilterGraph` emits valid `eq=brightness=-0.10`, cubic slide `y=`, `fade=t=in`, and `enable='gte(t,...)'` expressions.
- Real FFmpeg integration test (`integration.test.ts` or `hybrid-render.test.ts`): render a `3.0 s` (`90` frames exact at `30 fps`) `over-still` animated card over a still image and assert exact frame count (`90`) and pixel difference between frame `5` (mid-entrance), frame `45` (stage 1), and frame `80` (final stage).

---

### R3. Sophisticated Card Primitives (`stat-chart`, `split-compare`, and `map-route` check)

#### Where
- `studio/src/editorial-cards/types.ts`
- `studio/src/editorial-cards/layout.ts`
- `studio/src/editorial-cards/render.ts`
- *(Conditional on `R0`: `studio/src/editorial-cards/map-render.ts` + `studio/data/geo/world-110m-coastlines.json` if Task 4 has not landed on base branch)*

#### Fix
1. **`stat-chart` Card Schema (`types.ts`):**
   - `kind: z.literal('stat-chart')`
   - `title: z.string().trim().min(1).max(120).optional()`
   - `subtitle: z.string().trim().min(1).max(160).optional()`
   - `unit: z.string().trim().min(1).max(24).optional()`
   - `items: z.array(z.object({ label: z.string().trim().min(1).max(48), value: z.number().finite().positive(), displayValue: z.string().trim().min(1).max(24), highlight: z.boolean().optional() })).min(2).max(5)`
   - Layout validation (`layout.ts`): verify every `label` and `displayValue` wraps cleanly at `>= MIN_PHONE_360_BODY_PX` (`8.0px` at 360px preview), and `minReadableSeconds` accounts for all item labels + values.
   - Rendering (`render.ts`): horizontal bar chart with crisp gridlines, rounded bar caps, `accent` fill for `highlight: true` items (`muted` tint for others), and progressive `stagePaths[]` revealing bars `0..k` sequentially (or intermediate `50%` -> `100%` bar fill plates for smooth growth).
2. **`split-compare` Card Schema (`types.ts`):**
   - `kind: z.literal('split-compare')`
   - `title: z.string().trim().min(1).max(120).optional()`
   - `left: z.object({ badge: z.string().trim().min(1).max(32), heading: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(240), tone: z.enum(['neutral', 'muted', 'accent']).optional() })`
   - `right: z.object({ badge: z.string().trim().min(1).max(32), heading: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(240), tone: z.enum(['neutral', 'muted', 'accent']).optional() })`
   - Layout & rendering: 2-column in `long` (`1920x1080`), top/bottom split in `short` (`1080x1920`), with progressive stages: Stage 0 = Left panel + center accent divider; Stage 1 = Right panel + accent highlight border.
3. **`map-route` fallback check (`R0`):**
   - If `R0` confirms `map-render.ts` is NOT yet in `studio/src/editorial-cards/`, implement `map-route` (`waypoints: Array<{ label: string; lat: number; lon: number; stepOrder?: number }>`, bundled simplified coastline polygons in `studio/data/geo/`, strict `-90..90` / `-180..180` validation, progressive route segments in `stagePaths[]`). If `map-render.ts` already exists, wire it into `renderMotionCardLayers` so it benefits from R2's eased entrance + `over-still` support.

#### Verify
- Unit tests in `layout.test.ts` and `render.test.ts` for `stat-chart` (rejecting non-positive/NaN values, overflowing labels, verifying deterministic PNG buffers) and `split-compare` (both `long` and `short` formats, verifying 2+ progressive stage buffers differ).

---

### R4. Camera Choreography & Parallax Polish (`framing.ts`)

#### Where
- `studio/src/agents/video-generation/framing.ts`
- `studio/src/agents/video-generation/long-render.ts` & `index.ts`

#### Fix
1. **Expand `FRAMING_MOVES` (`framing.ts`):**
   - Add `'subtle-drift'` (slow diagonal pan from `(0.48, 0.48)` to `(0.52, 0.52)` at `1.04x` -> `1.09x` zoom) and `'reveal-punch'` (holds at `1.02x` until `disclosureOffsetSec`, then executes a `0.35 s` cubic-eased push to `1.10x` toward `focalBox` or center).
2. **Prevent Consecutive Identical Moves (`selectFramingMove`):**
   - Accept optional `previousMove?: FramingMove` in `SceneFramingHint`. On non-critical scenes, cycle cleanly (`push-in` -> `pan-right` -> `subtle-drift` -> `pan-left`) so the same directional move never repeats back-to-back.
   - Critical scenes (`clue`, `evidence`, `callout`, `exactText`, `overlay`, `editorial-card` in `standalone` mode) still return `'hold'` unless `reveal-punch` is explicitly requested on a `reveal` AI still with `disclosureOffsetMs`.
3. **FFmpeg `zoompan` Safety:**
   - Clamp all `x`, `y`, `z` expressions inside `[0, iw - iw/zoom]` and `[0, ih - ih/zoom]` so focal-box targeting and `reveal-punch` never expose black borders or trigger FFmpeg invalid-crop errors.

#### Verify
- Unit tests in `framing.test.ts` proving:
  - `reveal-punch` filter expression includes clamped `disclosureOffsetSec` easing.
  - `selectFramingMove` never returns `previousMove` on non-critical scenes.
  - Critical `clue`/`overlay` scenes remain locked to `'hold'`.

---

### R5. Cost Estimate Alignment & Same-Cause Sweep (Hard Rule 9)

#### Where
- `studio/src/run-pipeline/cost-estimate.ts`
- Same-cause grep across `studio/` and `app/`

#### Fix & Sweep
1. Verify `cost-estimate.ts` counts `'stat-chart'`, `'split-compare'`, and `'map-route'` in `editorialCardCount` at `$0` image-gen cost.
2. Search `studio/` and `app/` for:
   - `VISUAL_SOURCES` and `visualSource === 'stock-footage'` — confirm `'hybrid'` is handled everywhere and no path silently downgrades `'hybrid'` to `'stock-footage'`.
   - `EDITORIAL_CARD_KINDS` — confirm `validateCardLayout`, `countCardWords`, `renderEditorialCard`, and `renderMotionCardLayers` handle every kind exhaustively (TypeScript `never` check in `switch`).
   - `studio/` and `app/` for any channel-specific literal (`STATUS` rule 4).

---

## Key Code Patterns to Follow

1. **Zero channel-specific literals (`STATUS` rule 4 / Key Principle 11):** Never hardcode channel names, niches, or sample topics in `editorial-cards/`, `framing.ts`, or `prompts/`.
2. **Prompt Layer discipline (`PROMPT_LAYERS.md`):** Planner guidance belongs strictly in **Layer 2** (`system-prompts.ts`), never mixed into Layer 1 safety locks or Layer 3 presets.
3. **FFmpeg separate-graph invariant (`shorts-command.test.ts`):** Video overlays, dims, and eased slides stay inside the video filtergraph; never mix video streams into `audio-mix.ts`.
4. **Deterministic offline assets:** Zero external network calls in `editorial-cards/` (no remote fonts, no runtime map tile servers).

---

## Not in this task

- Headless browser / Remotion / WebGL video rendering engines (keep everything inside `@napi-rs/canvas` + FFmpeg).
- Vision-LLM reranking or semantic scoring of Pexels stock clips.
- Mobile UI canvas editors in `app/` (`app/` already previews rendered Gate 2 videos).
- Paid stock-footage provider integrations (Storyblocks / Artgrid).

---

## Testing

1. `npm run typecheck` (both `studio` and `app`)
2. `npm run lint`
3. `npm run build`
4. Focused unit & FFmpeg integration tests:
   - `studio/src/editorial-cards/layout.test.ts`
   - `studio/src/editorial-cards/render.test.ts`
   - `studio/src/editorial-cards/motion.test.ts`
   - `studio/src/agents/video-generation/framing.test.ts`
   - `studio/src/agents/video-generation/plan.test.ts`
   - `studio/src/agents/video-generation/stock-shotlist.test.ts`
   - `studio/src/agents/video-generation/hybrid-render.test.ts`
   - `studio/src/agents/video-generation/shorts-command.test.ts`
5. Full `studio` test suite (`npm test`).

---

## Report

Follow `docs/execution/templates/TASK_TEMPLATE.md` Report structure, including:
- `R0` Confirmed / Discrepancy / Unknown table (specifically noting Task 4 `animate.ts` / `map-render.ts` presence).
- Grep proof for zero channel-specific literals across `studio/` and `app/`.
- Exact test command outputs and frame-count / pixel-diff verification from the local FFmpeg `over-still` motion card render test.
