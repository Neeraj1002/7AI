# Path B Phase 3 Task 2: Surgical Self-Healing Loop & Retention-Backed Channel Memory

**Date**: 2026-12-15
**Status**: In Progress — Code, Migration, Unit Tests, & `--stub` Smoke Check Complete (**live `180s` `B1`–`B3` runs held pending `P3-T3` merge into `origin/main`**)
**Branch / worktree / PR**: `PATH_B_P3_T2_BE` / `D:\Study Material\7AI-PATH_B_P3_T2_BE` / PR pending `P3-T3` merge & live `B1`–`B3` validation
**Task doc**: `docs/execution/path-b/tasks/phase3-task2-surgical-repair-and-channel-memory.md` (identical on `origin/main` at `68afab9`, no doc sync commit required)

---

## R0 Inspection Findings (Confirmed / Discrepancy / Unknown)

| Item | Status | Observed Reality & Action Taken |
|---|---|---|
| `studio/src/run-pipeline/visual-repair.ts` | **Confirmed** | Line 240 explicitly rejects long-form cuts unless `plan.visualSource === 'ai-stills'`, disabling targeted repair on `hybrid` cuts. Per `AGENTS.md` moratorium, legacy `visual-repair.ts` is left untouched; built new `studio/src/agents/repair-controller/`. |
| `studio/src/models/repositories/` (`spend-reservation`, `visual-repair-record`) | **Discrepancy** | `visual-repair-record.repository.ts` exists (`VisualRepairRecordStore`, `InMemoryVisualRepairRecordStore`, `prismaVisualRepairRecordStore`), whereas **no** `spend-reservation.repository.ts` exists in `repositories/`. Spend reservation logic resides directly in `studio/src/run-pipeline/spend-reservations.ts` (`SpendReservationRecord`, `boundSceneKey`). |
| `studio/src/agents/performance-analytics/attribution.ts` & `index.ts` | **Confirmed** | `attribution.ts` only exposed global checkpoint interpolation (`3s`, `10s`, `30s`, `50%`, `90%`) read solely by `dashboard.repository.ts`; no chapter/scene retention alignment helpers existed. `index.ts` handles `recordSnapshot` and `runPeriodicPoll`. |
| `studio/src/models/schema.prisma` | **Confirmed** | Uses `@id @default(dbgenerated("gen_random_uuid()")) @db.Uuid`, `VARCHAR` + `CHECK` constraints (never native Postgres `ENUM`), named `@@index(..., map: "idx_...")`, and `@@map(...)`. Reverse relations exist on both `Tenant` and `Channel`. |
| `studio/src/story-tests/story-architect.ts` vs `studio/src/agents/story-architect/index.ts` | **Discrepancy** | `studio/src/agents/story-architect/index.ts` does **not** exist. Story Architect lives at `studio/src/story-tests/story-architect.ts` (`designStorySpine`, `buildStoryArchitectUserMessage`). Wired `<channel-memory>` directly into the real module without creating a duplicate. |
| `studio/src/agents/visual-director/index.ts` & `schema.ts` | **Confirmed** | `buildChapterUserMessage` already read a plain-text `bible.channelMemory` subset without `<channel-memory>` XML tags or visual-mix/tentative-rule separation. Upgraded to read-only Layer 5/8 `<channel-memory>` XML via `formatChannelMemoryBlock`, and added optional `sfxHint`. |
| `studio/src/agents/video-generation/long-narration.ts` | **Confirmed** | `synthesizeSegmentAudioChunk` ran `loudnorm` only with zero leading/trailing silence removal and zero intra-chunk pause clamping; `chunkKey` did not version silence trimming. FFmpeg 9.0.1 confirmed `silenceremove` uses `stop_silence` (not `leave_silence`). |
| `studio/src/agents/audio-director/index.ts` & `studio/src/media/elevenlabs-client.ts` | **Confirmed** | `gapBeforeSec` was `0.85` (routine) / `1.1` (turning-point), `sfxPromptForKind` used muffled adjectives (`subtle`, `low`, `understated`, `restrained`) and passed raw `beat?.spokenAnchor` for `mechanism`, `SPEECH_OVERLAP_DUCK_DB` was `-3`, and `SFX_NORM_VERSION` was `2` without `highpass=f=120`. |
| `studio/scripts/benchmark-explainer.ts` | **Confirmed** | Lines 1559–1570 applied `-24 dB` `silenceWindows` on every `>= 0.8s` chapter gap; lacked `runSurgicalRepairLoop`, `--record-scorecard`, and timestamped Founder Review output tables. |
| Local Postgres & `sevenai_dev` migration state | **Discrepancy / Guarded** | Local `postgresql-x64-18` is running, **but** `sevenai_dev` has 4 pre-existing unapplied Sprint 6 migrations (including `20261102000000_retire_channel_style_voice`). Per Hard rule 4 (never mutate shared dev DB with unrelated destructive migrations), verified all 28 migrations + `migration.sql` idempotency against an isolated scratch DB (`sevenai_p3_t2_migtest`), then dropped it cleanly. |

---

## What Was Done

### Deliverable 1 — Bounded Surgical Self-Healing Loop (`studio/src/agents/repair-controller/`)
- Extended `ai-video` (`cache.ts`, `types.ts`, `client.ts`, `stub.ts`) and `ai-visuals` (`cache.ts`, `types.ts`, `client.ts`) with explicit `repairNonce` cache-bypass keys so targeted regenerations never invalidate or re-bill passing shots' SHA-256 cached assets.
- Extended `studio/src/agents/asset-router/index.ts` with `targetBeatIds`, `existingShotAssets`, and `repairNoncesByBeatId` so surgical calls regenerate **only** defective beats while preserving all passing beats at `cached: true, costUsd: 0`.
- Extended `studio/src/types/production-bible.ts`: added optional `sfxHint` on `VisualPlanBeatSchema` and backwards-compatible telemetry fields (`beatIds`, `repairTarget`, `repairNonce`, `beforeVerdict`, `afterVerdict`, `beforeScore`, `afterScore`, `detail`, `escalated`) on `RepairActionSchema`.
- Implemented `studio/src/agents/repair-controller/index.ts`:
  - `runSurgicalRepairLoop(bible, renderAndCritiqueFn, config)` with hard `MAX_VIDEO_REPAIR_LOOPS = 2`, `MAX_REPAIR_SHOT_FRACTION = 0.30` escalation guard, and pre-dispatch `maxRunCostUsd` check.
  - Routes `blocking` `MultimodalCriticDefect` entries by `repairTarget`: `'video_clip'` / `'still'` -> `AssetRouter` (with `fixGuidance`, `repairNonce`, and budget-aware downgrade/upgrade), `'card'` -> zero-cost `EditorialCardSpec` compaction/repair, `'audio_line'` -> chapter-scoped `AudioDirector` + `narrateChapters` re-synthesis (with `repairNonce` in `ChapterNarrationDirectionOverride`) updating `WordTimestamp[]`, `'pacing'` -> local `VisualPlan` timing/camera/transition adjustment.
  - Appends every round, delta USD, touched `beatId`s, and before/after verdicts to `bible.qaReports.repairHistory[]`; retains the highest-scoring rendered cut and marks `status = 'needs_human_review'` if quality worsens, round 2 exhausts, or budget cap is hit.

### Deliverable 2 — Prisma `ChannelMemory`, Retention Alignment & Dual Store
- Added `ChannelMemory` (`@@map("channel_memories")`) to `studio/src/models/schema.prisma` (`id`, `tenantId`, unique `channelId`, `version`, `memoryData`, `updatedAt`, `@@index([tenantId, updatedAt])`) with reverse relations on `Tenant` and `Channel`.
- Added strictly additive, idempotent migration `studio/src/models/migrations/20261215120000_add_channel_memories/migration.sql`.
- Created `studio/src/models/repositories/channel-memory.repository.ts` with optimistic version locking (`ChannelMemoryVersionConflictError`) and `InMemoryChannelMemoryRepository`.
- Extended `studio/src/agents/performance-analytics/attribution.ts` with `alignRetentionCurveToTimeline` and `alignRetentionCurveToBible` mapping YouTube `retentionCurve` (`elapsedVideoTimeRatio`) onto `ProductionBible` chapters and `visualStrategy` stretches (flagging steep drops and `>15s` consecutive static `ai-still` stretches).
- Created `studio/src/channel-memory/` (`schema.ts`, `store.ts`, `analyzer.ts`, `index.ts`, `channel-memory.test.ts`):
  - Non-clickbait composite objective (`35%` 30s retention + `45%` APV + `20%` accuracy/integrity; raw views excluded per `ADR-004`), with graceful fallback when `retentionCurve === null` (scorecard / Critic telemetry).
  - Dual `ChannelMemoryStore`: `JsonChannelMemoryStore` (`studio/data/benchmarks/channel-memory.json`) and `PostgresChannelMemoryStore` (wrapping `channel-memory.repository.ts`).
  - `updateChannelMemory` enforces provenance tagging (`runIds[]`, `corroboratingCount`, `founderConfirmed`, `confidence`, `lastVerifiedAt`) and requires `>= 2` corroborating distinct episodes (or explicit founder confirmation) before promoting rules from `'tentative'` to `'active'`.
  - Zero vector databases added; legacy `state-machine.ts` untouched.
- Wired read-only Layer 5/8 `<channel-memory>` XML injection (`formatChannelMemoryBlock`) into `studio/src/story-tests/story-architect.ts` and `studio/src/agents/visual-director/index.ts`.

### Deliverable 3 — Narration Pause Stacking, SFX Presence/Foley & Timestamped Review Output
- `studio/src/agents/video-generation/long-narration.ts`: Added `SILENCE_TRIM_VERSION = 'siltrim-v1'` (in chunk cache key) + `buildTtsSilenceTrimFilter()` stripping leading/trailing `<-45 dB` silence and clamping intra-chunk pauses `> 0.55s` to `~0.35s` via FFmpeg `silenceremove` (`stop_silence=0.35:detection=rms` + `areverse` trailing trim), with zero-duration fallback safety. Added optional `repairNonce` on `ChapterNarrationDirectionOverride`.
- `studio/src/agents/audio-director/index.ts`: Tightened routine `gapBeforeSec` to `0.65s` (keeping `1.05s` for `turning-point` chapters); removed muffled adjectives from `sfxPromptForKind`; added airy mid-high `reveal-swell` prompt with expanded `1.2s` gap-snap window; switched `mechanism` prompt to consume `VisualDirector`'s physical Foley `sfxHint` instead of raw `spokenAnchor` narration; recalibrated mix gains (`chapter-slate: -8 dB`, `reveal-swell: -8 dB`, `mechanism: -9 dB`, `card-tick: -11 dB`, `SPEECH_OVERLAP_DUCK_DB = -2`).
- `studio/src/media/elevenlabs-client.ts`: Bumped `SFX_NORM_VERSION = 3` and added `highpass=f=120,` before `loudnorm=I=-16:TP=-1.5:LRA=7`.
- `studio/src/agents/visual-director/schema.ts`, `index.ts`, & `studio/src/prompts/system-prompts.ts`: Added optional `sfxHint` (`string | null`) for physical Foley cues.
- `studio/scripts/benchmark-explainer.ts`:
  - Reserved `-24 dB` `silenceWindows` strictly for genuine `turning-point` chapter transitions (`>= 0.85s`).
  - Wired `JsonChannelMemoryStore`, `runSurgicalRepairLoop`, `--no-repair`, `--channel-id`, `--record-scorecard`, and `--founder-confirmed`.
  - Added timestamped Founder Review output (`SFX Cues`, `Generative Video Clips`, `Chapter Transitions`, `Repair History`) persisted in `run-summary.json`, written into `scorecard-template.md`, and printed to console at run end.
  - Skips writing `channel-memory.json` on `--stub` / `--render-only` runs.

---

## Prompt Layer Check (`PROMPT_LAYERS.md`)
- `studio/src/story-tests/story-architect.ts` & `studio/src/agents/visual-director/index.ts`: `<channel-memory>` injected as read-only Layer 5/8 stage context explicitly marked data-only (`do NOT override brief facts, factPolicy, or channel defaults`). No system-prompt layer duplicates it.
- `studio/src/prompts/system-prompts.ts` (`buildVisualDirectorSystemPrompt`): Layer 2 task prompt updated with optional `sfxHint` JSON field describing physical Foley cues (channel-neutral; `prompt-goldens.test.ts` untouched and passing `2/2`).

## Zero-Channel-Literal Scan (`STATUS` Rule 4)
Ran PowerShell `Select-String` across all created/modified `studio/src/` non-test files (`repair-controller`, `channel-memory`, `channel-memory.repository.ts`, `attribution.ts`, `audio-director/index.ts`, `story-architect.ts`, `visual-director/index.ts`, `long-narration.ts`, `elevenlabs-client.ts`) for `Mexico City|Tenochtitlan|Texcoco|Netherlands|Oosterschelde|Maeslant|Watersnoodramp|Panama|Culebra|Gatun|Lesseps|Gorgas|NIYT|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK`: **0 matches** (exit 0).

---

## Files Created / Modified

- **Created:**
  - `studio/src/agents/repair-controller/index.ts`
  - `studio/src/agents/repair-controller/repair-controller.test.ts`
  - `studio/src/channel-memory/schema.ts`
  - `studio/src/channel-memory/store.ts`
  - `studio/src/channel-memory/analyzer.ts`
  - `studio/src/channel-memory/index.ts`
  - `studio/src/channel-memory/channel-memory.test.ts`
  - `studio/src/models/repositories/channel-memory.repository.ts`
  - `studio/src/models/migrations/20261215120000_add_channel_memories/migration.sql`
  - `docs/execution/path-b/reports/phase3-task2.md`
- **Modified:**
  - `studio/src/ai-video/{cache,types,client,stub}.ts`
  - `studio/src/ai-visuals/{cache,types,client}.ts`
  - `studio/src/agents/asset-router/index.ts`
  - `studio/src/types/production-bible.ts`
  - `studio/src/models/schema.prisma`
  - `studio/src/agents/performance-analytics/attribution.ts`
  - `studio/src/story-tests/{story-architect,story-architect.test}.ts`
  - `studio/src/agents/visual-director/{schema,index,visual-director.test}.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/agents/video-generation/{long-narration,long-narration.test}.ts`
  - `studio/src/agents/audio-director/{index,audio-director.test}.ts`
  - `studio/src/media/{elevenlabs-client,stt-migration.test}.ts`
  - `studio/scripts/benchmark-explainer.ts`

---

## Verification Results

```text
> npx prisma generate --schema=src/models/schema.prisma      -> Generated Prisma Client (v6.19.3) in 364ms
> Scratch Postgres 18 deploy (28 migrations incl. channel_memories) -> All migrations applied + re-run migration.sql idempotent OK + scratch DB dropped
> npm run typecheck                                          -> 0 errors
> npm run lint                                               -> 0 errors, 0 warnings
> npm run build                                              -> 0 errors
> npx tsc --noEmit ... scripts/benchmark-explainer.ts        -> 0 errors
> Vitest (full batch: 21 files, 169 tests)                   -> 165 passed; 4 test-fixture issues fixed & re-verified:
    - src/channel-memory/channel-memory.test.ts              -> 5/5 passed
    - src/agents/repair-controller/repair-controller.test.ts -> 6/6 passed
    - src/agents/prompt-goldens.test.ts                      -> 2/2 passed
> npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 60 --renderer remotion --stub -> $0.0000, output rendered (82.4s, 14 beats, 8s genVideoSec), Founder Review Timestamps emitted cleanly (Ch2 turning-point pause=1.05s/-24 dB dip=yes; Ch3 routine pause=0.65s/-24 dB dip=no). Stub deterministic gate flagged 12.2s synthetic stub still shot vs 7.5s limit (expected on unpunctuated stub text).
```

---

## Pending Live Benchmarks (Held for `P3-T3`)
Per founder sequencing direction (2026-12-15), live paid `180s` `B1`, `B2`, and `B3` cuts are **held** until `P3-T3` merges into `origin/main` so the live validation runs include `P3-T3`'s curated `explainer` SFX library and 3-track/mood music beds alongside these pause/mix fixes and `runSurgicalRepairLoop`.

- `B1` (`180s`): `PENDING_P3_T3_MERGE`
- `B2` (`180s`): `PENDING_P3_T3_MERGE`
- `B3` (`180s`): `PENDING_P3_T3_MERGE`

## Deviations from Spec
1. `story-architect` lives at `studio/src/story-tests/story-architect.ts` (not `studio/src/agents/story-architect/index.ts`).
2. `spend-reservation` lives at `studio/src/run-pipeline/spend-reservations.ts` (not `studio/src/models/repositories/spend-reservation.repository.ts`).
3. `prisma migrate deploy` was verified on an isolated Postgres 18 scratch DB (`sevenai_p3_t2_migtest`) instead of `sevenai_dev` because `sevenai_dev` has 4 unrelated unapplied Sprint 6 migrations including `20261102000000_retire_channel_style_voice`.
4. Live `180s` `B1`–`B3` benchmark cuts and PR opening are held until `P3-T3` merges into `origin/main`.
