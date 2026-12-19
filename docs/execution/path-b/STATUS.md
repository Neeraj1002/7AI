# Path B Status: Intelligence-First Explainer Pipeline

**Track status:** Active — Phases 1–3 (`P1-T1`–`P3-T3`) + `R11+R4` prompt caching implemented (`4ed8937`); `P3-T4` (`MotionDiagram`) & `P4-T1` Step 2/3 `$0.00` plumbing/CI next prior to live `600s` scaling.  
**Last updated:** 2026-12-20 (Synced merged Phase 2/3 PRs `#216`–`#226`; added `P3-T4` Domain-Agnostic `MotionDiagram` Engine spec.)  
**Governing Docs:** [`AGENTS.md`](../../../AGENTS.md) · [`docs/NORTH_STAR.md`](../../NORTH_STAR.md) · [`docs/ROADMAP_TASKS.md`](../../ROADMAP_TASKS.md) · [`MASTER_IMPLEMENTATION_PLAN.md`](./MASTER_IMPLEMENTATION_PLAN.md)

| Task | Name | Phase | Status | Owner | Branch / PR | Notes |
|---|---|---|---|---|---|---|
| P1-T1 | Headless Benchmark Harness & Baseline Capture | Phase 1 | **Implemented** | Coding Agent | `PATH_B_P1_T1_BE` (PR `#208`), `docs/b1-baseline-watch-verdict` (PR `#210`) | Matches `B1-1` & `B1-3`. Report: [`phase1-task1.md`](./reports/phase1-task1.md) |
| P1-T2 | `ProductionBible`, Reasoning Unlock & Multi-Provider Contracts | Phase 1 | **Implemented** | Coding Agent | `PATH_B_P2_T1_BE` (PR `#212`), PR `#215` | **Implemented (`B2-1` + closure):** multi-provider `llm/`, `reasoning: 'adaptive'`, `ProductionBibleSchema` (`version: 1`), `ai-video/` & `research/` contracts, prompt-cache billing (`PR #226`). Reports: [`phase2-task1.md`](./reports/phase2-task1.md), [`p1t2-p2t1-closure.md`](./reports/p1t2-p2t1-closure.md) |
| P2-T1 | Search-Grounded Research & Story Architect + Script Critic Loop | Phase 2 | **Implemented** | Coding Agent | `PATH_B_P2_T2_BE` (PR `#213`), PR `#215` | **Implemented (`B2-2` + closure):** Story Architect, Writer `priorDraft` rewrite, `prose-lint`, Gemini Search Grounding, full-script cold reader, `MAX_SCRIPT_CRITIC_LOOPS = 2`, fail-fast reject gate. Reports: [`phase2-task2.md`](./reports/phase2-task2.md), [`p1t2-p2t1-closure.md`](./reports/p1t2-p2t1-closure.md) |
| P2-T2 | Beat-Driven Visual Director, Continuity & Hybrid Asset Router | Phase 2 | **Implemented** | Coding Agent | `PATH_B_B2_3_BE` (PR `#216`, `#217`), `PATH_B_FAL_COST_OPT` (PR `#218`) | **Implemented (`B2-3` + hardening + cost opt):** `VisualDirector`, `ContinuityBible`, `AssetRouter` (`720p` `4s` Veo Lite, `9%` cap). Report: [`phase2-task2-visual-director-and-asset-router.md`](./reports/phase2-task2-visual-director-and-asset-router.md) |
| P2-T3 | Expressive Voice/Audio Direction & `whisper-1` Migration | Phase 2 | **Implemented** | Coding Agent | `PATH_B_P2_T3_BE` (PR `#219`) | **Implemented (`B2-4`):** ElevenLabs TTS + Scribe `scribe_v2` / `gpt-transcribe` STT migration + `AudioDirector` mood shifts. Report: [`phase2-task3.md`](./reports/phase2-task3.md) |
| P2-T4 | Remotion Commodity Compositor | Phase 2 | **Implemented** | Coding Agent | `PATH_B_P1_T2_BE` (PR `#211`), PR `#216`, PR `#220` | Shipped `studio/src/remotion/` + Natural Earth `MapRoute`, `probeAudioTimeline`, `ProductionBible` wiring, crisp hard cuts. Report: [`phase1-task2.md`](./reports/phase1-task2.md) |
| P3-T1 | Native Video+Audio Multimodal Critic (`Gemini`) & Calibration | Phase 3 | **Implemented** | Coding Agent | `PATH_B_P3_T1_BE` (PR `#220`) | **Implemented (`B3-1`):** Gemini `MultimodalCritic` + calibration CLI + 11-reference benchmark profile + SFX/pacing deterministic gates. Report: [`phase3-task1.md`](./reports/phase3-task1.md) |
| P3-T2 | Surgical Self-Healing Loop & Retention-Backed Channel Memory | Phase 3 | **Implemented** | Coding Agent | `PATH_B_P3_T2_BE` (PR `#223`), `PATH_B_P3_T2_FIX_BE` (PR `#225`) | **Implemented (`B3-2` / `B3-3`):** `runSurgicalRepairLoop`, Postgres/JSON `ChannelMemory`, `3/3` Gemini Critic pass at `180s` (`B1`–`B3`); awaiting founder `N11` blind watch sign-off. Report: [`phase3-task2.md`](./reports/phase3-task2.md) |
| P3-T3 | Curated Preset-Scoped SFX & Music Library (`explainer`) | Phase 3 | **Implemented** | Coding Agent | `docs/p3-t3-...` (PR `#221`), `PATH_B_P3_T3_BE` (PR `#222`) | `15` normalized `explainer` SFX + `8` `90s` beds checked in (`$0.00` runtime); `kids-explainer` pack deferred post-`P4-T1`. Report: [`phase3-task3.md`](./reports/phase3-task3.md) |
| P3-T4 | Domain-Agnostic Animated `MotionDiagram` Engine (5 Primitives) | Phase 3 | **Planned** | Coding Agent | — | Pre-`600s` visual upgrade (`chamber-and-barrier`, `system-flow`, `dynamic-chart`, `corridor-motion`, `sequenced-matrix`), 4-domain stress test, `layout.ts` overlap guards; runs alongside `P4-T1` Step 2/3 `$0.00` plumbing |
| P4-T1 | Scale to `600s` (8–10 Min) & Re-Integrate into `studio/` | Phase 4 | Planned | Coding Agent | — | Maps to `B4-1` & `B4-2` (Cost Protocol `PR #224`): Step 2/3 `$0.00` stub/CI/cutover runs now; live `600s` `B1`–`B3` benchmarks wait on `P3-T4` + `N11` |
| P4-T2 | Calibrated Single-Gate Autonomy & Simplified `app/` Flow | Phase 4 | Planned | Coding Agent | — | Maps to `B4-2` (Cost Protocol `PR #224`); depends on `P4-T1` + live YouTube Analytics consent |

## Full Detail
- Master plan: [`MASTER_IMPLEMENTATION_PLAN.md`](./MASTER_IMPLEMENTATION_PLAN.md)
- Tasks: `docs/execution/path-b/tasks/`
- Procurement: [`EXTERNAL_SERVICES_PROCUREMENT.md`](./EXTERNAL_SERVICES_PROCUREMENT.md)
- Founder actions: [`THINGS_REQUIRED_FROM_NEERAJ.md`](./THINGS_REQUIRED_FROM_NEERAJ.md)
- Dependency map: [`DEPENDENCY_AND_EXECUTION_MAP.md`](./DEPENDENCY_AND_EXECUTION_MAP.md)
- Consistency & validation: [`ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md`](./ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md)
