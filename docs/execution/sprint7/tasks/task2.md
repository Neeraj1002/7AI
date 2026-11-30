# Sprint 7 Task 2: Multi-Voice Storytelling, Cue-Sheet Sound Design (`P27`) & Audio QA

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 2's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue (planned post-Sprint-6 Task 12).

**Objective**: Upgrade 7AI's audio craftsmanship beyond single-voice narration + music rotation by adding paired secondary-voice attribution for verbatim quotes/testimony (`G6`), structured cue-sheet sound effects + subtle ambient stems mixed safely inside `audio-mix.ts` (`P27`), and automated pronunciation / TTS join QA inside `video-intelligence`.
**Duration**: 5 to 6 days (single backend engineer; offline unit + real local FFmpeg mastering verification).
**Depends On**: Sprint 6 Task 9 merged to `main` (`gpt-4o-mini-tts` delivery instructions, role-aware pacing pauses, `whisper-1` word-timestamp verification, multi-track `audio-bed` selection, `AudioSilenceWindow` ducks, and Studio CI Test Gate). Benefits from Sprint 7 Task 1 if already merged, but runs cleanly in parallel via clean module boundaries.
**Owning Component**: Media & Voice Catalog (`studio/src/media/`), Audio Bed & SFX (`studio/src/audio-bed/`), Narration & Mixing (`studio/src/agents/video-generation/long-narration.ts`, `audio-mix.ts`, `index.ts`), Video Intelligence (`studio/src/agents/video-intelligence/`).
**Success Criteria**:
1. Script narration segmentation supports an optional **paired secondary voice** (`quoteVoice`, chosen automatically from enabled `voice-catalog.config.ts` voices contrasting with primary narrator) for tagged verbatim primary-source quotes, witness excerpts, or prompt-output dialogue (`NIYT` Gap `G6`), loudness-matched prior to concatenation.
2. Curated, license-clean local **SFX & subtle ambience registry** (`sfx-manifest` alongside `audio-bed/`) powers a deterministic per-scene/card **Audio Cue Sheet** (e.g., quiet chapter slate chime, subtle UI tick/whoosh on `editorial-card`, restrained ambient room tone) mixed inside `audio-mix.ts` at controlled levels without clipping (`<= -1.0 dBTP`) or exceeding cooldown density caps.
3. Cooldown & suppression rules enforce tasteful sound design: SFX never overlap spoken transient consonants destructively, obey per-minute max cue counts, and mute cleanly inside intentional pre-reveal silence windows (`AudioSilenceWindow` from Task 9).
4. `video-intelligence/` performs deterministic **ASR-vs-script intelligibility checks** (highlighting dropped words, severe mispronunciations of rare/capitalized proper nouns, or clipped chunk joins using `whisper-1` word transcripts + per-chunk RMS energy continuity) so audio defects are flagged or locally re-synthesized instead of passing silently to Gate 2.
5. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `Studio CI Test Gate` stays green, and `npm run typecheck`, `npm run lint`, `npm run build`, plus focused + full `studio` test suites pass.

---

## Task Requirement

### Context
Sprint 6 Task 9 resolves the urgent `tts-1-hd` deprecation, adds expressive TTS `instructions`, fixes chapter pauses, and rotates `-18 LUFS` background music beds with silence dips. Three high-impact acoustic ceilings remain:

1. **100% single-voice listener fatigue (`G6`):** `studio/src/agents/video-generation/long-narration.ts:148-156` passes one `voice?: string` for an entire 15-minute run. Primary-source letters, court testimonies, witness quotes, and `prompt-output` examples sound identical to the narrator—flattening dramatic contrast (`NIYT_CHANNEL_CONFIG.md §13 G6`).
2. **Music-only accompaniment (`P27`):** `audio-mix.ts` ducks one music bed under voice at `-14 LUFS`, with zero room tone, environmental ambience, or restrained punctuation cues when an editorial card (`chapter-slate`, `quote-highlight`, `timeline`) or reveal lands (`PLAN.md` `P27`).
3. **"Deaf" video QA:** `studio/src/agents/video-intelligence/index.ts` and `quality-metrics.ts` verify visual frames, audio duration, packet holes, and integrated loudness—none of them verify whether `whisper-1` heard the actual scripted proper nouns clearly or whether two spliced TTS chunks clipped awkwardly at a boundary.

### Acceptance Criteria
- [ ] `voice-catalog.config.ts` defines a curated contrast pairing map (`pairedQuoteVoice` / acoustic contrast group, e.g., warm narrator paired with neutral/crisp witness voice) validated for `gpt-4o-mini-tts` instruction support.
- [ ] `long-narration.ts` supports mixed-voice segments within a chapter cleanly: verbatim quote spans tagged during narration prep synthesize with the paired secondary voice, pass per-segment loudness normalization (`-16 LUFS` target before final mix) so narrator and quote voices match in apparent volume, include `voice` in `chunkKey`, and never invent unscripted quote text.
- [ ] Deterministic `buildAudioCueSheet` (`audio-bed/` or `video-generation/sfx-cues.ts`) plans SFX + ambience events from chapter slates, editorial card appearances, `reveal` beats, and optional preset ambience tags, enforcing minimum spacing cooldowns (`>= 6 s` between transient SFX) and complete suppression inside pre-reveal `AudioSilenceWindow` intervals.
- [ ] `audio-mix.ts` extends its FFmpeg filter graph cleanly to layer SFX/ambience stems beneath narration + music inside the `-14 LUFS / -1.5 dBTP` (true-peak `<= -1.0 dBTP`) mastering pass without violating Shorts' two-filter-graph invariant (`shorts-command.test.ts`).
- [ ] A documented, repeatable **SFX/Ambience generator or asset verification manifest** ships only synthetic/CC0/royalty-clean tracks checked for true-peak, duration, and zero attribution collisions (or clean explicit credit lines aggregated into `bedCredits`).
- [ ] `video-intelligence/` runs a deterministic **Audio & Pronunciation Check** comparing scripted named entities / high-signal words against aligned `whisper-1` words + chunk-boundary RMS drop checks, returning structured `audioDefects` (capable of triggering local TTS chunk re-synthesis or explicit Gate 2 warning).
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.

---

## Schema Impact

**No schema changes.**
Multi-voice attribution specs, SFX cue sheets, and `audioDefects` live inside `PipelineStage.output` / `ProductionPlan` JSON payloads and cached chunk directories on disk (`DATA_DIR`).

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` values. Runs inside `video_generation` (narration + audio mix + output receipt) and `video_review` (`video-intelligence` audio defect audit + local repair hook compatible with Task 8's single-defect repair flow).

### Preconditions
- `tts` via `gpt-4o-mini-tts` + `whisper-1` (via `resolveMediaPurpose('transcription')`) from Sprint 6 Task 9.
- `ProductionPlan` with optional scene roles (`reveal`, `clue`) and Task 10 editorial cards (`chapter-slate`, `quote-highlight`, `timeline`, `prompt-output`).

### Postconditions & Cache Invalidation Rules
- **Narration cache (`chunkKey`):** Must include segment `speakerRole` (`'narrator' | 'quote'`) and resolved `voice` alongside `(ttsModel, effectiveDirection, text)`. Switching secondary voice or toggling multi-voice invalidates only quote chunks.
- **Audio mix cache (`long-render.ts` / `index.ts`):** Must hash SFX cue timestamps/gains and ambience track IDs alongside narration chunks and music bed track IDs.
- **Attribution integrity (`bedCredits`):** Any licensed/CC-BY SFX/ambience asset used appends its deduplicated credit line to `output.bedCredits` alongside music beds; CC0/in-house procedural assets explicitly declare credit-free status.

### Failure Modes & Handling
- **Missing local SFX/ambience file referenced in manifest:** Pre-check cleanly before FFmpeg (`NonTransientStageError` if required, or explicit warning + fallback omit for optional transient SFX so an entire Long-form render never crashes after image generation completes—record omission accurately in output telemetry).
- **Pronunciation/ASR mismatch on rare word:** Distinguish genuine missing/mangled entity (trigger single-chunk retry with phonetic hint in TTS `instructions` once before surfacing diagnostic note at Gate 2) from benign punctuation/number normalization differences (`1912` vs `nineteen twelve`).

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/media/`: `voice-catalog.config.ts`, `registry.ts`, `client.ts`, `index.ts`.
2. `studio/src/audio-bed/`: `manifest.ts`, `client.ts`, `types.ts`, and `studio/scripts/generate-audio-beds.ts`.
3. `studio/src/agents/video-generation/`: `long-narration.ts`, `audio-mix.ts`, `long-form.ts`, `index.ts`, `shorts-command.test.ts`, `captions-ass.ts` (`alignScriptToWhisper` / `normalizeToken`).
4. `studio/src/agents/video-intelligence/`: `index.ts`, `quality-metrics.ts`.

---

### R1. Paired Secondary Voice for Verbatim Quotes (`G6`)

#### Where
- `studio/src/media/voice-catalog.config.ts`
- `studio/src/agents/video-generation/long-narration.ts`
- `studio/src/agents/video-generation/captions-ass.ts` / `subtitles-srt.ts` *(verify alignment still preserves exact script text)*

#### Fix
1. Add clean paired-contrast metadata (`quotePartnerVoiceId`) per catalog voice in `voice-catalog.config.ts` so every narrator voice resolves a distinct, compatible secondary voice without repeating itself.
2. Add a pure segment parser (`splitNarrationVoices(chapterText, quoteSpans, enabled)`) in `long-narration.ts` splitting marked/quoted primary excerpts cleanly into ordered `[ { speakerRole: 'narrator' | 'quote', text, voice, direction } ]` chunks—preserving **byte-for-byte spoken text** so `alignScriptToWhisper` and `subtitles-srt.ts` remain exact.
3. Apply light per-chunk RMS/loudness levelling before splicing segments inside `narrateChapters` so primary and secondary voices feel recorded in the same studio space, and include `speakerRole` + `voice` in `chunkKey`.

#### Verify
- Unit tests confirming `splitNarrationVoices` concatenates cleanly back to exact script text, `chunkKey` changes when `quoteVoice` changes, and primary/quote chunks normalize cleanly into a single contiguous chapter WAV/M4A.

---

### R2. Cue-Sheet SFX & Ambient Soundbeds (`P27`)

#### Where
- `studio/src/audio-bed/sfx-manifest.ts` *(new)*
- `studio/src/agents/video-generation/sfx-cues.ts` *(new pure cue planner)*
- `studio/src/agents/video-generation/audio-mix.ts`, `long-form.ts`, `index.ts`
- `studio/scripts/` *(deterministic procedural/curated low-noise SFX generator or manifest verifier, matching `generate-audio-beds.ts` pattern)*

#### Fix
1. Define restrained, channel-agnostic cue categories (`'chapter-slate'`, `'card-reveal'`, `'quote-enter'`, `'tension-swell-soft'`, `'ambience-archive'`, `'ambience-workshop-soft'`) in `sfx-manifest.ts` with target gains (`-26` to `-18 dB` relative to voice), durations, and license/credit metadata.
2. Build pure `buildAudioCueSheet({ durationMs, sceneMap, cards, silenceWindows, chapters, cuesEnabled })` in `sfx-cues.ts`:
   - Emits sparse cues anchored strictly to structural beats (chapter boundaries, editorial card entries, reveal cues).
   - Enforces cooldown (`>= 6000 ms` between non-ambience SFX, max cues per minute cap) and strips/ducks cues colliding with pre-reveal `AudioSilenceWindow` ranges.
3. Extend `audio-mix.ts` (`buildAudioFilterGraph`) cleanly so planned SFX impulses delay-align via `adelay`/`amix` before final `loudnorm` (`I=-14:TP=-1.5:LRA=11`), keeping Shorts' two-filter-graph isolation intact.

#### Verify
- Unit tests for cooldown suppression, silence-window exclusion, and zero audio clipping (`buildAudioFilterGraph`).
- Real FFmpeg mix test verifying narration + music bed + 2 delayed SFX cues produce `-14 LUFS`, true-peak `<= -1.0 dBTP`, and `audioTimelineProblem(...) === null`.

---

### R3. Acoustic & Pronunciation QA in `video-intelligence`

#### Where
- `studio/src/agents/video-intelligence/audio-audit.ts` *(new pure audit module)*
- `studio/src/agents/video-intelligence/index.ts` & `quality-metrics.ts`

#### Fix
1. Implement deterministic ASR-vs-script comparison (`auditAudioAlignment`) consuming exact script text, capitalized/domain tokens, and `whisper-1` aligned word timestamps (`alignScriptToWhisper`):
   - Flag severe token omission ratios or low-match rare proper nouns after standardizing numbers/punctuation (`normalizeToken`).
   - Flag abrupt mid-word chunk-join energy glitches or dead pauses (`> 2.5 s` outside declared `AudioSilenceWindow`).
2. Expose structured `audioDefects` inside `video-intelligence` result so orchestrator/Gate 2 sees actionable timing/pronunciation alerts (e.g., `"Word/name mismatch around 03:14 ('Gobekli')"`), and hook single-chunk phonetic retry eligibility into `long-narration.ts` (`<= 1` auto-retry cap within budget).

#### Verify
- Unit tests covering clean match (`0` defects), dropped clause / mangled proper-noun detection, false-positive suppression on spoken numbers (`"1929"` vs `"nineteen twenty-nine"`), and silence-window allowance.

---

### R4. Same-Cause Sweep (Hard Rule 9)

Search `studio/` and `app/` for:
1. `single voice` assumptions in narration / cost estimation / cache keys (`narrateChapters`, `chunkKey`).
2. `buildAudioFilterGraph` callers (Long-form `mixLongAudio` and Shorts `index.ts`) — confirm SFX/ambience params behave identically across both paths.
3. Audio inspection helpers in `video-intelligence/` — ensure Short and Long runs both inspect alignment/pause anomalies consistently.

---

## Key Code Patterns to Follow

1. **Preserve exact text invariants:** Quote splitting and SFX/silence cues must NEVER alter scripted wording sent to `subtitles-srt.ts` or `captions-ass.ts`.
2. **Loudness & FFmpeg filter safety:** Mix SFX + ambience *before* final `-14 LUFS` `loudnorm` so true-peak (`<= -1.0 dBTP`) is guaranteed; preserve Shorts' separate video/audio filtergraphs (`shorts-command.test.ts`).
3. **Zero SFX bloat:** Subtlety is a design constraint—never emit repetitive per-word pops or stock swoosh spam.

---

## Not in this task

- External commercial SFX API integrations requiring paid keys at runtime (use local deterministic/verified repo manifest files matching `audio-bed/`).
- Talking host lip-sync (`P28`), generative AI video clips, or variable pacing edits (`Sprint 7 Task 1`).
- Mobile UI (`app/`) updates (outputs reuse existing `audioBeds`/`bedCredits` and Gate 2 review cards).

---

## Testing

### Test Commands
Run from `<worktree>/studio`:
```bash
npm run typecheck
npm run lint
npm run build
npx vitest run src/media/
npx vitest run src/audio-bed/
npx vitest run src/agents/video-generation/
npx vitest run src/agents/video-intelligence/
```
*(Plus full `npm test` solo with no competing heavy processes, matching the Studio CI Test Gate.)*

### Expected Results
- Typecheck, lint, build: 0 errors/warnings.
- Focused + full `studio` suites pass, including real FFmpeg multi-voice + SFX + silence-dip mastering verification (`<= -1.0 dBTP`, exact `-14 LUFS` window, zero packet holes).

---

## Report

Write your completion report at: `docs/execution/sprint7/reports/task2.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and exact task doc revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table.
3. Multi-voice pairing matrix + sample quote narration alignment diff.
4. SFX/ambience manifest audit (`loudnorm`/true-peak measurements + license/credit status) and silence-window suppression proof.
5. `audioDefects` test matrix (cases caught vs allowed).
6. Same-cause sweep table + channel-literal grep proof across `studio/` and `app/`.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/PLAN.md` (`P27`) · `docs/channel_bibles/NIYT_CHANNEL_CONFIG.md` (`G6`)
- `docs/execution/sprint6/tasks/task9.md`
- `studio/src/media/` · `studio/src/audio-bed/` · `studio/src/agents/video-generation/` · `studio/src/agents/video-intelligence/`

---

## Revision log
- r1, 2026-11-29: first issue (planned post-Sprint-6 Task 12). Adds dual-voice quote attribution (`G6`), deterministic SFX/ambience cue-sheet mixing (`P27`), and ASR/pronunciation audio QA in `video-intelligence`.
