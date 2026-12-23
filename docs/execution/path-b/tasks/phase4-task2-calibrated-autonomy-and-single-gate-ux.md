# Path B Phase 4 Task 2: Calibrated Single-Gate Autonomy, Cross-Episode Continuity & Simplified `app/` Flow

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `app/AGENTS.md` and `docs/decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md`.** This file states only Phase 4 Task 2's specifics — the template governs everything else, so do not skip it.

**Revision**: r3, 2026-12-23, tightened `new-brief.tsx` to Path-B-only Long-Form Explainer defaults (removing Shorts `Type` default, `Format` chip wall, and `Visuals` switcher behind `Customize`), decoupled `P4-T3` (`Channel Settings + Profile Simplification`), `P4-T4` (`Pipeline Cost Optimization`), and `P4-T5` (post-`B3` Path A backend retirement), and removed the `P4-T1` `B3` gate block on `$0.00` UX scaffolding per founder decision.  
*(r2, 2026-12-18; r1, 2026-12-11, first issue.)*

**Objective**: Deliver the differentiated autonomous creator experience envisioned for 7AI once `P4-T1` proves `600s` quality: (1) enable **Calibrated Single-Gate Autonomy** (automatically skipping `paused_angle` and routine `Gate 1` script stops when `ScriptCritic` passes with high confidence on a calibrated channel, leaving one clean final premiere approval or explicit opt-in), (2) extend `ContinuityBible` + `ChannelMemory` to support **cross-episode visual & conceptual continuity** across a channel's Explainer series, and (3) simplify `app/` (`New brief` + `Run detail`) to match an intelligent autonomous system rather than an operator cockpit.
**Duration**: 4 to 5 days (full-stack `studio/` + `app/` engineer).
**Depends On**: `P4-T1A` (`PR #229`) and `P4-T1B` (`PR #232`, `B1`+`B2` `600s` proven; live `B3` intentionally held until after `P4-T2` + Cost-Cutting PR).
**Owning Component**: Orchestrator Gates (`studio/src/run-pipeline/`), Channel Memory (`studio/src/channel-memory/`), Expo App (`app/app/(app)/new-brief.tsx`, `run/[id].tsx`).
**Success Criteria**:
1. Channels calibrated with `autonomyMode: 'single_gate'` (explicit opt-in in `ChannelProfileData`, defaulting safely to `'standard'` for uncalibrated channels) run `Brief → Research → StoryArchitect ↔ Critic → VisualDirector → AssetRouter → Remotion → MultimodalCritic ↔ Repair → Gate 2` with **zero mid-run pauses** when deterministic + critic checks pass cleanly.
2. `ChannelMemory` tracks recurring visual/schematic motifs and series entities across episodes so Episode #5 references/aligns visually with Episode #1 without manual style prompt re-typing.
3. `app/` surfaces `ProductionBible` intelligence cleanly on `run/[id].tsx` (showing Story Arc summary, Research sources, Multimodal Critic scorecard, and surgical repair history alongside a simplified 1-screen **New Brief** intent mode that doesn't force manual visual/music/format micromanagement).
4. Both `studio` and `app` CI checks (`typecheck`, `lint`, `build`, `vitest`) pass with zero channel-specific literals.

---

## Task Requirement

### Context (Existing Behaviour)
1. Today, `app/(app)/new-brief.tsx` exposes manual `Format`, `Length`, `Visuals`, `Voice`, `Background music`, `Sources`, and `maxSpend` knobs, while `run/[id].tsx` stops the user at up to 3 separate human interactions (`paused_angle`, `paused_gate1` with finding checkboxes + manual editor, and `paused_gate2` with video review + package picker + title editor).
2. `ChannelProfileVersion` has 7 nested configuration tabs (`profile.tsx`), and `ContinuityBible` (`P2-T2`) operates within a single episode rather than across a channel's archive.

### Required Behaviour & Acceptance Criteria
- [ ] **Calibrated Autonomy Policy (`studio/src/channel-profile/schema.ts` + `path-b-explainer.ts`):**
  - Add optional `autonomyMode: z.enum(['two_gate', 'single_gate', 'autonomous_private']).optional()` to `ChannelProfileDataSchema` (`'two_gate'` default for backward compatibility).
  - In `'single_gate'` mode:
    - Skip `paused_angle` (StoryArchitect picks highest-scoring angle autonomously, logging choice + rationale in `ReviewLog`).
    - Skip `paused_gate1` **only when** `ScriptCritic` passes with `0` blocking fact/narrative defects and `research.gaps.length === 0`; if factual gaps or ambiguous claims exist, pause safely at `Gate 1`!
    - Surface final video + Multimodal Critic scorecard + packaging at `Gate 2` for one-tap Publish approval.
- [ ] **Cross-Episode Continuity (`studio/src/channel-memory/`):**
  - Extend `ChannelMemory` with `seriesVisualLexicon` (recurring physical system diagrams, map projection styling, color semantics, and visual motif callbacks across episodes) consumed by `VisualDirector` (`P2-T2`).
- [ ] **Simplified `app/` UX — Path-B-Only `New Brief` & `Run Detail` (`app/app/(app)/new-brief.tsx`, `run/[id].tsx`):**
  - Default `new-brief.tsx` cleanly to **Path B Long-Form Explainer (`videoKind: 'long'`, `visualSource: 'hybrid'`)** instead of `'short'`: visible UI contains only (1) Channel selector, (2) *"What's the video about?"* brief box (with auto-detected source link chips), (3) Duration pills (`5 min` · `10 min` · `15 min`), and (4) inline live Cost Estimate + **`Create video`** button.
  - Move secondary controls (`Format`, `Type`, `Voice`, `Background music` defaulted to `"By script mood"`, `Visuals` locked/defaulted to `'hybrid'`, and `Max spend` override) inside a collapsed **`"Customize this episode"`** drawer so creators start an episode in ~10 seconds without fighting legacy pickers. *(Channel Settings & Content Profile simplification lives in `P4-T3`; full backend Path A removal lives in `P4-T5`.)*
  - On `run/[id].tsx`, add a clean `"Production Intelligence"` summary card (`ProductionIntelligenceCard.tsx`) displaying `StoryArchitecture` hook/chapters, verified research citations count, Multimodal Critic 10-point scores, surgical repair telemetry (how many shots self-healed), and `ChannelMemory` takeaways applied.
- [ ] **Testing Spend Lock (Mandatory):** Verify `autonomyMode` (`'single_gate'` skip + fact-gap fallback), `seriesVisualLexicon` injection, `runs.get` projections, and all `app/` UI/component changes strictly with `--stub` / mocked pipeline tests (`$0.00`) plus at most `1` optional `180s` (or `--stub`) E2E integration run — **zero** new paid `600s` benchmark runs are permitted in `P4-T2`.
- [ ] No channel-specific literal added to `studio/` or `app/` (`STATUS` rule 4).

---

## Schema Impact

**No new migrations required.**  
`autonomyMode` fits cleanly inside `ChannelProfileDataSchema` (`ChannelProfileVersion.data` `Json`), and `seriesVisualLexicon` fits inside `ChannelMemory.memoryData` (`Json` created in `P3-T2`).

---

## Business Logic / State Transition

### What this task implements
Reduces human friction from 3 manual gates + 7 config tabs to 1 high-leverage premiere review (when channel is calibrated and script grounding is clean), while exposing the AI system's decisions transparently.

### Preconditions
- `P4-T1` deployed & passing `600s` `B1`–`B3` benchmarks.

### Postconditions
- A creator can submit a 2-sentence Explainer idea in `app/`, let 7AI research, architect, script, critique, generate video/diagrams/voice, render, multimodal-review, and self-heal autonomously, and receive one push notification when the premiere cut is ready at `Gate 2`.

### Failure Modes & Handling
- **Ambiguous facts / thin search grounding on `'single_gate'`:** Automatically downgrade to `paused_gate1` with exact gap callout rather than auto-approving unverified claims (`brief-only` safety lock).
- **`VideoCritic` fails after `MAX_VIDEO_REPAIR_LOOPS`:** Pause at `paused_gate2` with exact Multimodal Critic defect timestamps and cost summary (never auto-publish failing cuts!).
- **Expo App backward compatibility:** Keep existing `app/` component test contracts passing; optional `ProductionIntelligence` fields degrade cleanly for legacy `PipelineRun` rows.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/channel-profile/schema.ts` & `resolve.ts`.
2. `studio/src/api/routers/runs.ts` & `channels.ts`.
3. `app/app/(app)/new-brief.tsx`, `app/app/(app)/run/[id].tsx`, `app/components/Gate1ReviewCards.tsx`, `Gate2VideoReviewCard.tsx`.

### Files to Create
- `app/components/ProductionIntelligenceCard.tsx` — Displays Story Arc, Verified Sources, Critic Scorecard, and Self-Healing summary on `run/[id].tsx`.

### Files to Modify
- `studio/src/channel-profile/schema.ts` & `resolve.ts` — Add optional `autonomyMode`.
- `studio/src/run-pipeline/path-b-explainer.ts` — Enforce `'single_gate'` conditional skip rules (`0` fact gaps + `0` critic blockers required to skip `Gate 1`).
- `studio/src/channel-memory/schema.ts` & `analyzer.ts` — Add `seriesVisualLexicon` cross-episode continuity tracking.
- `studio/src/api/routers/runs.ts` — Project `productionIntelligence` summary cleanly on `runs.get`.
- `app/app/(app)/new-brief.tsx` & `app/app/(app)/run/[id].tsx` — Add streamlined intake drawer + `ProductionIntelligenceCard` (following Expo SDK 57 docs per `app/AGENTS.md`).

### Non-Goals
- Do **not** auto-publish to `'public'` without explicit user approval (`youtube-channel-manager` safety invariant: `'autonomous_private'` may only auto-upload as `'private'`).
- Do **not** unfreeze other channels (`NIYT`, `Cold Open`, etc.) inside this task—lifting the moratorium is an explicit founder decision in `docs/NORTH_STAR.md`.

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npm test -- --maxWorkers=2 --testTimeout=30000

cd ../app
npm run typecheck
npx eslint .
cd ../studio && npx vitest run --root ../app
```

### Expected Results
- `studio` unit/integration tests verify `'single_gate'` skips `paused_angle`/`paused_gate1` *only* when `0` fact gaps & `0` blocking script defects exist, and pauses at `Gate 1` whenever factual gaps are present.
- `app` typecheck, lint, and Vitest tests pass (`ProductionIntelligenceCard` renders cleanly for Path B runs and omits gracefully for legacy runs).
- End-to-end test from `app/` web/mobile submits a brief in `--stub` / mocked mode (`$0.00`, or at most `1` `180s` E2E check) and lands cleanly at `Gate 2` with zero manual interventions mid-run and zero paid `600s` benchmark generations.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P4-T1`.
- **Deliverables:** Calibrated single-gate autonomy, cross-episode continuity in `ChannelMemory`, Path-B-only `New Brief` & `ProductionIntelligenceCard` on `Run Detail`.
- **Unblocks:** `P4-T3` (Channel Settings & Memory UX), `P4-T4` (Pipeline Cost Optimization & live `B3` `600s` proof), and `P4-T5` (Path A legacy backend decommission).

### Links & References
- [`app/AGENTS.md`](../../../../app/AGENTS.md)
- [`docs/decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md`](../../../decisions/ADR_004_CHANNEL_MEMORY_AND_HYBRID_ORCHESTRATION.md)
- [`docs/execution/path-b/MASTER_IMPLEMENTATION_PLAN.md`](../MASTER_IMPLEMENTATION_PLAN.md)

---

## Revision Log

- **r2 (2026-12-18):** Added the mandatory Testing Spend Lock requiring `--stub` / mocked pipeline verification (`$0.00`) and prohibiting redundant paid `600s` benchmark regenerations during `P4-T2`.
- **r1 (2026-12-11):** First issue.
