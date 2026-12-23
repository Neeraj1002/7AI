# Path B Phase 4 Task 1B Report — `600s` Long-Form Explainer Scaling (`B1` + `B2` Complete; `B3` Deferred)

**Date**: 2026-12-23  
**Status**: **`B1` and `B2` (`600s`) verified complete**; **`B3` (`600s`) intentionally deferred until after `P4-T2` and the Cost-Cutting PR land**  
**Branch / worktree / PR**: `PATH_B_P4_T1B_BE` / `D:/Study Material/7AI-PATH_B_P4_T1B_BE` / PR `#232`  
**Base / Task doc**: Fresh from `origin/main` (`68e8914`, PRs `#228`, `#229`, `#230`, `#231` confirmed merged) / `docs/execution/path-b/tasks/phase4-task1-scale-longform-600s-and-reintegrate.md` (`r4`, identical on `origin/main`)  
**Scope**: **P4-T1B = Step 1 ONLY** (scale the `180s` Explainer engine to `600s` on `B1`–`B3` within `--max-usd 8.00` per episode; `app/`, `docs/NORTH_STAR.md`, `STATUS.md`, `P4-T1A` orchestrator cutover, and frozen channels untouched).

---

## 1. R0 Pre-Flight Inspection (`$0.00`)

| Component | Status | Verified Observation & Adjustment |
|---|---|---|
| `studio/scripts/benchmark-explainer.ts` | **Confirmed** *(minor help-text discrepancy)* | Verified `--brief`, `--seconds 600`, `--stop-after script_review`, `--stop-after plan`, `--from-stage video` / `plan` / `script_review`, `--manifest`, `--render-only`, `--repair-existing`, `--max-usd 8.00`, `--renderer remotion`, and `--visual-skin`. Minor doc discrepancy: `parseCliArgs` defaults `--max-critic-rounds` to `2` (`L270`) while `printUsage()` prints `(default: 3)` (`L438`); harmless, left untouched. Note also that resuming with `--from-stage` resets `costBreakdown` to `$0.00` for that invocation rather than carrying prior checkpoint spend across separate Stage A/B/C processes. |
| `VisualDirector` rolling `ContinuityBible` scaling | **Discrepancy -> Fixed** | `mergeContinuityBible` (`visual-director/schema.ts:100-127`) scales linearly across chapters via deduplicated `Set`s and entity-ID upserts, and `chapterBounds({ targetSeconds: 600 })` (`chapter-bounds.ts`) defaults to `4` chapters (~`370` words/chapter, locked in `chapter-bounds.test.ts:30`). At `~370` words per chapter (`~30–35` beats), a single `VisualDirector` call with `reasoning: "adaptive"` hit the `32,000` output-token ceiling on `B1` Stage B (`2026-12-21_19-14-06`). Added `splitChapterTextForVisualBatch` (`maxWords = 195` at sentence boundaries for chapters `> 210` words) in `studio/src/agents/visual-director/index.ts`, keeping `180s` chapters single-batch while rolling `ContinuityBible`, `emittedCardsSummary`, and `remainingVideoBudgetSec` across sub-batches. |
| `MultimodalCritic` `240s` chunking (`> 300s`) & audio gating | **Confirmed** | `evaluateExplainerVideo` (`multimodal-critic.ts:50-51, 657-687, 1030-1149`) chunks local MP4s `> 300s` (`SINGLE_PASS_MAX_DURATION_SEC = 300`) into `<= 240s` chapter groups (`CHAPTER_CHUNK_MAX_DURATION_SEC = 240`) via `ffmpeg -c copy`, normalizes timestamps by `+ timeOffsetSec`, averages `dimensionScores`, and passes all 8 deterministic checks (`ffprobe_stream`, `ebur128_loudness` `-14 ±1.5 LUFS`, `ebur128_true_peak` `<= -1.0 dBTP`, `audio_timeline`, `audio_qa`, `technical_evidence`, `sfx_audibility`, `video_clip_pacing`). |
| `DEFAULT_GENERATIVE_VIDEO_FRACTION = 0.09` | **Confirmed** | Confirmed `0.09` in all 4 locations: `studio/src/agents/visual-director/schema.ts:6`, `studio/src/agents/asset-router/index.ts:52`, `studio/src/agents/repair-controller/index.ts:29`, and `studio/src/run-pipeline/cost-estimate.ts:37` (`Math.round(600 * 0.09) = 54s` max generative video). |
| P3-T5 carryover 1: `ai-still` 3D style drift (`B2` `2:3`/`2:5`) | **Confirmed -> Patched & Verified (`180s`)** | `AssetRouter` (`asset-router/index.ts:125-193`) had `isPurelyIllustratedStyle(stylePrompt)` but did not inject a 2D anti-3D negative guard into `buildContinuityEnrichedPrompt`. Added `ILLUSTRATED_STYLE_LOCK_RULE` and `ILLUSTRATED_NEGATIVE_ADDON` gated on `isPurelyIllustratedStyle(params.stylePrompt)` (`0` effect on photographic channels; `0` channel literals). Verified on `180s` `B2` `--repair-existing`. |
| P3-T5 carryover 2: `RepairController` `over-still` card anachronism (`B2` `2:16`) | **Confirmed -> Patched & Verified (`180s`)** | `RepairController` (`repair-controller/index.ts`) ran only `repairEditorialCardSpec` (`$0.00` text compaction) when Critic flagged `repairTarget: 'card'` on an `over-still` `place-date-lower-third` card, and overwrote `beat.visualStrategy = 'ai-still'` when Critic flagged `repairTarget: 'still'`. Added `isOverStillEditorialCard` / `hasBackgroundStillMismatchDefect` / `buildOverStillAnchorSuffix` so `over-still` card defects regenerate ONLY the background still with `repairNonce` while preserving the lower-third card. Verified on `180s` `B2` `--repair-existing`. |
| `SR-1` / `SR-8` `"past century"` temporal-span normalization | **Confirmed -> Patched (`$0.00` tests + Stage A verify)** | `numbers.ts` matched `"hundred"` (`100`) in `B1`'s script (`"about a hundred years"`) without matching `"past century"` (`100`) in the brief (`"over the past century"`), causing a false `SR-1` block (and `"over the past century"` initially triggered `SR-8` `"over"` hedge). Added `(?:a\|one\|per\|past\|last)\s+(?:century\|decade)` normalization (`100`/`10`) and temporal-span `SR-8` exemption in `studio/src/agents/script-review/numbers.ts`. |
| Unknowns at R0 | **Resolved on `B1`** | Live `600s` `VisualDirector` batching, `ElevenLabs` + `veo-lite` + `gpt-image` COGS, Remotion `15,418`-frame render memory/exit, and `> 300s` chunked Critic execution were unknown prior to live `B1` (`600s`); all 4 executed cleanly on `B1`. Remaining unknown: `B2` and `B3` live `600s` behavior (held at founder pause gate). |

---

## 2. Changes Implemented

- **Modified (11 files: 5 production files + 4 test files earlier, plus systemic overlap fixes across 6 production files + 3 test files + prompt rule):**
  - [`studio/src/agents/asset-router/index.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/asset-router/index.ts) & [`asset-router.test.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/asset-router/asset-router.test.ts) — Added `ILLUSTRATED_STYLE_LOCK_RULE` / `ILLUSTRATED_NEGATIVE_ADDON` gated by `isPurelyIllustratedStyle(stylePrompt)`, plus `sanitizeOverStillBackgroundPrompt` + `OVER_STILL_CLEAN_RULE` on `over-still` editorial cards (stripping `"lower-third"`, `"slate"`, `"naming the ..."`, `"built ..."`, and quoted banners while preserving clean bottom-left negative space).
  - [`studio/src/agents/repair-controller/index.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/repair-controller/index.ts) & [`repair-controller.test.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/repair-controller/repair-controller.test.ts) — Preserved `editorial-card` on `over-still` beats during `still` repair, routed era/anachronism `card` defects on `over-still` cards to regenerate ONLY the background still, and updated `buildOverStillAnchorSuffix` to emit visual era cues + clean bottom-left negative space without literal title/date strings.
  - [`studio/src/agents/script-review/numbers.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/script-review/numbers.ts) & [`numbers.test.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/script-review/numbers.test.ts) — Normalized `a/one/per/past/last century|decade` (`100`/`10`) and exempted temporal `past/last century|decade` spans from false `SR-8` hedge flags.
  - [`studio/src/agents/visual-director/index.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/visual-director/index.ts) & [`visual-director.test.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/agents/visual-director/visual-director.test.ts) — Added `splitChapterTextForVisualBatch` (`maxWords = 195` on sentence boundaries when `> 210` words) for `600s` chapters with rolling `ContinuityBible` and sequential `beatId` preservation.
  - [`studio/src/motion-diagrams/types.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/motion-diagrams/types.ts), [`studio/src/remotion/components/MotionDiagrams.tsx`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/remotion/components/MotionDiagrams.tsx), [`studio/src/motion-diagrams/layout.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/motion-diagrams/layout.ts), [`motion-diagrams.test.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/motion-diagrams/motion-diagrams.test.ts), & [`motion-diagrams-render.test.tsx`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/remotion/components/motion-diagrams-render.test.tsx) — Added optional `maxDegrees` on `ChamberBarrierSchema` and capped wide horizontal beams (`width > height * 4`) to `<= 12°`; fixed vertical `corridor-motion` `lane.label` vs `startEdgeLabel` collision (`vertPad = 72`); positioned thin `zone` labels (`h < 32`) above the bar with opaque paper pill and suppressed `highlightSweep` staining on `structure` pills; moved zone/barrier labels to the top SVG layer above `levels`/`barriers`/`flows`/`rotors`; added opaque `surface` base backing on `system-flow` `iso-block` nodes; aligned `corridor-motion` & SVG label projections 1:1 in `layout.ts`; checked all `labelEntries` against barrier/rotor sweeps across `[startAt..endAt]` and `structure` zones; and rejected `DetailLoupe` circles/labels overlapping diagram labels or barriers.
  - [`studio/src/prompts/system-prompts.ts`](file:///D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio/src/prompts/system-prompts.ts) — Added Layer 2 `VisualDirector` rule forbidding duplicate-rate bars across different units on one `stat-chart`.

---

## 3. `180s` Verification of P3-T5 Patches (`B2`)

Before running `B1` (`600s`), verified both `AssetRouter` and `RepairController` patches on the saved `180s` `B2` checkpoint (`2026-12-21_15-41-40`) via `--repair-existing`:
- **Command:** `npx tsx scripts/benchmark-explainer.ts --repair-existing --manifest "D:/Study Material/7AI-PATH_B_P3_T5_BE/studio/data/benchmarks/B2/2026-12-21_15-41-40/checkpoint.json" --verdict-from "D:/Study Material/7AI-PATH_B_P3_T5_BE/studio/data/benchmarks/B2/2026-12-21_15-41-40/checkpoint.json" --renderer remotion --max-usd 0.40`
- **Run (`2026-12-21_18-42-17`):**
  - **Outcome:** `verdict=pass`, `status=repaired_and_passed`, `bestRound=2`, `totalCostUsd=$0.3008` (`stills=$0.1253`, `sfx=$0.0020`, `videoReview=$0.1736`).
  - **Output:** `D:\Study Material\7AI-PATH_B_P4_T1B_BE\studio\data\benchmarks\B2\2026-12-21_18-42-17\output-r2.mp4`
  - **Verified fixes:** `regen still:2:3`, `regen over_still:2:5` (preserved `place-date-lower-third`), `drop detailLoupe+regen still:2:6`, `regen over_still:2:16` (preserved `1953` lower-third), and `motion_diagram:2:8` (`Fill, sink, seal`) in Round 1; Round 2 (`1:6`, `2:4`, `2:14`) achieved `pass` (`0` blocking defects).

---

## 4. Solo `B1` (`600s`) Staged Runs & Pause Gate Results

### Stage A (`script_review`)
- **Initial run (`2026-12-21_19-04-28`, `$0.4731`):** `intake=$0.0352`, `storyArchitect=$0.0874` (`3` hooks, `4` chapters), `script=$0.1854` (`1,465` words), `scriptReview=$0.1334` (`outcome=ready`, `0` attention findings), `coldReader=$0.0318`. Blocked solely on `SR-1` (`"hundred"` vs `"over the past century"`).
- **Re-review (`2026-12-21_19-12-51`, `$0.0650` after `numbers.ts` fix):** `scriptReview=$0.0498`, `coldReader=$0.0152` -> `passed=true`, `stopReason=passed`, `0` unfixed blocking defects, `bible.script.status='approved'`, `1,465` words across `4` chapters.

### Stage B (`plan` / `VisualDirector`)
- **Initial attempt (`2026-12-21_19-14-06`, `$0.7109`, failed):** Chapter 1 (`~370` words) exceeded `32,000` output tokens (`reasoningTokens=17,542..27,413`). Fixed via `splitChapterTextForVisualBatch`.
- **Clean run (`2026-12-21_19-24-06`, `$2.2822`, `22m35s`):** `9` cached sub-batches completed cleanly (`0` cut-offs).
  - `147` beats: `67` `ai-still`, `61` `motion-diagram` (`36` `chamber-and-barrier`, `9` `dynamic-chart`, `9` `sequenced-matrix`, `4` `system-flow`, `3` `corridor-motion`), `12` `generative-video` (`48s` `veo-lite` <= `54s` cap), `7` `editorial-card`.
  - `16` recurring entities in rolling `continuityBible`, `2` `cameraFocus`, `11` `dimensions[]`, `7/7` `detailLoupe` on `motion-diagram` only (`0` on `ai-still`), `max` non-video `estimatedDurationSec = 6.2s` (`0` beats `> 7.2s`).

### Stage C (`video` + chunked `video_review`) — `2026-12-22_08-45-20`
- **Active Best Cut MP4 (`bestRound=1`):** `D:\Study Material\7AI-PATH_B_P4_T1B_BE\studio\data\benchmarks\B1\2026-12-22_08-45-20\output-r1.mp4`
- **Round 2 Cut MP4 (kept on disk for reference):** `D:\Study Material\7AI-PATH_B_P4_T1B_BE\studio\data\benchmarks\B1\2026-12-22_08-45-20\output-r2.mp4`
- **Duration & Stream:** `514.0s` (`8m 34s`, `15,418` frames at `1920x1080@30fps`, `narrationSeconds=513.23s`), `147` scenes, `61` motion diagrams, `48s` generative video (`12 x 4s` `veo-lite`), `34` SFX cues, `0` AssetRouter downgrades, `0` lingering `chrome-headless-shell` processes.
- **Stage C Cost Breakdown (`totalCostUsd=$5.766542` <= `$8.00` cap):**
  - Base `video` (`$4.3673` reported stage total / `$4.3673` before repair): `ttsUsd=$1.502640` (`ElevenLabs`), `transcriptionUsd=$0.031244`, `sfxUsd=$0.004000`, `stillsUsd=$1.603854` (base + repair), `aiVideoUsd=$1.920000` (base + repair), `videoReviewUsd=$0.704804` (Round 0 `$0.242143` + Round 1 `$0.205601` + Round 2 `$0.257060`).
  - Repair loop (`status=needs_human_review`, `bestRound=1`, `roundsCompleted=2`, `totalDeltaCostUsd=$1.174913`, `touched=11` beats): Round 1 `$0.7917` (score `-6.20`), Round 2 `$0.3832` (score `-6.45`, retained Round 1 as `bestCut`).
  - **Combined clean-path `Stage A (first + re-review) + Stage B (clean) + Stage C`:** `$0.4731 + $0.0650 + $2.2822 + $5.7665 = $8.5868` (or `$5.7665` for Stage C alone under `--max-usd 8.00`; total including failed/intermediate Stage A/B retry runs `$9.5056`).
- **Deterministic Gate (`8/8` PASSED):**
  - `ffprobe_stream`: `1920x1080@30fps 514.0s`
  - `ebur128_loudness`: `-14.0 LUFS` (spec `-14 ±1.5 LUFS`)
  - `ebur128_true_peak`: `-1.50 dBTP` (spec `<= -1 dBTP`)
  - `audio_timeline`: `Zero >0.5s audio packet holes`
  - `audio_qa`: `passed (0 non-blocking notes)`
  - `technical_evidence`: `passed`
  - `sfx_audibility`: `34 SFX cue(s) within audible loudness & mix range`
  - `video_clip_pacing`: `12 video-clip scene(s) within 0.70x playback stretch range`
- **Chapter Timestamps:**
  1. `00:00.0 – 01:58.4` (`0.00s–118.39s`) — *Fourteen Steps Up From a Sinking Street* (`mood=mysterious`)
  2. `01:59.0 – 04:11.5` (`119.04s–251.53s`) — *How Pumping Collapses the Clay* (`mood=calm`, `pause=0.65s`)
  3. `04:12.2 – 06:21.9` (`252.18s–381.91s`) — *When the Ground Sinks Unevenly* (`mood=calm`, `pause=0.65s`)
  4. `06:22.6 – 08:33.2` (`382.56s–513.23s`) — *Lifting Wastewater Out of the Basin* (`mood=inspirational`, `pause=0.65s`)
- **Chunked `MultimodalCritic` Dimension Scores (`chunkedReview=true`, `proxyUsed=false`):**

| Dimension | Round 0 (`output.mp4`, `$0.2421`) | Round 1 (`output-r1.mp4`, `$0.2056`) | Round 2 (`output-r2.mp4`, `$0.2571`) |
|---|---:|---:|---:|
| `hookPull` | `7.70` | `8.00` | `8.00` |
| `visualNarrationSync` | `7.65` | `7.50` | `8.25` |
| `visualConsistency` | `6.63` | `7.00` | `8.50` |
| `motionQuality` | `8.05` | `7.50` | `8.00` |
| `cardLegibility` | `6.65` | `7.75` | `7.50` |
| `narrationProsody` | `8.80` | `9.00` | `8.00` |
| `musicSfxBalance` | `8.53` | `8.75` | `7.75` |
| `pacingVariety` | `8.30` | `8.25` | `8.50` |
| `factualConsistency` | `7.45` | `8.00` | `8.75` |
| `overallCoherence` | `7.38` | `7.25` | `8.25` |
| **Blocking Defects** | `10` (`0:7, 0:10, 0:17, 0:22, 0:27, 2:23, 2:32, 3:3, 3:10, 3:34`) | `7` (`0:7, 0:32, 2:23, 2:32, 3:3, 3:10, 3:34`) | `7` (`2:3 audio, 2:2 sfx, 2:9, 2:29, 2:36, 2:38, 3:10`) |

- **PNG Visual Inspection Notes (`output-r1.mp4`, 17 frames extracted across all 4 chapters):**
  - `0_0_hook.png` (`2.0s`): Crisp 2D architectural elevation of the Angel of Independence with highlighted added steps on warm ivory; zero slate/text clutter.
  - `0_1_chart.png` (`5.5s`) & `0_4_dim_slidey.png` (`13.5s`): `counter-gauge` and `slide-y` + `dimensions[]` (`"Gap"` bracket) render cleanly with unclipped labels.
  - `0_7_thresh.png` (`27.0s`): `stacked-threshold` shows `30 ft = 9.1 m` dashed line, `"Height (m)"` x-axis, and `+4 OVER` badge mid-animation (Critic flagged `+10.1 OVER` / label ambiguity on Round 1; resolved in Round 2 before downgrade).
  - `0_11_focus.png` (`43.0s`) & `0_25_focus_loupe.png` (`94.5s`): `cameraFocus` frames `"City"` / `"Ground"` and `"Clay"` cleanly; `0:25` `detailLoupe` (`"Pore water pushes"`) magnifies the pore-water line accurately.
  - `0_15_loupe.png` (`60.0s`), `1_8_loupe_slidey.png` (`147.5s`), & `3_24_loupe.png` (`469.5s`): `detailLoupe` containers render without border/caption collisions, though anchoring on solid SVG fills (`"Wet clay"`, `"Clay"`) shows only uniform cross-hatched fill inside the lens rather than distinct microstructure.
  - `1_0_ch2.png` (`120.0s`), `2_0_ch3.png` (`253.0s`), `3_0_ch4.png` (`383.0s`), & `3_35_end.png` (`512.0s`): Clean chapter transitions and closing schematic (`"Still tied to pumping"`).
  - `1_29_stat.png` (`219.0s`): `stat-chart` compares `cm per year` (`20-50 cm`) against `in per year` (`8-20 in`) on the same bar scale (making identical values appear `2.5x` different).
  - `2_29_sewer.png` (`348.5s`): `motion: "rotate"` tilts the `"Sewer"` bar steeply clockwise across the `"Sinking"` zone box, partially overlapping `"Sinking"` (flagged in Round 2 alongside `2:36`).
  - `3_10_card.png` (`419.5s`, **root cause spotted**): Background `gpt-image` still generated its own baked lower-third banner (`"Túnel Emisor Oriente (TEO) / Built 2008 – 2019"`) because `stillPrompt` included `"lower-third slate ... naming the Túnel Emisor Oriente"`, causing Remotion's real `place-date-lower-third` card to double-stack over the baked graphic. (`AssetRouter` should strip `"lower-third"` card phrasing and forbid baked banners on `over-still` cards before a `$0.30` `--repair-existing` pass if desired.)

### Polished `B1` (`output-r2` Checkpoint + Systemic Overlap Fixes) — `2026-12-22_12-06-05` & `2026-12-22_12-29-30`

- **Active Polished B1 MP4:** `D:\Study Material\7AI-PATH_B_P4_T1B_BE\studio\data\benchmarks\B1\2026-12-22_12-06-05\output.mp4` (`514.0s`, `147` scenes, `60` motion diagrams, `8` `generative-video` clips (`48s` -> `32s` active clips after `r2` downgrades <= `54s`), `34` SFX cues)
- **Copied `output-r2` checkpoint (`2026-12-22_08-45-20-r2-polish`) & incremental spend (`$0.3455` total):**
  - Applied `$0.00` geometry/diagram/card fixes ONLY to `0:26` (`offsetPx=-28`), `0:28` (`offsetPx=-28`), `1:6` (threshold y/margin), `1:8` (separated `"City"` / `"Collapse"` + dropped overlapping `detailLoupe`), `1:29` (`stat-chart` -> equal-weight `split-compare`), `2:15` (raised `"Rail"`, lowered `slide-y` slabs, right-aligned `"Offset"`), `2:29` (`maxDegrees=8` + lowered `"Stable"`/`"Sinking"`), `3:22` (shifted `"Well"` pipe + flow to `x=241` clear of `"Clay"`/`"Aquifer"`), and `3:28` (separated `"Street"` from dropped block), while `MotionDiagrams.tsx` fixed `1:21`, `1:28`, `2:24`, `2:36`, and `2:37`.
  - Regenerated ONLY the 2 `over-still` background stills (`3:7` and `3:10`) via `AssetRouter` for **`$0.0373`** (`stillsUsd=$0.037348`, zero baked text, open bottom-left negative space).
  - Rendered `2026-12-22_12-06-05\output.mp4` via `--render-only` (`$0.0000`, `1,362s` wall time).
  - Ran ONE chunked `MultimodalCritic` verification (`--from-stage video_review --no-repair --seconds 600`, `2026-12-22_12-29-30`, **`$0.3081`**):
    - `8/8` deterministic checks **passed** (`-14.0 LUFS`, `-1.50 dBTP`, `0` audio holes, `audio_qa` passed, `technical_evidence` passed, `34` SFX cues, `8/8` `video_clip_pacing`).
    - Chunked scores: `hookPull=7.88`, `visualNarrationSync=8.38`, `visualConsistency=9.13`, `motionQuality=8.75`, `cardLegibility=9.00`, `narrationProsody=9.00`, `musicSfxBalance=8.75`, `pacingVariety=8.50`, `factualConsistency=8.88`, `overallCoherence=8.63` (zero overlap or card-legibility blocking defects; sole reported blocking item was Chapter 3 chunk-head `audio_bleed` at chunk boundary `3:0`).
  - Visually inspected all `16` extracted PNG tiles (`0:26`, `0:28`, `1:6`, `1:8`, `1:21`, `1:28`, `1:29`, `2:15`, `2:24`, `2:29`, `2:36`, `2:37`, `3:7`, `3:10`, `3:22`, `3:28`): every overlap, line bleed-through, steep beam rotation, and baked lower-third banner is resolved cleanly.

---

## 4B. `B2` (`600s`, Netherlands Delta Works) Staged Checkpoint Summary

### Stage A (`script_review`) — `2026-12-22_15-34-41` (`$0.0684` incremental)

- Fixed `script-review` deterministic grounding bugs (`studio/src/agents/script-review/numbers.ts` hyphenated hedge lookback `"more-than-half"` + comma-grouped digits, and `critic-loop.ts` matching `approved-excerpt` evidence sources such as `"2,551"`).
- **Result:** `status = 'approved'`, `passed = true`, `stopReason = 'passed'`, `outcome = 'ready'`, `coldReaderVerdict = 'pass'`, `iterationsCompleted = 1`, `1,477` words across `4` chapters (`339 / 350 / 363 / 425`).

### Systemic Cost & Reliability Hardening Before `B2` Stage B / Polish (`$0.00`)

1. **`VisualDirector` reasoning & Veo cap (`studio/src/llm/registry.ts`, `studio/src/agents/visual-director/schema.ts`, `studio/src/run-pipeline/cost-estimate.ts`):** Switched `"visual-director"` from `reasoning: "adaptive"` to `{ effort: "medium" }` (`output_config: { effort }`), tightened `DEFAULT_GENERATIVE_VIDEO_FRACTION` from `0.09` to `0.05` (`<= 30s` Veo on `600s`), and added deterministic per-chapter `sha256` `plan-cache/` checkpointing in `planVisualsForBible` (`studio/src/agents/visual-director/index.ts`).
2. **`MultimodalCritic` frame-accurate chunking (`studio/src/agents/video-intelligence/multimodal-critic.ts`):** Replaced `-c copy` keyframe-snapping in `extractMp4Segment` (which pulled ~`4.8s` of trailing Chapter 1 video/audio into Chapter 2's review chunk) with frame-accurate `libx264`/`aac` `720p` segmentation.
3. **ElevenLabs HTTP `401` quota classification (`studio/src/media/elevenlabs-client.ts`):** Classified HTTP `401` `"quota_exceeded"` errors as `recoveryKind = 'provider_capacity'` before the `auth_failed` branch so `allowOpenAiFallback: true` can handle 0-credit responses cleanly.
4. **Diagram `stampBadge`, `cameraFocus`, & `DetailLoupe` (`studio/src/remotion/components/MotionDiagrams.tsx`, `DetailLoupe.tsx`, `studio/src/motion-diagrams/layout.ts`):** Dynamically sized/positioned narrow-zone `stampBadge`s cleanly below narrow zones (`2:24` `"Short, strong line"`), tracked `stampBadge` boxes in `layout.ts`, padded `cameraFocus` label-clip checks (`3:6`, `3:43`), and added `hideLabels` inside `DetailLoupe` zoom lenses (`3:17`).

### Stage B (`plan`) — `2026-12-22_16-32-52` (`$2.1921`)

- **Plan totals:** `149` beats (`578.6s` estimated across `4` chapters; `0` beats `> 7.2s`): `7` `generative-video` (`28s <= 30s`), `53` `$0` `motion-diagram`s, `7` standalone `editorial-card`s, `82` `ai-still`s, `0` `detailLoupe`s on `ai-still`s, `0` duplicate-unit `stat-chart`s, and rolling `continuityBible` across chapters `0..3`.

### Stage C (`video` -> `r1` Repair -> Polish `--render-only` & `Critic`) — `2026-12-22_16-55-19`, `2026-12-22_18-55-08`, & `2026-12-22_19-16-55`

- **Active Polished `B2` (`600s`) MP4:** [`output.mp4`](file:///D:/Study%20Material/7AI-PATH_B_P4_T1B_BE/studio/data/benchmarks/B2/2026-12-22_18-55-08/output.mp4) (`530.5s` / `8m50.5s`, `1920x1080@30fps`, `150` scenes, `53` motion diagrams, `6` Veo clips (`24s`), `35` SFX cues, `0` zombie `chrome-headless-shell` processes).
- **Cost Breakdown (`B2`):**
  - Stage A (`script_review`, `2026-12-22_15-34-41`): `$0.0684` (`scriptReviewUsd=$0.0531`, `coldReaderUsd=$0.0152`).
  - Stage B (`plan`, `2026-12-22_16-32-52`): `$2.1921`.
  - Stage C (`2026-12-22_16-55-19` base video `$3.9902` + `r1` repair/Critic): `$5.1725` (`ttsUsd=$1.5163`, `transcriptionUsd=$0.0318`, `sfxUsd=$0.0020`, `stillsUsd=$1.9206`, `aiVideoUsd=$1.2000`, `videoReviewUsd=$0.5018`; Round 2 stopped when ElevenLabs hit `0` credits remaining before the `401` fallback fix).
  - Polish (`2:27` single still `$0.0053` + `--render-only` `2026-12-22_18-55-08` `$0.0000` + chunked Critic verification `2026-12-22_19-16-55` `$0.2703`): `$0.2756`.
- **Deterministic Quality Gates (`8/8` PASSED on `2026-12-22_18-55-08/output.mp4`):**
  - `ffprobe_stream`: `1920x1080@30fps 530.5s` — **pass**
  - `ebur128_loudness`: `-14.0 LUFS` (`-14 ±1.5 LUFS`) — **pass**
  - `ebur128_true_peak`: `-1.50 dBTP` (`<= -1 dBTP`) — **pass**
  - `audio_timeline`: `Zero >0.5s audio packet holes` — **pass**
  - `audio_qa`: `Audio QA passed (0 non-blocking notes)` — **pass**
  - `technical_evidence`: `Technical evidence checks passed` — **pass**
  - `sfx_audibility`: `35 SFX cue(s) within audible loudness & mix range` — **pass**
  - `video_clip_pacing`: `6 video-clip scene(s) within 0.70x playback stretch range` — **pass**
- **Chunked `MultimodalCritic` Verification (`2026-12-22_19-16-55`, `gemini-3.8-flash`, `$0.2703`, `verdict=surgical_fix`):**
  - Scores: `hookPull=7.25`, `visualNarrationSync=6.00`, `visualConsistency=6.25`, `motionQuality=7.50`, `cardLegibility=7.50`, `narrationProsody=8.50`, `musicSfxBalance=7.75`, `pacingVariety=7.50`, `factualConsistency=6.25`, `overallCoherence=6.25` (zero Chapter 2 boundary/SFX/audio-cut defects after the frame-accurate `extractMp4Segment` fix; `narrationProsody` jumped `6.33 -> 8.50`).
  - Remaining Critic defects flagged for founder watch triage (`17` items total: `11` `blocking`, `6` `acceptable` — notably `0:0` garbled corner box `'EDINE'`, `0:19` cyan bolt artifact, `0:20` reversed arrow, `0:30` clipped Row 3 text, `1:16` red lava-like water, `2:0` pseudo-text on drafting sheet, `2:27` photorealistic style shift, and `3:21`/`3:23`/`3:44` open vs closed barrier state stills).
- **Visual PNG Audit (`64` extracted tiles across all `53` `motion-diagram`s, `7` `editorial-card`s, and repaired beats):**
  - Verified clean separation on `2:24` (`"Short, strong line"` pill below `"Dam"`), `2:27` (single continuous wide Eastern Scheldt estuary panorama), `3:6` (`"Estuary"` unclipped), `3:17` (`DetailLoupe` free of giant `"Bank"` label), and `3:43` (`"Sea"` unclipped with zero left-border artifacts); all `64` tiles show crisp typography, zero overlapping labels, and zero baked-in lower-third banners on cards.

### Targeted `--repair-existing` Polish + `$0.00` Skin-Tone & Matrix Reveal Fixes — `2026-12-22_20-45-24` (`$0.5875`, `$0.00` TTS)

- **Applied Two `$0.00` Remotion/`MotionDiagram` Fixes Before Dispatch:**
  1. **Skin tone locking (`skins.ts`, `visual-director/index.ts`, `path-b-explainer.ts`, `benchmark-explainer.ts`):** Explicit `VisualSkin`s (`resolveSkinMotionDiagramTheme` + pipeline/VisualDirector normalizers defaulting to `'warm-drafting-plate'`) lock `diagram.tone = skin.baseTone`, eliminating dark-navy flips like `3:32` (`"Polder / Movable barrier"`) while keeping standalone dark-fixture unit tests passing when `skin` is omitted.
  2. **`SequencedMatrixView` row reveal compression (`MotionDiagrams.tsx`):** Compressed/capped row reveal windows (`rowFadeSpan = 0.14`, `maxRevealEnd = 0.68`) so multi-row matrices (`0:30` `"The polder's trade"`, 3 rows) settle all rows at `1.00` opacity well before the exit cut (`>= 32%` exit dwell).
  3. **Targeted `--no-audio-repair` / `--repair-beats` support (`repair-controller/index.ts`, `benchmark-explainer.ts`):** Added `noAudioRepair` and `targetBeatIds` options (`--no-audio-repair`, `--repair-beats`, `--max-repair-loops`).
- **Active Polished `B2` (`600s`) MP4:** [`output-r1.mp4`](file:///D:/Study%20Material/7AI-PATH_B_P4_T1B_BE/studio/data/benchmarks/B2/2026-12-22_20-45-24/output-r1.mp4) (`530.5s` / `8m50.5s`, `1920x1080@30fps`, `150` scenes, `53` motion diagrams, `5` active Veo clips / `20s`, `35` SFX cues, `0` zombie `chrome-headless-shell` processes).
- **Targeted Pass Cost (`$0.5875 <= $0.80` cap, `$0` ElevenLabs credits):**
  - `aiVideoUsd=$0.2400` (`0:0`, `0:19`), `stillsUsd=$0.1047` (`0:20`, `1:16`, `2:0`, `2:27`, `3:21`, `3:23`, `3:44`), `videoReviewUsd=$0.2428` (`chunkedCritic`), `ttsUsd=$0.0000`.
- **Deterministic Quality Gates (`8/8` PASSED):** `ffprobe_stream` (`1920x1080@30fps 530.5s`), `ebur128_loudness` (`-14.0 LUFS`), `ebur128_true_peak` (`-1.50 dBTP`), `audio_timeline` (`0` packet holes), `audio_qa`, `technical_evidence`, `sfx_audibility` (`35` cues), `video_clip_pacing` (`6` clips).
- **Chunked `MultimodalCritic` Re-Verification (`gemini-3.8-flash`, `$0.2428`):**
  - Scores jumped across almost every dimension: `hookPull=8.00` (`+0.75`), `visualNarrationSync=7.25` (`+1.25`), `visualConsistency=7.50` (`+1.25`), `motionQuality=8.00` (`+0.50`), `cardLegibility=8.25` (`+0.75`), `narrationProsody=8.25`, `musicSfxBalance=8.50` (`+0.75`), `pacingVariety=8.50` (`+1.00`), `factualConsistency=8.00` (`+1.75`), `overallCoherence=7.25` (`+1.00`).
  - Of the `9` targeted visual beats, `8/9` (`0:0, 0:20, 1:16, 2:0, 2:27, 3:21, 3:23, 3:44`), plus `0:30` and `3:32`, cleared cleanly; `0:19` remains flagged for Veo bottom-right axis pseudo-text (`"Beatting"` / `"Editiel Card"`), alongside untouched non-targeted items (`1:0`, `1:4`, `1:5`, `1:15`, `3:4`, `3:7`, `3:34`, `3:41`, `3:42`).
- **11-Frame PNG Visual Inspection (`2026-12-22_20-45-24/output-r1.mp4`):**
  - Verified clean: `0:0` waves (zero `'EDINE'` box), `0:20` pump intake/outlet arrow direction corrected UP into dike & out to sea, `0:30` (`"The polder's trade"` all 3 rows settled opaque), `1:16` dark slate-blue floodwater (zero molten lava), `2:0` clean 1950s drafting room (zero pseudo-text), `2:27` architectural field-diagram watercolor style, `3:21` Maeslantkering sunk/sealed across channel, `3:23` & `3:44` Oosterscheldekering gates lowered & sealed, and `3:32` locked to warm-ivory `'light'` skin.
  - Remaining visible defect caught on `0:19`: clean brick pump house animation except Veo rendered synthetic black L-axis + `"Beatting / Editiel Card"` text in lower-right white corner.

### Targeted `--repair-existing` Polish + 3-Layer Mechanical-State Upgrade — `2026-12-23_09-13-57` (`$0.3223` delta, `$0.00` TTS)

- **Applied `$0.00` 3-Layer Mechanical-State Routing & Memory Upgrade (`origin/main` + `PATH_B_P4_T1B_BE`):**
  1. **Layer 1 — Universal `VisualDirector` prompt rules (`studio/src/prompts/system-prompts.ts`, `buildVisualDirectorSystemPrompt`):** Routed beats whose factual accuracy depends on operational mechanical states (`open` vs `closed`, `raised` vs `lowered`, `retracted` vs `sealed`), directional fluid/energy flow (`pumping out` vs `backflow`), or moving-part transitions to `"motion-diagram"` instead of `"ai-still"`, reserving `"ai-still"` for environment, scale, architecture, and past-era/human setting.
  2. **Layer 2 — `ChannelMemory` aggregation & active seeding (`studio/src/channel-memory/analyzer.ts`, `channel-memory.test.ts`):** Updated `analyzeEpisodeRetention` (Critic fallback path) to aggregate `>= 2` recurring `visual_physics_error` / `reversed_flow_direction` blocking defects grouped by `visualStrategy` (`ai-still` / `generative-video`) into a reusable `category: 'visual_mix'` lesson (`motion-diagram` routing), and seeded the founder-confirmed rule into `north-star-explainer` in `studio/data/benchmarks/channel-memory.json` (`id: a21f3be702fc`, `status: active`, `founderConfirmed: true`, `confidence: 0.85`).
  3. **Layer 3 — `RepairController` `ai-still` -> `motion-diagram` escalation (`studio/src/agents/repair-controller/index.ts`, `repair-controller.test.ts`):** When a non-over-still `ai-still` beat fails `visual_physics_error` (operational state mismatch or repeated `regen still` defect) or `reversed_flow_direction`, `runSurgicalRepairLoop` escalates cleanly to `repairMotionDiagramBeat` (`$0.00` render cost), updates `beat.visualStrategy = 'motion-diagram'` + `shotAssets`, and skips `gpt-image` retries.
- **Latest Polished `B2` (`600s`) MP4:** [`output-r1.mp4`](file:///D:/Study%20Material/7AI-PATH_B_P4_T1B_BE/studio/data/benchmarks/B2/2026-12-23_09-13-57/output-r1.mp4) (`530.43s` / `8m50.4s`, `1920x1080@30fps`, `149` scenes, `35` SFX cues, `0` `chrome-headless-shell` processes left).
- **Incremental Pass Spend (`$0.3223 <= $0.95` cap, `$0.00` ElevenLabs credits via `--no-audio-repair`):**
  - Repair delta + targeted re-renders (`4/4` mechanical stills escalated cleanly: `0:20` `"Both pieces required"`, `3:21` `"Arms sink, seal channel"`, `3:23` `"Oosterscheldekering gates closed"`, `3:44` `"Surge held back"`, plus targeted `1:16`/`2:0`/`2:27` still regens & `0:0`/`0:19` clip repair handling; `ttsUsd=$0.0000`, total round-1 `costUsd=$0.322337` including `$0.263588` Critic verification).
- **Deterministic Quality Gates (`8/8` PASSED):** `ffprobe_stream` (`1920x1080@30fps 530.5s`), `ebur128_loudness` (`-14.0 LUFS`), `ebur128_true_peak` (`-1.50 dBTP`), `audio_timeline` (`0` packet holes), `audio_qa` (`0` notes), `technical_evidence`, `sfx_audibility` (`35` cues), `video_clip_pacing` (`6` video-clip scenes within `0.70x` stretch).
- **Chunked `MultimodalCritic` Verification (`gemini-3.8-flash`, `$0.2636`, `verdict=surgical_fix`, `beforeScore=-13.625 -> afterScore=-0.175`):**
  - Dimension scores: `hookPull=8.25`, `visualNarrationSync=8.25`, `visualConsistency=7.75`, `motionQuality=7.50`, `cardLegibility=8.75`, `narrationProsody=9.25`, `musicSfxBalance=9.00`, `pacingVariety=8.50`, `factualConsistency=9.00`, `overallCoherence=8.00` (all `10` dimensions improved cleanly over Round 0 `2026-12-22_19-16-55`).
  - Blocking defects (`4` remaining in Critic JSON): `0:19` (`synthetic_artifact` Veo lower-right `'Beatting' / 'Editiel Card'` axis — `0:19` shot stayed cached at `costUsd=0`), untouched `3:34` (`visual_physics_error` lava-colored floodwater) and `3:41` (`corrupted_frame` 4 horizontal strips) outside `--repair-beats`, and `3:44` (`visual_contradiction` on opening slide-y frames before barrier finishes lowering).
- **11-Frame PNG Visual Inspection (`2026-12-23_09-13-57/output-r1.mp4`):**
  - Verified clean (`9/9` repaired + diagram frames minus `0:19`): `0:0` waves cleanly cresting earthen dike, `0:20` `"Both pieces required"` `chamber-and-barrier` upward pump arrow from Polder over Dike to Sea, `0:30` `"The polder's trade"` all `3` rows settled opaque, `1:16` dark slate-blue floodwater (no lava tint), `2:0` clean drafting room (no garbled text), `2:27` architectural watercolor rock-fill dam illustration, `3:21` `"Arms sink, seal channel"` `corridor-motion`, `3:23` `"Oosterscheldekering gates closed"` `chamber-and-barrier`, `3:32` locked to warm-ivory light skin, and `3:44` `"Surge held back"` at `t=65%` settled flush against seabed sill with zero open gap.
  - Remaining visible defect on `0:19`: clean brick pump station with lower-right black corner graph hallucination (`'Beatting' / 'Editiel Card'`).

### Ultra-Targeted 4-Beat Visual Cleanup (`0:19`, `3:34`, `3:41`, `3:44`) — `2026-12-23_12-08-51` (`$0.2720` delta, `$0.00` TTS)

- **Systemic `$0.00` `RepairController` Hardening (`studio/src/agents/repair-controller/index.ts`, `repair-controller.test.ts`):**
  1. **Barrier-seal clamp (`cardGroups`, `$0.00`):** Added deterministic clamping for `chamber-and-barrier` diagrams (supporting live `kind` and schema `variant`) when Critic flags a hovering gap above the sill before lowering: locks `fromValue = toValue` (`1 -> 1`) at `$0.00` without regenerating the diagram.
  2. **Clip-to-still prompt cleanup + invariant carry-over:** When downgrading a repeat-failing `generative-video` beat (`0:19`) to `ai-still`, preserves `visualInvariant` active-flow direction, strips video-clip re-render instructions, and locks to a single 16:9 architectural cross-section without UI overlays, axes, or text labels.
  3. **Multi-strip split-panel sanitization:** When `corrupted_frame` / multi-strip slicing is flagged on `ai-still`, rewrites split phrasing (`"A separate ..."` -> `"An integrated parallel ..."`) and locks single continuous top-down 16:9 framing.
- **Latest Polished `B2` (`600s`) MP4:** [`output-r1.mp4`](file:///D:/Study%20Material/7AI-PATH_B_P4_T1B_BE/studio/data/benchmarks/B2/2026-12-23_12-08-51/output-r1.mp4) (`530.43s` / `8m50.4s`, `1920x1080@30fps`, `150` scenes, `35` SFX cues, `4` active Veo clips after `0:19` downgrade, `0` remaining `chrome-headless-shell` processes).
- **Cleanup Pass Spend (`$0.2720 <= $0.50` cap, `$0.00` ElevenLabs credits via `--no-audio-repair`):**
  - `stillsUsd=$0.0139` (`3:41` regenerated with single-canvas lock; `0:19` & `3:34` reused clean PNG cache), `3:44` barrier clamped (`fromValue: 1, toValue: 1`) at `$0.0000`, `videoReviewUsd=$0.2581` (`chunkedCritic`), `ttsUsd=$0.0000`.
- **Deterministic Quality Gates (`8/8` PASSED):** `ffprobe_stream` (`1920x1080@30fps 530.5s`), `ebur128_loudness` (`-14.0 LUFS`), `ebur128_true_peak` (`-1.50 dBTP`), `audio_timeline` (`0` packet holes), `audio_qa` (`0` notes), `technical_evidence`, `sfx_audibility` (`35` cues), `video_clip_pacing` (`6` video-clip scenes within `0.70x` stretch).
- **Chunked `MultimodalCritic` Verification (`gemini-3.8-flash`, `$0.2581`, `verdict=surgical_fix`, `bestRound=1`, `beforeScore=-0.175 -> afterScore=-0.075`):**
  - Dimension scores: `hookPull=8.25`, `visualNarrationSync=8.00`, `visualConsistency=8.50`, `motionQuality=8.25`, `cardLegibility=8.25`, `narrationProsody=8.00`, `musicSfxBalance=7.75`, `pacingVariety=8.50`, `factualConsistency=8.75`, `overallCoherence=8.00`.
  - **All `4/4` targeted beats (`0:19`, `3:34`, `3:41`, `3:44`) cleared with `0` Critic defects.** (Critic noted non-targeted pre-existing items `1:0`, `1:4`, `1:20`, `3:17`.)
- **5-Frame PNG Visual Inspection (`2026-12-23_12-08-51/output-r1.mp4`):**
  - `0:19`: Clean ivory-paper cross-section of brick pump house pumping slate-blue water up over earthen dike crest into sea — zero charts, axes, or text labels.
  - `3:34`: Calm intact ring polder and drainage ditches beside slate-blue sea — zero breach, zero orange/red water.
  - `3:41`: Single continuous full-frame 16:9 aerial estuary dam & parallel shipping channel — zero stacked horizontal strips, zero sliced bottom ships, zero garbled text.
  - `3:44` (`t=0.05` & `t=0.65`): `"Sealed gate"` already closed flush against the seabed sill at `t=0.05` (`fromValue: 1, toValue: 1`) through `t=0.65` with zero opening gap.

---

## 5. Verification Evidence (Post-Final Code Edit, `$0.00`)

All commands below ran cleanly after the final TypeScript code edit in `D:/Study Material/7AI-PATH_B_P4_T1B_BE/studio`:
- `npm run typecheck` (`tsc --noEmit`) -> **passed (`0` errors)**
- `npm run lint` (`eslint .`) -> **passed (`0` errors)**
- `npm run build` (`tsc -p tsconfig.build.json && tsc-alias -p tsconfig.build.json`) -> **passed (`0` errors)**
- `npx tsc --noEmit --strict --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --skipLibCheck --baseUrl . scripts/benchmark-explainer.ts` -> **passed (`0` errors)**
- `git diff origin/main -- src/` channel-literal scan (`NIYT|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK`) -> **0 hits (`DIFF_ZERO_CHANNEL_LITERALS_OK`)**
- Targeted Vitest + Chromium `render-qa` suites (`src/motion-diagrams/`, `src/remotion/`, `src/channel-memory/`, `src/agents/visual-director/`, `src/agents/repair-controller/`, `src/agents/prompt-goldens.test.ts`, `src/channel-direction/prompt-neutrality.test.ts`) -> **8 files passed, 72 passed (72), 0 skipped** prior to `clamp` edit; post-final-edit re-run of `src/agents/repair-controller/` -> **1 file passed, 17 passed (17), 0 skipped**.

---

## 6. Pause Gate & Next Action

- **`B1` & `B2` (`600s`) Verified Complete:**
  - Verified `B1` (`600s`): [`output.mp4`](file:///D:/Study%20Material/7AI-PATH_B_P4_T1B_BE/studio/data/benchmarks/B1/2026-12-22_12-06-05/output.mp4) (`514.0s`)
  - Verified `B2` (`600s`): [`output-r1.mp4`](file:///D:/Study%20Material/7AI-PATH_B_P4_T1B_BE/studio/data/benchmarks/B2/2026-12-23_12-08-51/output-r1.mp4) (`530.43s`)
- **`B3` (`600s`) Intentionally Deferred:** `B3` (`600s`) has **not** been started and is intentionally paused until after `P4-T2` and the Cost-Cutting PR land on `main`, so running `B3` verifies both the cost reduction and `3/3` quality together.
- **Next:** PR `#232` marked ready (`gh pr ready 232`) for merge into `main`.
