# Sprint 6 Task 9: Audio Delivery, Clue-Safe Framing & Preset Outcome Attribution

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Task 9's specifics — the template governs everything else, so do not skip it.

**Revision**: r2, 2026-11-29, added Studio CI Test Gate (R6) in `.github/workflows/deploy.yml`.

**Objective**: Upgrade 7AI's audio delivery (TTS/ASR lifecycle migration + expressive pacing + music variety/silence cues), fix Shorts/Long Ken Burns framing so clues and overlays are never cropped, add preset/repair retention attribution (`P21`) so extensive preset tests produce measurable quality and retention signal, and wire the `studio` Vitest test suite into CI (`.github/workflows/deploy.yml`).
**Duration**: 4 to 6 days (single backend engineer; offline tests + local FFmpeg verification).
**Depends On**: Task 5 (merged PR #167, `f3e601c` or later `main`). **Designed for parallel execution alongside Tasks 6, 7, and 8** (see *Parallel Execution & Merge-Safety Rules* below).
**Owning Component**: Media Layer (`studio/src/media/`), Audio Bed (`studio/src/audio-bed/`), Video Generation Renderer (`studio/src/agents/video-generation/`), Performance Analytics & Dashboard (`studio/src/agents/performance-analytics/`, `studio/src/models/repositories/dashboard.repository.ts`, `studio/src/api/routers/dashboard.ts`), CI Workflow (`.github/workflows/deploy.yml`).
**Success Criteria**:
1. `tts-1-hd` is retired from active default routing (with historical pricing/reading preserved), all enabled catalog voices support spoken delivery `instructions`, and transcription model compatibility is verified against the word-timestamp contract (`TranscriptSegment[]`) with no hardcoded `'whisper-1'` literals in orchestration paths.
2. Narration supports preset/role-aware pacing pauses (replacing the fixed 250 ms chapter gap) and cache keys (`chunkKey`) include every parameter that alters speech output.
3. `audio-bed/` supports multiple monetisable `-18 LUFS` tracks per mood with deterministic anti-repeat selection, optional chapter mood/silence transitions mixed within the existing two-pass `-14 LUFS` sidechain graph, and accurate `audioBeds` + `bedCredits` recorded on the stage output.
4. Shorts `buildKenBurnsVideo` no longer crops into `(0, 0)` top-left; both Shorts and Long-form `zoompan` framing honour scene roles (`clue`, `reveal`, `overlay`, `exactText`) via centered/hold-safe motion without edge-cropping critical details, and `shot-balance.ts` preserves critical scene metadata when splitting chapters.
5. `PerformanceSnapshot` populates `watchTimeMinutes` and `retentionPct` where YouTube data supplies them, and a read-only attribution query/export (`dashboard.presets`) pairs retention checkpoints (`3s`, `10s`, `30s`, completion) with `presetKey`, `hookShape`, and Task 7/8 repair counts/spend.
6. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `npm run typecheck`, `npm run lint`, `npm run build`, and focused + full `studio` test suites pass.
7. `.github/workflows/deploy.yml` runs the `studio` Vitest test suite (`npm test`) on every `pull_request` and `push` to `main` (gating `deploy`), with `ffmpeg` installed and CI env vars configured cleanly without weakening any test assertions.

---

## Parallel Execution & Merge-Safety Rules

Task 9 is scheduled to run **in parallel** while Tasks 6, 7, and 8 are in flight. Follow these isolation rules strictly so branches merge cleanly without blocking one another:

1. **Dedicated worktree & branch (Hard rules 2 & 4):**
   - Branch: `SPRINT6_TASK9_BE` (from latest `origin/main`, e.g., `f3e601c` or newer).
   - Worktree: `D:\Study Material\7AI-SPRINT6_TASK9_BE`.
   - Do not run git commands or edit files in `D:\Study Material\7AI` or any other `.worktrees/*` folder.
2. **Do not modify files owned by Tasks 6, 7, or 8:**
   - **Avoid touching:** `studio/src/agents/script-review/*`, `studio/src/agents/gate1/*`, `studio/src/agents/gate2/*`, `studio/src/prompts/system-prompts.ts`, `studio/src/agents/video-generation/scene-prompts.ts`, `studio/src/agents/video-generation/still-check.ts`, `studio/src/agents/video-generation/plan.ts`, `studio/src/agents/video-generation/plan-long.ts`, `studio/src/agents/video-intelligence/*`, `studio/src/run-pipeline/visual-repair*.ts`, `studio/src/run-pipeline/run-budget.ts`, `studio/src/run-pipeline/budget-gate.ts`, `studio/src/models/schema.prisma`, and `app/*`.
   - **Minimal touch on `state-machine.ts`:** Only update the two specific places required (`state-machine.ts:1383` hardcoded `'whisper-1'` in `onNarrationPaid`, plus passing resolved direction/voice-pacing context into narration/render). Do not edit Gate 1, Gate 2, repair eligibility, or video-review routing in `state-machine.ts`.
3. **Graceful optional contracts for Task 7 & Task 8 integration:**
   - Task 9 **must compile and pass all tests independently of whether Tasks 7 and 8 have merged**.
   - Wherever Task 9 consumes scene roles (`clue`, `reveal`, `overlay`, `exactText`, `critical`) or repair telemetry (`repairRecord`, `visualRepairReceipt`), read them through **pure, defensive optional readers** over `unknown` / optional typed fields. When Task 7/8 fields are absent (current `main`), every helper must fall back cleanly to safe defaults.

---

## Task Requirement

### Context
Tasks 5–8 address creative direction (`puzzle-reveal`, `explainer`), actionable script review, verifiable scene assets, and final-cut QA/spend controls. However, four concrete quality and lifecycle bottlenecks remain untouched:

1. **Imminent OpenAI media deprecations & flat voice delivery:** `studio/src/media/registry.ts` still defaults `tts` to `tts-1-hd` (9 of 13 voices) and `transcription` to `whisper-1`—models flagged in `docs/audits/2026-10-14/7AI-STUDIO-AUDIT.md` (Section 4, R7) and `docs/execution/sprint6/PLAN.md` for early-2027 shutdown (`tts-1-hd` on `2027-01-06`, `whisper-1` on `2027-02-26`). Worse, `tts-1-hd` strips spoken delivery `instructions` (`studio/src/media/client.ts:62`), and `studio/src/agents/video-generation/long-narration.ts:20` inserts a fixed `0.25s` gap between chapters—giving viewers no pause to process a puzzle clue or dramatic turn.
2. **Audio monotony:** `studio/src/audio-bed/manifest.ts` contains only 5 tracks total (1 per mood). Every run of a given mood reuses the identical track, looping it continuously across 2–15 minute films with no mood changes or intentional silence before reveals. Meanwhile, `studio/src/long-form/credits.ts` and `state-machine.ts:2325` already check for `audioBeds` and `bedCredits` on `videoGenOutput`, which are currently unpopulated.
3. **Shorts `zoompan` defect & clue-cropping motion:** In `studio/src/agents/video-generation/index.ts:381`, `buildKenBurnsVideo` runs `zoompan` without `x`/`y` expressions—defaulting to `(0, 0)` and zooming every Short still into the **top-left corner**. In `studio/src/agents/video-generation/long-render.ts:87-111`, `moveForScene` alternates `push-in` / `pan-right` / `pan-left` purely by `sceneIndex`, applying a `1.2x` lateral pan that can crop the edges off a `clue`, `reveal`, or `overlay` scene.
4. **No preset-to-retention attribution (`P21`):** `PerformanceSnapshot` (`watchTimeMinutes`, `retentionPct`) is left null by `recordSnapshot` (`studio/src/agents/performance-analytics/index.ts:78`), and no dashboard/report groups retention checkpoints (`3s`, `10s`, `30s`, completion) by `presetKey`, `hookShape`, and repair spend.

### Acceptance Criteria
- [ ] `resolveMediaPurpose('tts', voice)` no longer selects `tts-1-hd` for any enabled catalog voice; `tts-1-hd` remains in `TTS_PRICING` only for historical usage decoding/tests, and `gpt-4o-mini-tts` (or validated replacement) supports delivery `instructions` for every enabled voice.
- [ ] Transcription model selection has no hardcoded `'whisper-1'` outside `media/registry.ts` (and historical fixtures); `state-machine.ts:1383` reads `resolveMediaPurpose('transcription').model`; word-timestamp compatibility (`TranscriptSegment[]`) is explicitly checked and documented.
- [ ] `long-narration.ts` supports role/chapter-aware pause durations (defaulting safely when no role exists) and includes pause/direction inputs in `chunkKey` so caches never serve stale timing or vocal delivery.
- [ ] `audio-bed/` supports multiple tracks per mood (`trackId` + `moodTag`), deterministic anti-repeat track selection, per-chapter bed assignment or intentional silence windows (`AudioSilenceWindow`) in `audio-mix.ts` / `long-render.ts`, and populates `audioBeds` and `bedCredits` on `VideoGenerationOutput` without breaking `-14 LUFS / -1.5 dBTP` mastering or the FFmpeg 8.0.1 two-filter-graph invariant.
- [ ] Shorts `buildKenBurnsVideo` centers zooms properly (`iw/2-(iw/zoom/2)`, `ih/2-(ih/zoom/2)`), supports varied/role-aware moves, and both Shorts and Long-form framing switch critical scenes (`clue`, `reveal`, `overlay`, `exactText`) to non-cropping `hold` / gentle centered framing while preserving total frame counts (`allocateFrames`).
- [ ] `shot-balance.ts` (`addScenesToChapters`) preserves critical scene metadata and does not append `VARIANT_SUFFIX` blindly onto critical `clue`/`reveal` prompts.
- [ ] `PerformanceSnapshot` ingestion populates `watchTimeMinutes` and `retentionPct` where Analytics supplies them (never fabricating zeros or estimates), and `dashboard.presets` (plus pure export helper) aggregates retention checkpoints (`3s`, `10s`, `30s`, `end`) by `presetKey`, `videoKind`, `hookShape`, and Task 7/8 repair counts/cost.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.
- [ ] Every prompt/direction addition names its layer per `docs/decisions/PROMPT_LAYERS.md` (Layer 3 preset or Layer 5 voice catalog; no edits to Layers 1, 2, or 4).
- [ ] `.github/workflows/deploy.yml` installs `ffmpeg`, provides CI-safe `DATABASE_URL` / stub flags, and runs `studio` `npm test` on every `pull_request` and `push` to `main` (gating `deploy`).

---

## Schema Impact

**No schema changes.**

- `PerformanceSnapshot` (`studio/src/models/schema.prisma:412-436`) already defines `watchTimeMinutes`, `retentionPct`, `retentionCurve`, and `longFormMetrics`.
- `PipelineRun.creationOptions` (`Json`) already stores `presetKey`, `presetVersion`, and `resolvedOptions`.
- `PipelineStage.output` (`Json`) already stores `audioBeds` / `bedCredits` (declared in `VideoGenerationOutputSchema`), `chapterTimings`, `pipelineTags`, and any Task 7/8 repair receipts.
- `docs/execution/sprint6/SCHEMA.md` (if present, else record in report) requires no Prisma migration.

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` transitions are introduced. All work executes inside existing stages (`video_generation`, `publishing` credit consumption, `analytics` snapshot recording) and read-only dashboard queries.

### Preconditions
- `video_generation` receives a `gate1`-approved `sanctionedScriptText`, `chapters` (long-form), `ResolvedChannelConfig` (`direction.presetKey`, `audioDefaultVoice`, `audioDefaultMoodTag`), and `ProductionPlan`.
- `analytics` receives a `publishing`-completed run with `youtubeVideoId` and optional `videoKind`.

### Postconditions & Cache Invalidation Rules
- **Narration cache (`long-narration.ts` `chunkKey`):** Must include `(voice, ttsModel, effectiveDirection, text)`. Any change to vocal direction or model invalidates affected chunk caches automatically while preserving already-matching chunks.
- **Chapter video cache (`long-render.ts` `chapterSegmentSignature`):** Must include the resolved per-scene `KenBurnsMove` (not just `sceneIndex`) and transition configuration, so changing a scene from `pan-right` to `hold` invalidates only that chapter's cached `.mp4`.
- **Audio mix & credit accuracy:** `generateVideo` and `generateLongVideo` record `audioBeds` (track identifiers/labels actually mixed) and `bedCredits` (deduplicated attribution lines from `creditLinesForBeds`) on `VideoGenerationOutput`. `publishing` uses those recorded credits when present.
- **Frame-count invariant:** In long-form rendering, any chapter transition or `hold` move must keep `sum(chapterFrames) === round(totalSec * fps)` so `joinAndMux` and `video_review` duration checks remain exact.

### Failure Modes & Handling
- **Live provider model capability mismatch:** If a transcription model does not return word-level timestamps (`words` missing or empty on non-silent audio), fail loudly as a `NonTransientStageError` rather than silently producing broken captions/timings.
- **Missing or unlicensed audio-bed track:** `pickAudioBedTrack` / `pickAudioBedTracks` continues throwing `NonTransientStageError` before FFmpeg runs (`preflightGate` and render start).
- **FFmpeg 8.0.1 single-graph audio drop regression:** Shorts and Long renders MUST keep video and audio in separate filter chains (Shorts: two `-filter_complex` graphs, verified by `shorts-command.test.ts`; Long: pre-built `mixed-<attempt>.m4a` audio muxed with `-c copy`), and Shorts continues passing `audioTimelineProblem(probeAudioTimeline(videoPath))`.
- **Analytics API unavailable / missing scope:** `recordSnapshot` keeps `fetchRetentionCurve` and `fetchLongFormMetrics` isolated (returns `null` fields on 403/missing data, never failing snapshot insertion or fabricating zero metrics).

---

## Implementation

### R0. Read the real code first and confirm
Before modifying any code, inspect and record a **Confirmed / Discrepancy / Unknown** table in your implementation notes/report for:
1. `studio/src/media/`: `registry.ts`, `client.ts`, `voice-catalog.config.ts`, `stub.ts`, `types.ts`, `index.ts`, plus every test asserting `'tts-1-hd'` or `'whisper-1'`.
2. `studio/src/run-pipeline/state-machine.ts` (lines 1380–1455 & 2317–2335), `studio/src/run-pipeline/cost-estimate.ts` (lines 64–70), `studio/src/api/routers/options.ts`, `studio/src/long-form/chapter-bounds.ts`.
3. `studio/src/audio-bed/`: `manifest.ts`, `client.ts`, `types.ts`, `index.ts`, and `studio/src/long-form/credits.ts`.
4. `studio/src/agents/video-generation/`: `index.ts` (lines 194–417 & 526–765), `long-form.ts`, `long-render.ts`, `long-narration.ts`, `audio-mix.ts`, `shot-balance.ts`, `quality-spec.ts`, `shorts-command.test.ts`, `long-render.test.ts`.
5. `studio/src/agents/performance-analytics/`: `index.ts`, `youtube-analytics-client.ts`, `stub.ts`, `types.ts`, `studio/src/models/repositories/dashboard.repository.ts`, `studio/src/api/routers/dashboard.ts`, `studio/src/types/dashboard.types.ts`, `studio/src/story-tests/learning.ts`.
6. Check `git status` and `git log -n 5` in your worktree to confirm Task 5 (`f3e601c` or later) is present and note whether Task 7 or Task 8 has landed yet.

---

### R1. TTS & Transcription Lifecycle Migration + Beat-Aware Narration Pacing

#### Where
- `studio/src/media/registry.ts`
- `studio/src/media/client.ts`
- `studio/src/media/voice-catalog.config.ts`
- `studio/src/media/stub.ts`
- `studio/src/media/types.ts`
- `studio/src/agents/video-generation/long-narration.ts`
- `studio/src/agents/video-generation/long-form.ts`
- `studio/src/agents/video-generation/index.ts`
- `studio/src/run-pipeline/state-machine.ts` (`onNarrationPaid` around line 1383)
- `studio/src/run-pipeline/cost-estimate.ts`

#### Fix
1. **Migrate active TTS routing off `tts-1-hd`:**
   - In `studio/src/media/registry.ts`, update `MEDIA_REGISTRY.tts` to `{ provider: 'openai', model: TTS_NEWER_MODEL }` (`'gpt-4o-mini-tts'`).
   - Verify OpenAI's supported voice list for `gpt-4o-mini-tts`: all 13 `OPENAI_PROVIDER_VOICES` (`alloy`, `ash`, `coral`, `echo`, `fable`, `onyx`, `nova`, `sage`, `shimmer`, `ballad`, `verse`, `marin`, `cedar`) route through `gpt-4o-mini-tts` unless a documented voice limitation requires routing a legacy alias cleanly. Update `buildVoiceTable` and `resolveMediaPurpose('tts', voice)` accordingly.
   - **Keep `'tts-1-hd'` in `TTS_PRICING`** as a historical pricing entry (with comment explaining retirement date and backward compatibility for old logs/replays), and keep `probeSpeechProvider` (`media/client.ts:128`) using a current supported model (not a soon-to-be-retired `tts-1` if `gpt-4o-mini-tts` is the active probe target—verify against provider docs/types).
   - Verify `cost-estimate.ts` remains accurate and conservative: `gpt-4o-mini-tts` (`$0.015/min`) is cheaper than `tts-1-hd` (`~$0.028/min`). Update `media/stub.ts` cost calculation so stub costs reflect the active resolved model's pricing rather than hardcoded `0.00003`.
2. **Audit & prepare `whisper-1` transcription lifecycle:**
   - Fix `state-machine.ts:1383` where `'whisper-1'` is hardcoded in `onNarrationPaid`; replace with `resolveMediaPurpose('transcription').model`.
   - In `media/registry.ts` and `media/client.ts`: check the installed `openai` SDK types and OpenAI's documented word-timestamp support for candidate transcription models (e.g., `whisper-1` vs `gpt-4o-transcribe` / `gpt-4o-mini-transcribe`).
     - **Important contract rule:** `captions-ass.ts` (`alignScriptToWhisper`) and `scene-alignment.ts` (`alignSceneStarts`) **require word-level `startMs`/`endMs` timestamps**. Do **not** switch `MEDIA_REGISTRY.transcription` to a model that lacks `timestamp_granularities: ['word']` / `verbose_json` without a verified word-timestamp path!
     - Add an explicit `TRANSCRIPTION_CAPABILITIES` descriptor in `media/registry.ts` (`supportsWordTimestamps: boolean`), guard `transcribeViaProvider` in `media/client.ts` against any model/response returning missing word timestamps on non-empty audio (`NonTransientStageError`), and document the exact live verification status in the Task 9 report. (If `whisper-1` remains the only OpenAI model with `verbose_json` word timestamps in the installed SDK/docs, keep `MEDIA_REGISTRY.transcription` on `whisper-1` with explicit capability metadata + adapter readiness and record the finding prominently under *Action Needed / Verified Model Matrix*!)
3. **Direction-aware vocal delivery (Layer 3 + Layer 5, no channel literals):**
   - Create a pure helper (e.g., `studio/src/media/delivery.ts` or inside `agents/video-generation/narration-direction.ts`): `resolveNarrationDirection({ presetKey, voice, chapterIndex, chapterCount, scenePurposes })`.
   - Precedence:
     1. Explicit `VoiceConfig.direction` override (samples/previews).
     2. Catalog voice `defaultDirection` (`voice-catalog.config.ts`).
     3. Neutral craft-level preset delivery cue derived from `ResolvedDirection.presetKey` (Layer 3): e.g., `history` → measured documentary cadence; `story-first` → calm, grounded storyteller; `explainer` → clear, approachable, steady step-by-step; `puzzle-reveal` → attentive, deliberate, slight pause before conclusions; `neutral` → `null` (default voice delivery). Never include channel names, niche words, or topics.
   - Pass resolved `direction` into `synthesizeSpeech(text, { voice, direction })` in both `generateVideo` (Shorts) and `narrateChapters` (Long-form).
   - Ensure `long-narration.ts`'s `chunkKey` includes the **effective** direction passed to `synthesizeSpeech` (not only `voiceDirection(voice)`), so changing preset direction invalidates cached TTS chunks cleanly.
4. **Beat-aware narration pauses in `long-narration.ts`:**
   - Replace hardcoded `CHAPTER_GAP_SECONDS` usage with a pure exported `chapterGapSecondsFor({ chapterIndex, prevChapterHasClue, nextChapterIsReveal, presetKey })` helper:
     - Default baseline gap: keep `0.45s`–`0.6s` (replacing the rushed `0.25s` while keeping `CHAPTER_GAP_SECONDS` or updating tests cleanly).
     - When optional Task 7/8 metadata indicates the previous chapter ended on a `clue` or the next chapter opens a `reveal`, extend the pause (e.g., `1.0s`–`1.2s`) so the viewer has a deliberate thinking beat.
   - Keep `chapterTimings` and `words` timestamp offsets 100% consistent with the exact silence duration inserted in `pieces`.

#### Verify
- Unit tests in `studio/src/media/registry.test.ts`, `client.test.ts`, `voice-catalog.test.ts`:
  - Assert every enabled voice resolves to `gpt-4o-mini-tts` (no active voice hits `tts-1-hd`).
  - Assert `instructions` is forwarded when `direction` is set and omitted when null.
  - Assert `transcribeViaProvider` rejects an un-timestamped response cleanly instead of returning empty `segments` silently.
- Unit tests in `studio/src/agents/video-generation/long-narration.test.ts`:
  - Assert `chunkKey` changes when `effectiveDirection` changes.
  - Assert `chapterTimings[i+1].startSec - chapterTimings[i].endSec` matches the resolved chapter gap (default vs clue/reveal pause) and `words` timestamps align.

---

### R2. Sound Design v1: Music Track Rotation, Chapter Mood/Silence Dynamics & Credit Accuracy

#### Where
- `studio/src/audio-bed/types.ts`
- `studio/src/audio-bed/manifest.ts`
- `studio/src/audio-bed/client.ts`
- `studio/src/audio-bed/index.ts`
- `studio/src/agents/video-generation/audio-mix.ts`
- `studio/src/agents/video-generation/long-render.ts`
- `studio/src/agents/video-generation/long-form.ts`
- `studio/src/agents/video-generation/index.ts`
- `studio/src/long-form/credits.ts`

#### Fix
1. **Multi-track manifest & deterministic anti-repeat selection (`P26`):**
   - Extend `AudioBedTrack` (`audio-bed/types.ts`) with optional `id?: string` and `durationSeconds?: number`.
   - **CRITICAL ASSET RULE:** Do **not** run `scripts/generate-audio-beds.ts` and do **not** overwrite the 5 real MP3 files in `studio/data/audio-beds/`. Do **not** fabricate external license strings. Keep the 5 existing real tracks intact in `AUDIO_BED_MANIFEST`.
   - Add `pickAudioBedTrack(moodTag, options?: { seed?: string; excludeLabels?: string[] })` and `pickAudioBedTracks(moodTag, options?: { seed?: string })` in `audio-bed/client.ts`:
     - Pure, deterministic rotation (`hash(seed) % eligible.length`) across all manifest tracks matching `moodTag` (excluding `excludeLabels` when more than 1 track exists for that mood, falling back to full pool if all are excluded).
     - All existing license checks (`pickTrackByMood`, `assertMonetisableLicense`) apply identically to every candidate track.
     - Pass `pipelineRunId` as `seed` (and recent channel track labels if cheaply available, or deterministic run-ID rotation) so once the founder drops 2–3 real MP3s per mood into `studio/data/audio-beds/` and registers them in `manifest.ts`, consecutive videos immediately rotate tracks without code changes.
2. **Intentional silence windows & chapter bed dynamics (`audio-mix.ts` & `long-render.ts`):**
   - Add pure `AudioSilenceWindow` support to `buildAudioFilterGraph` in `audio-mix.ts`:
     - Shape: `{ startSec: number; endSec: number; fadeSec?: number }` (clamped safely to `[0, voiceDurationSeconds]`).
     - Implemented cleanly in FFmpeg `bed` chain via smooth `volume` expression or `afade` envelope (e.g., fade bed down by `-24 dB` or mute across `[startSec, endSec]` with `0.35s` ramp in/out so there are zero clicks), applied **before** `amix` and `loudnorm`.
     - Notice: When `silenceWindows` is empty/undefined, `buildAudioFilterGraph` produces the **exact same filter graph string as today** (preserving existing unit tests and `shorts-command.test.ts`!).
   - Derive `silenceWindows` automatically in `long-form.ts` / `index.ts` from optional scene/chapter metadata when present:
     - e.g., before a `reveal` scene or at major chapter pauses (`gap >= 0.8s`), dip the bed briefly (`~1.2s–1.8s` ending at the reveal start) so the narration lands in clean silence before the bed swells back in.
   - In `long-render.ts` (`mixLongAudio` / `buildBedAudio`), support optional **per-chapter bed tracks** (`chapterBedTracks?: Array<{ startSec: number; endSec: number; tracks: AudioBedTrack[] }>`) using smooth `acrossfade` joins, while defaulting to today's single-mood `planBedChain` when all chapters share one mood.
   - **Never violate the FFmpeg 8.0.1 rule:** Shorts must still pass two separate `-filter_complex` graphs; Long must still build `mixed-<attempt>.m4a` separately before `joinAndMux`, and `audioTimelineProblem` must still pass.
3. **Record `audioBeds` & `bedCredits` on `VideoGenerationOutput`:**
   - In both `generateVideo` (`index.ts`) and `generateLongVideo` (`long-form.ts`), populate `output.audioBeds` (list of track `label`s actually used in the mix) and `output.bedCredits` (`creditLinesForBeds(usedTracks)`).
   - Confirm `state-machine.ts:2325` and `long-form/credits.ts:19` pick these up cleanly without over-crediting tracks that were not selected by rotation.

#### Verify
- Unit tests in `studio/src/audio-bed/client.test.ts`:
  - Synthetic multi-track fixture manifest proves deterministic rotation by `seed`, exclusion of `excludeLabels`, fallback when all excluded, and license enforcement on every track.
- Unit tests in `studio/src/agents/video-generation/audio-mix.test.ts`:
  - Snapshot/string assertions for `buildAudioFilterGraph` with and without `silenceWindows`; real FFmpeg smoke test confirms valid audio output at `-14 ±1 LUFS` and `<= -1.0 dBTP` with zero packet holes (`audioTimelineProblem(...) === null`).
- Integration test checking `bedCredits` / `audioBeds` only credits the track(s) actually selected for the render.

---

### R3. Clue-Safe & Role-Aware Framing + Shorts `zoompan` Fix

#### Where
- `studio/src/agents/video-generation/framing.ts` *(new pure helper module shared by Shorts & Long-form)*
- `studio/src/agents/video-generation/index.ts` (`buildKenBurnsVideo`)
- `studio/src/agents/video-generation/long-render.ts` (`moveForScene`, `kenBurnsFilter`, `renderChapterSegments`, `chapterSegmentSignature`)
- `studio/src/agents/video-generation/long-form.ts`
- `studio/src/agents/video-generation/shot-balance.ts` (`addScenesToChapters`)

#### Fix
1. **Extract a shared, pure framing planner (`framing.ts`):**
   - Define `FramingMove = 'hold' | 'push-in' | 'pull-out' | 'pan-right' | 'pan-left'`.
   - Define `SceneFramingHint = { role?: string; textMode?: 'none' | 'generated' | 'overlay'; hasExactText?: boolean; critical?: boolean }`.
   - Pure function `selectFramingMove(sceneIndex: number, hint?: SceneFramingHint, prevMove?: FramingMove): FramingMove`:
     - **Clue/overlay protection rule:** If `hint?.role === 'clue' || hint?.role === 'reveal' || hint?.textMode === 'overlay' || hint?.hasExactText || hint?.critical`, return `'hold'` (never laterally pan `1.2x` and risk slicing off an edge clue or shifting a composition behind a deterministic text overlay!).
     - Otherwise alternate smoothly without repeating the same move consecutively: e.g., cycle `['push-in', 'pan-right', 'pull-out', 'pan-left']` (centered `push-in` from `1.0 -> 1.15`, centered `pull-out` from `1.15 -> 1.0`, gentle `pan-right`/`pan-left` at `1.12` zoom so less edge is lost than `1.2`).
     - Keep `moveForScene(sceneIndex)` exported in `long-render.ts` as a backward-compatible wrapper (or update `long-render.test.ts` cleanly if cycling adds `pull-out`—verify existing test expectations first and note any intentional change!).
2. **Fix the Shorts `buildKenBurnsVideo` top-left bug (`index.ts:381`):**
   - Today `index.ts:381` uses `zoompan=z='min(zoom+0.0015,1.3)':d=${frames}:s=${VIDEO_WIDTH}x${VIDEO_HEIGHT}:fps=${VIDEO_FPS}`, which defaults `x=0, y=0` (zooming into top-left corner) and repeats identically on every still.
   - Replace it with the shared `kenBurnsFilter({ move, frames, profile: RENDER_PROFILES.short })` using centered `x='iw/2-(iw/zoom/2)'` and `y='ih/2-(ih/zoom/2)'` for `'push-in'` / `'pull-out'`, `'hold'` (`z='1'`) for `clue`/`overlay`/frame-zero hook-safe scenes, and `'pan-right'` / `'pan-left'` for ordinary scenes.
   - Preserve the single-multiplication rule (`-loop 1` + `zoompan=d=${frames}` + `-t` / `-frames:v` matching exact target duration, never double-multiplying frames!).
   - Keep `buildKenBurnsVideo` accepting optional per-still `framingHint` so Shorts immediately respects Task 7 scene roles once merged.
3. **Eased expressions & `'hold'` filter in `kenBurnsFilter` (`long-render.ts`):**
   - For `'hold'`: use `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=${profile.fps},format=${QUALITY_SPEC.video.pixFmt}` (fast, zero softening, exact pixel placement—ideal for `overlay` and `clue` scenes!). Or loop/emit `frames` frames cleanly with `-loop 1 ... -frames:v ${frames}` so exact frame count equals `allocateFrames`!
   - For `'push-in'`, `'pull-out'`, `'pan-right'`, `'pan-left'`: use smooth eased progress `t = (0.5 - 0.5*cos(PI*on/${frames}))` (or clamped smoothstep `p*p*(3-2*p)` over `on/${frames}`) so motion accelerates and decelerates gently instead of snapping linearly at cuts.
   - Update `chapterSegmentSignature` (`long-render.ts:161`) to include `move` per scene so changing a scene's move invalidates the cached chapter segment cleanly.
   - **Check `allocateFrames` invariant:** Rendered video frame count for every chapter must still equal `sum(scene.frames)` to the exact frame.
4. **Protect critical scenes during chapter splits (`shot-balance.ts`):**
   - In `addScenesToChapters` (`shot-balance.ts:87`), inspect optional `plan.sceneMeanings?.scenes` (plus any Task 7 optional fields preserved on the object).
   - If a chapter split occurs on a scene whose `purpose` / optional `role` is `'clue'`, `'reveal'`, or carries exact text / overlay metadata:
     - Keep the original scene's prompt and metadata intact on the primary slot, and do **not** attach `VARIANT_SUFFIX` onto a secondary slot in a way that invents a contradictory clue or altered text; mark the added filler/continuation slot as ordinary illustration context (e.g., `'transition'` / `'context'`) instead of duplicating a `clue` or `reveal` role!

#### Verify
- Unit tests for `framing.ts`:
  - `clue`, `reveal`, `overlay`, `hasExactText`, and `critical` scenes always return `'hold'`.
  - Ordinary scenes never repeat the same move consecutively.
- Unit + real FFmpeg render tests in `long-render.test.ts` and `index.test.ts`:
  - Verify `'hold'` produces exact `frames` count at `1920x1080` / `1080x1920`, `30 fps`, and preserves a corner/edge marker pixel from the source still (proving zero edge-cropping!).
  - Verify Shorts `buildKenBurnsVideo` centers zoom on the center marker (not top-left `(0,0)`).
  - Verify `chapterSegmentSignature` changes when `move` changes.
- Unit test in `shot-balance.test.ts`:
  - Splitting a chapter containing a `clue` or `reveal` scene preserves the original scene intact without duplicating the `clue`/`reveal` role or corrupting critical prompt text.

---

### R4. Preset, Hook & Repair Outcome Attribution (`P21` Backend + Analytics Completion)

#### Where
- `studio/src/agents/performance-analytics/index.ts`
- `studio/src/agents/performance-analytics/youtube-analytics-client.ts`
- `studio/src/agents/performance-analytics/stub.ts`
- `studio/src/agents/performance-analytics/attribution.ts` *(new pure aggregation & report-formatting module)*
- `studio/src/types/dashboard.types.ts`
- `studio/src/models/repositories/dashboard.repository.ts`
- `studio/src/api/routers/dashboard.ts`

#### Fix
1. **Populate `watchTimeMinutes` & `retentionPct` cleanly on `PerformanceSnapshot`:**
   - In `youtube-analytics-client.ts`, add `fetchSummaryMetricsViaProvider` (or reuse `fetchLongFormMetricsViaProvider` for both `'short'` and `'long'` since `averageViewDuration,averageViewPercentage,estimatedMinutesWatched` are valid YouTube Analytics v2 video metrics for Shorts too—verify and test stub + parser).
   - In `performance-analytics/index.ts` (`recordSnapshot`):
     - When `estimatedMinutesWatched !== null`, pass `watchTimeMinutes: estimatedMinutesWatched.toFixed(2)`.
     - When `averageViewPercentage !== null`, pass `retentionPct: averageViewPercentage.toFixed(2)`.
     - Keep `YOUTUBE_ANALYTICS_STUB=1` returning realistic fixture values for both formats, and keep real 403/missing-scope isolation (returns `undefined` / `null`, never throws or invents zeros).
2. **Pure retention checkpoint extractor (`attribution.ts`):**
   - Given `retentionCurve: RetentionCurvePoint[] | null` and `durationSeconds: number | null`:
     - Compute nearest/interpolated `audienceWatchRatio` at **`3s`**, **`10s`**, **`30s`**, **`50%`**, and **`90%`** (returns `null` for timestamps beyond `durationSeconds`, or when `retentionCurve` is null/empty).
     - Note clearly in `metricsNote` that YouTube's Analytics API `audienceWatchRatio` represents fraction of initial viewers still watching at `elapsedVideoTimeRatio` (and Shorts viewed-vs-swiped is not separately fabricated if absent).
3. **Pure preset & repair attribution aggregator (`attribution.ts`):**
   - Join published runs with:
     - `PipelineTags` (`presetKey`, `presetVersion`) / `creationOptions.presetKey`
     - `creationOptions.videoKind` (`'short' | 'long'`) & `formatKey`
     - `hookShape` (from `story-tests/learning.ts` or computed from approved script `gate1.output.sanctionedScriptText`)
     - **Repair telemetry (defensive/optional for Task 7 & Task 8):** count and total USD of still repairs / local visual repairs / full regens read safely from `video_generation` stage outputs (`visualRepairReceipt`, `stillCheck.regenerated`, `repairRecord` array if Task 7/8 wrote one) + `usage_events` (`agent IN ('still-check', 'video-generation')` or repair metadata).
     - Latest `PerformanceSnapshot` (`views`, `likes`, `comments`, `watchTimeMinutes`, `retentionPct`, `retentionMarks`).
   - Group rows by `(presetKey, videoKind)` and provide per-run rows with sample count `n` always visible so small samples (`n < 10`) are clearly flagged as early hints rather than statistical conclusions.
4. **Expose `dashboard.presets` (and exportable report payload):**
   - Add `PresetAttributionDashboard` type to `studio/src/types/dashboard.types.ts`.
   - Implement `getPresetAttributionDashboard(tenantId, options?: { channelId?: string; videoKind?: 'short' | 'long' })` in `dashboard.repository.ts`.
   - Expose `dashboard.presets` on `dashboardRouter` (`studio/src/api/routers/dashboard.ts`), plus a `formatAttributionCsv` / `formatAttributionMarkdown` pure helper in `attribution.ts` (so the founder or a future UI download button gets clean CSV/JSON without touching the app in this task).

#### Verify
- Unit tests in `studio/src/agents/performance-analytics/attribution.test.ts`:
  - Retention checkpoint extraction at `3s`, `10s`, `30s`, `50%`, `90%` for a 45s Short and a 600s Long, including edge cases (`null` curve, `durationSeconds < 30`).
  - Grouping across `history`, `story-first`, `explainer`, `puzzle-reveal`, `neutral`, including runs **with** and **without** Task 7/8 repair metadata.
  - CSV/Markdown report formatting preserves nulls cleanly without inventing zeros.
- Unit tests in `studio/src/agents/performance-analytics/youtube-analytics-client.test.ts` (and `recordSnapshot` test):
  - `watchTimeMinutes` and `retentionPct` populate when Analytics returns metrics and stay `null` on 403/missing data.
- Router/repository tests for `dashboard.presets` verifying tenant isolation (`ctx.tenantId`) and `videoKind` filtering.

---

### R5. Same-Cause Sweep (Hard Rule 9)

Search `studio/` and `app/` for:
1. `'tts-1-hd'` and `'whisper-1'` — classify every hit as *migrated here*, *kept for historical pricing/decoding (reason)*, or *needs follow-up*.
2. `zoompan` — confirm no remaining uncentered `zoompan` exists in `studio/`.
3. `CHAPTER_GAP_SECONDS` / fixed silence gaps — confirm `long-narration.ts` and tests share one owner.
4. Channel/niche literals — run grep check across all files touched in `SPRINT6_TASK9_BE` proving zero channel/brand/niche literals were added outside `channel-direction/presets.ts` and existing test fixtures.

---

### R6. Studio CI Test Gate

#### Where
- `.github/workflows/deploy.yml`

#### Fix
- Update the `check` job (which already gates `deploy` on `main` and runs on `pull_request` and `push` to `main`) to:
  1. Install `ffmpeg` (and `ffprobe`) on `ubuntu-latest` so local FFmpeg render/audio-guard tests execute in CI.
  2. Run `npm test` (`vitest run`) in `studio/` with `DATABASE_URL` and stub flags (`MEDIA_STUB=1`, `AI_VISUALS_STUB=1`, `STOCK_FOOTAGE_STUB=1`, `PREFLIGHT_DISABLED=1`) configured so `studio/src/config/env.ts` validates cleanly without a local `.env.local` file.
  3. Keep existing `describe.skipIf(!SANDBOX)` DB-sandbox integration guards intact without deleting or weakening any assertions.

#### Verify
- Push to PR #168 and confirm the GitHub Actions `check` job runs `typecheck`, `lint`, `build`, and `studio` `npm test` green on `ubuntu-latest`.

---

## Key Code Patterns to Follow

1. **Pure logic separated from I/O and FFmpeg execution:**
   - Follow `audio-mix.ts` (`buildAudioFilterGraph`), `long-render.ts` (`kenBurnsFilter`, `allocateFrames`, `planBedChain`), and `packaging/record.ts`: keep selection, framing, silence-window calculation, and attribution grouping pure and exported so Vitest covers them deterministically without network or DB calls.
2. **FFmpeg separate-graph safety (`shorts-command.test.ts`):**
   - Never merge `[outv]` and `[outa]` into a single `-filter_complex` string in Shorts (`index.ts`). Keep the existing two-`-filter_complex` structure and run `audioTimelineProblem(probeAudioTimeline(videoPath))` after render.
3. **Capability boundaries (`media/index.ts`, `audio-bed/index.ts`):**
   - Call sites only import from module barrels (`../../media`, `../../audio-bed`), never reaching into `client.ts` or `manifest.ts` directly (except existing `state-machine.ts` manifest import for fallback credit lookup).
4. **Prompt layers (`docs/decisions/PROMPT_LAYERS.md`):**
   - Any voice delivery guidance maps strictly from Layer 3 (`ResolvedDirection.presetKey`) or Layer 5 (`voice-catalog.config.ts`). Do not touch Layer 1, 2, or 4 prompts.

---

## Not in this task

- **Task 6 / Task 7 / Task 8 scope:** Script review rubric changes, Gate 1/Gate 2 UI, scene requirement planning prompts, compositor text overlays, `still-check.ts` prompt rewrites, `visual-repair.ts` eligibility, or `video-intelligence` frame sampling.
- **Database migrations:** No Prisma schema edits.
- **Mobile app UI (`app/`):** No Expo/React Native screen changes (the `dashboard.presets` API and pure CSV/Markdown formatter prepare the backend contract cleanly for a later UI task).
- **Character/object reference sheets (`G8`), AI video generation / Talking Host (`P28`), 2.5D depth parallax, or dense word-level SFX foley.**
- **Downloading/committing new copyrighted audio MP3s:** Adding additional YouTube Audio Library MP3 tracks into `studio/data/audio-beds/` remains a founder asset action (`STATUS.md` to-do #9); Task 9 delivers the multi-track rotation engine, license checks, chapter/silence mixing, and accurate credit tracking ready to consume them.

---

## Testing

### Test Commands
Run from `D:\Study Material\7AI-SPRINT6_TASK9_BE\studio`:
```bash
npm run typecheck
npm run lint
npm run build

# Task-specific unit & FFmpeg render tests
npx vitest run src/media/
npx vitest run src/audio-bed/
npx vitest run src/agents/video-generation/
npx vitest run src/agents/performance-analytics/
npx vitest run src/run-pipeline/cost-estimate.test.ts

# Check prompt neutrality / no-cap guards if touched
npx vitest run src/channel-direction/
```
*(Run full `npm test` solo with no competing heavy processes, noting any known slow FFmpeg tests per `docs/STATUS.md` item 7.)*

### Expected Results
- `npm run typecheck`: 0 errors.
- `npm run lint`: 0 errors/warnings.
- `npm run build`: clean TypeScript build.
- `media/`, `audio-bed/`, `video-generation/`, `performance-analytics/` suites: all pass. If `shorts-command.test.ts` inline snapshot changes due to centered `zoompan` or audio graph updates, inspect the diff line-by-line and explain the exact change in the report.
- Real local FFmpeg render tests verify:
  - Shorts centered/hold Ken Burns preserves target dimensions (`1080x1920`), `30 fps`, exact duration, `-14 LUFS`, and zero audio packet holes.
  - Long-form `hold` + eased `push-in`/`pull-out`/`pan` + silence-dip audio render produces exact frame count (`sum(frames) === round(totalSec * 30)`) and preserves edge pixels on `'hold'` scenes.
- **Explicitly distinguish offline vs live verification:** Note in the report that OpenAI live `gpt-4o-mini-tts` across all 13 voices, live transcription model word-timestamp checks, and live YouTube Analytics retention fetches require live API credentials (`OPENAI_API_KEY`, YouTube OAuth) unless executed in a live-key check.

---

## Report

Write your completion report at: `docs/execution/sprint6/reports/task9.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name (`SPRINT6_TASK9_BE`), worktree path, PR number, and exact task doc commit/revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table.
3. Exact TTS & transcription model matrix (including word-timestamp verification status for `whisper-1` vs successors).
4. Audio-bed rotation & silence-window behavior + `bedCredits` accuracy check.
5. Shorts & Long-form framing verification (before/after FFmpeg filter strings and pixel-crop check on `'hold'` scenes).
6. Attribution query shape (`dashboard.presets`) and sample output.
7. Same-cause sweep table (`tts-1-hd`, `whisper-1`, `zoompan`, `CHAPTER_GAP_SECONDS`) + channel-literal grep proof.
8. Exact commands run, pass/fail counts, snapshot diffs reviewed, and explicit list of anything unverified offline.
9. Studio CI Test Gate implementation in `.github/workflows/deploy.yml` (triggers, runner dependencies, CI env vars, `skipIf` scope, and live GitHub Actions check status).

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md`
- `docs/execution/sprint6/PLAN.md` (`P21`, `P26`, `P27`, Next sprint order #1)
- `docs/audits/2026-10-14/7AI-STUDIO-AUDIT.md` (Section 4, R7 & R8)
- `docs/execution/sprint6/tasks/task6.md` & `docs/execution/sprint6/tasks/task7.md`
- `studio/src/media/` · `studio/src/audio-bed/` · `studio/src/agents/video-generation/` · `studio/src/agents/performance-analytics/` · `studio/src/models/repositories/dashboard.repository.ts`

---

## Revision log
- r1, 2026-11-29: first issue. Covers TTS/ASR lifecycle migration + beat-aware pacing, Sound Design v1 (multi-track rotation, silence windows, chapter bed dynamics, accurate credits), clue-safe role-aware framing + Shorts `zoompan` fix, and preset/repair outcome attribution (`P21`), structured for parallel execution alongside Tasks 6–8.
- r2, 2026-11-29: added Studio CI Test Gate (`R6`) in `.github/workflows/deploy.yml` so `studio` Vitest tests run on every `pull_request` and `push` to `main` (gating `deploy`).
