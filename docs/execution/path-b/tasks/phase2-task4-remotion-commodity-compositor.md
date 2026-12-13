# Path B Phase 2 Task 4: Remotion Commodity Compositor (`16:9` Explainer Templates & Audio Mix)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md` and `docs/NORTH_STAR.md`.** This file states only Phase 2 Task 4's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.
**Status**: **Implemented** (shipped early as `B1-2` in PR `#211` on `PATH_B_P1_T2_BE` under `studio/src/remotion/` instead of `studio/src/compositor/` — see [`reports/phase1-task2.md`](../reports/phase1-task2.md)).

**Objective**: Replace brittle custom FFmpeg filter-graph assembly (`long-render.ts`, `xfade.ts`, `framing.ts`) and manual `@napi-rs/canvas` graphics (`editorial-cards/render.ts`, `map-render.ts`) for the new Path B pipeline by implementing a declarative **Remotion `16:9` Explainer Compositor** (`studio/src/compositor/`) that renders generative video clips, focal-aware animated stills, warm-ivory data/map/comparison React templates, word-synced reveals, transitions, captions/SRT, and `-14 LUFS` mixed audio behind a single `composeExplainerVideo()` contract.
**Duration**: 4 to 5 days (frontend/video engineer; Remotion composition + React motion templates + headless render + Linux/Windows smoke test).
**Depends On**: `P1-T2` (`ProductionBible` & `RenderTimeline` contracts). Parallelizable with `P2-T1`, `P2-T2`, and `P2-T3` via fixture `RenderTimeline` JSON!
**Owning Component**: Commodity Compositor (`studio/src/compositor/`).
**Success Criteria**:
1. `composeExplainerVideo(timeline, outputPath)` renders a broadcast-clean `1920x1080`, `30fps`, `yuv420p` MP4 + synchronized `.srt` file from any `RenderTimeline` JSON fixture (handling `generative-video`, `ai-still`, `stock-clip`, and `editorial-card` beats seamlessly).
2. React/Remotion card templates (`ChapterSlate`, `StatChart`, `SplitCompare`, `Timeline`, `QuoteHighlight`, `MapRoute` using real zoomed vector map geometry) honor channel palette overrides (warm ivory/slate in `NORTH_STAR.md`) and dynamically adapt layout/dwell to word timestamps with zero `LayoutValidationError` crashes.
3. Final audio mix combines `-16 LUFS` narration + chapter-varying music beds (ducked dynamically during speech) + event-synced SFX cues, mastered to `-14 ±1.5 LUFS` / `<= -1.0 dBTP` with zero `>0.5s` audio packet holes (`probeAudioTimeline` verified).
4. Works cleanly on local dev (Windows) and CI Linux (`ubuntu-latest`) under Remotion's **$0 Free License** (<=3 employees).

---

## Task Requirement

### Context (Existing Behaviour)
1. Legacy `long-render.ts` builds deeply nested FFmpeg `zoompan`, `xfade` (batched in groups of `8`, forcing an arbitrary hard cut every 8th scene), and `overlay` filtergraphs, and suffered version-specific FFmpeg 8.0.1 single-graph audio-drop bugs (`docs/STATUS.md`).
2. `editorial-cards/map-render.ts` draws 6 ultra-coarse global polygons on an un-zoomed world map; `editorial-cards/types.ts` defaults to dark `#0E1117` slate-black (`DEFAULT_CARD_PALETTE`), clashing visually with warm-ivory schematic diagrams; and PR `#204`'s card-dwell protection was never ported to `long-form.ts`.
3. `long-form.ts` skips `probeAudioTimeline` (`index.ts:1666`), and `applyPacingToTimedScenes` (`pacing.ts:160-204`) overwrites Whisper alignment.

### Required Behaviour & Acceptance Criteria
- [ ] New self-contained compositor package/module under `studio/src/compositor/` (`package.json` adds `remotion`, `@remotion/renderer`, `@remotion/cli`, `@remotion/media-utils`, `react` in `studio/` — or clean sibling folder wired to `studio/` if dependency isolation is cleaner, preserving `RESTRUCTURE_STUDIO_SELF_CONTAINED.md`).
- [ ] Exposes single clean boundary (`studio/src/compositor/index.ts`):
  - `compileRenderTimeline(bible: ProductionBible): RenderTimeline` — converts `VisualPlan` + `ShotAssetManifest[]` + `WordTimestamp[]` + `AudioDirector` outputs into frame-accurate `RenderTimeline` (`fps: 30`, `1920x1080`, zero Whisper timing erasure).
  - `composeExplainerVideo(timeline: RenderTimeline, outDir: string): Promise<ComposeResult>` — bundles & renders via `@remotion/renderer` (with separate audio mastering / `loudnorm` post-check so audio holes never recur).
- [ ] Implements clean React Explainer visual primitives driven by `ChannelProfileData.visual.cardPalette` (defaulting cleanly to light/dark adaptive tokens, supporting warm ivory/slate):
  - `VideoClipShot` (seamless trim/loop/scale for `generative-video` & `stock-clip` with no jarring last-frame freeze).
  - `DiagramStillShot` (smooth subpixel CSS/React transform pan/zoom honoring `focalBox` so subjects never crop).
  - `EditorialMotionTemplates`: `ChapterSlate`, `StatChart` (animated bars + callout), `SplitCompare`, `Timeline`, `QuoteHighlight`, `MapRoute` (auto-zoomed bounding box around waypoints using clean vector GeoJSON/TopoJSON Natural Earth data!).
  - Smooth transitions (`crossfade`, `dip-to-black`, `cut`) across *every* beat/chapter without the 8-scene FFmpeg batch limitation.
- [ ] Emits valid YouTube `.srt` subtitles from `WordTimestamp[]` and passes `probeAudioTimeline` (`0` gaps `> 0.5s`) + `ebur128` (`-14 ±1.5 LUFS`, `<= -1.0 dBTP`).
- [ ] No channel-specific literal added to code (`STATUS` rule 4).

---

## Schema Impact

**No schema changes.**  
`RenderTimeline` is derived deterministically from `ProductionBible` (`P1-T2`).

---

## Business Logic / State Transition

### What this task implements
Stateless, deterministic rendering engine (`ProductionBible -> MP4 + SRT`). Contains zero LLM calls and zero creative decision-making.

### Preconditions
- `P1-T2` (`ProductionBible`, `ShotAssetManifest`, `WordTimestamp` contracts).
- Chromium / FFmpeg available (Remotion auto-downloads headless shell or uses `FFMPEG_PATH`).

### Postconditions
- Produces verified `output.mp4` + `subtitles.srt` + `render-metrics.json` (duration, frame count, LUFS, true peak, render wall time).

### Failure Modes & Handling
- **Missing local shot asset (`ENOENT`):** Validate all `ShotAssetManifest` paths *before* launching Chromium render; fail fast with exact missing `beatId` so `AssetRouter` or `LoopController` can regenerate it.
- **Chromium OOM / concurrency crash on large `180s`/`600s` renders:** Make `REMOTION_CONCURRENCY` configurable via `env.ts` (default `2`–`4` safe for 4–8 GB VPS), and never re-bill AI APIs when re-running `composeExplainerVideo`.
- **Card overflow / text clipping:** React flexbox/responsive sizing + pre-render `compactCardForDwell` check guarantees cards fit cleanly inside `1920x1080` safe zones without crashing mid-render.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/package.json` & `.github/workflows/deploy.yml` (Node 24, Ubuntu CI deps, TypeScript config).
2. `studio/src/editorial-cards/types.ts`, `layout.ts`, `map-render.ts` (to ensure 100% schema compatibility with existing `EditorialCardSpec` types).
3. `studio/src/agents/video-generation/audio-mix.ts`, `subtitles-srt.ts`, `quality-spec.ts` (`probeAudioTimeline`, LUFS targets).

### Files to Create
- `studio/src/compositor/types.ts` — `RenderTimeline`, `ComposeResult`.
- `studio/src/compositor/compile-timeline.ts` & `compile-timeline.test.ts` — Maps `ProductionBible` + `WordTimestamp[]` to exact frame timeline.
- `studio/src/compositor/remotion/` (`Root.tsx`, `ExplainerComposition.tsx`, `components/` for Video, Still, Transitions, and the 6+ Editorial/Map React templates).
- `studio/src/compositor/render.ts` & `index.ts` — `@remotion/renderer` driver + separate two-graph/two-pass `-14 LUFS` audio master + `probeAudioTimeline` check.

### Files to Modify
- `studio/package.json` & `studio/tsconfig.json` — Add `remotion`, `@remotion/renderer`, `react`, `react-dom` (verify JSX `react-jsx` compiles cleanly alongside existing Fastify/Prisma backend!).
- `studio/scripts/benchmark-explainer.ts` — Wire `--renderer remotion` path.

### Non-Goals
- Do **not** configure AWS Remotion Lambda yet (render locally / single VPS first per `ADR-001` & Part 7).
- Do **not** delete or refactor legacy `studio/src/editorial-cards/` or `long-render.ts` in this task (kept untouched for legacy tests until `P4-T1`).

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/compositor/
```

### Expected Results
- `compile-timeline.test.ts` proves frame durations equal exact `WordTimestamp` clause bounds and transition overlaps preserve total audio duration (`±1 frame`).
- Offline integration render test builds a `15s` fixture MP4 via Remotion (with dummy clip, diagram PNG, zoomed `MapRoute`, `StatChart`, and voice+bed audio) and verifies `ffprobe` (`1920x1080`, `30fps`), `ebur128` (`-14 ±1.5 LUFS`), and `probeAudioTimeline` (`0` holes `> 0.5s`).
- Existing `studio` CI suite stays 100% green alongside JSX/Remotion additions.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P1-T2` (`ProductionBible` types). Runs cleanly in parallel with `P2-T1`, `P2-T2`, `P2-T3`.
- **Deliverables:** `studio/src/compositor/` Remotion templates & render engine, wired into `benchmark-explainer.ts`.
- **Unblocks:** `P3-T1` (Multimodal Critic reviewing Remotion MP4s) and `P3-T2`.

### Links & References
- [`docs/decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md`](../../../decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md)
- [`docs/NORTH_STAR.md`](../../../NORTH_STAR.md)
- [Remotion License](https://www.remotion.dev/docs/license)
