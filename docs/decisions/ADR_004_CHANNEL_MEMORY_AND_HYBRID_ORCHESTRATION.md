# ADR-004: Hybrid Production DAG & Postgres-Backed Channel Memory (No Swarms / No Vector DB)

**Date:** 2026-12-11  
**Status:** Decided  
**Related:** `docs/design_doc/agents/all_agents/AGENT_FLEET_DESIGN.md`, `studio/src/agents/performance-analytics/attribution.ts`, `docs/execution/path-b/MASTER_IMPLEMENTATION_PLAN.md`

---

## 1. Problem

1. **Agent Sprawl vs. Control:** Multi-agent autonomous chat swarms (free-roaming agents messaging one another without deterministic control) are non-deterministic, difficult to debug, expensive on token loops, and already caused architectural drift across 7AI's development history.
2. **Open-Loop Analytics (`performance-analytics/`):** `attribution.ts` collects `PerformanceSnapshot` rows (`3s`, `10s`, `30s`, `50%`, `90%`, `longFormMetrics`, `retentionCurve`), yet zero upstream stages (`story-tests`, `script-generation`, `plan-long`) read them. Retention drops are not mapped to chapters or visual strategies.
3. **Temptation to Over-Engineer Memory:** Adding a vector database (Pinecone/Qdrant/pgvector) or graph store for a single Explainer channel (and <100–500 videos/channel) adds operational complexity without measurable benefit.

---

## 2. Alternatives Considered

1. **Alternative A — Autonomous Multi-Agent Swarm (CrewAI / AutoGen / Custom Message Bus):**
   - *Rejected because:* Unbounded token spend, unpredictable failure recovery, and redundant with our already well-structured TypeScript stage model.
2. **Alternative B — Vector Database + RAG over All Past Scripts:**
   - *Rejected because:* A channel's learned creative lessons (30–50 concise structured rules + top/bottom retention benchmarks) fit easily in <4,000 tokens inside a structured Postgres JSON record (`ChannelMemory`). Vector similarity on script prose does not capture *why* minute 3 dropped retention.
3. **Alternative C (Selected) — Deterministic Production DAG with Bounded Critique Loops + Structured `ChannelMemory`:**
   - Deterministic TypeScript orchestrator sequences focused reasoning stages and enforces hard budget/retry ceilings (`maxScriptCriticLoops = 2`, `maxVideoRepairLoops = 2`).
   - `ChannelMemory` stores structured post-mortems, founder `NORTH_STAR` scorecard results, and retention-aligned chapter/beat attribution in Postgres (and JSON file during headless Phase 1–3 R&D), injected deterministically into Story Architect and Visual Director context.

---

## 3. Selected Architecture & Guardrails

1. **Orchestration Pattern:**
   - Linear macro-stages with **explicit bounded micro-loops**:
     - `Intake & Research` (deterministic URL check + grounded search)
     - `Story Architect → Scriptwriter ↔ Script/Fact Critic` (bounded loop ≤ 2 repairs before any visual spend)
     - `Visual Director & Asset Router → Parallel Asset Gen → Remotion Render`
     - `Deterministic Checks + Native Multimodal Critic ↔ Surgical Repair` (bounded loop ≤ 2 shot/audio repairs)
     - `Publish / Export → Retention Attribution → ChannelMemory Update`
2. **Non-Clickbait Objective Function (`ChannelMemory`):**
   - Evaluates performance on **30s retention, APV, chapter-level retention slopes, and comment/accuracy health**—never raw views/CTR alone—to prevent clickbait drift.
   - Every learned rule carries provenance (`runIds[]`, `metricDelta`, `confidence`, `lastVerifiedAt`) and requires either human acceptance or verified multi-video evidence before overriding channel defaults (`PROMPT_LAYERS.md` Layer 5/8 boundary).

---

## 4. Impact, Compatibility & Evolution

- **No New Infrastructure:** Uses local JSON under `studio/data/benchmarks/` in Phases 1–3 and existing Postgres + Prisma (`channel_memories` table or versioned column) in Phase 3/4.
- **No Speculative Dependencies:** Zero message brokers (Redis/BullMQ), zero Python sidecars, zero vector databases.
- **Evolution Path:** If 7AI ever scales past thousands of episodes per channel, `ChannelMemoryStore` interface can swap from Postgres JSONB to indexed search without touching `StoryArchitect` or `VisualDirector`.
