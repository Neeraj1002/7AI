# Sprint 7 Task 8: `AI + Motion` Visual Labeling, Long-Form Visuals Unlock & Removing `Auto` Option Clutter

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 8's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-01, first issue.

**Objective**: Align the mobile app (`app/`) and backend (`studio/`) with 7AI's post-Sprint-7-Task-7 visual strategy by: (1) renaming `'hybrid'` from `'Hybrid (AI + Stock)'` to **`'AI + Motion'`** everywhere, (2) unlocking the `Visuals` selector on **Long-form** New Brief (`'hybrid'` `AI + Motion` vs. `'ai-stills'` `AI images`) with live cost-estimate updates, and (3) removing redundant `'Auto'` / `'Leave blank (auto)'` options across `New brief`, `EditSettingsSheet`, and `Content profile`, pre-selecting the channel's configured defaults directly.
**Duration**: 2 to 3 days (frontend + light backend engineer; offline unit + typecheck/lint/build).
**Depends On**: `main` (post-`PR #177`).
**Owning Component**: App Options & Screens (`app/lib/pipeline-options.ts`, `app/app/(app)/new-brief.tsx`, `app/app/(app)/channel/[id]/profile.tsx`, `app/components/EditSettingsSheet.tsx`), Channels API (`studio/src/api/routers/channels.ts`), Runs API (`studio/src/api/routers/runs.ts`).
**Success Criteria**:
1. `'hybrid'` renders as **`AI + Motion`** across `New brief`, `EditSettingsSheet`, and `Content profile`, with a concise 1-line helper hint (*"AI stills with animated cards, maps & charts."*).
2. Long-form `New brief` lets the user choose between **`AI + Motion`** (`hybrid`) and **`AI images`** (`ai-stills`), excludes `'stock-footage'`, removes the outdated `"Stock footage isn't available for videos."` note, sends `visualSource` on `runs.create`, and updates `Estimated cost` live.
3. `studio/src/api/routers/channels.ts` exposes `defaultVisualSource` and `defaultAudioLayer` alongside `defaultVoice` from `resolveChannelConfig`, and `New brief` pre-selects the channel's configured defaults directly without redundant `'Auto'` pills on `Visuals`, `Length`, `Voice`, or `Background music` (when the channel defines a mood).
4. `Content profile` (`Default visual source`) replaces `'Leave blank (auto)'` with explicit selection (`AI + Motion` or `AI images` default).
5. Zero channel-specific literals exist in code (`STATUS` rule 4), and `npm run typecheck`, `npm run lint`, `npm run build`, and `app` + `studio` test suites pass.

---

## Task Requirement

### Context
Live testing of the mobile UI after Sprint 7 Task 7 revealed three UX mismatches:
1. **Misleading label (`Hybrid (AI + Stock)`):** `app/lib/pipeline-options.ts:31,48` still labels `'hybrid'` as `'Hybrid (AI + Stock)'`, implying every hybrid video uses stock footage—even though Task 7 demoted stock footage to an optional B-roll supplement behind AI stills and 2D motion graphics.
2. **Long-form locked out of `AI + Motion` (`new-brief.tsx:255-256,464-466`):** `new-brief.tsx` hardcodes Long-form to a disabled `"AI images"` display with `"Stock footage isn't available for videos."` and omits `visualSource` when submitting Long-form runs, preventing users from selecting `hybrid` (`AI + Motion`) for Long-form.
3. **`Auto` option clutter (`new-brief.tsx`, `profile.tsx`):** `Visuals` on Shorts shows 4 chips (`Auto`, `Hybrid`, `Stock`, `AI images`), `Length` shows 4 chips (`30s`, `45s`, `60s`, `Auto`), `Background music` defaults to `'Auto (let the pipeline pick)'`, and `Content profile` shows `'Leave blank (auto)'`. Pre-selecting the channel's actual default directly eliminates screen crowding and makes active settings immediately obvious.

### Acceptance Criteria
- [ ] `VISUAL_SOURCES` and `VISUAL_SOURCE_LABELS` in `app/lib/pipeline-options.ts` (and any Content Profile label mapping) label `'hybrid'` as `'AI + Motion'`.
- [ ] Long-form `New brief` (`new-brief.tsx`) renders a 2-option `Visuals` selector (`AI + Motion` | `AI images`), removes `"Stock footage isn't available for videos."`, passes `visualSource` to `runs.create`, and updates `estimateRunCost` when toggled.
- [ ] `studio/src/api/routers/channels.ts` returns `defaultVisualSource` and `defaultAudioLayer` (matching `defaultVoice` from `resolveChannelConfig({ profile })`).
- [ ] `new-brief.tsx` removes `{ value: 'auto', label: 'Auto' }` from **Visuals** and **Length**, initializing `visual`, `length`, `voice`, and `music` directly to the selected channel's defaults (falling back to `'hybrid'` / `45` / `'alloy'` only when unset; for `Background music`, pre-select the channel's `defaultAudioLayer` directly when set, and only show `'By script mood'` if the channel has no default mood).
- [ ] `Content profile` (`profile.tsx` + profile schema/sheet) removes `'Leave blank (auto)'` from `Default visual source` and defaults explicitly to `'hybrid'` (`AI + Motion`) or `'ai-stills'` (`AI images`).
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**

---

## Business Logic / State Transition

### What this task implements
Exposes resolved channel visual/audio defaults on `channels.list` / `channels.get`, removes UI `'auto'` sentinel clutter, and passes explicit `visualSource` on Long-form `runs.create`.

### Preconditions
- Backend `long-form.ts` and `state-machine.ts` accept `visualSource: 'hybrid' | 'ai-stills'` (from Sprint 7 Tasks 1 & 7).

### Postconditions
- Every `New brief` submission sends an explicit, non-`'auto'` `visualSource` (and `voice`, `targetDurationSec` for Shorts, `audioLayer` when channel default exists).
- Switching channels on `New brief` updates the pre-selected `Visuals`, `Voice`, and `Background music` defaults to match the newly selected channel.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `app/lib/pipeline-options.ts`, `app/app/(app)/new-brief.tsx`, `app/components/EditSettingsSheet.tsx`.
2. `app/app/(app)/channel/[id]/profile.tsx` and the channel-profile field schema (`studio/src/channel-profile/`).
3. `studio/src/api/routers/channels.ts` (lines 48–75) and `studio/src/api/routers/runs.ts` (`runs.create` validation for Long-form `visualSource`).

---

### R1. Rename `'hybrid'` to `'AI + Motion'`

#### Where
- `app/lib/pipeline-options.ts`
- `app/app/(app)/channel/[id]/profile.tsx` *(and any shared label map found in `R0`)*
- `app/components/EditSettingsSheet.tsx`

#### Fix
1. Replace `'Hybrid (AI + Stock)'` with `'AI + Motion'` in `VISUAL_SOURCES` and `VISUAL_SOURCE_LABELS` (`pipeline-options.ts`) and any duplicate label list in `profile.tsx` / `studio/src/channel-profile/`.
2. Under the `Visuals` selector on `new-brief.tsx`, show a subtle 1-line helper caption when `'hybrid'` is selected: `"AI stills with animated cards, maps & charts."`

#### Verify
- Grep across `app/` and `studio/` confirms zero remaining occurrences of `'Hybrid (AI + Stock)'`.

---

### R2. Expose Channel Defaults & Remove `'Auto'` Clutter

#### Where
- `studio/src/api/routers/channels.ts`
- `app/app/(app)/new-brief.tsx`
- `app/app/(app)/channel/[id]/profile.tsx`
- `app/components/EditSettingsSheet.tsx`

#### Fix
1. **Backend (`channels.ts`):** Add `defaultVisualSource` and `defaultAudioLayer` (sourced from `resolveChannelConfig({ profile })`, matching `defaultVoice`) to the channel response shape.
2. **New Brief (`new-brief.tsx`):**
   - Remove `{ value: 'auto', label: 'Auto' }` from `Visuals` (`line 472`) and `Length` (`line 448`).
   - Initialize `visual` from `params.visualSource ?? selected?.defaultVisualSource ?? 'hybrid'` (and sync when the user switches channels unless manually overridden).
   - Initialize `length` from `LENGTHS` (`selected?.defaultShortLength ?? 45`).
   - For `Background music`: if `selected?.defaultAudioLayer` is set, pre-select it directly (displaying e.g. `Calm`, not `Auto (let the pipeline pick)`); if unset, display `'By script mood'`.
3. **Content Profile (`profile.tsx`):** Remove `'Leave blank (auto)'` from `Default visual source` (and any other field using an unnecessary `'Leave blank (auto)'` option where a clear default exists).

#### Verify
- Unit/component tests in `app/` verifying:
  - Shorts `Visuals` renders 3 chips (`AI + Motion`, `Stock footage`, `AI images`) with zero `Auto` chip.
  - Shorts `Length` renders 3 chips (`30s`, `45s`, `60s`) with zero `Auto` chip.
  - Switching channels updates pre-selected defaults cleanly.

---

### R3. Unlock Long-Form `Visuals` Selector (`new-brief.tsx` + `runs.ts`)

#### Where
- `app/app/(app)/new-brief.tsx`
- `studio/src/api/routers/runs.ts` *(verify Long-form accepts `'hybrid'` and `'ai-stills'`)*

#### Fix
1. When `isLong` is `true`, render `ChipRow` / `SegmentedControl` for `Visuals` with `VISUAL_SOURCES.filter(v => v.value !== 'stock-footage')` (`AI + Motion` | `AI images`), removing the disabled static `"AI images"` box and `"Stock footage isn't available for videos."` text.
2. Send `visualSource: visual` on `runs.create` for both Long-form and Shorts (only rejecting `'stock-footage'` on Long-form), and pass `visualSource: visual` into `estimateRunCost` so the cost preview reflects the selected mode.

#### Verify
- Test in `app/` verifying Long-form `New brief` shows `AI + Motion` and `AI images` (not `Stock footage`) and passes `visualSource` in the `runs.create` payload.

---

## Testing

1. `npm run typecheck` (`studio` and `app`)
2. `npm run lint`
3. `npm run build`
4. Full `app` and `studio` Vitest suites.
