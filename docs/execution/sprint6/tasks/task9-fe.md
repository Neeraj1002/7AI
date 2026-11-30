# Sprint 6 Task 9 FE: Content Analytics Screen (Rename "Compare"), Preset & Retention Cards, and CSV Export

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only `Task9_FE`'s specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue.

**Objective**: Rename the misleading `"Compare channels"` screen to **`Content analytics`**, surface existing long-form watch/retention metrics alongside Task 9's `dashboard.presets` breakdown (`presetKey`, `3s`/`10s` retention checkpoints, repair spend), and add a zero-native-build **Download CSV** (+ Copy summary) workflow using `expo-web-browser` and a signed `studio` export endpoint.
**Duration**: 1.5 to 2.5 days.
**Depends On**: `Task 9` (`SPRINT6_TASK9_BE` — `dashboard.presets` query and `formatAttributionCsv` / `formatAttributionMarkdown` helpers). Can be drafted against the typed contract, and merges after `Task 9` lands on `main`.
**Owning Component**: Mobile/Web App (`app/`) + lightweight signed HTTP export route in `studio/src/api/`.
**Success Criteria**:
1. User-facing titles and entry links rename `"Compare channels"` → **`"Content analytics"`** (with subtitle `"Channels, formats, presets, and retention"`) while preserving the `/compare` route path so existing navigation/tests do not break.
2. `Videos` mode on `compare.tsx` surfaces `longFormWatch` (`avgViewDurationSec`, `avgViewPercentage`) already returned by `dashboard.comparison`.
3. `compare.tsx` renders a **`By preset`** card consuming `dashboard.presets` (`PRESET`, `n`, `AVG VIEWS`, `3s / 10s` or `RET %`, `REPAIR $`) with an explicit small-sample note (`n < 10`), and gracefully handles an older server that does not yet expose `dashboard.presets`.
4. A **"Download CSV"** action opens a short-lived signed `studio` export URL (`GET /dashboard/presets/export`) via `expo-web-browser` (`Content-Disposition: attachment`), with a **"Copy summary"** fallback via `expo-clipboard` — requiring **zero** new native Expo dependencies (OTA-updatable).
5. `app` typecheck, lint, web build, and tests + `studio` typecheck, lint, build, and route tests pass.

---

## Task Requirement

### Context
1. Today [dashboard.tsx](file:///D:/Study%20Material/7AI/app/app/(app)/(tabs)/dashboard.tsx#L267-L298) only shows `views`, `likes`, `comments`, and a raw `views` `LineChart`, while deep breakdowns already live on [compare.tsx](file:///D:/Study%20Material/7AI/app/app/(app)/compare.tsx) (`Shorts | Videos`, `By format`, `By curiosity device`).
2. Calling that screen `"Compare channels"` is outdated: it now compares **formats, curiosity devices, presets, and retention**, not just two channels.
3. `dashboard.comparison` already returns `longFormWatch` (`dashboard.types.ts:70-86`), yet `compare.tsx` ignores it.
4. `app/package.json` does **not** include `expo-file-system` or `expo-sharing`, so adding native file-sharing would force a new native EAS binary build. Using `expo-web-browser` (already installed) against a signed HTTP `Content-Disposition: attachment` endpoint—matching `studio/src/api/video-route.ts`'s `verifyThumbnailLinkToken` pattern—works on iOS, Android, and Web via an OTA update.

### Acceptance Criteria
- [ ] All user-facing `"Compare channels"` labels in `dashboard.tsx` and `compare.tsx` are renamed to **`Content analytics`** (preserving internal `/compare` route path).
- [ ] `Videos` view on `compare.tsx` displays `avgViewDurationSec` and `avgViewPercentage` (`—` when null, never fabricated `0`).
- [ ] `By preset` card displays all presets from `dashboard.presets` (`history`, `story-first`, `explainer`, `puzzle-reveal`, `neutral`) with `n`, `AVG VIEWS`, `RET %` / `3s · 10s`, and `REPAIR $`.
- [ ] Older-server safety: if `dashboard.presets` is absent/404, `compare.tsx` still renders channels, formats, and devices without blanking the screen (same pattern as `dashboard.gates` in `dashboard.tsx:65`).
- [ ] `GET /dashboard/presets/export` verifies either session/ops auth or a signed short-lived tenant-scoped token (`verifyExportLinkToken`), supports `format=csv` (default) and `format=json`, and sets `Content-Disposition: attachment; filename="7ai-preset-analytics.csv"`.
- [ ] **"Download CSV"** button in `compare.tsx` requests a signed URL and opens it via `expo-web-browser`; **"Copy summary"** copies `formatAttributionMarkdown` text via `expo-clipboard` and shows inline confirmation.
- [ ] No new native dependencies added to `app/package.json`.
- [ ] No channel-specific literal added to code (`STATUS` rule 4).

---

## Before Editing the App — Walk the Existing UI

Inspect and record a short inventory in your report (`docs/execution/sprint6/reports/task9-fe.md`) before editing:
- `app/app/(app)/(tabs)/dashboard.tsx` (lines 310–316: link to `/compare`)
- `app/app/(app)/compare.tsx` (full file: `SegmentedControl`, `By format` table, `By curiosity device` table, styles)
- `app/app/(app)/_layout.tsx` (line 31: `<Stack.Screen name="compare" />`)
- `app/lib/compare.ts` and `app/lib/packaging.ts` (`dashIfNull`, `watchTime`, `compactNumber`)
- `studio/src/api/video-route.ts` (lines 72–95: signed token link verification pattern) and `studio/src/auth/` (how `signThumbnailLinkToken` / `verifyThumbnailLinkToken` work).

---

## Schema Impact

**No schema changes.**

---

## Business Logic / State Transition

No pipeline state-machine changes. Read-only analytics queries and a tenant-scoped signed export endpoint.

---

## Implementation

### R1. Signed Export Endpoint & Export Link Query (`studio/`)

#### Where
- `studio/src/auth/` (add `signExportLinkToken` / `verifyExportLinkToken` following the exact HMAC/JWT pattern of `signThumbnailLinkToken` / `verifyThumbnailLinkToken`, scoping `{ tenantId, channelId?, videoKind?, format }`)
- `studio/src/api/routers/dashboard.ts` (add `presetExportLink` query returning `{ urlPath: string }` when auth is configured, plus `markdownSummary` or `dashboard.presets` summary)
- `studio/src/api/dashboard-export-route.ts` *(new Fastify route, registered in `studio/src/api/server.ts` alongside `registerVideoRoute`)*

#### Fix
1. Register `GET /dashboard/presets/export` accepting query params `{ format?: 'csv' | 'json', videoKind?: 'short' | 'long', channelId?: string, t?: string }`.
2. Authorize via **either**:
   - Valid `t` token (`verifyExportLinkToken(t)` matching `tenantId`, `channelId`, `videoKind`, `format`), **or**
   - Valid `Authorization` header (`resolveRequestIdentity` session tenant or ops token).
   - Return `401` / `404` without leaking cross-tenant data when unauthorized or mismatched.
3. Call `getPresetAttributionDashboard(tenantId, { channelId, videoKind })` and format using Task 9's `formatAttributionCsv` (default) or JSON:
   - Headers: `Content-Type: text/csv; charset=utf-8` (or `application/json`) and `Content-Disposition: attachment; filename="7ai-preset-analytics.csv"`.
4. Add `dashboard.presetExportLink` tRPC query in `dashboard.ts` so the app can obtain a signed 1-hour URL path (and combine with `apiUrl` from `useAuth()`).

#### Verify
- Route tests verifying:
  - Cross-tenant token or missing auth is rejected.
  - Valid signed token downloads CSV with expected headers, `Content-Disposition: attachment`, and Task 9 attribution columns (`presetKey`, `videoKind`, `runId`, `views`, `watchTimeMinutes`, `retentionPct`, `at3s`, `at10s`, `at30s`, `repairCount`, `repairCostUsd`).

---

### R2. Rename "Compare channels" → "Content analytics" (`app/`)

#### Where
- `app/app/(app)/(tabs)/dashboard.tsx`
- `app/app/(app)/compare.tsx`
- `app/lib/compare.ts`

#### Fix
1. In `dashboard.tsx:313`, change link text `"Compare channels ›"` to **`"Content analytics ›"`** (keep `router.push('/compare')` unchanged so `/compare` route compatibility stays intact).
2. In `compare.tsx:116`, change `<Screen variant="stack" title="Compare channels" subtitle="Views, likes, comments — not revenue">` to:
   - `title="Content analytics"`
   - `subtitle="Channels, formats, presets, and retention"`
3. Update `app/lib/compare.ts` helper comments/labels if any refer to `"Compare channels"`.

---

### R3. Surface Long-Form Watch Metrics + `By preset` Card + Download/Copy Actions (`app/`)

#### Where
- `app/app/(app)/compare.tsx`
- `app/lib/compare.ts` (pure formatting helpers for preset labels, retention %, currency `$0.00`, and small-sample badge)
- `app/lib/compare.test.ts`

#### Fix
1. **Surface `longFormWatch` in `Videos` mode (`compare.tsx`):**
   - When `kind === 'long'`, show average watch duration (`watchTime(avgViewDurationSec)`) and average view percentage (`retentionPct`) on channel summary tiles / `By format` rows where `longFormWatch` is non-null (`—` when null).
2. **Add `By preset` card (`compare.tsx`):**
   - Query `trpc.dashboard.presets.queryOptions({ videoKind: kind })` **independently** (never gating the whole screen's loading/error state on it, so an older server without `dashboard.presets` leaves the rest of the screen working).
   - Render a clean mobile-width table: `PRESET`, `n`, `AVG VIEWS`, `RET %` (or `3s / 10s`), `REPAIR $`.
   - Use plain human-readable labels for preset keys (`History`, `Story first`, `Explainer`, `Puzzle & Reveal`, `Neutral`) via a pure helper in `app/lib/compare.ts`.
   - Include a clear muted note below the table whenever any preset has `n < 10`: `"Presets with fewer than 10 videos are early hints only."`
3. **Add Download CSV & Copy Summary actions (`compare.tsx`):**
   - Place a compact action row at the top or bottom of the `By preset` card (using existing `SecondaryButton` from `app/components/Buttons.tsx`):
     - **"Download CSV"**: fetches/uses `presetExportLink` (for current `kind`), builds `${apiUrl}${urlPath}`, and opens it with `WebBrowser.openBrowserAsync(fullUrl)` (`expo-web-browser`). Show inline error text if unavailable or `apiUrl` is missing.
     - **"Copy summary"**: copies the server-formatted summary (or formatted preset table text) via `Clipboard.setStringAsync(...)` (`expo-clipboard`) and shows a brief `"Copied"` state.
4. **Keep mobile layout clean:**
   - Do **not** add per-video retention line charts inside `compare.tsx`; keep per-video curves in the CSV export.
   - Verify no horizontal overflow at narrow phone width (`~360px`).

#### Verify
- Unit tests in `app/lib/compare.test.ts`:
  - Preset label mapping (`history`, `story-first`, `explainer`, `puzzle-reveal`, `neutral`, unknown fallback).
  - Null/missing retention & repair-cost formatting (`—`, never `0` or `NaN`).
- Screen/component verification:
  - Test both `Shorts` and `Videos` segments, empty state, older-server fallback (`presets` unavailable), and Download CSV / Copy summary action states (including pending/error states).

---

## Not in this task

- **Adding `expo-file-system` or `expo-sharing`** (would require a new native EAS binary build).
- **Per-video interactive retention curve charts on mobile** (belongs in desktop CSV analysis).
- **Changing backend retention ingestion or `dashboard.presets` aggregation** (owned by `Task 9`).

---

## Testing

### Test Commands
From `studio/`:
```bash
npm run typecheck
npm run lint
npm run build
npx vitest run src/api/
```
From `app/`:
```bash
npm run typecheck
npm run lint
npx vitest run
```

### Expected Results
- Both `studio` and `app` pass `typecheck`, `lint`, and tests with 0 errors.
- Export route tests prove tenant isolation, signed-token validation, and `Content-Disposition: attachment` CSV output.
- Visual check (Expo Web / device preview at phone width) confirms `"Content analytics"` title, `Videos` watch metrics, `By preset` table alignment with no clipped columns, and working Download CSV / Copy summary controls.

---

## Report

Write your completion report at: `docs/execution/sprint6/reports/task9-fe.md` (following `TASK_TEMPLATE.md` + Hard rules 5, 6, 7, 9). Include:
1. Branch name (`SPRINT6_TASK9_FE`), worktree path (`D:\Study Material\7AI-SPRINT6_TASK9_FE`), PR number, and task doc commit/revision (`r1`).
2. Pre-edit UI inventory table.
3. Export route security & CSV header verification.
4. Screenshots or web-preview verification of `Dashboard` link + `Content analytics` (`Shorts` & `Videos`) at phone width.
5. Exact test/typecheck/lint commands and results.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/execution/sprint6/tasks/task9.md`
- `app/app/(app)/(tabs)/dashboard.tsx` · `app/app/(app)/compare.tsx` · `app/lib/compare.ts`
- `studio/src/api/video-route.ts` · `studio/src/api/routers/dashboard.ts`

---

## Revision log
- r1, 2026-11-29: first issue. Renames "Compare channels" to "Content analytics", surfaces long-form watch metrics and Task 9's `By preset` attribution card, and adds OTA-compatible CSV download via `expo-web-browser` + signed `studio` export route.
