# 7AI Path B: Master Implementation Plan (Intelligence-First Explainer Platform)

**Date:** 2026-12-11 *(Status synced 2026-12-13)*  
**Status:** Active Execution — See [`STATUS.md`](./STATUS.md) and [`docs/ROADMAP_TASKS.md`](../../ROADMAP_TASKS.md) for live `Implemented` / `Planned` progress  
**Governing Constraints:** [`AGENTS.md`](../../../AGENTS.md) · [`docs/NORTH_STAR.md`](../../NORTH_STAR.md) · [`docs/execution/templates/TASK_TEMPLATE.md`](../templates/TASK_TEMPLATE.md)

---

## 1. Product Direction & Scope Reconciliation

### Core Thesis
**Other services provide generation capabilities. 7AI provides generation intelligence.**  
7AI owns objective understanding, factual research/grounding, narrative architecture, visual/audio direction, asset routing, multimodal quality critique, surgical repair, and channel-specific learning—while treating image generation, video generation, voice synthesis, and rendering (Remotion) as replaceable commodities.

### Scope Lock & Prompt Contradiction Resolution
1. **Exclusive Category Lock (YouTube Explainer Content):** Per [`AGENTS.md`](../../../AGENTS.md), [`docs/NORTH_STAR.md`](../../NORTH_STAR.md), and Assignment Part 1, all four phases target **English YouTube Explainer content** (`explainer` preset, `chaptered-explainer` / Explainer format) exclusively. Any historical/documentary reference in older specs (`NIYT`, `Cold Open`) or boilerplate wording remains **frozen** and out of scope until Explainer quality wins.
2. **Existing Explainer Channel Configuration (Repo Truth vs. Unreachable Remote DB):**
   - Local Postgres (`127.0.0.1:5432`) was unreachable during this audit, and the preview VPS (`7aistudio.tech`) database could not be queried directly.
   - Inside the repository, Explainer configuration exists across:
     - [`docs/NORTH_STAR.md`](../../NORTH_STAR.md): Locked **Infrastructure & Systems Explainer** testbed (`explainer` preset, `hybrid` visual strategy, `cedar` voice, `calm` mood, `brief-only` fact policy, `generateThumbnails: false`, benchmarks `B1`/`B2`/`B3`).
     - [`docs/channel_bibles/CURB_TO_CREEK_CHANNEL_CONFIG.md`](../../channel_bibles/CURB_TO_CREEK_CHANNEL_CONFIG.md) & [`INFRASTRUCTURE_ENGINEERING_CONTENT_PLAN.md`](../../channel_bibles/INFRASTRUCTURE_ENGINEERING_CONTENT_PLAN.md): Complete Explainer `ChannelProfileData` JSON and 20 global infrastructure Explainer ideas.
     - [`studio/src/channel-direction/presets.ts`](../../../studio/src/channel-direction/presets.ts): `explainer` preset **v2** (updated in Sprint 8–10).
   - *Founder gap recorded in [`THINGS_REQUIRED_FROM_NEERAJ.md`](./THINGS_REQUIRED_FROM_NEERAJ.md):* Confirm whether a separate live Explainer `Channel` row already exists in the `7aistudio.tech` preview Postgres database and export its `ChannelProfileVersion.data` if it differs from `docs/NORTH_STAR.md`.

### Reconciling Earlier Audit Findings Against `HEAD` (`b8f54b7` / `34f6d4a`)
Our initial audit read an older local `main` (behind `origin/main` by Sprint 8–10 PRs `#199`–`#204`). Inspecting true `HEAD` resolved several critical facts so tasks do **not** duplicate shipped work:
1. **Already Shipped on `HEAD` (Do Not Rebuild):**
   - **Sprint 8 (`#201`):** `studio/src/intake/brief-sections.ts` (`partitionBriefText`), `studio/src/agents/script-generation/prose-lint.ts`, `studio/src/story-tests/run-script-check.ts` (Part B blind cold reader).
   - **Sprint 9 (`#202`):** 2D multi-layer motion cards (`editorial-cards/motion.ts`), `3x rgb24` Ken Burns (`framing.ts`), `xfade` dissolves (`xfade.ts`), `hybrid` `stockQuery`, `CardPaletteOverrideSchema`, tiered `medium` stills (`ai-visuals/sizes.ts`).
   - **Sprint 10 (`#203`):** Removed procedural pink-noise beds and whooshes (`audio-bed/manifest.ts`, `sfx-manifest.ts`), unified TTS pre-norm to `-16 LUFS` (`long-narration.ts`), moved SFX post-rebalance (`sfx-cues.ts`), added `frameExpectations` to `video-intelligence/index.ts`.
   - **URL Excerpt Fetcher (`Sprint 7 Task 3`):** `studio/src/content-evidence/fetcher.ts` (`fetchSourceExcerpt`) is already implemented and wired into `runIntakeStage` (`state-machine.ts:295-308`).
2. **Real Unresolved Issues Confirmed on `HEAD`:**
   - **Hard Deprecation Deadline (`2027-02-26`):** `studio/src/media/registry.ts:34` documents `whisper-1` shutdown on **2027-02-26**, and `gpt-4o-transcribe` lacks word-level timestamps in the installed SDK—making STT migration mandatory in Phase 2 (`P2-T3`).
   - **`LLM_REGISTRY` Still Single-Vendor & Reasoning Off:** All 19 purposes in `studio/src/llm/registry.ts` use `provider: 'anthropic'` with `reasoning: 'off'`, and `assertPurposeConfig()` rejects reasoning on `claude-sonnet-5-5`.
   - **Dead Script-Review Grounding & 1-Shot Loop:** `checkBrief` (`brief-checks.ts`) and `groundModelFindings` (`grounded-findings.ts`) have zero production callers; `runScriptGenerationStage` passes `fixNotes = undefined` (`state-machine.ts:376`) and builds a dummy 1-beat `storySpine` (`state-machine.ts:399-413`) never passed to `generateScript`.
   - **Mechanical Visual & Audio Limits:** `plan-long.ts` forces `120` stills (`5s/still`), slices via uniform word counts (`chapterSceneSlots`), cycles `sceneIndex % 5` (`framing.ts`), has **zero generative video**, loops **1 ~90s audio track 6–7×** (`audio-bed/manifest.ts` now has 1 track/mood), and `video-intelligence` sends `<= 12` static JPEGs to `claude-haiku-4-5` while ignoring `audioQa.passed`.
   - **`prepareVisualRepair` (`visual-repair.ts:240`) Rejects `hybrid` Long-Form:** Targeted repair explicitly throws unless `visualSource === 'ai-stills'`.

### Why Path B (Headless `180s` → `600s` + Remotion) Preserves the 4-Phase Structure
We keep the exact **4-phase strategic structure** (Phase 1 Stop Wrong Things → Phase 2 Right Foundation → Phase 3 Actual Intelligence → Phase 4 Differentiated Product) while adopting **Path B ("No Salvage")**:
- Instead of spending Phase 1 fixing FFmpeg filter-graph bugs (`pacing.ts`, `xfade.ts`, `map-render.ts`) inside the 2,843-line `state-machine.ts`, Phase 1 decouples creative R&D into a **headless CLI harness running `180s` (3-min) Explainer cuts** (`3–4×` faster/cheaper iteration), unlocks reasoning + `ProductionBible` contracts, and lets Phase 2 adopt **Remotion** as a commodity renderer + selective generative video. Phase 4 scales proven quality from `180s` → `600s` (8–10 min) and re-integrates into `studio/` and `app/`.

---

## 2. Task Template Interpretation (`TASK_TEMPLATE.md` Mapping)

All 10 engineering tasks live under `docs/execution/path-b/tasks/` and strictly follow [`docs/execution/templates/TASK_TEMPLATE.md`](../templates/TASK_TEMPLATE.md) alongside companion files [`SCHEMA.md`](./SCHEMA.md), [`BUSINESS_LOGIC.md`](./BUSINESS_LOGIC.md), and [`STATUS.md`](./STATUS.md). To satisfy every section of Assignment Part 6 (`A`–`K`) without inventing an incompatible format:
- **Header (`Objective`, `Duration`, `Depends On`, `Owning Component`, `Success Criteria`)** covers **A. Objective** and **K. Dependencies**.
- **`## Task Requirement` (`Context` + `Acceptance Criteria`)** covers **B. Existing Behaviour**, **C. Required Behaviour**, and **H. Acceptance Criteria** (retaining `STATUS` rule 4 no-channel-literal check + `PROMPT_LAYERS.md` layer check).
- **`## Schema Impact`** covers **F (Database Delta)** explicitly (or states `"No schema changes"` per template rule).
- **`## Business Logic / State Transition` (`What this task implements`, `Preconditions`, `Postconditions`, `Failure Modes & Handling`, `Reference`)** covers **D (Control Flow/State)** and **G. Failure Handling** (retry, partial failure, recovery, idempotency, cost, observability).
- **`## Implementation` (`R0`, `Files to Create/Modify`, `Architecture, Contracts & Interfaces`, `R1..Rn`, `Non-Goals`)** covers **D. Architecture & Design**, **E. Implementation Scope**, **F. Data/API Contracts**, and **J. Non-Goals**.
- **`## Testing`** covers **I. Testing** (unit, integration, contract, mocked, E2E, real-provider checks).
- **`## Additional Info`** covers **K. Deliverables** and **Links & References**.

*Note on Git Workflow in `TASK_TEMPLATE.md` during Planning:* Per Assignment Part 12, **zero code changes, zero migrations, zero installs, and zero implementation commits/branches** are performed during this planning assignment.

---

## 3. Target Architecture (12 Subsystems)

**Overall Pattern ([`ADR-004`](../../decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md)):** A **Hybrid Stateful Production DAG with Bounded Critique Loops**—NOT an autonomous multi-agent swarm, NOT microservices, NOT a vector DB. Deterministic TypeScript orchestrates focused reasoning stages around a single versioned **`ProductionBible`** JSON contract.

| # | Subsystem | Responsibility | Owns | Does Not Own | Inputs | Outputs | Contracts / Boundaries | Dependencies | Communication | Failure Handling | Evolution Boundary |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **Creative Direction & Config** | Resolve 8-layer prompt inputs & channel identity | `ChannelProfileDataSchema`, `DIRECTION_PRESETS`, `resolveChannelConfig` | Runtime story/shot choices | Channel profile, preset, brief, run options | `ResolvedChannelConfig` (`Direction` + voice/visual prefs) | `studio/src/channel-profile/`, `channel-direction/` | Postgres (`ChannelProfileVersion`) or JSON fixture | Read-only config injection | Strict Zod validation at write; safe neutral defaults | Add presets/fields without touching stage logic |
| 2 | **Research & Factual Grounding** | Turn brief + URLs into verified, cited facts | `fetcher.ts`, grounded search adapter, claim extraction | Narrative tone or script prose | `briefText`, `sources[]`, `factPolicy` | `ResearchDossier` (`verifiedFacts[]`, `excerpts[]`, `gaps[]`) | `studio/src/content-evidence/`, `llm/` (`research-grounding` purpose) | Gemini Google Search Grounding + SSRF `fetcher.ts` | Appends `bible.research` | `fetch-blocked` degrades cleanly to `citation-only`; missing critical facts fail fast pre-spend | Swap search backend behind `ResearchProvider` |
| 3 | **Story Architecture & Scriptwriting** | Design causal Explainer arc & write spoken prose | `StoryArchitect`, `ScriptWriter`, `prose-lint.ts` | Visual shot specs or rendering | `ResolvedChannelConfig`, `ResearchDossier`, `ChannelMemory` | `StoryArchitecture` + `ScriptDraft` (`chapters[]`) | `studio/src/agents/script-generation/`, `story-tests/` | `llm/` (`claude-sonnet-5-5`, reasoning ON) | Appends `bible.storyArchitecture` & `bible.script` | Schema/length/prose auto-repair + critic loop (<=2x); abort before media spend | Swap writer model via `LLM_REGISTRY` |
| 4 | **Visual Direction & Scene Planning** | Map spoken clauses to visual beats, motion, continuity | `VisualDirector`, `ContinuityBible`, clause-beat splitter | External API calls or pixel rendering | Sanctioned script, `ResearchDossier`, `ChannelMemory`, visual style | `VisualPlan` (`beats[]` with strategy, prompt, card, transition) | `studio/src/agents/video-director/` (new) | `llm/` (reasoning ON) | Appends `bible.visualPlan` | Malformed beat/card specs trigger schema repair retry (1x) | Add new card/shot kinds without rewriting script stages |
| 5 | **Asset Generation & Provider Routing** | Decide *which* vendor generates each beat & cache assets | `AssetRouter`, `ai-video/`, `ai-visuals/`, `stock-footage/` | Story logic or MP4 compositing | `VisualPlan.beats[]`, budget ceiling | `ShotAssetManifest` (local file paths + SHA-256 + cost) | `studio/src/ai-video/`, `ai-visuals/`, `stock-footage/` | fal.ai (Veo 3.1/Kling), OpenAI (`gpt-image-2.5-flare`), Pexels | Appends `bible.renderedAssets.shotAssets` | Per-shot SHA-256 cache; `stock/video -> ai-still` fallback; bounded budget caps | Add Runway/Flux/Imagen via registry + `client.ts` |
| 6 | **Voice & Audio Direction** | Generate expressive narration, timestamps, music & SFX | `VoiceDirector`, TTS/STT/SFX clients, audio bed catalog | Video frames or final MP4 video filter | Script chapters, story arc, mood/voice config | Narration MP3s, word timestamps, bed MP3s, SFX cues | `studio/src/media/`, `studio/src/audio-bed/` | ElevenLabs (TTS/SFX/Scribe) / OpenAI (`gpt-4o-mini-tts`, `gpt-transcribe`) | Appends `bible.renderedAssets` | Chunk retry + fallback voice; loudness pre-norm `-16 LUFS` | Migrate off `whisper-1` (`2027-02-26`) inside `media/client.ts` |
| 7 | **Video Composition & Rendering** | Assemble assets, React diagrams, maps & audio into MP4 | Remotion compositions & render adapter | Creative decisions or asset generation | `ShotAssetManifest`, narration, timestamps, audio cues | Rendered `16:9` MP4 (`-14 LUFS`) + `.srt` | `studio/src/compositor/` (`composeExplainerVideo`) | Remotion + Chromium + FFmpeg | Writes `bible.finalArtifact` | Assets cached on disk; render crash resumes without API re-spend | Swap local render to Remotion Lambda or other compositor at 1 boundary |
| 8 | **Multimodal Video & Audio Evaluation** | Objectively inspect rendered MP4 + audio + technical invariants | `MultimodalCritic`, `quality-metrics.ts`, `audio-qa.ts` | Generating fixes or rewriting scripts directly | Rendered MP4, `ProductionBible` beat/script expectations | `QAReport` (`pass`/`fail`, timestamped `ShotDefect[]`) | `studio/src/agents/video-intelligence/` | Gemini Video+Audio (`google` Files API) + `ffprobe`/`ebur128` | Appends `bible.qaReports` | Deterministic `ffprobe`/audio-hole gate blocks before LLM spend; transient LLM retry | Swap critic model in `LLM_REGISTRY` |
| 9 | **Quality-Control & Repair Loops** | Decide *whether* to rewrite script, repair shots, or stop | Bounded loop controller (`<=2` script, `<=2` video repairs) | Direct prompt writing or rendering | `ScriptCritic` / `QAReport` verdicts + budget state | Repair directive (`patch` vs `regen_shot` vs `escalate`) | `studio/src/run-pipeline/` / headless runner | `AssetRouter`, `ScriptWriter`, `Compositor` | Updates `bible.qaReports.repairHistory` | Hard cap `<= 2` loops & `<= 30%` shot regen prevents runaway loops | Tune thresholds cleanly in config |
| 10 | **Channel Memory & Analytics** | Correlate retention drops & scorecards into channel priors | `AttributionEngine`, `ChannelMemoryStore` | Clicking publish or modifying platform rules | `PerformanceSnapshot` (`retentionCurve`), `NORTH_STAR` scorecard, `ProductionBible` | `ChannelMemory` (proven hooks, drop hazards, visual mix) | `studio/src/agents/performance-analytics/`, `channel-memory/` | YouTube Data/Analytics API + Postgres (`channel_memories`) | Injected read-only into Subsystems 3 & 4 | Missing YouTube Analytics scope never crashes run; manual scorecard still updates memory | Can move from JSON/Postgres to richer analytics without changing prompts |
| 11 | **Pipeline Orchestration** | Sequence stages, persist `ProductionBible`, manage human gates | Headless runner (`benchmark-explainer.ts`) -> `run-pipeline/` (Phase 4) | Business prompts or rendering internals | Brief + `ResolvedChannelConfig` + `creationOptions` | Durable run state + `ProductionBible` | `studio/scripts/benchmark-explainer.ts`, `studio/src/run-pipeline/` | Postgres + R2 (Phase 4) / local disk (Phase 1–3) | Passes immutable `ProductionBible` snapshots | Idempotent stage/asset receipts; atomic DB commits in Phase 4 | Phase 4 replaces legacy stage internals cleanly |
| 12 | **Usage Tracking & Cost Management** | Meter every API call & enforce hard budget ceilings | Pricing tables, `SpendReservation`, run cost ledger | Model selection or creative quality | Token/second/char/image counts + ceilings | `UsageEvent` / JSON cost breakdown + pre-dispatch gate | `llm/registry.ts`, `ai-video/registry.ts`, `media/registry.ts`, `cost-estimate.ts` | All provider adapters | Emitted on every provider response (success & fail) | Blocks dispatch before exceeding `maxRunCostUsd` | Add new provider unit pricing in one registry entry |

---

## 4. Architecture Decisions (ADRs Created)

1. [`ADR-001`](../../decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md): Path B Headless R&D Loop (`180s` → `600s`) & Remotion Commodity Compositor (freezes custom FFmpeg/Canvas feature work).
2. [`ADR-002`](../../decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md): Unified `ProductionBible` Contract, Clause-Aligned Visual Director, & Selective Generative Video (`ai-video/` Asset Router) — supersedes `VIDEO_GENERATION_LOOP_AND_VISUAL_STRATEGY.md`'s deferral.
3. [`ADR-003`](../../decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md): Multi-Provider LLM Layer (`@ai-sdk/google` + Reasoning ON), Native Gemini Video+Audio Critic, & `whisper-1` (`2027-02-26`) Migration.
4. [`ADR-004`](../../decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md): Hybrid Deterministic DAG with Bounded Critique Loops & Postgres-Backed `ChannelMemory` (no swarms, no vector DB).

---

## 5. Four-Phase Plan Overview

### Phase 1: Stop Doing the Wrong Things & Establish Fast Loop *(Week 1)*
- **Objective:** Stop investing in legacy FFmpeg/state-machine salvage and establish a fast headless `180s` benchmark loop + typed `ProductionBible` + multi-provider reasoning contracts.
- **Problems Addressed:** Slow `600s` manual testing through DB/app gates, disabled LLM reasoning (`reasoning: "off"`), Anthropic-only lock-in, untyped stage JSON bags.
- **Expected Outcome:** One CLI command produces a `180s` Explainer cut + cost telemetry locally; `ProductionBible` & Gemini/Reasoning contracts are ready for Phase 2 builders.
- **Major Architectural Changes:** `ADR-001`, `ADR-002` (`ProductionBible`), `ADR-003` (`@ai-sdk/google` + reasoning unlock).
- **Engineering Tasks:**
  - `P1-T1` **[Implemented — PR `#208`, `#210`]**: [`phase1-task1-headless-benchmark-harness.md`](./tasks/phase1-task1-headless-benchmark-harness.md) — Headless `180s` Explainer benchmark runner + `B1` baseline capture.
  - `P1-T2` **[Partially Implemented — PR `#212`]**: [`phase1-task2-production-bible-and-provider-contracts.md`](./tasks/phase1-task2-production-bible-and-provider-contracts.md) — `ProductionBible` schema, reasoning unlock, `@ai-sdk/google` LLM adapter, `ai-video/` & `research` contracts *(reasoning + multi-provider `llm/` shipped in PR `#212` as `B2-1`; `ProductionBible`, `ai-video/`, `research/` pending)*.
- **Dependencies:** Existing repo (`b8f54b7`); `GEMINI_API_KEY` (Paid tier) for `P1-T2` live smoke check.
- **External Services Required:** Existing `ANTHROPIC_API_KEY` & `OPENAI_API_KEY` (already in `.env.local`) + `GEMINI_API_KEY` (buy tomorrow).
- **Founder Inputs Required:** Purchase/enable `GEMINI_API_KEY` Paid tier; confirm live preview Explainer profile if any; watch/grade `B1` `180s` baseline cut.
- **Risks:** Temptation to patch `state-machine.ts` or `long-render.ts` during baseline inspection.
- **Exit Criteria:** `P1-T1` outputs a reproducible `180s` `B1` baseline scored against `NORTH_STAR.md`; `P1-T2` contracts pass unit/contract tests (`npm run typecheck && npm run build && npm test`).

### Phase 2: Establish the Right Foundation *(Weeks 2–3)*
- **Objective:** Replace algorithmic word-slicing, modulo framing, static-only visuals, flat narration, and custom FFmpeg glue with true AI direction, selective generative video, expressive audio, and Remotion rendering.
- **Problems Addressed:** Slideshow feel, broken narration-visual sync, dummy `storySpine`, dead `checkBrief` grounding, looped 90s music bed, looming `whisper-1` shutdown (`2027-02-26`).
- **Expected Outcome:** `180s` Explainer cuts combine verified research, causal storytelling, ~15–25% real generative motion, crisp React diagrams/maps, expressive voice/SFX, and smooth Remotion assembly.
- **Engineering Tasks:**
  - `P2-T1` **[Partially Implemented on `PATH_B_P2_T2_BE`]**: [`phase2-task1-research-grounding-and-story-architect.md`](./tasks/phase2-task1-research-grounding-and-story-architect.md) — Search-grounded research, causal Story Architect, and bounded Writer ↔ Script/Fact Critic loop *(Story Architect + Critic Loop built as `B2-2` on `PATH_B_P2_T2_BE`; Gemini Search Grounding pending)*.
  - `P2-T2` **[Planned (`B2-3`)]**: [`phase2-task2-beat-visual-director-and-asset-router.md`](./tasks/phase2-task2-beat-visual-director-and-asset-router.md) — Clause-aligned Visual Director, ContinuityBible, and Hybrid Asset Router (`fal.ai` Veo 3.1 / Kling + OpenAI stills + Pexels + cards).
  - `P2-T3` **[Planned (`B2-4`)]**: [`phase2-task3-voice-audio-direction-and-stt-migration.md`](./tasks/phase2-task3-voice-audio-direction-and-stt-migration.md) — ElevenLabs expressive TTS/SFX + word-timestamp STT migration off `whisper-1` + multi-track music beds.
  - `P2-T4` **[Implemented — PR `#211` as `B1-2`]**: [`phase2-task4-remotion-commodity-compositor.md`](./tasks/phase2-task4-remotion-commodity-compositor.md) — Remotion `16:9` Explainer compositor (video clips, focal stills, data/map/comparison templates, transitions, `.srt`/captions, `-14 LUFS` audio mix) *(shipped under `studio/src/remotion/`)*.
- **Dependencies:** All 4 Phase 2 tasks depend on `P1-T2` contracts and can execute **in parallel** across independent modules!
- **External Services Required:** `GEMINI_API_KEY` (grounding), `FAL_KEY` (Veo 3.1 / Kling), `ELEVENLABS_API_KEY` (Starter/Creator), `PEXELS_API_KEY` (or Pixabay fallback), extra music tracks.
- **Founder Inputs Required:** Buy `FAL_KEY` + `ELEVENLABS_API_KEY` tomorrow; supply 2–3 reference human Explainer YouTube URLs; approve warm-ivory Remotion diagram template look.
- **Risks:** Generative video latency/cost overshoot (mitigated by SHA-256 cache + `maxGenerativeVideoSeconds`); Remotion Chromium installation on Linux/Windows CI & VPS.
- **Exit Criteria:** `benchmark-explainer.ts` produces a `180s` `B1` cut using Remotion + selective generative video + expressive audio within cost ceiling (`<= $2.50` / 3-min test run).

### Phase 3: Build the Actual Intelligence *(Weeks 4–5)*
- **Objective:** Close the pre-publish quality loop (native Video+Audio Critic + surgical repair) and the post-publish learning loop (retention-aligned `ChannelMemory`).
- **Problems Addressed:** Blind 12-JPEG Haiku review missing motion/audio flaws, expensive full-video re-renders on localized defects, zero feedback from retention/scorecards into future runs.
- **Expected Outcome:** Critic watches/listens to the actual `.mp4`, matches human defect judgment on calibrated test cuts, heals failing shots surgically, and feeds `ChannelMemory` into Phase 2 planners.
- **Engineering Tasks:**
  - `P3-T1` **[Planned (`B3-1`)]**: [`phase3-task1-multimodal-video-audio-critic.md`](./tasks/phase3-task1-multimodal-video-audio-critic.md) — Native Gemini Video+Audio MP4 Critic + human calibration harness (`5–10` historical failed cuts + `3` human Explainers).
  - `P3-T2` **[Planned (`B3-2` / `B3-3`)]**: [`phase3-task2-surgical-repair-and-channel-memory.md`](./tasks/phase3-task2-surgical-repair-and-channel-memory.md) — Surgical shot/audio regeneration loop + Postgres/JSON `ChannelMemory` + YouTube `retentionCurve` chapter alignment.
  - `P3-T3` **[Implemented — PR `#222` (`explainer` active; `kids-explainer` deferred post-`P4-T1`)]**: [`phase3-task3-audio-and-sfx-library.md`](./tasks/phase3-task3-audio-and-sfx-library.md) — Preset-scoped curated ElevenLabs SFX (`15` clips) & instrumental music library (`8` `90s` beds → `3`/mood) with credit-saving explicit durations, idempotent receipts, and `200 Hz–5 kHz` phone-audibility gates.
  - `P3-T4` **[Open PR `#228` — Pre-`600s` Visual Engine]**: [`phase3-task4-domain-agnostic-motion-diagrams.md`](./tasks/phase3-task4-domain-agnostic-motion-diagrams.md) — 5 domain-agnostic animated React/SVG `MotionDiagram` primitives rendered in Remotion at `$0.00` visual media cost with `editorial-cards/layout.ts` deterministic overlap/legibility validation and 4-domain stress tests.
  - `P3-T5` **[Planned — Editorial Craft & Visual Skins]**: [`phase3-task5-editorial-craft-and-visual-skins.md`](./tasks/phase3-task5-editorial-craft-and-visual-skins.md) — Declarative animated SVG `cameraFocus` zooms, circular `detailLoupe` magnifier insets, CAD `dimensions[]` ticks, 5 selectable `visualSkin` presets (`warm-drafting-plate`, `blueprint-force-slate`, `halftone-editorial`, `noir-dossier`, `playful-papercraft`), and 5 codified retention hook patterns before live `600s` runs.
- **Dependencies:** `P3-T1` requires `P1-T2` + `P2-T4`; `P3-T2` requires `P2-T2`, `P2-T3`, `P2-T4`, `P3-T1`.
- **External Services Required:** Gemini Paid tier Files API (already on `GEMINI_API_KEY`), YouTube Analytics API (`yt-analytics.readonly` scope for real retention data in `P3-T2`).
- **Founder Inputs Required:** Provide 5–10 historical bad cuts + 3 human reference clips for Critic calibration (`P3-T1`); enable YouTube Analytics API + OAuth scope in Google Cloud Console (`KNOWN_ISSUES_AND_BLOCKERS.md` G1).
- **Risks:** Circular LLM grading (mitigated strictly by `P3-T1` calibration against founder scorecard & human clips).
- **Exit Criteria:** Critic achieves `>= 85%` agreement with founder scorecard on calibration set; **`3/3` (`B1`, `B2`, `B3`) pass all 5 Watch Scorecard items at `180s` blindly**.

### Phase 4: Build a Differentiated Product *(Week 6+ — Gated on Phase 3 Exit)*
- **Objective:** Scale proven `180s` Explainer quality to full `600s` (8–10 min), replace legacy `studio/` video/script pipeline internals cleanly, and unlock calibrated single-gate autonomy in `app/`.
- **Problems Addressed:** `180s`→`600s` pacing drift, 2,843-line `state-machine.ts` legacy coupling, 3 manual gates slowing creators down.
- **Expected Outcome:** Production-ready 8–10 minute Explainers inside `studio/` + `app/` with cross-episode visual continuity and single-approval UX for calibrated channels.
- **Engineering Tasks:**
  - `P4-T1` **[Planned (`B4-1` / `B4-2`)]**: [`phase4-task1-scale-longform-600s-and-reintegrate.md`](./tasks/phase4-task1-scale-longform-600s-and-reintegrate.md) — Scale `B1`–`B3` to `600s` (`chaptered-explainer`), verify `3/3` Watch Scorecard pass, and wire `ProductionBible` + Remotion + Multimodal Critic into `studio/src/run-pipeline/`.
  - `P4-T2` **[Planned (`B4-2`)]**: [`phase4-task2-calibrated-autonomy-and-single-gate-ux.md`](./tasks/phase4-task2-calibrated-autonomy-and-single-gate-ux.md) — Calibrated single-gate autonomy, cross-episode visual continuity, and `ChannelMemory` / Watch Scorecard visibility in `app/`.
- **Dependencies:** `P4-T1` blocked until Phase 3 hits `3/3` at `180s`; `P4-T2` depends on `P4-T1`.
- **External Services Required:** Same Phase 2/3 keys; confirm VPS Chromium/Remotion system libraries (`deploy/deploy.sh`) and YouTube channel feature eligibility (`H1` custom thumbnails).
- **Founder Inputs Required:** Blind watch sign-off on `600s` `B1`–`B3`; approve single-gate UX rules; resolve `H1` thumbnail phone verification in YouTube Studio.
- **Exit Criteria:** **`3/3` `600s` Explainer benchmarks pass blindly against human Explainers** via the production `studio/` + `app/` flow, lifting the `AGENTS.md` moratorium.

### Post-`P4-T1` Onboarding Extension *(Queued Behind Moratorium Lift)*
- **Reference-Backed Channel Visual Style Recommender:** Once `P4-T1` proves `3/3` at `600s` and new categories/channels (e.g., Kids content or new verticals) are unlocked, reuse `P3-T1`'s Gemini YouTube URL (`fileUri`) analyzer during **new-channel setup** (never mid-channel video-to-video): analyze `5–10` top-performing reference videos in that target niche and propose `2–3` stack-compatible `{ visual.stylePrompt, visual.negativePrompt, visual.cardPalette }` presets verified for audience/CTR fit and rendering stability on `ai-still` + `veo-lite` + Remotion, then lock **one** chosen brand style into `ChannelProfileData` (see [`ADR-002`](../../decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md) §5 and `.agents/skills/youtube-channel-manager/SKILL.md`).
