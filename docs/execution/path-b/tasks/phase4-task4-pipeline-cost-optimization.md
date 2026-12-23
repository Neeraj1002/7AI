# Path B Phase 4 Task 4: Pipeline Cost Optimization & Pre-Generation Spend Efficiency

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, `docs/execution/path-b/SCHEMA.md`, and `docs/execution/path-b/reports/phase4-task1b.md`.** This file states only Phase 4 Task 4's specifics — the template governs everything else, so do not skip it.

**Revision**: r2, 2026-12-23, added `options.list` ElevenLabs voice catalog + `ttsModelTier` exposure in `studio/` + `app/` so the cheaper voice & TTS tier options work cleanly from the UI as well as the CLI.  
*(r1, 2026-12-23, first issue.)*

**Objective**: Reduce Path B `600s` (10-minute) clean-path production cost by **>= 40–55%** (from `~$7.36` baseline before repair / `~$8.59` with repairs down to **`<= $4.20` cleanly**, and **`<= $3.00`** under economy TTS routing) **without degrading `docs/NORTH_STAR.md` watchability**, by eliminating duplicate ElevenLabs Scribe STT calls via native `/with-timestamps`, optimizing `VisualDirector` batching and effort tuning, tightening `gpt-image` hero caps + enabling cross-run still caching, enforcing `Veo` keyframe-first gating + `$0.00` Remotion corner-crop defect patching, and recalibrating `cost-estimate.ts` before proving **`B3` (`600s`)**.
**Duration**: 2 to 3 days (backend cost engineering + `$0.00` unit/replay verification + `1` live `B3` `600s` proof run).
**Depends On**:
- `P4-T1B` (`PR #232` Draft — `B1` & `B2` `600s` baseline metrics and 3-layer mechanical-state routing)
- `P4-T2` (`PR #233` — `cost-estimate.ts` surfaced live in `New Brief`) and `P4-T3` (Channel Settings & Visual Style Composer).
**Owning Component**: Media Layer (`studio/src/media/`), Creative Director (`studio/src/agents/visual-director/`, `studio/src/llm/registry.ts`), Asset & Repair (`studio/src/agents/asset-router/`, `studio/src/ai-visuals/`, `studio/src/agents/repair-controller/`), Compositor & Estimator (`studio/src/remotion/`, `studio/src/long-form/cost-estimate.ts`, `studio/src/run-pipeline/path-b-explainer.ts`).
**Success Criteria**:
1. ElevenLabs TTS synthesizes narration via `/text-to-speech/:voiceId/with-timestamps` and converts native character alignments into `TranscriptSegment[]` word timestamps directly, resulting in **`$0.00` Scribe STT spend** on clean runs (with `scribe_v2` retained only as automatic fallback).
2. `VisualDirector` Stage B spend drops **`>= 40%`** (`~$2.19–$2.28` -> **`<= $1.25`** per `600s` episode) via larger chapter-coherent batch sizing (`~480` words/batch) + tuned reasoning effort (`{ effort: 'low' }`), with zero loss in beat density, `motion-diagram` share, or JSON validity.
3. `Stage C` still & video asset costs drop via `MAX_HERO_STILLS_LONG` tightening (`12 -> 3`), opt-in cross-run content-addressed still cache, `Veo` keyframe-first gating (`<= 32s` cap), and `$0.00` Remotion corner/crop patching for minor localized `Veo` edge artifacts.
4. `studio/src/long-form/cost-estimate.ts` reflects the new per-episode pricing accurately in `New Brief`, all `$0.00` tests pass, and **live `B3` (`600s`)** completes with **`overallPass` / Critic pass at `<= $4.50` total (`stage A + B + C`)**.

---

## Task Requirement

### Context (Verified Cost Baseline from `B1` & `B2` `600s` Runs)
1. Measured `600s` clean-path spend in `docs/execution/path-b/reports/phase4-task1b.md` is **`~$7.36–$7.71`** before surgical repairs (`$8.59` with 2 repair rounds on `B1`), concentrated in four specific bottlenecks:
   - **`Stage B` (`VisualDirector`):** **`$2.19–$2.28`** (`MAX_WORDS_PER_VISUAL_BATCH = 195` splits a 1,500-word script into **`~9` separate LLM calls** at `Sonnet 5.5` `{ effort: 'medium' }`, re-sending continuity/prompt overhead 9 times).
   - **`Stage C` AI Stills (`gpt-image-2.5-flare`):** **`~$1.92`** (`resolveSceneQualities` upgrades up to **`12`** stills per long run via `MAX_HERO_STILLS_LONG = 12` to `'medium'` at `$0.050` instead of `$0.013` `'low'`, and `stillsCacheDir(runId)` forbids cross-run reuse).
   - **`Stage C` ElevenLabs Narration (`eleven_multilingual_v2` + `scribe_v2`):** **`~$1.52`** TTS (`$0.18/1k` Creator credit-eq vs `$0.09/1k` `eleven_flash_v2_5` or `$0.015/min` `gpt-4o-mini-tts`) **plus** redundant `scribe_v2` transcription just to re-derive timestamps for script text we already supplied.
   - **`Stage C` `Veo` + Critic Repairs:** **`~$1.20`** (`veo-lite`) + **`~$0.26`/Critic pass** when preventable layout/corner glitches trigger full clip regeneration or extra post-render review loops.
2. Notice: **`script-generation`, `script-review`, and `story-architect`** together account for only **`~$0.07–$0.54`** (`< 8%` of total cost) while directly driving hook quality and watch time — per `AGENT_FLEET_DESIGN.md`, **do NOT degrade script writer model tier or strip story reasoning**.

### Acceptance Criteria

- [ ] **1. Native Timestamped ElevenLabs TTS (Zero-Cost Word Alignment + TTS Tier Option):**
  - Update `synthesizeElevenLabsSpeech` (`studio/src/media/elevenlabs-client.ts` & `studio/src/media/types.ts`) to use `POST /v1/text-to-speech/{voiceId}/with-timestamps?output_format=mp3_44100_128` cleanly (parsing base64 `audio_base64` + character-level `alignment` / `normalized_alignment` arrays into `TranscriptSegment[]` word timestamps and `audioDurationMs`).
  - Wire `path-b-explainer.ts` and `scripts/benchmark-explainer.ts` so valid non-empty native TTS word timestamps bypass `transcribeAudio` (`scribe_v2`) (`costUsd = $0.00` for alignment), keeping `transcribeAudio` solely as automatic fallback if native timestamps are missing/unaligned or during audio-only repair verification.
  - Add clean config/channel/CLI selection for `ttsModelTier` (`'flash'` -> `eleven_flash_v2_5` at `$0.09/1k` Creator credit-eq vs `'multilingual'` -> `eleven_multilingual_v2` at `$0.18/1k`), while preserving clean OpenAI `gpt-4o-mini-tts` (`$0.015/min`) channel routing.
  - Update `studio/src/api/routers/options.ts` and `app/` voice picker (`ChannelProfileAudioSchema` + `VoiceSheet` / `profile.tsx` / `new-brief.tsx`): when `ELEVENLABS_API_KEY` is configured on the server, expose `ELEVENLABS_VOICE_CATALOG` entries (`el-brian`, `el-george`, `el-daniel`, `el-chris`, `el-alice`, `el-rachel`) alongside mapped backward-compatible voice keys, plus an optional `ttsModelTier` selector (`Balanced / Flash` vs `Studio / Multilingual`) synced with `cost-estimate.ts`.

- [ ] **2. `VisualDirector` Batch Consolidation & Effort Tuning:**
  - Raise `MAX_WORDS_PER_VISUAL_BATCH` in `studio/src/agents/visual-director/index.ts` from `195` to `480` words (so standard `350–450`-word chapters fit in **`1` batch per chapter = `~4` calls** instead of `9`), keeping automatic batch-halving retry cleanly intact if a single call hits `LLMCutOffError`.
  - Tune `LLM_REGISTRY['visual-director'].reasoning` in `studio/src/llm/registry.ts` from `{ effort: 'medium' }` to `{ effort: 'low' }` (verified in `llm/models.ts` for adaptive reasoning; leave `script-generation`, `script-review`, and `story-architect` reasoning untouched).
  - Verify `VisualDirector` maintains `>= 35%` `motion-diagram` density, valid `ContinuityBible` continuity across chapters, `detailLoupe` strictly on `motion-diagram`, and `max` beat duration rules.

- [ ] **3. Still Quality Cap Tightening & Cross-Run Shared Content Cache:**
  - Reduce `MAX_HERO_STILLS_LONG` in `studio/src/ai-visuals/sizes.ts` from `12` to `3` (strictly reserving `$0.050` `'medium'` stills for `beat 0:0` hook + up to `2` top `reveal` anchors; routine `isContinuityAnchor` and `isChapterStart` stills render at `$0.013` `'low'`).
  - Extend `studio/src/ai-visuals/cache.ts` and `AssetRouter` to support a shared channel/workspace still cache (`sharedStillsCacheDir(channelId?)` alongside per-run cache, bypassed whenever a beat carries an explicit `repairNonce` or `--no-shared-cache`), deduplicating recurring series frames across retries and episodes at `$0.00`.

- [ ] **4. `Veo` Keyframe-First Guard & `$0.00` Remotion Corner-Crop Patching in `RepairController`:**
  - Set default `600s` `veo-lite` budget ceiling cleanly to `<= 32s` (`<= $0.96` base video spend, `DEFAULT_GENERATIVE_VIDEO_FRACTION` / `maxGenerativeVideoSeconds` aligned in `AssetRouter` & `VisualDirector`).
  - Ensure `AssetRouter` resolves/validates the `$0.013` `i2v` start keyframe cleanly *before* dispatching `Veo` (skipping `Veo` and falling back to the still cleanly if budget/frame sanity checks reject the keyframe).
  - In `studio/src/agents/repair-controller/index.ts` and `studio/src/remotion/` (`types.ts` / `SceneLayer.tsx`), support a deterministic `$0.00` localized corner-crop/zoom recovery (`videoCropOverride` / `1.08×` punch-in covering outer edge watermarks or corner hallucinated text) when `MultimodalCritic` flags a corner/edge text defect on an otherwise passing `generative-video` clip, avoiding `$0.12–$0.24` full clip re-generation.

- [ ] **5. Pre-Critic Deterministic Hygiene Gate & Estimator Recalibration:**
  - Run deterministic `render-qa.ts` (`MotionDiagram` / `EditorialCard` collision + bounds checks) and audio duration sanity checks *before* uploading a `600s` MP4 to `Gemini 3.8 Flash`, applying `$0.00` deterministic clamps pre-upload so preventable layout bugs never waste a `~$0.26` Critic pass.
  - Recalibrate `studio/src/long-form/cost-estimate.ts` (keeping `cost-estimate.test.ts` exact) so `New Brief` estimates mirror the post-`P4-T4` run ledger.

- [ ] **6. Cost-Efficiency Proof (`$0.00` Suite First, Then Live `B3` `600s` Run):**
  - Pass all static, Vitest, Chromium `render-qa`, and `--stub` `600s` checks at **`$0.00`** *before* triggering any paid API call.
  - Execute **1 single live `B3` (`600s`)** run (*How the Panama Canal Locks Actually Work*) cleanly and record exact before/after itemized spend (`Stage A`, `Stage B`, `Stage C`, TTS, Scribe `$0.00`, Stills, Veo, Critic, Repairs) in `docs/execution/path-b/reports/phase4-task4.md`.
  - Confirm `0` channel-specific literals added to `studio/src/` or `app/` (`STATUS` rule 4).

---

## Schema Impact

**No Postgres migrations required.**  
All changes operate inside `studio/src/` runtime modules, `ProductionBible` / `RemotionScene` in-memory/JSON props (optional `videoCropScale` / `cornerCrop` field on Remotion scene input), and `ChannelProfileData` JSON options if `ttsModelTier` is surfaced optionally.

---

## Business Logic / State Transition

### What this task implements
Compresses Path B `600s` production spend from `~$7.36–$8.59` down to **`<= $4.20`** (or lower on `eleven_flash_v2_5` / `gpt-4o-mini-tts`) while preserving hook strength, word-level lip-accurate captioning, `MotionDiagram` visual richness, and `MultimodalCritic` quality standards.

### Preconditions
- `P4-T1B` (`PR #232`), `P4-T2` (`PR #233`), and `P4-T3` merged cleanly on `main`.
- Valid Anthropic, OpenAI, Google Gemini, `fal.ai`, and ElevenLabs credentials in `studio/.env.local` for the single `B3` verification gate at the end.

### Postconditions
- Clean runs on ElevenLabs generate `audioBuffer` + `wordTimestamps` in **1 API call per chapter** (`$0.00` Scribe STT).
- `VisualDirector` runs `~4` chapter batches at `{ effort: 'low' }` instead of `~9` batches at `'medium'`.
- `B1`–`B3` at `600s` reaches **`3/3` Critic PASS** under the optimized cost envelope, unblocking **`P4-T5` (Legacy Path A Backend Decommission)**.

### Failure Modes & Handling
- **ElevenLabs `/with-timestamps` alignment missing punctuation, hyphenated numbers, or empty alignment:** `elevenlabsWordAlignmentToSegments` validates coverage against spoken word count via `validateAndNormalizeWordTimestamps`; on mismatch or missing field, seamlessly falls back to `transcribeAudio` (`scribe_v2`) rather than producing drifted captions.
- **`VisualDirector` hits `maxOutputTokens` on a `480`-word chapter batch (`LLMCutOffError`):** Automatically splits that chapter back in half (`240` words) and retries only that chapter cleanly rather than failing Stage B.
- **Cross-run shared still cache serves an outdated bad frame:** Any beat flagged for surgical repair receives a fresh `repairNonce` (and repairs bypass shared cache reads before overwriting on clean pass); `--no-shared-cache` flag forces isolated per-run generation for clean benchmarking.

---

## Implementation

### R0. Pre-Edit Baseline Audit (`$0.00`)
Record a **Confirmed / Discrepancy / Unknown** table in `docs/execution/path-b/reports/phase4-task4.md` verifying exact current pricing constants, `MAX_WORDS_PER_VISUAL_BATCH`, `MAX_HERO_STILLS_LONG`, ElevenLabs client endpoints, and `B2` baseline line items.

### Files to Modify
- `studio/src/media/elevenlabs-client.ts`, `studio/src/media/client.ts`, `studio/src/media/types.ts`, `studio/src/media/registry.ts` — Implement `/text-to-speech/:voiceId/with-timestamps`, character-to-word timestamp converter + unit tests, `ttsModelTier` support (`eleven_flash_v2_5` vs `eleven_multilingual_v2`).
- `studio/src/api/routers/options.ts`, `studio/src/channel-profile/schema.ts` & `resolve.ts`, `app/` (`lib/pipeline-options.ts`, `profile.tsx` / `new-brief.tsx`) — Expose ElevenLabs voice labels (`ELEVENLABS_VOICE_CATALOG`) + optional `ttsModelTier` selector in UI while keeping legacy mapped voice keys valid.
- `studio/src/run-pipeline/path-b-explainer.ts` & `studio/scripts/benchmark-explainer.ts` — Reuse native TTS `wordTimestamps` cleanly when valid (skipping `scribe_v2`), expose `--tts-tier` / `--no-shared-cache` flags, and run pre-Critic `render-qa` clamp checks.
- `studio/src/agents/visual-director/index.ts` & `studio/src/llm/registry.ts` — Increase `MAX_WORDS_PER_VISUAL_BATCH` to `480` (with cutoff auto-split fallback) and set `visual-director` reasoning effort to `'low'`.
- `studio/src/ai-visuals/sizes.ts`, `studio/src/ai-visuals/cache.ts`, `studio/src/agents/asset-router/index.ts` — Set `MAX_HERO_STILLS_LONG = 3`, wire shared still cache (`repairNonce` bypass), tighten `Veo` `600s` cap (`<= 32s`), and enforce keyframe readiness before `Veo`.
- `studio/src/agents/repair-controller/index.ts`, `studio/src/remotion/types.ts`, `studio/src/remotion/SceneLayer.tsx` — Add `$0.00` localized `Veo` corner/edge crop punch-in repair branch before re-generating video clips.
- `studio/src/long-form/cost-estimate.ts` & `cost-estimate.test.ts` — Recalibrate projected per-episode USD formulas to reflect the optimized pipeline.

### Non-Goals
- Do **not** downgrade `script-generation`, `script-review`, or `story-architect` off `claude-sonnet-5-5` (keep creative story quality at full strength).
- Do **not** introduce C++ renderers, external headless agents, or flaky unverified video API queues (`kie.ai` without SLA) into the headless production path.
- Do **not** delete legacy Path A files in this task — that happens cleanly after `B3` passes in **`P4-T5`**.

---

## Testing

### Test Commands (`$0.00` Zero-Spend Suite — Must Pass First)
```bash
cd studio
npx prisma generate
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit --strict --target es2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --skipLibCheck scripts/benchmark-explainer.ts
npx vitest run src/media/ src/llm/ src/ai-visuals/ src/ai-video/ src/agents/visual-director/ src/agents/asset-router/ src/agents/repair-controller/ src/long-form/ src/remotion/
npx tsx scripts/benchmark-explainer.ts --brief B3 --seconds 600 --stub --renderer remotion
```

### Live Benchmark Gate (`1` Run After `$0.00` Pass)
```bash
# Single full 600s B3 proof verifying quality + <= $4.50 clean-path total cost
npx tsx scripts/benchmark-explainer.ts --brief B3 --seconds 600 --renderer remotion --max-usd 5.50
```

### Expected Results
- Unit tests verify ElevenLabs character-alignment conversion handles multi-word sentences, punctuation, hyphenated numbers, pauses, and graceful `scribe_v2` fallback when alignment is absent.
- Live **`B3` (`600s`)** run achieves **`$0.00` Scribe STT cost**, `Stage B <= $1.25`, `total clean-path cost <= $4.50` (**>= 40% reduction** vs `$7.36` baseline), **`8/8` deterministic checks PASS**, and **`MultimodalCritic` pass** — completing `3/3` (`B1`–`B3`) at `600s`.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P4-T1B`, `P4-T2`, `P4-T3`.
- **Deliverables:** Timestamped ElevenLabs TTS (zero duplicate STT), consolidated `VisualDirector` batching + effort tuning, tightened still/video tiers + cross-run cache, `$0.00` corner-crop video repair, updated cost estimator, and live **`B3` (`600s`) PASS** report (`docs/execution/path-b/reports/phase4-task4.md`).
- **Unblocks:** **`P4-T5` (Legacy Path A Backend Decommission & Clean Schema Normalization)** and scaling 7AI across multiple live YouTube channels economically.

---

## Revision Log
- **r2 (2026-12-23):** Added `options.list` ElevenLabs voice catalog + `ttsModelTier` UI exposure so creators can pick ElevenLabs voices and cheaper Flash TTS from `app/` as well as CLI.
- **r1 (2026-12-23):** First issue. Positioned strictly after `P4-T3` and directly before `B3` (`600s`) live benchmark verification; incorporates verified findings from `B1`/`B2` baselines and post-inspection analysis of keyframe-first video gating & `$0.00` localized clip patching.
