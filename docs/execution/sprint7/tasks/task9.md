# Sprint 7 Task 9: Gate 1 One-Tap "Apply Selected Fixes" & Script Editor Reference Drawer

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 9's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-01, first issue.

**Objective**: Eliminate the mobile friction of manually hunting through scripts to apply `Script Review` suggestions at Gate 1 by: (1) adding per-finding selection checkboxes on `Gate1ReviewCards.tsx` (Recommended findings pre-checked, Optional findings unchecked), (2) adding a bounded `runs.applyScriptFixes` backend endpoint that patches *only* the selected findings into the current script draft and opens `ScriptEditorModal` pre-filled with the patched text, and (3) adding a collapsible `"Review notes"` reference drawer inside `ScriptEditorModal.tsx` for manual tweaks.
**Duration**: 2 to 3 days (frontend + backend engineer; offline unit + mock LLM patch tests).
**Depends On**: `main` (Gate 1 review cards + `ScriptEditorModal`).
**Owning Component**: Gate 1 UI (`app/components/Gate1ReviewCards.tsx`, `app/components/GateActionBar.tsx`, `app/components/ScriptEditorModal.tsx`, `app/app/(app)/run/[id].tsx`), Runs API (`studio/src/api/routers/runs.ts`), Script Patcher (`studio/src/agents/script-generation/`).
**Success Criteria**:
1. Every finding card in `Gate1ReviewCards.tsx` has a clean selection toggle: **Recommended changes** default to checked, **Optional suggestions** default to unchecked.
2. Tapping **"Apply selected fixes"** calls `runs.applyScriptFixes({ runId, findingIndexes })`, which applies *only* the selected `suggestedEdit` / `explanation` instructions to the current script draft while preserving all unrelated lines verbatim, and opens `ScriptEditorModal` pre-loaded with the patched script so the creator can review and save/approve immediately.
3. `ScriptEditorModal.tsx` includes a collapsible **"Review notes"** strip at the top showing any active/unchecked findings so manual editing never requires closing the modal.
4. Zero channel-specific literals exist in code (`STATUS` rule 4), and `npm run typecheck`, `npm run lint`, `npm run build`, plus focused and full `app` + `studio` test suites pass.

---

## Task Requirement

### Context
`Script Review` (`S6T6`) produces highly accurate findings with `quote`, `location`, `briefDetail`, and `suggestedEdit`. However, because `suggestedEdit` is phrased as editorial guidance (e.g., *"Plant the silver earlier: 'He had sent messengers...'"*), `Gate 1` currently forces the user to tap `Edit script`, scroll a plain text box on a phone screen, locate each line, and retype/paste the edits manually.

### Acceptance Criteria
- [ ] `Gate1ReviewCards.tsx` accepts `selectedFindingIds` / `onToggleFinding` (or manages selection state lifted to `run/[id].tsx`), pre-checking hard/recommended findings and leaving optional suggestions unchecked by default.
- [ ] `GateActionBar.tsx` (or `Gate1ReviewCards.tsx`) exposes an **"Apply selected fixes (N)"** button when `N > 0` and the run is at `paused_gate1`.
- [ ] Backend `studio/src/api/routers/runs.ts` adds `applyScriptFixes` (`{ runId, findings: Array<{ title, location?, quote?, suggestedEdit?, explanation }> }`) with tenant ownership check, calling a pure helper in `studio/src/agents/script-generation/` (`patchScriptFromFindings`, Layer 2 prompt) that returns `{ patchedScript: string }` without modifying database state until the user explicitly saves in `ScriptEditorModal` (or approves Gate 1).
- [ ] On success, `run/[id].tsx` opens `ScriptEditorModal` pre-filled with `patchedScript` (and shows a subtle banner `"Patched N review fixes — review and tap Save"`).
- [ ] `ScriptEditorModal.tsx` renders a collapsible `"Review notes"` header drawer listing the findings so the user can reference them while editing manually.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**
`runs.applyScriptFixes` returns `{ patchedScript }` to the client; the user's existing `Edit script -> Save` (`runs.gate1` `'edit'` / `'approve'`) flow persists the final script as today.

---

## Business Logic / State Transition

### What this task implements
A stateless, user-initiated script-patching helper (`runs.applyScriptFixes`) callable only when `run.status === 'paused_gate1'` and owned by the authenticated tenant.

### Preconditions
- `run.status === 'paused_gate1'` with a completed `script_generation` output and `script_review` findings.

### Postconditions
- `ScriptEditorModal` opens with `patchedScript` ready to save or further edit; if the user cancels the modal, the original script on the run remains completely untouched.

### Failure Modes & Handling
- **LLM patch call fails or returns empty text:** Surface a clear inline error banner on Gate 1 (`"Could not auto-apply fixes — you can still edit manually"`) without altering run status or losing selection state.
- **No findings selected (`N === 0`):** Disable `"Apply selected fixes"` button cleanly.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `app/components/Gate1ReviewCards.tsx`, `app/lib/gate1-review.ts`, `app/components/GateActionBar.tsx`, `app/components/ScriptEditorModal.tsx`.
2. `app/app/(app)/run/[id].tsx` (how `Gate1ReviewCards`, `ScriptEditorModal`, and `gate1` mutations are wired).
3. `studio/src/api/routers/runs.ts` (Gate 1 tenant check and `gate1` mutation) and `studio/src/llm/` (`purpose` selection for fast script patching).

---

### R1. Backend `patchScriptFromFindings` & `runs.applyScriptFixes`

#### Where
- `studio/src/agents/script-generation/patch.ts` *(new pure helper + `callLLM` wrapper)*
- `studio/src/api/routers/runs.ts`

#### Fix
1. Implement `patchScriptFromFindings({ script, findings, isLong })`:
   - **Layer 2** system prompt: instructs the LLM to apply *only* the supplied findings (`location`, `quote`, `suggestedEdit`, `explanation`) to `script`, preserving all other sentences, chapter headings (`## Chapter`), and wording verbatim, returning raw patched script text (no markdown commentary).
   - Guard against empty/truncated output (if `patchedScript.trim().length < script.trim().length * 0.4`, throw `NonTransientStageError`).
2. Add `applyScriptFixes` protected procedure in `studio/src/api/routers/runs.ts` enforcing tenant ownership and `run.status === 'paused_gate1'`.

#### Verify
- Unit test in `studio/src/agents/script-generation/patch.test.ts` with stubbed `callLLM`: verifies Layer 2 prompt wraps findings as delimited data (`PROMPT_LAYERS.md` Rule 7), preserves `## Chapter` structure on Long-form, and rejects truncated outputs.

---

### R2. Gate 1 Finding Checkboxes, "Apply Selected Fixes" & Editor Drawer

#### Where
- `app/components/Gate1ReviewCards.tsx`
- `app/components/GateActionBar.tsx`
- `app/components/ScriptEditorModal.tsx`
- `app/app/(app)/run/[id].tsx`

#### Fix
1. Add selectable checkboxes to each finding in `Gate1ReviewCards.tsx` (Recommended findings checked by default; Optional suggestions unchecked by default).
2. Add **"Apply selected fixes (N)"** action (disabled + spinner while `applyScriptFixes` is pending) that calls `trpc.runs.applyScriptFixes`, then opens `ScriptEditorModal` with `initialText = patchedScript`.
3. Add an optional `reviewNotes?: Array<{ title: string; suggestedEdit?: string; explanation: string }>` prop to `ScriptEditorModal.tsx` rendered as a collapsible `"Review notes"` drawer above the `TextInput`.

#### Verify
- Component/unit tests in `app/` verifying:
  - Recommended findings initialize checked and Optional suggestions initialize unchecked.
  - `"Apply selected fixes"` button is disabled when `0` findings are selected and opens `ScriptEditorModal` with the returned `patchedScript`.
  - `ScriptEditorModal` renders the collapsible `"Review notes"` drawer when `reviewNotes` is non-empty.

---

## Testing

1. `npm run typecheck` (`studio` and `app`)
2. `npm run lint`
3. `npm run build`
4. Full `app` and `studio` Vitest suites.
