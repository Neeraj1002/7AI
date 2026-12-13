# Path B Phase 2 Task 2: Clause-Aligned Visual Director, Continuity Memory & Hybrid Asset Router (Veo/Kling + Stills + Cards)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md` and `docs/NORTH_STAR.md`.** This file states only Phase 2 Task 2's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.

**Objective**: Eliminate "AI slideshow" pacing and visual stagnation by: (1) replacing uniform word-count slicing (`chapterSceneSlots`) and modulo-5 framing (`framing.ts`) with a reasoning-enabled **Visual Director** (`visual-director`) that aligns shots to semantic spoken clauses and maintains a rolling `ContinuityBible`, (2) implementing the `fal.ai` provider adapter inside `studio/src/ai-video/client.ts` (Kling 2.6/3.0 Pro & Google Veo 3.1 Fast/Lite), and (3) building a cost-aware **Asset Router** that allocates ~15–25% of shots to generative video clips (hero hooks & physical mechanisms) alongside diagrams (`ai-still`), Remotion data/map cards (`editorial-card`), and Pexels/Pixabay B-roll (`stock-clip`).
**Duration**: 5 to 6 days (backend engineer; AI planning schemas, async video polling + SHA-256 caching, and unit/live integration tests).
**Depends On**: `P1-T2` (`ProductionBible`, `ai-video/` contracts, adaptive reasoning), Founder Actions `N2` (`FAL_KEY`) & `N5` (`PEXELS_API_KEY` or Pixabay).
**Owning Component**: Visual Director (`studio/src/agents/visual-director/`), AI Video Client (`studio/src/ai-video/client.ts`), Asset Router (`studio/src/agents/asset-router/`), Stock Footage (`studio/src/stock-footage/`).
**Success Criteria**:
1. `VisualDirector` decomposes sanctioned script chapters into variable-length **semantic clause beats** (`clauseText`, `spokenAnchor`, `visualStrategy`, `cameraIntent`, `transitionOut`, `continuityRefs`) — zero `Math.floor(i * words / count)` slicing and zero `sceneIndex % 5` camera assignments.
2. When planning multi-chapter scripts, `VisualDirector` carries a rolling `ContinuityBible` (color palette, recurring site/object orientation, scale rules) across all batches so minute 3/8 matches minute 1.
3. `studio/src/ai-video/client.ts` executes async submit/poll/download via `fal.ai` (`Kling 2.6/3.0 Pro` silent at `$0.07/s`, `Veo 3.1 Lite/Fast` silent at `$0.05–$0.10/s`) with `SHA-256` disk caching, exponential backoff, and strict `maxGenerativeVideoSeconds` + `maxRunCostUsd` enforcement.
4. `AssetRouter` resolves every beat to a concrete local asset path (`mp4`, `png`, or typed `EditorialCardSpec`), falling back deterministically (`stock-clip -> ai-still`, `ai-video -> ai-still` on moderation/quota errors) and recording exact spend per beat.

---

## Task Requirement

### Context (Existing Behaviour)
1. **Metronomic slicing & modulo camera math:** `plan-long.ts` locks `LONG_DEFAULT_SECONDS_PER_STILL = 5` (`120` stills for `600s`), splits chapters proportionally by word count (`allocateStillsToChapters`), slices words uniformly (`chapterSceneSlots` lines 226–233), plans in memoryless 12-scene batches (`LONG_SCENES_PER_BATCH = 12`), and assigns Ken Burns moves via `ORDINARY_CYCLE[sceneIndex % 5]` (`framing.ts:44-67`).
2. **Broken whisper sync:** `pacing.ts` (`applyPacingToTimedScenes`) discards intra-chapter Whisper timestamps on every run because scene `0:0` is `'hook-fast'`.
3. **Zero generative video:** `VISUAL_KINDS` (`plan.ts:64`) only allows `ai-still`, `stock-clip`, `editorial-card`.
4. **Sequential image throttling & dark card clash:** `ai-visuals/client.ts` handles 429s cleanly, and `NORTH_STAR.md` uses warm-ivory schematic illustrations, while `DEFAULT_CARD_PALETTE` defaults to dark `#0E1117`.

### Required Behaviour & Acceptance Criteria
- [ ] `studio/src/agents/visual-director/index.ts` accepts `ProductionBible` (`script`, `storyArchitecture`, `channelProfile`, `channelMemory`) and emits `VisualPlan`:
  - Splits chapters along **spoken clause/sentence boundaries** (e.g., `2s` fast punch for hook paradoxes, `6–10s` for complex physical mechanisms or `stat-chart`/`map-route` explanations) so shots match real speech phrasing rather than fixed 5s buckets.
  - Emits explicit `cameraIntent` (`push-in`, `pull-out`, `pan-to-focal`, `static-diagram`, `none` for generative video) and `transitionOut` (`cut`, `cross-dissolve`, `dip-to-black`) reasoned by the model rather than modulo math.
  - Maintains and updates `ContinuityBible` across chapters/batches (recurring visual entities, elevation orientation, warm-ivory/slate diagram tokens from `channelProfile.visual.stylePrompt`).
  - Assigns `visualStrategy`: `'generative-video' | 'editorial-card' | 'ai-still' | 'stock-clip'` using explicit routing heuristics + AI judgment (reserving `generative-video` for hook + dynamic physical movement/water/terrain beats, capped by `maxGenerativeVideoSeconds`).
- [ ] `studio/src/ai-video/client.ts` implements `fal.ai` queue client (`@fal-ai/client` or clean `fetch` inside `client.ts` only — single-boundary rule) supporting `text-to-video` and `image-to-video` (animating a diagram/keyframe into motion!) with `audio: false` (silent clips to avoid wasted 2× audio billing), SHA-256 disk caching, and timeout/429 normalization to `TransientStageError` / `NonTransientStageError`.
- [ ] `studio/src/agents/asset-router/index.ts` orchestrates asset generation across all beats:
  - Enforces pre-dispatch budget check (`maxGenerativeVideoSeconds`, `maxRunCostUsd`).
  - Dispatches `ai-video` clips (parallel bounded concurrency `<= 3`), `ai-visuals` (`gpt-image-2.5-flare-2026-09-08`, honoring `focalBox` + continuity references), and `stock-footage` (`Pexels`, plus optional `Pixabay` fallback if `PEXELS_API_KEY` is absent).
  - Pre-validates `stock-clip` keyframes/thumbnails before accepting them into the manifest (avoiding irrelevant/watermarked stock filler).
  - Handles partial failures gracefully (`generative-video` or `stock-clip` failure degrades cleanly to `ai-still` if budget permits, logging downgrade reason in `qaReports`).
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

**No schema changes.**  
`VisualPlan` and `ShotAssetManifest[]` persist in `ProductionBible` JSON (`P1-T2`), and binary clips/stills cache under `studio/data/ai-video-cache/` and `studio/data/ai-visuals-cache/`.

---

## Business Logic / State Transition

### What this task implements
Converts `ProductionBible.script` + `storyArchitecture` into a complete, cost-accounted `VisualPlan` and `ShotAssetManifest[]` ready for Remotion rendering (`P2-T4`) or surgical shot repair (`P3-T2`).

### Preconditions
- `P1-T2` (`ProductionBible`, `ai-video/` boundary types).
- `ProductionBible.script.status === 'approved'` (enforced invariant: zero paid media dispatch on unapproved scripts).

### Postconditions
- Every beat in `bible.visualPlan.beats` has a matching resolved entry in `bible.renderedAssets.shotAssets` (`assetPath` on disk + `costUsd` + `sourceKind`), plus SHA-256 cache entries so retries/repairs never re-bill unchanged shots.

### Failure Modes & Handling
- **Generative video queue timeout / 5xx:** Retry transient polling; after `MAX_VIDEO_CLIP_ATTEMPTS = 2`, fall back to `ai-still` (if non-blocking) or raise `TransientStageError` if hook shot fails and budget allows retry.
- **Content moderation rejection:** Re-prompt once sanitizing phrasing, else fall back to `ai-still` diagram.
- **Generative video budget exhausted mid-run:** Downgrade remaining lower-priority `generative-video` beats deterministically to `ai-still` while protecting the opening hook clip.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/agents/video-generation/plan-long.ts`, `plan.ts`, `pacing.ts`, `framing.ts`.
2. `studio/src/ai-visuals/client.ts`, `cache.ts`, `sizes.ts`.
3. `studio/src/stock-footage/client.ts` and `studio/src/editorial-cards/types.ts` (`EditorialCardSpecSchema`).

### Files to Create
- `studio/src/agents/visual-director/index.ts`, `schema.ts`, `visual-director.test.ts` — Semantic beat planner + `ContinuityBible`.
- `studio/src/ai-video/client.ts`, `cache.ts`, `client.test.ts` — `fal.ai` Veo/Kling async client + SHA-256 disk cache.
- `studio/src/agents/asset-router/index.ts`, `asset-router.test.ts` — Budget-gated hybrid asset orchestrator.

### Files to Modify
- `studio/src/stock-footage/client.ts` *(optional extension)* — Add Pixabay fallback adapter if `PEXELS_API_KEY` is unset and `PIXABAY_API_KEY` is set.
- `studio/src/prompts/system-prompts.ts` — Add Layer 2 prompt for `VisualDirector` (honoring `PROMPT_LAYERS.md` without channel literals).
- `studio/scripts/benchmark-explainer.ts` — Wire `VisualDirector` + `AssetRouter` into Path B execution.

### Non-Goals
- Do **not** modify legacy `plan-long.ts`, `long-form.ts`, `pacing.ts`, or `framing.ts` (keep frozen for legacy CI until Phase 4).
- Do **not** generate audio inside Veo/Kling clips (`audio: false` always—`P2-T3` owns audio).

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/agents/visual-director/ src/ai-video/ src/agents/asset-router/ src/stock-footage/
```

### Expected Results
- Unit tests verify: (a) `VisualDirector` cuts match spoken sentences/clauses with zero modulo-5 camera cycles, (b) `ContinuityBible` propagates recurring object/style descriptors across batches, (c) `AssetRouter` caps `generative-video` seconds (`<= maxGenerativeVideoSeconds`), hits SHA-256 cache on duplicate calls (`$0`), and downgrades cleanly on simulated `fal.ai` / `Pexels` failure.
- Optional live smoke test (`--live` capped at `$0.50`): generate 1 `4s–5s` silent Kling / Veo 3.1 clip from an `ai-still` diagram (`image-to-video`) and verify valid MP4 output.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P1-T2`, `N2`, `N5` (compatible with `P2-T1` `StoryArchitecture` fixture/output).
- **Deliverables:** `visual-director/`, `ai-video/client.ts`, `asset-router/`, unit tests.

### Links & References
- [`docs/decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md`](../../../decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md)
- [`docs/execution/path-b/EXTERNAL_SERVICES_PROCUREMENT.md`](../EXTERNAL_SERVICES_PROCUREMENT.md)
