# Path B Phase 2 Task 3: Expressive Voice/Audio Direction, Multi-Track Beds & `whisper-1` Deprecation Migration

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`.** This file states only Phase 2 Task 3's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.

**Objective**: Fix flat 3–10 minute Explainer narration and looped audio beds while preventing a hard outage on `2027-02-26` by: (1) adding ElevenLabs TTS + Sound Effects API integration inside `studio/src/media/` with per-chapter/beat emotional direction, (2) migrating word-level transcription off retiring `whisper-1` (`2027-02-26`) to ElevenLabs Scribe / OpenAI `gpt-transcribe` with verified word timestamps, and (3) enabling chapter-level music transitions + expanding cleared multi-track music beds so 3–10 minute videos never loop one 91s track 6×.
**Duration**: 3 to 4 days (backend engineer; ElevenLabs adapter, STT word-timestamp verification, audio direction & tests).
**Depends On**: `P1-T2` (`ProductionBible`, `env.ts` `ELEVENLABS_API_KEY`), Founder Actions `N3` (`ELEVENLABS_API_KEY`), `N12`/`N13` (optional longer tracks / custom voice choice).
**Owning Component**: Media Layer (`studio/src/media/`), Voice/Audio Direction (`studio/src/agents/audio-director/`), Audio Bed (`studio/src/audio-bed/`).
**Success Criteria**:
1. `studio/src/media/` supports `provider: 'elevenlabs'` for expressive TTS (with per-beat delivery/stability/pause cues), Sound Effects generation (cached by SHA-256), and `scribe` word-level transcription (plus `openai` `gpt-transcribe` fallback check), removing production dependency on `whisper-1` ahead of `2027-02-26`.
2. Word-level alignment maps every spoken word/clause timestamp accurately (`WordTimestamp[]`) inside `ProductionBible.renderedAssets.wordTimestamps` so Remotion (`P2-T4`) cuts land cleanly on exact spoken words without `pacing.ts` overwriting them.
3. `AudioDirector` plans per-chapter voice delivery cues (hook urgency → clear mechanism pacing → turning-point weight → synthesis) and chapter-aware music mood shifts + speech-aware SFX cues (`<= 4` cues/min, `>= 6s` cooldown) without looping a single 90s MP3 monotonically.
4. All generated speech pre-normalizes cleanly to `-16 LUFS` (`TTS_TARGET_LUFS`), and missing optional SFX/bed never crashes a run.

---

## Task Requirement

### Context (Existing Behaviour)
1. **Hard `whisper-1` retirement (`2027-02-26`):** `studio/src/media/registry.ts:34` documents that OpenAI `whisper-1` shuts down on **2027-02-26**, while `gpt-4o-transcribe` and `gpt-4o-mini-transcribe` fail `resolveTranscriptionCapabilities` because they lack `verbose_json` word timestamps in the installed SDK.
2. **Flat per-chapter voice delivery (`studio/src/media/delivery.ts`):** `resolveNarrationDirection` returns the exact same static string (`PRESET_DELIVERY_CUES.explainer`) for every chapter (`media/delivery.ts:14-37`), ignoring `chapterIndex` and emotional arc; `VOICE_CATALOG` is 100% OpenAI English voices (`cedar`, `sage`, etc.) with no ElevenLabs expressive option.
3. **Single 91s music bed looped repeatedly (`studio/src/audio-bed/manifest.ts`):** After Sprint 10 deleted synthetic procedural beds, `AUDIO_BED_MANIFEST` has **1 MP3 per mood** (`calm.mp3 = 91.2s`), looped 6–7× across a 10-minute video, while `long-form.ts` never wires `chapterBedTracks`.
4. **Silence-window & SFX timing quirks (`long-narration.ts`, `sfx-cues.ts`):** `chapterGapSecondsFor` (`0.5s`) fails `0.8s` silence-dip triggers, and SFX (`aevalsrc` tonal stems) play over active speech without speech-aware ducking.

### Required Behaviour & Acceptance Criteria
- [ ] `studio/src/media/types.ts`, `registry.ts`, `client.ts`:
  - Add `provider: 'elevenlabs'` (isolated strictly inside `media/client.ts` via HTTP `fetch` or official `@elevenlabs/elevenlabs-js` SDK) supporting:
    - `synthesizeSpeechViaProvider`: ElevenLabs TTS (supporting voice IDs, `previous_text`/`next_text` stitching for cross-chunk prosody continuity!) + OpenAI `gpt-4o-mini-tts` retained as selectable provider.
    - `transcribeViaProvider`: ElevenLabs **Scribe** (`scribe_v1` / `scribe_v2`) returning word-level timestamps (`words: [{ word, start, end }]`) AND verify/add OpenAI `gpt-transcribe` capability mapping so `whisper-1` is completely replaced before `2027-02-26`.
    - `generateSfxViaProvider`: ElevenLabs Sound Effects API cached deterministically by SHA-256 under `studio/data/sfx-cache/` (falling back cleanly to existing `studio/src/audio-bed/sfx-manifest.ts` CC0 cues if `ELEVENLABS_API_KEY` is unset or capped).
- [ ] `studio/src/agents/audio-director/index.ts` takes `ProductionBible.storyArchitecture` + `script` + `visualPlan` and generates:
  - Per-chapter/beat TTS delivery parameters (tempo/tone cues aligned to `causalRole`: hook vs mechanism vs turn vs close) and pronunciation lexicon hints for technical terms/place names.
  - Per-chapter music track sequence (`chapterBedTracks[]`) and speech-gap-aware SFX placement (placing SFX in pause/transition slots or ducking cleanly against active narration).
- [ ] `studio/src/audio-bed/manifest.ts` supports external/downloaded `4+` minute cleared tracks gracefully (scanning verified manifest entries without failing if `N12` optional tracks aren't added yet, and rotating across distinct tracks/moods across chapters).
- [ ] Every audio segment normalizes cleanly to `-16 LUFS` (`probeAudioSeconds`, zero clipped samples) and verifies word-timestamp alignment integrity (`0` negative durations or inverted boundaries).
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

**No schema changes.**  
Audio manifest paths, `WordTimestamp[]`, `chapterBedTracks[]`, and `ScheduledSfxCue[]` persist inside `ProductionBible.renderedAssets`.

---

## Business Logic / State Transition

### What this task implements
Upgrades `media/` and audio planning inside `ProductionBible` without mutating legacy `PipelineRun` tables or breaking existing `media/registry.test.ts` contracts until Phase 4 cutover.

### Preconditions
- `P1-T2` (`ProductionBible` schema, `env.ts` `ELEVENLABS_API_KEY`).
- Approved `ProductionBible.script` (no TTS spend before script approval).

### Postconditions
- `bible.renderedAssets.narrationSegments`, `wordTimestamps`, `musicTracks`, and `sfxCues` are populated, normalized to `-16 LUFS`, and cached by SHA-256 on disk.

### Failure Modes & Handling
- **ElevenLabs monthly character quota exhausted or 429:** Normalize to `NonTransientStageError` (`insufficient_quota`) or `TransientStageError` (`rate_limit`); optionally support explicit per-run fallback to `openai` `gpt-4o-mini-tts` when configured.
- **STT returns missing word timestamps:** Fail loudly with `NonTransientStageError` (preserving `TRANSCRIPTION_CAPABILITIES` invariant) rather than silently producing desynced visuals.
- **Optional SFX generation failure:** Log warning and fall back to deterministic local `sfx-manifest.ts` cue—never crash a video render over a missing sound effect.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/media/`: `types.ts`, `registry.ts`, `client.ts`, `delivery.ts`, `voice-catalog.config.ts`, `probe.ts`.
2. `studio/src/audio-bed/`: `manifest.ts`, `sfx-manifest.ts`, `client.ts`.
3. `studio/src/agents/video-generation/`: `long-narration.ts`, `sfx-cues.ts`, `audio-mix.ts`.

### Files to Create
- `studio/src/agents/audio-director/index.ts`, `audio-director.test.ts` — Per-chapter voice direction, pronunciation hints, multi-track bed & speech-aware SFX scheduler.
- `studio/src/media/elevenlabs-client.ts` *(imported ONLY by `media/client.ts`)* + `studio/src/media/stt-migration.test.ts`.

### Files to Modify
- `studio/src/media/types.ts`, `registry.ts`, `client.ts` — Add `'elevenlabs'` TTS/SFX/Scribe + `'gpt-transcribe'` STT capability verification + `whisper-1` deprecation warning/replacement.
- `studio/src/audio-bed/manifest.ts` — Document/support multi-track `4+` min slots cleanly (`N12`).
- `studio/scripts/benchmark-explainer.ts` — Wire `AudioDirector` + updated `media/` TTS/STT calls into Path B execution.

### Non-Goals
- Do **not** build a custom TTS training/cloning UI in `app/`.
- Do **not** change legacy Shorts `index.ts` or legacy `long-form.ts` audio graphs yet (`P4-T1`).

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/media/ src/audio-bed/ src/agents/audio-director/
```

### Expected Results
- `media/` unit tests verify ElevenLabs & OpenAI provider adapters, SHA-256 SFX caching, `previous_text`/`next_text` chunk stitching, and strict word-timestamp validation (`Scribe` / `gpt-transcribe` non-`whisper-1` path).
- `audio-director` tests verify multi-chapter tone variation and pause-aligned SFX scheduling.
- Optional live test (`--live` gated): synthesize a 30-second multi-paragraph Explainer excerpt via ElevenLabs + Scribe STT and verify exact word timestamps + `-16 LUFS` normalization.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P1-T2`, `N3`, optional `N12`/`N13`.
- **Deliverables:** ElevenLabs TTS/SFX/Scribe integration, `whisper-1` replacement, `AudioDirector`, unit/contract tests.

### Links & References
- [`docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`](../../../decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md)
- [`docs/execution/path-b/EXTERNAL_SERVICES_PROCUREMENT.md`](../EXTERNAL_SERVICES_PROCUREMENT.md)
- [`studio/src/media/registry.ts`](../../../../studio/src/media/registry.ts)
