# ADR-001: Path B Headless R&D Loop & Remotion Commodity Compositor

**Date:** 2026-12-11  
**Status:** Decided (implements founder Path B pivot recorded in `AGENTS.md` and `docs/NORTH_STAR.md`)  
**Supersedes / Scopes:** Defers further custom FFmpeg/Canvas feature investment in `studio/src/agents/video-generation/xfade.ts`, `pacing.ts`, `framing.ts`, and `studio/src/editorial-cards/map-render.ts` for the new Path B pipeline.  
**Related:** `docs/decisions/RESTRUCTURE_STUDIO_SELF_CONTAINED.md`, `docs/execution/path-b/MASTER_IMPLEMENTATION_PLAN.md`

---

## 1. Problem

7AI currently mixes creative R&D with production SaaS orchestration and low-level video rendering plumbing:
1. `studio/src/run-pipeline/state-machine.ts` (2,843 lines) couples every creative experiment to Postgres stage rows, spend reservations, R2 uploads, and Gate 1 / Gate 2 human pauses.
2. Video rendering relies on custom FFmpeg filter-graph string generation (`long-render.ts`, `xfade.ts`, `framing.ts`, `audio-mix.ts`) and custom `@napi-rs/canvas` polygon/chart drawing (`editorial-cards/render.ts`, `map-render.ts`). That creates brittle OS/FFmpeg-version coupling (e.g., FFmpeg 8.0.1 single-graph audio drops documented in `docs/STATUS.md`), arbitrary batch cut artifacts (`MAX_XFADE_BATCH_SIZE = 8`), and slow debugging.
3. Testing creative changes at `600s` (~120 stills) takes 15–25+ minutes per run, slowing Creative Director iteration by 3–4× compared to `180s` Explainer cuts.

---

## 2. Alternatives Considered

1. **Alternative A — Incremental Salvage inside `state-machine.ts` + Custom FFmpeg/Canvas:** Patch `pacing.ts`, port `#204` card dwell to `long-form.ts`, hand-code higher-resolution map polygons in `map-render.ts`, and keep testing at `600s` through `app/`.
   - *Rejected because:* It consumes ~50% of engineering time on rendering/orchestration plumbing before proving that 7AI's creative brain can produce a watchable Explainer video.
2. **Alternative B — Cloud SaaS Rendering API (Shotstack / Creatomate):** Outsource rendering completely to a hosted JSON-to-MP4 SaaS.
   - *Rejected for now because:* Adds per-minute SaaS render billing and external vendor lock-in for custom interactive/explanatory diagrams, whereas Remotion runs deterministically in TypeScript/React on our existing host/VPS at $0 licensing cost for teams of ≤3 people.
3. **Alternative C (Selected) — Headless CLI Loop (`180s` → `600s`) + Remotion Commodity Compositor:** Decouple creative R&D behind a standalone `studio/scripts/benchmark-explainer.ts` harness, migrate final composition to a React/Remotion package/module under `studio/`, and re-integrate into `studio/src/run-pipeline/` only after `3/3` Explainer benchmarks pass the human Watch Scorecard.

---

## 3. Selected Architecture & Rules

1. **Headless-First Execution (Phases 1–3):**
   - `benchmark-explainer.ts` runs `Research → Story Architect ↔ Script Critic → Visual Director → Asset Router → Voice/Audio → Remotion Render → Multimodal Critic` directly against `ProductionBible` artifacts stored under `studio/data/benchmarks/<runId>/`.
   - Zero dependency on `state-machine.ts`, `Gate 1` / `Gate 2` waits, or Expo `app/` screens during quality tuning.
2. **Length Progression:**
   - Prove the creative loop at **`180s` (3 minutes)** across `B1`–`B3` first, then scale to **`600s` (8–10 minutes)** in Phase 4 (`Task 4.1`).
3. **Remotion Compositor Boundary (`studio/src/compositor/`):**
   - Exposes one clean contract: `composeExplainerVideo(timeline: RenderTimeline, outputPath: string): Promise<ComposeResult>`.
   - Owns video/still sequencing, camera motion, data/map/timeline/comparison React templates, transitions, burned or `.srt` captions, and audio mixing via Remotion's bundled FFmpeg/Chromium renderer.
   - `studio/src/agents/video-generation/` legacy FFmpeg renderers remain untouched (frozen) so existing `studio` CI tests stay green until Phase 4 cutover.

---

## 4. Impact, Compatibility & Evolution

- **Impact on Existing Code:** Zero breaking changes to `state-machine.ts`, `app/`, or existing `studio` CI during Phases 1–3. Legacy `studio` tests remain passing.
- **Migration / Compatibility:** In Phase 4 (`Task 4.1`), `runVideoGenerationStage` switches Explainer runs from `generateLongVideo()` to `composeExplainerVideo()`, keeping `PipelineStage.output` artifact keys (`r2DraftKey`, `r2SubtitlesKey`, `previewPath`) compatible.
- **Remotion Licensing Note:** Free for individuals and companies with ≤3 employees (`remotion.dev/license`); if 7AI scales past 3 employees or runs automated multi-tenant cloud rendering, Remotion for Automators ($100/mo min + $0.01/render) applies cleanly at the `compositor/` boundary.
- **Future Extension Points:** Adding new Explainer visual templates (e.g., cross-section schematic animations, animated flowcharts) requires only adding a typed React component in `studio/src/compositor/` and registering it in the Visual Director schema.
