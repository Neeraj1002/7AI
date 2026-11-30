# Sprint 7 Task 6: Durable Mid-Stage Cancellation (`B6`) & Deterministic Pipeline E2E Smoke (`P24`)

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_PR1_CORE` / `D:\Study Material\7AI-SPRINT7_PR1_CORE` / PR #174 (`https://github.com/Neeraj1002/7AI/pull/174`)
**CI Status**: Green (`Typecheck, lint, build and studio tests` 5m58s + `App typecheck, lint and tests` 1m33s — Run `https://github.com/Neeraj1002/7AI/actions/runs/46390843548`)
**Task doc**: `docs/execution/sprint7/tasks/task6.md` (r1, committed at `70cc9c8`)
**Tests**: All Passing (`pipeline-e2e.smoke.test.ts`, `state-machine.e2e.smoke.test.ts`, `runs.cancel.test.ts`, `studio`: 218 passed, 14 DB-backed skipped / 1834 passed; `app`: 35 files / 250 tests)

## R0. Code Inspection Summary

| Area | Status | Notes |
| --- | --- | --- |
| `studio/src/run-pipeline/cancellation-registry.ts` & `pipeline-runner.ts` | Confirmed | Added `RunCancelledError`, per-run `AbortController`, and durable `CANCELLED_BY_USER` checks. |
| `studio/src/api/routers/runs.ts` & `state-machine.ts` | Confirmed | Persisted `lastError: CANCELLED_BY_USER` immediately on active cancel; threaded `getRunAbortSignal(runId)` into `generateLongVideo` and `generateVideo`. |
| `studio/src/run-pipeline/retry-with-backoff.ts` | Confirmed | Excluded `RunCancelledError` and `AbortError` from retries. |

## What Was Done

1. **Durable Mid-Stage `AbortSignal` Cancellation (`B6`)**:
   - Implemented `execFileWithAbort` (`SIGTERM` -> `SIGKILL` fallback) and wired it into `long-render.ts`, `long-narration.ts`, `stock-shotlist.ts`, and `video-generation/index.ts`.
   - Threaded `signal?: AbortSignal` through `state-machine.ts`, `long-form.ts`, `video-generation/index.ts`, `long-narration.ts`, `ai-visuals/client.ts`, and `stock-footage/client.ts`.
   - Updated `runs.ts` `cancel` mutation to persist `lastError: CANCELLED_BY_USER` immediately on active runs so restarts mid-stage never resume heavy stages.
2. **Deterministic `$0` E2E Smoke (`P24`, `pipeline-e2e.smoke.test.ts`, `state-machine.e2e.smoke.test.ts`)**:
   - `pipeline-e2e.smoke.test.ts`: Verifies mid-stage FFmpeg abort via `AbortController` + `withRetryAndCircuitBreaker` (zero retries, zero orphan processes) and full `$0` Short + mini-Long FFmpeg render + quality probe.
   - `state-machine.e2e.smoke.test.ts`: Drives real `state-machine.ts` stage handlers (`intake -> script_generation -> script_review -> gate1 -> video_review -> gate2 -> publishing -> analytics`) with stubbed external providers and notifications.

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Tests: Passing
- Ready for Integration: Yes
