# Path B Phase 4 Task 2 Report — Calibrated Single-Gate Autonomy, Cross-Episode Continuity & Simplified `app/` Flow

**Date**: 2026-12-23  
**Status**: Complete (`$0.00` verification only)  
**Branch / worktree / PR**: `PATH_B_P4_T2_BE` / `D:/Study Material/7AI-PATH_B_P4_T2_BE` / PR: see the PR opened from this branch  
**Base / Task doc**: fresh from `origin/main` `78d744b` (PR `#232` merged) / `docs/execution/path-b/tasks/phase4-task2-calibrated-autonomy-and-single-gate-ux.md` **r3**, byte-identical to the founder's source copy and already on `main` (`ee213cb`), so no `_DOC` commit was needed (Hard rule 5).  
**Spend**: **$0.00**. Zero live runs (no `600s`, no `180s`); every check used stubbed/mocked pipelines.  
**Files Created**: 7 · **Files Modified**: 16 · **Tests**: all passing (numbers below)

---

## 1. R0 — Read the real code first (Confirmed / Discrepancy / Unknown)

| Component | Status | Observation |
|---|---|---|
| `studio/src/channel-profile/schema.ts` | Confirmed | Every object `.strict()` and optional; an `{}` profile is valid. `autonomyMode` added as a top-level optional enum (no migration: lives in `ChannelProfileVersion.data` JSON). |
| `studio/src/channel-profile/resolve.ts` | Confirmed | Pure resolver, run → profile → platform default. Added `autonomyMode` with platform default `'two_gate'`. |
| Task doc default naming | **Discrepancy** | Success criterion 1 says "defaulting safely to `'standard'`"; the acceptance criterion's enum is `two_gate \| single_gate \| autonomous_private` with `'two_gate'` as default. Implemented the enum; `'standard'` is rejected by the schema (tested). |
| `studio/src/api/routers/runs.ts` | Confirmed | `runs.get` → `getRunDetail` composes all projections at read time; nothing stored. Added `productionIntelligence` (+ exported `deriveProductionIntelligence`). |
| `studio/src/api/routers/channels.ts` | Confirmed, untouched | Profile writes go through `ChannelProfileDataSchema`, so `autonomyMode` is accepted/validated with no router change. Settings UI for it is `P4-T3`. |
| `path-b-explainer.ts` gates | Confirmed | `paused_angle` set in intake when the angle step is `waiting`; Gate 1 auto-approve existed only for `gate1Enabled === false`; Gate 2 auto only for `gate2Enabled === false`. |
| `path-b-explainer.ts` script review `chosenAngle` | **Discrepancy → Fixed** | Built `{ title, promise }` without `id`, but `ScriptContextSchema` requires `id`: **every Path B run with a chosen angle (including a founder's manual pick) threw a `ZodError` at script review.** Surfaced by the new single-gate test; fixed (see §5 sweep). |
| `app/app/(app)/new-brief.tsx` | Confirmed | Defaulted to `'short'`; Type, Format chip wall, Sources, Visuals, Voice, Music, Length dropdown + minutes field and Max spend all visible. |
| `app/app/(app)/run/[id].tsx` | Confirmed | Card stack before `CostCard`; `runs.get` typed via the studio `AppRouter`, so the new field types flow to the app. |
| `app/components/Gate1ReviewCards.tsx`, `Gate2VideoReviewCard.tsx` | Confirmed, untouched | Gate 1 findings UI and Gate 2 review still render whenever the run pauses there; no contract change. |
| Expo SDK 57 (`app/AGENTS.md`) | Confirmed | Read the v57 docs: no SDK 57 change listed for `View`/`Text`/`Pressable`/`ScrollView`/`TextInput`/`StyleSheet` or `useLocalSearchParams`. The drawer uses core components only (no `@expo/ui` `Collapsible`, no `LayoutAnimation`). |
| Unknown | — | Live behaviour of the real (non-stub) critic loop's pass rate on calibrated channels; not measurable at `$0.00`. |

---

## 2. What Was Done

### 2.1 Calibrated Single-Gate Autonomy (`studio/`)
- `ChannelProfileDataSchema.autonomyMode?: 'two_gate' | 'single_gate' | 'autonomous_private'` (+ `AUTONOMY_MODES`, `DEFAULT_AUTONOMY_MODE = 'two_gate'`); `ResolvedChannelConfig.autonomyMode`.
- New pure policy `studio/src/run-pipeline/autonomy-policy.ts`:
  - `pickAutonomousAngle` — the blind pair reader's top angle (`readerTopId`, the highest-scoring angle the angle step already measured); with no clear winner it writes from the brief (same as a person pressing "write from the brief") instead of guessing.
  - `decideGate1Autonomy` — auto-approve **only** when the critic passed **and** 0 blocking (`attention`) findings **and** `research.gaps.length === 0`; otherwise `pause` with the exact reason (gap text / finding text / "review did not run"). A run with no research dossier counts as ungrounded and pauses.
- `path-b-explainer.ts`:
  - Intake: in a calibrated mode a `waiting` angle step is resolved with `applyAngleChoice` (same code path as the founder's choice), the run continues to `script_generation`, and a `ReviewLog` row (`agent: 'autonomy'`, `verdict: 'auto-angle' | 'auto-angle-brief'`) records the pick and rationale.
  - Script review: Gate 1 auto-approval reuses the existing `system`/`auto-approve` gate row (so `deriveGateDecisions` shows `decidedBy: 'auto'` and the bible is marked `approved`); when autonomy declines it logs `agent: 'autonomy'`, `verdict: 'paused-gate1'` with the gap callout and pauses at `paused_gate1`.
  - Gate 2: **unchanged — autonomy never skips it.** `'autonomous_private'` follows the same gate rules; nothing is published by autonomy (non-goal respected).
- Two-gate (default) behaviour is byte-for-byte the old path (tested).

### 2.2 Cross-Episode Continuity — `seriesVisualLexicon` (`studio/src/channel-memory/`)
- `ChannelMemoryData.seriesVisualLexicon` (default `[]`, so stored memory written before P4-T2 still parses) of motifs `{ id, kind, label, descriptor, runIds, episodeCount, firstSeenAt, lastSeenAt }`, kinds `system_diagram | map_projection | color_semantic | visual_motif`.
- `extractSeriesVisualMotifs(bible)` harvests what the Visual Director actually drew (motion diagrams, `map-route` cards, `ContinuityBible.paletteTokens`, `recurringEntities`) into `EpisodePostMortem.seriesVisualMotifs` — data harvesting only, no creative choice in code. It runs inside `analyzeEpisodeRetention`, so the existing benchmark post-mortem hook feeds it with no new call site.
- `mergeSeriesVisualLexicon` folds an episode in: keyed by kind + normalised label, idempotent per run (`episodeCount` = distinct `runIds`), latest descriptor wins, bounded to 40, most-reused first.
- `toChannelMemorySnapshot` projects the top 16 into `ProductionBible.channelMemory.seriesVisualLexicon` (optional field).
- `formatSeriesVisualLexiconBlock` → `<series-visual-lexicon>` injected into **VisualDirector only** (`buildChapterUserMessage`), next to `<channel-memory>`.
- **Prompt layer (TASK_TEMPLATE principle 12):** Layer 8 *stage context* — the channel's own past output, read as data; it asks for alignment only when the same system/entity reappears and states it never overrides the approved narration, the style prompt (Layer 5) or the episode's ContinuityBible. No other layer says this: the shared `<channel-memory>` block is unchanged (tested: it does not contain the lexicon) and Story Architect does not receive it.

### 2.3 `runs.get` → `productionIntelligence`
- `studio/src/run-pipeline/production-intelligence.ts` (pure): `storyArc` (hook, central question, chapter titles/turns), `research` (verified/uncertain facts, sources, fully-read sources, gaps), `critic` (latest Multimodal verdict, 1–10 dimension scores, blocking defects, review rounds), `repairs` (actions, rounds, distinct self-healed shots, escalations, cost), `memory` (lessons applied, active hooks/hazards, series motifs), `autonomyDecisions` (from the `autonomy` ReviewLog rows), `autonomyMode`.
- `deriveProductionIntelligence` in `runs.ts`: lazy-imports the Path B bible loader only when `run.productionBibleKey` is set; never throws; `null` for legacy runs.

### 2.4 `app/` — Path-B-only New brief + Run detail card
- `new-brief.tsx`: defaults to **Long-Form Explainer** (`videoKind: 'long'`, `visualSource: 'hybrid'` via the existing resolver). Visible: Channel pill · *"What's the video about?"* with auto-detected link chips (tap to add; added sources show as ✓ chips) · Length pills **5 / 10 / 15 min** · live cost estimate · **Create video**.
- Collapsed **"Customize this episode"** drawer (with a one-line summary, e.g. `Video · Freeform · AI + Motion · Onyx · Calm`) holds Type, Format, custom minutes, Visuals, Voice, Background music (default "By script mood"), Sources and Max spend. The drawer opens by default only for an "Edit brief & run again" prefill that carries overrides, so carried-over choices are never hidden.
- `CostBlock` gained `sections?: 'all' | 'estimate' | 'maxSpend'` (default `'all'`, other callers unchanged).
- `ProductionIntelligenceCard.tsx` (+ pure `lib/production-intelligence.ts` view model typed from the real `AppRouter`) rendered on `run/[id].tsx` above the cost card; renders nothing for legacy runs or before any section exists.

---

## 3. Files

- **Created (7):** `studio/src/run-pipeline/autonomy-policy.ts`, `autonomy-policy.test.ts`, `production-intelligence.ts`, `production-intelligence.test.ts`; `app/components/ProductionIntelligenceCard.tsx`, `ProductionIntelligenceCard.test.ts`; `app/lib/production-intelligence.ts`.
- **Modified (16):** `studio/src/channel-profile/{schema,resolve}.ts`, `resolve.test.ts` (platform-defaults list gains `autonomyMode: 'two_gate'`); `studio/src/channel-memory/{schema,analyzer}.ts`, `channel-memory.test.ts`; `studio/src/types/production-bible.ts`; `studio/src/agents/visual-director/index.ts`, `visual-director.test.ts`; `studio/src/run-pipeline/path-b-explainer.ts`, `path-b-explainer.test.ts`; `studio/src/api/routers/runs.ts`; `app/app/(app)/new-brief.tsx`, `app/app/(app)/run/[id].tsx`, `app/components/CostBlock.tsx`, `app/components/NewBriefScreen.test.ts`.
- **Docs:** this report only.

## 4. Schema Changes Applied

None (no migration). `autonomyMode` lives in `ChannelProfileVersion.data`; `seriesVisualLexicon` in `ChannelMemory.memoryData`; both optional/defaulted, backward compatible.

---

## 5. Same-cause sweep (Hard rule 9) — `chosenAngle` missing `id`

Searched `studio/src` and `studio/scripts` for every place a chosen angle is reduced to `{ title, promise }`:

| Hit | Outcome |
|---|---|
| `run-pipeline/path-b-explainer.ts` (Path B script review `ScriptContextSchema.parse`) | **Fixed here** — passes `{ id, title, promise }`, matching the generation stage. |
| `run-pipeline/script-review-stage.ts:148` `promiseUsed = { title, promise }` | Left alone — `promiseUsed` is a different contract (cold-reader promise check) that has no `id`; the legacy stage builds its `ScriptContext` through `reviewAngleSnapshot`, which keeps the `id`. |

---

## 6. Test Results (`$0.00`)

```
studio  npx prisma generate                         ok
studio  npm run typecheck (tsc --noEmit)            0 errors
studio  npm run lint (eslint .)                     0 problems
studio  npm run build                               ok
studio  npx vitest run --maxWorkers=2 --testTimeout=30000
        full run (parallel, 2 workers): Test Files 251 passed / 9 failed / 14 skipped (274)
                                         Tests 2270 passed / 12 failed / 85 skipped (2367)
        - 1 real failure caused by this task: resolve.test.ts "(a) no profile ... every platform
          default" deep-equals the resolved config and lacked the new autonomyMode field. Fixed.
        - 11 failures were environment-only (Windows): test timeouts and EBUSY/ENOTEMPTY file locks in
          heavy media tests (canvas, FFmpeg, Remotion/Chromium, narration, stock stub) under parallel load.
        re-run of all 9 affected files alone (--maxWorkers=1, with this task's changes):
                                         Test Files 9 passed (9) · Tests 74 passed (74)
app     npm run typecheck                           0 errors
app     npx eslint .                                0 errors, 2 warnings (pre-existing in lib/gate2-packaging.ts; identical on main)
app     cd studio && npx vitest run --root ../app   Test Files 41 passed (41) · Tests 287 passed (287)
```

New / changed coverage:
- `path-b-explainer.test.ts` (stubbed pipeline): `two_gate` keeps `paused_angle` + `paused_gate1`; `single_gate` clean run goes intake → script → critic → Gate 1 auto → visuals/render → critic → **`paused_gate2` with zero mid-run pauses**, chosen angle reaches the writer; no-clear-winner writes from the brief; **research gap ⇒ `paused_gate1` with the exact gap text**, then a person's approval continues to Gate 2; failing critic ⇒ `paused_gate1`; `autonomous_private` still stops at Gate 2; `productionIntelligence` projects the bible and is `null` for a legacy run.
- `autonomy-policy.test.ts`: schema enum + default, angle pick, every Gate 1 pause reason.
- `channel-memory.test.ts`: motif harvesting, cross-episode accumulation (Episode 5 aligns with Episode 1, case/punctuation-insensitive), idempotent re-analysis, bounding, legacy memory parse, VisualDirector-only block.
- `visual-director.test.ts`: `<series-visual-lexicon>` reaches the chapter prompt, most-reused first; absent when empty.
- `production-intelligence.test.ts`, `ProductionIntelligenceCard.test.ts`, `NewBriefScreen.test.ts` (new default layout, collapsed drawer, `long`/`hybrid`/`600s` estimate request, prefill opens the drawer).

Note on the stub critic: the stubbed script critic loop does **not** pass on the stub's repetitive script (deterministic audit blocks it), so the "clean" tests force a pass through a passthrough mock of `runScriptCriticLoop`; the unforced case is tested as the "critic did not pass ⇒ pause" path.

## 7. No channel-specific literal (STATUS rule 4)

Every added line in `studio/` and `app/` (diff `+` lines plus new files) searched case-insensitively for `NIYT|cold open|start to shelf|margin and motive|curb to creek|mexico|netherlands|panama|dutch|infrastructure|engineering systems|channel one|channel two`. Only hit: `'Channel One'` in `NewBriefScreen.test.ts`, the existing generic mock channel name. Autonomy, lexicon prompt text and UI copy are channel-neutral; a calibrated channel opts in through its own profile data.

---

## 8. Deviations from Spec

1. **`'standard'` vs `'two_gate'`** default naming (see R0): implemented the enum in the acceptance criteria.
2. **Story Architect "picks" the angle**: the autonomous pick uses the existing blind pair reader's top angle (already the highest-scoring measure in the system) rather than a new model call; with no clear winner the Story Architect frames the episode from the brief. $0 extra.
3. **`'autonomous_private'`** gets the same gate rules as `'single_gate'`; auto-upload as private is not implemented here (Gate 2 still waits), which keeps the non-goal's safety invariant trivially true.
4. **Visuals** stays switchable inside the drawer (defaulted to `hybrid`) rather than hard-locked, so a channel without hybrid can still choose; the task's "locked/defaulted" is met by the default.
5. **No optional `180s` E2E run** was made; the stubbed orchestrator tests cover the end-to-end gate path at $0.00.
6. Fixed the pre-existing Path B `chosenAngle` bug (§5), which the new tests exposed and which blocked both manual and autonomous angle choices.

## 9. Sign-Off

- Task objective: met (autonomy, cross-episode continuity, simplified intake, Production Intelligence card).
- Schema impact: none (JSON fields only), matches the task doc.
- Business logic: Gate 1 skipped only on 0 gaps + 0 blockers; Gate 2 never skipped.
- Tests: passing. Spend: $0.00.
- Hard rule 6: `git fetch origin` + merge of `origin/main` done before marking ready — `origin/main` had 0 new commits since the branch point (`78d744b`), so there was nothing to merge and no conflict; task doc re-checked, still identical to the source.
- Ready for integration: yes.
