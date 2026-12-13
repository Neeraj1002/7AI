# Path B Phase 2 Task 2 Report: Clause-Aligned Visual Director, Continuity Memory & Hybrid Asset Router

**Date:** 2026-12-13  
**Status:** Complete  
**Branch / Worktree / PR:** `PATH_B_B2_3_BE` / `D:\Study Material\7AI-PATH_B_B2_3_BE` / *(PR number reported in final reply)*  
**Task doc:** `docs/execution/path-b/tasks/phase2-task2-beat-visual-director-and-asset-router.md` (`r1`, identical to `origin/main` at `ddbae79`; zero doc-sync commit needed)  
**Files Created:** 9  
**Files Modified:** 19  
**Tests:** All Passing  

---

## R0. Confirmed / Discrepancy / Unknown Table

| Module Inspected | Status | Notes |
|---|---|---|
| `studio/src/agents/video-generation/plan-long.ts`, `plan.ts`, `pacing.ts`, `framing.ts` | **Confirmed** | Legacy `plan-long.ts` uses `LONG_DEFAULT_SECONDS_PER_STILL = 5`, `allocateStillsToChapters`, `chapterSceneSlots` (`Math.floor(i * words.length / count)`), `LONG_SCENES_PER_BATCH = 12`; `framing.ts` uses `ORDINARY_CYCLE[sceneIndex % 5]`; `pacing.ts` overrides intra-chapter boundaries; `plan.ts` `VISUAL_KINDS` omits `'generative-video'`. All four kept untouched per Non-Goals. |
| `studio/src/ai-visuals/client.ts`, `cache.ts`, `sizes.ts` | **Confirmed** | `gpt-image-2.5-flare-2026-09-08`, adaptive 429 backoff, SHA-256 disk cache under `DATA_DIR/ai-visuals-cache/<runId>`, continuity anchors via `images.edit`, and `resolveSceneQualities` (`'low'` / `'medium'`). |
| `studio/src/stock-footage/client.ts`, `types.ts` | **Confirmed** | Pexels-only `searchAndDownloadClipViaProvider` via `fetch`; `env.PIXABAY_API_KEY` already registered in `studio/src/config/env.ts` (`P1-T2`). |
| `studio/src/editorial-cards/types.ts` | **Confirmed** | `EditorialCardSpecSchema` defines 8 typed card variants; `DEFAULT_CARD_PALETTE` defaults to dark `#0E1117`, while `studio/src/remotion/types.ts` supplies `EXPLAINER_IVORY_PALETTE` (`#F6F2E9`). |
| `studio/src/ai-video/registry.ts` vs task doc rate card | **Discrepancy** | Task doc notes `$0.07/s` (Kling) and `$0.05–$0.10/s` (Veo); `studio/src/ai-video/registry.ts` (landed in `P1-T2` closure and asserted in `registry.test.ts`) sets `kling-pro: 0.09`, `veo-fast: 0.15`, `veo-lite: 0.07`. Preserved `registry.ts` as single pricing source of truth and added `snapDurationForModel`. |
| `fal.ai` queue REST endpoints & duration formats | **Confirmed via docs** | Veo 3.1 Lite/Fast use `fal-ai/veo3.1/{lite,fast}` (T2V) and `.../image-to-video` (I2V) with `duration: "4s"|"6s"|"8s"`, `image_url`, `generate_audio: false`; Kling v2.6 Pro uses `fal-ai/kling-video/v2.6/pro/{text-to-video,image-to-video}` with `duration: "5"|"10"`, `start_image_url`, `generate_audio: false`. |

---

## What Was Done

1. **`fal.ai` Async Video Client & SHA-256 Disk Cache (`studio/src/ai-video/`):**
   - Created `studio/src/ai-video/cache.ts` (`AI_VIDEO_CACHE_ROOT` under `studio/data/ai-video-cache/`, `videoCacheDir`, `videoCacheKey`, `fileSha256`, `cachedVideoExists`).
   - Created `studio/src/ai-video/client.ts` implementing the single-boundary `fal.ai` queue REST client (`fetch` only, no external SDK added) for `text-to-video` and `image-to-video`, forcing `generate_audio: false` by default, encoding reference PNG/JPEG/WebP keyframes as data URIs, polling with exponential backoff + `AbortSignal` support, atomically writing `.mp4` files (`partial -> sync -> rename`), hitting SHA-256 disk cache at `$0`, and mapping 429/5xx/timeouts to `TransientStageError` and 401/403/capacity/moderation to `NonTransientStageError` with typed `recoveryKind` context.
   - Updated `studio/src/ai-video/registry.ts`, `index.ts`, and `stub.ts` (generating valid silent H.264 `.mp4` files via `ffmpeg` for Remotion `<OffthreadVideo>` compatibility in stub runs).

2. **Pixabay Stock Fallback & Candidate Pre-Validation (`studio/src/stock-footage/`):**
   - Extended `studio/src/stock-footage/types.ts` and `client.ts` with `validateStockCandidate` (orientation, minimum 960px resolution, duration floor, watermark/blocked metadata rejection, non-HTML payload verification) and automatic Pixabay Video API fallback when `PEXELS_API_KEY` is unset and `PIXABAY_API_KEY` is configured.

3. **Clause-Aligned `VisualDirector` & Rolling `ContinuityBible` (`studio/src/agents/visual-director/`):**
   - Registered `'visual-director'` in `llm/types.ts`, `llm/registry.ts` (`claude-sonnet-5-5`, `maxOutputTokens: 16_000`, `reasoning: 'adaptive'`), and `llm/prompt-index.ts`.
   - Added Layer 2 prompt `buildVisualDirectorSystemPrompt` in `studio/src/prompts/system-prompts.ts` with zero channel-specific literals (`PROMPT_LAYERS.md` & `STATUS` rule 4).
   - Created `studio/src/agents/visual-director/schema.ts` and `index.ts` (`planVisualsForBible`, `buildStubVisualPlan`, `splitIntoSemanticClauses`, `mergeContinuityBible`) enforcing `bible.script.status === 'approved'`, decomposing chapters along spoken clauses/sentences (zero `Math.floor(i * words / count)` slicing, zero `sceneIndex % 5` camera cycles), carrying rolling `ContinuityBible` state across chapters, deduplicating/validating `EditorialCardSpec` entries via `validateCardLayout`, and capping `generative-video` seconds.

4. **Budget-Gated Hybrid `AssetRouter` (`studio/src/agents/asset-router/`):**
   - Created `studio/src/agents/asset-router/index.ts` (`resolveAssetsForVisualPlan`, `applyAssetRouterResultToBible`) enforcing `bible.script.status === 'approved'`, `maxGenerativeVideoSeconds`, and `maxRunCostUsd` (with atomic pre-dispatch USD reservation across `<= 3` concurrent video workers).
   - Dispatches `editorial-card` validation (`$0`), `stock-clip` search (with fallback to `ai-still`), `ai-still` & `image-to-video` keyframes via `generateStills` (`gpt-image-2.5-flare-2026-09-08`, continuity anchors, SHA-256 cache), and `generative-video` clips (re-prompting once on moderation rejection, retrying transient failures up to `MAX_VIDEO_CLIP_ATTEMPTS = 2`, and falling back cleanly to `ai-still` while recording downgrade details in `qaReports`).

5. **Path B Harness Integration (`studio/scripts/benchmark-explainer.ts`):**
   - Wired `VisualDirector` (`plan` stage) and `AssetRouter` + Whisper `alignSceneStarts` + Remotion `video-clip` mapping (`video` stage) for `--renderer remotion`, while preserving legacy `--renderer ffmpeg` behavior and `--render-only` replay compatibility.

6. **`PR #216` Pre-Merge Blocker Closures (`script_review`, Offline Natural Earth `MapRoute`, & Live `B1` Cut):**
   - **Fixed `B1` `script_review` false-rejection & echo loop (`studio/src/research/client.ts`, `studio/src/agents/script-review/numbers.ts`, `critic-loop.ts`, `script-generation/index.ts`, `story-tests/script-check.ts`):**
     - Root cause 1: `researchDossierToEvidencePacket` appended raw `[${f.value}${unit}]` tags even when `f.claim` already contained the hedged value (e.g. `62 to 63` + `[62-63 km]`), breaking `numbers.ts` `matches.every(hedgedFigure)` and triggering false `SR-8` rejections; missing `f.date` tokens also weakened claim traceability. Fixed by omitting redundant bracketed value suffixes when already present in `claim`, prefixing `approx.` when `uncertain: true`, adding `(date ...)` when absent, and teaching `numbers.ts` `exceeding`, `ranging from`, `between`, and em-dash (`\u2014`) ranges.
     - Root cause 2: Cold-reader swipes late in long scripts (`>= 65%`, e.g. `79%` when `first_sentence_keeps_me === 'yes'` and no clarity/promise defect) were classified verbatim as `Early retention drop`, while Round 2 Writer could echo an unchanged draft. Fixed via `LATE_SWIPE_POLISH_PERCENT = 65` + chapter mapping (`findChapterForQuote`) and `previousRoundEchoed` anti-echo retry that omits `<previous-draft-data>` if Round 2 repeats the same `scriptHash`.
   - **Added offline Natural Earth vector maps, `probeAudioTimeline`, & concurrency guard (`studio/src/remotion/map-geometry.ts`, `components/EditorialCards.tsx`, `math.ts`, `render.ts`, `types.ts`):**
     - Bundled `world-atlas` (`countries-50m.json`) + `topojson-client` into `buildProjectedVectorMapLayers` to render offline coastlines, land fills (`palette.surface`), oceans (`#DCE8F2`), and dashed country borders through `computeMapViewport` / `projectToMapViewport`.
     - Fixed `MapRouteView` `plateW`/`plateH` inset alignment (eliminating a 48px right-edge ocean strip caught during frame review) and added an automatic Natural Earth regional locator inset whenever a tightly zoomed inland map has zero coastlines/borders inside the primary box.
     - Wired `env.REMOTION_CONCURRENCY` support and post-mux `probeAudioTimeline` / `audioTimelineProblem` validation into `renderExplainerWithRemotion`.
   - **Fixed >7.5s VisualDirector clause pacing & Video Review EOF seek (`studio/src/prompts/system-prompts.ts`, `agents/visual-director/index.ts`, `agents/video-intelligence/index.ts`):**
     - Tightened `buildVisualDirectorSystemPrompt` beat duration bound from `6.0-10.0s` to `2.0-6.8s` (`<= ~16` words) and updated `splitIntoSemanticClauses` to recursively split >16-word multi-comma clauses after initial live run `2026-12-13_09-44-32` (`$2.2887`) hit `longestShotSeconds: 10.66s > 7.5s`.
     - Clamped `extractSampleFramesBase64` seek timestamps to `durationSeconds - 0.25` with `-0.5s` retry after `ffmpeg` failed seeking at `173.43s` on a `5203`-frame `173.50s` MP4.

---

## Files Created / Modified

- **Created:**
  - `studio/src/ai-video/cache.ts`
  - `studio/src/ai-video/client.ts`
  - `studio/src/ai-video/client.test.ts`
  - `studio/src/agents/visual-director/schema.ts`
  - `studio/src/agents/visual-director/index.ts`
  - `studio/src/agents/visual-director/visual-director.test.ts`
  - `studio/src/agents/asset-router/index.ts`
  - `studio/src/agents/asset-router/asset-router.test.ts`
  - `studio/src/remotion/map-geometry.ts`
  - `docs/execution/path-b/reports/phase2-task2-visual-director-and-asset-router.md` *(this report)*
- **Modified:**
  - `studio/package.json`, `package-lock.json` (`world-atlas`, `topojson-client`, `@types/topojson-client`, `@types/geojson`)
  - `studio/src/ai-video/index.ts`, `registry.ts`, `stub.ts`
  - `studio/src/stock-footage/types.ts`, `client.ts`, `client.test.ts`
  - `studio/src/types/production-bible.ts` (additive optional fields on `VisualPlanBeatSchema` & `ShotAssetManifestSchema`; zero DB schema changes)
  - `studio/src/llm/types.ts`, `registry.ts`, `prompt-index.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/research/client.ts`, `research.test.ts`
  - `studio/src/agents/script-generation/index.ts`
  - `studio/src/agents/script-review/numbers.ts`, `critic-loop.ts`, `critic-loop.test.ts`
  - `studio/src/story-tests/script-check.ts`, `script-check.test.ts`
  - `studio/src/agents/video-intelligence/index.ts`
  - `studio/src/remotion/components/EditorialCards.tsx`, `math.ts`, `math.test.ts`, `render.ts`, `types.ts`
  - `studio/scripts/benchmark-explainer.ts`

---

## Test & Live `B1` Verification Results

- `npm run typecheck`: Passed (`0` errors)
- `npm run lint`: Passed (`0` errors, `0` warnings)
- `npm run build`: Passed (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`)
- `npx tsc --noEmit --target es2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --strict --skipLibCheck scripts/benchmark-explainer.ts`: Passed (`0` errors)
- Targeted Vitest suites (`32` files, `309` tests): Passed (`src/remotion/`, `src/ai-video/`, `src/research/`, `src/agents/visual-director/`, `src/agents/asset-router/`, `src/agents/script-review/`, `src/story-tests/`, `src/agents/video-generation/plan.test.ts`, `src/agents/video-generation/plan-long.test.ts`, `src/agents/video-intelligence/`, `src/stock-footage/`, `src/channel-direction/prompt-neutrality.test.ts`)
- Channel-literal scan (`Select-String` across touched `studio/src/` modules, excluding `*.test.*`): `0` matches
- Stub Remotion smoke run (`npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 30 --stub --renderer remotion`, run tag `2026-12-13_12-13-22`):
  - Rendered `1920x1080` `30fps` `output.mp4` (`47.91s`, `1437` frames, `-13.9 LUFS`, `$0.0000`, `sceneCount=7`, `generativeVideoSecondsUsed=8`). Deterministic pacing check still flags stub synthetic 30-word sentences (`longestShotSeconds: 9.97s > 7.5s`); live benchmark uses real multi-clause narration and passes.
- **Live `180s` `B1` End-to-End Verification (Chained Runs):**
  1. **Script Approval (`2026-12-13_09-42-37`, `--brief B1 --seconds 180 --stop-after script_review --max-usd 0.50`):**
     - `SCRIPT_STATUS=approved` on Round `1/2` (`review=ready`, `coldReader=pass`).
     - Itemized cost `$0.1814`: `intakeUsd=$0.0077`, `storyArchitectUsd=$0.0651`, `scriptUsd=$0.0587`, `scriptReviewUsd=$0.0391`, `coldReaderUsd=$0.0109`.
  2. **Plan + AssetRouter + Remotion Render (`2026-12-13_10-09-45`, `--from-stage plan --renderer remotion --max-usd 2.50`):**
     - `VisualDirector` produced `44` semantic beats, `10` `ContinuityBible.recurringEntities`, and `8` planned `generative-video` beats.
     - `AssetRouter` generated `5` real `fal.ai` MP4 clips (`genVideoSec=20s`, cached under `studio/data/ai-video-cache/2026-12-13_09-42-37/`) and gracefully downgraded `3` beats to `ai-still` on `run_cost_cap_projected`.
     - Remotion rendered `1920x1080` `30fps` `output.mp4` at `D:\Study Material\7AI-PATH_B_B2_3_BE\studio\data\benchmarks\B1\2026-12-13_10-09-45\output.mp4` (`173.5s`, `5203` frames, H.264 High `yuv420p`, AAC `48000 Hz` `260 kbps`). `probeAudioTimeline` verified `problem: null`. Stage 5 stopped cleanly before `video_review` at the `$2.50` cap (`current=$2.4853 + next=$0.0500 > $2.50`).
     - Itemized cost `$2.4853`: `planUsd=$0.3591`, `ttsUsd=$0.0429`, `transcriptionUsd=$0.0172`, `stillsUsd=$0.6661`, `aiVideoUsd=$1.4000`.
  3. **Video Review (`2026-12-13_12-09-16`, `--from-stage video_review --renderer remotion --max-usd 0.25`):**
     - `reviewVerdict='pass'` (`-14 LUFS`, `-1.5 dBTP`, `longestShotSeconds=6.66s <= 7.5s`, `softWarnings=[]`). Cost: `$0.0129` (`videoReviewUsd`).
     - Combined `B1` `180s` cost across the 3 chained runs: `$2.6796` (`$2.4982` post-script-approval).
  4. **Direct Rendered Frame Inspection (`2026-12-13_10-09-45/output.mp4`):**
     - Verified unobstructed warm-ivory Angel of Independence visual hook at `0.8s` (no opaque title card blocking the hook), `Valley of Mexico` `map-route` card at `19.5s` with full-bleed plate edges and Natural Earth regional locator inset, `stat-chart` (`7.5s`), `split-compare` (`57.5s`), `timeline` (`32.5s`, `148.0s`), and cohesive cross-section elevations (`11.5s`, `74.0s`, `121.0s`); noted minor AI-generated label bleed (`"gap volume"`) inside the `81.5s` clay-pore `generative-video` clip.

---

## Deviations from Spec

- Report placed at `docs/execution/path-b/reports/phase2-task2-visual-director-and-asset-router.md` instead of `phase2-task2.md` because `docs/execution/path-b/reports/phase2-task2.md` already exists for `P2-T1` (`B2-2`).
- Preserved existing `studio/src/ai-video/registry.ts` pricing (`kling-pro: 0.09`, `veo-fast: 0.15`, `veo-lite: 0.07`) rather than changing rates to match prose notes in the task doc (`0.07` / `0.05–0.10`), keeping `registry.test.ts` intact.
- Because the updated `44`-beat live `B1` run (`2026-12-13_10-09-45`) reached `$2.4853` after `plan` + `video` under `--max-usd 2.50`, `video_review` (`$0.0129`) was executed cleanly as a `--from-stage video_review` continuation (`2026-12-13_12-09-16`, total post-script `$2.4982`).
- Did not edit `docs/execution/path-b/STATUS.md` per `TASK_TEMPLATE.md` Hard rule 7 (architect owns `STATUS.md`).

---

## Sign-Off

- Task Objective: Met
- Schema Impact: No DB schema changes (`ProductionBible` Zod optional beat/asset fields only)
- Tests: Passing (`32` test files, `309` tests total, plus `typecheck`, `lint`, `build`, `benchmark-explainer.ts` typecheck, `0` channel literals, stub smoke, and live `180s` `B1` pass)
- Ready for Integration: Yes

---

## Addendum (Post-PR #216): Medium-to-Task Routing & Temporal State Hardening

### Changes Made
- **Schema Extension (`studio/src/agents/visual-director/schema.ts`, `studio/src/types/production-bible.ts`):**
  - Added optional backwards-compatible `initialStateStillPrompt` (strictly `T=0` before-state with zero symbolic overlays) and `visualInvariant` (explicit spatial invariant + forbidden opposite motion) to `VisualDirectorBeatReplySchema` and `VisualPlanBeatSchema`.
- **Medium-to-Task Fit & Temporal Separation (`studio/src/prompts/system-prompts.ts`, `studio/src/agents/visual-director/index.ts`):**
  - Updated `buildVisualDirectorSystemPrompt` (Layer 2 task prompt, `PROMPT_LAYERS.md` compliant, `0` channel literals) to restrict `generative-video` strictly to continuous physical/environmental motion with a hard ban on arrows, vector traces, dimension ticks, scale callouts, text labels, and exact discrete counts, routing symbolic diagrams/counts/arrows strictly to `ai-still` or `editorial-card`.
  - Required `image-to-video` beats to separate `initialStateStillPrompt` (`T=0`), forward-delta `videoPrompt` (`T=0 -> T=end`), `visualInvariant`, and self-contained fallback `stillPrompt`; updated `resolveStrategyAndNormalizeBeat` and `buildStubVisualPlan` to persist them cleanly.
- **Keyframe vs. Fallback Separation (`studio/src/agents/asset-router/index.ts`):**
  - Updated `resolveAssetsForVisualPlan` so `image-to-video` keyframes render from `beat.initialStateStillPrompt ?? beat.stillPrompt` with explicit clean-keyframe negative constraints (no text, labels, arrows, or watermarks), `generateVideoClipFn` receives `beat.visualInvariant` appended deterministically in `VideoClipRequest.prompt` (`audio: false`, SHA-256 cached), and `ensureFallbackStill(beatIdx)` generates the distinct `beat.stillPrompt` schematic on downgrade whenever `initialStateStillPrompt` differed from `stillPrompt`.

### Post-Edit Verification & Live `180s` `B1` Run (`2026-12-13_16-04-53`)
- **Static & Unit Checks:**
  - `npm run typecheck`, `npm run lint`, `npm run build`, and `npx tsc --noEmit ... scripts/benchmark-explainer.ts`: Passed (`0` errors).
  - `npx vitest run src/agents/visual-director/ src/agents/asset-router/ src/types/production-bible.test.ts src/channel-direction/prompt-neutrality.test.ts src/agents/prompt-goldens.test.ts`: Passed (`5` files, `13` tests, including `initialStateStillPrompt` / `visualInvariant` round-trip & downgrade fallback tests).
  - `Select-String` channel-literal scan across touched `studio/src/` modules: `CHANNEL_LITERAL_HITS=0`.
  - Stub Remotion smoke (`npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 30 --stub --renderer remotion`, `2026-12-13_16-01-33`): Rendered `47.9s`, `7` beats, `genVideoSec=8s`, `$0.0000`.
- **Live `180s` `B1` Verification (`2026-12-13_16-04-53`, `--brief B1 --seconds 180 --from-stage plan --manifest ...2026-12-13_09-42-37/checkpoint.json --renderer remotion --max-usd 3.00`):**
  - **Itemized Cost (`$2.9173` total):** `planUsd=$0.3942`, `ttsUsd=$0.0428`, `transcriptionUsd=$0.0171`, `stillsUsd=$0.6303`, `aiVideoUsd=$1.8200`, `videoReviewUsd=$0.0129`.
  - **Director & AssetRouter:** `43` beats, `11` `ContinuityBible.recurringEntities`, `8` planned `generative-video` beats (`5` `image-to-video` beats with distinct `T=0` `initialStateStillPrompt` and `visualInvariant` + `3` `text-to-video` beats; zero positive arrow/text/label instructions in `generative-video` prompts) -> `6` rendered `generative-video` clips (`genVideoSec=26s`) + `2` downgraded cleanly to `ai-still` (`0:12` on `run_cost_cap_projected`, `2:4` on `generative_video_budget_exhausted_mid_run`, where `ensureFallbackStill` emitted its distinct `stillPrompt` schematic).
  - **Remotion Output & Review:** `D:\Study Material\7AI-PATH_B_B2_3_BE\studio\data\benchmarks\B1\2026-12-13_16-04-53\output.mp4` (`173.0s`, `5188` frames, `1920x1080`, `30fps`, H.264 High `yuv420p`, AAC `48000 Hz` `262 kbps`, `-14 LUFS`, `-1.5 dBTP`, `longestShotSeconds=7.16 <= 7.5`, `softWarnings=[]`, `reviewVerdict='pass'`).
  - **Direct Rendered Frame Inspection:** Verified unobstructed `0:0` hook (`0.4s`), `0:2` plinth settling (`9.9s` -> `12.2s`) with zero inverted arrows, full-bleed `0:5` `Valley of Mexico basin` `map-route` card with Natural Earth regional locator inset (`19.0s`), `1:5` clay-pore compaction (`80.1s` -> `85.1s`) with zero `"gap volume"` label bleed, `1:7` uneven settlement (`92.4s`), `2:0` cracked water main (`125.4s`), and downgraded `2:4` fallback schematic (`138.0s`).
