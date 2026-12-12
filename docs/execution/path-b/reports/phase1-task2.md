# Path B Phase 1 Task 2: Remotion Commodity Render Spike

**Date**: 2026-12-12
**Status**: Complete (pending PR review & merge)
**Branch / worktree / PR**: `PATH_B_P1_T2_BE` / `D:\Study Material\7AI\.claude\worktrees\PATH_B_P1_T2_BE` / Draft PR opened after push (branched from `origin/PATH_B_P1_T1_BE` merged with `origin/main` because PR `#208` is still open)
**Task doc**: Prompt-specified Path B Phase 1 Task B1-2 (no separate task file on disk)
**Files Created**: 12 (`studio/src/remotion/` [11 files], `docs/execution/path-b/reports/phase1-task2.md`)
**Files Modified**: 8 (`studio/package.json`, `studio/package-lock.json`, `studio/tsconfig.json`, `studio/tsconfig.build.json`, `studio/eslint.config.js`, `studio/src/agents/video-generation/long-form.ts`, `studio/scripts/benchmark-explainer.ts`, `docs/ROADMAP_TASKS.md`)
**Tests**: Passing (`npm run typecheck`, `npm run lint`, `npm run build`, `vitest`, CLI `tsc --noEmit`, `--stub --renderer remotion`, `--render-only` zero-LLM `B1` replay, `ffprobe`, and visual frame inspection)

---

## What Was Done

1. **Installed & Configured Remotion (`4.0.549`) in `studio/`:**
   - Added exact-pinned `remotion@4.0.549`, `@remotion/renderer@4.0.549`, `@remotion/bundler@4.0.549`, `@remotion/cli@4.0.549`, `@remotion/transitions@4.0.549`, `react@19.3.1`, `react-dom@19.3.1`, and dev types `@types/react`, `@types/react-dom` to `studio/package.json`.
   - Updated `studio/tsconfig.json`, `studio/tsconfig.build.json`, and `studio/eslint.config.js` to support `.tsx` files cleanly alongside existing `.ts` code.
   - Ensured Chrome Headless Shell (`158.0.8127.2`) via `npx remotion browser ensure`.

2. **Built Self-Contained Remotion Composition (`studio/src/remotion/`):**
   - **Adapter Boundary (`render.ts` -> `renderExplainerWithRemotion`):** Serves local scene stills/clips, audio tracks, and fonts via an ephemeral `127.0.0.1` HTTP server with HTTP `Range` (`206`) support, bundles `entry.ts` via `@remotion/bundler`, renders `1920x1080`, `30fps`, `h264` (`yuv420p`, `bt709`, `crf 20`, `fast`) via `@remotion/renderer`, and applies a `-c:v copy` two-pass EBU R128 `loudnorm` pass (`-14 LUFS`, `-1.5 dBTP`, `48 kHz` AAC stereo, `+faststart`).
   - **Scene & Motion Layers (`SceneLayer.tsx`, `math.ts`):**
     - `ai-still` layers use `computeFocalFramingTransform` driven by `focalBoxes` with linear-cosine blended easing and edge-safe translation clamping (`±(scale - 1) / 2`).
     - `stock-clip` / `video-clip` layers render via `<OffthreadVideo>` with `<Loop>` fallback when a clip is shorter than its scene, ready for `B2-3` generative video clips.
     - Clean cross-dissolve and `dip-to-black` chapter transitions without drifting scene frame starts off the narration timeline.
   - **Unified Editorial Cards (`EditorialCards.tsx`):**
     - Implemented all 8 `EditorialCardSpec` variants (`chapter-slate`, `place-date-lower-third`, `quote-highlight`, `prompt-output`, `timeline`, `map-route`, `stat-chart`, `split-compare`) in React/SVG using `EXPLAINER_IVORY_PALETTE` (`#F6F2E9` warm-ivory canvas, `#ECE5D6` surface, `#1E293B` slate text, `#1D4ED8` cobalt accent, `#C7BFA9` border) in both `standalone` and translucent frosted `over-still` modes.
     - **`map-route` auto-zoom (`computeMapViewport`, `layoutMapLabels`):** Computes aspect-ratio-corrected regional bounding boxes around `waypoints` (`cos(lat)` scaling, minimum regional span, padding, graticule lines, north compass, and km scale bar) and places numbered label pills with leader lines and collision avoidance.
     - **Overflow-safe typography (`fitFontSize`):** Wraps and scales titles, subtitles, and labels cleanly without calling `compactCardForDwell` (eliminating `"Sinking rate vs."` mid-phrase truncation).
   - **Captions & Multi-Track Audio (`CaptionsLayer.tsx`, `ExplainerVideo.tsx`):**
     - Optional burnt-in captions layer synchronized to SRT frame ranges.
     - Multi-track `<Audio>` combining narration, speech-ducked background bed stem (`computeBedVolumeAtFrame` using `buildSpeechWindows` + `silenceWindows` + tail fade), and frame-aligned SFX cues.

3. **Wired Stage 5 & Zero-API-Spend Headless Replay:**
   - Added optional `renderer?: 'ffmpeg' | 'remotion'` (default `'ffmpeg'`) and `burnCaptions?: boolean` to `LongVideoParams` in `studio/src/agents/video-generation/long-form.ts` while leaving legacy `state-machine.ts`, `long-render.ts`, `xfade.ts`, `pacing.ts`, and `map-render.ts` untouched.
   - Added `--renderer ffmpeg | remotion`, `--render-only`, and `--burn-captions` to `studio/scripts/benchmark-explainer.ts`: `--render-only --manifest <path>` re-renders saved narration, stills, stock clips, and un-compacted `checkpoint.plan` editorial cards at `$0.00` API spend, and runs `runDeterministicChecks` + `runTechnicalEvidenceChecks` at `$0.00`.

---

## Files Created/Modified

- **Created:**
  - `studio/src/remotion/types.ts`
  - `studio/src/remotion/math.ts`
  - `studio/src/remotion/math.test.ts`
  - `studio/src/remotion/components/EditorialCards.tsx`
  - `studio/src/remotion/components/SceneLayer.tsx`
  - `studio/src/remotion/components/CaptionsLayer.tsx`
  - `studio/src/remotion/ExplainerVideo.tsx`
  - `studio/src/remotion/Root.tsx`
  - `studio/src/remotion/entry.ts`
  - `studio/src/remotion/render.ts`
  - `studio/src/remotion/index.ts`
  - `docs/execution/path-b/reports/phase1-task2.md`
- **Modified:**
  - `studio/package.json` & `studio/package-lock.json`
  - `studio/tsconfig.json` & `studio/tsconfig.build.json`
  - `studio/eslint.config.js`
  - `studio/src/agents/video-generation/long-form.ts`
  - `studio/scripts/benchmark-explainer.ts`
  - `docs/ROADMAP_TASKS.md`

---

## Real-Asset Zero-LLM Replay & Wall-Clock Benchmark (`B1`)

- **Source Baseline (`Run 1` FFmpeg):** `D:\Study Material\7AI\.claude\worktrees\PATH_B_P1_T1_BE\studio\data\benchmarks\B1\2026-12-11_08-33-32\output.mp4` (`166.8s`, 5,001 frames)
  - Run 1 FFmpeg render wall-clock (`renderChapterSegments` + `joinAndMux`): **~562s (`9.4 min`)** (`14:17:09` to `14:26:31`; `~600s` / `10.0 min` including `mixLongAudio` + PNG card rendering).
- **Remotion Replay (`$0.00` extra API spend):** `D:\Study Material\7AI\.claude\worktrees\PATH_B_P1_T2_BE\studio\data\benchmarks\B1\2026-12-12_15-10-36\output.mp4` (`166.8s`, 5,001 frames, 36 scenes)
  - Remotion render wall-clock (`renderExplainerWithRemotion`): **780.2s (`13.0 min`)** (`renderDurationMs: 780210`, `video` stage `780528ms`, `video_review` deterministic checks `15041ms`).
  - `ffprobe` & `runDeterministicChecks` verdict: **`remotion_replay_pass`**, `1920x1080`, `30.00 fps` (`avgFps: 30`), `h264 High`, `yuv420p` (`bt709`), `aac LC 48000 Hz stereo 262 kbps`, `-14.0 LUFS`, `-1.5 dBTP`, **`0` soft warnings**.
  - **Visual frame verification (extracted PNGs inspected):**
    - `0:4` (`17.5s`, `stat-chart`): Warm-ivory card (`#F6F2E9`), non-colliding `centimeters` unit pill, clean bars (`40-50 cm`, `10+ m`).
    - `0:5` (`23.5s`, `map-route` `over-still`): Translucent warm-ivory card over the basin field illustration, auto-zoomed regional viewport (`19.69°N, 99.08°W`), zero overlapping waypoint labels, `50 km` scale bar.
    - `3:1` (`85.5s`, `map-route` `standalone`) & `5:3` (`148.0s`, 4-waypoint `map-route`): Cleanly separated non-overlapping labels (`1.`–`4.`), zero clipped edge graticule labels.
    - `3:2` (`92.0s`, `stat-chart` — the Run 1 `01:28` `"Sinking rate vs."` defect): Full un-clipped title `"Sinking rate vs. total drop"`, `"Fastest zones, peak local values"`, `"meters"` badge, `"Peak rate, low end (per year)"` (`0.2 m/yr`), `"Peak rate, high end (per year)"` (`0.5 m/yr`), `"Century-scale cumulative drop"` (`10+ m`).

---

## Test Results

All post-final-edit checks passed (`exit code 0`):

```text
> npm run typecheck   (tsc --noEmit) -> 0 errors
> npm run lint        (eslint .) -> 0 errors, 0 warnings
> npm run build       (tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json) -> 0 errors
> npx tsc --noEmit --target ES2022 --module CommonJS --moduleResolution node --esModuleInterop --strict --skipLibCheck --jsx react-jsx scripts/benchmark-explainer.ts -> 0 errors
> npx vitest run src/remotion/math.test.ts -> 1 file passed, 8 tests passed
> npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --stub --renderer remotion -> exit 0, $0.0000, verdict=stub_pass, 1920x1080, 30fps, -14 LUFS
> npx tsx scripts/benchmark-explainer.ts --render-only --manifest ".../B1/2026-12-11_08-33-32/checkpoint.json" -> exit 0, $0.0000, verdict=remotion_replay_pass, 1920x1080, 30fps, yuv420p, -14 LUFS, 0 soft warnings
```

### Channel-Literal Check (`STATUS` Rule 4 / Key Principle 11)

`Select-String` across `studio/src/**/*.{ts,tsx}` and `studio/scripts/*.ts` for `mexico|texcoco|netherlands|oosterschelde|maeslant|panama|lesseps|culebra|curb.?to.?creek|start.?to.?shelf` returned zero hits in any new or modified code (only the two pre-existing test files `presets.test.ts:60` and `preflight.test.ts:106`).

---

## Deviations from Spec

1. **`--stub` run before `bt709` colorSpace update:** The `--stub --renderer remotion` E2E run (`2026-12-12_14-44-51`, `stub_pass`, `$0.00`) ran prior to adding `colorSpace: 'bt709'` and the `--render-only` sequential ordering fix; the subsequent `B1` zero-LLM replay (`2026-12-12_15-10-36`, `remotion_replay_pass`, `$0.00`) verified the final `render.ts` (`yuv420p`, `bt709`, zero soft warnings) and `EditorialCards.tsx` code.
2. **`long-form.ts` optional hook:** Added optional `renderer?: 'ffmpeg' | 'remotion'` and `burnCaptions?: boolean` parameters to `LongVideoParams` in `studio/src/agents/video-generation/long-form.ts` (keeping default `'ffmpeg'` and all legacy FFmpeg modules untouched) so `--stub --renderer remotion` and Stage 5 share the exact `renderExplainerWithRemotion` adapter.

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Non-Goals Respected: `state-machine.ts`, `long-render.ts`, `xfade.ts`, `pacing.ts`, `map-render.ts`, `app/`, and `schema.prisma` untouched
- Tests: Passing (`typecheck`, `lint`, `build`, `vitest`, CLI `tsc`, `--stub --renderer remotion`, `--render-only` `B1` replay, `ffprobe`, frame visual checks)
- Ready for Integration: Yes
