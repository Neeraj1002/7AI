# Sprint 7 Bug Fix: Long-Form SFX Sound Design, Planner Cards/Continuity & `batchReplySchema`, and Speaker-Aware `quoteVoice` Pairing

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules, the `STATUS.md` ownership rule, and the report shape. This file states only this bug-fix task's specifics — the template governs everything else.

**Revision**: r1, 2026-12-03, first issue (reproduced in live post-Sprint-7 Long-form run `https://youtu.be/lLgUa9TxpoI` on `One Thread History.`).

**Objective**: Fix every code defect and pipeline/prompting gap uncovered by deep inspection of the first Long-form video (`How Do You Judge Copper in Ancient Ur?`): (1) suppressed and inaudible SFX sound design across Long-form and Shorts (`chapter-slate` collision with `silenceWindows`, low-gain/muffled synthetic stems, `24s`-gapped `-44 LUFS` `room-tone`, unhashed SFX cache files, missing transition SFX, and skipped `card-tick` on non-standalone cards in `ai-stills` runs), (2) Long-form planner `batchReplySchema` rejecting `pacingIntent`/`visualKind` while `buildLongPlannerSystemPrompt` under-triggered `editorialCards`, `continuityGroup`, era wardrobe separation, and non-readable inscribed-surface texture (resulting in 0 editorial cards, blank tablets, and modern/ancient anachronisms), and (3) `resolvePairedQuoteVoice` blindly switching a male documentary narrator (`ballad-documentary`) to female `sage` while male character imagery was on screen.

**Duration**: 1 to 2 days (single backend engineer; `$0` local unit + FFmpeg tests + prompt golden update).
**Depends On**: `main` (post-PR #191 `b2feb34`).
**Owning Component**: Video Generation (`studio/src/agents/video-generation/sfx-cues.ts`, `long-form.ts`, `long-narration.ts`, `plan-long.ts`, `plan.ts`), Audio Bed (`studio/src/audio-bed/sfx-manifest.ts`), Media Voices (`studio/src/media/voice-catalog.config.ts`), Planner Prompts (`studio/src/prompts/system-prompts.ts`, `studio/src/agents/prompt-goldens.json`).
**Success Criteria**:
1. `chapter-slate` SFX is never dropped when a chapter boundary coincides with a `silenceWindow.endSec`, non-standalone `editorialCards` trigger `card-tick` in both `ai-stills` and `hybrid` runs without freezing lower-third Ken Burns motion, and `SFX_MANIFEST` produces audible, content-hashed SFX + continuous soft `room-tone` + `transition-whoosh` stems.
2. `batchReplySchema(ids)` accepts optional `pacingIntent` and `visualKind` cleanly alongside `editorialCard`, `continuityGroup`, and `focalBox`, and Layer 2 `buildLongPlannerSystemPrompt` (`prompt-goldens.json` updated, `PROMPT_LAYERS.md` neutral) proactively emits editorial cards, `continuityGroup` consistency, per-scene era accuracy, and carved non-readable artifact texture.
3. `resolvePairedQuoteVoice` + `long-narration.ts` infer/respect quote speaker gender so male quotes under a male narrator (`ballad-documentary`) pair with a contrasting male voice instead of flipping to female `sage`.
4. Typecheck, lint, build, `prompt-goldens.test.ts`, `prompt-neutrality.test.ts`, `schema-limits.test.ts`, `audio-craft.test.ts`, and focused video-generation tests pass using `$0` local stubs.

---

## Task Requirement

### Context
Inspection of `https://youtu.be/lLgUa9TxpoI` (`How Do You Judge Copper in Ancient Ur?`, 8:45, 6 chapters, `One Thread History.`) alongside the Long-form codebase identified:
1. **4 Code / Mixing Bugs**:
   - **Bug 1 (`chapter-slate` suppression)**: `long-form.ts:183-188` places `silenceWindows` ending at `nextStart` (`chapterTimings[ci].startSec`); `sfx-cues.ts:46-52, 86` schedules `'chapter-slate'` at `chapterTimings[ci].startSec`, and `isInsideSilenceWindow` (`tSec <= w.endSec + 0.05`) deletes every matching slate chime.
   - **Bug 2 (`batchReplySchema` mismatch)**: `buildLongPlannerSystemPrompt` documents `pacingIntent` and `visualKind`, but `plan-long.ts:116-130` uses `.strict()` without them and derives `pacingIntent` solely from heuristics.
   - **Bug 3 (`ai-stills` non-standalone `card-tick` omission)**: `plan-long.ts:469` omits `longScenes[i].visualKind` when `visualSource === 'ai-stills'`, and `long-form.ts:220` passes `hasEditorialCard: isStandaloneEditorialCard(...)`, causing `over-still` and `place-date-lower-third` cards to resolve as `'ai-still'` for `buildAudioCueSheet`.
   - **Bug 4 (Inaudible SFX gain/spectrum, `room-tone` cadence, & cache filename)**: `SFX_MANIFEST` applies `-14 dB` to `-26 dB` attenuation on top of `-16`/`-18 LUFS` low-passed sine/pink-noise stems inside `amix=...:normalize=0`, schedules `amb-room-tone` only as `2s` puffs every `24s`, and caches WAVs by `asset.id` alone without hashing `lavfiSource`.
2. **2 Design / Prompting Gaps**:
   - **Gap 1**: `buildLongPlannerSystemPrompt` (`system-prompts.ts:263`) tells planners `"omit unless needed"` for `editorialCard` and `continuityGroup`, resulting in `0` editorial cards (despite verbatim quotes, Dilmun–Ur sea map, and side-by-side comparison at `6:07`) and wardrobe drift across consecutive scenes.
   - **Gap 2**: Only 4 SFX types exist with no transition whoosh or continuous soft ambient bed.
3. **Speaker-Voice Mismatch Bug + Visual Prompt Gaps**:
   - **Bug 5 (`quoteVoice` blind gender flip)**: `PAIRED_QUOTE_VOICE_MAP` maps `'ballad-documentary'` (male narrator) blindly to `'sage'` (female voice), causing Nanni's first-person quotes (`5:38`–`5:59`) to speak in a female voice while male character imagery appears on screen; `cedar` is also omitted from `PAIRED_QUOTE_VOICE_MAP`.
   - **Visual Output Gaps**: Blank smooth clay tablets (`"free of readable text"` overly suppressing non-readable chisel/wedge texture) and era bleed (ancient tunics worn in modern museum gallery finale at `8:36`; stamped-looking circular coins at `4:54`).

### Acceptance Criteria
- [ ] `sfx-cues.ts`, `sfx-manifest.ts`, `long-form.ts`, and `index.ts` (swept consistently) preserve `chapter-slate` at chapter boundaries (`w.endSec`), fire `card-tick` for all editorial cards (without disabling Ken Burns motion on `place-date-lower-third`), add `transition-whoosh` SFX, upgrade SFX loudness/spectral clarity + ambient `room-tone` cadence, and hash-key cached SFX WAV filenames by `lavfiSource`.
- [ ] `plan-long.ts` accepts optional `pacingIntent` and `visualKind` in `batchReplySchema` + `LongPlanningCheckpointSchema`, and `system-prompts.ts` + `prompt-goldens.json` instruct Long-form planners cleanly (Layer 2 neutral) on editorial cards, `continuityGroup`, per-scene era fidelity, and non-readable inscribed-surface texture.
- [ ] `voice-catalog.config.ts` and `long-narration.ts` resolve quote voices using speaker-gender awareness (`male` quotes stay male-voiced under male narrators unless overridden by explicit `quoteVoice`), with full `VOICE_CATALOG` gender metadata and `cedar` mapping.
- [ ] No channel-specific literals added to code (`prompt-neutrality.test.ts` + grep proof across `studio/` and `app/`).

---

## Schema Impact

**No database schema changes.**

---

## Business Logic / State Transition

No pipeline state machine transitions change. Fixes remain inside `video_generation` audio cueing/mixing, chapter narration voice selection, and `plan-long` JSON contract/prompting.

---

## Implementation

### R1. SFX Cueing, Audibility, Transition SFX & Cache Keying (`sfx-cues.ts`, `sfx-manifest.ts`, `long-form.ts`)
1. Exempt `'chapter-slate'` (starting cleanly at/after `w.endSec - 0.01`) from `isInsideSilenceWindow` suppression in `sfx-cues.ts` so silence windows preceding a chapter never swallow its opening slate chime; also ensure Long-form passes editorial-card presence for cue planning (`visualKind: plan.editorialCards?.[i] ? 'editorial-card' : ...`) without changing Ken Burns `'hold'` behavior on `place-date-lower-third`.
2. Add `'transition-whoosh'` to `SfxCueKind` / `SFX_MANIFEST`, triggered on `purpose === 'transition'` scenes (lower priority than slate/card/reveal, honoring cooldowns).
3. Upgrade `SFX_MANIFEST` gain staging & spectral balance (`chapter-slate` `-6 dB`, `card-tick` `-7 dB`, `reveal-swell` `-6 dB`, `transition-whoosh` `-9 dB`, `room-tone` `-18 dB` with `6.0s` gentle-faded ambience every `8s`), and include an 8-char hash of `asset.lavfiSource` in `ensureSfxAssetFile` cache filenames.

### R2. Long-Form Planner Schema & Layer-2 Prompt Improvements (`plan-long.ts`, `system-prompts.ts`, `prompt-goldens.json`)
1. Support optional `pacingIntent` and `visualKind` in `batchReplySchema(ids)`, `LongPlanningCheckpointSchema`, `planChapter`, and `planLongVideoProduction` (`plan-long.ts`).
2. Update `buildLongPlannerSystemPrompt` in `studio/src/prompts/system-prompts.ts` (Layer 2 neutral) to actively populate `editorialCard` on quotes/routes/timelines/comparisons/stats/chapter openers, keep `continuityGroup` + character/prop descriptors consistent, lock era-accurate attire/currency/props to each scene's own narrated period, and request non-readable carved/weathered impressions on ancient tablets/inscriptions instead of smooth blank slabs. Update `prompt-goldens.json`.

### R3. Speaker-Aware `quoteVoice` Pairing (`voice-catalog.config.ts`, `long-narration.ts`)
1. Add `voiceGender` metadata to `VOICE_CATALOG`, add `cedar` to `PAIRED_QUOTE_VOICE_MAP`, and support optional `{ speakerGender }` in `resolvePairedQuoteVoice`. Avoid flipping male documentary narrators (`ballad`, `ballad-documentary`, `echo`, `ash`, `cedar`) to female voices unless `speakerGender === 'female'`.
2. Add `inferQuoteSpeakerGender` + optional `speakerGender` in `segmentChapterQuotes`, and select per-quote voices cleanly in both `narrateChapters` and `synthesizeSegmentedNarration` when `params.quoteVoice` is not explicitly pinned.
