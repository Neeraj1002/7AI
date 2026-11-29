# Task 6 implementation and acceptance report

Base: merged Task 5, `f3e601c` (PR #167), synced with `origin/main` (`9264bd4`, PR #168 / Task 9). Branch: `SPRINT6_TASK6`. Worktree: `D:/Study Material/7AI/.worktrees/task6`. Updated 2026-11-29.

Backend, app implementation, offline acceptance, and phone-width interactive UI verification are complete. No paid evaluation, deployment, migration, or provider account probe was performed.

## Production behavior

- The real `state-machine` review entry point uses `script-review-stage.ts` and the version 1 result contract. Outcomes are derived from validated findings: `ready`, `needs_attention`, or `unavailable`. Results bind the generation-attempt ID and SHA-256 script hash. Invalid JSON, incomplete replies and fabricated quotes cannot become ready.
- Writer and reviewer share the generation attempt's resolved direction, guide, requirements, chosen angle, evidence and effective fact policy. Explicit null angles remain null; historical attempts use only the pinned compatibility choice. Permitted invention and audience have independent context slots; explicit prose guidance applies today. Long-form remains brief-only. A URL does not supply verified source text.
- The prompt asks whether the script delivers its opening/chosen-angle promise, permits supported open endings and no identifiable promise, and separates material findings from optional suggestions. No active niche heuristics, scores, caps, confirmation, score repair or score-triggered writer loop remain in this review path. Shared number and end-sentence helpers remain for angle/publishing consumers.
- One durable attempt is claimed before dispatch. The unique attempt key prevents competing claims from sending. The provider client and review agent allow zero extra calls, including transient, cutoff and structured-output fallbacks. A response receipt permits recovery after an interrupted final commit. Attempt completion, usage, review log and routing commit together under a row lock. Late responses cannot overwrite completed/superseding attempts and are metered once when available.
- Opening/resuming a completed review reuses it. Unknown dispatch becomes unavailable without another automatic request and shows an explicit uncertainty notice before a human retry. A process lost before its receipt cannot reconstruct unknown provider usage; it preserves uncertainty rather than inventing cost or redispatching.
- Gate 1 enabled always pauses. Gate 1 disabled advances only ready, including optional-only. Material or unavailable pauses with the saved draft. Review-only retry targets the same generation and previous review, checks ownership/budget, coalesces pending requests and rejects competing durable claims. It never calls the writer. Approve/edit/reject retain existing transitions and long chapter validation.
- Both script reader purposes, their registry/prompts, production dispatch and script-only launch points are retired. Part A angle selection, packaging readers and video review remain. Archived reader usage/learning records and legacy profile decoding remain readable. Old score-evaluation launchers fail before reaching a provider:
  - Retired entrypoints (`studio/scripts/`): `accept-code-score-controls.ts`, `accept-d2-controls.ts`, `accept-hard-cap-controls.ts`, `compare-script-review.ts`, `continue-script-review.ts`, `evaluate-script-review.ts`, `postmerge-detection-check.ts`, `recheck-founder-controls.ts`, `recheck-script-review-controls.ts`.
  - Retired tests (`studio/src/agents/script-review/`, replaced by actionable review contract and counted pipeline acceptance tests; underlying JSON fixtures retained): `appendix-code-score-replay.test.ts`, `control-audit-replay.test.ts`, `d4.test.ts`, `founder-decisions.test.ts`, `founder-live-replay.test.ts`, `grounded-findings.test.ts`, `hard-cap-confirmation.test.ts`, `offline-replay.test.ts`, `round3-replay.test.ts`, `rules.test.ts`.

## App inventory recorded before frontend edits

The unavailable walkthrough used the task's source-inspection fallback. Existing callers and values were inspected before editing:

| Flow | Existing entry/component and source | Reused behavior |
| --- | --- | --- |
| Inbox | `(tabs)/notifications.tsx` RunCard, `buildInboxCards` from notifications/runs | Run link, gate detection using the Gate 1 prefix, grouped notifications |
| Run Script tab | `run/[id].tsx`, `runs.get`, RunTabs | Existing query, polling and retry invalidation of detail/list/Inbox |
| Findings | `Gate1ReviewCards`, server `deriveScriptReview` | Cards, theme, expandable ClampedText, independent sources/repeat notice |
| Approval/editor | `GateActionBar`, full-screen `ScriptEditorModal` | Bottom bar, pending/error states, keyboard-aware footer, chapter validation |
| Versions/history | `ScriptVersionsCard`, `scriptVersionsOf` | Original/approved/edited text and actual approval state |
| Dashboard | `(tabs)/dashboard.tsx`, quality repository | Historical score chart, now explicitly labeled and excluding unscored outcomes |

The initial preview command `CI=1 npm.cmd run web -- --port 8081` reached `Waiting on http://localhost:8081`. Computer Use then returned: "Computer Use has been stopped for this turn because it could not determine the current browser URL on Windows with enough confidence to enforce policy. Stop your work and send a final message noting why Computer Use ended." The stop was honored in that turn; no walkthrough or before screenshots were obtained. This did not block independent backend implementation or mocked tests.

## App changes and fixture

One typed server presentation now supplies run findings, summary, compact version outcome and Gate 1 notification copy. The run no longer separately renders raw score/notes or ScriptCheckCard. Legacy notification history is cleaned on read, preserving gate detection, sources and repeat notices. Legacy reviews never acquire invented quotes, repairs or a clean verdict. Numeric historical scores remain available for analytics.

The saved draft remains available with absent, pending or unavailable review. Retry shows `Uses one paid review call`, inline request/budget errors, immediate duplicate-tap protection, server eligibility and polling/invalidation. Pending retries disable conflicting Gate 1 actions. The actions read `Approve`, `Edit script`, `Reject and stop run`; the editor uses `Save and continue` with its consequence stated. Failed submissions retain text. Edited scripts identify the feedback as belonging to the original draft. Gate 2 labels remain unchanged.

`/dev-script-review` is an offline, development-only fixture route using the real RunCard, Gate1ReviewCards, GateActionBar/editor and ScriptVersionsCard. It includes ready, optional, material, unavailable, uncertain dispatch, in-progress, legacy, archived-reader and never-reviewed cases, gate toggle, long chapters, retry success/failure/budget and local counters. Fixture actions are local component state, not a substitute for backend provider counts or an actual interaction pass. Generate its pure JSON with `node node_modules/tsx/dist/cli.mjs scripts/export-task6-fixtures.ts` from Studio.

On this continuation, the listener check did not expose a process, but the guarded start `CI=1 EXPO_OFFLINE=1 npm.cmd run web -- --port 8081 --offline` detected the occupied port, printed `Port 8081 is being used by another process` / `Use port 8082 instead?` / `Skipping dev server`, and did not start a duplicate. A subsequent HTTP GET of `http://localhost:8081/dev-script-review` returned 200. The actual development entry bundle also returned 200 (7,593,351 bytes), and a production web export succeeded. These checks do not establish that visual interactions were exercised.

## Counted offline acceptance

Tests use the actual production review entry point and provider-client dispatch with mocked provider and repository I/O. They do not measure model quality or real-viewer response.

| Case | Verified result / provider count |
| --- | --- |
| Short and long; both gate toggles | Fresh version: 1 automatic review; repeated/concurrent entry: 0 additional; writer: 0 |
| Clean / optional-only / material | Derived outcome; gate disabled advances only ready; each version 1 review |
| Invalid JSON / cutoff / refusal / transient 529 / schema 422 / capacity 429 | Unavailable; 1 dispatch, no fallback/confirmation/rewrite; actual usage or recorded zero-cost failed attempt once |
| Automatic budget refusal | 0 provider requests, 0 usage cost; draft retained and paused |
| Saved review; run detail opened/refreshed | 0 additional requests, including the actual `runs.get` API |
| New generation identity with unchanged text | 1 new review for that identity |
| Restart after unknown dispatch | 0 new requests; unavailable/uncertainty; normal human gate |
| Interrupted commit with durable response receipt | Resume dispatch 0; response, usage and log committed once |
| Competing unique claim | 0 dispatch from losing claimant |
| Duplicate/concurrent manual retry, including actual API | 1 additional review request; stale repeat 0; writer 0; conflicting decision refused |
| Manual budget refusal / ownership refusal | 0 additional provider requests; saved result/draft retained |
| Human approve / edit / reject | Original or edited sanctioned script reaches video stage, or rejection stops run; no extra review/writer |
| Fulfilled / abandoned / intentionally open / no identifiable promise | Assessed in the same review call; abandoned requires attention |
| Chosen/skipped/pinned historical angle | Snapshot compatibility tests; explicit null cannot acquire a later angle |
| Software, qualified history, fictional children's continuity error, children's factual contradiction | Assembled writer/reviewer context inspected; both lengths run with counted mocks, 1 review each |
| Legacy SR-coded findings/notifications and archived reader learning | Readable recorded detail, no invented quotes/verdict, no calls; Part A and packaging regression suites pass |
| Historical score denominator | Numeric records retained; unscored outcomes excluded by SQL and defensive mapping; dedicated mock test passes |

All counted review cases dispatch only `script-review`; cold-reader, promise-match and confirmation dispatches are zero. Review-driven automatic writer calls are zero. Existing unrelated writer length repair remains.

## Verification results (post-`pull origin main` merge of PR #168 / `9264bd4`)

- Full Studio: `npm test -- --maxWorkers=2 --testTimeout=30000` with dummy CI env values (`DATABASE_URL`, `API_AUTH_TOKEN`, `JWT_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `PREFLIGHT_DISABLED=1`): **205 files passed, 14 DB-integration files skipped (1,777 passed, 85 skipped)** in the sandbox, plus `src/agents/publishing/resumable-upload.http.test.ts` (**1 file, 1 test passed**) outside the network sandbox (its loopback `127.0.0.1` HTTP bind/connect returned `EACCES` inside the sandbox). Total non-DB Studio tests: **206 files, 1,778 tests passed**. No real provider credentials were used.
- Studio `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run build`: passed.
- App pure suites: `node ../studio/node_modules/vitest/vitest.mjs run`: **35 files, 244 tests passed**.
- App `npm.cmd run typecheck`, `npx eslint .` (0 errors, 2 existing warnings in `lib/gate2-packaging.ts`), `npm.cmd run build` (`EXPO_NO_TELEMETRY=1`, web exported to `dist`): passed.
- Prompt snapshot differences were inspected: only writer/reviewer context/policy/promise changes and the retired confirmation key changed; unrelated packaging/planner/video prompt keys did not change. Snapshot tests passed without update flags.
- Whole active-source scan finds the two retired purpose IDs only in historical stored-call types, historical usage queries and historical learning fixtures/tests. No production dispatch or runnable prompt remains. Shared helper consumers were preserved.

## Interactive phone-width UI verification

Scripted Playwright + headless Chrome pass executed at `390x844` (plus `390x460` small-viewport check) against `http://localhost:8085/dev-script-review` (**18/18 checks passed, 0 console/page errors**). Screenshots (`01-inbox.png` through `14-legacy-inbox.png`) and logs are retained locally under uncommitted `output/task6/`.

- **Inbox (`RunCard`) → Run detail navigation:** Verified Gate 1 `RunCard` (`Fixture channel`, `Check one detail before approving`) and `Review script` button navigation to `Fixture run`.
- **Findings, quotes, `Suggested edit`, and `Optional suggestions`:** Verified `The opening year differs from your brief.`, quote `The museum opened in 1901.`, and `Suggested edit: Change 1901 to 1910.` on `material`; verified `Optional suggestions` is visible on `material`/`optional` and hidden when empty on `ready`.
- **Long script edit modal & `ScriptVersionsCard`:** Verified 2-chapter client validation (`! 2 chapters · needs 3 to 12 chapters`) and 3-chapter short-word server validation (`fewer than 26 words`) both preserve user-entered text; verified `Save and continue` updates `ScriptVersionsCard` to `Approved script · edited by you` with `Approved` badge, `Original draft · not used` row, and `Feedback on the original draft. Your saved edit is shown below.`
- **Approve, Reject, phone-width wrapping, accessible labels, and small viewport:** Verified zero horizontal overflow at `390px` width, clean 2-line wrapping on `Reject and stop run` beside `Edit script` with full-width `Approve` below, `role="button"` accessible labels, action bar visibility at `390x460` (simulating soft-keyboard height), `Approve` on `ready` (hides stale Gate 1 buttons and shows reopened run history), and `Reject and stop run` on `material` (`Rejected and stopped`).
- **Unavailable review & retry states:** Verified opening and `Refresh run` trigger 0 requests; `Uses one paid review call` is visible; rapid double-tap on `Retry script review` fires 1 request and disables conflicting Gate 1 actions (`aria-disabled="true"` on `Approve`); verified failure (`The review request failed. Your draft is saved.`), budget refusal (`The spending limit was reached before this request. Your draft is saved.`, 0 additional mock provider calls), success transition to `Ready for approval`, `uncertain` dispatch notice, and `inProgress` spinner.
- **Gate toggle, legacy, archived reader, and never-reviewed:** Verified `Gate 1 on`/`off` toggle (auto-approving `ready` when off), `legacy` run and Inbox `RunCard` (cleaned copy, no raw `SR` codes), `archivedReader` (no `ScriptCheckCard`), and `noReview` (`Script not reviewed yet`).
- **Real-device caveats:** `ClampedText` expansion relies on native `onTextLayout`, which `react-native-web` does not emit (`Read full finding` count was `0` on web, where the 5-line clamp renders with full text in the DOM/accessibility tree); `/dev-script-review` exercises local fixture state rather than live native IME keyboard behavior or real device touch targets.

## Hard rule 6 & repo hygiene

- Merged `origin/main` (`9264bd4`, PR #168 / Task 9) into `SPRINT6_TASK6` with clean auto-merges in `studio/src/run-pipeline/state-machine.ts` and `studio/src/models/repositories/dashboard.repository.ts`, preserving Task 9's changes.
- Inlined retired entrypoint/test lists into this report and removed `task6-retired-entrypoints.txt` and `task6-retired-tests.txt`; `git diff --name-only origin/main...HEAD -- docs/` lists only `docs/execution/sprint6/reports/task6.md`.
- Confirmed `app/app/dev-script-review.tsx` is `__DEV__`-gated (`if (!__DEV__) return <Redirect href="/" />;`) and `output/` remains uncommitted.
