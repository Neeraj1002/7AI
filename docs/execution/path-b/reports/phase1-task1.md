# Path B Phase 1 Task 1: Headless Explainer Benchmark Harness & Baseline Capture

**Date**: 2026-12-11
**Status**: Complete (pending Founder watch grading in `docs/NORTH_STAR.md` §4 and PR review)
**Branch / worktree / PR**: `PATH_B_P1_T1_BE` / `D:\Study Material\7AI\.claude\worktrees\PATH_B_P1_T1_BE` / Draft PR opened after push (see final summary)
**Task doc**: committed in `d2af8f7`; revisions picked up: `r1` (matches source SHA-256 identically)
**Files Created**: 5 (`studio/scripts/benchmark-explainer.ts`, `studio/data/benchmarks/briefs/B1-mexico-city.txt`, `B2-netherlands.txt`, `B3-panama.txt`, `docs/execution/path-b/reports/phase1-task1.md`)
**Files Modified**: 3 (`.gitignore`, `studio/src/intake/brief-sections.ts`, `studio/src/intake/brief-sections.test.ts`)
**Tests**: Passing (`npm run typecheck`, `npm run lint`, `npm run build`, `vitest`, direct `tsc --noEmit` on CLI script, `--stub` E2E, and `--from-stage` replay)

---

## What Was Done

1. **R0 — Code Inspection (`Confirmed / Discrepancy / Unknown`):**

| Area | Status | Observation |
|---|---|---|
| `studio/scripts/long-form-real-run.ts` | Confirmed | Imports `createRun`, `runIntakeStage`, `runScriptGenerationStage`, `runScriptReviewStage`, `runVideoGenerationStage`, `runVideoReviewStage` from `state-machine.ts`; writes synthetic `gate1` approval directly to Postgres and uses hardcoded Eiffel Tower test briefs (`lines 21-51`). |
| `studio/src/intake/brief-sections.ts` | Confirmed | `partitionBriefText` used `^`-anchored `VISUAL_HEADER_RE` and reset `mode = 'narrative'` on every blank line (`line 93`), leaking multi-paragraph `Visuals:` blocks and inline `Topic: ... Visuals:` headers into `narrativeBrief`. |
| `studio/src/channel-profile/resolve.ts` & `schema.ts` | Confirmed | Pure DB-free `ChannelProfileDataSchema.parse` + `resolveChannelConfig` work directly on `docs/NORTH_STAR.md`'s locked JSON block. |
| `studio/src/agents/script-generation/index.ts`, `video-generation/long-form.ts`, `video-intelligence/index.ts` | Confirmed | All stage functions (`generateScript`, `reviewScript`, `planLongVideoProduction`, `generateLongVideo`, `reviewVideo`) run headlessly without Postgres when `spendReservation`, `repairRecordStore`, and `weeklyGate` are omitted. |
| `studio/src/llm/failure-policy.ts` (`RetryGuard`) | Discrepancy caught during run | `RetryGuard` returns `Promise<string | null>` (`null` to allow, refusal string to block), not `{ ok: boolean }`. Fixed `makeRetryGuard` in `benchmark-explainer.ts` to match. |
| `docs/NORTH_STAR.md` & `AGENTS.md` | Confirmed on `origin/main` (`5c6c09a`) | Both landed via PR `#205` (`0f72880`) alongside PR `#206` (`5c6c09a`) before branching `PATH_B_P1_T1_BE`. |
| Preview DB live Explainer profile (`N6`) | Unknown | Local Postgres was not queried and preview VPS DB was not accessed; harness reads locked `ChannelProfileData` JSON from `docs/NORTH_STAR.md` and accepts `--profile <jsonPath>` override. |

2. **R1 — Fixed `studio/src/intake/brief-sections.ts` (`partitionBriefText`) + Regression Tests:**
   - Preserved `mode === 'visual'` across blank lines inside multi-paragraph `Visuals:` blocks until an explicit narrative or constraint header (`Topic:`, `Facts:`, `Sources:`, `Constraint:`, etc.) appears.
   - Added `INLINE_VISUAL_HEADER_RE` splitting so inline visual directives (e.g., `Topic: ... Visuals: ...` or `Constraint: ... Editorial cards: ...`) strip cleanly from `narrativeBrief` / `explicitConstraints` and append to `visualDirectives`.
   - Same-cause sweep (`TASK_TEMPLATE.md` Hard rule 9): searched `studio/src/` for `extractBriefVisualCues|VISUAL_HEADER_RE|Visual\s+cues`. Hits were `studio/src/intake/brief-sections.ts` (fixed here) and `studio/src/run-pipeline/state-machine.ts:81,1015` importing `extractBriefVisualCues` from `studio/src/agents/video-generation/plan.ts` (left alone — legacy read-only fallback that does not emit `narrativeBrief` and is only used when `visualDirectives` is absent).
   - Added two regression tests in `studio/src/intake/brief-sections.test.ts` covering blank lines in multi-paragraph `Visuals:` blocks and inline `Visuals:` / `Editorial cards:` suffixes.

3. **R2 — Benchmark Brief Fixtures (`B1`–`B3`):**
   - Created tracked fixtures under `studio/data/benchmarks/briefs/`:
     - `B1-mexico-city.txt` (*Why Mexico City Is Sinking*, verified HTTP 200 sources: `Lake_Texcoco`, `Mexico_City` Wikipedia pages)
     - `B2-netherlands.txt` (*A Country Built Below the Sea*, verified HTTP 200 sources: `North_Sea_flood_of_1953`, `Delta_Works` Wikipedia pages)
     - `B3-panama.txt` (*Why the French Failed at Panama*, verified HTTP 200 sources: `History_of_the_Panama_Canal`, `Panama_Canal` Wikipedia pages)

4. **R3 — Built `studio/scripts/benchmark-explainer.ts` + Updated `.gitignore`:**
   - Parses `--brief <B1|B2|B3|path>`, `--seconds <number>` (default `180`), `--from-stage <stage>`, `--manifest <path>`, `--profile <jsonPath>`, `--stub`, `--max-usd <number>` (default `2.50`).
   - Loads `ChannelProfileData` from `docs/NORTH_STAR.md` via `ChannelProfileDataSchema.parse` and `resolveChannelConfig` without touching Postgres or R2.
   - Executes `intake -> script -> script_review -> plan -> video -> video_review` sequentially using pure stage functions, enforcing `--max-usd` pre-dispatch via `assertWithinCap`, `RetryGuard`, `beforeCall`, and `generateLongVideo` `guard`.
   - Emits `output.mp4`, `subtitles.srt`, `script.txt`, `run-summary.json`, `manifest.json`, `checkpoint.json`, and `scorecard-template.md` under `studio/data/benchmarks/<briefId>/<runTag>/`.
   - Supports `--stub` (`$0.00`, sets `INTAKE_STAGE_STUB=1`, `MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `PREFLIGHT_DISABLED=1`, plus deterministic local script/plan stubs and `$0.00` deterministic video checks) and `--from-stage <stage> --manifest <path>` replay.
   - Updated `.gitignore` so `studio/data/benchmarks/briefs/` stays tracked while generated benchmark outputs remain ignored.

5. **R4 — Baseline `B1` (`180s`) Live Capture & Hard Evidence:**
   - **Run directory:** `studio/data/benchmarks/B1/2026-12-11_08-33-32/` (gitignored local artifact)
   - **Artifacts generated:**
     - `output.mp4` (`78,223,090` bytes, `166.8s` / `00:02:46.80`, `1920x1080`, `30fps`, `h264`, `yuv420p`, `aac 48000 Hz stereo`)
     - `subtitles.srt` (`4,199` bytes)
     - `script.txt` (`3,010` bytes, 453 words, 7 chapters)
     - `run-summary.json`, `checkpoint.json`, `manifest.json`
   - **Itemized Live USD Cost (`$0.978045` total, within `--max-usd 2.50`):**
     - `intake`: `$0.002265` (`3,478 ms`, 2/2 source URLs fetched)
     - `script`: `$0.054992` (`19,120 ms`, 453 words, 7 chapters, 1 length repair)
     - `script_review`: `$0.041382` (`18,276 ms`, outcome: `needs_attention` — 6 `attention` findings on brief-only causal phrasing + 1 `optional` finding)
     - `plan`: `$0.318988` (`131,439 ms`, `hybrid`, 36 scenes)
     - `video`: `$0.560418` (`1,207,181 ms` — TTS `$0.040752` / 2,740 chars, STT `$0.016298`, 30 AI stills `$0.484357`, `stillCheck` `$0.019011` with `30/30` passed)
     - `video_review`: `$0.000000` (`17,126 ms`, status: `fail`)
   - **Observed Pre-Existing Failures Captured as Evidence (Not Masked):**
     1. `video_review` crashed inside `studio/src/agents/video-intelligence/index.ts` (`extractSampleFramesBase64`) when FFmpeg `9.0.1` tried extracting `output.mp4.frame8.jpg` at `-ss 166.67` on a `166.80s` MP4 (`No filtered frames for output stream`, mjpeg exit `-22`). `output.mp4`, `subtitles.srt`, `script.txt`, `checkpoint.json`, and exact partial costs were preserved cleanly in `run-summary.json`.
     2. `script_review` returned `needs_attention` (7 findings), confirming why Phase 2 (`P2-T1`) must feed `fixNotes` back into a bounded Writer ↔ Critic loop.

---

## Files Created/Modified

- **Created:**
  - `studio/scripts/benchmark-explainer.ts`
  - `studio/data/benchmarks/briefs/B1-mexico-city.txt`
  - `studio/data/benchmarks/briefs/B2-netherlands.txt`
  - `studio/data/benchmarks/briefs/B3-panama.txt`
  - `docs/execution/path-b/reports/phase1-task1.md`
- **Modified:**
  - `.gitignore`
  - `studio/src/intake/brief-sections.ts`
  - `studio/src/intake/brief-sections.test.ts`

---

## Schema Changes Applied

None (headless runs persist solely to `studio/data/benchmarks/`).

---

## Test Results

All post-final-edit verification commands passed (`exit code 0`):

```text
> npm run typecheck   (tsc --noEmit) -> 0 errors
> npm run lint        (eslint .) -> 0 errors, 0 warnings
> npm run build       (tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json) -> 0 errors
> npx tsc --noEmit --target ES2022 --module CommonJS --moduleResolution node --esModuleInterop --strict --skipLibCheck scripts/benchmark-explainer.ts -> 0 errors
> npx vitest run src/intake/brief-sections.test.ts -> 1 file passed, 7 tests passed
> npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --stub -> exit 0, totalCostUsd=$0.0000, verdict=stub_pass, duration=239.8s, -14 LUFS, 1920x1080
> npx tsx scripts/benchmark-explainer.ts --from-stage video_review --manifest data/benchmarks/B1/2026-12-10_20-54-48/manifest.json --stub -> exit 0, totalCostUsd=$0.0000, verdict=stub_pass
```

### Channel-Literal Check (`STATUS` Rule 4 / Key Principle 11)

```powershell
Select-String -Path "studio\src\**\*.ts","studio\scripts\benchmark-explainer.ts" -Pattern "mexico|texcoco|netherlands|oosterschelde|maeslant|panama|lesseps|culebra|curb.?to.?creek|start.?to.?shelf"
```

Only pre-existing hit: `studio/src/channel-direction/presets.test.ts:60` (the preset-lint assertion that rejects channel names). Zero hits in `studio/src/intake/brief-sections.ts`, `studio/src/intake/brief-sections.test.ts`, `studio/scripts/benchmark-explainer.ts`, or any other production code.

---

## Deviations from Spec

1. **Worktree placement:** Created the isolated session worktree at `D:\Study Material\7AI\.claude\worktrees\PATH_B_P1_T1_BE` (matching existing `.claude/worktrees/` layout inside the active workspace) instead of a sibling folder outside the workspace so sandboxed commands can read/write inside it cleanly.
2. **Dual manifest files (`manifest.json` + `checkpoint.json` + `run-summary.json`):** Wrote both `manifest.json` (requested in Success Criterion 1) and `checkpoint.json` / `run-summary.json` (requested in Acceptance Criterion 3); `--manifest` accepts any of them or the run directory.
3. **`scorecard-template.md` persistence in `finally`:** Added the `finally` guard after the live `B1` run failed at `video_review` (`ffmpeg -ss 166.67` EOF error), so future runs failing at `video_review` still write `scorecard-template.md` beside `output.mp4`.

---

## Branch & Docs Hygiene (`TASK_TEMPLATE.md` Hard Rule 6)

- Merged latest `origin/main` check (`origin/main` at `5c6c09a`, already branch base).
- `git diff --name-only origin/main...HEAD -- docs/` lists only:
  - `docs/execution/path-b/tasks/phase1-task1-headless-benchmark-harness.md` (exact copy of source)
  - `docs/execution/path-b/reports/phase1-task1.md` (this report)

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None (matches `docs/execution/path-b/SCHEMA.md`)
- Business Logic: Headless Phase 1 harness matches `phase1-task1-headless-benchmark-harness.md`
- Tests: Passing (`typecheck`, `lint`, `build`, `vitest`, `--stub`, `--from-stage`)
- Ready for Integration: Yes — awaiting Founder watch grading of `studio/data/benchmarks/B1/2026-12-11_08-33-32/output.mp4` in `docs/NORTH_STAR.md` §4 and PR merge approval.
