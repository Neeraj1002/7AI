# Sprint 7 Task 9: Gate 1 One-Tap "Apply Selected Fixes" & Script Editor Reference Drawer

**Date**: 2026-12-01
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_TASK9_BE_FE` / `D:/Study Material/7AI-SPRINT7_TASK9_BE_FE` / PR #181 (`https://github.com/Neeraj1002/7AI/pull/181`)
**Task doc**: committed in `973444a` (`SPRINT7_TASK9_BE_FE_DOC: add task doc`); revisions picked up: `r1` (identical to source)
**Files Created**: 4 (`studio/src/agents/script-generation/patch.ts`, `studio/src/agents/script-generation/patch.test.ts`, `studio/src/api/routers/runs.apply-script-fixes.test.ts`, `app/components/Gate1ApplyFixes.test.ts`, plus this report `docs/execution/sprint7/reports/task9.md`)
**Files Modified**: 11 (`studio/src/llm/types.ts`, `studio/src/llm/registry.ts`, `studio/src/llm/prompt-index.ts`, `studio/src/prompts/system-prompts.ts`, `studio/src/api/routers/runs.ts`, `studio/src/api/routers/runs.run-screen-data.test.ts`, `app/lib/gate1-review.ts`, `app/lib/gate1-review.test.ts`, `app/components/Gate1ReviewCards.tsx`, `app/components/GateActionBar.tsx`, `app/components/ScriptEditorModal.tsx`, `app/app/(app)/run/[id].tsx`)
**Tests**: All Passing (`studio`: `228` active test files / `1888` tests passed, `14` DB-gated suites / `85` tests skipped; `app`: `39` test files / `273` tests passed)

---

## R0: Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
| --- | --- | --- |
| `app/components/Gate1ReviewCards.tsx` & `app/lib/gate1-review.ts` | **Confirmed** | `Gate1ReviewCards` rendered `review.attention` and `review.optional` `Finding` blocks with no selection state. Added pure selection/payload helpers in `app/lib/gate1-review.ts`, checkbox toggles on each finding (Recommended checked, Optional unchecked), and `"Apply selected fixes (N)"` + inline error banner. |
| `app/components/GateActionBar.tsx` & `app/components/ScriptEditorModal.tsx` | **Confirmed** | `GateActionBar` owned `mode === 'edit'` locally and rendered `ScriptEditorModal` only on `"Edit script"`. Added `reviewNotes` + `patchBanner` + `editorKey` props on `ScriptEditorModal` (with a collapsible `"Review notes"` drawer above `TextInput`) and `patchedEditor` / `onPatchedEditorClose` props on `GateActionBar`. |
| `app/app/(app)/run/[id].tsx` | **Confirmed** | `Gate1ReviewCards` is rendered in the `script` tab and `GateActionBar` in `BottomActionBar`. Lifted finding selection state (keyed by `reviewAttemptId` / `generationAttemptId`), wired `trpc.runs.applyScriptFixes`, opened `ScriptEditorModal` with `patchedScript` + `"Patched N review fixes — review and tap Save"`, and preserved selection on error. |
| `studio/src/api/routers/runs.ts` & `studio/src/llm/` | **Confirmed + Discrepancy** | Confirmed `assertGateOwnership`, `scriptReviewInProgress`, `deriveDisplayChapters`, `deriveScriptVersions`, and `formatChapterSheet`. Discrepancy: `task9.md` Success Criterion 2 mentioned `findingIndexes` while Acceptance Criterion 3 specified `{ runId, findings: Array<{ title, location?, quote?, suggestedEdit?, explanation }> }`; implemented the explicit `findings` array from AC 3 so `attention` and `optional` lists cannot misalign by index. Added dedicated `'script-patch'` purpose in `studio/src/llm/` (`claude-haiku-4-5`, `maxOutputTokens: 16_000`, `reasoning: 'off'`) and registered `prompts/system-prompts.ts`, `agents/script-generation/patch.ts`, and `api/routers/runs.ts` in `PROMPT_INDEX`. |

---

## What Was Done

1. **R1 — Backend `patchScriptFromFindings` & `runs.applyScriptFixes`**:
   - **`studio/src/llm/types.ts`, `registry.ts`, `prompt-index.ts`**: Added `'script-patch'` purpose using `claude-haiku-4-5`, `maxOutputTokens: 16_000`, `reasoning: 'off'`.
   - **`studio/src/prompts/system-prompts.ts` & `studio/src/agents/script-generation/patch.ts`**: Implemented `buildScriptPatchSystemPrompt(isLong)` (Layer 2 task prompt) and `patchScriptFromFindings({ script, findings, isLong, retryGuard })`. Wraps script and findings in `<script-data>` / `<findings-data>` delimited blocks (`PROMPT_LAYERS.md` Rule 7), preserves `## Chapter` headings on Long-form, and throws `NonTransientStageError` on empty/truncated replies (`< 40%` of input length) or dropped `## ` headings.
   - **`studio/src/api/routers/runs.ts`**: Added `applyScriptFixes` procedure enforcing tenant ownership (`assertGateOwnership`), `run.status === 'paused_gate1'`, `!scriptReviewInProgress(runId)`, and budget guard (`makeLlmRetryGuard`). Formats Long-form chapters via `formatChapterSheet` when patching, books LLM usage to `UsageEvent` without altering run/stage status, and returns `{ patchedScript }`.

2. **R2 — Frontend Gate 1 Selection, "Apply Selected Fixes" & Editor Drawer**:
   - **`app/lib/gate1-review.ts`**: Added `findingSelectionId`, `extractReviewFindings`, `defaultSelectedFindingIds` (Recommended checked, Optional unchecked), `toggleFindingId`, `selectedPatchFindings`, and `activeReviewNotes`.
   - **`app/components/Gate1ReviewCards.tsx`**: Added accessible checkbox toggles on every finding, `"Apply selected fixes (N)"` button (disabled when `0` selected, loading spinner while pending), and inline error alert support (`"Could not auto-apply fixes — you can still edit manually"`).
   - **`app/components/ScriptEditorModal.tsx`**: Added optional `patchBanner` strip and collapsible `"Review notes (N)"` drawer above the `TextInput`.
   - **`app/components/GateActionBar.tsx` & `app/app/(app)/run/[id].tsx`**: Wired `runs.applyScriptFixes`, programmatic `ScriptEditorModal` opening with `patchedScript`, `"Patched N review fixes — review and tap Save"` banner, and active/unchecked `reviewNotes`.

---

## Prompt Layer Declaration (`PROMPT_LAYERS.md`)

- **Layer 2 (Task prompt)**: Added `buildScriptPatchSystemPrompt(isLong)` in `studio/src/prompts/system-prompts.ts`. Owns only the patching job instructions, delimited-data handling, and output format (no persona, tone, or topic examples).
- **Layer 8 (Stage context)**: `buildScriptPatchUserMessage` passes the script and selected findings inside `<script-data>` and `<findings-data>` delimited blocks (`PROMPT_LAYERS.md` Rule 7), never as rules.
- No other layer duplicates these instructions; verified by `prompt-neutrality.test.ts` and `prompt-index.test.ts`.

---

## Zero Channel-Specific Literals Proof (STATUS rule 4)

```text
git -C "D:/Study Material/7AI-SPRINT7_TASK9_BE_FE" diff origin/main -- studio/src app/ | Select-String -Pattern "niyt|cold open|start to shelf|mary celeste|salarium|denarii|histor" -CaseSensitive:$false
# Exit code 0, 0 matches (and 0 matches across all newly created files)
```

---

## Test Results

- `cd studio && npm run typecheck`: **Passed** (`0` errors)
- `cd studio && npm run lint`: **Passed** (`0` errors, `0` warnings)
- `cd studio && npm run build`: **Passed**
- `cd studio && npx vitest run --maxWorkers=2`: **Passed** (`228` active test files passed, `14` DB-gated skipped; `1888` tests passed, `85` skipped)
- `cd app && npm run typecheck`: **Passed** (`0` errors)
- `cd app && npx eslint .`: **Passed** (`0` errors; `2` pre-existing `@typescript-eslint/array-type` warnings in untouched `app/lib/gate2-packaging.ts`)
- `cd app && npm run build` (`expo export --platform web`): **Passed** (`Exported: dist`)
- `cd studio && npx vitest run --root ../app`: **Passed** (`39` test files passed, `273` tests passed, `0` failed)

---

## Deviations from Spec

1. `runs.applyScriptFixes` accepts `findings: Array<{ title, location?, quote?, suggestedEdit?, explanation }>` per Acceptance Criterion 3 (rather than `findingIndexes` from Success Criterion 2), preventing index misalignment between `review.attention` and `review.optional`.
2. Updated `studio/src/api/routers/runs.run-screen-data.test.ts` mock of `usage-event.repository` to include `insertUsageEvent: vi.fn()` because `studio/src/api/routers/runs.ts` now imports `insertUsageEvent` to book `script-patch` LLM calls.

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Business Logic: Stateless `runs.applyScriptFixes` gated on tenant ownership and `paused_gate1`; original run/stage script remains untouched until the user taps Save in `ScriptEditorModal`.
- Docs Scope & `main` Sync (Hard rules 5 & 6): Verified `task9.md` matches `D:/Study Material/7AI/docs/execution/sprint7/tasks/task9.md`; pulled `origin/main` (0 conflicts); `git diff --name-only origin/main...HEAD -- docs/` lists only `docs/execution/sprint7/tasks/task9.md` and `docs/execution/sprint7/reports/task9.md`.
- Tests: Passing (`app` & `studio` typecheck, lint, build, and full Vitest suites)
- Ready for Integration: Yes
