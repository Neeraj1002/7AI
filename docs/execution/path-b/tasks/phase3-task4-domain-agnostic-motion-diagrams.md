# Path B Phase 3 Task 4: Domain-Agnostic Animated Motion Diagrams (Remotion Vector Engine)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, and `docs/decisions/ADR_001_PATH_B_HEADLESS_LOOP_AND_REMOTION_COMPOSITOR.md`.** This file specifies Phase 3 Task 4's exact contracts, 5 domain-agnostic primitives, `layout.ts` overlap validation, 4-domain stress-test requirements, and pipeline wiring — the template governs Git workflow and reporting.

**Revision**: r2, 2026-12-20, incorporated 3 MIT-licensed enhancements adapted from `doorlessai/explainer-video` (`readcheck` luminance/motion-delta guard, tactile React/SVG paper/vignette/highlighter/sketch/stamp/`iso-block` primitives, and `director-playbook` Layer 2 prompt rules) with strict exclusion guardrails.

**Objective**: Eliminate static Ken Burns slideshow fatigue on conceptual, mechanical, quantitative, causal-flow, corridor, and comparative explainer beats by introducing a **5-primitive, schema-validated, domain-agnostic React/SVG `MotionDiagram` engine** (`visualStrategy: 'motion-diagram'`) rendered at 30fps directly inside Remotion at **`$0.00` image/video media cost**, protected deterministically against overlapping labels and unreadable phone scales via `editorial-cards/layout.ts` geometry guards and validated across **4 unrelated explainer domains** before live benchmarking.
**Duration**: 2.5 to 3.5 days (graphics + full-stack TypeScript engineer).
**Depends On**: `P2-T2` (`VisualDirector` & `AssetRouter`), `P2-T4` (`studio/src/remotion/` + `editorial-cards/layout.ts`), `P3-T2` (`RepairController` & `ChannelMemory`), `P3-T3` (`audio-bed/sfx-library.ts`), and `R4` prompt caching (`4ed8937`). *(Runs cleanly in parallel with `P4-T1` Step 2/3 `$0.00` plumbing/CI; live paid `600s` `B1`–`B3` benchmarks in `P4-T1` wait on `P3-T4`.)*
**Owning Component**: `studio/src/motion-diagrams/`, `studio/src/remotion/components/MotionDiagrams.tsx`, `VisualDirector` (`studio/src/agents/visual-director/`), `AssetRouter` (`studio/src/agents/asset-router/`).
**Success Criteria**:
1. Strict Zod contracts (`MotionDiagramSpecSchema`) and 30fps Remotion SVG/React renderers exist for all **5 domain-agnostic primitives** (`chamber-and-barrier`, `system-flow`, `dynamic-chart`, `corridor-motion`, `sequenced-matrix`) plus MIT-adapted pure React/SVG tactile craft (seeded paper grain & radial vignette, progressive highlighter band sweeps, progressive sketch polyline reveals, spring stamp impacts, and optional `'iso-block'` 2.5D prism shape) with zero Canvas/Three.js additions and zero touches to frozen legacy `@napi-rs/canvas` / FFmpeg card renderers (`editorial-cards/{render,motion,animate}.ts`, `compositor/xfade.ts`).
2. **4-Domain Stress Test & Multi-Frame Render QA Guard (`$0.00`) passes cleanly:** Neutral test fixtures spanning 4 distinct categories (**Civil Hydraulics / Containment**, **Finance / Liquidity Reserve**, **Compute / Power Bottleneck**, **Biology / Valve Circulation**) plus a multi-row `sequenced-matrix` trade-off fixture and negative collision fixtures pass Zod validation, `validateMotionDiagramLayout`, and Chromium/Remotion multi-frame `readcheck` verification across `t=0`, `t=0.5`, and `t=1.0` asserting non-blank luminance variance (`pixelStd >= 4.5`), real animated pixel delta (`maxMotionDiff >= 1.2`), and edge/collision clearance.
3. **`layout.ts` deterministic overlap & legibility guard passes:** Shared bounding-box and scaling checks (`boxesOverlap`, `effectivePhone360Px`, `wrapWordsDeterministic`, `getCardSafeZones`) catch colliding datum/threshold lines, overlapping node/callout labels, player-bar overlaps, and undersized text *before* media dispatch, triggering safe vertical nudging where bounded or automatic downgrade/rejection when unresolvable.
4. **End-to-End Integration & Live `180s` Verification (`--max-usd 2.50`):** `VisualDirector`, `AssetRouter`, `AudioDirector`, `math.ts`, `MultimodalCritic`, `RepairController`, `ChannelMemory`, and `benchmark-explainer.ts` route conceptual/mechanism beats to `'motion-diagram'` (`~35–45%` visual mix) alongside `ai-still`, Natural Earth `map-route`, and `<= 9%` `veo-lite`, enforce `0`-frame hard cuts on diagram boundaries, schedule phase-aligned library SFX (`$0.00`), support single-beat repair, and pass `1` live `180s` `B2` (or `B1`/`B2`) Remotion + Gemini Critic check at lower still/media cost than baseline (`~$2.39`).
5. Zero channel-specific literals added to `studio/src/` (`STATUS` rule 4).

---

## Task Requirement

### Context (Existing Behaviour)
1. Today `VISUAL_STRATEGIES` in `studio/src/agents/visual-director/schema.ts` supports `'generative-video' | 'editorial-card' | 'ai-still' | 'stock-clip'`.
2. `EditorialCardSpecSchema` (`studio/src/editorial-cards/types.ts`) covers 8 text/data/map plates (`chapter-slate`, `place-date-lower-third`, `quote-highlight`, `prompt-output`, `timeline`, `map-route`, `stat-chart`, `split-compare`) and has exhaustive switches across legacy `@napi-rs/canvas` FFmpeg modules (`studio/src/editorial-cards/{render,animate,motion}.ts`), which are frozen under `AGENTS.md`.
3. Because there is no interactive vector mechanism strategy, physical processes, fluid/pressure balances, causal flows, moving corridor locks, and step-by-step matrices default to static Ken Burns `ai-still` frames (`~$0.04–$0.05` each) or eat scarce `<= 9%` generative video budget, risking slideshow fatigue at `600s` (`8–10` min).
4. `studio/src/editorial-cards/layout.ts` already implements deterministic geometry & legibility primitives (`CARD_DIMENSIONS`, `boxesOverlap`, `effectivePhone360Px`, `wrapWordsDeterministic`, `getCardSafeZones`, `MAX_READING_WPS`, `MIN_PHONE_360_BODY_PX`).

### Architectural Boundary Decision (Mandatory)
- **Model `'motion-diagram'` as a 5th `VisualStrategy` + separate `MotionDiagramSpec` contract**, cleanly paired alongside existing `'editorial-card'`:
  - **Do NOT** overload `EditorialCardSpecSchema` or modify `@napi-rs/canvas` FFmpeg card modules (`editorial-cards/render.ts`, `motion.ts`, `animate.ts`, `directive-compiler.ts`, or `compositor/xfade.ts`). Legacy `--renderer ffmpeg` ignores or safely uses `beat.stillPrompt` fallback if invoked.
  - **Do** reuse the pure geometry/wrapping helpers from `studio/src/editorial-cards/layout.ts` inside `studio/src/motion-diagrams/layout.ts` (never duplicate `boxesOverlap`, `effectivePhone360Px`, or `wrapWordsDeterministic`).

---

### Core Requirement 1: The 5 Domain-Agnostic Primitives (`studio/src/motion-diagrams/types.ts`)

Design **strictly domain-agnostic** geometry & behavioral schemas. **Never** name fields or hardcode icons after a single vertical (no `"dike"`, `"windmill"`, `"cathedral"`, `"cargoShip"`, `"bank"`, `"gpu"` identifiers in schema or renderer code). Every diagram uses a normalized logical coordinate workspace (`[0..1000]` width × `[0..562]` height inside the centered safe plate, mapped cleanly to `1920x1080` `16:9` margins).

All 5 primitives share base fields:
- `kind`: `'chamber-and-barrier' | 'system-flow' | 'dynamic-chart' | 'corridor-motion' | 'sequenced-matrix'`
- `title?: string` (trimmed, max `64` chars — layout validator enforces line wraps)
- `subtitle?: string` (trimmed, max `96` chars)
- `tone?: 'light' | 'dark'` (defaults to `'light'` using the channel's `EditorialCardPalette`; `'dark'` uses slate contrast `#111827` surface / `#E2E8F0` ink with derived semantic accent tokens for dramatic contrast transitions)
- `phases?: MotionDiagramPhase[]` (`0–5` ordered phases: `{ id, label (<= 48 chars), atFraction (0..1), triggerPhrase?: string (optional exact spoken anchor) }`)

Exact primitive contracts:

1. **`chamber-and-barrier`** — Physical/Spatial Zones, Fill Volumes, Moveable Dividers, & Particle Flows
- `zones`: `1–6` static background strata or structural regions (`id`, `label?`, `rect?: { x, y, w, h }` or `polygon?: [x,y][]` bounded `[0..1000, 0..562]`, `shape?: 'rect' | 'polygon' | 'iso-block'`, `highlightSweep?: boolean`, `stampBadge?: string`, `tone: 'substrate' | 'fluid' | 'structure' | 'ambient' | 'accent' | 'danger' | 'neutral'`)
- `levels`: `0–4` animated volume fills (`id`, `x`, `width`, `yBase`, `fillFromFraction (0..1)`, `fillToFraction (0..1)`, `maxHeight`, `startAt? (0..1)`, `endAt? (0..1)`, `wave?: boolean`, `threshold?: { yFraction (0..1), label (<= 32 chars), tone?: 'accent' | 'danger' }`, `tone`)
- `barriers`: `0–4` fixed or animated walls/gates/valves/pistons (`id`, `label?`, `x`, `y`, `width`, `height`, `motion: 'fixed' | 'slide-y' | 'slide-x' | 'rotate'`, `fromValue (0..1)`, `toValue (0..1)`, `startAt (0..1)`, `endAt (0..1)`, `slattedCount?: number (1..12)`, `tone`)
- `flows`: `0–4` directional particle/pulse streams along `points: [x,y][]` (`2–8` waypoints, `particleStyle: 'droplet' | 'pulse' | 'arrow' | 'packet'`, `direction: 'forward' | 'reverse' | 'bidirectional'`, `activeFrom (0..1)`, `activeTo (0..1)`, `sketchReveal?: boolean`, `tone`)
- `rotors`: `0–2` rotating mechanical wheels/impellers (`cx`, `cy`, `radius`, `bladeCount (2..8)`, `activeFrom (0..1)`, `activeTo (0..1)`, `label?`)
- `callouts`: `0–6` pinned datum/element labels (`text (<= 36 chars)`, `x`, `y`, `targetX?`, `targetY?`, `highlightBand?: boolean`, `stampAt?: number (0..1)`, `tone?`)

2. **`system-flow`** — Animated Node-Link Networks, Pipelines, & Bottleneck Cascades
   - `layout`: `'horizontal' | 'vertical' | 'cycle' | 'hub'`
   - `nodes`: `2–8` nodes (`id`, `label (<= 36 chars)`, `sublabel? (<= 44 chars)`, `shape: 'rect' | 'tank' | 'hub' | 'cloud' | 'endpoint' | 'iso-block'`, `slotIndex (0..7)` or optional `[x, y]`, `stateFrom?: 'normal' | 'active' | 'strained' | 'blocked'`, `stateTo?: 'normal' | 'active' | 'strained' | 'blocked'`, `switchAt?: 0..1`)
   - `edges`: `1–10` conduits (`from`, `to`, `label? (<= 28 chars)`, `curved?: boolean`, `bidirectional?: boolean`, `flowActiveFrom (0..1)`, `flowActiveTo (0..1)`, `congestedAt?: 0..1`, `tone?: 'accent' | 'fluid' | 'danger' | 'neutral'`)

3. **`dynamic-chart`** — Threshold Exceedances, Animated Trend Curves, & Live Counters/Gauges
   - `mode`: `'stacked-threshold' | 'animated-curve' | 'counter-gauge'`
   - `threshold?: { value: number, label: string (<= 36 chars), tone?: 'accent' | 'danger' }`
   - Mode-bounded payloads (refined cleanly via Zod `.superRefine`):
     - `stacked-threshold`: `columns` (`1–4` groups, each with `label`, `segments: [{ label, fromValue, toValue, tone, revealAt (0..1) }]` (`1–4` segments), plus automatic exceedance callout badge when sum exceeds `threshold.value`)
     - `animated-curve`: `xAxisLabel?`, `yAxisLabel?`, `series` (`1–3` series, each with `label`, `tone`, `points: [{ xLabel, yValue }]` (`3–10` points), drawn smoothly via `strokeDashoffset`, with optional peak/threshold marker)
     - `counter-gauge`: `counters` (`1–3` gauges, each `{ label, sublabel?, fromValue, toValue, prefix?, suffix?, gaugeMax?, visual: 'ring' | 'basin' | 'bar', tone }`)

4. **`corridor-motion`** — Spatial Lanes, Traveling Bodies, & Timed Blockers
   - `lanes`: `1–3` channels/corridors (`id`, `label?`, `orientation: 'horizontal' | 'vertical'`, `centerFraction (0.15..0.85)`, `widthFraction (0.12..0.60)`, `startEdgeLabel?`, `endEdgeLabel?`)
   - `bodies`: `1–8` traveling units (`id`, `label?`, `laneId`, `glyph: 'vessel' | 'vehicle' | 'packet' | 'orb'`, `direction: 'forward' | 'reverse'`, `startProgress (0..1)`, `endProgress (0..1)`, `stopsAtBlocker?: boolean`, `tone`)
   - `blockers`: `0–4` timed gates/locks/switches (`id`, `label?`, `kind: 'swing-arm-pair' | 'sliding-gate' | 'lock-chamber' | 'valve'`, `positionProgress (0.1..0.9)`, `keyframes: [{ at (0..1), closed (0..1), stateLabel? }]` (`1–5` keyframes))
   - `steps`: `0–4` optional synchronized phase strip items (`marker (<= 16 chars)`, `label (<= 48 chars)`, `activeFrom (0..1)`, `activeTo (0..1)`)

5. **`sequenced-matrix`** — Phased Comparison Matrices, Multi-Row Trade-Offs, & Step Reveals
   - `variant`: `'tradeoff-rows' | 'comparison-table' | 'phased-checklist'`
   - `columns`: `1–3` headers (`id`, `label (<= 28 chars)`, `badge? (<= 20 chars)`, `tone?`)
   - `rows`: `2–6` rows (`label (<= 40 chars)`, `cells: [{ status?: 'pass' | 'fail' | 'neutral' | 'warn', text?: string (<= 56 chars) }]` matching `columns.length`, `revealAt (0..1)`, `highlight?: boolean`)

---

### Core Requirement 2: Deterministic `layout.ts` Overlap & Legibility Protection (`studio/src/motion-diagrams/layout.ts`)

1. **Reuse `studio/src/editorial-cards/layout.ts` directly (never duplicate helpers):**
   - Export `computeMainCardBox`, `getCardSafeZones`, and `wrapWordsDeterministic` (in addition to already-exported `CARD_DIMENSIONS`, `boxesOverlap`, `effectivePhone360Px`, `MIN_PHONE_360_BODY_PX`, `MIN_PHONE_360_HEADING_PX`, `MAX_READING_WPS`) from `studio/src/editorial-cards/layout.ts`.
   - Implement `validateMotionDiagramLayout(diagram: MotionDiagramSpec, options: { format: CardFormat; durationSeconds?: number; captionsEnabled?: boolean })` returning a rich result (`{ ok: true, resolvedAdjustments, wordCount, minFontPx, phone360Px, boundingBoxes }` | `{ ok: false, reason, wordCount, minReadableSec }`).
2. **Enforce 4 mandatory deterministic geometric checks:**
   - **Check A — Title, Subtitle & Reading Dwell:** Header wraps cleanly within safe box (`wrapWordsDeterministic`); total visible text respects `durationSeconds * MAX_READING_WPS` (with sensible baseline word floor so dense labels aren't dumped onto 3-second beats).
   - **Check B — Datum / Threshold Line vs Structural Obstacle Collision:** For every `threshold` label in `chamber-and-barrier` (`levels[].threshold`) and `dynamic-chart`, compute its pixel `CardBox` alongside every solid structural barrier/zone polygon crest `CardBox`.
     - Apply **one** bounded deterministic nudge if overlapping (e.g., shift threshold label cleanly away into open space inside safe bounds, logging the offset cleanly in `resolvedAdjustments`); **reject (`ok: false`)** if no collision-free slot exists!
   - **Check C — Pairwise Label Overlap & Caption/Player Safe Zones:** Compute pixel `CardBox` for every callout, node label, edge label, axis/segment label, lane edge label, and matrix cell; verify pairwise `!boxesOverlap(boxA, boxB)` across all visible labels within the same phase AND verify none overlap `zones.bottomControlBand` / `zones.captionBand` (when `captionsEnabled`)!
   - **Check D — Mobile Legibility (`phone360Px`):** Enforce computed body/label font `effectivePhone360Px(minFontPx, 1920) >= MIN_PHONE_360_BODY_PX` (`8.0px` at 360px preview) and headings `>= MIN_PHONE_360_HEADING_PX`.

---

### Core Requirement 3: Mandatory 4-Domain Stress Test (`$0.00`, Before Live Benchmarking)

Create `studio/src/motion-diagrams/__fixtures__/four-domain-stress.ts` containing **zero channel brand names** and exercising all 5 primitives across **4 unrelated explainer domains**:
1. **Domain 1 — Civil Hydraulics / Containment:** Polder drainage (`chamber-and-barrier`: substrate + lower land + elevated sea wave + rotating wheel + pump particle stream) + storm overtopping (`dynamic-chart` `'stacked-threshold'` crossing crest threshold) + swing barrier (`corridor-motion`: `swing-arm-pair` closing channel corridor + `4` steps).
2. **Domain 2 — Finance / Liquidity & Compound Risk:** Bank/liquidity reserve squeeze (`chamber-and-barrier`: reserve fill draining under surging outflow particles) + exponential compounding vs income line (`dynamic-chart` `'animated-curve'` crossing threshold) + `sequenced-matrix` trade-off rows (`GAIN / COST / RISK`).
3. **Domain 3 — Compute / Power Bottleneck:** Power grid → transformer → cooling loop → compute cluster (`system-flow` `horizontal` 5-node network with edge packet tokens shifting cleanly to `strained`/`blocked` congestion at `t=0.6`) + rack density KPI gauge (`dynamic-chart` `'counter-gauge'`).
4. **Domain 4 — Biology / Valve Circulation:** 2-chamber pump with inlet/outlet flapper valves (`chamber-and-barrier`: opening/closing barriers synced to alternating directional flow pulses) + vessel oxygen transit (`corridor-motion` with valve blocker).
5. **Negative Collision & Scale Fixtures (`layout.test.ts`):** Verify `validateMotionDiagramLayout` rejects:
   - a threshold datum label intersecting an opaque barrier top without clearance,
   - two colliding callout/node labels at identical anchors,
   - oversized multi-paragraph labels exceeding `MAX_READING_WPS` / wrap bounds, and
   - labels placed inside `bottomControlBand`.

---

### Core Requirement 4: Remotion Rendering & Pipeline Integration

1. **Remotion 30fps Components (`studio/src/remotion/components/MotionDiagrams.tsx` + `SceneLayer.tsx` + `math.ts`):**
   - Implement clean, smooth SVG + React vector animations driven by normalized `progress = clamp(frame / seqFrames, 0, 1)` (with subtle spring smoothing at phase boundaries).
   - **Word-Timing Phase Locking (`words?: ExplainerWordTiming[]`):** When `phases[i].triggerPhrase` matches spoken words inside the scene (`words`), compute actual normalized `atFraction` dynamically from `wordStartMs / 1000` relative to `scene.startSec`..`scene.endSec`, clamped cleanly to `[0.05, 0.92]`, falling back gracefully to `phases[i].atFraction`.
   - Render tactile architectural plates (attribution: deterministic paper grain, subtle radial vignette, progressive highlighter band sweeps, progressive sketch polyline reveals, spring-weighted stamp impact badges, and optional `'iso-block'` 2.5D prism SVG primitives adapted from MIT-licensed `doorlessai/explainer-video` — pure React/SVG, zero Canvas/Three.js): warm ivory grid lines (`opacity <= 0.14`), deterministic paper-grain noise & soft vignette on `'light'` (`#F6F2E9`), radial vignette depth on `'dark'` (`#111827`).
   - Apply any deterministic collision-avoidance adjustments from `validateMotionDiagramLayout` identically at render time (single source of truth).
   - **Multi-Frame Render QA Guard (`studio/src/remotion/components/motion-diagrams-render.test.tsx` + render check helper):** Verify actual Chromium/Remotion rendered frames across `t=0`, `t=0.5`, and `t=1.0` assert non-blank luminance variance (`pixelStd >= 4.5`), real animated frame-to-frame pixel delta (`maxMotionDiff >= 1.2` so animated diagrams cannot stall statically), and edge/collision clearance.
   - Update `studio/src/remotion/math.ts` (`resolveSceneTransitionFrames`) so `0`-frame hard cuts apply whenever **either** `prevScene` or `nextScene` has `visualKind === 'editorial-card' || visualKind === 'motion-diagram'` (no transparent crossfade bleed!).
2. **VisualDirector (`studio/src/agents/visual-director/` + `studio/src/prompts/system-prompts.ts`):**
   - Add `'motion-diagram'` to `VISUAL_STRATEGIES`, `VisualDirectorBeatReplySchema` (`motionDiagramSpec?: MotionDiagramSpec | null` or validated via `MotionDiagramSpecSchema`), `VisualPlanBeatSchema`, `ShotAssetManifestSchema`, `VisualKind`, and `RemotionVisualKind`.
   - Export `buildMotionDiagramPromptSpec('long')` from `studio/src/motion-diagrams/schema-prompt.ts` and inject it cleanly into `buildVisualDirectorSystemPrompt` (zero channel literals!).
   - Enforce **`director-playbook.md` discipline** inside Layer 2 `buildVisualDirectorSystemPrompt` (zero channel literals):
     - **Physical Consequence & 2-Second No-Text Test:** Never wrap a physical/causal system in generic rounded box UI panels when `chamber-and-barrier`, `corridor-motion`, or isometric `system-flow` (`'iso-block'`) can show the physical mechanism directly.
     - **Progressive Build (Never Dump at `t=0`):** Sequence container/axes -> active mechanism/fill/flow -> punchline highlight/stamp -> brief hold.
     - **Radical Type Budget:** Keep overlays concise (`<= 1` headline phrase + `<= 1` support line per beat phase; avoid noisy decorative eyebrow tags).
   - Instruct `VisualDirector`:
     - Prefer `'motion-diagram'` (`~35–45%` target visual mix across chapters) whenever a beat explains a continuous physical mechanism, stepped pressure/level balance, multi-stage system pipeline, animated trend/threshold comparison, corridor movement, or phased trade-off matrix.
     - Reserve `'editorial-card'` for verbatim quotes, chapter slates, lower-thirds, and real geographic `map-route` Natural Earth views.
     - Reserve `'ai-still'` (`~35–45%`) for period architecture, human/historical environments, atmospheric openers, and complex organic subjects.
     - Keep `'generative-video'` (`<= 9%`) strictly for high-leverage continuous environmental motion hooks.
     - **Mandatory Safe Fallback:** Require a valid `stillPrompt` on every `'motion-diagram'` beat (exact same safety net as `'generative-video'`) and strip/forbid blocking Beat 0 with static text slates while permitting `'motion-diagram'`, `'generative-video'`, or `'ai-still'` on Beat 0.
     - Auto-validate `MotionDiagramSpecSchema` + `validateMotionDiagramLayout` + deduplicate consecutive identical diagram fingerprints inside `resolveStrategyAndNormalizeBeat`: if invalid or colliding, repair/downgrade cleanly to `'ai-still'` using `stillPrompt` (never throwing mid-episode!).
3. **AssetRouter (`studio/src/agents/asset-router/index.ts`):**
   - Validate `'motion-diagram'` beats pre-dispatch alongside `'editorial-card'` (`$0.00` media cost, deterministic `contentHash` over serialized spec, `downgrades` fallback to `'ai-still'` if invalid).
4. **AudioDirector & Curated SFX (`studio/src/agents/audio-director/index.ts`):**
   - When a beat is `'motion-diagram'`, schedule subtle speech-aware SFX cues from the curated `P3-T3` library (`$0.00`: `chart-pop` on `dynamic-chart` peaks, `mechanism` / `card-tick` on `chamber-and-barrier` / `corridor-motion` phase transitions, `paper-slide` on `sequenced-matrix`) using existing cooldown (`>= 6s`) and rate limits (`<= 4` cues/min).
5. **MultimodalCritic, RepairController & ChannelMemory:**
   - Update `buildCriticUserPrompt` (`<beats-context>`) and `buildMultimodalVideoCriticPrompt` (`studio/src/prompts/system-prompts.ts`) so Gemini checks `motion-diagram` synchronization (gate opening/closing direction, fluid particle direction, stacked threshold accuracy) and label legibility cleanly.
   - Update `RepairController` (`studio/src/agents/repair-controller/index.ts`) so `repairTarget === 'card'` defects landing on `'motion-diagram'` beats invoke targeted single-beat `VisualDirector` re-direction (passing explicit overlap/direction `fixGuidance`) — or safely fall back to `'ai-still'` if repair round 1 repeats the defect.
   - Update `computeVisualMixPct` in `studio/src/channel-memory/analyzer.ts` to record `motionDiagram` alongside `editorialCard`, `aiStill`, `generativeVideo`, and `stockClip`.
6. **Stub & Replay Runner (`studio/scripts/benchmark-explainer.ts`):**
   - Ensure `--stub` creates valid sample `motion-diagram` beats (including `dynamic-chart` / `chamber-and-barrier`) and preserves `motionDiagram` specs across `--render-only` checkpoint replays in `1.scene-mapping.json`.

---

## Schema Impact

**No database or Prisma schema changes.**
All additions live inside versioned JSON schemas (`VisualPlanBeatSchema`, `ShotAssetManifestSchema` in `studio/src/types/production-bible.ts`, `ChannelMemoryData` `visualMixPct` JSON) and are strictly backwards-compatible with existing stored `ProductionBible` and `ChannelMemory` JSON checkpoints.

---

## Business Logic / State Transition

### Preconditions
- Script status is `'approved'` (`ProductionBible.script.status === 'approved'`).
- Existing `studio/src/remotion/` and `studio/src/audio-bed/sfx-library.ts` are cleanly merged (`4ed8937`).

### Postconditions
- `VisualPlan.beats[]` can emit `visualStrategy: 'motion-diagram'` with layout-validated `motionDiagram` specs AND backup `stillPrompt`s.
- `AssetRouter` emits `$0.00` `ShotAssetManifest` entries (`strategy: 'motion-diagram'`) or safely downgrades malformed specs to `'ai-still'` (recording explicit `downgradeReason`).
- `Remotion` renders all 5 primitives cleanly in 30fps `1920x1080` with `0`-frame hard-cut boundaries and zero `layout.ts` label overlaps.

### Failure Modes & Handling
- **Invalid LLM JSON or Zod error on `motionDiagramSpec`:** `VisualDirector` falls back deterministically to `'ai-still'` using the beat's required `stillPrompt` (no stage crash).
- **Deterministic overlap / phone legibility failure (`validateMotionDiagramLayout` `ok: false`):** Attempt bounded deterministic label nudge for datum thresholds; if still overlapping or unreadable (`phone360Px < 8.0`), downgrade cleanly to `'ai-still'`.
- **Remotion render edge cases:** Keep all coordinates clamped strictly inside SVG `viewBox="0 0 1000 562"` and wrap HTML overlays inside `overflow: 'hidden'` plate bounds.
- **No accidental spend:** Validate schemas, layout guards, 4-domain fixtures, Remotion bundle render, and `--stub` benchmark smoke completely at `$0.00` before launching the single `--max-usd 2.50` live verification run.

---

## Implementation

### R0. Inspect First (Record Confirmed / Discrepancy / Unknown in Report)
1. `studio/src/editorial-cards/{types,layout,schema-prompt,index}.ts` (verify exact exports before importing into `motion-diagrams/`)
2. `studio/src/remotion/{types,math,render,ExplainerVideo}.ts*` & `studio/src/remotion/components/{SceneLayer,EditorialCards}.tsx`
3. `studio/src/types/production-bible.ts`, `studio/src/agents/visual-director/{index,schema,visual-director.test}.ts`
4. `studio/src/agents/asset-router/index.ts`, `studio/src/agents/audio-director/index.ts`, `studio/src/agents/repair-controller/index.ts`, `studio/src/agents/video-intelligence/{multimodal-critic,critic-constants}.ts`, `studio/src/channel-memory/analyzer.ts`, `studio/src/prompts/system-prompts.ts`, `studio/scripts/benchmark-explainer.ts`

### Files to Create
- `studio/src/motion-diagrams/types.ts` — Zod contracts for all 5 domain-agnostic primitives (`MotionDiagramSpecSchema`, `MOTION_DIAGRAM_KINDS`, palette/tone helpers).
- `studio/src/motion-diagrams/layout.ts` — `validateMotionDiagramLayout` & `validateMotionDiagramDwell` reusing `editorial-cards/layout.ts` geometry + bounding-box collision checks & threshold nudging.
- `studio/src/motion-diagrams/schema-prompt.ts` — Compact LLM prompt contract generator (`buildMotionDiagramPromptSpec`) with 1:1 schema parity.
- `studio/src/motion-diagrams/index.ts` — Barrel exports.
- `studio/src/motion-diagrams/__fixtures__/four-domain-stress.ts` — Zero-literal fixtures covering Civil/Hydraulics, Finance/Liquidity, Compute/Power, Biology/Valve, `sequenced-matrix`, and negative collision cases.
- `studio/src/motion-diagrams/motion-diagrams.test.ts` — Unit tests for schemas, prompt-schema parity, `layout.ts` collision/nudging/phone-scale rejections, and 4-domain fixture checks.
- `studio/src/remotion/components/MotionDiagrams.tsx` — 5 animated 30fps Remotion React+SVG primitives with normalized timeline progress, optional word-timing phase lock, and light/dark architectural plates.
- `studio/src/remotion/components/motion-diagrams-render.test.tsx` — Static/multi-progress frame assertion tests (`t=0`, `t=0.5`, `t=1.0`) verifying animated transform/fill/progress deltas across all 5 primitives.
- `docs/execution/path-b/reports/phase3-task4.md` — Final task report (R0 table, 4-domain test results, `$0.00` stub + live `180s` cost/scorecard summary, channel-literal scan).

### Files to Modify
- `studio/src/editorial-cards/layout.ts` & `index.ts` — Export `computeMainCardBox`, `getCardSafeZones`, `wrapWordsDeterministic` so `motion-diagrams/layout.ts` reuses them directly without duplication.
- `studio/src/agents/video-generation/plan.ts` — Include `'motion-diagram'` in `VISUAL_KINDS` (safely mapped inside legacy non-Remotion renderers if referenced).
- `studio/src/types/production-bible.ts` — Extend `visualStrategy` enums (`VisualPlanBeatSchema`, `ShotAssetManifestSchema`) + optional `motionDiagram` field.
- `studio/src/agents/visual-director/{schema,index}.ts` — Add `'motion-diagram'` to `VISUAL_STRATEGIES`, validate `motionDiagramSpec`, deduplicate diagrams, enforce safe `stillPrompt` downgrade.
- `studio/src/prompts/system-prompts.ts` — Inject `buildMotionDiagramPromptSpec('long')` in `buildVisualDirectorSystemPrompt` and diagram verification rules in `buildMultimodalVideoCriticPrompt` (strictly Layer 2, zero channel literals).
- `studio/src/agents/asset-router/index.ts` — Handle `'motion-diagram'` validation (`$0.00`) + `ai-still` downgrade fallback cleanly.
- `studio/src/agents/audio-director/index.ts` — Emit curated SFX cues on `'motion-diagram'` phase boundaries.
- `studio/src/remotion/{types,math,render}.ts` & `SceneLayer.tsx` — Wire `motionDiagram` onto `ExplainerSceneInput`, enforce `0`-frame hard cut in `resolveSceneTransitionFrames`, and render `<MotionDiagramOverlay>`.
- `studio/src/agents/repair-controller/index.ts` & `studio/src/agents/video-intelligence/multimodal-critic.ts` — Surface `motionDiagram` summary in `<beats-context>` and support targeted `'motion-diagram'` beat repair.
- `studio/src/channel-memory/analyzer.ts` — Track `motionDiagram` percentage in `computeVisualMixPct`.
- `studio/scripts/benchmark-explainer.ts` — Stub fixtures, scene mapping (`1.scene-mapping.json`), `--render-only` replay support, and visual mix logging for `'motion-diagram'`.

### Non-Goals & Hard Exclusion Guardrail
- Do **not** execute arbitrary LLM-generated TSX strings or runtime Webpack re-bundling per episode.
- Do **not** modify `@napi-rs/canvas` FFmpeg card renderers (`studio/src/editorial-cards/{render,animate,motion}.ts`), `state-machine.ts`, or `app/`.
- Do **not** run live `600s` benchmarks here (save `600s` spend for `P4-T1` after `P3-T4` proves out at `180s`).
- **Hard Exclusion Guardrail (`doorlessai/explainer-video`):** Do **NOT** replace or duplicate Remotion with `render-video.mjs` (Playwright HTML screenshots), do **NOT** add Three.js/WebGL shaders, do **NOT** touch `edge-tts`/`synth_audio.py`/`WORLD_LANDMASSES` (`7AI` already uses ElevenLabs TTS/Scribe, the `P3-T3` curated SFX/music library, and Natural Earth `map-geometry.ts`), and **NEVER** copy any text or links from `doorlessai`'s `SKILL.md`.

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit --strict --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --skipLibCheck --baseUrl . scripts/benchmark-explainer.ts

# Unit, layout overlap, 4-domain stress, Remotion math, prompt neutrality & goldens ($0.00)
npx vitest run src/motion-diagrams/ src/editorial-cards/layout.test.ts src/remotion/ src/agents/visual-director/ src/agents/asset-router/ src/agents/audio-director/ src/agents/repair-controller/ src/agents/video-intelligence/ src/channel-memory/ src/prompts/

# Zero-cost full Remotion stub smoke verifying >=1 motion-diagram beat renders end-to-end ($0.00)
npx tsx scripts/benchmark-explainer.ts --brief B2 --seconds 45 --stub --renderer remotion

# Live 180s verification run (ONLY after all $0.00 checks above pass cleanly)
npx tsx scripts/benchmark-explainer.ts --brief B2 --seconds 180 --renderer remotion --max-usd 2.50
```

### Verification Criteria
1. All Vitest suites above pass cleanly (`0` skipped tests), including all 4 domain stress fixtures and all negative overlap/phone-scale collision checks.
2. Zero channel-specific literals across touched `studio/src/` files (`STATUS` rule 4 scan printed in report).
3. Live `180s` `B2` cut renders with real animated `'motion-diagram'` mechanisms (`~35–45%` beats), natural library SFX cues, hard cuts, lower media spend than baseline `~$2.39`, and passes `MultimodalCritic` (`overallPass: true`, zero overlapping labels). Inspect rendered diagram frames at `t=0` and `t=end` visually before opening PR.

---

## Additional Info

### Dependencies & Deliverables
- **Deliverables:** `studio/src/motion-diagrams/` module, 5 Remotion animated diagram components, 4-domain fixture suite, `layout.ts` overlap validation, end-to-end pipeline wiring, live `180s` verified cut, and [phase3-task4.md](../reports/phase3-task4.md).
- **Unblocks:** `P4-T1` live `600s` (`B1`–`B3`) scale benchmarks without slideshow fatigue or wasted `600s` regenerations.

---

## Revision Log

- **r1 (2026-12-20):** Initial specification defining the 5 domain-agnostic `MotionDiagram` primitives, `editorial-cards/layout.ts` overlap/legibility guardrails, mandatory 4-domain `$0.00` stress test, and bounded `180s` Remotion verification gate prior to live `600s` scaling.
- **r2 (2026-12-20):** Added MIT-licensed `doorlessai/explainer-video` adaptations — multi-frame `readcheck` pixel variance/delta QA guard (`pixelStd >= 4.5`, `maxMotionDiff >= 1.2`), pure React/SVG tactile primitives (paper grain, radial vignette, progressive highlighter sweep, progressive sketch polyline reveal, spring stamp badge, optional `'iso-block'` shape), and `director-playbook` discipline in Layer 2 `VisualDirector` prompts — under hard exclusion guardrails against Playwright video capture, Three.js shaders, TTS/music replacement, or `SKILL.md` text copying.
