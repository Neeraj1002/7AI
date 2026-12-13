# Path B Status: Intelligence-First Explainer Pipeline

**Track status:** Active — Phase 1 complete (`B1-1`–`B1-3`, `P1-T2` closed); Phase 2 underway (`B2-1` + `P2-T1`/`B2-2` closed; `B2-3` / `B2-4` next).  
**Last updated:** 2026-12-13 (Closed `P1-T2` & `P2-T1` reconciliation on `PATH_B_P1T2_P2T1_CLOSURE_BE`; annotated `P2-T4` partial status.)  
**Governing Docs:** [`AGENTS.md`](../../../AGENTS.md) · [`docs/NORTH_STAR.md`](../../NORTH_STAR.md) · [`docs/ROADMAP_TASKS.md`](../../ROADMAP_TASKS.md) · [`MASTER_IMPLEMENTATION_PLAN.md`](./MASTER_IMPLEMENTATION_PLAN.md)

| Task | Name | Phase | Status | Owner | Branch / PR | Notes |
|---|---|---|---|---|---|---|
| P1-T1 | Headless Benchmark Harness & Baseline Capture | Phase 1 | **Implemented** | Coding Agent | `PATH_B_P1_T1_BE` (PR `#208`), `docs/b1-baseline-watch-verdict` (PR `#210`) | Matches `B1-1` & `B1-3`. Report: [`phase1-task1.md`](./reports/phase1-task1.md) |
| P1-T2 | `ProductionBible`, Reasoning Unlock & Multi-Provider Contracts | Phase 1 | **Implemented** | Coding Agent | `PATH_B_P2_T1_BE` (PR `#212`), `PATH_B_P1T2_P2T1_CLOSURE_BE` | **Implemented (`B2-1` + closure):** multi-provider `llm/`, `reasoning: 'adaptive'`, `ProductionBibleSchema` (`version: 1`) + atomic persistence, `ai-video/` & `research/` contracts, `FAL_KEY`/`ELEVENLABS_API_KEY`/`PIXABAY_API_KEY`/`AI_VIDEO_STUB`/`RESEARCH_STUB`/`REMOTION_CONCURRENCY`. Reports: [`phase2-task1.md`](./reports/phase2-task1.md), [`p1t2-p2t1-closure.md`](./reports/p1t2-p2t1-closure.md) |
| P2-T1 | Search-Grounded Research & Story Architect + Script Critic Loop | Phase 2 | **Implemented** | Coding Agent | `PATH_B_P2_T2_BE` (PR `#213`), `PATH_B_P1T2_P2T1_CLOSURE_BE` | **Implemented (`B2-2` + closure):** Story Architect, Writer `priorDraft` rewrite, `prose-lint`, Gemini Search Grounding (`research/client.ts`), full-script cold reader (`swipeScope: 'full-script'`), normalized quote matching, `groundReviewFindings`, `MAX_SCRIPT_CRITIC_LOOPS = 2`, `production-bible.json` + fail-fast reject gate. Reports: [`phase2-task2.md`](./reports/phase2-task2.md), [`p1t2-p2t1-closure.md`](./reports/p1t2-p2t1-closure.md) |
| P2-T2 | Beat-Driven Visual Director, Continuity & Hybrid Asset Router | Phase 2 | Planned | Coding Agent | — | Maps to `B2-3` in `docs/ROADMAP_TASKS.md`; requires `FAL_KEY` (Veo / Kling) |
| P2-T3 | Expressive Voice/Audio Direction & `whisper-1` Migration | Phase 2 | Planned | Coding Agent | — | Maps to `B2-4` in `docs/ROADMAP_TASKS.md`; requires `ELEVENLABS_API_KEY` |
| P2-T4 | Remotion Commodity Compositor | Phase 2 | **Partially Implemented** | Coding Agent | `PATH_B_P1_T2_BE` (PR `#211`) | Shipped early as `B1-2` under `studio/src/remotion/` (`16:9` 30fps, 8 warm-ivory cards, auto-zoomed `map-route`, `-14 LUFS` mix, `--render-only` replay). **Remaining:** `MapRoute` TopoJSON geometry, `probeAudioTimeline`, `ProductionBible` timeline wiring. Report: [`phase1-task2.md`](./reports/phase1-task2.md) |
| P3-T1 | Native Video+Audio Multimodal Critic (`Gemini`) & Calibration | Phase 3 | Planned | Coding Agent | — | Maps to `B3-1` (`LLMAttachment.fileUri` prep landed in PR `#212`); depends on founder calibration clips |
| P3-T2 | Surgical Self-Healing Loop & Retention-Backed Channel Memory | Phase 3 | Planned | Coding Agent | — | Maps to `B3-2` & `B3-3` in `docs/ROADMAP_TASKS.md` |
| P4-T1 | Scale to `600s` (8–10 Min) & Re-Integrate into `studio/` | Phase 4 | Planned | Coding Agent | — | Maps to `B4-1` & `B4-2`; locked until `3/3` pass at `180s` |
| P4-T2 | Calibrated Single-Gate Autonomy & Simplified `app/` Flow | Phase 4 | Planned | Coding Agent | — | Maps to `B4-2`; depends on `P4-T1` + live YouTube Analytics consent |

## Full Detail
- Master plan: [`MASTER_IMPLEMENTATION_PLAN.md`](./MASTER_IMPLEMENTATION_PLAN.md)
- Tasks: `docs/execution/path-b/tasks/`
- Procurement: [`EXTERNAL_SERVICES_PROCUREMENT.md`](./EXTERNAL_SERVICES_PROCUREMENT.md)
- Founder actions: [`THINGS_REQUIRED_FROM_NEERAJ.md`](./THINGS_REQUIRED_FROM_NEERAJ.md)
- Dependency map: [`DEPENDENCY_AND_EXECUTION_MAP.md`](./DEPENDENCY_AND_EXECUTION_MAP.md)
- Consistency & validation: [`ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md`](./ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md)
