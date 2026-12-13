# Path B Phase 3 Task 2: Surgical Self-Healing Loop & Retention-Backed Channel Memory

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md`, `docs/execution/path-b/SCHEMA.md`, and `docs/execution/path-b/BUSINESS_LOGIC.md`.** This file states only Phase 3 Task 2's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.

**Objective**: Complete the autonomous intelligence loop by: (1) wiring `MultimodalCriticVerdict` (`P3-T1`) into a bounded **Surgical Self-Healing Loop** (`<= 2` repair rounds, `<= 30%` shots touched) that regenerates *only* failing generative clips, diagrams, cards, or voice lines via `AssetRouter` + `AudioDirector` + `Remotion` without rebuilding untouched assets, and (2) implementing **Retention-Backed `ChannelMemory`** (`channel_memories` table + chapter-aligned YouTube `retentionCurve` & `NORTH_STAR` scorecard post-mortems) injected directly into `StoryArchitect` (`P2-T1`) and `VisualDirector` (`P2-T2`).
**Duration**: 4 to 5 days (senior backend engineer; bounded repair controller, Prisma migration `channel_memories`, retention alignment logic, and full `180s` `B1`–`B3` validation).
**Depends On**: `P2-T2` (`AssetRouter`), `P2-T3` (`AudioDirector`), `P2-T4` (`Remotion`), `P3-T1` (calibrated `MultimodalCritic`), Founder Action `N9` (for live YouTube `retentionCurve`, optional for scorecard-driven memory).
**Owning Component**: Repair Loop Controller (`studio/src/agents/repair-controller/`), Channel Memory & Analytics (`studio/src/channel-memory/`, `studio/src/agents/performance-analytics/`), Prisma Schema (`studio/src/models/`).
**Success Criteria**:
1. When `evaluateExplainerVideo` flags localized `blocking` defects (`<= 30%` of beats), `runSurgicalRepairLoop` regenerates *only* the affected beats/audio lines with concrete critic `fixInstructions` (keeping SHA-256 cached assets for all passing beats at `$0`), re-renders via Remotion, and re-verifies up to `2` rounds.
2. `performance-analytics/attribution.ts` aligns YouTube `retentionCurve` (`elapsedVideoTimeRatio`) against `ProductionBible` `chapterTimings` and `shotAssets` (`visualStrategy` stretches) to diagnose *where* and *why* retention dropped.
3. `ChannelMemory` stores verified structured lessons (`provenHookPatterns[]`, `dropOffHazards[]`, `visualMixStats`, `scorecardHistory[]`) in `channel_memories` (and local JSON for headless CLI runs) and injects concise `<channel-memory>` context into `StoryArchitect` and `VisualDirector` prompts.
4. **Phase 3 Exit Gate:** Running `benchmark-explainer.ts` on `B1`, `B2`, and `B3` at `180s` achieves **`3/3` PASS** on all 5 Watch Scorecard criteria (`NORTH_STAR.md`) in blind human review.

---

## Task Requirement

### Context (Existing Behaviour)
1. **Broken/disabled long-form repair (`visual-repair.ts:240`):** `prepareVisualRepair` explicitly rejects any long-form cut unless `plan.visualSource === 'ai-stills'`, disabling targeted repair on `hybrid` runs and forcing expensive full regeneration.
2. **Open-loop analytics (`performance-analytics/`):** `attribution.ts` (`extractRetentionCheckpoints`) only samples global checkpoints (`3s`, `10s`, `30s`, `50%`, `90%`) and is read **only** by `dashboard.repository.ts`—nothing in `story-architect`, `script-generation`, or `visual-director` reads retention data or scorecard results.

### Required Behaviour & Acceptance Criteria
- [ ] `studio/src/agents/repair-controller/index.ts` implements `runSurgicalRepairLoop(bible, renderAndCritiqueFn, config)`:
  - Caps at `MAX_VIDEO_REPAIR_LOOPS = 2` and rejects surgical repair if `> 30%` of beats failed (`escalates` cleanly instead of silent budget burn).
  - Routes each `blocking` `ShotDefect` by `repairTarget`:
    - `'video_clip'` / `'still'` → re-prompts `AssetRouter` for that single `beatId` using Critic feedback (or downgrades/upgrades strategy within budget), bypassing cache via explicit `repairNonce`.
    - `'card'` → compacts/fixes `EditorialCardSpec` and updates `VisualPlan` without re-generating media.
    - `'audio_line'` → re-synthesizes only the affected chapter/line via `AudioDirector` + updates `WordTimestamp[]`.
    - `'pacing'` → adjusts local beat transition/duration in `VisualPlan`.
  - Records every attempt, cost, and before/after verdict in `bible.qaReports.repairHistory[]`.
- [ ] **Channel Memory (`studio/src/channel-memory/` + Prisma `ChannelMemory`):**
  - `analyzeEpisodeRetention(bible, snapshot)` aligns YouTube `retentionCurve` points onto `ProductionBible` chapters & visual stretches (flagging steep drops, >15s static stretches, or hook losses) and synthesizes a concise `EpisodePostMortem` (optimizing composite retention+APV+accuracy, **never** clickbait views alone per `ADR-004`).
  - `updateChannelMemory(store, channelId, postMortem | scorecardResult)` updates `ChannelMemory` (provenance-tagged rules with `runIds[]`, `confidence`, `lastVerifiedAt`).
  - Both headless `benchmark-explainer.ts` (via local `studio/data/benchmarks/channel-memory.json`) and Postgres (`channel_memories` via repository) implement the same `ChannelMemoryStore` interface.
- [ ] Wire `ChannelMemory` cleanly into Layer 5/8 context for `StoryArchitect` (`P2-T1`) and `VisualDirector` (`P2-T2`).
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

### Tables Created
- `channel_memories` (`ChannelMemory` model in `studio/src/models/schema.prisma`):
  - `id` (`Uuid` PK), `tenantId` (`Uuid` FK → `tenants.id`), `channelId` (`Uuid` unique FK → `channels.id`), `version` (`Int`), `memoryData` (`Json`), `updatedAt` (`DateTime`).
  - Unique constraint on `channelId`; index on `(tenantId, updatedAt)`.

### Tables Modified
- `Channel` & `Tenant` models: reverse relation `channelMemory ChannelMemory?` / `channelMemories ChannelMemory[]`.

### Migration File
- `studio/src/models/migrations/YYYYMMDD_add_channel_memories/migration.sql` (strictly additive, zero impact on in-flight `PipelineRun` rows).

### Reference
- [`docs/execution/path-b/SCHEMA.md`](../SCHEMA.md)

---

## Business Logic / State Transition

### What this task implements
Closes both the inner production quality loop (`Critic ↔ Surgical Repair`) and the outer cross-video learning loop (`Analytics/Scorecard → ChannelMemory → StoryArchitect/VisualDirector`).

### Preconditions
- `P2-T2`, `P2-T3`, `P2-T4`, `P3-T1`.

### Postconditions
- Unrelated passing shots are never re-billed during repair; `bible.qaReports.repairHistory[]` logs exact delta spend; `ChannelMemory` records verified post-mortems ready for future runs.

### Failure Modes & Handling
- **Repair makes cut worse or exceeds `maxRunCostUsd`:** Abort loop before exceeding budget; retain the highest-scoring rendered cut and mark `status = 'needs_human_review'`.
- **Missing YouTube Analytics data (`retentionCurve === null`):** `analyzeEpisodeRetention` falls back gracefully to founder `NORTH_STAR` Watch Scorecard verdicts and Critic telemetry without failing.
- **Noisy 1-video over-fitting in `ChannelMemory`:** Rules require `>= 2` corroborating episodes (or explicit founder confirmation) before transitioning from `'tentative'` to `'active'` guidance (`ADR-004`).

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/run-pipeline/visual-repair.ts` & `studio/src/models/repositories/` (`spend-reservation`, `visual-repair-record`).
2. `studio/src/agents/performance-analytics/attribution.ts` & `index.ts`.
3. `studio/src/models/schema.prisma` (naming, `Uuid`, `@@map`, index conventions).

### Files to Create
- `studio/src/agents/repair-controller/index.ts` & `repair-controller.test.ts` — Bounded surgical repair orchestrator.
- `studio/src/channel-memory/schema.ts`, `store.ts`, `analyzer.ts`, `channel-memory.test.ts` — `ChannelMemoryStore` (JSON + Prisma), retention curve chapter alignment, and rule synthesis.
- `studio/src/models/repositories/channel-memory.repository.ts` + Prisma migration for `channel_memories`.

### Files to Modify
- `studio/src/models/schema.prisma` — Add `ChannelMemory` model (`channel_memories`).
- `studio/src/agents/performance-analytics/attribution.ts` — Export chapter/scene retention alignment helpers consumed by `channel-memory/analyzer.ts`.
- `studio/src/agents/story-architect/index.ts` & `studio/src/agents/visual-director/index.ts` — Consume `<channel-memory>` read-only context.
- `studio/scripts/benchmark-explainer.ts` — Run `runSurgicalRepairLoop` + `--record-scorecard` CLI helper updating `ChannelMemory`.

### Non-Goals
- Do **not** add a vector database (Pinecone/pgvector) per `ADR-004`.
- Do **not** rewrite legacy `state-machine.ts` yet (`P4-T1` performs production orchestrator cutover after `3/3` at `180s` passes).

---

## Testing

### Test Commands
```bash
cd studio
npx prisma generate
npx prisma migrate deploy
npm run typecheck
npm run lint
npm run build
npx vitest run src/agents/repair-controller/ src/channel-memory/ src/agents/performance-analytics/
```

### Expected Results
- `repair-controller` tests prove: (a) 2 defective shots out of 20 regenerate *only* those 2 assets while preserving 18 cached shots, (b) `>30%` failure or `iteration === 2` escalates cleanly within `maxRunCostUsd`.
- `channel-memory` tests prove YouTube `retentionCurve` drops map accurately onto chapter timestamps and `ChannelMemoryStore` persists/reads cleanly in both JSON and Postgres (idempotent migration verified).
- **Phase 3 Exit Proof (`B1`, `B2`, `B3` at `180s`):** Full runs evaluated blind by Neeraj (`N11`) achieve **`3/3` PASS** on `NORTH_STAR.md` scorecard.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P2-T2`, `P2-T3`, `P2-T4`, `P3-T1`, optional `N9`.
- **Deliverables:** Surgical self-healing loop, `channel_memories` table + `ChannelMemory` module, `3/3` `180s` blind benchmark validation.
- **Unblocks:** Phase 4 (`P4-T1` — scaling to `600s` & `studio/` re-integration).

### Links & References
- [`docs/decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md`](../../../decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md)
- [`docs/execution/path-b/SCHEMA.md`](../SCHEMA.md)
- [`docs/execution/path-b/ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md`](../ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md)
