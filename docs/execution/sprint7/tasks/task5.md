# Sprint 7 Task 5: Post-Publish Distribution Loop (`P11`), Long-to-Short Repurposing & In-App Share (`P13`)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 5's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue (planned post-Sprint-6 Task 15).

**Objective**: Convert publishing from an isolated file upload into an active growth loop by (1) automating post-publish YouTube extras (`P11`: playlist routing, authored first comment / pin handover, Short-to-Long cross-linking) as Gate 1/2 choices, (2) deriving 1–3 candidate companion Shorts automatically from Long-form runs using existing scene maps and `focalBox` coordinates, and (3) adding signed in-app download/share for finished videos (`P13`).
**Duration**: 5 to 6 days (single backend + light mobile-app engineer; offline YouTube API stub + FFmpeg re-crop verification + Expo unit tests).
**Depends On**: Sprint 6 Task 9 (framing/`focalBox` contracts, Studio CI Test Gate) and Sprint 7 Tasks 1/3 (recommended for richer beat selection, though clipper works cleanly over any merged `SceneMapping` + `chapterTimings` output).
**Owning Component**: Publishing Agent (`studio/src/agents/publishing/`), Orchestrator (`studio/src/run-pipeline/state-machine.ts`), Video Repurposing (`studio/src/agents/video-generation/`), Run API & Mobile App (`studio/src/api/routers/runs.ts`, `video-route.ts`, `app/`).
**Success Criteria**:
1. Gate 1 & Gate 2 cleanly carry opt-in **Publish Extras** choices (`P11`): target playlist assignment (`playlists.insert` / `playlistItems.insert` per verified OAuth scope), authored **first comment** (`commentThreads.insert`, with explicit one-tap founder pin handover if YouTube Data API disallows programmatic pinning), and companion Long/Short URL cross-linking in metadata/descriptions.
2. Any Gate 2-approved or published Long-form run can derive **1–3 vertical `9:16` Shorts candidates** (`repurposeLongToShort`) automatically from self-contained 35–55 s beat windows (`chapterTimings` + `SceneMapping`), reframed cleanly via Task 9/10 centered/`focalBox` coordinates, styled with `captions-ass.ts`, and queued as draft companion runs linked back to the parent `youtubeVideoId`.
3. Creators can securely export/share any completed video directly from the Expo mobile app (`P13`) using signed short-lived links (`video-route.ts` / `runs.ts`) compatible with native OS share sheets.
4. Resumable upload guarantees (`resumable-upload.ts` duplicate-insertion safety + `NonTransientStageError` reconciliation) remain untouched and uncompromised; post-upload extras fail soft (recording actionable status rather than marking a successfully uploaded YouTube video as failed).
5. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `Studio CI Test Gate` + `App` CI stay green, and all verification suites pass.

---

## Task Requirement

### Context
Today's publishing stage ([publishing/index.ts](file:///D:/Study%20Material/7AI/studio/src/agents/publishing/index.ts), [youtube-client.ts](file:///D:/Study%20Material/7AI/studio/src/agents/publishing/youtube-client.ts), [resumable-upload.ts](file:///D:/Study%20Material/7AI/studio/src/agents/publishing/resumable-upload.ts)) only runs `generatePublishingMetadata`, `uploadResumableVideo`, `extractCoverFrame`, `setThumbnail`, and `uploadCaptions`. After upload finishes:

1. **Zero post-publish distribution (`P11`):** Every published Long-form video lands outside channel playlists with no seeded top comment, and companion Shorts have no automated cross-link pointing viewers to the deep-dive video (`PLAN.md` `P11`).
2. **Long-form assets sit single-use:** A 12-minute run contains 2–3 high-tension standalone stories/mysteries/insights already aligned to word timestamps and images, yet producing a feeder Short requires starting a duplicate run from scratch instead of extracting a crisp vertical cut (`yt-shorts` tracking gap in `docs/audits/YAS_REPO_TRACKING.md`).
3. **No mobile share/export (`P13`):** Founders testing presets cannot download or natively share rendered MP4s straight from the mobile app (`PLAN.md` `P13`).

### Acceptance Criteria
- [ ] Verify existing YouTube OAuth scopes in codebase (`youtube-client.ts` / auth router) first; implement **playlist assignment** and **first top-level comment insertion** (`commentThreads.insert`) strictly under documented scopes, degrading with clear `'scope-required'` / `'founder-pin-handover'` status when a scope or API endpoint (pinning) isn't supported.
- [ ] **Fail-soft post-upload invariant:** Once `uploadResumableVideo` succeeds and `youtubeVideoId` is persisted, playlist or comment failures **never** discard `youtubeVideoId`, never re-trigger `uploadResumableVideo`, and surface structured per-extra status cleanly in `PipelineStage.output` (`publishExtras`).
- [ ] Gate 1/Gate 2 contracts support editing/skipping the authored first comment and playlist selection cleanly without adding clutter form fields (`PLAN.md` `P11`: Gate choices, not creation form inputs).
- [ ] Pure Long-to-Short segment selector (`selectShortClipsFromLong`) picks 1–3 high-cohesion 30–55 s beat spans (respecting complete sentences from `whisper-1` timestamps), re-frames source images/clips cleanly to `1080x1920` via `framing.ts` / `focalBox` crop, renders vertical ASS captions (`captions-ass.ts`) + `-14 LUFS` audio without breaking two-graph isolation, and tags parent `relatedLongRunId` / `youtubeVideoId`.
- [ ] Signed share/download token endpoint in `runs.ts` / `video-route.ts` allows authorized tenant users in `app/` to trigger native share/download (`Expo Share` / browser handoff matching `task9-fe.md` security hygiene—no raw bearer token leaked in share URLs).
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes required.**
All `publishExtras` selections/results, `derivedFromRunId` / `relatedLongRunId` links, and derived Short candidates store cleanly in existing `PipelineRun.creationOptions` / `PipelineStage.output` (`Json` columns) and `DATA_DIR` output folders. *(Record explicitly in `R0` if inspecting OAuth scopes uncovers any missing token field on `ChannelConnection`—do not add migrations silently without founder sign-off per `TASK_TEMPLATE.md`.)*

---

## Business Logic / State Transition

### What this task implements
Extends `publishing` stage post-upload execution (non-fatal after `youtubeVideoId` lock-in), adds an on-demand `"Create Companion Short(s)"` action from completed Long-form runs, and exposes signed share/download endpoints for completed renders.

### Preconditions
- Completed `uploadResumableVideo` producing valid `youtubeVideoId` (`publishing`), or completed Long-form `video_generation` output with `SceneMapping` + word timestamps (for clipper).

### Postconditions & Cache Invalidation Rules
- **Idempotent extras:** Each publish extra (`playlistAdded`, `commentPosted`, `companionLinkSet`) records an idempotency state on `PipelineStage.output` (`publishing`) so retry/recovery (`publishing-recovery.ts`) skips already-completed extras and never posts duplicate comments.
- **No accidental public exposure:** Signed share URLs expire cleanly (`<= 15 min` TTL, HMAC-signed scoped solely to `(tenantId, runId, artifact='video')`) and never grant broader API access.

### Failure Modes & Handling
- **Missing YouTube comment/playlist scope (`403 insufficientPermissions`):** Record explicit `status: 'needs_reconnect_or_manual'` with exact missing scope name; do NOT fail upload or wipe `youtubeVideoId`.
- **No coherent 30–55 s segment found in Long-form run:** Return empty candidate list cleanly with explanation rather than chopping mid-sentence.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/agents/publishing/`: `index.ts`, `youtube-client.ts`, `resumable-upload.ts`, `types.ts`, `packaging.ts`, `stub.ts`.
2. YouTube OAuth scopes & channel connection storage (`studio/src/` auth/channel router files).
3. `studio/src/run-pipeline/state-machine.ts` (`runPublishingStage`) & `publishing-recovery.ts`.
4. `studio/src/api/routers/runs.ts`, `studio/src/api/routers/video-route.ts`, and `app/` run detail screen.

---

### R1. Publish Extras (`P11`) in `publishing/` & Gates

#### Where
- `studio/src/agents/publishing/extras.ts` *(new)*
- `studio/src/agents/publishing/youtube-client.ts`, `index.ts`, `types.ts`, `stub.ts`
- `studio/src/run-pipeline/state-machine.ts`

#### Fix
1. Extend `youtube-client.ts` with cleanly typed methods:
   - `addVideoToPlaylist({ client, playlistId, videoId })` (`playlistItems.insert`).
   - `postFirstComment({ client, videoId, text })` (`commentThreads.insert`), plus clear metadata noting YouTube's API limitation if comment pinning requires manual one-tap action in YouTube Studio (`pinHandoverUrl`).
2. Add optional `publishExtrasPlan` (playlist choice from channel profile/presets, generated discussion-starter first comment aligned with script/packaging, optional Short->Long companion link line) editable at Gate 1/Gate 2.
3. Persist idempotent per-step receipts in `publishing` stage output *after* `youtubeVideoId` is saved so restarts (`publishing-recovery.ts`) never duplicate uploads or comments.

#### Verify
- Unit tests (`youtube-client.test.ts`, `publishing` tests) covering successful playlist + comment execution, idempotent re-run skipping already-posted comment, 403 insufficient-scope soft degradation, and upload-never-retried invariant.

---

### R2. Long-to-Short Companion Clipper

#### Where
- `studio/src/agents/video-generation/long-to-short.ts` *(new)*
- `studio/src/agents/video-generation/long-render.ts` / `framing.ts` & `captions-ass.ts`
- `studio/src/api/routers/runs.ts` *(trigger action creating queued companion Short run or stage output artifact)*

#### Fix
1. Implement pure `selectShortClipsFromLong({ chapters, sceneMap, words, maxClips = 3 })`: finds 30–55 s spans aligned to complete sentences/beats with high curiosity/reveal density (`storySpine` hints if present, else chapter climax beats).
2. Extract clean `1080x1920` visual clips/stills per beat using Task 9/10 `focalBox` centered crop rules, re-splice corresponding narration+music audio slice cleanly, apply `captions-ass.ts` vertical captions, add optional `"Watch the full story"` end-cue card, and verify `-14 LUFS` + zero packet holes.
3. Tag companion Short metadata with `parentLongRunId` and parent `youtubeVideoId` for `P11` cross-linking.

#### Verify
- Unit tests for sentence-boundary span selection (`30–55 s` guardrails, no mid-word splits) + real FFmpeg test rendering a 1080x1920 companion clip from a fixture Long scene (`30 fps`, exact dimensions, `audioTimelineProblem === null`).

---

### R3. Signed Mobile Video Export & Share (`P13`)

#### Where
- `studio/src/api/routers/video-route.ts` & `studio/src/api/routers/runs.ts`
- `app/` *(run detail share/download button + Expo share/browser flow matching Task 9-FE)*

#### Fix
1. Extend `video-route.ts` signed URL support with a short-lived single-artifact download/share grant (`Content-Disposition: attachment; filename="..."` option verified cleanly by HMAC + expiry + tenant binding, preventing cross-tenant access).
2. Add a crisp `"Share / Export Video"` action on completed runs in `app/` invoking the signed link cleanly via Expo file download / native Share sheet (`expo-file-system` / `Share` or `expo-web-browser` pattern matching `app/package.json` dependencies).

#### Verify
- Router tests verifying expired/tampered/cross-tenant share signatures return `401`/`403` and valid grants stream with safe `Content-Disposition` headers.
- App unit test + `app` typecheck/lint/vitest pass.

---

### R4. Same-Cause Sweep (Hard Rule 9)

Search `studio/` and `app/` for:
1. All `youtubeVideoId` write points (`state-machine.ts`, `publishing-recovery.ts`) — confirm post-upload extras cannot trigger duplicate video upload.
2. Signed download route helpers (`task9-fe` CSV export route vs `video-route.ts`) — reuse shared HMAC verification instead of duplicating token validation.
3. Crop/aspect conversion helpers — ensure `long-to-short.ts` reuses `framing.ts` rather than inventing a second Ken Burns crop formula.

---

## Key Code Patterns to Follow

1. **Duplicate-upload impossibility (`resumable-upload.ts`):** Never place `addVideoToPlaylist` or `postFirstComment` inside the upload retry block. Persist `youtubeVideoId` first, then execute extras idempotently.
2. **Reuse Task 9/10 framing & signed-route patterns:** Reuse `framing.ts` crop clamping and signed token verification conventions cleanly.
3. **Channel-agnostic behavior (`STATUS` rule 4):** Playlist names/IDs and comment tone come from channel profile/presets/scripts, never hardcoded strings.

---

## Not in this task

- Autonomous AI community management (replying to random viewer comments unattended — deferred per `PLAN.md` `P11` Gate rule).
- Direct TikTok/Instagram Reels OAuth integrations (YouTube cross-link + OS native MP4 Share (`P13`) covers distribution first).
- Durable mid-stage process cancellation (`Sprint 7 Task 6`).

---

## Testing

### Test Commands
Run from `<worktree>/studio` and `<worktree>/app`:
```bash
# In studio/
npm run typecheck
npm run lint
npm run build
npx vitest run src/agents/publishing/
npx vitest run src/agents/video-generation/
npx vitest run src/api/

# In app/
npm run typecheck
npx eslint .
cd ../studio && npx vitest run --root ../app
```
*(Plus full `studio` `npm test` solo before PR ready.)*

### Expected Results
- `studio` and `app` typecheck, lint, build, and test suites pass (`0` errors/warnings).
- Publishing tests prove zero duplicate video uploads across partial extra failures; clipper FFmpeg test verifies `1080x1920` output; share token tests enforce expiry & tenant checks.

---

## Report

Write your completion report at: `docs/execution/sprint7/reports/task5.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and exact task doc revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table (including exact YouTube OAuth scopes verified).
3. Publish Extras failure-isolation & idempotency verification table.
4. Companion Long-to-Short FFmpeg sample probe output (`1080x1920`, LUFS, packet-hole check).
5. Share endpoint security test results (`app` + `studio`).
6. Same-cause sweep table + channel-literal grep proof across `studio/` and `app/`.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/PLAN.md` (`P11`, `P13`) · `docs/audits/YAS_REPO_TRACKING.md`
- `studio/src/agents/publishing/` · `studio/src/api/routers/video-route.ts` · `studio/src/run-pipeline/publishing-recovery.ts`

---

## Revision log
- r1, 2026-11-29: first issue (planned post-Sprint-6 Task 15). Adds idempotent YouTube Publish Extras (`P11`), Long-to-Short vertical beat clipper, and signed in-app video download/share (`P13`).
