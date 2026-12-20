# Path B Dependency & Execution Map

**Date:** 2026-12-11  
**Rule:** Execute strictly in topological order. Phase 2 tracks parallelize cleanly once `P1-T2` contracts land.

---

## 1. Visual Dependency Graph

```mermaid
flowchart TD
    %% Founder Immediate Actions
    N_Keys["Founder Actions N1-N4, N6-N7<br/>(Gemini Paid, fal.ai, ElevenLabs, Refs)"] --> P1_T1
    N_Keys --> P1_T2

    %% Phase 1
    P1_T1["P1-T1: Headless 180s Benchmark Harness<br/>+ B1 Baseline Capture"] --> P1_T2
    P1_T2["P1-T2: ProductionBible Contract,<br/>Reasoning Unlock & Provider Boundaries"]

    %% Phase 2 (4 Parallel Streams after P1-T2)
    P1_T2 --> P2_T1["P2-T1: Grounded Research +<br/>Story Architect & Script Critic Loop"]
    P1_T2 --> P2_T2["P2-T2: Clause Visual Director +<br/>Hybrid Asset Router (Veo/Kling)"]
    P1_T2 --> P2_T3["P2-T3: Expressive Voice/SFX +<br/>whisper-1 STT Migration"]
    P1_T2 --> P2_T4["P2-T4: Remotion Commodity<br/>Compositor (16:9)"]

    %% Data dependency inside Phase 2 (schema-compatible, tested via fixtures)
    P2_T1 -.->|"StoryArchitecture -> Beat cues"| P2_T2

    %% Phase 3
    P1_T2 --> P3_T1
    P2_T4 --> P3_T1
    N_Cal["Founder Action N8:<br/>5-10 Failed Cuts + 3 Human Refs"] --> P3_T1
    P3_T1["P3-T1: Native Gemini Video+Audio<br/>Multimodal Critic & Calibration"]

    P2_T2 --> P3_T2
    P2_T3 --> P3_T2
    P2_T4 --> P3_T2
    P3_T1 --> P3_T2
    N_YT["Founder Action N9:<br/>YouTube Analytics Scope (G1)"] -.->|"Enables real retention feedback"| P3_T2
    P3_T2["P3-T2: Surgical Self-Healing +<br/>Retention-Backed ChannelMemory"]

    %% Phase 3 Exit Gate
    P3_T2 --> Gate180{"EXIT GATE:<br/>3/3 Pass Watch Scorecard<br/>at 180s (Blind Test)"}
    P3_T3["P3-T3: Preset Curated SFX & Music Library"] --> P3_T4
    P3_T2 --> P3_T4["P3-T4: Domain-Agnostic Animated<br/>MotionDiagram Engine (5 Primitives)"]
    P3_T4 --> P3_T5["P3-T5: Editorial Craft, cameraFocus,<br/>detailLoupe & 5 Visual Skins"]

    %% Phase 4
    Gate180 -->|"Step 2/3 $0 Plumbing & CI (PR #229 Merged)"| P4_T1A["P4-T1A: studio/ Orchestrator Cutover<br/>+ 600s Stub & Chromium CI"]
    P4_T1A --> P3_T5
    P3_T5 -->|"Gates Live Paid 600s Runs"| P4_T1B["P4-T1B: Live 600s B1-B3<br/>Watch Scorecard Gate"]
    P4_T1B --> P4_T2["P4-T2: Calibrated Single-Gate Autonomy<br/>& Simplified app/ UX"]
```

---

## 2. Critical Path vs. Parallelizable Streams

### Critical Path (Determines Total Time to First `3/3` Quality Pass)
`N1–N3 (Buy Keys Tomorrow)` → `P1-T1` → `P1-T2` → `P2-T2 (Visual Director & Veo/Kling Router)` → `P3-T2 (Surgical Self-Healing & ChannelMemory)` → **`180s` Blind Watch Gate** → `P4-T1` → `P4-T2`.

### Parallelizable Work Streams (Once `P1-T2` Locks Contracts)
Because `P1-T2` defines `ProductionBible`, `RenderTimeline`, `AssetRouter`, `MediaClient`, and `LLMClient` interfaces upfront:
- **Stream A (`P2-T1`):** Research + Story Architect + Script Critic loop (depends only on `ProductionBible.research/storyArchitecture/script`).
- **Stream B (`P2-T2`):** Visual Director + `ai-video/` Asset Router (develops against `ProductionBible.visualPlan` & mocked/fixture scripts while `P2-T1` builds).
- **Stream C (`P2-T3`):** ElevenLabs TTS/SFX + STT migration off `whisper-1` (depends only on `media/` boundary).
- **Stream D (`P2-T4`):** Remotion Compositor templates (develops against typed `RenderTimeline` JSON fixtures—zero dependency on LLM or AI video APIs!).

---

## 3. Database & Migration Ordering

| Phase / Task | Prisma Migration Needed? | Ordering Constraint |
|---|---|---|
| **Phases 1 & 2 (`P1-T1` through `P2-T4`)** | **None** | Pure file/JSON `ProductionBible` in `studio/data/benchmarks/`. Zero risk to live DB or `deploy/deploy.sh`. |
| **Phase 3 (`P3-T1`)** | **None** | Critic verdicts persist inside `ProductionBible` & calibration JSON reports. |
| **Phase 3 (`P3-T2`)** | **Yes — 1 additive migration** | Creates `channel_memories` table (`schema.prisma`). Safe nullable/additive table; zero impact on existing `PipelineRun`. |
| **Phase 4 (`P4-T1`)** | **Yes — 1 additive migration** | Adds nullable `productionBibleKey` on `pipeline_runs` (and updates `pipeline_stages.stageName` `CHECK` constraint only if new DB stage names are exposed). Must run before `P4-T2` `app/` queries. |
| **Phase 4 (`P4-T2`)** | **Optional / None** | Uses `ChannelMemory` + existing `approvalGateConfig` / `PipelineRun` fields. |

---

## 4. Explicit Blockers & External Deadlines

1. **Founder Key Procurement (`N1`–`N3`):** Blocks live verification of `P1-T2`, `P2-T1`, `P2-T2`, `P2-T3`, and `P3-T1`. Offline unit/mocked tests can proceed immediately, but real quality cannot be judged without keys.
2. **OpenAI `whisper-1` Shutdown (`2027-02-26`):** Hard external deadline documented in `studio/src/media/registry.ts:34`. `P2-T3` **must** complete STT migration to ElevenLabs Scribe / `gpt-transcribe` well before February 2027.
3. **YouTube Analytics Scope (`N9`):** Does not block Phase 1–3 code, but blocks *live* retention ingestion into `ChannelMemory` (`P3-T2`); manual `NORTH_STAR` scorecard entries bridge the gap until enabled.
