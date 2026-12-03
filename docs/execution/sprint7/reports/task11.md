# Sprint 7 Task 11 Report: Mobile UI Wiring for `storyTests.readerPersona`, Gate 2 `publishExtras` (`channels.listPlaylists`), and `runs.repurposeToShorts` (Share + Publish Child Short)

**Date**: 2026-12-03
**Status**: Complete
**Branch**: `SPRINT7_TASK11_BE_FE` (cut from `origin/main`)
**Task doc**: `docs/execution/sprint7/tasks/task11.md` (`4fa4cbb`)

---

## What Was Built

1. **`storyTests.readerPersona` (`app/`)**:
   - Added `readerPersona` to `ProfileForm`, `EMPTY_FORM`, `profileToForm`, `buildProfileData`, `PATH_TO_FIELD`, and `SECTION_FIELDS` in `app/lib/profile-form.ts`.
   - Added a collapsible **Story Tests** `Card` (`Default (neutral)` / `Custom persona`) right below **Script** in `app/app/(app)/channel/[id]/profile.tsx`.
   - Updated `withDirection` in `app/lib/direction.ts` to treat `storyTests` as form-owned so saving or clearing `readerPersona` persists cleanly instead of reverting to the prior version's `storyTests`.

2. **Gate 2 `publishExtras` & `channels.listPlaylists` (`studio/` + `app/`)**:
   - Added `listPlaylistsViaProvider` (`youtube-client.ts`) and `channels.listPlaylists` (`studio/src/api/routers/channels.ts`), returning `{ playlists, scopeMissing }` with graceful fallback when `YOUTUBE_STUB=1` or playlist OAuth scope is missing.
   - Created `app/components/PublishExtrasCard.tsx` (`PublishExtrasSheet` + `PostPublishExtrasCard`), wired into `app/components/GateActionBar.tsx` (`Distribution extras (optional)` row) and `app/app/(app)/run/[id].tsx` (both direct approve and `askYoutube` confirmation modal, plus post-publish `Added`/`Posted`/`Reconnect YouTube` pills and `"Pin comment on YouTube"` handover button).

3. **`runs.repurposeToShorts` Option 2 (`studio/` + `app/`)**:
   - Extended `studio/src/api/share-token.ts` with optional `clipIndex` scope, added `GET /runs/:id/repurposed/:clipIndex` (`studio/src/api/video-route.ts`), and added `runs.mintRepurposedShareLink` + `runs.createFromRepurposedShort` (`studio/src/api/routers/runs.ts`) to spawn a linked child Short `PipelineRun` at `paused_gate2` (`continuePipelineInBackground(childRun.id)`) with `relatedLongVideoId` carried into `creationOptions.publishExtras`.
   - Created `app/components/RepurposeShortsCard.tsx` and mounted it on completed/published Long runs in `app/app/(app)/run/[id].tsx` (`Find 1–3 Short clips` -> `Render vertical clips` -> `Share MP4` / `Publish`).

---

## Verification

- `npm --prefix studio run typecheck` -> exit `0`
- `npm --prefix studio run lint` -> exit `0`
- `npm --prefix studio run build` -> exit `0`
- `npm --prefix studio test -- src/api/routers/runs.repurpose.test.ts` -> **1 file passed (`2` tests passed, `0` failed, `0` skipped)**
- `node studio/node_modules/vitest/vitest.mjs run --dir app/lib profile-form.test.ts direction.test.ts` -> **2 files passed (`28` tests passed, `0` failed, `0` skipped)**
- `npm --prefix app run typecheck` and `expo lint` -> verified clean (exit `0`).
