# Sprint 7 Task 8: `AI + Motion` Visual Labeling, Long-Form Visuals Unlock & Removing `Auto` Option Clutter

**Date**: 2026-12-01
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_TASK8_FE` / `D:/Study Material/7AI-SPRINT7_TASK8_FE` / PR #179 (`https://github.com/Neeraj1002/7AI/pull/179`)
**Task doc**: committed in `f77e443` (`SPRINT7_TASK8_FE_DOC: add task doc`); revisions picked up: `r1` (identical to source)
**Files Created**: 4 (`app/lib/new-brief-options.ts`, `app/lib/new-brief-options.test.ts`, `app/components/NewBriefScreen.test.ts`, `docs/execution/sprint7/reports/task8.md`)
**Files Modified**: 13 (`app/lib/pipeline-options.ts`, `app/app/(app)/new-brief.tsx`, `app/components/EditSettingsSheet.tsx`, `app/app/(app)/channel/[id]/profile.tsx`, `app/app/(app)/run/[id].tsx`, `studio/src/api/routers/channels.ts`, `studio/src/api/routers/runs.ts`, `studio/src/run-pipeline/resolved-options.ts`, `studio/src/run-pipeline/run-settings.ts`, `studio/src/api/routers/channels.default-voice.test.ts`, `studio/src/api/routers/runs.long-form.test.ts`, `studio/src/run-pipeline/resolved-options.test.ts`, `studio/src/run-pipeline/run-settings.test.ts`)
**Tests**: All Passing (`studio`: `226` active test files / `1873` tests passed, `14` DB-gated suites / `85` tests skipped; `app`: `38` test files / `265` tests passed)

---

## R0: Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
| --- | --- | --- |
| `app/lib/pipeline-options.ts` | **Confirmed** | Lines 31 & 48 labeled `'hybrid'` as `'Hybrid (AI + Stock)'`; `useOptionLists()` also read `VISUAL_SOURCE_LABELS`. |
| `app/app/(app)/new-brief.tsx` | **Confirmed + Discrepancy** | Confirmed `'auto'` pills on `Visuals` & `Length`, `'Auto (let the pipeline pick)'` on `Background music`, and disabled Long-form `"AI images"` box with `"Stock footage isn't available for videos."`. Discrepancy: `runs.estimateCost` on the server did not yet accept `visualSource`, so `new-brief.tsx` only keyed estimates on `selectedChannelId \| lengthSec` (fixed in both `runs.ts` and `new-brief.tsx`). |
| `app/components/EditSettingsSheet.tsx` | **Confirmed** | Uses `useOptionLists()` for `visualSources` (`'AI + Motion'`); line 109 fell back to `'Auto'` for `audioLayer`, updated to `'By script mood'`. |
| `app/app/(app)/channel/[id]/profile.tsx` & `studio/src/channel-profile/` | **Confirmed** | `profile.tsx` lines 440 & 448 had `'Leave blank (auto)'` on `Music mood` and `Default visual source`; `studio/src/channel-profile/schema.ts` & `resolve.ts` already supported optional `'hybrid' \| 'stock-footage' \| 'ai-stills'`. |
| `studio/src/api/routers/channels.ts` (lines 51–63) | **Confirmed** | `withHasYoutubeCredential` exposed `defaultVoice` from `resolveChannelConfig({ profile })` and lacked `defaultVisualSource`, `defaultAudioLayer`, and `defaultShortLength`. |
| `studio/src/api/routers/runs.ts` | **Confirmed + Discrepancy** | `runs.create` accepted `'hybrid'` & `'ai-stills'` on Long-form and rejected `'stock-footage'`, but `runs.estimateCost` lacked a `visualSource` input parameter. Also `studio/src/run-pipeline/resolved-options.ts` & `run-settings.ts` omitted `'hybrid': 'AI + Motion'` and coerced Long-form `resolvedOptions.visualSource` to `'ai-stills'`. |

---

## What Was Done

1. **R1 — Rename `'hybrid'` to `'AI + Motion'`**:
   - Updated `VISUAL_SOURCES` and `VISUAL_SOURCE_LABELS` in `app/lib/pipeline-options.ts` from `'Hybrid (AI + Stock)'` to `'AI + Motion'`, and added `HYBRID_VISUAL_HELPER` (`"AI stills with animated cards, maps & charts."`).
   - Added `'hybrid': 'AI + Motion'` to `VISUAL_SOURCE_LABELS` in `studio/src/run-pipeline/resolved-options.ts` and `VISUAL_LABELS` in `studio/src/run-pipeline/run-settings.ts`.
   - Updated `new-brief.tsx` to render `"AI stills with animated cards, maps & charts."` below `Visuals` whenever `'hybrid'` is selected, and updated `app/app/(app)/run/[id].tsx` retry-cap wording so `'hybrid'` does not say `"Stock footage did not match your topic"`.

2. **R2 — Expose Channel Defaults & Remove `'Auto'` Clutter**:
   - **`studio/src/api/routers/channels.ts`**: Updated `withHasYoutubeCredential` to return `defaultVisualSource`, `defaultAudioLayer`, and `defaultShortLength` alongside `defaultVoice` from `resolveChannelConfig({ profile })`.
   - **`app/lib/new-brief-options.ts` & `app/app/(app)/new-brief.tsx`**:
     - Removed `{ value: 'auto', label: 'Auto' }` from Shorts `Visuals` (3 chips: `AI + Motion`, `Stock footage`, `AI images`) and Shorts `Length` (3 chips: `30s`, `45s`, `60s`).
     - Replaced `Voice` `'Channel default (...)'` row/label and `Background music` `'Auto (let the pipeline pick)'` with direct channel-default pre-selection (`selected?.defaultVisualSource ?? 'hybrid'`, `selected?.defaultShortLength ?? 45`, `selected?.defaultVoice ?? 'alloy'`, and `selected?.defaultAudioLayer ?? null`).
     - When `selected?.defaultAudioLayer` is set, `Background music` pre-selects that mood and omits `'By script mood'`; when unset, `'By script mood'` is displayed and offered.
     - Switching channels via `ChannelPickerSheet` clears user overrides so `Visuals`, `Length`, `Voice`, and `Background music` update immediately to the newly selected channel's defaults.
   - **`app/components/EditSettingsSheet.tsx`**: Changed `audioLayer` fallback label from `'Auto'` to `'By script mood'`.
   - **`app/app/(app)/channel/[id]/profile.tsx`**: Removed `'Leave blank (auto)'` from `Default visual source` (now explicitly `AI + Motion` default / `visualSources` options) and replaced `'Leave blank (auto)'` on `Music mood` with `'By script mood'`.

3. **R3 — Unlock Long-Form `Visuals` Selector (`new-brief.tsx`, `runs.ts`, `resolved-options.ts`)**:
   - Enabled a 2-option `SegmentedControl` (`AI + Motion` | `AI images`, excluding `'stock-footage'`) for Long-form `New brief`, removing the disabled `"AI images"` box and `"Stock footage isn't available for videos."` copy.
   - Coerced channel/prior `'stock-footage'` to `'hybrid'` when `isLong` is true, and sent explicit `visualSource` on `runs.create` for both Long-form and Shorts.
   - Added optional `visualSource: z.enum(VISUAL_SOURCES).optional()` to `runs.estimateCost` (rejecting `'stock-footage'` for `'long'` and passing `visualSource` into `estimateRunCost`), wired `visualSource` into `new-brief.tsx`'s `estimateKey` and `runs.estimateCost` query so `Estimated cost` updates live when toggling `AI + Motion` vs. `AI images`, and updated `buildResolvedOptions` (`resolved-options.ts`) so Long-form `'hybrid'` resolves to `{ value: 'hybrid', label: 'AI + Motion' }`.

---

## Prompt Layer Declaration (`PROMPT_LAYERS.md`)

No LLM prompt text was modified in this task (`studio/src/prompts/` untouched; only **Layer 7: Run options** UI/API selection and labels were updated).

---

## Zero Channel-Specific Literals Proof (STATUS rule 4)

```text
git -C "D:\Study Material\7AI-SPRINT7_TASK8_FE" diff origin/main -- studio/src app/ | Select-String -Pattern "niyt|cold open|start to shelf|mary celeste|salarium|denarii|histor" -CaseSensitive:$false
# Exit code 0, 0 matches
```

---

## Test Results

- `cd studio && npm run typecheck`: **Passed** (`0` errors)
- `cd studio && npm run lint`: **Passed** (`0` errors, `0` warnings)
- `cd studio && npm run build`: **Passed**
- `cd studio && npx vitest run --maxWorkers=2`: **Passed** (`226` active test files passed, `14` DB-gated skipped; `1873` tests passed, `85` skipped)
- `cd app && npm run typecheck`: **Passed** (`0` errors)
- `cd app && npx eslint .`: **Passed** (`0` errors; `2` pre-existing `@typescript-eslint/array-type` warnings in untouched `app/lib/gate2-packaging.ts`; `expo lint` wrapper hits a Windows space-in-path CLI argument split on `"D:/Study"` so `npx eslint .` was run directly)
- `cd app && npm run build` (`expo export --platform web`): **Passed** (`Exported: dist`)
- `cd studio && npx vitest run --root ../app`: **Passed** (`38` test files passed, `265` tests passed, `0` failed)

---

## Deviations from Spec

1. `runs.estimateCost` (`studio/src/api/routers/runs.ts`) did not accept `visualSource`, and `resolved-options.ts` / `run-settings.ts` lacked `'hybrid': 'AI + Motion'` (with `resolved-options.ts` forcing Long-form `visualSource` to `'ai-stills'`). Extended all three so Long-form `AI + Motion` vs. `AI images` updates `Estimated cost` live and records accurately in `resolvedOptions` and `settingsChanges`.
2. Added `defaultShortLength` alongside `defaultVisualSource` and `defaultAudioLayer` on `channels.list` / `channels.get` (`channels.ts`) so `New brief` initializes Shorts `Length` directly from the channel profile's `script.targetSeconds` (falling back to `45`).
3. `app` `npm run lint` (`expo lint`) splits `D:/Study Material/...` on the space in Windows; verified ESLint cleanly with `cd app && npx eslint .`.

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Business Logic: Matches spec (explicit `visualSource` on Long-form & Shorts, channel defaults exposed from `resolveChannelConfig`, zero `'auto'` / `'Hybrid (AI + Stock)'` / `'Leave blank (auto)'` clutter)
- Docs Scope & `main` Sync (Hard rules 5 & 6): Verified `task8.md` matches `D:/Study Material/7AI/docs/execution/sprint7/tasks/task8.md`; pulled `origin/main` (already up to date, 0 conflicts); `git diff --name-only origin/main...HEAD -- docs/` lists only `docs/execution/sprint7/tasks/task8.md` and `docs/execution/sprint7/reports/task8.md`
- Tests: Passing (`app` & `studio` typecheck, lint, build, and full Vitest suites)
- Ready for Integration: Yes
