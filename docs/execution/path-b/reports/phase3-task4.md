# Path B Phase 3 Task 4: Domain-Agnostic Animated `MotionDiagram` Engine (5 Primitives, `r2`)

**Date**: 2026-12-20  
**Status**: Complete — `r2` Tactile Vector Primitives, Chromium `render-qa` Guard, Pre-TTS Number Expansion, Single-Frame Stills, `$0.00` Static/Test Gates & Live `180s` `B2` Cut Passing (`overallPass: true`, `verdict: 'pass'`, `0` defects)  
**Branch / worktree / PR**: `PATH_B_P3_T4_BE` / `D:\Study Material\7AI-PATH_B_P3_T4_BE` / PR `#228`  
**Base / Task doc**: Synced with `origin/main` (`33eecc4`) / `docs/execution/path-b/tasks/phase3-task4-domain-agnostic-motion-diagrams.md` (`r2, 2026-12-20`)  
**Files Created**: 11 (10 code/fixture/test files + this report)  
**Files Modified**: 28  
**Tests**: `37/37` Vitest files (`436/436` tests, `0` skipped, incl. Chromium `renderStill` `readcheck`) + `typecheck`, `lint`, `build`, strict script `tsc`, channel-literal scan (`0` hits in touched production files), and `$0.00` `--stub` Remotion render passing

---

## R0. Pre-Implementation Inspection (Confirmed / Discrepancy / Unknown)

| Target Module(s) | Status | Verified Observation & Concrete Adjustment |
|---|---|---|
| `studio/src/editorial-cards/{types,layout,schema-prompt,index}.ts`, `EditorialCards.tsx` | **Discrepancy** | `CARD_DIMENSIONS`, `MIN_PHONE_360_BODY_PX` (`8.0`), `MIN_PHONE_360_HEADING_PX` (`10.0`), `MAX_READING_WPS` (`3.5`), `effectivePhone360Px`, `boxesOverlap`, `countWordsInText`, `wrapWordsDeterministic`, `getCardSafeZones`, and `computeMainCardBox` were already exported from `layout.ts` and re-exported by `index.ts`. Because `editorial-cards/index.ts` also exports `@napi-rs/canvas` renderers, `motion-diagrams/layout.ts` imports directly from `../editorial-cards/layout` and `../editorial-cards/types`. Also updated `SplitCompareView` in `EditorialCards.tsx` so sparse short-body comparisons center cleanly instead of stretching empty panels. |
| `studio/src/remotion/{types,math,render,ExplainerVideo,Root}.ts*`, `components/{SceneLayer,MotionDiagrams}.tsx` | **Discrepancy** | `ExplainerSceneInput` declared optional `words?: ExplainerWordTiming[]`, but `benchmark-explainer.ts` only passed global `speechWords` to `renderExplainerWithRemotion` (for audio ducking) and did not slice per-scene `words`. Added scene word-window slicing in `render.ts` and `benchmark-explainer.ts` so `MotionDiagramView` locks `phases[i].triggerPhrase` dynamically via `resolveMotionDiagramPhaseTimes`. Exported `getRemotionServeUrl` cleanly from `render.ts` for Chromium `render-qa.ts` frame sampling. |
| `studio/vitest.config.mts` | **Discrepancy** | `test.include` only matched `src/**/*.test.ts` (ignoring `.test.tsx`). Extended to `['src/**/*.test.ts', 'src/**/*.test.tsx']` so `src/remotion/components/motion-diagrams-render.test.tsx` runs automatically under Vitest. |
| `studio/src/types/production-bible.ts`, `agents/visual-director/{index,schema,visual-director.test}.ts` | **Confirmed** | Clean Zod extension for `'motion-diagram'` strategy + optional `motionDiagram` payload, dedup sets, and mandatory `stillPrompt` fallback. Live runs revealed `visual-director` hitting `maxOutputTokens: 16_000` when adaptive reasoning consumed `5.5k–10.9k` tokens alongside verbose specs, so raised `visual-director` `maxOutputTokens` to `32_000` in `studio/src/llm/registry.ts` and allowed nullable `audioLayer` in `schema.ts`. |
| `studio/src/agents/asset-router/index.ts`, `agents/video-generation/{plan,long-narration}.ts` | **Confirmed** | Added `'motion-diagram'` validation (`MotionDiagramSpecSchema` + `validateMotionDiagramLayout`) at `$0.00` cost with SHA-256 spec hashing and automatic `ai-still` downgrade fallback; excluded `'motion-diagram'` from `countBilledAiStills` in `plan.ts`; added shared `SINGLE_FRAME_NEGATIVE_ADDON` & unified-frame prompt enforcement to eliminate `gpt-image-2.5-flare-2026-09-08` multi-panel contact sheets; extracted `spoken-numbers.ts` so `long-narration.ts` expands comma-grouped 4+ digit counts (`1,836`) before initial TTS while keeping bare calendar years (`1953`, `1986`, `1997`) verbatim. |
| `studio/src/agents/audio-director/index.ts` | **Confirmed** | Curated `$0.00` explainer library SFX cues map deterministically to `'motion-diagram'` beat boundaries (`mechanism` for `chamber-and-barrier`/`corridor-motion`/`system-flow`, `card-tick` for `dynamic-chart`, `ambient-transition` for `sequenced-matrix`) obeying `>= 6s` cooldown and `<= 4 cues/min` speech-ducking caps. |
| `studio/src/agents/repair-controller/index.ts`, `agents/video-intelligence/{multimodal-critic,critic-constants}.ts` | **Confirmed** | Added `motionDiagramSummary` to Critic `<beats-context>` and implemented single-beat `repairMotionDiagramBeat` in `VisualDirector` + `RepairController`. Routed any defect on a `'motion-diagram'` beat into `repairMotionDiagramBeat` first, and added `ai-still` (`push-in`) downgrade in `RepairController` when a `generative-video` clip hits `visual_style_rupture`, asks for a 2D illustration, or repeats failure across rounds. |
| `studio/src/channel-memory/{schema,analyzer}.ts`, `prompts/system-prompts.ts`, `scripts/benchmark-explainer.ts` | **Confirmed** | Added `motionDiagram` share in `VisualMixPct`, injected `buildMotionDiagramPromptSpec('long')` + `r2` Layer 2 Playbook Discipline + single-frame still rules cleanly into `system-prompts.ts` (`prompt-neutrality.test.ts` verified), and wired `'motion-diagram'` across scene mapping, stub planning, `--render-only`/`--repair-existing` cache recovery, and `timeoutInMilliseconds: 120_000` in `remotion/render.ts`. |

---

## What Was Done (`r1` + `r2`)

1. **Domain-Agnostic `MotionDiagram` Engine (`studio/src/motion-diagrams/`):**
   - `types.ts`: Zod schemas (`MotionDiagramSpecSchema`) for all 5 domain-agnostic primitives (`chamber-and-barrier`, `system-flow`, `dynamic-chart`, `corridor-motion`, `sequenced-matrix`), `[0..1000, 0..562]` workspace constants, light/dark palettes, and `r2` tactile properties (`shape: 'iso-block'`, `highlightSweep`, `stampBadge`, `sketchReveal`, `highlightBand`, `stampAt`).
   - `layout.ts`: `validateMotionDiagramLayout` & `validateMotionDiagramDwell` reusing `../editorial-cards/layout` geometry helpers (`CARD_DIMENSIONS`, `getCardSafeZones`, `computeMainCardBox`, `boxesOverlap`, `wrapWordsDeterministic`, `effectivePhone360Px`, `MAX_READING_WPS = 3.5`) and `fitFontSize`, enforcing Checks A–D plus bounded `threshold-nudge` adjustments.
   - `schema-prompt.ts`: `buildMotionDiagramPromptSpec` aligned 1:1 with `MotionDiagramSpecSchema` (strict word caps, `0=open -> 1=closed` barrier polarity, `corridor-motion` `swing-arm-pair` routing, and `r2` sketch/highlight/iso-block fields).
2. **Remotion 30fps Animated Primitives & Tactile SVG Craft (`studio/src/remotion/components/MotionDiagrams.tsx`, `render-qa.ts`, `EditorialCards.tsx`):**
   - Pure React/SVG primitives (zero Canvas/Three.js, clean MIT attribution header adapted from `doorlessai/explainer-video`): seeded `#F6F2E9` paper grain (`feTurbulence`) + radial vignette depth (`TactilePlateBackdrop`), `IsoBlockSvg` 2.5D prism, progressive `sketchReveal` polylines, `highlightSweep`/`highlightBand` wipes, and `springStampMetrics` stamp badges.
   - Fixed constant-level fluid wave oscillation (`wave: true` when `fillFromFraction === fillToFraction`), two-way parallel `forward`/`reverse` track separation + `Barrier`/`Lock`/`Valve` kind-accurate default blocker labels in `CorridorMotionView`, visible row-0 entrance & centered spacing in `SequencedMatrixView`, and compact vertical centering for short-body `SplitCompareView` cards in `EditorialCards.tsx`.
   - `render-qa.ts`: Zero-dependency PNG decoder + Chromium `renderStill` multi-frame QA (`runRemotionMotionDiagramReadcheck` / `verifyRenderedMotionDiagramFrames`) asserting non-blank luminance spread (`pixelStd >= 4.5`) and active pixel motion (`maxMotionDiff >= 1.2`) across `t=0`, `0.5`, `1.0`.
3. **Pre-TTS Spoken Number Expansion, Single-Frame Stills & Surgical Loop (`spoken-numbers.ts`, `long-narration.ts`, `asset-router/index.ts`, `system-prompts.ts`, `repair-controller/index.ts`):**
   - Moved `numberTokenToSpokenEnglish` into shared `spoken-numbers.ts` with `expandCommaGroupedNumbersForTts` invoked inside `long-narration.ts` before ElevenLabs TTS synthesis (expanding comma-grouped counts like `"1,836"` -> `"one thousand eight hundred thirty-six"` and `"2,000"` -> `"two thousand"` while preserving calendar years `"1953"`, `"1986"`, `"1997"`).
   - Enforced single unified full-frame composition rules (`SINGLE_FRAME_COMPOSITION_RULE`, `SINGLE_FRAME_NEGATIVE_ADDON`) across `system-prompts.ts` and `asset-router/index.ts` to prevent `gpt-image-2.5-flare-2026-09-08` multi-panel contact sheets, plus Layer 2 playbook anti-wireframe / adjacent-Veo rules and automatic `ai-still` (`push-in`) downgrade on style-clashing or repeat-failing `generative-video` clips in `RepairController`.

---

## Files Created/Modified

- **Created (11):**
  - `studio/src/motion-diagrams/types.ts`
  - `studio/src/motion-diagrams/layout.ts`
  - `studio/src/motion-diagrams/schema-prompt.ts`
  - `studio/src/motion-diagrams/index.ts`
  - `studio/src/motion-diagrams/__fixtures__/four-domain-stress.ts`
  - `studio/src/motion-diagrams/motion-diagrams.test.ts`
  - `studio/src/remotion/components/MotionDiagrams.tsx`
  - `studio/src/remotion/components/motion-diagrams-render.test.tsx`
  - `studio/src/remotion/render-qa.ts`
  - `studio/src/agents/video-generation/spoken-numbers.ts`
  - `docs/execution/path-b/reports/phase3-task4.md`
- **Modified (28):**
  - `docs/execution/path-b/tasks/phase3-task4-domain-agnostic-motion-diagrams.md` (`r1 -> r2`)
  - `studio/src/types/production-bible.ts`
  - `studio/src/agents/video-generation/plan.ts`
  - `studio/src/agents/video-generation/long-narration.ts`
  - `studio/src/agents/video-generation/long-narration.test.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/llm/registry.ts`
  - `studio/src/agents/visual-director/{index,schema,visual-director.test}.ts`
  - `studio/src/agents/asset-router/{index,asset-router.test}.ts`
  - `studio/src/agents/audio-director/{index,audio-director.test}.ts`
  - `studio/src/agents/repair-controller/{index,repair-controller.test}.ts`
  - `studio/src/agents/video-intelligence/{multimodal-critic,multimodal-critic.test}.ts`
  - `studio/src/channel-memory/{schema,analyzer,channel-memory.test}.ts`
  - `studio/src/remotion/{types,math,math.test,render}.ts`
  - `studio/src/remotion/components/{EditorialCards,SceneLayer}.tsx`
  - `studio/scripts/benchmark-explainer.ts`
  - `studio/vitest.config.mts`

**Untouched Legacy / Moratorium Boundaries:** Zero edits to `studio/src/editorial-cards/{render,motion,animate,map-render,directive-compiler}.ts`, `studio/src/compositor/xfade.ts`, `studio/src/run-pipeline/state-machine.ts` (merged cleanly from `origin/main`), `app/`, or `docs/execution/path-b/STATUS.md`. Hard Exclusion Guardrail verified (no Playwright `render-video.mjs` video capture, no Three.js/WebGL, no `edge-tts`/`synth_audio.py`/`WORLD_LANDMASSES`, zero text/links from `doorlessai` `SKILL.md`).

---

## Schema Changes Applied

None in `P3-T4` (`schema.prisma` changes in git history arrived exclusively via merging `origin/main` commit `33eecc4`; `ProductionBible` & `ChannelMemory` Zod schemas extended backward-compatibly with optional `'motion-diagram'` and `r2` diagram properties).

---

## Test Results (`$0.00` Static, Chromium Readcheck, 4-Domain Stress, Unit, Channel Scan, Stub Render)

All commands ran cleanly post-merge (`33eecc4`) after the final code edit, exiting `0`:

```powershell
cd studio
npm run prisma:generate
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit --strict --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --skipLibCheck --baseUrl . scripts/benchmark-explainer.ts
npx vitest run src/llm/ src/motion-diagrams/ src/editorial-cards/layout.test.ts src/remotion/ src/agents/visual-director/ src/agents/asset-router/ src/agents/audio-director/ src/agents/repair-controller/ src/agents/video-generation/long-narration.test.ts src/agents/video-intelligence/ src/channel-memory/ src/channel-direction/prompt-neutrality.test.ts src/agents/prompt-goldens.test.ts
npx tsx scripts/benchmark-explainer.ts --brief B2 --seconds 45 --stub --renderer remotion
```

- **Prisma Generate / TypeScript / ESLint / Build / Strict CLI check:** All exited `0` (`0` errors).
- **Vitest:** `37 passed (37)` files, `436 passed (436)` tests, `0` skipped, `0` failed:
  - `src/motion-diagrams/motion-diagrams.test.ts` (`5 tests`): 10 fixtures across **4 unrelated domains** (`civil-hydraulics`, `finance-liquidity`, `compute-power`, `biology-circulation`) covering all 5 primitives + light/dark tones pass layout & dwell validation; negative tests verify bounded `threshold-nudge`, trapped label rejection, callout overlap rejection, `bottomControlBand` violation rejection, `MAX_READING_WPS = 3.5` dwell rejection, and 1:1 `schema-prompt` parity.
  - `src/remotion/components/motion-diagrams-render.test.tsx` (`9 tests`): verifies `t=0`, `0.5`, `1.0` SVG/HTML deltas across all 10 4-domain fixtures, light/dark vignette + paper grain + `iso-block` + sketch reveal + highlight sweep + spring stamp badge, constant-level `wave: true` oscillation, `Barrier: Open` & parallel two-way corridor tracks, blank/static `verifyRenderedMotionDiagramFrames` rejection, and live **Chromium/Remotion `renderStill` `runRemotionMotionDiagramReadcheck`** passing `pixelStd >= 4.5` & `maxMotionDiff >= 1.2`.
  - `src/agents/video-generation/long-narration.test.ts` (`10 tests`): includes pre-TTS verification that `1,836` -> `one thousand eight hundred thirty-six` and `2,000` -> `two thousand` while calendar years `1953`, `1986`, `1997` and decimals `1,234.5` stay intact.
  - `src/agents/asset-router/asset-router.test.ts` (`7 tests`), `src/agents/repair-controller/repair-controller.test.ts` (`11 tests`), `src/channel-direction/prompt-neutrality.test.ts` (`2 tests`), `src/agents/prompt-goldens.test.ts` (`2 tests`), `visual-director.test.ts` (`7 tests`), `audio-director.test.ts` (`6 tests`), `remotion/math.test.ts` (`12 tests`), `editorial-cards/layout.test.ts` (`7 tests`), `src/llm/*` & `src/agents/video-intelligence/*`: all passing.
- **Channel-Literal Scan (`STATUS` rule 4):** `0` hits across all `P3-T4` created/modified `studio/src/` non-test files.
- **`$0.00` Remotion Stub End-to-End Smoke (`2026-12-20_10-42-04`):** `duration=55.2s beats=10 diagrams=3 genVideoSec=8s totalCostUsd=$0.0000` (`render 100%` in `126.1s`).

---

## Live `180s` `B2` Verification & Visual Frame Inspection

### End-to-End `180s` Telemetry (`2026-12-20_09-06-03` + Passing Surgical Cut `2026-12-20_10-21-37`)

- **Reused Approved `B2` Script (`2026-12-19_21-39-05`, `479` words, `coldReaderVerdict: pass`):** `$0.3055` (`intakeUsd=$0.0168`, `storyArchitectUsd=$0.0716`, `scriptUsd=$0.1119`, `scriptReview+coldReader=$0.1052`).
- **Initial `r2` Replay (`2026-12-20_09-06-03`, `--from-stage plan --renderer remotion --max-usd 2.45`):**
  - `planUsd`: `$0.6153` (`16` `motion-diagram`s / `44` beats = `36.4%`, `16,812` cached input tokens).
  - `video` (`177.4s`, `5,319` frames): `ttsUsd=$0.5182`, `transcriptionUsd=$0.0107`, `sfxUsd=$0.0020`, `stillsUsd=$0.3835` (`gpt-image-2.5-flare-2026-09-08`), `aiVideoUsd=$0.4800` (`16s`), `videoReviewUsd=$0.0586` (`$2.0683` run total; `$2.3738` combined incl. script `< $2.39` baseline).
  - Round 0 Critic: **zero TTS stumbles** (`"1,836"` spoke cleanly -> `narrationProsody: 9`), **zero multi-panel collages**, halted before repair (`est=$0.4100 > remaining=$0.3817`).
- **Final Passing Repair Cut (`2026-12-20_10-21-37/output-r1.mp4`, `--repair-existing`, `--max-usd 0.60`):**
  - Downgraded style-clashing `generative-video` beats `0:0`, `1:10`, `2:1` to warm-ivory single-frame `ai-still` (`push-in`, `gpt-image-2.5-flare-2026-09-08`), redirected `2:18` `dynamic-chart` to `"Gates beat surge"` (`Overtopping` threshold), and rendered updated `CorridorMotionView` (`Barrier: Open` + separated parallel ship tracks on `2:15`).
  - Repair delta: `$0.0950` (`stillsUsd=$0.0366`, `videoReviewUsd=$0.0419`; CLI `totalCostUsd=$0.0785`).
  - **Final Mix (`44` beats, `177.4s`):** `16` `motion-diagram` (`36.4%`), `22` `ai-still` (`50.0%`), `5` `editorial-card` (`11.4%`), `1` `video-clip` (`2.3%`, `0:9` at `0.78x`); `11` curated library SFX cues (`$0.00`).
  - **Deterministic QA Gates:** **8/8 PASS** (`ffprobe_stream` `1920x1080@30fps 177.4s`, `ebur128_loudness` `-14.0 LUFS`, `ebur128_true_peak` `-1.50 dBTP`, `audio_timeline`, `audio_qa`, `technical_evidence`, `sfx_audibility` `11 cues`, `video_clip_pacing`).
  - **`MultimodalCritic` (`gemini-3.8-flash`) Verdict:** **`verdict: "pass"`**, **`overallPass: true`**, **`defectCount: 0`**, `dimensionScores`: `hookPull: 9`, `visualNarrationSync: 9`, `visualConsistency: 10`, `motionQuality: 9`, `cardLegibility: 9`, `narrationProsody: 9`, `musicSfxBalance: 9`, `pacingVariety: 9`, `factualConsistency: 10`, `overallCoherence: 9`.

### Visual Frame Inspection (`2026-12-20_10-21-37/output-r1.mp4` via `ffmpeg` + `read_file`)

- `0:0` (`2.0s`) & `1:10` (`107.0s`): Unified warm-ivory single-frame architectural elevations (`gpt-image-2.5-flare-2026-09-08`) cleanly depicting North Sea surge cresting an earthen dike and raised steel Oosterscheldekering gates passing tidal water between concrete piers — zero collages, zero comic-book hatching, zero baked-in gibberish.
- `0:2` (`8.3s` -> `12.3s`, `chamber-and-barrier`): Crisp ivory vignette + grid, fluid wave rises cleanly across the red dashed `"Dike crest"` threshold while animated particles flow down into `"Polder"`.
- `0:11` (`48.0s` -> `52.4s`, `dynamic-chart`): `"1953 flood toll"` animates smoothly from `"Over 0"` / `0` with phase pills `"1. Area"` / `"2. Lives"` to `"Over 2,000"` and `"1,836"` with zero overlap and aligned pre-TTS voiceover.
- `2:15` (`164.3s` -> `165.5s` -> `166.7s`, `corridor-motion`): `"Gates open, ships pass"` renders clean dashed centerline with opposing vessels gliding smoothly on parallel inbound/outbound tracks past `"Barrier: Open"` (`0` collisions, zero `"Valve: Open"` label).
- `2:18` (`173.4s` -> `177.0s`, `dynamic-chart`): `"Gates beat surge"` shows blue `"Gates closed"` reaching full closure at `Mid` prior to red `"Surge"` reaching `"Overtopping"` at `Late`.

---

## Deviations from Spec

1. `studio/src/editorial-cards/{layout,index}.ts` did not need edits because the requested geometry/wrapping helpers were already exported in base `origin/main`; imported directly from `../editorial-cards/layout`.
2. Raised `visual-director` `maxOutputTokens` from `16_000` to `32_000` (`studio/src/llm/registry.ts`) and `timeoutInMilliseconds` to `120_000` (`studio/src/remotion/render.ts`) for 180s chapters.
3. Live verification reused the approved `479`-word `B2` script (`2026-12-19_21-39-05`) via `--from-stage plan` (`2026-12-20_09-06-03`) and completed Round 1 surgical repair (`2026-12-20_10-21-37`) reaching `verdict: 'pass'` / `overallPass: true` / `defectCount: 0`.

---

## Sign-Off & Hard Rule 6 Check

- **Task Objective:** Complete (`r2` engine, tactile SVG primitives, Chromium `render-qa`, 4-domain & collision tests, pipeline integration, pre-TTS spoken numbers, single-frame stills, `$0.00` gates, and passing `180s` `B2` cut verified).
- **Moratorium Compliance (`AGENTS.md`):** Followed.
- **Hard Rule 6 (`origin/main` sync):** Synced with `origin/main` (`33eecc4`), post-merge `prisma:generate` + `$0.00` gates re-verified (`0` failures), `git diff --name-only origin/main...HEAD -- docs/` lists ONLY `docs/execution/path-b/tasks/phase3-task4-domain-agnostic-motion-diagrams.md` and `docs/execution/path-b/reports/phase3-task4.md`.
- **Ready for Integration:** Yes (PR `#228` ready for founder merge; not merged).
