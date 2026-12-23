# Path B Phase 4 Task 4 Report — Pipeline Cost Optimization & Pre-Generation Spend Efficiency

**Date**: 2026-12-23
**Status**: `$0.00` phase complete — live B3 600s run awaiting founder approval
**Branch / worktree / PR**: `PATH_B_P4_T4_BE` / `D:\Study Material\7AI-PATH_B_P4_T4_BE` / PR: not yet opened
**Base**: `origin/main` @ `638291a` (PR `#234` P4-T3 merged)
**Task doc**: `docs/execution/path-b/tasks/phase4-task4-pipeline-cost-optimization.md` **r2**, committed alone in `26c971f` (`PATH_B_P4_T4_BE_DOC: add task doc r2`). It was not on `main`. Note: the hand-off prompt said `r1`. The architect's source copy in `D:\Study Material\7AI\docs\...` is `r2` (adds the `options.list` ElevenLabs voice catalog and `ttsModelTier` UI exposure), so r2 is what was synced (Hard rule 5).

---

## 1. R0 Pre-Edit Inspection (`$0.00`, before any code edit)

| # | Area / claim in task doc | Status | Verified observation (file:line on `638291a`) |
|---|---|---|---|
| 1 | `synthesizeElevenLabsSpeech` uses plain `/text-to-speech/{voiceId}` | **Confirmed** | `media/elevenlabs-client.ts:238` posts to `/text-to-speech/{id}?output_format=mp3_44100_128` with `Accept: audio/mpeg`. No alignment is returned, so every chunk is re-transcribed. |
| 2 | `validateAndNormalizeWordTimestamps` exists and can validate converted words | **Confirmed** | `elevenlabs-client.ts:151-192`. It is monotonic, clamps to duration and throws on inverted/non-finite values. It does **not** check coverage against the spoken word count, so that check is new work. |
| 3 | `ELEVENLABS_TTS_FLASH_MODEL = 'eleven_flash_v2_5'` and `TTS_PRICING` exist | **Confirmed** | `media/registry.ts:13` and `:282-291` (`$0.18/1k` multilingual, `$0.09/1k` flash, credit-equivalent). The flash model is **never routed**: `resolveMediaPurpose('tts', …, 'elevenlabs')` always returns `ELEVENLABS_TTS_MODEL` (`registry.ts:168-170`). |
| 4 | Scribe is used only to re-derive timestamps for text we already supplied | **Confirmed, with discrepancy** | `agents/video-generation/long-narration.ts:786-793`: `transcribe()` runs per chunk on the **post-processed** chunk. `synthesizeSegmentAudioChunk` (`:409-412`) runs `normalizeSpeechAudio(..., { trimSilence: true })`. The `silenceremove` filter (`:272-280`) trims leading/trailing silence **and** shortens every internal pause `> 0.55 s` to `0.35 s` (`stop_periods=-1`). **Discrepancy:** native ElevenLabs alignment describes the *raw* TTS audio, so it cannot be reused unchanged. It must be remapped through the same silence edits and then validated against the measured post-trim duration. Otherwise captions drift by up to ~0.2 s per clamped pause. |
| 5 | `path-b-explainer.ts` and `benchmark-explainer.ts` call STT themselves | **Discrepancy** | Neither calls `transcribeAudio` directly. All three narration callers (`path-b-explainer.ts:1718`, `benchmark-explainer.ts:2999`, `repair-controller/index.ts:747`) go through `narrateChapters`, which owns TTS→STT per chunk. The bypass therefore belongs in `narrateChapters`, and the callers only gain a `ttsModel` / tier input. |
| 6 | `trimSilence: true` in `narrateChapters` | **Confirmed** | `long-narration.ts:764`. |
| 7 | `MAX_WORDS_PER_VISUAL_BATCH = 195`, `splitChapterTextForVisualBatch` | **Confirmed** | `agents/visual-director/index.ts:66-112`. A chapter of `<= maxWords + 15` words stays single-batch. |
| 8 | "keeping automatic batch-halving retry intact" on `LLMCutOffError` | **Discrepancy** | No halving retry exists. `index.ts:977-983` records the cut-off response for the ledger and **re-throws**, which fails Stage B (the B1 `2026-12-21_19-14-06` failure mode). The halving fallback is new work. |
| 9 | `LLM_REGISTRY['visual-director'].reasoning = { effort: 'medium' }` | **Confirmed** | `llm/registry.ts:240-247` (`maxOutputTokens: 32_000`, `cacheSystem: true`). |
| 10 | `'low'` effort supported on `claude-sonnet-5-5` | **Confirmed** | `llm/types.ts:48` `ReasoningEffort = 'low' \| 'medium' \| 'high'`. `llm/client.ts:154-158,319-321` sends adaptive thinking plus `output_config: { effort }`. `models.ts:59` sets `claude-sonnet-5-5` to `adaptive-between-tools`. `script-generation`, `script-review` and `story-architect` stay `"adaptive"` (`registry.ts:54-70, 222-228`). |
| 11 | `plan-cache/` checkpointing | **Confirmed** | `index.ts:848-870`. The key includes `maxWordsPerVisualBatch` and `reasoning`, so changing either invalidates old cache entries (correct: the plan shape changes). |
| 12 | `DEFAULT_GENERATIVE_VIDEO_FRACTION` / Veo `600s` cap `<= 32s` | **Confirmed (already met), plus duplicate owner** | `0.05` in `visual-director/schema.ts:6` and, separately, in `run-pipeline/cost-estimate.ts:37`. `round(600 × 0.05) = 30 s <= 32 s` (`$0.90` veo-lite at `$0.03/s`). The task doc's "`DEFAULT_GENERATIVE_VIDEO_FRACTION` aligned in AssetRouter & VisualDirector" is already true (`asset-router/index.ts:53,269-271`, `repair-controller/index.ts:30,853-855`). Same-cause sweep: the estimator holds a second copy of the value. |
| 13 | `MAX_HERO_STILLS_LONG = 12`, `resolveSceneQualities` | **Confirmed, with discrepancy** | `ai-visuals/sizes.ts:17,33-67`. AssetRouter (`asset-router/index.ts:503-511`) marks **every beat with `continuityRefs`** as `isContinuityAnchor` (score 3, same as `emphasis`). It never passes `editorialRole`, so the `reveal`/`clue` tier (score 4) is unreachable from Path B. With a cap of 3 that alone would hand hero slots to routine continuity beats. The task requires hook plus up to 2 reveal anchors, so AssetRouter's reasons must change as well as the cap. |
| 14 | `stillsCacheDir(runId)` forbids cross-run reuse | **Confirmed** | `ai-visuals/cache.ts:8-16`. The key is `(model, size, quality, prompt, referenceImageSha256?, repairNonce?)` (`:24-38`) and the lookup is in `ai-visuals/client.ts:292-319`. Shared reuse is safe at that same lookup point. Continuity edits key on the reference image's bytes, so a copied anchor gives identical keys. |
| 15 | AssetRouter Veo keyframe-first `i2v` ordering | **Confirmed, with discrepancy** | Stills, including `i2v-keyframe` prompts, are generated in step 4 (`asset-router/index.ts:464-567`) before Veo dispatch in step 5 (`:569-750`). **Discrepancy:** if an `image-to-video` beat's keyframe is missing (moderation skip, budget), `mode` silently falls back to **text-to-video** (`:621-623`) and still pays for Veo with no style anchor. There is also no sanity check (empty/unreadable file) on the keyframe. |
| 16 | `RepairController` regenerates clips for corner/edge text defects | **Confirmed** | `repair-controller/index.ts:1090-1133`. Any `video_clip` defect on a `generative-video` beat either regenerates the clip (`$0.12` per 4 s veo-lite) or downgrades it to a still. There is no `$0.00` localized branch. B2 `0:19` (lower-right `'Beatting' / 'Editiel Card'` pseudo-text) took a regen and then a downgrade. |
| 17 | Remotion `SceneLayer.tsx` path | **Discrepancy (path)** | The file is `studio/src/remotion/components/SceneLayer.tsx`, not `remotion/SceneLayer.tsx`. Video clips render as `<OffthreadVideo style={{objectFit:'cover'}}>` (`:98-113`) with no crop or scale hook. `ExplainerSceneInput` (`remotion/types.ts:64-97`) has no crop field. |
| 18 | `render-qa.ts` collision/bounds checks available for a pre-upload gate | **To build on** | `remotion/render-qa.ts` (581 lines) is the Chromium layout QA. Inspected while implementing (see §2.5). |
| 19 | `MultimodalCritic` 240 s chunking / `~$0.26` per pass | **Confirmed** | `multimodal-critic.ts:51-52`. P4-T1B receipts were `$0.2421`, `$0.2056`, `$0.2571`, `$0.2703`, `$0.2636` and `$0.2581` per pass. |
| 20 | `cost-estimate.ts` path | **Discrepancy (path)** | The file is `studio/src/run-pipeline/cost-estimate.ts` (and `.test.ts`), not `studio/src/long-form/`. The Path B branch (`:105-195`) prices TTS at `ELEVENLABS_TTS_MODEL` only, **always** adds Scribe, prices `visual-director` as one call (`explainerScriptTokens + 2_500` in), and uses `MAX_HERO_STILLS_LONG` for the hero fraction. |
| 21 | `options.list` exposes ElevenLabs voices | **Discrepancy** | `api/routers/options.ts:32-44` lists only the OpenAI catalog (`TTS_VOICE_KEYS`, `provider: 'openai'`). `ChannelProfileAudioSchema.defaultVoice` (`channel-profile/schema.ts:63`) and `runs.create` / `runs.revise` `voice` (`runs.ts:970,2095`) are `z.enum(TTS_VOICE_KEYS)`, so an `el-*` id is rejected at the API even though `assertSupportedVoice` and `resolveElevenLabsVoiceId` accept it. |
| 22 | B1/B2 `600s` baseline line items | **Confirmed** | From `reports/phase4-task1b.md`. B1 clean path: `$0.4731 + $0.0650 + $2.2822 + $5.7665 = $8.5868` (Stage C TTS `$1.5026`, Scribe `$0.0312`, stills `$1.6039`, Veo `$1.92`, Critic `$0.7048` over 3 passes). B2: Stage B `$2.1921`, Stage C TTS `$1.5163`, Scribe `$0.0318`, stills `$1.9206`, Veo `$1.20`, Critic `$0.5018`. |
| 23 | Scribe share of the bill | **Confirmed — small** | Scribe is `~$0.03` per `600s` episode (`$0.22/hr`). Removing it is correct (one call per chunk instead of two, plus latency), but almost all of the TTS line (`~$1.50`) is the TTS model rate itself. The large audio saving comes only from the `flash` tier (`-50%`), which is opt-in. |
| U1 | ElevenLabs `/with-timestamps` response shape | **Unknown → resolved from vendor docs at implementation time** | Documented fields are `audio_base64`, `alignment {characters[], character_start_times_seconds[], character_end_times_seconds[]}` and `normalized_alignment` (same shape). The parser treats every field as optional and falls back to Scribe on anything missing or malformed. It is verified on the live B3 run only (no paid call during the `$0.00` phase). |
| U2 | Whether `effort: 'low'` keeps beat density and motion-diagram share | **Unknown until live Stage B** | It cannot be proven at `$0.00`. Stub and unit tests prove batching, halving and JSON paths only. |

---

## 2. Changes Implemented (`$0.00`)

### 2.1 AC1 — Native ElevenLabs timestamps, Scribe as fallback only, `ttsModelTier`
- `media/elevenlabs-client.ts`: `synthesizeElevenLabsSpeech` now POSTs `/text-to-speech/{voiceId}/with-timestamps?output_format=mp3_44100_128` (JSON). It decodes `audio_base64`, probes the duration, and converts `alignment` (falling back to `normalized_alignment`) with `elevenlabsAlignmentToWordSegments`. The converter splits on whitespace, keeps punctuation attached, drops tokens with no letter or digit, and returns `null` on malformed arrays. `validateNativeWordAlignment` then checks it: spoken-word coverage must be 0.98–1.02, the last word must end ≤ duration + 250 ms, and the timings must pass the existing `validateAndNormalizeWordTimestamps`. Timings are returned only when valid. Anything else leaves `wordTimestamps` undefined, and Scribe runs for that chunk.
- `agents/video-generation/native-alignment-remap.ts` (new): handles the R0 #4 discrepancy. The raw-audio alignment is remapped through the chunk's own `silenceremove` edits. Silences come from ffmpeg `silencedetect` at the same threshold. Edge silences are removed whole. The kept length of each long internal pause is **calibrated per chunk** from the measured raw vs trimmed durations. On this ffmpeg build the filter keeps ~`stop_duration + stop_silence` (≈0.9 s), not the nominal 0.35 s; the real-ffmpeg test caught that. The result must lie within plausibility bounds, and the predicted duration must match the measured trimmed duration within 0.15 s. If not, the chunk falls back to Scribe.
- `long-narration.ts`: `narrateChapters({ ttsModelTier, preferNativeAlignment = true })`. A chunk with valid native words skips `transcribe()` ($0). The words are persisted in the chunk `.tts.json`, so cached chunks stay $0 on replay. Returns `nativeAlignedChunks` / `sttAlignedChunks`. The repair controller's audio repair passes `preferNativeAlignment: false` (repair re-verifies wording by STT, on purpose).
- `ttsModelTier` (`'multilingual'` → `eleven_multilingual_v2` $0.18/1k, `'flash'` → `eleven_flash_v2_5` $0.09/1k) flows through:
  - `ChannelProfileAudioSchema.ttsModelTier` → `resolveChannelConfig().audioTtsModelTier`
  - `CreationOptions.ttsModelTier` / `runs.create` input
  - `path-b-explainer.ts` (narration and repair loop)
  - `benchmark-explainer.ts --tts-tier`
  - `resolveMediaPurpose(..., ttsModelTier)`

  OpenAI `gpt-4o-mini-tts` routing is unchanged.
- Voices: `SELECTABLE_VOICE_KEYS = TTS_VOICE_KEYS + el-*`. The profile `defaultVoice`, `runs.create` and `runs.updateSettings` accept `el-brian/george/daniel/chris/alice/rachel`. `openAiVoiceForElevenLabsPreset` keeps an `el-*` channel working when the run falls back to OpenAI.
- `options.list`: lists the 6 ElevenLabs voices (`provider: 'elevenlabs'`) **only when `ELEVENLABS_API_KEY` is set**, plus `ttsModelTiers` with live model ids and per-1k prices.
- App:
  - `lib/pipeline-options.ts`: `useOptionLists().ttsModelTiers`, with an offline fallback.
  - `lib/profile-form.ts`: `audio.ttsModelTier` round-trips.
  - Channel settings: a "Narration quality (ElevenLabs)" select in the Visual style card.
  - New Brief: a "Narration quality" row for Video only. It is part of the estimate key, so the estimate re-prices immediately, and it is sent as `ttsModelTier` on create.
  - The voice pickers already read `options.list`, so the `el-*` voices appear with no picker change. They have no preview samples (`previews: null` → the existing "no sample" state).

### 2.2 AC2 — Visual Director batching, cut-off halving, low effort
- `MAX_WORDS_PER_VISUAL_BATCH` 195 → **480**. The single owner is now `visual-director/schema.ts`, re-exported from `index.ts` and shared with the cost estimator. A 350–450-word `600s` chapter is one chapter-coherent call, so ~4 calls per episode instead of ~9.
- New `LLMCutOffError` halving retry (R0 #8). The failing part, and only that part, is split at the sentence boundary nearest its middle (`halveVisualBatchOnCutoff`, minimum 60 words) and both halves are retried. A part that is still cut off at the minimum re-throws as before.
- `llm/registry.ts` `visual-director.reasoning.effort` `medium` → **`low`**. Script, review and story purposes stay `adaptive`. The plan-cache key includes batch size and effort, so stale plans are not reused.

### 2.3 AC3 — Hero stills cap and shared cross-run still cache
- `MAX_HERO_STILLS_LONG` 12 → **3**.
- AssetRouter hero reasons (R0 #13) are now `{ isHook: first beat, editorialRole: 'reveal' for pacingIntent 'reveal-hold' or purpose 'reveal' }`. Routine `continuityRefs` beats no longer compete for hero slots.
- `ai-visuals/cache.ts` `sharedStillsCacheDir(channelId)` (`DATA_DIR/ai-visuals-shared-cache/<channel>`), with `adoptSharedStill` / `publishSharedStill`:
  - `generateStills` checks the per-run cache, then the shared cache (copied in at $0), then pays and publishes.
  - The key is the existing `(model, size, quality, prompt, referenceImageSha256)`.
  - A `repairNonce` neither reads nor publishes, so a repair is always fresh.
  - Wired in `path-b-explainer.ts` (per channel) and the benchmark (default on; `--no-shared-cache`; off in `--stub`).

### 2.4 AC4 — Veo cap, keyframe guard, `$0.00` corner-crop
- Veo `600s` cap: `round(600 × 0.05) = 30 s ≤ 32 s` (already met, R0 #12). `DEFAULT_GENERATIVE_VIDEO_FRACTION` now has one owner (`visual-director/schema.ts`). `cost-estimate.ts` re-exports it instead of holding a second copy.
- Keyframe guard (R0 #15): before Veo dispatch, an `image-to-video` beat whose keyframe is missing or fails `isUsableKeyframe` (PNG/JPEG/WEBP magic bytes, ≥ 2 KiB) is **downgraded to its still** with `i2v_keyframe_unavailable` / `i2v_keyframe_failed_sanity_check`. It no longer silently pays for an unanchored text-to-video clip.
- Corner-crop:
  - `VisualPlanBeat.videoCropOverride { scale 1–1.25, anchorX, anchorY, reason? }` is also on the Remotion `ExplainerSceneInput`. `SceneLayer.tsx` applies `transform: scale(s)` about that origin to the `OffthreadVideo`; the scene `AbsoluteFill` already clips the overflow. Both scene builders (`path-b-explainer.ts`, `benchmark-explainer.ts`) pass it for `video-clip` / `stock-clip` scenes.
  - `repair-controller` `planVideoCornerCrop` applies when **every** defect on a `generative-video` beat is a text artifact (watermark, glyphs, lettering, …) at a corner or edge, is not centre/foreground/throughout, and has no pacing/style/physics/motion/continuity/mismatch category. It sets a **1.08×** punch-in anchored opposite the flagged corner (≈7% of the frame leaves on that side). It escalates once to **1.15×**, then hands over to the existing paid regen path.
  - The crop is a touched-only beat: no media dispatch, no nonce, so the round's media cost is $0. Any later regen or downgrade clears the crop.

### 2.5 AC5 — Pre-Critic deterministic hygiene and cost recalibration
- `agents/video-intelligence/pre-critic-hygiene.ts` (new): `auditPreCriticLayoutHygiene` runs inside `runMultimodalDeterministicGate`, i.e. before the 720p proxy is uploaded to Gemini. It re-runs the same pure validators over what was actually routed to render:
  - `validateMotionDiagramWithFallback` (a diagram that fails even its fallback would render as an empty frame)
  - `validateCardLayout`
  - a still/clip/over-still card with no file on disk

  Each finding is a beat-addressed blocking defect (`card` / `still` / `video_clip`), so the repair loop handles it before the next paid review.
- A second $0 check, `narration_duration_sanity`, blocks a render that ends before its narration.
- `render-qa.ts` was **not** used: it is the Chromium visual QA, only exercised by tests, and too slow for a per-run gate.
- `run-pipeline/cost-estimate.ts` Path B branch:
  - narration is priced at the resolved tier
  - transcription is **$0** with native alignment (`nativeAlignment: false` prices the Scribe fallback)
  - Visual Director is priced as `ceil(words / 480)` calls, each carrying the prompt
  - the hero fraction comes from the new cap

  `runs.create` and `runs.estimateCost` (New Brief) pass the run/profile tier. The rounding-edge expectation in `cost-estimate.test.ts` now compares against the same 4-dp rounding the breakdown reports.

  Recalibrated `600s` explainer estimate (excluding repair rounds):

  | Tier | Estimate | Narration | Stills (53) | Veo 30 s | LLM | Packaging |
  |---|---|---|---|---|---|---|
  | multilingual | **$3.9023** | $1.5660 | $0.8405 | $0.90 | $0.3717 | $0.1921 |
  | flash | **$3.1193** | $0.7830 | $0.8405 | $0.90 | $0.3717 | $0.1921 |

## 3. Same-Cause Sweep
- **Narration callers:** `path-b-explainer.ts`, `benchmark-explainer.ts` (fresh + `--repair-existing` replay) and `repair-controller` audio repair all go through `narrateChapters`. All three now carry the tier. Repair deliberately keeps STT.
- **Voice enums:** `channel-profile/schema.ts`, `runs.create` and `runs.updateSettings` moved to `SELECTABLE_VOICE_KEYS`. The app's static `VOICES` fallback stays OpenAI-only; the live list comes from `options.list`.
- **`DEFAULT_GENERATIVE_VIDEO_FRACTION`:** one owner (`visual-director/schema.ts`). Its users are AssetRouter, VisualDirector, RepairController and the cost estimator.
- **`MAX_WORDS_PER_VISUAL_BATCH`:** one owner (`visual-director/schema.ts`), shared by the VD and the estimator.
- **Hero tiers:** both AssetRouter `generateStills` calls (main and fallback) use the same reasons and shared-cache options.
- **Remotion scene builders:** both pass `videoCropOverride`. The benchmark's local `PathBBeat` type gained the field.
- **Not changed, flagged:** `path-b-explainer.ts`'s repair-loop config does not pass `ttsProvider` / `transcriptionProvider` (pre-existing), so a production audio repair defaults to OpenAI TTS. This is out of P4-T4's cost scope; the benchmark passes them.
- **Channel-literal scan** (`NIYT|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK`) over all added lines in `studio/` + `app/`: **0**.

## 4. `$0.00` Verification

| Check | Result |
|---|---|
| `npx prisma generate` | OK |
| `npm run typecheck` (studio) | 0 errors |
| `npm run lint` (studio) | 0 problems |
| `npm run build` (studio) | OK |
| `npx tsc --noEmit --target ES2022 --module CommonJS --moduleResolution node --esModuleInterop --resolveJsonModule --strict --skipLibCheck --jsx react-jsx scripts/benchmark-explainer.ts` | 0 errors |
| `npx vitest run src/llm/ src/ai-visuals/ src/ai-video/ src/agents/visual-director/ src/agents/asset-router/ src/agents/repair-controller/ src/long-form/ src/remotion/ src/agents/video-intelligence/ src/run-pipeline/ src/api/routers/ src/media/ --no-file-parallelism` | **128 files / 1,246 passed**, 64 skipped, 0 failed |
| `npx vitest run src/channel-profile/ src/agents/video-generation/ --no-file-parallelism` | **32 files / 287 passed**, 0 failed |
| App: `tsc --noEmit` | 0 errors |
| App: `npx eslint .` | 0 errors (2 pre-existing warnings in untouched `lib/gate2-packaging.ts`). `expo lint` itself fails to glob a path containing a space (tooling, not code). |
| App: `cd studio; npx vitest run --root ../app` | **42 files / 297 passed** (+ the new tier tests) |
| `benchmark-explainer.ts --brief B1 --seconds 180 --stub --renderer remotion` | `DONE totalCostUsd=$0.0000`, `verdict=stub_pass`, MP4 written. Stub media is OpenAI-shaped, so `0 native / 3 STT` chunks is expected. |
| `benchmark-explainer.ts --brief B3 --seconds 600 --stub --renderer remotion` (also at `180`) | **Pre-existing stub-fixture failure, not P4-T4.** The deterministic stub script slices the B3 brief mid-number (`"…failed in 18 Topic …"`). `runDeterministicScriptAudit` (untouched) then blocks with `SR-1: unmatched number "18"`, the stub review becomes `needs_attention`, and `plan` refuses the rejected script. This branch does not touch the script/audit paths. A live run uses the real writer, so this does not affect the live B3 run. |

Note on parallel runs: a single fully parallel vitest run across all 14 directories at once timed out 19 Chromium/ffmpeg-heavy tests (5 s / 120 s limits) on this machine. Every one of them passes when files run serially (rows above). The one real failure that run surfaced was `resolve.test.ts` expecting the old config shape, fixed by adding `audioTtsModelTier: null`.

New tests:
- `media/native-alignment.test.ts` (alignment conversion, coverage, fallbacks, tier routing)
- `video-generation/native-alignment-remap.test.ts` (pure edits, real-ffmpeg trim, `narrateChapters` native skip / fallback)
- visual-director batching and cut-off halving
- asset-router hero tiers, keyframe guard and shared-cache passthrough
- ai-visuals shared cache (cross-run reuse at $0; a repair nonce bypasses it)
- repair-controller corner-crop plan / escalation / refusals, plus an end-to-end $0 crop round
- `pre-critic-hygiene.test.ts`
- cost-estimate tier and native-alignment pricing
- `options.voices.test.ts` ElevenLabs voices and tiers
- app `profile-form` / `new-brief-options` tier wiring

## 5. Live `B3` (`600s`) Run — **Not run: awaiting founder approval**
The single paid run (`npx tsx scripts/benchmark-explainer.ts --brief B3 --seconds 600 --renderer remotion --max-usd 5.50 [--tts-tier flash]`) is outward-facing spend and has not been started. The recalibrated estimate is `$3.90` on multilingual and `$3.12` on flash, plus Critic re-reviews (`~$0.26` each) and any repair media. Multilingual leaves ~`$0.60` of the `$4.50` target for repairs; flash leaves ~`$1.38`. U1 (live `/with-timestamps` shape) and U2 (`low`-effort beat density) can only be confirmed by this run. The benchmark logs `native / STT` chunk counts so U1 is visible in the ledger.

## 6. Status
`$0.00` phase complete for AC1–AC5 and the `$0.00` half of AC6. AC6's live B3 itemized spend is pending founder go-ahead.
