# ADR-002: `ProductionBible` Contract, Selective Generative Video & Asset Router

**Date:** 2026-12-11  
**Status:** Decided  
**Supersedes:** `docs/decisions/VIDEO_GENERATION_LOOP_AND_VISUAL_STRATEGY.md` Section 3 deferral of generative video ("Path B intentionally deferred"), and `docs/decisions/LONG_FORM_PLANNER_BATCHES.md` fixed proportional word-count slot slicing for the new Path B pipeline.  
**Related:** `docs/NORTH_STAR.md`, `docs/execution/path-b/MASTER_IMPLEMENTATION_PLAN.md`

---

## 1. Problem

1. **Fragmented State & Stage Coupling:** Across `studio/src/run-pipeline/state-machine.ts`, stages communicate by mutating untyped JSON bags across `intake.output`, `gate1.output`, `gate2.output`, `PipelineRun.creationOptions`, and reverse-scanning `ReviewLog` rows. `runScriptGenerationStage` even constructs a dummy 1-beat `storySpine` (`state-machine.ts:399-413`) that is never passed to `generateScript`.
2. **Algorithmic Slideshow Planning:** `plan-long.ts` (`chapterSceneSlots`) pre-slices chapters into uniform word counts (`Math.floor(i * words / count)`), forces ~120 scenes at 5s/still, executes isolated 12-scene batches with no prompt memory across batches, and relies on modulo-5 camera cycles (`framing.ts`).
3. **Static Visual Ceiling:** `VISUAL_KINDS` (`ai-still`, `stock-clip`, `editorial-card`) has zero generative video capability, forcing physical mechanisms (subsiding terrain, water flow, locks, structural stress) to be simulated with Ken Burns `zoompan` on static images.

---

## 2. Alternatives Considered

1. **Alternative A — 100% Generative Video (Every Scene on Veo/Kling):**
   - *Rejected because:* Economically prohibitive for 3–10 minute explainers (~$6–$30+ per video at $0.07–$0.20/s), and inferior to crisp vector/React charts, maps, and diagrams for explaining numbers, routes, and causal trade-offs.
2. **Alternative B — Stills + Motion Cards Only (No Generative Video):**
   - *Rejected because:* Fails the Watch Scorecard on physical mechanism beats where audiences expect real motion, and preserves the "AI slideshow" signature.
3. **Alternative C (Selected) — Central `ProductionBible` + Clause-Aligned `VisualDirector` + Hybrid `AssetRouter`:**
   - A single versioned JSON artifact (`ProductionBible`) carries verified evidence, causal story beats, shot plan, continuity anchors, asset manifests, and critic verdicts cleanly across every step.
   - `VisualDirector` plans semantic beats aligned to spoken clauses/sentences (never modulo math or uniform word-count slicing) and assigns each shot an asset class (`generative-video`, `editorial-card`, `ai-still`, `stock-clip`) based on explanatory necessity and cost budget.

---

## 3. Selected Architecture & Contracts

1. **`ProductionBible` (`studio/src/types/production-bible.ts`):**
   - Versioned Zod schema (`version: 1`) containing immutable/append-only sections:
     - `runMeta` (`runId`, `channelProfile`, `targetSeconds`, `budgetUsd`)
     - `research` (`narrativeBrief`, `verifiedFacts[]`, `sources[]`, `openQuestions[]`)
     - `storyArchitecture` (`hookParadox`, `chapters[]` with causal question, turn, mechanism anchor, `targetWpm`)
     - `script` (`drafts[]`, `sanctionedScriptText`, `chapters[]`, `criticVerdicts[]`)
     - `visualPlan` (`continuityBible`, `audioDirection`, `beats[]` with `clauseText`, `spokenAnchor`, `visualStrategy`, `cameraIntent`, `transitionOut`, `cardSpec?`, `videoPrompt?`, `stillPrompt?`, `stockQuery?`)
     - `renderedAssets` (`narrationAudio`, `wordTimestamps`, `shotAssets[]`, `musicTracks[]`, `sfxCues[]`)
     - `qaReports` (`deterministicChecks`, `multimodalVerdicts[]`, `repairHistory[]`)
     - `finalArtifact` (`mp4Path`, `srtPath`, `costSummary`)
2. **`AssetRouter` & `studio/src/ai-video/` Boundary:**
   - Mirrors `studio/src/ai-visuals/` (`types.ts`, `registry.ts`, `client.ts`) so video generation vendors (`fal.ai` hosting Google Veo 3.1 Fast/Lite and Kling 2.6/3.0 Pro, or Google Gemini Omni Flash) sit behind one provider-agnostic interface (`generateVideoClip(req): Promise<VideoClipResult>`).
   - **Routing Policy (Budgeted ~15–25% Generative Video):**
     - `generative-video` (4–6s clips, target ~$0.28–$0.60/clip): Hook opening shot + physical transformation/fluid/structural motion beats where static stills fail to communicate movement.
     - `editorial-card` ($0 media API cost): Numbers, comparisons, timelines, route maps, quotes, chapter slates rendered in Remotion.
     - `ai-still` ($0.013–$0.050/image): Conceptual cross-sections, architectural elevations, atmospheric anchors with subtle focal-aware motion in Remotion.
     - `stock-clip` ($0 media API cost): Real-world establishing context only when verified non-watermarked and visually relevant.

---

## 4. Impact, Compatibility & Evolution

- **Impact on Existing Code:** New modules (`production-bible.ts`, `ai-video/`) coexist cleanly alongside legacy `pipeline.types.ts` and `ai-visuals/` during Phases 1–3.
- **Migration / Compatibility:** When Phase 4 integrates into Postgres, `ProductionBible` maps cleanly into `PipelineRun` / a single stage-artifact JSON column or R2 manifest without requiring per-stage JSON bag patching.
- **Cost & Rate-Limit Protection:** `AssetRouter` enforces explicit per-run `maxGenerativeVideoSeconds` and `maxRunCostUsd` before dispatching any paid video clip, reusing SHA-256 disk caching on `(prompt, duration, model, aspectRatio)`.

---

## 5. Brand Art Style vs. Visual Grammar (`ReferenceBenchmarkProfile`)

- **Brand Art Style Is Channel-Locked (`ChannelProfileData.visual`):** `visual.stylePrompt`, `visual.negativePrompt`, and `visual.cardPalette` define one consistent visual identity across all episodes of a channel and stay calibrated to what `ai-still` + `veo-lite` + Remotion render reliably without uncanny artifacts or brand drift. Runtime benchmarks must **never** override art style per video to copy arbitrary creators.
- **Visual Grammar Comes From Reference Benchmarks (`P3-T1`):** When `MultimodalCritic` calibration analyzes curated external YouTube reference videos into a `ReferenceBenchmarkProfile`, it extracts **structural and modality rules**—0–30s hook pacing, median shot length, transition cadence, and **concept-to-visual modality mapping** (*mechanism* → cutaway schematic, *scale* → familiar reference object, *geography* → zoomed map + locator inset, *physical failure* → continuous motion clip)—while keeping visual rendering firmly inside the channel's own locked style. Within that locked brand palette, `VisualDirector` varies **subject framing/register** per beat (e.g., archival photo treatment vs. cross-section diagram vs. terrain card).
- **Channel Visual Style Discovery Runs Once at Setup (Post-`P4-T1`):** Reference video analysis may recommend `{ stylePrompt, negativePrompt, cardPalette }` **only during new-channel onboarding** (for example, when launching a Kids channel or new vertical after the moratorium is lifted): Gemini evaluates 5–10 category winners to propose 2–3 renderer-compatible brand styles, and the founder locks **one** into `ChannelProfileData`.
