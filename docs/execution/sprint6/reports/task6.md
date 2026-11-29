# Task 6 implementation and acceptance report

Base: merged Task 5, `f3e601c` (PR #167). Branch: `SPRINT6_TASK6`. Worktree: `D:/Study Material/7AI/.worktrees/task6`. Updated 2026-11-29.

Backend and app implementation are complete. Offline acceptance passed. Interactive visual acceptance remains unverified for the reasons below. No paid evaluation, deployment, migration, push or provider account probe was performed.

## Production behavior

- The real `state-machine` review entry point uses `script-review-stage.ts` and the version 1 result contract. Outcomes are derived from validated findings: `ready`, `needs_attention`, or `unavailable`. Results bind the generation-attempt ID and SHA-256 script hash. Invalid JSON, incomplete replies and fabricated quotes cannot become ready.
- Writer and reviewer share the generation attempt's resolved direction, guide, requirements, chosen angle, evidence and effective fact policy. Explicit null angles remain null; historical attempts use only the pinned compatibility choice. Permitted invention and audience have independent context slots; explicit prose guidance applies today. Long-form remains brief-only. A URL does not supply verified source text.
- The prompt asks whether the script delivers its opening/chosen-angle promise, permits supported open endings and no identifiable promise, and separates material findings from optional suggestions. No active niche heuristics, scores, caps, confirmation, score repair or score-triggered writer loop remain in this review path. Shared number and end-sentence helpers remain for angle/publishing consumers.
- One durable attempt is claimed before dispatch. The unique attempt key prevents competing claims from sending. The provider client and review agent allow zero extra calls, including transient, cutoff and structured-output fallbacks. A response receipt permits recovery after an interrupted final commit. Attempt completion, usage, review log and routing commit together under a row lock. Late responses cannot overwrite completed/superseding attempts and are metered once when available.
- Opening/resuming a completed review reuses it. Unknown dispatch becomes unavailable without another automatic request and shows an explicit uncertainty notice before a human retry. A process lost before its receipt cannot reconstruct unknown provider usage; it preserves uncertainty rather than inventing cost or redispatching.
- Gate 1 enabled always pauses. Gate 1 disabled advances only ready, including optional-only. Material or unavailable pauses with the saved draft. Review-only retry targets the same generation and previous review, checks ownership/budget, coalesces pending requests and rejects competing durable claims. It never calls the writer. Approve/edit/reject retain existing transitions and long chapter validation.
- Both script reader purposes, their registry/prompts, production dispatch and script-only launch points are retired. Part A angle selection, packaging readers and video review remain. Archived reader usage/learning records and legacy profile decoding remain readable. Old score-evaluation launchers fail before reaching a provider; lists are in the adjacent retired-entrypoints/tests files.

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

## Verification results

- Full Studio: `npm.cmd test` with dummy database/auth/encryption/provider values and local FFmpeg permission: **200 files passed, 14 skipped; 1,748 tests passed, 85 skipped**. First sandboxed run failed local FFmpeg spawning with `spawn EPERM`; the initial dummy encryption key used hex rather than base64. Both environment issues were corrected for the successful run. No real provider credentials were used.
- Final focused Studio checks (production review, presentation, historical dashboard, prompt goldens, writer prompt, review API and registry): **7 files, 105 tests passed**. This includes the late uncertainty notice and historical denominator changes.
- App pure suites: `node ../studio/node_modules/vitest/vitest.mjs run`: **35 files, 244 tests passed**.
- Studio `npm.cmd run typecheck`, `npm.cmd run lint`, `npm.cmd run build`: passed.
- App `npm.cmd run typecheck`, `npm.cmd run build`: passed; web exported to dist. `npm.cmd run lint` hit Expo's Windows path splitting error: `No files matching the pattern "D:/Study" were found.` Direct `node node_modules/eslint/bin/eslint.js .` passed with zero errors and two existing warnings in unchanged `lib/gate2-packaging.ts`.
- Prompt snapshot differences were inspected: only writer/reviewer context/policy/promise changes and the retired confirmation key changed; unrelated packaging/planner/video prompt keys did not change. Snapshot tests passed without update flags.
- Whole active-source scan finds the two retired purpose IDs only in historical stored-call types, historical usage queries and historical learning fixtures/tests. No production dispatch or runnable prompt remains. Shared helper consumers were preserved. `git diff --check` passes (Git reports only normal LF/CRLF notices for two snapshot files).

## Visual checks still open

Raw verification logs are retained locally under `output/task6/` as ignored `.log` files.

No actual browser taps, keyboard interactions or representative before/after screenshots have been verified. Specifically remaining: Inbox-to-run navigation, finding expansion/readability, long editor save and validation text retention, separate approve/reject drafts, duplicate retry taps while pending, success/failure/budget states, reopen/history version and stale-action checks, both gate settings, legacy notification/archived reader/no-review screens, phone-width action wrapping, accessible labels and keyboard-open action access. API and component/source tests cover portions of these behaviors, but do not close the visual acceptance items.

The fixture and local preview are available for the remaining interaction pass. No backend acceptance deliverable is blocked by the prior browser URL-identification error. This report must not be read as full visual acceptance.
