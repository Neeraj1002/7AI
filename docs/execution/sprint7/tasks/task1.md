# Sprint 7 Task 1: Editing Intelligence, Semantic Shorts Alignment & Hybrid Visual Composition

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 1's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue (planned post-Sprint-6 Task 11).

**Objective**: Eliminate fixed-interval "slideshow" cadence across both Shorts and Long-form by introducing narrative-beat-driven variable shot pacing, porting semantic scene alignment (`scene-alignment.ts`) into Shorts, adding subtle chapter-boundary transitions in `long-render.ts`, and enabling per-scene hybrid mixing of stock video clips, AI stills, and editorial cards within a single run.
**Duration**: 5 to 7 days (single backend engineer; offline unit + real local FFmpeg render verification).
**Depends On**: Sprint 6 Tasks 7, 8, 9, and 10 merged to `main` (uses Task 7's `visualRequirements`, Task 9's `framing.ts` + Shorts `zoompan` fix + Studio CI Test Gate, and Task 10's editorial cards + `focalBox`).
**Owning Component**: Video Generation Planner & Renderer (`studio/src/agents/video-generation/`), Stock Footage (`studio/src/stock-footage/`), Orchestrator Video Stage (`studio/src/run-pipeline/state-machine.ts`).
**Success Criteria**:
1. Both `plan.ts` (Shorts) and `plan-long.ts` (Long-form) support per-scene pacing intents (`hook-fast`, `escalation`, `explanatory-hold`, `reveal-hold`) so hook cuts accelerate (~1.4–2.0 s) while explanation/reveal/editorial-card beats breathe (~4.5–7.5 s) instead of dividing chapter durations mechanically into fixed `2.5 s` or `5.0 s` slices.
2. Shorts (`studio/src/agents/video-generation/index.ts`) uses `whisper-1` (or configured transcription model) word timestamps + semantic cue matching via shared `scene-alignment.ts` logic rather than purely chronological `distributeStillWindows` slicing.
3. Long-form (`long-form.ts`, `long-render.ts`) supports intentional chapter-boundary transitions (short dip-to-black or cross-dissolve `xfade`, keeping frame totals exact) while keeping intra-chapter cuts sharp.
4. `VISUAL_SOURCES` lock is upgraded to support a `'hybrid'` run/channel option (preserving pure `'ai-stills'` and `'stock-footage'` modes) where `plan.ts` / `plan-long.ts` assigns per-scene `visualKind` (`'ai-still' | 'stock-clip' | 'editorial-card'`), `bindSceneAssets` resolves stock clips cleanly for B-roll beats and AI stills/cards for specific or clue beats, and YouTube `containsSyntheticMedia` disclosure remains true whenever any AI asset/narration is present (`PLAN.md` `P5`).
5. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `Studio CI Test Gate` stays green, and `npm run typecheck`, `npm run lint`, `npm run build`, plus focused + full `studio` test suites pass.

---

## Task Requirement

### Context
Once Sprint 6 Tasks 5–10 land, 7AI produces verified visuals, clean overlays, multi-track music dips, and code-drawn editorial cards. However, viewing generated Shorts and Long-form videos end-to-end still reveals an unmistakable "automated slideshow" signature rooted in three structural constraints:

1. **Metronomic shot timing:** `studio/src/agents/video-generation/plan.ts:121-126` sets `QUALITY_SPEC.pacing = { wordsPerSecond: 2.7, secondsPerStill: 2.5, minStills: 6, maxStills: 20 }`, and `plan-long.ts:37,42-54` targets a flat `LONG_DEFAULT_SECONDS_PER_STILL = 5` seconds per slot (`longStillCount`), splitting chapter narration evenly across `N` scenes. Hooks feel sluggish, while dense puzzle reveals or editorial cards often cut away too fast or drag evenly.
2. **Shorts lack semantic timing alignment:** Long-form aligns scenes to transcript words via `studio/src/agents/video-generation/scene-alignment.ts`, whereas Shorts (`index.ts:194`) slices caption cues chronologically with `distributeStillWindows`—so visuals drift away from the exact sentence clause they illustrate whenever speech pauses or speeds up.
3. **Rigid binary media sourcing & hard-cut chapters:** `VISUAL_SOURCES = ['stock-footage', 'ai-stills']` (`plan.ts:29`) forces an entire Short to use either 100% Pexels clips or 100% AI stills, and `long-form.ts` rejects any run where `visualSource !== 'ai-stills'`. Meanwhile, `long-render.ts:142` (`concatCopy`) splices chapter after chapter with identical hard cuts—no visual reset between chapters.

### Acceptance Criteria
- [ ] Pure pacing planner (`pacing.ts` or in `plan.ts`/`plan-long.ts`) computes variable target beat durations from `pacingIntent` + Task 10 card readability floors (`minReadableSeconds`), clamped to safe per-scene min/max bounds so no sub-second flicker or dead 15 s static frame occurs.
- [ ] Shorts (`index.ts`) aligns scene boundaries to spoken clause/word anchors via `scene-alignment.ts` for `'ai-stills'`, `'stock-footage'`, and `'hybrid'` runs, passing audio/caption sync checks without breaking `distributeStillWindows` fallback behaviour on empty/degenerate transcripts.
- [ ] Long-form chapter transitions (`chapterTransition`: `'hard-cut' | 'dip-to-black' | 'cross-dissolve'`) execute deterministically inside `long-render.ts` while preserving the exact `sum(chapterFrames) === round(totalSec * fps)` invariant required by `joinAndMux` and `video_review`.
- [ ] Per-scene `visualKind` (`'ai-still' | 'stock-clip' | 'editorial-card'`) is supported across Short and Long planners and renders cleanly through FFmpeg normalization (matching target resolution, `30 fps`, SAR `1:1`, pixel format `yuv420p`) without mutating critical `'clue'`/`'reveal'`/`'overlay'` scenes into stock clips unless explicitly planned.
- [ ] Stock-clip fallback in `'hybrid'` mode: if a non-critical stock search returns no safe clip within aspect/resolution gates, fall back deterministically to `'ai-still'` (respecting run spend reservation and reporting exact actual asset mix in `VideoGenerationOutput`), never reusing a neighbouring scene's critical asset.
- [ ] `containsSyntheticMedia` publishing metadata (`publishing/index.ts` / `state-machine.ts`) remains accurate when mixing stock video and AI visuals/TTS (`P5`).
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.
- [ ] Every planner prompt adjustment names its layer per `docs/decisions/PROMPT_LAYERS.md` (Layer 2 task mechanics or Layer 3 preset pacing hint only).

---

## Schema Impact

**No schema changes.**
All pacing intents, per-scene `visualKind`, transition preferences, and hybrid asset bindings live in `ProductionPlan`, `SceneMapping`, and `PipelineStage.output` (`Json` columns on `PipelineRun` / `PipelineStage`). Existing `'stock-footage'` and `'ai-stills'` values in `ChannelProfile` / `creationOptions` remain valid defaults; `'hybrid'` is added cleanly to allowed option lists (`options.ts` / schema Zod enums) without breaking persisted rows.

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Extends planning, asset resolution, and rendering inside `video_generation`, plus cost estimation (`cost-estimate.ts` / `run-budget.ts`) to price `'hybrid'` runs using planned `'ai-still'` count rather than charging full-run still count for `'stock-clip'` or `'editorial-card'` beats.

### Preconditions
- `gate1`-approved `sanctionedScriptText`, optional `chapters`, `ProductionPlan`, `ResolvedChannelConfig`, and word-level timestamps from TTS narration + transcription (`whisper-1` / configured ASR model).

### Postconditions & Cache Invalidation Rules
- **Hybrid cost accuracy:** `video_generation` only deducts AI image spend for scenes whose resolved `visualKind === 'ai-still'` and releases unused spend reservation cleanly if scenes resolve via stock clips or `$0` editorial cards.
- **Chapter transition cache key (`long-render.ts` `chapterSegmentSignature`):** Must include `chapterTransition` and adjacent scene border lengths so transition edits invalidate only affected chapter clips.
- **Asset mapping trace (`scene-mapping.ts`):** Every scene in `SceneMapping` records its resolved `visualKind`, actual `assetPath` / `stockVideoId`, start/end timestamps, and `pacingIntent`, giving `video_intelligence` and `dashboard.presets` exact visibility into what rendered.

### Failure Modes & Handling
- **Stock API unavailable / rate-limited on `'hybrid'` run:** Non-critical `'stock-clip'` scenes downgrade deterministically to `'ai-still'` only if remaining spend reservation allows; otherwise raise a clear `NonTransientStageError` or transient retry per `stock-shotlist.ts`. Critical scenes (`clue`, `reveal`, `exactText`) default to `'ai-still'` or `'editorial-card'` and are never swapped silently to generic stock clips.
- **Transition duration exceeds clip length:** Clamp transition overlap (`<= min(0.4s, floor(sceneFrames * 0.25) / fps)`) so `xfade` / fade expressions can never go negative or drop frames.

---

## Implementation

### R0. Read the real code first and confirm
Before modifying any code, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/agents/video-generation/`: `plan.ts`, `plan-long.ts`, `index.ts`, `long-form.ts`, `long-render.ts`, `scene-alignment.ts`, `scene-mapping.ts`, `shot-balance.ts`, `quality-spec.ts`, `render-profile.ts`, `framing.ts` (from Task 9).
2. `studio/src/stock-footage/client.ts` & `studio/src/agents/video-generation/stock-shotlist.ts` (how Pexels queries, orientation filters, downloading, and caching work today).
3. `studio/src/run-pipeline/cost-estimate.ts`, `studio/src/api/routers/options.ts`, and `studio/src/run-pipeline/state-machine.ts` (`VISUAL_SOURCES` validation and spend estimation).

---

### R1. Variable Beat-Driven Pacing (`pacing.ts`)

#### Where
- `studio/src/agents/video-generation/pacing.ts` *(new pure module)*
- `studio/src/agents/video-generation/plan.ts` & `plan-long.ts`
- `studio/src/agents/video-generation/shot-balance.ts`

#### Fix
1. Define typed `PacingIntent = 'hook-fast' | 'escalation' | 'explanatory-hold' | 'reveal-hold' | 'standard'` on scene schemas in `plan.ts` and `plan-long.ts` (optional, defaulting safely to `'standard'` for legacy plans).
2. Implement pure duration allocation (`computeSceneTargetDurations`) in `pacing.ts`:
   - Respect word-density weights per beat + `pacingIntent` multipliers (e.g., `hook-fast` targets `1.4–2.2 s`; `explanatory-hold` / `reveal-hold` allows `4.5–7.5 s`; `editorial-card` respects Task 10 `minReadableSeconds`).
   - Enforce minimum visual dwell floor (`>= 1.1 s` for Short cuts, `>= 1.8 s` for Long cuts) and maximum dwell cap (`<= 8.0 s` unless `reveal-hold`/`editorial-card` requires reading time) while summing accurately to exact audio/chapter duration.
3. Update `shot-balance.ts` (`addScenesToChapters`) so extra scenes split slow `'standard'` / `'escalation'` spoken blocks rather than subdividing `'hook-fast'` beats below the minimum dwell floor or fragmenting critical `'clue'`/`'reveal'`/`'editorial-card'` slots.

#### Verify
- Unit tests proving hook scenes allocate shorter windows than explanation/reveal scenes while summing exactly to target chapter/video duration (`tolerance <= 1 ms`), and confirming `'hold'`/critical scenes are never split below card readability floors.

---

### R2. Port Semantic Scene Alignment to Shorts

#### Where
- `studio/src/agents/video-generation/scene-alignment.ts`
- `studio/src/agents/video-generation/index.ts`

#### Fix
1. Generalize `alignSceneStarts` in `scene-alignment.ts` (currently used by Long-form) into a format-neutral helper that accepts Short `ProductionPlan` scenes (with narration anchor phrases / clause cues) + `TranscriptSegment[]` word timestamps + target `PacingIntent` minimum durations.
2. In `index.ts` (`generateVideo`), prefer semantic scene alignment when scenes have spoken anchors and word timestamps exist; fall back cleanly to `distributeStillWindows` when cues/anchors cannot match cleanly.
3. Reuse exact timing boundaries across visual generation, `captions-ass.ts` safe checks, and Short `scene-mapping` output (Task 8 contract).

#### Verify
- Unit tests in `scene-alignment.test.ts` verifying Short fast-hook -> slower-payoff spoken timing alignment (including multi-sentence beats and degenerate empty-timestamp fallback).

---

### R3. Hybrid Visual Composition (`visualKind` per scene)

#### Where
- `studio/src/agents/video-generation/plan.ts` & `plan-long.ts`
- `studio/src/agents/video-generation/stock-shotlist.ts`
- `studio/src/agents/video-generation/index.ts` & `long-form.ts` & `long-render.ts`
- `studio/src/agents/video-generation/scene-mapping.ts`
- `studio/src/api/routers/options.ts` & `studio/src/run-pipeline/cost-estimate.ts`

#### Fix
1. Extend `VISUAL_SOURCES` in `plan.ts` from `['stock-footage', 'ai-stills']` to `['hybrid', 'stock-footage', 'ai-stills']` (keeping existing presets' current defaults unchanged until explicitly enabled in channel direction or brief options).
2. Add optional `visualKind?: 'ai-still' | 'stock-clip' | 'editorial-card'` + optional `stockQuery?: string` on scene items. Enforce guardrail: scenes flagged as critical (`clue`, `reveal`, `exactText`, continuity-anchored `continuityAnchorId`) default to `'ai-still'` or `'editorial-card'` unless explicitly overridden.
3. Teach `stock-shotlist.ts` and `long-form.ts` asset binding (`bindSceneAssets` / segment renderer) to normalize matched MP4 stock clips cleanly to target profile (`1920x1080` or `1080x1920`, `30 fps`, SAR `1:1`, exact allocated `frames`, audio stripped cleanly via `-an`) so mixed `'stock-clip'` + `'ai-still'` + `'editorial-card'` segments concatenate seamlessly inside `concatCopy` / chapter muxing.
4. Update `cost-estimate.ts` so `'hybrid'` runs budget AI stills proportionally (not zero and not 100% blind over-reservation).

#### Verify
- Planner tests confirming `'hybrid'` plans mix `'stock-clip'` and `'ai-still'` scenes while keeping `'clue'`/`'reveal'` beats on AI/cards.
- Real local FFmpeg integration test rendering a 3-scene hybrid chapter (1 stock MP4 fixture clip + 1 PNG AI still with Ken Burns + 1 PNG editorial card with `'hold'`) checking exact frame count, `30 fps`, `1920x1080` / `1080x1920`, `-14 LUFS`, and zero packet holes.

---

### R4. Chapter-Boundary Transitions (`long-render.ts`)

#### Where
- `studio/src/agents/video-generation/long-render.ts`
- `studio/src/agents/video-generation/long-form.ts`

#### Fix
1. Add optional per-chapter boundary transition (`'hard-cut' | 'dip-to-black' | 'cross-dissolve'`, defaulting to subtle `'dip-to-black'` ~0.25 s at chapter boundaries on `'explanatory-hold'` / narrative turns, `'hard-cut'` intra-chapter).
2. Implement dip-to-black reliably using per-chapter head/tail `fade` filters inside `renderChapterSegment` (`fade=t=in:st=0:d=0.18` / tail fade-out) rather than re-encoding the full joined timeline, preserving exact `allocateFrames` duration and fast chapter-level incremental caching.
3. Update `chapterSegmentSignature` so transition type/duration invalidates only changed chapter segments.

#### Verify
- Unit test verifying `chapterSegmentSignature` changes when `chapterTransition` changes and `allocateFrames` sum remains exact (`sum === round(totalSec * fps)`).
- Real FFmpeg chapter render test verifying dip-to-black chapter transition renders valid MP4 with exact expected frame count.

---

### R5. Same-Cause Sweep (Hard Rule 9)

Search `studio/` and `app/` for:
1. Fixed scene duration constants (`secondsPerStill`, `LONG_DEFAULT_SECONDS_PER_STILL`) — verify callers route through `pacing.ts` rather than hardcoding uniform intervals.
2. `VISUAL_SOURCES` checks (`=== 'ai-stills'`, `=== 'stock-footage'`) — confirm `'hybrid'` works end-to-end across Long-form, Shorts, cost estimation, and `containsSyntheticMedia`.
3. `concatCopy` / `buildKenBurnsVideo` — ensure mixed stock-clip + still segments obey FFmpeg separate-graph invariants (`shorts-command.test.ts`).

---

## Key Code Patterns to Follow

1. **Pure timing & shot planning:** Follow `framing.ts` (Task 9) and `shot-balance.ts`—keep beat-duration math, pacing clamps, and semantic alignment pure with zero FS/network calls.
2. **FFmpeg separate-graph safety (`shorts-command.test.ts`):** Keep Shorts video filtergraph and audio filtergraph strictly separated; run `audioTimelineProblem(probeAudioTimeline(videoPath))` after render tests.
3. **Respect Task 7 & Task 9 safety guarantees:** Never let `'hybrid'` stock selection replace a critical `'clue'`/`'reveal'` scene or drop `'hold'` framing on editorial cards / overlays.

---

## Not in this task

- Generative AI video clips (I2V/T2V diffusion video), multi-voice TTS (`Sprint 7 Task 2`), cue-sheet SFX (`Sprint 7 Task 2`), URL excerpt fetching / beat sheets (`Sprint 7 Task 3`), or animated `@napi-rs/canvas` overlays (`Sprint 7 Task 4`).
- Prisma DB migrations or mobile UI screen changes (`app/` only keeps backward compatibility with `'hybrid'` label display if `options` returns it—no dedicated UI redesign).

---

## Testing

### Test Commands
Run from `<worktree>/studio`:
```bash
npm run typecheck
npm run lint
npm run build
npx vitest run src/agents/video-generation/
npx vitest run src/stock-footage/
npx vitest run src/run-pipeline/cost-estimate.test.ts
```
*(Plus full `npm test` solo with no competing heavy processes, matching the Studio CI Test Gate in `.github/workflows/deploy.yml`.)*

### Expected Results
- Typecheck, lint, build: 0 errors/warnings.
- Focused + full `studio` suite passes; Shorts + Long-form real FFmpeg tests verify hybrid clip+still+card concatenation, exact frame count, `30 fps`, target dimensions, and zero audio packet holes.

---

## Report

Write your completion report at: `docs/execution/sprint7/reports/task1.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and exact task doc revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table.
3. Sample generated pacing breakdown (Short + Long) showing variable beat durations vs legacy uniform intervals.
4. Hybrid visual composition test proof (`ai-still` + `stock-clip` + `editorial-card` FFmpeg probe stats).
5. Same-cause sweep table + channel-literal grep proof across `studio/` and `app/`.
6. Full verification output + confirmation of passing GitHub Actions CI checks.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/tasks/task7.md` · `task9.md` · `task10.md`
- `studio/src/agents/video-generation/` · `studio/src/stock-footage/` · `studio/src/run-pipeline/cost-estimate.ts`

---

## Revision log
- r1, 2026-11-29: first issue (planned post-Sprint-6 Task 11). Adds variable beat-driven pacing, Shorts semantic scene alignment, `'hybrid'` stock+AI+card mixing, and chapter dip-to-black transitions.
