# 7AI Engineering Roadmap — Path B (Intelligence-First, No Salvage)

**Governed by:** [`AGENTS.md`](../AGENTS.md) and [`docs/NORTH_STAR.md`](./NORTH_STAR.md)  
**Detailed Path B Specs:** [`MASTER_IMPLEMENTATION_PLAN.md`](./execution/path-b/MASTER_IMPLEMENTATION_PLAN.md) · [`STATUS.md`](./execution/path-b/STATUS.md) · [`tasks/`](./execution/path-b/tasks/) · [`DEPENDENCY_AND_EXECUTION_MAP.md`](./execution/path-b/DEPENDENCY_AND_EXECUTION_MAP.md)  
**Core Principle:** Treat asset generation (Veo/Kling, Imagen/GPT-Image, ElevenLabs/TTS) and video rendering (Remotion) as **commodities**. Focus **80% of engineering effort** on the **Creative Director + Multimodal Video/Audio Critic + Channel Memory** loop.

---

## Explicit Non-Goals (Dropped Salvage Work)

We are **not** spending engineering cycles patching legacy pipeline plumbing during R&D:
- **No** patching `studio/src/run-pipeline/state-machine.ts` (2,843 lines) or `visual-repair.ts`.
- **No** fixing custom FFmpeg filter-graph/batching (`xfade.ts`, `pacing.ts`, `long-render.ts`) or hand-coding map polygons in `editorial-cards/map-render.ts`.
- **No** `app/` mobile/web UI work, Gate 1/2 screen tweaks, Shorts, Hindi, or frozen channels.

---

## Phase 1: Headless Loop & Commodity Render Spike *(Week 1)*

Decouple creative R&D from the DB/app state machine so a full iteration runs in minutes, not 30+ minutes.

| ID | Status | Task | Concrete Scope | Deliverable / Exit Criteria |
|---|---|---|---|---|
| **B1-1** | `[x]` | **Headless 3-Min Benchmark Harness** | Create a standalone CLI runner (`studio/scripts/benchmark-explainer.ts`) that executes `B1`–`B3` at **`180s` (3 min)** end-to-end without Prisma stage rows, R2, or `app/` Gate 1/2 pauses. *(Merged in PR `#208`.)* | One CLI command outputs script, shot plan, rendered `.mp4`, and cost/latency telemetry for `B1`/`B2`/`B3`. |
| **B1-2** | `[x]` | **Remotion Commodity Render Spike** | Build a minimal Remotion composition (`16:9`, 30fps) supporting video clips, stills with focal-aware motion, data/map/comparison cards, transitions, captions, and mixed audio tracks. | `studio/src/remotion/` + `--renderer remotion` / `--render-only` wired on `PATH_B_P1_T2_BE`. `B1` (`166.8s`) zero-LLM replay rendered in `780.2s` (`13.0m`, `$0.00`, `-14 LUFS`, `0` soft warnings) vs Run 1 FFmpeg render `~562s` (`9.4m` chapters+mux, `600s` incl. mix), eliminating custom `motion.ts`/`xfade.ts`/`map-render.ts` glue & Run 1 card/map/flicker defects. |
| **B1-3** | `[x]` | **Run `180s` `B1` Baseline** | Run `B1` (*Why Mexico City Is Sinking*) at `180s` and watch it blind alongside a top human explainer. | Baseline `2026-12-11_08-33-32` (`$0.98`, `166.8s`) captured & graded in [`docs/NORTH_STAR.md`](./NORTH_STAR.md) §4 (`FAIL/FAIL/FAIL/PARTIAL/FAIL`). |

---

## Phase 2: The Creative Director Brain *(Weeks 2–3 · ~50% of Engineering Effort)*

Replace 1-shot prompting, word-count slicing, and static slideshows with genuine editorial and visual direction.

| ID | Status | Task | Concrete Scope | Scorecard Impact |
|---|---|---|---|---|
| **B2-1** | `[x]` | **Unlock Reasoning & Multi-Provider LLM Adapters** | Enable adaptive thinking/reasoning in `studio/src/llm/` (currently `"off"` on all 19 purposes) and add clean provider adapters (Anthropic + Google Gemini + OpenAI) so each role uses the right model. | `Hook`, `Visuals`, `Integrity` |
| **B2-2** | `[x]` | **Story Architect + Autonomous Script Critic Loop** | Replace 1-shot drafting with: (1) **Story Architect** (hook paradox, causal turns, mechanism anchors) → (2) **Writer** → (3) **Fact & Narrative Critic** (deterministic claim grounding + retention/hook critique, auto-iterating up to 2× before any asset is generated). *(Shipped in PR `#213` + `P1-T2`/`P2-T1` closure.)* | `Hook`, `Pacing`, `Integrity` |
| **B2-3** | `[ ]` | **Beat-Driven Visual Director + Selective Generative Video (Asset Router)** | Plan shots on **semantic clauses** (zero uniform word-count slicing or modulo-5 framing) with a rolling **Continuity Memory** across the episode. Integrate a `VideoClipGenerator` adapter (Veo / Kling) and route ~15–25% of shots (hero hook + physical mechanism motion) to generative video, mixing seamlessly with Remotion diagrams/maps and stills. | `Hook`, `Visuals`, `Pacing` |
| **B2-4** | `[ ]` | **Dynamic Voice & Sound Direction** | Give each beat/chapter intentional voice delivery cues (evaluate ElevenLabs expressive TTS vs `gpt-4o-mini-tts`) and vary music/SFX energy across narrative turns instead of looping one static 90s bed. | `Audio`, `Pacing` |

---

## Phase 3: Multimodal Critic & Channel Memory Loop *(Weeks 4–5 · ~30% of Engineering Effort)*

Replace blind 12-JPEG Haiku checks with a critic that actually watches and hears the video, and remembers what works.

| ID | Status | Task | Concrete Scope | Scorecard Impact |
|---|---|---|---|---|
| **B3-1** | `[ ]` | **Native Video+Audio Multimodal Critic (Gemini)** | Replace 12-JPEG Haiku review with a native video+audio model that ingests the rendered `.mp4` and evaluates motion artifacts, visual-narration sync, pacing drags, card legibility, TTS emotion, and audio mix. | `Visuals`, `Pacing`, `Audio`, `Integrity` |
| **B3-2** | `[ ]` | **Surgical Self-Healing Loop** | Connect Critic verdicts (`pass` / `surgical_fix` / `rewrite`) to regenerate *only* the defective shot, card, or voice line (with cost/retry caps) before outputting the final cut. | `Visuals`, `Integrity`, Cost |
| **B3-3** | `[ ]` | **Channel Memory & Retention Feedback Loop** | Persist structured post-mortems, founder scorecard verdicts, and YouTube `retentionCurve` drop-off alignments into a **Channel Memory** injected into future Story Architect & Visual Director prompts. | Compounding Quality |

---

## Phase 4: Scale to 8–10 Min (`600s`) & Productize *(Week 6+)*

| ID | Status | Task | Concrete Scope |
|---|---|---|---|
| **B4-1** | `[ ]` | **Scale `B1`–`B3` to `600s` (8–10 Min)** | Run `B1`, `B2`, `B3` at full 8–10 minute length using the proven headless engine; pass `3/3` on all 5 scorecard criteria in `docs/NORTH_STAR.md`. |
| **B4-2** | `[ ]` | **Re-Integrate into `studio/` & Single-Gate `app/`** | Replace legacy `state-machine.ts` long-form stages with the proven `Director → Remotion → Multimodal Critic → Channel Memory` engine behind a single high-leverage approval gate. |
