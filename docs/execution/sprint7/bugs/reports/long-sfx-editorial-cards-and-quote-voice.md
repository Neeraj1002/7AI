# Sprint 7 Bug Fix: Long-Form SFX Sound Design, Planner Cards/Continuity & `batchReplySchema`, and Speaker-Aware `quoteVoice` Pairing

**Date**: 2026-12-03
**Status**: Complete
**Branch / PR**: `SPRINT7_BUG_LONG_SFX_CARDS_AND_QUOTE_VOICE` (cut from `origin/main` `b2feb34`)
**Task doc**: `docs/execution/sprint7/bugs/tasks/long-sfx-editorial-cards-and-quote-voice.md` (`r1`)
**Files Created**: 2 (`docs/execution/sprint7/bugs/tasks/long-sfx-editorial-cards-and-quote-voice.md`, `docs/execution/sprint7/bugs/reports/long-sfx-editorial-cards-and-quote-voice.md`)
**Files Modified**: 12 (`studio/src/audio-bed/sfx-manifest.ts`, `studio/src/agents/video-generation/sfx-cues.ts`, `studio/src/agents/video-generation/long-form.ts`, `studio/src/agents/video-generation/plan-long.ts`, `studio/src/prompts/system-prompts.ts`, `studio/src/agents/prompt-goldens.json`, `studio/src/media/voice-catalog.config.ts`, `studio/src/agents/video-generation/long-narration.ts`, `studio/src/agents/video-generation/audio-craft.test.ts`, `studio/src/agents/video-generation/plan-long.test.ts`, `studio/src/agents/video-generation/long-form-cards.test.ts`, `studio/src/agents/video-generation/long-narration.test.ts`)
**Tests**: All 13 focused test suites passing (`113` passed, `0` failed, `0` skipped); `typecheck`, `lint`, and `build` exit `0`.

---

## R0: Confirmed / Discrepancy / Unknown Table

| Area | Status | Notes |
| --- | --- | --- |
| `long-form.ts:182-188` vs. `sfx-cues.ts:15-18, 46-52, 86` | **Confirmed** | `silenceWindows` end at `chapterTimings[ci].startSec`, `chapter-slate` schedules at `chapterTimings[ci].startSec`, and `isInsideSilenceWindow` uses `tSec <= w.endSec + 0.05`, suppressing `chapter-slate` whenever a chapter gap gets a silence window. |
| `sfx-manifest.ts:25-110` & `sfx-cues.ts:101-116` | **Confirmed** | Procedural SFX stems had `defaultGainDb` `-14` to `-26 dB` (`-30` to `-44 LUFS`) with steep low-pass filtering (`1100–2400 Hz`), `amb-room-tone` only ran as `2.0s` puffs every `24s`, `ensureSfxAssetFile` cached solely by `${asset.id}.wav` without hashing `lavfiSource`, and no transition SFX existed. |
| `long-form.ts:216-222` vs. `index.ts:1356-1358` | **Confirmed** | Shorts mapped any `editorialCards?.[i]` to `'editorial-card'` for `buildAudioCueSheet`, whereas Long-form passed `hasEditorialCard: isStandaloneEditorialCard(...)`, causing `over-still` and `place-date-lower-third` cards on `ai-stills` runs (where `longScenes[i].visualKind` is omitted) to skip `card-tick`. |
| `plan-long.ts:116-130, 452-470` & `system-prompts.ts:263-274` | **Confirmed** | `batchReplySchema(ids)` used `.strict()` without `pacingIntent` or `visualKind` despite `buildLongPlannerSystemPrompt` documenting both, and the prompt left `editorialCard` / `continuityGroup` as `"omit unless needed"` while lacking guidance on per-scene era isolation and non-readable surface texture on inscribed objects. |
| `voice-catalog.config.ts:52-97` & `long-narration.ts:80-101, 289, 397` | **Confirmed** | `PAIRED_QUOTE_VOICE_MAP` mapped male documentary narrators (`ballad` / `ballad-documentary`, `echo`) to female voices (`sage`, `nova`) regardless of speaker context, omitted `cedar` from the map, and did not prevent cross-gender flips when quoting male speakers over male character visuals. |

---

## What Was Done

1. **R1 — SFX Cueing, Audibility, Transition SFX & Hash-Keyed Cache (`sfx-manifest.ts`, `sfx-cues.ts`, `long-form.ts`)**:
   - Added `isSuppressedBySilenceWindow` in `sfx-cues.ts` so `chapter-slate` opening chimes at `w.endSec` (`chapterTimings[ci].startSec`) are preserved rather than deleted by the preceding chapter's pause window, while cues strictly inside a silence window remain suppressed.
   - Mapped any `plan.editorialCards?.[i]` entry to `visualKind: 'editorial-card'` for Long-form `cueTimeline` (`long-form.ts`) without changing Ken Burns `resolvedKinds` for `place-date-lower-third`.
   - Added `'transition-whoosh'` (`sfx-transition-whoosh`, `0.55s`, `defaultGainDb: -9`, triggered on `purpose === 'transition'` scenes at lowest priority), lifted `sfx-chapter-slate` (`-6 dB`, `lowpass=f=3800`), `sfx-card-tick` (`-7 dB`, `lowpass=f=4800`), and `sfx-reveal-swell` (`-6 dB`, `lowpass=f=3200`) into clearly audible documentary ranges while staying within `-14 LUFS` / `-1.0 dBTP` true-peak bounds, upgraded `amb-room-tone` to `16.0s` (`defaultGainDb: -18`, scheduled every `15s` with `0.8s`/`1.0s` fades), and hashed `lavfiSource|durationSec` (`${asset.id}-${hash8}.wav`) in `ensureSfxAssetFile`.

2. **R2 — Long-Form `batchReplySchema` & Layer-2 Planner Prompt Fixes (`plan-long.ts`, `system-prompts.ts`, `prompt-goldens.json`)**:
   - Added optional `pacingIntent` and `visualKind` fields to `batchReplySchema(ids)` and `LongPlanningCheckpointSchema`, and forwarded them through `planChapter`, checkpointing, and `planLongVideoProduction` (`plan-long.ts`).
   - Updated Layer 2 `buildLongPlannerSystemPrompt` (neutral per `PROMPT_LAYERS.md`, verified by `prompt-neutrality.test.ts` and `prompt-goldens.test.ts`) to actively populate `editorialCard` (including `"split-compare"` instead of AI-drawn split-screen dividers), lock `continuityGroup` traits, keep wardrobe/currency/props accurate to each scene's own narrated time period, and describe weathered non-readable surface impressions on inscribed artifacts without legible text.

3. **R3 — Speaker-Aware `quoteVoice` Pairing (`voice-catalog.config.ts`, `long-narration.ts`)**:
   - Added explicit `voiceGender` (`'male' | 'female' | 'neutral'`) to all `VOICE_CATALOG` entries, completed `cedar: 'ash'` in `PAIRED_QUOTE_VOICE_MAP`, updated male narrator defaults (`ballad`/`ballad-documentary` -> `ash`, `echo` -> `cedar`, `verse` -> `ash`), and added `options?: { speakerGender }` to `resolvePairedQuoteVoice` while enforcing distinct `providerVoiceId` (`ballad-documentary` never pairs with `ballad`).
   - Exported `inferQuoteSpeakerGender` and enriched `segmentChapterQuotes` with optional `speakerGender` inferred from local and non-quoted chapter attribution context, selecting per-quote voices cleanly in both `narrateChapters` (Long-form) and `synthesizeSegmentedNarration` (Shorts) unless `params.quoteVoice` is explicitly overridden.

---

## Same-Cause Sweep (Hard Rule 9)

- `isInsideSilenceWindow` (`sfx-cues.ts`): Shared by both Long-form (`long-form.ts`) and Shorts (`index.ts`) -> fixed once in `sfx-cues.ts`.
- `isStandaloneEditorialCard` cue check (`long-form.ts:220` vs `index.ts:1356`): Shorts already checked `Boolean(params.plan.editorialCards?.[i])`; Long-form fixed here to match while preserving `isStandaloneEditorialCard` at `long-form.ts:295, 333, 716` for Ken Burns & AI still billing.
- `resolvePairedQuoteVoice` callers (`long-narration.ts`, `audio-craft.test.ts`, `index.test.ts`): Updated `narrateChapters` and `synthesizeSegmentedNarration` in `long-narration.ts`; `app/` has `0` hits for `isStandaloneEditorialCard`, `resolvePairedQuoteVoice`, `isInsideSilenceWindow`, and `batchReplySchema`.
- `PROMPT_LAYERS` neutrality: verified `src/channel-direction/prompt-neutrality.test.ts` (`2/2` passed) and `src/agents/prompt-goldens.test.ts` (`2/2` passed without `UPDATE_PROMPT_GOLDENS`).

---

## Validation Results

Run in `studio/` after final edits (`MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `YOUTUBE_STUB=1` where applicable, `$0` API spend):
- `npm --prefix studio run typecheck` -> exit `0`
- `npm --prefix studio run lint` -> exit `0`
- `npm --prefix studio run build` -> exit `0`
- `npm --prefix studio test -- src/agents/prompt-goldens.test.ts src/channel-direction/prompt-neutrality.test.ts src/llm/schema-limits.test.ts src/media/voice-catalog.test.ts src/agents/video-generation/audio-craft.test.ts src/agents/video-generation/plan.test.ts src/agents/video-generation/plan-long.test.ts src/agents/video-generation/long-form-cards.test.ts src/agents/video-generation/long-narration.test.ts src/agents/video-generation/index.test.ts src/agents/video-generation/shorts-command.test.ts src/run-pipeline/task7.acceptance.test.ts src/editorial-cards/integration.test.ts` -> **13 test files passed (`113` tests passed, `0` failed, `0` skipped)**.
