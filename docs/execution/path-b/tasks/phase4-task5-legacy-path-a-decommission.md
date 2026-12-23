# Path B Phase 4 Task 5: Legacy Path A Backend Decommission & Clean Schema Normalization

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, and `docs/execution/path-b/SCHEMA.md`.** This file states only Phase 4 Task 5's specifics — the template governs everything else, so do not skip it.

**Revision**: r3, 2026-12-23, folded in pre-launch onboarding & app polish items: auto-seed a default Path B `ChannelProfileVersion` in `channels.create`, flip server `FALLBACK_PRESET` to `'explainer'` + drop the `!run.profileVersionId` exclusion in `isPathBExplainerRun`, hide `Type: Shorts | Video` in `new-brief.tsx` + delete retired `DirectionCard`, and require a `$0.00` Expo Web export + live screenshot smoke inspection of core `app/` screens.  
*(r2, 2026-12-23, renumbered to `P4-T5`; r1, 2026-12-23, first issue.)*

**Objective**: Permanently remove the retired **Path A** backend engines (`plan.ts`, `plan-long.ts`, FFmpeg `xfade.ts` / `pacing.ts`, legacy FFmpeg/Canvas card renderers `editorial-cards/render.ts` / `map-render.ts` / `motion.ts` / `animate.ts`, 12-JPEG blind `video-intelligence/index.ts` & `still-check.ts`, `visual-repair.ts` / `visual-repair-render.ts`, legacy `state-machine.ts` video/review/repair handlers, Shorts formats, and legacy non-Explainer presets) so `studio/` runs 100% on the proven **Path B** architecture, alongside clean **fresh-Postgres migration & seed hygiene**.
**Duration**: 2 to 3 days (senior backend cleanup + test pruning).
**Depends On**:
- `P4-T1B` + **`P4-T4` (Pipeline Cost Optimization & Live `B3` `600s` `3/3` scorecard PASS)** and lifting the `AGENTS.md` moratorium in `docs/NORTH_STAR.md`.
- `P4-T2` and `P4-T3` merged so `app/` creates strictly Path B Long-Form Explainer runs.
**Owning Component**: Pipeline Orchestrator (`studio/src/run-pipeline/`), Agents (`studio/src/agents/`), Editorial Cards (`studio/src/editorial-cards/`), Schemas & Config (`studio/src/channel-direction/`, `studio/src/channel-profile/`, `studio/src/formats/`).
**Success Criteria**:
1. Dead Path A generation, assembly, review, and repair modules are deleted cleanly; `pipeline-runner.ts` routes exclusively through `path-b-explainer.ts` + Remotion + `MultimodalCritic` + `RepairController`.
2. Legacy direction presets (`history`, `story-first`, `neutral`, `puzzle-reveal`) and legacy Shorts formats are retired cleanly (with safe coercion `legacyPreset -> 'explainer'` if an old JSON fixture/export is parsed).
3. Fresh Postgres initialization (`npx prisma migrate deploy` on a clean database instance + Path B channel bootstrap/seed) succeeds end-to-end with zero drift or unapplied Sprint 6 migration leftovers.
4. Full `studio/` and `app/` CI suites (`prisma generate`, `typecheck`, `lint`, `build`, full `vitest`) pass with zero dangling imports or channel literals.

---

## Task Requirement

### Context & Why Now (And Not Before `B3`)
1. During Path B R&D (`P1`–`P4-T4`), `AGENTS.md` explicitly protected `state-machine.ts` (`2,866` lines), `visual-repair.ts`, `map-render.ts`, `xfade.ts`, and legacy presets to avoid burning R&D cycles on salvage refactoring before `3/3` `600s` quality & cost efficiency were proven.
2. Once `B1`–`B3` pass `3/3` under `P4-T4` cost bounds and `P4-T2` + `P4-T3` move `app/` completely onto Path B, keeping two parallel engines (`Path A` FFmpeg slideshow vs `Path B` Remotion + Creative Director) is pure maintenance drag and dead CI weight.
3. Because prior dev runs held only R&D test data, the founder can switch cleanly to a **fresh Postgres database instance** from here — avoiding multi-year backfill migrations for retired Path A columns/runs while preserving linear Prisma migration history for reproducible deploys.

### Acceptance Criteria
- [ ] **R0 Dependency Audit (`$0.00`):** Before deleting any module, map every live import from `studio/src/api/`, `benchmark-explainer.ts`, `remotion/`, `editorial-cards/types.ts` (keep types/schemas/Natural Earth data used by Remotion!), `publishing/`, and `scripts/` so **zero** shared Path B helpers are accidentally removed.
- [ ] **Decommission Legacy Path A Modules (After Verifying Zero Path B Callers):**
  - `studio/src/run-pipeline/state-machine.ts` — Remove legacy Path A script/video/review/repair handlers (or replace cleanly with thin `pipeline-runner.ts` stage dispatch strictly into `path-b-explainer.ts` + `intake` / `publishing` / `analytics`), plus `visual-repair.ts`, `visual-repair-render.ts`, `legacy-planner-recovery.ts`, and `long-plan-checkpoint.ts` (if unused by Path B).
  - `studio/src/agents/video-generation/` — Remove `plan.ts`, `plan-long.ts`, `xfade.ts`, `pacing.ts`, `stock-shotlist.ts`, `still-check.ts`, `text-overlay.ts`, `captions-ass.ts` (keep only active Path B narration/TTS/alignment/SRT/quality/repurpose helpers actually imported by `path-b-explainer.ts` & Remotion).
  - `studio/src/editorial-cards/` — Keep `types.ts`, `layout.ts`, `schema-prompt.ts`, and Natural Earth data used by Remotion `EditorialCards.tsx` / `VisualDirector`; delete legacy FFmpeg/Canvas/Resvg renderers (`render.ts`, `map-render.ts`, `motion.ts`, `animate.ts`, `directive-compiler.ts`) if unused by Remotion.
  - `studio/src/agents/video-intelligence/index.ts` — Retire legacy Haiku 12-JPEG draft critic once zero live callers remain (`multimodal-critic.ts` + `quality-metrics.ts` stay active).
- [ ] **Retire Legacy Presets, Shorts Legacy Formats & Auto-Seed Path B Channels:**
  - Narrow primary supported presets/formats in `studio/src/channel-direction/presets.ts` and `studio/src/formats/manifest.ts` strictly to Path B (`explainer` / `chaptered-explainer`, plus any future Path B additions).
  - Flip `FALLBACK_PRESET` in `presets.ts` / `resolve.ts` from `'neutral'` to `'explainer'`, keep a backward-compatible coercion helper in `resolveChannelConfig` / `loadResolvedConfig` (mapping deprecated preset strings -> `'explainer'`) so historical fixtures never crash, and remove the `!run.profileVersionId` Path A fallback branch in `path-b-explainer.ts` so every run routes cleanly through Path B.
  - Update `channels.create` (`studio/src/api/routers/channels.ts`) to automatically create an initial `ChannelProfileVersion` (`direction.preset: 'explainer'`, `visual.defaultSource: 'hybrid'`, `visual.visualSkin: 'warm-drafting-plate'`, `visual.artStyle: 'field-diagram-ink'`, `autonomyMode: 'single_gate'`) so brand-new channels work immediately on Path B without manually saving Content profile first.
- [ ] **Final `app/` Legacy UI Cleanup & `$0.00` Expo Web Visual Verification:**
  - Remove the `Type: Shorts | Video` toggle and Shorts `30s/45s/60s` pickers from `Customize this episode` inside `app/app/(app)/new-brief.tsx` (leaving pure Long-Form Explainer creation), and delete unmounted legacy `DirectionCard` + its tests.
  - Export `app/` for web (`npx expo export --platform web`) and run a `$0.00` headless browser visual smoke inspection across `channels`, `channel/[id]`, `channel/[id]/profile` (`VisualStyleComposer`), `new-brief`, and `run/[id]` (`ProductionIntelligenceCard`) to verify real layout spacing, wrapping, and zero runtime console errors.
- [ ] **Clean Fresh-DB Initialization & Seed Hygiene:**
  - Keep `studio/src/models/migrations/` linear and intact (`npx prisma migrate deploy` MUST pass cleanly on an empty brand-new Postgres database — **never** delete already-committed migration folders unless doing an explicit baseline squash approved by the founder).
  - Verify `studio` works cleanly from an empty fresh Postgres DB: `prisma migrate deploy`, create channel + profile + OAuth connect flow, and optionally import verified `studio/data/benchmarks/channel-memory.json` rules via CLI/store helper.
  - Remove legacy `--renderer ffmpeg` paths from `scripts/benchmark-explainer.ts` (defaulting strictly to Remotion).
- [ ] **Delete / Update Obsolete Path A Unit Tests:** Remove tests that exclusively test deleted Path A modules (`xfade.test.ts`, `plan-long.test.ts`, `visual-repair` tests, etc.) while keeping 100% of Path B, Remotion, MotionDiagram, Critic, RepairController, ChannelMemory, API, and `app/` coverage green.
- [ ] **Zero Channel Literals (`STATUS` rule 4):** Verified across `studio/` and `app/`.

---

## Schema Impact

**Optional additive/cleanup Prisma work only after fresh-DB verification.**  
- Do **not** drop historical migration files in `studio/src/models/migrations/`, because `prisma migrate deploy` replays them linearly when initializing your **new Postgres instance**.
- Keep active tables (`PipelineRun.productionBibleKey`, `ChannelMemory`, `ChannelProfileVersion`, `UsageEvent`, `SpendReservation`) intact; any unused legacy-only tables/columns (`VisualRepairRecord`, etc.) may be dropped in one final clean additive `DROP IF EXISTS` migration *only* after verifying zero code references remain.

---

## Business Logic / State Transition

### What this task implements
Eliminates the dual Path A / Path B runtime branch in `studio/`, leaving a single clean Path B pipeline from `intake` through `publishing` & `ChannelMemory`.

### Preconditions
- `P4-T4` completed + `3/3` `600s` benchmark PASS recorded in `docs/NORTH_STAR.md` and moratorium explicitly lifted by founder.
- `P4-T2` & `P4-T3` merged so `app/` no longer submits Shorts or non-Explainer presets.

### Postconditions
- `studio/src/run-pipeline/` contains zero dual-engine FFmpeg fallback branches.
- A fresh Postgres database runs `npx prisma migrate deploy` cleanly with zero drift (`_prisma_migrations` clean) and supports immediate Path B runs.

### Failure Modes & Handling
- **Accidental deletion of shared Remotion / SRT / alignment utilities:** Caught by pre-delete R0 import audit + `npm run typecheck` + `npm run build` + `app` typecheck (`AppRouter` type imports).
- **Future addition of Kids Explainer or Path B Shorts:** Added cleanly as new Path B `DirectionPreset` / `VisualSkin` / Remotion `9:16` composition on top of `path-b-explainer.ts`, never reviving deleted FFmpeg Path A code.

---

## Implementation

### R0. Mandatory Dependency Audit Before Any Deletion
Generate an exact dependency table in the report separating:
- **Keep (Active Path B):** e.g., `path-b-explainer.ts`, `pipeline-runner.ts`, `remotion/`, `motion-diagrams/`, `editorial-cards/{types,layout,schema-prompt}.ts`, `agents/{story-architect,script-generation,script-review,visual-director,asset-router,audio-director,repair-controller,publishing,performance-analytics}`, `agents/video-intelligence/{multimodal-critic,quality-metrics,evidence}.ts`, `channel-memory/`, `media/`, `ai-visuals/`, `ai-video/`, `audio-bed/`, `sfx-library/`.
- **Delete / Slim (Dead Path A):** `state-machine.ts` legacy stage handlers, `visual-repair*.ts`, `plan.ts`, `plan-long.ts`, `xfade.ts`, `pacing.ts`, `still-check.ts`, `editorial-cards/{render,map-render,motion,animate,directive-compiler}.ts`, legacy 12-JPEG critic, `--renderer ffmpeg`.

---

## Testing

### Test Commands
```bash
# Verify clean fresh DB migration replay
npx prisma generate
npx prisma migrate deploy

# Verify zero broken imports across studio & app
cd studio
npm run typecheck
npm run lint
npm run build
npm test -- --maxWorkers=2 --testTimeout=30000

cd ../app
npm run typecheck
npx eslint .
npx expo export --platform web
cd ../studio && npx vitest run --root ../app
```

### Expected Results
- Clean empty Postgres DB applies all migrations via `npx prisma migrate deploy` with exit code `0`, and `channels.create` creates a ready-to-run Path B channel with an active `explainer` `ChannelProfileVersion`.
- `studio` and `app` build, lint, typecheck, Expo Web export + visual smoke inspection, and full Vitest suites pass with zero failures and `$0.00` live AI/video spend.

---

## Revision Log
- **r3 (2026-12-23):** Added `channels.create` Path B profile auto-seeding + server `FALLBACK_PRESET = 'explainer'` cutover (preventing new channels from hitting Path A), `new-brief.tsx` Shorts UI removal + `DirectionCard` deletion, and a `$0.00` Expo Web visual smoke check across core `app/` screens.
- **r2 (2026-12-23):** Renumbered from `P4-T4` to `P4-T5` after inserting `P4-T4` (Pipeline Cost Optimization) directly behind `P4-T3`.
- **r1 (2026-12-23):** First issue.
