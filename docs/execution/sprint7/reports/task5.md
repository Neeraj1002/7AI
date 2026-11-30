# Sprint 7 Task 5: Post-Publish Distribution Loop (`P11`), Long-to-Short Repurposing & In-App Share (`P13`)

**Date**: 2026-11-30
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_PR3_CARDS_DIST` / `D:\Study Material\7AI-SPRINT7_PR3_CARDS_DIST` / PR #176 (`https://github.com/Neeraj1002/7AI/pull/176`)
**CI Status**: Green (`Typecheck, lint, build and studio tests` 5m11s + `App typecheck, lint and tests` 2m3s — Run `https://github.com/Neeraj1002/7AI/actions/runs/46428617473`)
**Task doc**: `docs/execution/sprint7/tasks/task5.md` (r1)
**Tests**: All Passing (`studio`: 224 passed, 14 DB-backed skipped / 1854 passed, 85 skipped; `app`: 36 files / 253 tests)

## R0. Code Inspection Summary

| Area | Status | Notes |
| --- | --- | --- |
| `studio/src/agents/publishing/` (`extras.ts`, `youtube-client.ts`) & `state-machine.ts` | Confirmed | Added `addVideoToPlaylistViaProvider` and `postTopLevelCommentViaProvider`; wired fail-soft idempotent `runPublishExtras` strictly after `youtubeVideoId` is persisted. |
| `studio/src/agents/video-generation/repurpose.ts` & `studio/src/api/routers/runs.ts` | Confirmed | Wired `selectShortClipsFromLong` and `renderRepurposedShortClip` (`1080x1920`, `30 fps`, `-14 LUFS`, `execFileWithAbort`) into `runs.repurposeToShorts` and added `publishExtras` to `runs.gate2`. |
| `studio/src/api/` (`share-token.ts`, `video-route.ts`, `server.ts`, `runs.ts`) & `app/` | Confirmed | Wired HMAC-SHA256 `mintVideoShareToken` / `verifyVideoShareToken` (`<= 15 min` TTL) into `runs.mintShareLink`, `video-route.ts`, `server.ts`, and `"Share / Export Video"` in `app/app/(app)/run/[id].tsx`. |

## What Was Done

1. **Post-Publish Extras (`P11`, `extras.ts`, `youtube-client.ts`, `state-machine.ts`, `runs.ts`)**:
   - Implemented idempotent playlist assignment and first top-level comment posting with `403` scope degradation (`needs_reconnect_or_manual`) and `founderPinHandover` URLs, never retrying `uploadResumableVideo`.
2. **Long-to-Short Companion Clipper (`repurpose.ts`, `runs.ts`, `repurpose.test.ts`, `runs.repurpose.test.ts`)**:
   - Implemented `selectShortClipsFromLong` (sentence-boundary `30–55 s` windows, Task 10 `normalizeFocalBox` `{ x0, y0, x1, y1 }` crop expressions) and wired `runs.repurposeToShorts` to load `${attemptNumber}.scene-mapping.json` and `${attemptNumber}.transcript.json` from `path.dirname(videoOut.videoPath)` alongside real FFmpeg `1080x1920` rendering verified with `measureQualityMetrics` (`-14 LUFS` target, `<= -1.0 dBTP`).
3. **Signed Mobile Video Share (`P13`, `share-token.ts`, `video-route.ts`, `server.ts`, `app/`)**:
   - Wired `mintShareLink` + `/runs/:id/video?share=...` (`Content-Disposition: attachment`, `401`/`403` on expired/tampered/wrong-tenant tokens) and `"Share / Export Video"` in `app/app/(app)/run/[id].tsx` + `app/lib/share-video.ts`.

## Same-Cause Sweep & Channel-Literal Grep Proof

- Verified `extras.test.ts`, `repurpose.test.ts`, `share-token.test.ts`, and `app/lib/share-video.test.ts` pass with `0` channel-specific literals in PR 3 code.

## Sign-Off

- Task Objective: Met
- Schema Impact: None
- Tests: Passing
- Ready for Integration: Yes
