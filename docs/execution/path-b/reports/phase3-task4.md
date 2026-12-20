# Path B Phase 3 Task 4: Domain-Agnostic Animated `MotionDiagram` Engine (5 Primitives)

**Date**: 2026-12-20  
**Status**: Complete — Core Engine, Pipeline Wiring, 4-Domain Stress & `$0.00` Gates Passing; Live `180s` `B2` `18/18` Diagrams Pass Critic (`cardLegibility: 8`) with Non-Diagram Upstream Defects Remaining  
**Branch / worktree / PR**: `PATH_B_P3_T4_BE` / `D:\Study Material\7AI-PATH_B_P3_T4_BE` / *(opened after commit; see final reply)*  
**Base commit / Task doc**: `e21c4fe` (`docs/execution/path-b/tasks/phase3-task4-domain-agnostic-motion-diagrams.md`, `r1 (2026-12-20)`)  
**Files Created**: 9 (8 code/fixture/test files + this report)  
**Files Modified**: 25  
**Tests**: 36/36 Vitest suites (`420/420` tests, `0` skipped) + `typecheck`, `lint`, `build`, strict script `tsc`, channel-literal scan (`0` hits in touched files), and `$0.00` `--stub` Remotion render passing

---

## R0. Pre-Implementation Inspection (Confirmed / Discrepancy / Unknown)

| Target Module(s) | Status | Verified Observation & Concrete Adjustment |
|---|---|---|
| `studio/src/editorial-cards/{types,layout,schema-prompt,index}.ts` | **Discrepancy** | `CARD_DIMENSIONS`, `MIN_PHONE_360_BODY_PX` (`8.0`), `MIN_PHONE_360_HEADING_PX` (`10.0`), `MAX_READING_WPS` (`3.5`), `effectivePhone360Px`, `boxesOverlap`, `countWordsInText`, `wrapWordsDeterministic`, `getCardSafeZones`, and `computeMainCardBox` were already exported from `layout.ts` and re-exported by `index.ts`. Because `editorial-cards/index.ts` also exports `render` / `map-render` / `animate` / `motion` (pulling `@napi-rs/canvas`), `motion-diagrams/layout.ts` imports directly from `../editorial-cards/layout` and `../editorial-cards/types` without adding any dependency on canvas renderers or modifying `layout.ts`/`index.ts`. |
| `studio/src/remotion/{types,math,render,ExplainerVideo,Root}.ts*`, `components/{SceneLayer,EditorialCards}.tsx` | **Discrepancy** | `ExplainerSceneInput` declared optional `words?: ExplainerWordTiming[]`, but `benchmark-explainer.ts` only passed global `speechWords` to `renderExplainerWithRemotion` (for audio ducking) and did not slice per-scene `words`. Added scene word-window slicing in `render.ts` (`expandScenes` fallback) and `benchmark-explainer.ts` so `MotionDiagramView` locks `phases[i].triggerPhrase` dynamically via `resolveMotionDiagramPhaseTimes`. |
| `studio/vitest.config.mts` | **Discrepancy** | `test.include` only matched `src/**/*.test.ts` (ignoring `.test.tsx`). Extended to `['src/**/*.test.ts', 'src/**/*.test.tsx']` so `src/remotion/components/motion-diagrams-render.test.tsx` runs automatically under Vitest. |
| `studio/src/types/production-bible.ts`, `agents/visual-director/{index,schema,visual-director.test}.ts` | **Confirmed** | Clean Zod extension for `'motion-diagram'` strategy + optional `motionDiagram` payload, dedup sets, and mandatory `stillPrompt` fallback. Live runs revealed `visual-director` hitting `maxOutputTokens: 16_000` when adaptive reasoning consumed `5.5k–9.8k` tokens alongside verbose specs, so raised `visual-director` `maxOutputTokens` to `32_000` in `studio/src/llm/registry.ts` (with automatic SDK streaming) and allowed nullable `audioLayer` in `schema.ts`. |
| `studio/src/agents/asset-router/index.ts`, `agents/video-generation/plan.ts` | **Confirmed** | Added `'motion-diagram'` validation (`MotionDiagramSpecSchema` + `validateMotionDiagramLayout`) at `$0.00` cost with SHA-256 spec hashing and automatic `ai-still` downgrade fallback; excluded `'motion-diagram'` from `countBilledAiStills` in `plan.ts`; preserved channel `stylePrompt` when `image-to-video` falls back to `text-to-video` after keyframe safety skips. |
| `studio/src/agents/audio-director/index.ts` | **Confirmed** | Curated `$0.00` explainer library SFX cues map deterministically to `'motion-diagram'` beat boundaries (`mechanism` for `chamber-and-barrier`/`corridor-motion`/`system-flow`, `card-tick` for `dynamic-chart`, `ambient-transition` for `sequenced-matrix`) obeying `>= 6s` cooldown and `<= 4 cues/min` speech-ducking caps. |
| `studio/src/agents/repair-controller/index.ts`, `agents/video-intelligence/{multimodal-critic,critic-constants}.ts` | **Confirmed** | Added `motionDiagramSummary` to Critic `<beats-context>` and implemented single-beat `repairMotionDiagramBeat` in `VisualDirector` + `RepairController`. Live Critic runs labeled some diagram defects with `repairTarget: 'video_clip' | 'still'`, so `RepairController` now routes any defect on a `visualStrategy === 'motion-diagram'` beat into `repairMotionDiagramBeat` first (with `ai-still` downgrade only on repeated failure or invalid layout). |
| `studio/src/channel-memory/{schema,analyzer}.ts`, `prompts/system-prompts.ts`, `scripts/benchmark-explainer.ts` | **Confirmed** | Added `motionDiagram` share in `VisualMixPct`, injected `buildMotionDiagramPromptSpec('long')` cleanly into Layer 2 prompts (`prompt-neutrality.test.ts` verified), wired `'motion-diagram'` across scene mapping, stub planning, `--render-only` cache recovery, and `timeoutInMilliseconds: 120_000` in `remotion/render.ts`. |

---

## What Was Done

1. **Domain-Agnostic `MotionDiagram` Engine (`studio/src/motion-diagrams/`):**
   - `types.ts`: Zod schemas (`MotionDiagramSpecSchema`) for all 5 domain-agnostic primitives (`chamber-and-barrier`, `system-flow`, `dynamic-chart`, `corridor-motion`, `sequenced-matrix`), `[0..1000, 0..562]` workspace constants, light and dark palettes (`resolveMotionDiagramTheme`).
   - `layout.ts`: `validateMotionDiagramLayout` & `validateMotionDiagramDwell` reusing `../editorial-cards/layout` geometry helpers (`CARD_DIMENSIONS`, `getCardSafeZones`, `computeMainCardBox`, `boxesOverlap`, `wrapWordsDeterministic`, `effectivePhone360Px`, `MAX_READING_WPS = 3.5`) and `fitFontSize`, enforcing Checks A–D plus bounded datum `threshold-nudge` adjustments.
   - `schema-prompt.ts`: `buildMotionDiagramPromptSpec` aligned 1:1 with `MotionDiagramSpecSchema` (strict total label word budgets, `0=open/retracted -> 1=closed/sealed` barrier semantics, `corridor-motion` `swing-arm-pair` routing for dual opposing arms, and open-corner callouts).
   - `index.ts`: Barrel exports including `summarizeMotionDiagram`.
2. **Remotion 30fps Animated Primitives (`studio/src/remotion/components/MotionDiagrams.tsx` & `SceneLayer.tsx`, `math.ts`, `types.ts`, `render.ts`):**
   - Implemented animated React + SVG views for all 5 primitives with word-timing phase locking (`resolveMotionDiagramPhaseTimes` in `math.ts`), `0`-frame hard cuts in `shouldCrossfadeSceneTransition`, light/dark plate polarity, `slide-y`/`slide-x` barrier polarity (`0` retracted -> `1` sealed at `(x, y)`), outside-track `corridor-motion` edge labels with `reverse`-rotated chevrons, visible row-0 entrance in `sequenced-matrix`, and early counter settle (`0.06..0.68`) with alphabetic prefix word spacing (`Over 2,000`).
3. **Full Path B Pipeline Wiring & Self-Healing Integration:**
   - Wired `'motion-diagram'` end-to-end across `VisualDirector`, `AssetRouter`, `AudioDirector`, `MultimodalCritic`, `RepairController`, `ChannelMemory`, and `scripts/benchmark-explainer.ts`.

---

## Files Created/Modified

- **Created (9):**
  - `studio/src/motion-diagrams/types.ts`
  - `studio/src/motion-diagrams/layout.ts`
  - `studio/src/motion-diagrams/schema-prompt.ts`
  - `studio/src/motion-diagrams/index.ts`
  - `studio/src/motion-diagrams/__fixtures__/four-domain-stress.ts`
  - `studio/src/motion-diagrams/motion-diagrams.test.ts`
  - `studio/src/remotion/components/MotionDiagrams.tsx`
  - `studio/src/remotion/components/motion-diagrams-render.test.tsx`
  - `docs/execution/path-b/reports/phase3-task4.md`
- **Modified (25):**
  - `studio/src/types/production-bible.ts`
  - `studio/src/agents/video-generation/plan.ts`
  - `studio/src/prompts/system-prompts.ts`
  - `studio/src/llm/registry.ts`
  - `studio/src/agents/visual-director/{index,schema,visual-director.test}.ts`
  - `studio/src/agents/asset-router/{index,asset-router.test}.ts`
  - `studio/src/agents/audio-director/{index,audio-director.test}.ts`
  - `studio/src/agents/repair-controller/{index,repair-controller.test}.ts`
  - `studio/src/agents/video-intelligence/{multimodal-critic,multimodal-critic.test}.ts`
  - `studio/src/channel-memory/{schema,analyzer,channel-memory.test}.ts`
  - `studio/src/remotion/{types,math,math.test,render}.ts`
  - `studio/src/remotion/components/SceneLayer.tsx`
  - `studio/scripts/benchmark-explainer.ts`
  - `studio/vitest.config.mts`

**Untouched Legacy / Moratorium Boundaries:** Zero edits to `studio/src/editorial-cards/{render,motion,animate,map-render,directive-compiler}.ts`, `studio/src/compositor/xfade.ts`, `studio/src/run-pipeline/state-machine.ts`, `app/`, or `docs/execution/path-b/STATUS.md`.

---

## Schema Changes Applied

None (Prisma/PostgreSQL schema unchanged; `ProductionBible` & `ChannelMemory` Zod schemas extended backward-compatibly with optional `'motion-diagram'` and `motionDiagram` fields).

---

## Test Results (`$0.00` Static, 4-Domain Stress, Unit, Channel Scan, Stub Render)

All commands below ran cleanly after the final edit with exit code `0`:

```powershell
cd studio
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit --strict --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --skipLibCheck --baseUrl . scripts/benchmark-explainer.ts
npx vitest run src/llm/ src/motion-diagrams/ src/editorial-cards/layout.test.ts src/remotion/ src/agents/visual-director/ src/agents/asset-router/ src/agents/audio-director/ src/agents/repair-controller/ src/agents/video-intelligence/ src/channel-memory/ src/prompts/ src/channel-direction/prompt-neutrality.test.ts src/agents/prompt-goldens.test.ts
npx tsx scripts/benchmark-explainer.ts --brief B2 --seconds 45 --stub --renderer remotion
```

- **TypeScript / ESLint / Build / Strict CLI check:** All passed (`0` errors, `0` warnings).
- **Vitest:** `36 passed (36)` test files, `420 passed (420)` tests, `0` skipped, `0` failed:
  - `src/motion-diagrams/motion-diagrams.test.ts` (`5 tests`): 10 fixtures across **4 unrelated domains** (`civil-hydraulics`, `finance-liquidity`, `compute-power`, `biology-circulation`) covering all 5 primitives (`chamber-and-barrier`, `system-flow`, `dynamic-chart`, `corridor-motion`, `sequenced-matrix`) + light/dark tones pass layout & dwell validation; negative tests verify bounded `threshold-nudge` resolution, trapped label collision rejection, overlapping callout rejection, `bottomControlBand` safe-zone rejection, `MAX_READING_WPS = 3.5` dwell rejection, and 1:1 `schema-prompt` parity.
  - `src/remotion/components/motion-diagrams-render.test.tsx` (`4 tests`): verifies `t=0`, `t=0.5`, `t=1.0` SVG/HTML deltas across all 10 4-domain fixtures, light (`#F6F2E9`) & dark (`#111827`) tones, `slide-y` `0 -> 1` lowering into place, `triggerPhrase` word-timing phase locking (`0.640`, `0.900`), and `"Over 2,000 km²"` counter formatting & early settle (`progress = 0.70`).
  - Integration suites (`remotion/math.test.ts`, `visual-director.test.ts`, `asset-router.test.ts`, `audio-director.test.ts`, `repair-controller.test.ts`, `multimodal-critic.test.ts`, `channel-memory.test.ts`, `prompt-neutrality.test.ts`, `prompt-goldens.test.ts`, `src/llm/*`): all passing.
- **Channel-Literal Scan (`STATUS` rule 4):** `0` matches across all P3-T4 created/modified `studio/src/` non-test files (only pre-existing untouched `src/llm/canary.ts` lines `5` and `44` matched).
- **`$0.00` Remotion Stub End-to-End Smoke (`2026-12-20_08-34-45`):**
  `duration=55.2s beats=10 diagrams=3 genVideoSec=8s totalCostUsd=$0.0000` (`render 100%` in `165.6s`, 3 SFX cues).

---

## Live `180s` `B2` Verification & Visual Frame Inspection

### End-to-End `180s` Telemetry Summary (`B2`, `renderer=remotion`)

1. **Pre-fix baseline discovery (`2026-12-19_20-23-16` & `2026-12-19_21-04-00`):**
   - Initially `VisualDirector` hit `16_000`-token adaptive-reasoning cutoffs across chapters (`$0.82` plan), yielding `2/41` (`5%`, `$0.5934` stills) -> `11/51` (`22%`, `$0.6237` stills) diagrams. Raising `visual-director` `maxOutputTokens` to `32_000` and tightening `schema-prompt.ts` total word caps + concise fallback `stillPrompt`s eliminated truncation/downgrade waste and dropped plan cost to `$0.5570–$0.5964`.
2. **Primary `180s` `B2` Run (`2026-12-19_23-04-13` -> `$0.00` Replay `2026-12-20_07-59-16` -> Review `2026-12-20_08-10-28` -> Surgical Repair Round 1 `2026-12-20_08-16-49`):**
   - **Beat & Visual Mix (`47` beats, `183.0s`):**
     - `'motion-diagram'`: **`18 / 47` (`38.3%`)** covering all 5 primitives + light & dark tones (`chamber-and-barrier` ×7, `dynamic-chart` ×3 incl. `0:12` dark tone, `system-flow` ×3, `corridor-motion` ×3 incl. `2:8` `"Arms swing out"`, `sequenced-matrix` ×2).
     - `'ai-still'`: `20 / 47` (`42.6%`); `'editorial-card'`: `5 / 47` (`10.6%`); `'generative-video'`: `4 / 47` (`8.5%`, playback rates `0.80x`–`1.00x`).
   - **Curated SFX (`$0.00`):** `12` library SFX cues scheduled cleanly on `motion-diagram` transitions (`mechanism`, `card-tick`, `ambient-transition`) and reveal/chapter beats.
   - **Spend Comparison vs Baseline (`~$2.39`):**
     - Upstream script stage cost (reused approved `478`-word `B2` script from `2026-12-19_21-39-05`): `$0.3055` (`intake=$0.0168`, `storyArchitect=$0.0716`, `script+critic=$0.2171`).
     - `planUsd` (`23-04-13`): `$0.5964` (cache read `15,526` tokens); `ttsUsd`: `$0.5112`; `transcriptionUsd`: `$0.0111`; `sfxUsd`: `$0.0040`; `stillsUsd`: `$0.4656` (down from `$0.5934`/`$0.6237` low-diagram runs; parallel run `22-32-12` with `19` diagrams hit `$0.3872` stills); `aiVideoUsd`: `$0.4800` (`16s`). `video_review`: `$0.0687` (`08-10-28`).
     - Pre-repair end-to-end cost (`22-32-12` `plan->video_review` `$2.0155` + `$0.3055` script): **`$2.3210`** (`< $2.39` baseline); `23-04-13` (`$2.0683` plan+video) + review (`$0.0687`) + script (`$0.3055`): **`$2.4425`** (`< $2.50` cap).
   - **Deterministic Gates (`08-10-28` & `08-16-49`):** **8/8 PASS** (`ffprobe_stream`, `ebur128_loudness` `-14.0 LUFS`, `ebur128_true_peak` `-1.50 dBTP`, `audio_timeline`, `audio_qa`, `technical_evidence`, `sfx_audibility` `12 cues`, `video_clip_pacing` `4 clips <= 0.80x`).

### Visual Frame Inspection (`ffmpeg` Extracted PNGs Reviewed via `read_file`)

- Inspected `t=start` and `t=end` PNGs across runs (`21-04-00`, `21-39-05`, `07-59-16`, and repaired `08-16-49/output-r1.mp4`):
  - `chamber-and-barrier` (`1:7` `"Solid dam blocks the tide"`, `1:11` `"Open for tides, closed for surges"`): crisp zones, non-overlapping labels, datum/flow particles advance smoothly.
  - `dynamic-chart` (`0:12` dark tone `"Lives lost"` `0 -> 1836`; repaired `0:11` `"Land flooded"` `Over 18 -> Over 2,000`): verified post-fix spaced prefix `"Over 2,000"`, comma formatting, and full completion by `0.70` hold.
  - `corridor-motion` (`2:8` `"Arms swing out"`): opposing dual `swing-arm-pair` gates pivot symmetrically from parked bank positions (`~65°`) to flush centerline closure (`"Arms: Sealed"`) with approaching ship halted safely inside the corridor. Also fixed inside-track edge-label overlap (`"North Sea"`/`"Rotterdam"`) and reverse-direction chevron rotation caught on earlier inspection.
  - `system-flow` & `sequenced-matrix`: clean node state progression, visible row-0 entrance, zero overlapping labels.

### `MultimodalCritic` (`gemini-3.8-flash`) Outcome & Blocking Findings

- **Motion Diagrams (`18/18`):** In `08-16-49` Round 1 (`cardLegibility: 8`, `hookPull: 8`, `musicSfxBalance: 8`, rationale citing *"clean motion diagrams and well-timed SFX"*), **0/18 `motion-diagram`s had any Critic defect** after repairing `0:11`'s `Over 2,000` counter format and re-directing `2:8` to `corridor-motion` `swing-arm-pair`.
- **Why `overallPass` Remained `false` (`verdict: 'surgical_fix'`) on `08-16-49`:** Four unrelated upstream non-diagram asset defects triggered blocking Critic flags:
  1. `0:12` (`audio_line`): ElevenLabs TTS phonetically stumbled on `"1,836 people"` even after Round 1 chapter audio repair (`extractSpokenTokenReplacements` / TTS pronunciation of 4-digit comma numbers).
  2. `1:3` & `1:6` (`still`): Flux still generator produced a 4-panel contact-sheet grid collage instead of a single unified illustration.
  3. `1:10` & `2:9` (`video_clip`): Veo 4s video generation failed to depict downward gate motion (`1:10`) and animated water over a multi-panel keyframe (`2:9`).
- Re-running another full `$2.35+` live cycle solely to re-roll stochastic TTS/Flux/Veo outputs was halted to avoid wasted spend once all 18 `motion-diagram`s and deterministic gates verified cleanly.

---

## Deviations from Spec

1. `studio/src/editorial-cards/{layout,index}.ts` did not need edits because the requested helpers (`computeMainCardBox`, `getCardSafeZones`, `wrapWordsDeterministic`) were already exported in `e21c4fe`. Imported directly from `../editorial-cards/layout` to keep `@napi-rs/canvas` excluded from Remotion code paths.
2. Raised `visual-director` `maxOutputTokens` from `16_000` to `32_000` in `studio/src/llm/registry.ts` and `timeoutInMilliseconds` from default `30_000` to `120_000` in `studio/src/remotion/render.ts` after live telemetry showed adaptive thinking (`5.5k–10.9k` tokens) and headless Chromium video frame seeks exceeding the prior defaults on 180s chapters.
3. Live `180s` verification reused the approved `478`-word `B2` script (`2026-12-19_21-39-05`) via `--from-stage plan` after two fresh script draws aborted fail-fast at the length/cold-reader gate (`519–531` words), and recovered Remotion rendering from `23-04-13`'s persisted assets via `--render-only` (`07-59-16`) before Round 1 surgical repair (`08-16-49`). Final Gemini Critic left `overallPass: false` exclusively due to non-diagram upstream TTS/Flux/Veo defects (`0:12`, `1:3`, `1:6`, `1:10`, `2:9`).

---

## Sign-Off & Hard Rule 6 Check

- **Task Objective:** Engine, 4-domain/negative tests, pipeline integration, and 18/18 live `B2` motion diagrams verified cleanly; upstream non-diagram `B2` `overallPass: true` left open (documented honestly above).
- **Moratorium Compliance (`AGENTS.md`):** Followed (legacy renderers, `state-machine.ts`, `app/`, and frozen channels untouched).
- **Hard Rule 6 (`origin/main` sync):** Fetched `origin` (`HEAD..origin/main` empty; `e21c4fe` current); `git diff --name-only origin/main...HEAD -- docs/` checked prior to marking PR ready.
- **Ready for Integration:** Yes (pending founder review of upstream `B2` TTS/Flux/Veo pass gate).
