# Sprint 7 Bug Fix: Long-Form `batchReplySchema` Optional-Parameter Overflow, Shorts Secondary `quoteVoice`, and Short Editorial-Card / Alignment Reliability

**Date**: 2026-12-01
**Status**: Complete
**Branch / worktree / PR**: `SPRINT7_BUG_SHORTS_QUOTE_LONG_SCHEMA` / `D:/Study Material/7AI-SPRINT7_BUG_SHORTS_QUOTE_LONG_SCHEMA` / PR #180
**Task doc**: committed in `9800232` (`SPRINT7_BUG_SHORTS_QUOTE_LONG_SCHEMA_DOC: add task doc`); revisions picked up: `r1` (identical to `D:\Study Material\7AI\docs\execution\sprint7\bugs\tasks\shorts-quote-voice-and-long-plan-schema.md`)
**Files Created**: 2 (`studio/src/llm/schema-limits.test.ts`, `docs/execution/sprint7/bugs/reports/shorts-quote-voice-and-long-plan-schema.md`)
**Files Modified**: 12 (`plan-long.ts`, `plan-long.test.ts`, `long-narration.ts`, `index.ts`, `index.test.ts`, `system-prompts.ts`, `prompt-goldens.json`, `plan.test.ts`, `editorial-cards/layout.ts`, `editorial-cards/map-render.ts`, `editorial-cards/layout.test.ts`, plus task doc sync)
**Tests**: All Passing (`227` passed, `14` DB-gated skipped / `1891` passed, `85` skipped on pre-merge full suite with `--maxWorkers=4`; `10` focused test files / `83` tests passed post-`origin/main` merge)

---

## R0: Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
| --- | --- | --- |
| `studio/src/agents/video-generation/plan-long.ts` (`batchReplySchema`, `planChapter`, `callLLM`) | **Confirmed** | `batchReplySchema(ids)` (12 scenes × `EditorialCardSpecSchema` union + `focalBox` + `continuityGroup` + `audioLayer`) compiled to **373** optional JSON Schema properties vs. Anthropic's limit of **24**, and `planChapter` passed `outputSchema: schema` into `callLLM`. |
| `studio/src/agents/video-generation/long-narration.ts` (`segmentChapterQuotes`, `-16 LUFS` normalization, `resolvePairedQuoteVoice`) | **Discrepancy (function naming)** | The task doc referred to `segmentChapterNarrationWithQuotes` and `synthesizeSegmentedVoice`; the actual file exports `segmentChapterQuotes` and kept `joinAudio(..., normalizeSegments)` private alongside `narrateChapters`. Shared `synthesizeSegmentedNarration` and `synthesizeSegmentAudioChunk` were extracted directly in `long-narration.ts`. |
| `studio/src/agents/video-generation/index.ts` (line 573 TTS & `VideoGenerationResult`) | **Confirmed** | `generateVideo` called `synthesizeSpeech(params.scriptText, ...)` once with `params.voice` and had no `quoteVoice` / `usedQuoteVoice` fields in `VideoGenerationOutputSchema` or `VideoGenerationUsage.metadata`. |
| `studio/src/prompts/system-prompts.ts` (`buildShortPlannerSystemPrompt`) | **Confirmed** | Layer 2 still introduced `editorialCards` and `shortScenes` under `"Optional per-scene arrays (omit unless needed...)"`, causing Short planners to omit `editorialCards` and `shortScenes`. |
| All `callLLM` / `callLLMJson` / `callJson` `outputSchema` sites across `studio/src/` | **Confirmed** | Audited every non-test call site across `studio/src/`. Every remaining `outputSchema` has `0–9` optional properties (`<= 24`): `ScriptGenerationOutputSchema` (`0`), `LongScriptReplySchema` (`0`), `ReviewReplySchema` (`7`), `MultimodalVerdictSchema` (`9`), `CuriosityBriefSchema` (`0`), `ConceptsReplySchema` (`0`), `ColdReaderSchema` (`0`), `DefectSchema` (`0`), `CriticSchema` (`0`), `PayoffSchema` (`0`), `CompareSchema` (`0`), `AngleReplySchema` (`0`), `PairReaderReplySchema` (`0`), `ColdReaderReplySchema` (`0`), `PromiseMatchReplySchema` (`0`). |
| Latent defect found during R1 testing (`studio/src/editorial-cards/layout.ts` & `map-render.ts`) | **Discrepancy / Fixed** | `layout.ts:390` set `minFontPx = isLong ? 42 : 34` for `map-route`. At `1920px` width, `42 * 360 / 1920 = 7.875px` (`7.9px < 8.0px` `MIN_PHONE_360_BODY_PX`), causing every long-form `map-route` card to fail `validateEditorialPlanCards(plan, 'long')`. Raised to `isLong ? 44 : 34` (`8.3px` at `360px` preview) and updated `map-render.ts` font sizes (`isLong ? 44 : 34` labels, `isLong ? 48 : 38` title). |

---

## What Was Done

1. **R1 — Long-Form `batchReplySchema` Overflow Fix & `$0` Schema Limits Guard (`plan-long.ts`, `schema-limits.test.ts`, `layout.ts`, `map-render.ts`)**:
   - Stopped passing `outputSchema: schema` from `planChapter` (`studio/src/agents/video-generation/plan-long.ts`) to `callLLM`, matching Shorts `plan.ts`. Exported `batchReplySchema` and kept `extractJsonObjectText` + `rejectDuplicateSceneIds` + `schema.safeParse(object)` with the existing 1-retry correction prompt and batch-split fallback.
   - Added `studio/src/llm/schema-limits.test.ts` exporting `countSchemaOptionalParams(zodSchema)` (via `z.toJSONSchema`), proving `batchReplySchema(12)` triggers `373 > 24`, verifying every remaining `outputSchema` passed to `callLLM` / `callLLMJson` / `callJson` is `<= 24` optional parameters (`0–9`), and scanning all non-test `.ts` files in `studio/src/` so no unguarded `outputSchema` call site can be added silently.
   - Updated `plan-long.test.ts` (asserting `req.outputSchema` is `undefined`, testing strict batch validation locally, and verifying a 12-scene batch with `stat-chart`, `split-compare`, `map-route`, `timeline`, `focalBox`, and `continuityGroup` passes with correction retry).
   - Fixed the discovered long-form `map-route` phone-preview font-size floor in `editorial-cards/layout.ts` (`42px` -> `44px`) and `editorial-cards/map-render.ts`, with coverage in `editorial-cards/layout.test.ts`.

2. **R2 — Shared Paired Secondary `quoteVoice` in Shorts (`long-narration.ts`, `index.ts`)**:
   - Extracted `synthesizeSegmentAudioChunk` and exported `synthesizeSegmentedNarration` in `studio/src/agents/video-generation/long-narration.ts`, reusing `segmentChapterQuotes`, `resolvePairedQuoteVoice`, `splitIntoChunks`, `chunkKey` (keyed by `voice`, `ttsModel`, `direction`, `text`, and `speakerRole`), `silenceFile`, and `joinAudio(..., true)` (`loudnorm=I=-16:TP=-1.5:LRA=11` + `aresample=24000` + `concat`).
   - Preserved `MEDIA_STUB=1` compatibility by writing `${outputPath}.stub-text.txt` when segmented audio is concatenated so `transcribe()` receives full spoken word timestamps.
   - Wired `synthesizeSegmentedNarration` into `generateVideo` (`studio/src/agents/video-generation/index.ts`) before `transcribe`, keeping `shorts-command.test.ts` separate video/audio filtergraphs unchanged and falling back cleanly to a single `synthesizeSpeech` call when no verbatim quote span exists or no distinct contrast voice is available.
   - Added optional `voice` / `quoteVoice` / `usedQuoteVoice` telemetry fields to `VideoGenerationOutputSchema` and `ttsVoice` / `quoteVoice` / `usedQuoteVoice` to `VideoGenerationUsage.metadata`, plus a `[video_generation]` log line when secondary voice fires.
   - Added stubbed end-to-end Shorts tests in `studio/src/agents/video-generation/index.test.ts` verifying both multi-voice quote synthesis (valid muxed `9:16` MP4 + distinct voices) and single-voice fallback without quotes.

3. **R3 — Layer 2 Short Planner `editorialCards` & `shortScenes` Guidance (`system-prompts.ts`)**:
   - Updated **Layer 2** (`buildShortPlannerSystemPrompt` in `studio/src/prompts/system-prompts.ts`) to explicitly instruct `hybrid` and `ai-stills` plans to populate `1–2` matching `editorialCards` slots whenever the script or brief contains a verbatim quote, geographic route, timeline, metric/stat, or side-by-side comparison, and to include `shortScenes` with `shortScenes[i].words` set to `3–6` exact consecutive spoken words from the script (never a word count number).
   - Regenerated `studio/src/agents/prompt-goldens.json` (`12` `plan-short` golden entries) and added Layer 2 guidance assertions in `studio/src/agents/video-generation/plan.test.ts`. Verified `prompt-neutrality.test.ts` passes cleanly.

---

## R4: Same-Cause Sweep (Hard Rule 9)

**Cause 1**: Passing complex nested Zod schemas with many optional properties into `callLLM({ outputSchema })`, exceeding Anthropic's `24` optional-property grammar limit.
- `studio/src/agents/video-generation/plan-long.ts:233` (`batchReplySchema(12)` = `373` optionals): **fixed here** (removed `outputSchema`, retained `schema.safeParse`).
- `studio/src/agents/video-generation/plan.ts:480`: **left alone** (already omits `outputSchema` and parses with `ProductionPlanSchema.safeParse`).
- `studio/src/agents/script-generation/index.ts:284` (`ScriptGenerationOutputSchema` = `0`, `LongScriptReplySchema` = `0`): **left alone** (within `<= 24` limit; guarded by `schema-limits.test.ts`).
- `studio/src/agents/script-review/index.ts:56` (`ReviewReplySchema` = `7`): **left alone** (within `<= 24` limit; guarded by `schema-limits.test.ts`).
- `studio/src/agents/video-intelligence/index.ts:459` (`MultimodalVerdictSchema` = `9`): **left alone** (within `<= 24` limit; guarded by `schema-limits.test.ts`).
- `studio/src/packaging/generate.ts` & `studio/src/packaging/vision.ts` (`CuriosityBriefSchema`, `ConceptsReplySchema`, `ColdReaderSchema`, `DefectSchema`, `CriticSchema`, `PayoffSchema`, `CompareSchema` = `0` each): **left alone** (within `<= 24` limit; guarded by `schema-limits.test.ts`).
- `studio/src/story-tests/angle-step.ts` & `studio/src/story-tests/schemas.ts` (`AngleReplySchema`, `PairReaderReplySchema`, `ColdReaderReplySchema`, `PromiseMatchReplySchema` = `0` each): **left alone** (within `<= 24` limit; guarded by `schema-limits.test.ts`).
- `studio/src/llm/canary.ts:331` (`MultimodalVerdictSchema` = `9`): **left alone** (offline/canary script reusing `MultimodalVerdictSchema`).
- `app/`: **no hits** (`git grep -n "outputSchema\|synthesizeSpeech" -- app/` returned 0 matches).

**Cause 2**: Calling `synthesizeSpeech` directly on a full script without quote segmentation or paired `quoteVoice`.
- `studio/src/agents/video-generation/long-narration.ts:303`: **fixed/consolidated here** (shared `synthesizeSegmentAudioChunk` used by both `narrateChapters` and `synthesizeSegmentedNarration`).
- `studio/src/agents/video-generation/index.ts:573`: **fixed here** (replaced direct `synthesizeSpeech` call with `synthesizeSegmentedNarration`).
- `studio/src/media/index.ts` & `studio/src/media/client.ts`: **left alone** (provider capability layer implementing `synthesizeSpeech`).

**STATUS Rule 4 Proof (Zero Channel-Specific Literals Added)**:
- `git diff -- studio/ app/` inspected and `src/channel-direction/prompt-neutrality.test.ts` passes (`2/2` tests).

---

## Files Created/Modified

- **Created**:
  - `studio/src/llm/schema-limits.test.ts`
  - `docs/execution/sprint7/bugs/reports/shorts-quote-voice-and-long-plan-schema.md`
- **Modified**:
  - `studio/src/agents/video-generation/plan-long.ts`
  - `studio/src/agents/video-generation/plan-long.test.ts`
  - `studio/src/agents/video-generation/long-narration.ts`
  - `studio/src/agents/video-generation/index.ts`
  - `studio/src/agents/video-generation/index.test.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/agents/prompt-goldens.json`
  - `studio/src/agents/video-generation/plan.test.ts`
  - `studio/src/editorial-cards/layout.ts`
  - `studio/src/editorial-cards/map-render.ts`
  - `studio/src/editorial-cards/layout.test.ts`
  - `docs/execution/sprint7/bugs/tasks/shorts-quote-voice-and-long-plan-schema.md` (synced from source)

---

## Test Results

Post-`origin/main` merge (`84c0c0f` merged cleanly with 0 conflicts):

```
> npm --prefix studio run typecheck  -> exit 0
> npm --prefix studio run lint       -> exit 0
> npm --prefix studio run build      -> exit 0
> MEDIA_STUB=1 AI_VISUALS_STUB=1 STOCK_FOOTAGE_STUB=1 YOUTUBE_STUB=1 npx vitest run --maxWorkers=4 \
    src/llm/schema-limits.test.ts \
    src/agents/video-generation/plan-long.test.ts \
    src/agents/video-generation/plan.test.ts \
    src/agents/video-generation/index.test.ts \
    src/agents/video-generation/long-form.replay.test.ts \
    src/agents/video-generation/shorts-command.test.ts \
    src/agents/video-generation/long-narration.test.ts \
    src/agents/prompt-goldens.test.ts \
    src/channel-direction/prompt-neutrality.test.ts \
    src/editorial-cards/layout.test.ts

 Test Files  10 passed (10)
      Tests  83 passed (83)
```

Pre-merge full `studio` suite (`MEDIA_STUB=1 AI_VISUALS_STUB=1 STOCK_FOOTAGE_STUB=1 YOUTUBE_STUB=1 npm test -- --maxWorkers=4`):
- `Test Files  227 passed | 14 skipped (241)` (`14` DB-gated suites skipped)
- `Tests  1891 passed | 85 skipped (1976)`

*(Note: when run unconstrained with default full parallelism earlier, 2 CPU-contended tests — `motion-and-map.test.ts:67` and `voice-catalog.test.ts:100` — hit default vitest timeouts; both passed immediately on re-run (`8.78s`) and in the `--maxWorkers=4` full suite.)*

---

## Deviations from Spec

1. `long-narration.ts` exports `segmentChapterQuotes` rather than `segmentChapterNarrationWithQuotes` (and keeps `joinAudio` internal); `synthesizeSegmentedNarration` was exported as the shared multi-voice synthesis entrypoint reused by Shorts `index.ts`.
2. Fixed a latent bug in `studio/src/editorial-cards/layout.ts` (`map-route` long-form `minFontPx` raised from `42` to `44`, matching `8.3px >= 8.0px` at `360px` phone preview) and `studio/src/editorial-cards/map-render.ts` so the R1 `map-route` 12-scene long-form verification test passes `validateEditorialPlanCards`.
3. `app/node_modules/.bin/tsc` is not installed in the worktree (`app/` had zero changes).

---

## Hard Rule 6 Verification

- Merged `origin/main` (`84c0c0f`) into `SPRINT7_BUG_SHORTS_QUOTE_LONG_SCHEMA` (0 conflicts).
- Verified `docs/execution/sprint7/bugs/tasks/shorts-quote-voice-and-long-plan-schema.md` matches `D:\Study Material\7AI\docs\execution\sprint7\bugs\tasks\shorts-quote-voice-and-long-plan-schema.md` with zero diff.
- Verified `git diff --name-only origin/main...HEAD -- docs/` lists only:
  - `docs/execution/sprint7/bugs/tasks/shorts-quote-voice-and-long-plan-schema.md`
  - `docs/execution/sprint7/bugs/reports/shorts-quote-voice-and-long-plan-schema.md`
- Re-ran `typecheck`, `lint`, `build`, and all 10 focused test suites (`83/83` passed) after merging `origin/main`.

---

## Sign-Off

- Task Objective: Met
- Schema Impact: None (no Prisma/DB schema changes)
- Business Logic: Preserves `LongPlanningCheckpointSchema`, `callLLM` retry/split recovery, and separate Shorts FFmpeg video/audio filtergraphs
- Tests: Passing (`$0` stubs; live app/canary run not executed in this offline session)
- Ready for Integration: Yes
