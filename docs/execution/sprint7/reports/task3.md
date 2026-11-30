# Sprint 7 Task 3: Source-Grounded Evidence Intake (`P10`/`P23`/`P22`) & Beat-Sheet Narrative Architecture (`P12`)

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_PR2_STORY_AUDIO` / `D:\Study Material\7AI-SPRINT7_PR2_STORY_AUDIO` / PR #175 (`https://github.com/Neeraj1002/7AI/pull/175`)
**CI Status**: Green (`Typecheck, lint, build and studio tests` 6m12s + `App typecheck, lint and tests` 1m39s — Run `https://github.com/Neeraj1002/7AI/actions/runs/46416203135`)
**Task doc**: `docs/execution/sprint7/tasks/task3.md` (r1)
**Tests**: All Passing (`studio`: 220 passed, 14 DB-backed skipped / 1843 passed, 85 skipped; `app`: 35 files / 252 tests)

## R0. Code Inspection Summary

| Area | Status | Notes |
| --- | --- | --- |
| `studio/src/run-pipeline/` (`brief-preflight.ts`, `preflight-gate.ts`, `state-machine.ts`) & `studio/src/api/routers/runs.ts` | Confirmed | Wired `extractUrlsFromText` and `checkBriefReadiness` into `runs.create`, `runs.checkBriefReadiness`, `preflightGate`, and `runIntakeStage`. |
| `studio/src/content-evidence/` (`fetcher.ts`, `packet.ts`, `stage-snapshot.ts`) | Confirmed | Implemented SSRF-safe `fetchSourceExcerpt`, `buildAuthorizedEvidencePacket`, and `<untrusted_source_excerpt>` escaping. |
| `studio/src/prompts/system-prompts.ts`, `studio/src/agents/script-generation/index.ts`, `studio/src/story-tests/beat-sheet.ts` | Confirmed | Shared `LAYER_1_PLATFORM_SAFETY_RULES` (`P22`) across Short writer, Long writer, and `script-review`; wired `StorySpine` (`P12`) into `runScriptGenerationStage` and `generateScript`. |
| `app/lib/brief-extras.ts` & `app/app/(app)/new-brief.tsx` | Confirmed | Wired `extractLinksFromBriefText`, detected link chips, and inline `evaluateBriefReadiness` warnings. |

## What Was Done

1. **Unified Brief Intake & Readiness (`P10`/`P23`)**:
   - Wired deterministic URL extraction and `checkBriefReadiness` into `runs.create`, `runs.checkBriefReadiness`, `preflightGate`, `runIntakeStage`, `app/lib/brief-extras.ts`, and `app/app/(app)/new-brief.tsx`.
2. **SSRF-Safe Authorized Excerpt Fetcher (`fetcher.ts`, `packet.ts`, `stage-snapshot.ts`, `state-machine.ts`)**:
   - Implemented private-IP/loopback/link-local/redirect blocking (`isPrivateOrBlockedIp`, `isBlockedHostname`), script/style stripping (`stripHtmlToExcerpt`), and `AUTHORIZED_EXCERPT_PRODUCER` gating in `packet.ts`.
   - Wired intake excerpt fetching into `runIntakeStage` -> `generationEvidenceSnapshot` -> `buildAuthorizedEvidencePacket`.
3. **Unified Layer 1 `P22` & Beat-Sheet Story Spine (`P12`)**:
   - Interpolated `LAYER_1_PLATFORM_SAFETY_RULES` identically into Short writer, Long writer, and `script-review` prompts in `system-prompts.ts`, and updated `prompt-goldens.json` + `prompt.test.ts` snapshots.
   - Wired `buildStorySpine` / `renderStorySpineBlock` into `runScriptGenerationStage` -> `generateScript` -> `ScriptGenerationStoredSchema`.

## Same-Cause Sweep & Channel-Literal Grep Proof

- Verified `prompt-neutrality.test.ts`, `prompt-goldens.test.ts`, `brief-preflight.test.ts`, and `app/lib/brief-extras.test.ts` pass with `0` channel-specific literals.

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Tests: Passing
- Ready for Integration: Yes
