# Sprint 7 Bug Fix: Long-Form `batchReplySchema` Optional-Parameter Overflow, Shorts Secondary `quoteVoice`, and Short Editorial-Card / Alignment Reliability

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only this bug-fix task's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-01, first issue (reproduced in live app runs on `One Thread History` Long-form and `Cold Open` Short).

**Objective**: Fix three defects discovered during live post-Sprint-7 app runs: (1) Long-form `planChapter` failing Anthropic's structured-output grammar limit (`373` optional parameters vs. limit `24`) due to `batchReplySchema(ids)` passing 12× `EditorialCardSpecSchema` into `callLLM(..., { outputSchema })`, (2) Shorts `index.ts` ignoring `quoteVoice` / multi-voice quote segmentation (`S7T2`), and (3) Shorts planner omitting `editorialCards` even when requested in the brief and lagging scene-to-narration alignment; while adding `$0` pre-app regression & schema-complexity guards so these failures are caught locally before any paid run.
**Duration**: 2 to 3 days (single backend engineer; offline unit + stubbed FFmpeg/Canvas replay tests + optional `$0.05` LLM-only dry canary).
**Depends On**: `main` (post-`PR #177` + `dd0a57d`).
**Owning Component**: Video Generation (`studio/src/agents/video-generation/plan-long.ts`, `long-narration.ts`, `index.ts`, `plan.ts`), Planner Prompts (`studio/src/prompts/system-prompts.ts`), LLM Guard Tests (`studio/src/llm/`).
**Success Criteria**:
1. Long-form `planChapter` (`plan-long.ts`) never triggers `Schemas contains too many optional parameters` regardless of `EditorialCardSpecSchema` complexity or `LONG_SCENES_PER_BATCH` size, and a `$0` automated test enforces the `<= 24` optional-parameter ceiling on every `outputSchema` passed to `callLLM` across the codebase.
2. Shorts (`index.ts`) reuses `long-narration.ts`'s quote segmentation (`segmentChapterNarrationWithQuotes`) + `resolvePairedQuoteVoice` + per-segment `-16 LUFS` normalization + FFmpeg concatenation so verbatim quotes in Shorts use the paired secondary voice cleanly.
3. Shorts `buildShortPlannerSystemPrompt` (`Layer 2`) reliably emits `editorialCards` when the brief contains verbatim quotes, routes, timelines, stats, or comparisons, and `shortScenes` alignment passes `scene-alignment.ts` without falling back to `distributeStillWindows`.
4. Full `npm run typecheck`, `npm run lint`, `npm run build`, and `studio` test suite pass using `$0` local stubs (`MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `YOUTUBE_STUB=1`).

---

## Task Requirement

### Context
Live app testing immediately after Sprint 7 Task 7 (`PR #177` + `dd0a57d`) surfaced three concrete defects that unit tests with mocked `callLLM` missed:

1. **Long-form `373` optional-parameter crash (`plan-long.ts:115-129,233`):**
   `planChapter` passes `outputSchema: batchReplySchema(ids)` to `callLLM`. With `LONG_SCENES_PER_BATCH = 12` and `EditorialCardSpecSchema` now containing 8 card types (each with multiple `.optional()` fields), Anthropic's grammar compiler counts **373 optional parameters** and rejects the request (`limit: 24`).
2. **Shorts missing secondary `quoteVoice` (`index.ts:573`):**
   `long-narration.ts` implements `segmentChapterNarrationWithQuotes` + `resolvePairedQuoteVoice`, but Shorts (`index.ts:573`) still calls `synthesizeSpeech(...)` once for the entire Short script with a single voice. A verbatim quote in a Short (`"I wanted to return it to its rightful home in Italy."`) plays in the same narrator voice.
3. **Shorts skipping `editorialCards` & timing drift (`system-prompts.ts`, `index.ts`):**
   Even when a Short brief explicitly requests a quote, route map, timeline, or comparison, the Short planner treated `editorialCards` as optional and emitted 100% `ai-still` scenes, while malformed/absent `shortScenes` caused visual cuts to lag ~8 seconds behind narration.

### Acceptance Criteria
- [ ] `plan-long.ts` (`planChapter`) no longer passes the 12-scene `EditorialCardSpecSchema` union as an LLM `outputSchema` (either omits `outputSchema` and parses/validates via `extractJsonObjectText` + `batchReplySchema(ids).safeParse(...)` with its existing correction retry, or uses a flat `<= 24`-optional schema and validates `editorialCard`/`focalBox`/`continuityGroup` locally in Zod).
- [ ] New `$0` deterministic guard test checks **all** `outputSchema` definitions passed to `callLLM` in `studio/src/` and fails if compiled optional-property count exceeds `24` (preventing recurrence).
- [ ] Shorts (`index.ts`) synthesizes quoted spans using the shared helper extracted from `long-narration.ts` (`segmentChapterNarrationWithQuotes` + `resolvePairedQuoteVoice` + `-16 LUFS` loudness match), populates `usedQuoteVoice` / `voice` telemetry cleanly, and preserves `shorts-command.test.ts` separate video/audio filtergraph invariants.
- [ ] `buildShortPlannerSystemPrompt` (**Layer 2** per `PROMPT_LAYERS.md`) instructs the Short planner to emit `1–2` `editorialCards` whenever the script/brief contains a verbatim quote, geographic route, timeline, stat, or comparison, and requires `shortScenes[].words` to be an exact 3–6 word spoken anchor string from the script.
- [ ] Zero channel-specific literals added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Fixes `video_generation` planning (`plan-long.ts`) and Shorts narration/planning (`index.ts`, `system-prompts.ts`).

### Preconditions
- `voice-catalog.config.ts` paired quote voice mapping (`resolvePairedQuoteVoice`) from Sprint 7 Task 2.
- `long-narration.ts` quote segmentation & `-16 LUFS` segment normalization helpers.

### Postconditions & Cache Invalidation Rules
- Shorts narration cache / temp segments include `speakerRole` and `voice` so toggling multi-voice or changing `quoteVoice` does not reuse single-voice audio.
- Long-form `planChapter` checkpointing (`LongPlanningCheckpointSchema`) continues to validate `editorialCard`, `continuityGroup`, `focalBox`, `pacingIntent`, and `visualKind` strictly in TypeScript before saving.

### Failure Modes & Handling
- If `resolvePairedQuoteVoice(primaryVoice)` returns `undefined` (no contrast voice configured) or the Short contains no verbatim quote span, Shorts falls back cleanly to single-voice `synthesizeSpeech` with zero errors.
- If `planChapter` receives malformed JSON or invalid `editorialCard` fields from the LLM, its existing `attempt === 1 -> correction prompt -> split batch` recovery path handles it locally without crashing on provider grammar limits.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/agents/video-generation/plan-long.ts` (`batchReplySchema`, `planChapter`, `callLLM` call site).
2. `studio/src/agents/video-generation/long-narration.ts` (`segmentChapterNarrationWithQuotes`, `synthesizeSegmentedVoice` / `-16 LUFS` normalization, `resolvePairedQuoteVoice`).
3. `studio/src/agents/video-generation/index.ts` (around line 573 TTS call and `VideoGenerationResult` metadata).
4. `studio/src/prompts/system-prompts.ts` (`buildShortPlannerSystemPrompt`).
5. Every `callLLM({ ... outputSchema ... })` call site across `studio/src/`.

---

### R1. Fix Long-Form `373` Optional-Parameter Overflow (`plan-long.ts` + Guard Test)

#### Where
- `studio/src/agents/video-generation/plan-long.ts`
- `studio/src/llm/schema-limits.test.ts` *(new `$0` guard test)*

#### Fix
1. In `planChapter` (`plan-long.ts:233`), **stop passing `batchReplySchema(ids)` as `outputSchema` to `callLLM`**. Rely on `extractJsonObjectText` + `rejectDuplicateSceneIds` + `batchReplySchema(ids).safeParse(...)` (preserving the existing 1-retry correction prompt and batch-split fallback). *Note: Verify `callLLM` does not require `outputSchema` when `purpose: 'video-production-planning'`—`plan.ts` for Shorts already calls `callLLM` without `outputSchema`.*
2. Add a pure utility/test (`countSchemaOptionalParams(zodSchema)`) in `studio/src/llm/schema-limits.test.ts` that converts/walks every `outputSchema` passed to `callLLM` in `studio/src/` (including `plan.ts`, `plan-long.ts`, `script-review`, `story-tests`, `packaging`) and asserts `optionalCount <= 24`.

#### Verify
- Unit test in `plan-long.test.ts`: `planChapter` with `12` scenes (including `stat-chart`, `split-compare`, `map-route`, `timeline`, `focalBox`, `continuityGroup`) succeeds without passing `outputSchema` > 24 optionals, and still catches invalid scene JSON via `safeParse` + correction retry.
- `schema-limits.test.ts` passes with `<= 24` optional parameters across all `outputSchema` call sites.

---

### R2. Wire Paired Secondary `quoteVoice` into Shorts (`index.ts` + `long-narration.ts`)

#### Where
- `studio/src/agents/video-generation/long-narration.ts` *(export shared multi-voice segment synthesis helper if not already exported)*
- `studio/src/agents/video-generation/index.ts`

#### Fix
1. Extract/reuse a shared pure+TTS helper from `long-narration.ts` (do **not** duplicate `segmentChapterNarrationWithQuotes` or `-16 LUFS` normalization logic in `index.ts`) that:
   - Splits `params.script` via `segmentChapterNarrationWithQuotes`.
   - Resolves `quoteVoice = resolvePairedQuoteVoice(primaryVoice)`.
   - When `segments.some(s => s.speakerRole === 'quote') && quoteVoice`, synthesizes each segment with its respective voice, loudness-normalizes each segment to `-16 LUFS`, and concatenates them into the Short's single narration WAV/MP3 before `transcribeAudio` (`whisper-1`).
2. Record `quoteVoice` / `usedQuoteVoice` in Shorts `VideoGenerationResult` telemetry so QA and logs show when secondary voice fired.

#### Verify
- Unit/stubbed test in `index.test.ts` (`MEDIA_STUB=1`, `AI_VISUALS_STUB=1`): a Short script containing a verbatim quote `"..."` triggers at least two `synthesizeSpeech` calls with distinct voices (`primary` and `pairedQuoteVoice`) and produces a valid muxed Short MP4.

---

### R3. Short Planner `editorialCards` Guidance (`system-prompts.ts`, Layer 2)

#### Where
- `studio/src/prompts/system-prompts.ts` (`buildShortPlannerSystemPrompt`)

#### Fix
1. In **Layer 2** (`buildShortPlannerSystemPrompt`), add explicit guidance:
   - When `visualSource` is `'hybrid'` or `'ai-stills'` and the script contains a verbatim quote, geographic route, timeline, metric/stat, or before/after comparison, **populate `editorialCards` for `1–2` matching scene slots** (e.g., `quote-highlight`, `map-route`, `timeline`, `stat-chart`, or `split-compare`) rather than leaving `editorialCards` omitted.
   - Reiterate that `shortScenes[i].words` must be **3–6 exact consecutive words** from the script where scene `i` begins (so `scene-alignment.ts` anchors cuts accurately).

#### Verify
- Prompt snapshot/contract test in `plan.test.ts` / `prompts` tests confirming the Layer 2 guidance is present and no channel-specific literals were introduced.

---

### R4. Same-Cause Sweep (Hard Rule 9)

Search `studio/src/` for:
1. Every `outputSchema` passed to `callLLM` — verify none exceed `24` optional parameters.
2. Every `synthesizeSpeech` call outside `long-narration.ts` — verify Shorts `index.ts` is the only other narration path missing `segmentChapterNarrationWithQuotes`.

---

## Key Code Patterns to Follow

1. **Zero duplicated multi-voice logic:** Reuse `long-narration.ts` helpers in `index.ts`; do not copy-paste `segmentChapterNarrationWithQuotes` or FFmpeg loudness/concat chains.
2. **Prompt Layer discipline (`PROMPT_LAYERS.md`):** Keep planner instructions strictly in **Layer 2** (`system-prompts.ts`), with zero channel-specific literals (`STATUS` rule 4).
3. **FFmpeg separate-graph invariant (`shorts-command.test.ts`):** Narration segment concatenation happens *before* `transcribeAudio` / `shorts-command` muxing; keep video and audio filtergraphs strictly separate.

---

## Testing (`$0` Local Verification Before App Runs)

1. `npm run typecheck`, `npm run lint`, `npm run build`.
2. Run focused tests with stubs (`MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `YOUTUBE_STUB=1`):
   - `studio/src/llm/schema-limits.test.ts`
   - `studio/src/agents/video-generation/plan-long.test.ts`
   - `studio/src/agents/video-generation/plan.test.ts`
   - `studio/src/agents/video-generation/index.test.ts`
   - `studio/src/agents/video-generation/long-form.replay.test.ts`
   - `studio/src/agents/video-generation/shorts-command.test.ts`
3. Full `studio` test suite (`npm test`).
