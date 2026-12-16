# Path B Phase 3 Task 2: Surgical Self-Healing Loop & Retention-Backed Channel Memory

**Date**: 2026-12-16
**Status**: Complete — Code, Migration, `P3-T3` Merge, Verification Checks, Live `180s` `B1` Repair Cut, Blind-Watch Closure (VisualDirector / AssetRouter / Critic / EditorialCard), Step B Critic Negative-Checks & Step C Fresh `B2`/`B3` Plan Runs Executed (PR `#223`)
**Branch / worktree / PR**: `PATH_B_P3_T2_BE` / `D:\Study Material\7AI-PATH_B_P3_T2_BE` / PR `#223` (`https://github.com/Neeraj1002/7AI/pull/223`)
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
- `origin/main` Merge (`P3-T3`, `3114f6b`) & `sfx_audibility` EBU Floor Sentinel Fix:
  - Merged `P3-T3` (`0e880e0`, PR `#222`) into `PATH_B_P3_T2_BE` preserving `pickSfxFromLibrary` + curated `explainer` SFX/music beds while applying a shared `targetBaseGainForKind` mix floor (`-8/-8/-9/-11 dB`), `sfxHint`, and `cardKind` forwarding.
  - Fixed `studio/src/agents/video-intelligence/multimodal-critic.ts` (`sfx_audibility`) so EBU R128's `-70.0 LUFS` unmeasured-floor sentinel (`lufs <= -69` on sub-400ms transient clips such as `exp-card-tick-01.mp3`) falls back to `probeVolumeStats` `meanVolumeDb` (`-21.6 dB` mean / `-2.2 dB` peak) instead of falsely blocking Gemini review.
- Real Pacing-Hold Attribution, Split-Hold Resolution & `--repair-existing` Follow-up:
  - Fixed `studio/src/agents/video-intelligence/multimodal-critic.ts` so `isShotHold` evaluates before `isDuration` (avoiding `"across the narration"` substring false match) and attributes `pacing_hold_exceeded` directly to each offending non-`video-clip` scene's `beatId: s.sceneId` and `timestampSec: s.startSec` (never `0:0`).
  - Extended `studio/src/agents/repair-controller/index.ts` and `studio/scripts/benchmark-explainer.ts`: `splitHoldBeatInPlan` splits offending `ai-still` beats into complementary animated holds (`maxHoldSec = 7.0s`, `$0.00` cloned cached `shotAsset`), `defaultRepairAudio` normalizes Critic-flagged mispronounced tokens (e.g. `1,836` -> `one thousand eight hundred thirty-six`) inside the targeted chapter, and `renderPathBFromAssets` guarantees every non-`video-clip` still hold fits `<= 7.2s`. Added `--repair-existing` + `--verdict-from` to iterate directly on cached cuts, and synced `checkpoint.video.chapterTimings`/`narrationSeconds`/`sceneMappingPath` when repair rounds update audio or scene splits.
  - Pruned stale pre-fix hazard `58ec21513e9a` (`sfx_inaudible: -70.0 LUFS`) from `studio/data/benchmarks/channel-memory.json`.
- Blind-Watch Closure: VisualDirector, AssetRouter, Critic Independence & EditorialCard Polish:
  - `studio/src/prompts/system-prompts.ts` (`buildVisualDirectorSystemPrompt`): Added Scale Separation rule (forbids merging tiny biological/physical agents at oversized scale into human/architectural wide scenes; mandates realistic scale or circular magnifying-loupe inset), Physical-Only Accent rule (restricts accent traces strictly to physical pathways/boundaries; forbids floating air tethers or symbolic door slashes), and strict `"stock-clip"` vs. illustration alignment.
  - `studio/src/agents/asset-router/index.ts`: Added `isPurelyIllustratedStyle` guard downgrading `stock-clip` -> `ai-still` via `beat.stillPrompt` (`illustrated_style_stock_clip_guard`) before any stock search on illustrated/diagram channels.
  - `studio/src/prompts/system-prompts.ts` (`buildMultimodalVideoCriticPrompt`): Added Viewer-First Independent Judgement Rule forbidding the Critic from excusing grotesque scale distortions, comic/cartoon style drift, symbolic door slashes, or live-action stock footage inside illustrated channels even if `<beats-context>` requested them.
  - `studio/src/remotion/math.ts` & `studio/src/remotion/components/EditorialCards.tsx`: Updated `MapRouteView` (`shouldShowRegionalLocator`) to force the regional locator inset on tight `< 4 deg` coastal/isthmus zooms even when coastlines are in view, and updated `StatChartView` (`resolveStatChartMaxValue`, fast-settle `0.30 + 0.70 * grow` spring, higher bar/track contrast) to anchor percentage charts `<= 100` to `maxVal = 100`.

---

## Prompt Layer Check (`PROMPT_LAYERS.md`)
- `studio/src/story-tests/story-architect.ts` & `studio/src/agents/visual-director/index.ts`: `<channel-memory>` injected as read-only Layer 5/8 stage context explicitly marked data-only (`do NOT override brief facts, factPolicy, or channel defaults`). No system-prompt layer duplicates it.
- `studio/src/prompts/system-prompts.ts` (`buildVisualDirectorSystemPrompt`): Layer 2 task prompt updated with optional `sfxHint` JSON field describing physical Foley cues (channel-neutral; `prompt-goldens.test.ts` untouched and passing `2/2`).

## Zero-Channel-Literal Scan (`STATUS` Rule 4)
Ran PowerShell `Select-String` across all `26` modified/created `studio/src/` non-test `.ts*` files (`git diff --name-only origin/main...HEAD -- studio/src/` plus unstaged modified files) for `Mexico City|Tenochtitlan|Texcoco|Netherlands|Oosterschelde|Maeslant|Watersnoodramp|Panama|Culebra|Gatun|Lesseps|Gorgas|NIYT|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK`: **0 matches** (`TOUCHED_ZERO_LITERALS_OK (26 files)`). Across the entire `studio/src/` tree, only pre-existing `studio/src/llm/canary.ts` matched.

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
  - `studio/src/agents/video-intelligence/{multimodal-critic,multimodal-critic.test}.ts`
  - `studio/src/agents/asset-router/{index,asset-router.test}.ts`
  - `studio/src/remotion/{math,math.test,components/EditorialCards}.{ts,tsx}`
  - `studio/scripts/benchmark-explainer.ts`

---

## Verification Results (Post-Final-Edit)

```text
> npx prisma generate --schema=src/models/schema.prisma      -> Generated Prisma Client (v6.19.3) in 329ms (prior pass; schema unchanged after)
> Scratch Postgres 18 deploy (28 migrations incl. channel_memories) -> All migrations applied + re-run migration.sql idempotent OK + scratch DB dropped
> npm run typecheck                                          -> 0 errors
> npm run lint                                               -> 0 errors, 0 warnings
> npm run build                                              -> 0 errors
> npx tsc --noEmit --strict ... scripts/benchmark-explainer.ts -> 0 errors
> Vitest (post-final-edit across 9 targeted suites)            -> 9/9 passed (61/61 tests passed):
    - src/agents/asset-router/asset-router.test.ts            -> 6/6 passed
    - src/remotion/math.test.ts                               -> 11/11 passed
    - src/editorial-cards/render.test.ts                      -> 5/5 passed
    - src/editorial-cards/layout.test.ts                      -> 7/7 passed
    - src/agents/visual-director/visual-director.test.ts      -> 6/6 passed
    - src/agents/video-intelligence/multimodal-critic.test.ts -> 15/15 passed
    - src/agents/repair-controller/repair-controller.test.ts  -> 7/7 passed
    - src/channel-direction/prompt-neutrality.test.ts         -> 2/2 passed
    - src/agents/prompt-goldens.test.ts                       -> 2/2 passed
> Zero-channel-literal scan across touched studio/src/*.ts*     -> TOUCHED_ZERO_LITERALS_OK (26 files)
```

---

## Live `180s` Benchmark Validation (`B1` Repaired Pass, `B2` & `B3` Step B Negative-Checks + Step C Fresh Plan Runs)

### Step B — Critic Negative-Checks (`$0.05` Gate Before Regeneration)
- **`B3` (`2026-12-16_11-53-41` against `06-17-38/output-r1.mp4`):** `verdict=surgical_fix`, `$0.0351`, `visualConsistency=4` — independently flagged **8 blocking defects**: `0:7` comic-book style rupture, `1:1`/`1:2`/`1:4`/`2:0`/`2:2`/`2:3` giant mosquitoes & floating orange tethers (`visual_physics_error`), and `1:7` diagonal orange slash painted on doors (`visual_physics_error`).
- **`B2` (`2026-12-16_11-57-39` against `09-55-10/output-r2.mp4`):** `verdict=surgical_fix`, `$0.0386`, `visualConsistency=5` — flagged **`2:0` live-action harbor drone stock clip** (`visual_style_rupture`) and `0:3` antique cliff engraving (`visual_physics_error`).

### Final Cuts Summary & All 10 Dimension Scores

| Brief | Final Cut | Run Cost / Delta | Mode & Notes | Verdict | Dimension Scores (`hook / sync / visCon / motion / card / prosody / mix / pacing / fact / coh`) |
|---|---|---|---|---|---|
| **B1** (Mexico City) | [B1 output-r2.mp4](file:///D:/Study%20Material/7AI-PATH_B_P3_T2_BE/studio/data/benchmarks/B1/2026-12-16_09-28-08/output-r2.mp4) | `$0.4972` delta (kept untouched) | `--repair-existing`: `touched=['0:0','1:8']`, `bestRound=2` | **`pass`** (`surgical_fix -> pass`) | `9 / 9 / 9 / 8 / 9 / 9 / 9 / 9 / 10 / 9` (**8/8** det. passed) |
| **B2** (Netherlands Delta) | [B2 output-r2.mp4](file:///D:/Study%20Material/7AI-PATH_B_P3_T2_BE/studio/data/benchmarks/B2/2026-12-16_12-02-09/output-r2.mp4) | `$2.2861` (`--from-stage plan`, `delta=$0.2929`) | Zero stock clips (`downgrades=0` R0); R1 `1:9` video->still; R2 `still:1:4` + `ch[0]` (`needs_human_review`: `"1,836"` & `2:12` dissolve overlap) | `surgical_fix` (`score: -2.00 -> 3.50`) | `7 / 8 / 7 / 8 / 9 / 5 / 8 / 8 / 9 / 7` (**8/8** det. passed) |
| **B3** (Panama Canal) | [B3 output.mp4](file:///D:/Study%20Material/7AI-PATH_B_P3_T2_BE/studio/data/benchmarks/B3/2026-12-16_14-54-15/output.mp4) | `$2.3195` (`--from-stage plan`, `$0.00` repair) | Zero stock clips, zero comic/kaiju/slash defects; passed `MultimodalCritic` on Round 0 (3 `acceptable` notes: `0:9` waypoint index `1` vs `3`, `1:5`/`2:3` loupe inset grazing top edge; runtime `196.0s` vs `180s` target) | **`pass`** | `9 / 9 / 9 / 8 / 8 / 9 / 9 / 9 / 10 / 9` (**8/8** det. passed) |

---

### B1 Exact Timestamps (`2026-12-16_09-28-08` — [B1 output-r2.mp4](file:///D:/Study%20Material/7AI-PATH_B_P3_T2_BE/studio/data/benchmarks/B1/2026-12-16_09-28-08/output-r2.mp4))

**SFX Cues (`12` cues)**
| Time | Kind | Gain (dB) | Placement | Reason |
|---|---|---:|---|---|
| `00:00.0` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:0` |
| `00:13.5` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:4` |
| `00:26.7` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:7` |
| `00:40.6` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:11` |
| `00:47.5` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:13` |
| `00:55.1` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:15` |
| `01:03.2` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 0:17` |
| `01:22.3` | `mechanism` | -9 | `speech-gap` | `mechanism motion 1:6` |
| `01:29.3` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 1:8` |
| `01:36.6` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 1:10` |
| `02:01.9` | `reveal-swell` | -10 | `speech-ducked` | `reveal beat 1:18` |
| `02:38.8` | `card-tick` | -13 | `speech-ducked` | `editorial-card 2:8` |

**Generative Video Clips & Chapter Transitions (`B1`)**
| Clip Range | Beat ID | Clip / Beat (s) | Rate |
|---|---|---:|---:|
| `00:00.0–00:03.3` | `0:0` | 4.00 / 3.32 | 1.00x |
| `00:55.1–00:58.7` | `0:15` | 4.00 / 3.56 | 1.00x |
| `01:22.0–01:25.1` | `1:6` | 4.00 / 3.06 | 1.00x |
| `01:29.3–01:34.7` | `1:8` | 4.00 / 5.40 | 0.74x |

- `00:00.0` Ch 1 (`mysterious`, `0.00s`, `-24 dB dip: no`) — *Steps Added to a Monument*
- `01:06.4` Ch 2 (`calm`, `0.65s`, `-24 dB dip: no`) — *Pumping Collapses the Clay*
- `02:05.3` Ch 3 (`inspirational`, `0.65s`, `-24 dB dip: no`) — *Draining a Sinking Basin*

---

### B2 Exact Timestamps (`2026-12-16_12-02-09` — [B2 output-r2.mp4](file:///D:/Study%20Material/7AI-PATH_B_P3_T2_BE/studio/data/benchmarks/B2/2026-12-16_12-02-09/output-r2.mp4))

**SFX Cues (`9` cues)**
| Time | Kind | Gain (dB) | Placement | Reason |
|---|---|---:|---|---|
| `00:09.9` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:2` |
| `00:16.8` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:4` |
| `00:45.5` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:11` |
| `01:03.5` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:15` |
| `01:37.4` | `card-tick` | -13 | `speech-ducked` | `editorial-card 1:8` |
| `02:02.0` | `card-tick` | -13 | `speech-ducked` | `editorial-card 1:13` |
| `02:21.2` | `card-tick` | -13 | `speech-ducked` | `editorial-card 2:4` |
| `02:42.4` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 2:10` |
| `02:56.1` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 2:14` |

**Generative Video Clips & Chapter Transitions (`B2`)**
| Clip Range | Beat ID | Clip / Beat (s) | Rate |
|---|---|---:|---:|
| `00:09.9–00:14.4` | `0:2` | 4.00 / 4.48 | 0.89x |
| `00:16.8–00:20.8` | `0:4` | 4.00 / 3.95 | 1.00x |
| `00:45.5–00:50.8` | `0:11` | 4.00 / 5.26 | 0.76x |

- `00:00.0` Ch 1 (`mysterious`, `0.00s`, `-24 dB dip: no`) — *The Night the Dikes Gave Way*
- `01:06.1` Ch 2 (`calm`, `0.65s`, `-24 dB dip: no`) — *Shorten the Coast, Spare the Tide*
- `02:07.6` Ch 3 (`inspirational`, `0.65s`, `-24 dB dip: no`) — *The Gate That Floats and Sinks*

**Repair History (`B2`)**
| Round | Touched Beats | Action | Delta USD | Before -> After |
|---:|---|---|---:|---|
| 1 | `1:9` | `downgrade video->still:1:9` | `$0.0588` | `surgical_fix -> surgical_fix` |
| 2 | `1:4` | `regen still:1:4; audio_line:ch[0]` | `$0.2341` | `surgical_fix -> surgical_fix` |

---

### B3 Exact Timestamps (`2026-12-16_14-54-15` — [B3 output.mp4](file:///D:/Study%20Material/7AI-PATH_B_P3_T2_BE/studio/data/benchmarks/B3/2026-12-16_14-54-15/output.mp4))

**SFX Cues (`12` cues)**
| Time | Kind | Gain (dB) | Placement | Reason |
|---|---|---:|---|---|
| `00:03.1` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:1` |
| `00:21.0` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:5` |
| `00:32.0` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:7` |
| `00:39.7` | `card-tick` | -13 | `speech-ducked` | `editorial-card 0:9` |
| `00:52.5` | `mechanism` | -11 | `speech-ducked` | `mechanism motion 0:13` |
| `01:00.9` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 0:16` |
| `01:34.7` | `reveal-swell` | -10 | `speech-ducked` | `reveal beat 1:8` |
| `01:44.8` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 1:11` |
| `02:02.1` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 1:16` |
| `02:51.1` | `card-tick` | -13 | `speech-ducked` | `editorial-card 2:10` |
| `02:58.4` | `card-tick` | -13 | `speech-ducked` | `editorial-card 2:12` |
| `03:13.4` | `reveal-swell` | -8 | `speech-gap` | `reveal beat 2:16` |

**Generative Video Clips & Chapter Transitions (`B3`)**
| Clip Range | Beat ID | Clip / Beat (s) | Rate |
|---|---|---:|---:|
| `00:03.1–00:05.9` | `0:1` | 4.00 / 2.80 | 1.00x |
| `00:35.8–00:39.6` | `0:8` | 4.00 / 3.80 | 1.00x |
| `00:52.5–00:56.5` | `0:13` | 4.00 / 4.00 | 1.00x |
| `01:04.5–01:06.7` | `1:0` | 4.00 / 2.14 | 1.00x |

- `00:00.0` Ch 1 (`mysterious`, `0.00s`, `-24 dB dip: no`) — *The Trench That Kept Filling Back In*
- `01:04.5` Ch 2 (`calm`, `0.65s`, `-24 dB dip: no`) — *Fever, Debt, and Collapse*
- `02:06.1` Ch 3 (`inspirational`, `0.65s`, `-24 dB dip: no`) — *Lifting Ships Instead of Cutting Down*

## Deviations from Spec
1. `story-architect` lives at `studio/src/story-tests/story-architect.ts` (not `studio/src/agents/story-architect/index.ts`).
2. `spend-reservation` lives at `studio/src/run-pipeline/spend-reservations.ts` (not `studio/src/models/repositories/spend-reservation.repository.ts`).
3. `prisma migrate deploy` was verified on an isolated Postgres 18 scratch DB (`sevenai_p3_t2_migtest`) instead of `sevenai_dev` because `sevenai_dev` has 4 unrelated unapplied Sprint 6 migrations including `20261102000000_retire_channel_style_voice`.
4. Final Step C `B2` (`12-02-09`) and `B3` (`14-54-15`) runs used `--from-stage plan` reusing approved scripts while `B1` (`09-28-08`) remained untouched at `verdict=pass`.
