# Sprint 7 Task 4: Animated Motion Graphics, Verified Maps (`G7`) & Retention Packaging Variants

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 4's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue (planned post-Sprint-6 Task 14).

**Objective**: Upgrade Sprint 6 Task 10's static `@napi-rs/canvas` editorial cards into word-synced progressive animated overlays, add deterministic geographic/route map cards (`G7`) with verified coordinate data (never AI-invented map text), and upgrade `packaging/` to generate structured curiosity packaging hypotheses verified against the first 5 seconds (`opening.ts`) and tracked by `performance-analytics/`.
**Duration**: 5 to 7 days (single backend engineer; offline Canvas/FFmpeg render + packaging readability tests).
**Depends On**: Sprint 6 Task 10 merged to `main` (`editorial-cards/` renderer + `layout.ts`), Sprint 6 Task 9 + Task 9-FE (`performance-analytics` attribution + Studio CI Test Gate), and compatible with Sprint 7 Task 1 (`pacing.ts` + hybrid compositor).
**Owning Component**: Editorial Graphics (`studio/src/editorial-cards/`), Video Renderer (`studio/src/agents/video-generation/long-render.ts`, `index.ts`), Packaging (`studio/src/packaging/`).
**Success Criteria**:
1. Existing editorial card primitives (`quote-highlight`, `timeline`, `prompt-output`, `place-date-lower-third`) gain deterministic **progressive animation layers** (staged PNG plates composited cleanly via `whisper-1` word/phrase timestamps using FFmpeg `overlay` `enable='between(t,...)'` / slide expressions) at `$0` image-gen API cost.
2. A deterministic **Geo / Route Map Card (`map-route`)** renders clean `@napi-rs/canvas` world/regional coastlines + verified pins, distance labels, and sequential route segments from structured `{ lat, lon, label }` waypoints (`G7` in `NIYT_CHANNEL_CONFIG.md §13`) using bundled natural-earth/vector geometry—zero hallucinated AI map labels.
3. `studio/src/packaging/` generates and cold-reader-scores up to **3 packaging hypotheses** (Title + Thumbnail recipe across distinct curiosity devices in `packaging/build.ts` / `prompts.ts`), enforces cross-check alignment between the chosen packaging promise and the video's opening 5 seconds (`opening.ts`), and records structured hypothesis metadata (`record.ts`) cleanly for `dashboard.presets`.
4. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `Studio CI Test Gate` stays green, and `npm run typecheck`, `npm run lint`, `npm run build`, plus focused + full `studio` test suites pass.

---

## Task Requirement

### Context
Sprint 6 Task 10 breaks the "100% passive illustration" ceiling with static `@napi-rs/canvas` editorial cards and reference-anchored continuity. Even with static cards, three visual storytelling and CTR bottlenecks remain:

1. **Static cards vs dynamic comprehension:** A 4-point `timeline` or `quote-highlight` appears all at once when the scene starts, so viewers read ahead of the narrator instead of following the visual beat word-for-word. Progressive layer reveals synchronized to `whisper-1` timestamps deliver real "motion graphics explainer" polish deterministically without generative-video flicker.
2. **Missing verified maps (`G7`):** Any story involving geography, trade routes, migrations, or regional comparisons relies on AI illustrations that invent garbled coastlines and unreadable city labels (`NIYT_CHANNEL_CONFIG.md §13 G7`).
3. **Unlinked packaging vs opening retention:** `studio/src/packaging/build.ts`, `opening.ts`, `lettering.ts`, and `record.ts` build and check titles/thumbnails, but packaging hypotheses are not systematically tested across contrasting curiosity angles against real `hookRetention` (`3s`, `10s`, `30s`) feedback from Task 9.

### Acceptance Criteria
- [ ] `editorial-cards/` supports staged multi-frame / multi-layer rendering (`renderAnimatedCardLayers`) for `timeline`, `quote-highlight`, `prompt-output`, and `place-date-lower-third` (transparent RGBA plates timed against aligned `whisper-1` phrase timestamps via pure timing resolver).
- [ ] `long-render.ts` and Shorts `index.ts` composite staged card overlays inside the existing video filter graph while keeping **audio in its separate filter graph** (`shorts-command.test.ts`), preserving exact `allocateFrames` duration and `hold` stability.
- [ ] `map-route` card primitive renders offline from bundled vector landmass geometry + explicit `{ name, lat, lon }` waypoints (rejecting missing/out-of-range coordinates loudly rather than inventing geography), supporting 1–4 stops, optional connecting route progression, and Shorts/Long safe-zone + readability checks (`layout.ts`).
- [ ] `packaging/build.ts` + `generate.ts` supports structured curiosity device diversity (at least 2–3 distinct candidate angles before thumbnail image spend, per `PLAN.md` P1 cold-reader filter), runs automated readability + contrast + opening-promise alignment (`opening.ts`), and logs device/recipe metadata via `record.ts` so `attribution.ts` can correlate packaging device with `3s`/`10s`/`30s` retention.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.
- [ ] Every prompt adjustment names its layer per `docs/decisions/PROMPT_LAYERS.md`.

---

## Schema Impact

**No schema changes.**
Animated card keyframes, `map-route` waypoint specs, and packaging hypothesis/device receipts live in `ProductionPlan` / `PipelineStage.output` (`packaging` & `video_generation` `Json` fields) and deterministic cache directories under `DATA_DIR`.

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` enums. Extends `video_generation` overlay compositing (`editorial-cards/` -> `long-render.ts` / `index.ts`) and `packaging` hypothesis generation/evaluation (`packaging/`).

### Preconditions
- Sprint 6 Task 10 (`editorial-cards/`) merged to `main`.
- `whisper-1` aligned word/phrase timestamps available prior to visual segment compositing.

### Postconditions & Cache Invalidation Rules
- **Animated layer cache:** Staged card PNGs hash `(cardSpec, stageIndex, width, height, palette)` under `<cacheDir>/card-<sha256>-s<k>.png` (`$0` AI cost).
- **Map data determinism:** `map-route` validates coordinates cleanly and draws strictly from bundled offline vector geometry—zero runtime tile server dependency in renders or CI.
- **Opening-hook promise alignment:** If top thumbnail/title promise contradicts the actual first 5 seconds (`opening.ts`), packaging check surfaces a concrete mismatch note at Gate 2 instead of silently shipping clickbait drop-offs.

### Failure Modes & Handling
- **Invalid or missing map coordinates (`|lat| > 90` or missing stop label):** Fail pre-render layout validation cleanly (`LayoutValidationError`) and fall back (only when scene is non-critical) or pause before paying for render.
- **Cue timestamp out of scene window:** Clamp progressive highlight steps strictly within `[0, sceneDurationSec]` so every final reveal finishes visibly before scene cut (`>= 0.5 s` final hold buffer).

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/editorial-cards/`: `types.ts`, `render.ts`, `layout.ts`, `index.ts` (from Sprint 6 Task 10).
2. `studio/src/packaging/`: `build.ts`, `opening.ts`, `lettering.ts`, `generate.ts`, `check.ts`, `record.ts`, `prompts.ts`, `schemas.ts`.
3. `studio/src/agents/video-generation/`: `long-render.ts`, `index.ts`, `captions-ass.ts`, `quality-spec.ts`.

---

### R1. Word-Synced Progressive Card Animation (`editorial-cards/`)

#### Where
- `studio/src/editorial-cards/animate.ts` *(new pure timing + multi-plate planner)*
- `studio/src/editorial-cards/render.ts` & `types.ts`
- `studio/src/agents/video-generation/long-render.ts` & `index.ts`

#### Fix
1. For `timeline` (revealing nodes 1..N in sequence), `quote-highlight` (lighting up `highlightSpan` when the spoken keyword starts), `prompt-output` (stepping Panel A -> Panel B on spoken contrast), and `place-date-lower-third` (clean timed entry/exit outside Shorts caption band), generate 2–6 progressive PNG states (`stages[]`) keyed deterministically on disk.
2. Compute exact `startSec` triggers from aligned `whisper-1` word timestamps (falling back to evenly spaced progressive reveals with minimum `0.6 s` final-state hold when timestamps lack exact anchor phrases).
3. Composite staged plates via clean FFmpeg multi-input `overlay=...:enable='between(t,s,e)'` (for discrete sharp pops) or `alpha`/wipe expressions inside `renderChapterSegment` / Shorts still render while preserving exact frame count.

#### Verify
- Unit tests confirming monotonic progressive stage timestamps clamped inside scene duration, plus zero Shorts caption band collisions (`quality-spec.ts`).
- Real FFmpeg integration test rendering a 4-node progressive `timeline` scene (`4 s` -> `120 frames` exact at `30 fps`, sampling frame 15 vs frame 90 pixel diff proving node progression).

---

### R2. Deterministic Offline Geo / Route Map Renderer (`G7`)

#### Where
- `studio/src/editorial-cards/map-data.json` *(compact bundled simplified natural-earth/coastline polygons under `studio/data/` or `editorial-cards/`)*
- `studio/src/editorial-cards/map-render.ts` *(new `@napi-rs/canvas` renderer)*
- `studio/src/editorial-cards/types.ts` & `layout.ts`

#### Fix
1. Add `'map-route'` card primitive accepting `bounds` (or auto-computed bounding box with clean padding around stops), optional `title`, and `waypoints: Array<{ label: string; lat: number; lon: number; highlight?: boolean; stepOrder?: number }>`.
2. Draw clean dark-editorial ocean/land landmass contrast, subtle lat/lon graticule, labeled crisp pins with collision-avoided label placement (`layout.ts`), and progressive route polylines/arrows staged sequentially (`R1`) as narrator moves from origin to destination.
3. Strictly validate every waypoint (`-90 <= lat <= 90`, `-180 <= lon <= 180`, readable non-empty label at `>= 360px` preview width).

#### Verify
- Unit tests verifying bounding-box math, label collision/overflow checks, coordinate validation errors, and deterministic PNG bytes across two runs.

---

### R3. Multi-Hypothesis Packaging & Opening Alignment (`packaging/`)

#### Where
- `studio/src/packaging/build.ts`, `opening.ts`, `check.ts`, `record.ts`, `schemas.ts`
- `studio/src/agents/performance-analytics/` *(read device tag cleanly if attributed in `dashboard.presets`)*

#### Fix
1. Ensure `packaging/build.ts` generates up to 3 distinct curiosity device hypotheses (`stake`, `scale`, `mystery`, `correction`, `contrast`) scored text-only before paying for extra thumbnail renders (`P1`).
2. Add explicit `checkOpeningPromiseAlignment` verifying the chosen thumbnail text + title question connects directly to the first 5 seconds (`opening.ts`) and hook caption (`hookLine`).
3. Persist chosen `packagingDevice` + rejected hypotheses cleanly via `record.ts` so `attribution.ts` can include packaging device performance alongside `presetKey` and `hookShape`.

#### Verify
- Unit tests in `packaging/build.test.ts`, `opening.test.ts`, and `record.test.ts` validating hypothesis diversity, misalignment detection, and `attribution` round-trip serialization.

---

### R4. Same-Cause Sweep (Hard Rule 9)

Search `studio/` and `app/` for:
1. Card rendering call sites in `long-form.ts`, `index.ts`, and `packaging/` — verify static and animated editorial cards share the same font/safe-zone validation (`layout.ts`).
2. `shorts-command.test.ts` — verify animated overlay composition preserves the FFmpeg separate video/audio filter-graph invariant.
3. Hardcoded channel styles or city/country fixtures leaking out of tests into `map-render.ts` or `packaging/`.

---

## Key Code Patterns to Follow

1. **Zero runtime external map tiles:** Always render `map-route` from repository-bundled geometry + `@napi-rs/canvas` so renders work offline and deterministically in CI.
2. **Exact duration & frame preservation:** Staged overlays happen *inside* the scene's allocated `frames` without shifting narration alignment.
3. **FFmpeg graph isolation (`shorts-command.test.ts`):** Overlay expressions stay strictly inside the video filtergraph; never couple video overlays into the audio mixing chain.

---

## Not in this task

- Interactive UI canvas editors inside the mobile app (`app/` already displays Gate 2 preview assets).
- Generative I2V AI video animation, Talking Host lip-sync (`P28`), or YouTube API comment/playlist calls (`Sprint 7 Task 5`).

---

## Testing

### Test Commands
Run from `<worktree>/studio`:
```bash
npm run typecheck
npm run lint
npm run build
npx vitest run src/editorial-cards/
npx vitest run src/packaging/
npx vitest run src/agents/video-generation/
```
*(Plus full `npm test` solo with no competing heavy processes, matching the Studio CI Test Gate.)*

### Expected Results
- Typecheck, lint, build: 0 errors/warnings.
- Canvas/FFmpeg render tests pass cleanly on both Windows local and Linux CI (`ubuntu-latest` with bundled fonts), proving stage-by-stage visual progression and valid `map-route` exports.

---

## Report

Write your completion report at: `docs/execution/sprint7/reports/task4.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and exact task doc revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table.
3. Progressive card render timings + FFmpeg frame-sampling diff proving stage progression.
4. `map-route` coordinate validation + geometry bundle footprint summary.
5. `packaging/` hypothesis diversity + opening alignment test output.
6. Same-cause sweep table + channel-literal grep proof across `studio/` and `app/`.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/PLAN.md` (`P1`, `P17`) · `docs/channel_bibles/NIYT_CHANNEL_CONFIG.md` (`G7`)
- `docs/execution/sprint6/tasks/task10.md`
- `studio/src/editorial-cards/` · `studio/src/packaging/` · `studio/src/agents/video-generation/`

---

## Revision log
- r1, 2026-11-29: first issue (planned post-Sprint-6 Task 14). Evolves Task 10 editorial cards with `whisper-1`-synced progressive animation, adds offline verified `map-route` visuals (`G7`), and adds multi-hypothesis packaging + opening-hook alignment.
