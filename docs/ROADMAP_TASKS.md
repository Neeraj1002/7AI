# 7AI Engineering Roadmap Tasks (`chaptered-explainer` Long-Form)

**Governed by:** [`AGENTS.md`](../AGENTS.md) and [`docs/NORTH_STAR.md`](./NORTH_STAR.md)  
**Scope:** Strictly tasks required to pass the 5-point Watch Scorecard on the 3 fixed English long-form Explainer benchmarks (`B1`, `B2`, `B3`). All Shorts, Hindi, frozen-channel, and secondary UI work remains under moratorium.

---

## Baseline Reality Check (What Sprint 8–10 Already Shipped)

Do **not** rebuild these—they are already merged on `main`:
- **Sprint 8 (`#201`):** `studio/src/intake/brief-sections.ts` (separates `Visuals:` from narrative text), `studio/src/agents/script-generation/prose-lint.ts` (strips meta/planner leaks), `studio/src/story-tests/run-script-check.ts` (Part B blind cold-reader).
- **Sprint 9 (`#202`):** Multi-layer 2D motion cards (`studio/src/editorial-cards/motion.ts`, `render.ts`), `3x rgb24` Ken Burns (`framing.ts`), `xfade` dissolves (`xfade.ts`), `hybrid` `stockQuery`, `CardPaletteOverrideSchema`, and tiered `medium` stills (`MAX_HERO_STILLS_LONG = 12`).
- **Sprint 10 (`#203`):** Deleted procedural pink-noise beds and whooshes (`audio-bed/manifest.ts`, `sfx-manifest.ts`), normalized TTS pre-mix to `-16 LUFS` (`long-narration.ts`), moved SFX cues post-rebalance (`sfx-cues.ts`), and added per-frame expectations to `video-intelligence`.

---

## Phase 0: Immediate Bugfixes in Existing Long-Form Code *(2–3 Days)*

Fix silent regressions already present in `main` before running expensive 10-minute benchmarks.

| ID | Status | Task | Code Reality / Root Bug | Concrete Fix | Scorecard Impact |
|---|---|---|---|---|---|
| **P0-1** | `[ ]` | **Fix broken Whisper narration-to-visual sync** | `studio/src/agents/video-generation/pacing.ts` (`applyPacingToTimedScenes`) discards all intra-chapter Whisper ASR timestamps whenever any scene has `pacingIntent !== 'standard'` (always true because `0:0` is `hook-fast`). | Anchor intra-chapter cuts to Whisper narration clauses first; apply `pacingIntent` / `minReadableSeconds` as local boundary clamps rather than regenerating uniform timestamps. | `Pacing`, `Visuals` |
| **P0-2** | `[ ]` | **Port PR `#204` card-dwell protection to long-form** | `studio/src/agents/video-generation/long-form.ts` hardcodes `minReadableSeconds: 3.5` against a `7.275s` shot cap (`7.5s * 0.97`). Cards `>= 22` words throw `LayoutValidationError` at Step 4d *after* paid TTS & stills. | Run `minReadableSeconds(card)` + `compactCardForDwell()` in `plan-long.ts` / `long-form.ts` **before** still generation starts. | `Integrity`, Cost |
| **P0-3** | `[ ]` | **Enable targeted visual repair for `hybrid` long-form** | `studio/src/run-pipeline/visual-repair.ts` rejects long-form unless `plan.visualSource === 'ai-stills'`. Since `NORTH_STAR.md` locks `hybrid`, local repair is disabled. | Support targeted single-scene repair (`ai-still` & `stock-clip` swaps) on `hybrid` long-form baselines. | `Visuals`, Cost |
| **P0-4** | `[ ]` | **Make `audioQa` + `probeAudioTimeline` real gates in long-form** | `studio/src/agents/video-intelligence/index.ts` calls `runAudioQa` without `chunkPaths`, ignores `audioQa.passed`, and hides `audioDefects`; `long-form.ts` skips `probeAudioTimeline`. | Pass `chunkPaths`, fail review on critical `audioQa` / `probeAudioTimeline` defects (`>0.5s` audio holes, `>8 dB` chunk jumps), and expose `audioDefects` at Gate 2. | `Audio`, `Integrity` |
| **P0-5** | `[ ]` | **Fix warm-ivory card palette clash & coarse `map-route`** | `NORTH_STAR.md` diagrams are warm ivory while `DEFAULT_CARD_PALETTE` (`editorial-cards/types.ts`) is `#0E1117` dark black; `map-render.ts` draws 6 coarse global polygons un-zoomed. | Add matching warm ivory/slate `visual.cardPalette` to `docs/NORTH_STAR.md`; add bounding-box zoom + higher-resolution regional polygons in `map-render.ts`. | `Visuals` |

---

## Phase 1: Stop Doing the Wrong Things & Unlock Reasoning *(3–4 Days)*

| ID | Status | Task | Code Reality / Root Cause | Concrete Fix | Scorecard Impact |
|---|---|---|---|---|---|
| **P1-1** | `[ ]` | **Run `B1` (*Why Mexico City Is Sinking*) baseline** | No 10-min Explainer baseline has been graded yet. | Run `B1` Private once after Phase 0; record exact failure timestamps in `docs/NORTH_STAR.md` §4. | Baseline |
| **P1-2** | `[ ]` | **Wire dead Script Review grounding & fix `brief-sections` / length checks** | `checkBrief` (`script-review/brief-checks.ts`) and `groundModelFindings` (`grounded-findings.ts`) are unused in prod; `lengthOutOfRange` is stale after prose repair; `brief-sections.ts` breaks on inline `Topic: ... Pictures:` or blank lines. | Wire deterministic brief/number grounding into `run-pipeline/script-review-stage.ts`; recompute `lengthOutOfRange` post-lint and pass to `reviewScript`; fix `partitionBriefText` multi-paragraph state. | `Integrity` |
| **P1-3** | `[ ]` | **Enable LLM reasoning (`LLM_REGISTRY`) & stop JSON-bag stage coupling** | `studio/src/llm/registry.ts` sets `reasoning: "off"` on all 19 purposes; `state-machine.ts` (2,843 lines) mutates untyped blobs across stage outputs. | Enable adaptive thinking on `script-generation`, `script-review`, `video-production-planning`, and `story-angles`; introduce a typed `LongFormProductionBible` projection for stage handoffs as stages are touched. | `Hook`, `Visuals`, Maintainability |

---

## Phase 2: Replace Hardcoded Math with Creative Direction & Real Motion *(1.5–2 Weeks)*

| ID | Status | Task | Code Reality / Root Cause | Concrete Fix | Scorecard Impact |
|---|---|---|---|---|---|
| **P2-1** | `[ ]` | **Replace dummy `storySpine` with a Story Architect pass** | `state-machine.ts` builds a fake 1-beat `storySpine` never sent to `generateScript`; `generateLongScript` writes ~1,550 words in 1 shot with no chapter tension/payoff map. | Add a **Story Architect** planning call before drafting: defines each chapter's causal question, scale contrast, turn, and primary visual mechanism, shared by Writer and Visual Director. | `Hook`, `Pacing` |
| **P2-2** | `[ ]` | **Kill uniform word-count slicing & modulo-5 framing in `plan-long.ts`** | `plan-long.ts` locks `120` stills (`5s/still`), slices chapters via `chapterSceneSlots`, plans in memoryless 12-scene batches, cycles `sceneIndex % 5` (`framing.ts`), defaults chapters to `dip-to-black`, and hard-cuts every 8th scene (`long-render.ts`). | 1) Let Visual Director pick variable beat boundaries & duration targets around clauses/reveals; 2) pass rolling **Chapter Continuity Context** across batches; 3) let AI choose camera move (`focalBox`-aware) & transitions; 4) lift 8-scene batch hard-cut artifact. | `Visuals`, `Pacing` |
| **P2-3** | `[ ]` | **Integrate selective generative video (Veo / Kling) via Asset Router** | `VISUAL_KINDS` has zero generative video (`ai-still`, `stock-clip`, `editorial-card` only), leaving physical water/terrain/lock motion static. | Add provider-independent `VideoClipGenerator` interface (`studio/src/ai-video/`); route ~15–25% of scenes (opening hook + physical mechanism beats) to 4–6s generative video clips while keeping diagrams/cards for clarity. | `Hook`, `Visuals` |
| **P2-4** | `[ ]` | **Fix 10-minute audio monotony & silence-window timing** | `AUDIO_BED_MANIFEST` has **1 ~90s MP3 per mood** looped 6–7×; `media/delivery.ts` uses one static cue across all chapters; `chapterGapSecondsFor` (`0.5s`) never triggers `>= 0.8s` bed dips (and dips 0.3s early when triggered). | Add 3–5 min tracks per mood (and enable `chapterBedTracks` mood arcs in `mixLongAudio`); vary TTS delivery instructions per chapter role (or evaluate ElevenLabs expressive TTS); fix `silenceWindows` offsets and add speech-aware SFX ducking. | `Audio`, `Pacing` |

---

## Phase 3: Build the Intelligence & Self-Correction Loop *(1.5–2 Weeks)*

| ID | Status | Task | Code Reality / Root Cause | Concrete Fix | Scorecard Impact |
|---|---|---|---|---|---|
| **P3-1** | `[ ]` | **Autonomous pre-Gate-1 Writer ↔ Critic refinement loop** | `MAX_SCRIPT_REVIEW_AUTO_RETRY_ATTEMPTS = 0`, `fixNotes` hardcoded `undefined`; `run-script-check.ts` ignores drop-off after first `15%` (`LONG_SWIPE_FRACTION = 0.15`). | Upgrade Part B cold-reader to evaluate **per-chapter retention risk across all 10 minutes**; run a bounded auto-revision loop (max 2 iterations within budget) feeding findings into `patchScriptFromFindings` *before* Gate 1. | `Hook`, `Pacing`, `Integrity` |
| **P3-2** | `[ ]` | **Upgrade `video-intelligence` to native Video+Audio Multimodal Critic** | `video-intelligence/index.ts` sends `<= 12` static JPEGs (~10% of 120 scenes) to `claude-haiku-4-5` (`reasoning: "off"`), blind to motion, `stock-clip` relevance, card animations, and TTS delivery. | Add a Gemini-class video+audio multimodal adapter in `studio/src/llm/` to review **rendered chapter MP4s**; upgrade `still-check` off Haiku; validate `stock-clip` keyframes pre-render; route localized defects into **P0-3** hybrid repair. | `Visuals`, `Pacing`, `Audio`, `Integrity` |
| **P3-3** | `[ ]` | **Close the retention → Channel Memory loop** | `performance-analytics/attribution.ts` is read-only and only logs `3s, 10s, 30s, 50%, 90%` without mapping drops to chapters or visual types. | Align YouTube `retentionCurve` drops against `chapterTimings` & `scene-mapping.json`; write structured **Channel Memory** takeaways + `NORTH_STAR` scorecard outcomes consumed by `P2-1` and `P2-2`. | Continuous Improvement |

---

## Phase 4: Differentiated Product *(LOCKED Until `3/3` Pass on `B1`–`B3`)*

| ID | Status | Task | Concrete Scope |
|---|---|---|---|
| **P4-1** | `[ ]` | **Single-approval autonomous mode** | Skip `paused_angle` and routine `Gate 1` stops once pre-gate Critic loop + `B1`–`B3` hit `3/3`. |
| **P4-2** | `[ ]` | **Declarative compositor evaluation** | Evaluate migrating from FFmpeg `motion.ts`/`xfade.ts` filter-graphs to Remotion if visual polish bottlenecks persist. |

---

## Recommended Execution Order

1. **Batch 1 (`P0-1` – `P0-5`):** Fix Whisper sync, long-form card dwell crash, `hybrid` visual repair, `audioQa` gate, ivory palette + map zoom.
2. **Batch 2 (`P1-1`):** Run `B1` (*Why Mexico City Is Sinking*) and grade all 5 scorecard items in `docs/NORTH_STAR.md`.
3. **Batch 3 (`P1-2`, `P1-3`, `P2-1`, `P2-2`):** Wire script grounding, enable LLM reasoning, add Story Architect, and remove word-count slicing + modulo-5 framing.
4. **Batch 4 (`P2-3`, `P2-4`, `P3-2`, `P3-1`, `P3-3`):** Add selective generative video, fix 10-min audio variety, upgrade `video-intelligence` to native video+audio QA, add pre-Gate-1 self-correction, and close the retention loop.
