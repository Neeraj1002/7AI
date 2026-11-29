# Sprint 6 Task 9 FE: Content Analytics Screen (Rename "Compare"), Preset & Retention Cards, and CSV Export

**Date**: 2026-11-29
**Status**: Complete
**Branch / worktree / PR**: `SPRINT6_TASK9_FE` / `D:\Study Material\7AI-SPRINT6_TASK9_FE` / PR #169 (`https://github.com/Neeraj1002/7AI/pull/169`)
**Task doc**: committed in `5b9e357`; revisions picked up: `r1` (identical to source)
**Files Created**: 3 (`studio/src/api/dashboard-export-route.ts`, `studio/src/api/dashboard-export-route.test.ts`, `docs/execution/sprint6/reports/task9-fe.md`)
**Files Modified**: 9 (`studio/src/auth/jwt.ts`, `studio/src/auth/index.ts`, `studio/src/api/server.ts`, `studio/src/api/routers/dashboard.ts`, `studio/src/api/routers/dashboard.presets.test.ts`, `app/app/(app)/(tabs)/dashboard.tsx`, `app/app/(app)/compare.tsx`, `app/lib/compare.ts`, `app/lib/compare.test.ts`)
**Tests**: All Passing

---

## Pre-Edit UI & Backend Inventory

| File | Inspected Area | Finding |
| --- | --- | --- |
| `app/app/(app)/(tabs)/dashboard.tsx` | Lines 310–316 (`topRow`) | Rendered `"Compare channels ›"` linking to `/compare`. |
| `app/app/(app)/compare.tsx` | Full file (168 lines) | `SegmentedControl` (`Shorts` / `Videos`), channel cards with `By format` table, `By curiosity device` table, `Screen` title `"Compare channels"` and subtitle `"Views, likes, comments — not revenue"`. Ignored `longFormWatch` in `Videos` mode. |
| `app/app/(app)/_layout.tsx` | Line 31 | `<Stack.Screen name="compare" />` preserves `/compare` route path. |
| `app/lib/compare.ts` & `app/lib/packaging.ts` | Display helpers | `formatLabel`, `compactNumber`, `dashIfNull`, `watchTime`, `deviceLabel`. |
| `studio/src/api/video-route.ts` & `studio/src/auth/jwt.ts` | Lines 72–95 / `signThumbnailLinkToken` | HMAC/JWT signed token with `purpose` claim and 1h TTL, exempted in `server.ts` `onRequest` hook when `?t=` is present, verified in route handler alongside `resolveRequestIdentity`. |

---

## What Was Done

1. **Signed Export Endpoint & Export Link Query (`studio/`)**:
   - Added `signExportLinkToken` and `verifyExportLinkToken` (`purpose: 'preset-export-link'`, 1h TTL) in `studio/src/auth/jwt.ts` and exported them (plus `ExportLinkFormat`) from `studio/src/auth/index.ts`.
   - Created `studio/src/api/dashboard-export-route.ts` registering `GET /dashboard/presets/export` with `format` (`csv` default, `json`), `videoKind` (`short` | `long`), `channelId`, and `t` token support. Authorizes via either a matching signed `t` token or `resolveRequestIdentity` (`Authorization` header), enforces tenant isolation (returning `401` on missing/mismatched/forged auth), and sets `Content-Disposition: attachment; filename="7ai-preset-analytics.csv"` (or `.json`).
   - Exempted `/dashboard/presets/export?...&t=` in `studio/src/api/server.ts`'s `onRequest` hook and registered `registerDashboardExportRoute`.
   - Added `dashboard.presetExportLink` and `markdownSummary` (via `formatAttributionMarkdown`) to `dashboard.presets` in `studio/src/api/routers/dashboard.ts`.

2. **Content Analytics Rename & Attribution UI (`app/`)**:
   - Renamed `"Compare channels ›"` → `"Content analytics ›"` in `app/app/(app)/(tabs)/dashboard.tsx` while keeping `router.push('/compare')`.
   - Updated `app/app/(app)/compare.tsx` title to `"Content analytics"` and subtitle to `"Channels, formats, presets, and retention"`.
   - Surfaced `longFormWatch` (`avgViewDurationSec` via `watchTime`, `avgViewPercentage` via `formatPercent`) in `Videos` mode on both channel summary stats and `By format` rows (`—` when null).
   - Added the `By preset` card querying `trpc.dashboard.presets` independently (so an older server without `dashboard.presets` leaves the rest of the screen working), showing `PRESET`, `n`, `AVG VIEWS`, `RET / 3s·10s`, `REPAIR $`, and the small-sample note `"Presets with fewer than 10 videos are early hints only."` when any preset has `n < 10`.
   - Added **"Download CSV"** (via `expo-web-browser` against the signed `presetExportLink` URL) and **"Copy summary"** (via `copyText` / `expo-clipboard` with inline `"Copied"` state) using zero new native dependencies in `app/package.json`.
   - Added pure formatting helpers and unit tests in `app/lib/compare.ts` and `app/lib/compare.test.ts`.

---

## Export Route Security & CSV Header Verification

- `studio/src/api/dashboard-export-route.test.ts` (5 tests) verifies:
  - Unauthenticated requests without `t` return `401` without querying `getPresetAttributionDashboard`.
  - Valid signed `t` tokens return `200`, `text/csv`, `Content-Disposition: attachment; filename="7ai-preset-analytics.csv"`, and Task 9 CSV columns (`pipelineRunId`, `channelId`, `presetKey`, `presetVersion`, `videoKind`, `ret_3s`, `ret_10s`, `ret_30s`, `repairCount`, `repairCostUsd`).
  - Mismatched `videoKind`/`format` or forged `t` tokens return `401` without leaking data.
  - Session-authenticated `format=json` requests scope to the session's `tenantId` and return `Content-Disposition: attachment; filename="7ai-preset-analytics.json"`.
  - Invalid `format` or `videoKind` query parameters return `400`.

---

## Verification & Channel-Neutrality Check

- **Channel-specific literals (STATUS rule 4)**: No channel names, niche keywords, or channel-specific thresholds were added; all preset labels (`History`, `Story first`, `Explainer`, `Puzzle & Reveal`, `Neutral`) map the backend's universal creative preset keys.
- **Retention-marks scaling**: `formatRetentionMarksPair` in `app/lib/compare.ts` converts `0..1` `audienceWatchRatio` values (`* 100`) before `formatPercent(...)` (e.g., `0.884, 0.71` → `88.4% · 71%`).
- **Web build & 360px phone-width visual check**:
  - `expo export --platform web` bundled `1274` modules cleanly into `dist/`.
  - Verified in headless browser at `360x800` against `http://127.0.0.1:4173` + mock API `http://127.0.0.1:4174`:
    - **Dashboard (`/dashboard`)**: `"Content analytics ›"` link visible (`x: 204.46, y: 72.4, width: 124.34`), `"Compare channels"` absent (`0` matches), zero horizontal overflow (`body` width `360px`). Clicking navigates to `/compare`.
    - **Content analytics — Shorts (`/compare`)**: Title `"Content analytics"`, all 5 presets (`History`, `Story first`, `Explainer`, `Puzzle & Reveal`, `Neutral`) rendered with `74.2%` / `88.4% · 71%` and `$0.04` on `History`, `"Presets with fewer than 10 videos are early hints only."`, `~6px` padding separation between `AVG VIEWS` (`x: 138..190`), `RET / 3s·10s` (`x: 190..260`), and `REPAIR $` (`x: 260..312`), zero horizontal overflow (`360px`). `"Copy summary"` transitioned to `"Copied"`; `"Download CSV"` navigated to `/dashboard/presets/export?format=csv&videoKind=short&t=preview-token` with no error banner.
    - **Content analytics — Videos (`/compare`)**: `Channel Alpha` summary showed `avg watch` `3:35` and `ret %` `48.6%`; `By format` showed `WATCH` (`4:02`, `2:41`) and `RET %` (`51.2%`, `43.4%`); `By preset` updated cleanly with zero horizontal overflow (`360px`).
    - **Older-server fallback (`/__legacy?on=1`)**: Reloading `/compare` when `dashboard.presets` returned 404 rendered `Channel Alpha`, `By format`, and `By curiosity device` cleanly without blanking the screen, while `By preset` was omitted.

---

## Test Results

### `studio/`
- `npm run typecheck` (`tsc --noEmit`): **Passed** (0 errors)
- `npm run lint` (`eslint .`): **Passed** (0 errors)
- `npm run build` (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`): **Passed**
- `npx vitest run src/api/`: **Passed** — `28 passed | 12 skipped (40)` test files, `285 passed | 67 skipped (352)` tests (12 skipped files are Postgres-dependent `.integration.test.ts` / `tenant-isolation.test.ts` suites; `dashboard-export-route.test.ts` 5/5 and `dashboard.presets.test.ts` 2/2 passed).

### `app/`
- `.\node_modules\.bin\tsc --noEmit`: **Passed** (0 errors)
- `npx eslint .`: **Passed** (0 errors; 2 pre-existing warnings in `app/lib/gate2-packaging.ts`, 0 in modified files)
- `npm run build` (`expo export --platform web`): **Passed** (`1274 modules` bundled)
- `cd studio && npx vitest run --root ../app`: **Passed** — `35 passed (35)` test files, `252 passed (252)` tests (`lib/compare.test.ts` 8/8 passed).

---

## Deviations from Spec

- `app/lib/compare.tsx` uses the existing `copyText` helper (`app/lib/copy-text.ts`) which dynamically imports `expo-clipboard` with a `Share.share` fallback, matching the codebase's OTA-safe clipboard pattern.
- `app` lint was run via `npx eslint .` rather than `expo lint` because `expo lint` fails on Windows paths containing spaces (`D:/Study Material/...`).

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Business Logic: Read-only analytics + tenant-scoped signed export
- Tests: Passing
- Ready for Integration: Yes (Hard rule 6 `origin/main` check + PR #169 open for review)
