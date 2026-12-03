# Sprint 7 Task 11: Mobile UI Wiring for `storyTests.readerPersona`, Gate 2 `publishExtras` (`channels.listPlaylists`), and `runs.repurposeToShorts` (Share + Publish Child Short)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.**

**Revision**: r1, 2026-12-03, first issue (approved visual design in conversation artifact `screen_visual_design.md`).

**Objective**: Wire three existing `studio/` backend capabilities into the `app/` mobile/web UI along with the small supporting `studio/` endpoints needed for clean UX: (1) a collapsible `Story Tests` card (`readerPersona`) on `Content profile` with a `withDirection` persistence fix, (2) `channels.listPlaylists` + collapsible `Distribution extras (optional)` on Gate 2 and post-publish status / `"Pin comment on YouTube"` handover on published runs, and (3) `"Repurpose into Shorts"` on completed Long runs with signed `/runs/:id/repurposed/:clipIndex` download/share URLs and `"Publish as Short"` linked child-run creation at Gate 2.

**Duration**: 2 to 3 days (full-stack `studio/` + `app/`).
**Depends On**: `main` (Sprint 7 Task 5 `repurposeToShorts` / `publishExtras`, Sprint 6 Task 3 `storyTests.readerPersona`).
**Owning Component**: `studio/src/api/`, `studio/src/agents/publishing/`, `app/app/(app)/channel/[id]/profile.tsx`, `app/app/(app)/run/[id].tsx`, `app/components/GateActionBar.tsx`, `app/lib/`.

**Success Criteria**:
1. `Content profile` (`profile.tsx`) exposes a collapsible **Story Tests** card (`Reader persona`) backed by `ProfileForm` (`profile-form.ts`), and `withDirection` (`direction.ts`) preserves form-edited `storyTests` cleanly when saving or clearing `readerPersona`.
2. `studio/` adds `channels.listPlaylists` (returning `{ playlists, scopeMissing? }`, stub-safe) and `app/` adds a collapsible `"Distribution extras (optional)"` drawer on Gate 2 (`GateActionBar.tsx` + `run/[id].tsx`) plus a `"Post-publish extras"` card on published runs with `"Pin comment on YouTube"` handover.
3. `studio/` adds signed repurposed-clip download (`GET /runs/:id/repurposed/:clipIndex` + `runs.repurposeShareLink`) and `runs.createFromRepurposedShort` (spawning a linked child Short `PipelineRun` at `paused_gate2` with `relatedLongVideoId`), wired into `"Repurpose into Shorts"` on completed Long runs in `run/[id].tsx`.
4. `studio` and `app` typecheck, lint, build, and tests pass with zero channel-specific literals.

---

## Schema Impact

**No database schema changes.**
All child Short run metadata (`creationOptions.relatedLongRunId`, `relatedLongVideoId`, `repurposedFrom`), `publishExtras`, and `storyTests.readerPersona` fit inside existing JSON columns (`PipelineRun.creationOptions`, `PipelineStage.output`, `ChannelProfileVersion.data`).
