# Sprint 7 Task 4: Animated Motion Graphics, Verified Maps (`G7`) & Retention Packaging Variants

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_PR3_CARDS_DIST` / `D:\Study Material\7AI-SPRINT7_PR3_CARDS_DIST` / PR #176 (`https://github.com/Neeraj1002/7AI/pull/176`)
**CI Status**: Green (`Typecheck, lint, build and studio tests` 5m11s + `App typecheck, lint and tests` 2m3s — Run `https://github.com/Neeraj1002/7AI/actions/runs/46428617473`)
**Task doc**: `docs/execution/sprint7/tasks/task4.md` (r1)
**Tests**: All Passing (`studio`: 224 passed, 14 DB-backed skipped / 1854 passed, 85 skipped; `app`: 36 files / 253 tests)

## R0. Code Inspection Summary

| Area | Status | Notes |
| --- | --- | --- |
| `studio/src/editorial-cards/` (`types.ts`, `layout.ts`, `render.ts`, `animate.ts`, `map-render.ts`, `index.ts`) | Confirmed | Consolidated animated card layers (`renderAnimatedCardLayers`) and offline vector `map-route` renderer directly inside `editorial-cards/`, reusing `Montserrat-ExtraBold.ttf` and `LayoutValidationError`. |
| `studio/src/agents/video-generation/` (`long-render.ts`, `long-form.ts`) & `system-prompts.ts` | Confirmed | Wired staged RGBA PNG `overlay=...:enable='between(t,...)'` inside the video filtergraph only, preserving exact `allocateFrames` counts and `signal` abort propagation. |
| `studio/src/packaging/` (`hypotheses.ts`, `build.ts`) | Confirmed | Wired `selectDiversePackagingHypotheses` and `assessOpeningPromiseAlignment` into `build.ts` to enforce curiosity-device diversity and surface opening mismatch warnings at Gate 2. |

## What Was Done

1. **Progressive Word-Synced Card Layers (`editorial-cards/animate.ts`, `long-render.ts`, `long-form.ts`)**:
   - Implemented `resolveCardLayerTimings`, `renderAnimatedCardLayers` (delegating to `renderEditorialCard` so animated stages reuse Task 10's exact font/wrapping/`>= 8px` at 360px layout, while `place-date-lower-third` stays composited via `compositeCardOverlay`), and `buildTimedOverlayFilter`, verified by real FFmpeg rendering of a 4-node progressive `timeline` at `120` exact frames (`30 fps`) with verified frame-to-frame pixel progression. Shorts retain single-plate editorial card rendering (`video-generation/index.ts`).
2. **Offline Geo / Route Map Cards (`editorial-cards/map-render.ts`, `types.ts`, `layout.ts`, `render.ts`)**:
   - Added `'map-route'` schema and layout validation (`validateMapWaypoints` rejecting invalid lat/lon or empty labels) plus bundled offline landmass polygons and deterministic `@napi-rs/canvas` rendering.
3. **Packaging Hypotheses & Opening Alignment (`packaging/hypotheses.ts`, `packaging/build.ts`)**:
   - Wired `selectDiversePackagingHypotheses` and `assessOpeningPromiseAlignment` into `build.ts` and updated `prompt-goldens.json`.

## Same-Cause Sweep & Channel-Literal Grep Proof

- Verified `shorts-command.test.ts`, `motion-and-map.test.ts`, `packaging/build.test.ts`, and `prompt-goldens.test.ts` pass with `0` channel-specific literals in PR 3 code.

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Tests: Passing
- Ready for Integration: Yes
