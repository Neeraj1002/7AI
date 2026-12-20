# Path B Phase 3 Task 5: Editorial Craft, Animated Camera Focus, Magnifier Loupes, Retention Hooks & Channel Visual Skins

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, and `docs/execution/path-b/tasks/phase3-task4-domain-agnostic-motion-diagrams.md`.** This file specifies Phase 3 Task 5's exact upgrades closing the remaining editorial craft gap vs. `doorlessai/explainer-video` (`vox-halftone`, `engineering-force-diagram`, `cinema-fx.js`, `retention-hooks.md`, and `WORLD_PRESETS`) inside `7AI`'s React/SVG Remotion compositor without Playwright screenshots, Three.js shaders, `edge-tts`, or per-video JS coding.

**Revision**: r1, 2026-12-20, first issue.

**Objective**: Upgrade `7AI`'s `MotionDiagram` and `ai-still` scenes from crisp flat diagrams to **editorial documentary craft** by adding: (1) declarative animated SVG `cameraFocus` (`viewBox` push/pan within `MotionDiagram`), (2) a spring-animated circular `detailLoupe` magnifier inset over `ai-still` and `MotionDiagram` beats, (3) CAD dimension ticks (`dimensions[]`) on `chamber-and-barrier`, (4) **5 parameterized `visualSkin` presets** in `ChannelProfileData` (`warm-drafting-plate`, `blueprint-force-slate`, `halftone-editorial`, `noir-dossier`, `playful-papercraft`), and (5) **5 domain-agnostic opening hook blueprints** (`StoryArchitect` + `VisualDirector`) — all validated via `layout.ts` and Chromium `render-qa.ts` before scaling to `600s`.
**Duration**: 1.5 to 2.5 days (graphics + full-stack TypeScript engineer).
**Depends On**: `P3-T4` (`PR #228` merged — 5 `MotionDiagram` primitives, `layout.ts`, `render-qa.ts`, borderless callouts, zone cross-hatching, and curve gradient fills) and `P4-T1A` (`PR #229` merged on `33eecc4`). **Gates `P4-T1` Step 1 live paid `600s` (`B1`–`B3`) benchmarks.**
**Owning Component**: `studio/src/motion-diagrams/`, `studio/src/remotion/components/{MotionDiagrams,SceneLayer,DetailLoupe}.tsx`, `studio/src/channel-profile/`, `StoryArchitect`, `VisualDirector`.
**Success Criteria**:
1. **Declarative `cameraFocus` in `MotionDiagram`:** `MotionDiagrams.tsx` interpolates SVG `viewBox` cleanly across `[fromBox -> toBox]` (`maxZoom <= 3.8x`), verified via `render-qa.ts` Chromium PNG deltas (`pixelStd >= 4.5`, `maxMotionDiff >= 1.2`) and `layout.ts` zoomed legibility checks.
2. **Circular Magnifier `DetailLoupeOverlay`:** Renders clipped high-contrast circular zoom insets anchored to exact `focal`/`anchor` points over `ai-still` or `MotionDiagram` plates with drop shadow, hairline leader tick, and borderless caption, satisfying both static `ai-still` fatigue cure and `Scale Separation` macro/micro framing at `$0.00` media cost.
3. **CAD `dimensions[]` on `chamber-and-barrier`:** Renders crisp extension lines, end ticks, and measurement labels (`<= 24` chars) aligned to physical walls/gaps without overlapping zones or callouts (`layout.ts` validated).
4. **5 Reusable Channel `visualSkin` Presets (`ChannelProfileVisualSchema`):** Cleanly parameterized React/SVG skins (`warm-drafting-plate` default, `blueprint-force-slate`, `halftone-editorial`, `noir-dossier`, `playful-papercraft`) propagate cleanly from `ChannelProfileData` → `ResolvedChannelConfig` → `Remotion` → `EditorialCards` + `MotionDiagrams` + `DetailLoupe`, all verified non-blank and readable under `render-qa.ts`.
5. **5 Retention Hook Patterns & Live `180s` Proof (`--max-usd 1.80`):** `StoryArchitect` and `VisualDirector` cleanly use the 5 codified opening hook patterns (*Scale/Metric Paradox*, *Divergence Gap*, *Myth Redaction*, *Scale Shock*, *Chokepoint Zoom*), and `1` live `180s` benchmark (`B1` or `B2`) renders with animated `cameraFocus`, `detailLoupe`, `dimensions[]`, and `MultimodalCritic` `overallPass: true`.
6. Zero channel-specific literals added to `studio/src/` (`STATUS` rule 4).

---

## Task Requirement

### Context (Existing Behaviour)
1. `P3-T4` shipped 5 domain-agnostic `MotionDiagram` primitives (`chamber-and-barrier`, `system-flow`, `dynamic-chart`, `corridor-motion`, `sequenced-matrix`), borderless callouts, zone cross-hatching, curve gradients, and Chromium `render-qa.ts`.
2. However, `MotionDiagram` currently renders from one static `1000x562` camera view (`cameraIntent: 'static-diagram'`), `ai-still` shots only have smooth whole-frame Ken Burns zoom/pan (`computeFocalFramingTransform`), micro-scale annotations have no true SVG circular zoom loupe component, channel visual theming is limited to raw 6-color `cardPalette` hex overrides without backdrop/texture/dot-halftone grammar, and opening hooks rely on unconstrained prompting instead of proven structural hook archetypes.

---

### Core Requirement 1: Declarative Animated SVG `cameraFocus` (`studio/src/motion-diagrams/`)

- Add optional `cameraFocus` to `MotionDiagramBaseFields` (`studio/src/motion-diagrams/types.ts`):
  ```ts
  cameraFocus?: {
    fromBox: { x: number; y: number; w: number; h: number }; // bounded in [0..1000, 0..562]
    toBox: { x: number; y: number; w: number; h: number };
    startAt?: number; // 0..1, default 0.25
    endAt?: number;   // 0..1, default 0.85
  }
  ```
- **Deterministic Bounds (`Zod` + `layout.ts`):**
  - Clamp `fromBox` and `toBox` inside `[0..1000, 0..562]`.
  - Enforce `w >= 260` and `h >= 146` on both boxes (`maxZoom <= ~3.8x`, guaranteeing clean vector crispness and avoiding accidental extreme crop glitches).
  - Verify inside `validateMotionDiagramLayout` that `endAt > startAt` (when both supplied) and that any zoomed `toBox` preserves `effectivePhone360Px` readability without clipping headers placed inside `toBox`.
- **Remotion Rendering (`MotionDiagrams.tsx`):**
  - Smoothly interpolate `viewBox` (`vx vy vw vh`) via `windowProgress(progress, startAt, endAt)` over the inner diagram `<svg>`, keeping outer title/subtitle plate chrome anchored stably in screen bounds while the vector diagram pans and zooms smoothly into the mechanism turn!
  - Emit deterministic debug attribute `data-camera-viewbox="..."` for zero-cost multi-frame assertion testing.

---

### Core Requirement 2: Circular Magnifier Loupe (`DetailLoupeOverlay`)

- Add `DetailLoupeSpecSchema` in `studio/src/motion-diagrams/types.ts` (re-exported via `motion-diagrams/index.ts`):
  ```ts
  detailLoupe?: {
    anchorX: number;      // 0.05..0.95 (target point on base image / diagram)
    anchorY: number;      // 0.05..0.95
    cxPct: number;        // 0.16..0.84 (screen center X of magnifier circle)
    cyPct: number;        // 0.18..0.78 (screen center Y of magnifier circle)
    radiusPx?: number;    // 110..210 (scaled linearly against 1920x1080)
    zoomFactor?: number;  // 1.8..4.0 (default 2.4)
    label?: string;       // <= 32 chars (borderless pill/caption outside circle)
    revealAt?: number;    // 0.10..0.70 normalized scene progress (default 0.25)
    accentTone?: 'accent' | 'danger' | 'fluid';
  }
  ```
- Wire optional `detailLoupe` cleanly onto:
  - `VisualDirectorBeatReplySchema` (`visual-director/schema.ts`),
  - `VisualPlanBeatSchema` (`types/production-bible.ts`),
  - `ExplainerSceneInput` (`remotion/types.ts`), and
  - `path-b-explainer.ts` + `benchmark-explainer.ts` scene mappers.
- **Validation (`motion-diagrams/layout.ts` / `visual-director/index.ts`):**
  - Enforce `validateDetailLoupeLayout(loupe, { format, captionsEnabled })`: reject/drop `detailLoupe` cleanly if the circle (`cxPct`, `cyPct`, `radiusPx`) overlaps `getCardSafeZones` bottom caption/control bands, touches `title` headers, or sits too close to `anchorX`/`anchorY` (`distance < radiusPx * 0.55` unless inset center offsets cleanly away from anchor). Never crash the run if a malformed `detailLoupe` fails validation — drop the optional overlay and log downgrade cleanly!
- **Remotion Rendering (`studio/src/remotion/components/DetailLoupe.tsx` wired in `SceneLayer.tsx`):**
  - On `ai-still` beats carrying `detailLoupe`: spring-scale open at `revealAt` (`0 → 1`), render a subtle dim/focus ring over the background, draw a clipped circular zoomed copy of `imgSrc` centered at `(anchorX, anchorY)` with `zoomFactor`, ring border styled from `VisualSkin`, soft radial drop shadow, crisp hairline leader line from circle rim to `(anchorX, anchorY)`, and clean borderless label!
  - On `motion-diagram` beats carrying `detailLoupe`: render zoomed `<svg>` clone region anchored similarly cleanly.

---

### Core Requirement 3: CAD Dimension Ticks (`dimensions[]` in `chamber-and-barrier`)

- Extend `ChamberAndBarrierDiagramSchema` (`studio/src/motion-diagrams/types.ts`) with optional `dimensions?: DimensionSpec[]` (`0–3` items):
  - `{ id?, x1: 0..1000, y1: 0..562, x2: 0..1000, y2: 0..562, label: string (<= 24 chars), offsetPx?: -45..45, revealAt?: 0..1, tone?: 'accent' | 'danger' | 'neutral' }`
- **Render (`MotionDiagrams.tsx`):**
  - Draw thin perpendicular extension lines (`strokeWidth={1.5}`), crisp end tick slashes / inward arrows along the offset dimension span, and upright sans/mono measurement text centered along the dimension line with opaque paper backing strip (`>= 4px` pad) so lines never cut through digits!
- **Validate (`motion-diagrams/layout.ts`):**
  - Add every dimension `label` `CardBox` into pairwise `boxesOverlap` + safe-zone + `MAX_READING_WPS` word budget checks.

---

### Core Requirement 4: 5 Parameterized Channel Visual Skins (`studio/src/motion-diagrams/skins.ts`)

- Add **`VISUAL_SKIN_KEYS`** (`['warm-drafting-plate', 'blueprint-force-slate', 'halftone-editorial', 'noir-dossier', 'playful-papercraft'] as const`) cleanly in `studio/src/motion-diagrams/skins.ts`:
  1. **`warm-drafting-plate`** *(default — backward compatible)*: `#F6F2E9` ivory paper grain, subtle orthographic grid (`opacity: 0.11`), `#1E293B` slate ink, `#1D4ED8` / `#C2410C` accents, diagonal zone hatching.
  2. **`blueprint-force-slate`**: Cobalt/navy gradient plate (`#0B1633` → `#13234D`), hairline cyan orthographic grid (`opacity: 0.14`), crisp `#FAFCFF` type, yellow amber (`#FFD458`) primary highlight, ice cyan (`#38BDF8`) fluid, coral (`#FF917B`) danger/elevation (`engineering-force-diagram` color grammar).
  3. **`halftone-editorial`**: Warm newsprint paper (`#F5F0E6`), dot-halftone SVG corner/accent `<pattern>`, bold high-contrast black ink tags (`#131313`), punchy yellow highlighter lead strip (`#FACC15`) (`vox-halftone` spirit).
  4. **`noir-dossier`**: Moody dark slate (`#0F172A` → `#090D16`) with radial spotlight vignette, thin muted cool borders (`#334155`), restrained silver type (`#E2E8F0`), single crimson focal trace (`#EF4444`) (`lemmino` / documentary essay spirit).
  5. **`playful-papercraft`**: Warm cream canvas (`#FFFBF2`), layered paper cut drop shadows (`<feDropShadow>`), rounded bold UI radii, playful vibrant high-contrast semantic accents (`#2563EB`, `#F59E0B`, `#10B981`, `#EF4444`) — cleanly decoupled and ready for future post-`P4` channels without code edits.
- **Profile & Pipeline Wiring (Strictly Backwards-Compatible):**
  - Add optional `visualSkin: z.enum(VISUAL_SKIN_KEYS).optional()` to `ChannelProfileVisualSchema` (`studio/src/channel-profile/schema.ts`), exposed on `ResolvedChannelConfig.visualSkin: VisualSkinKey | null` (`channel-profile/resolve.ts`).
  - Pass `visualSkin` cleanly through `ProductionBible.channelProfile`, `ExplainerCompositionProps` (`remotion/types.ts`), `benchmark-explainer.ts` (`--visual-skin <key>` CLI flag optional for zero-profile testing), `path-b-explainer.ts`, `EditorialCards.tsx`, `MotionDiagrams.tsx`, and `DetailLoupe.tsx` (explicit `cardPalette` overrides still merge cleanly on top of the selected skin palette!).

---

### Core Requirement 5: 5 Codified Hook Blueprints (`StoryArchitect` + `VisualDirector`)

- Update `buildStoryArchitectSystemPrompt` and `buildVisualDirectorSystemPrompt` in `studio/src/prompts/system-prompts.ts` (Layer 2, strictly zero channel literals!) with the 5 proven 0–3.5s visual-verbal hook archetypes (adapted from `retention-hooks.md`):
  1. **Scale / Metric Paradox:** Put the counterintuitive figure next to its baseline (`dynamic-chart` `'counter-gauge'`/`'stacked-threshold'` + spring stamp badge) while Beat 0 names the paradox directly.
  2. **Divergence Gap:** Pair an early shared trajectory separating dramatically (`animated-curve` with gradient fill + tracking tip).
  3. **Myth Redaction:** Show the familiar assumption briefly, then sweep a highlighted strike/redaction strip (`highlightSweep` / `highlightBand`) and stamp the true mechanism above.
  4. **Scale Shock:** Open on a zoomed detail/small unit and pan/zoom smoothly (`cameraFocus`) across the full structure.
  5. **Chokepoint Zoom:** Open on a spatial system (`ai-still` or `chamber-and-barrier`) and pop a circular `detailLoupe` or `cameraFocus` tight onto the single narrow bottleneck causing failure.
- Ensure `VisualDirector` prefers `detailLoupe` on up to `2–4` key `ai-still` detail beats per episode (when isolating a structural flaw, microscopic agent, joint, or street detail) and `cameraFocus` on complex `chamber-and-barrier` / `system-flow` diagrams, while keeping every prompt free of multi-panel collages.

---

## Schema Impact

**No database or Prisma schema changes.**
`visualSkin` sits inside `ChannelProfileVersion.data` JSON (`ChannelProfileVisualSchema`, `.strict()`, optional so existing rows parse cleanly), and `cameraFocus`, `dimensions[]`, and `detailLoupe` are strictly optional fields on Zod JSON schemas in `ProductionBible`.

---

## Business Logic / State Transition

### Preconditions
- `P3-T4` (`MotionDiagram`) and `P4-T1A` (`path-b-explainer.ts`, `render-qa.ts`) are merged cleanly on `origin/main`.

### Postconditions
- Unconfigured profiles (`visualSkin === undefined`) default identically to `'warm-drafting-plate'`.
- Any malformed or colliding `cameraFocus`, `dimensions[]`, or `detailLoupe` degrades cleanly (drops optional zoom/loupe or downgrades to `stillPrompt`) without aborting renders.
- `render-qa.ts` validates real animated pixel progression (`maxMotionDiff >= 1.2`) and non-blank contrast (`pixelStd >= 4.5`) across `cameraFocus`, `detailLoupe`, and all 5 `visualSkin`s at `$0.00`.

---

## Implementation

### R0. Inspect First (Record Confirmed / Discrepancy / Unknown in Report)
1. `studio/src/channel-profile/{schema,resolve}.ts`
2. `studio/src/motion-diagrams/{types,layout,schema-prompt,index}.ts` & `__fixtures__/four-domain-stress.ts`
3. `studio/src/remotion/{types,render,render-qa,math,ExplainerVideo}.ts*` & `components/{MotionDiagrams,SceneLayer,EditorialCards}.tsx`
4. `studio/src/prompts/system-prompts.ts`, `studio/src/story-tests/story-architect.ts`, `studio/src/agents/visual-director/{schema,index}.ts`, `studio/src/run-pipeline/path-b-explainer.ts`, `studio/scripts/benchmark-explainer.ts`

### Files to Create
- `studio/src/motion-diagrams/skins.ts` — 5 parameterized `STUDIO_VISUAL_SKINS` presets (`VisualSkinKey`, palette derivation, SVG pattern config).
- `studio/src/remotion/components/DetailLoupe.tsx` — Spring-revealed circular magnifier loupe component with drop shadow, leader line, and borderless label.
- `docs/execution/path-b/reports/phase3-task5.md` — Final report (R0 table, `$0.00` skin & `render-qa` Chromium results, live `180s` verification summary, PNG inspection notes, channel-literal scan).

### Files to Modify
- `studio/src/motion-diagrams/{types,layout,schema-prompt,index}.ts` & `__fixtures__/four-domain-stress.ts` — Add `cameraFocus`, `dimensions[]`, `detailLoupe` validation + overlap guards, and exercise them across the 4-domain fixtures.
- `studio/src/channel-profile/{schema,resolve}.ts` — Add optional `visualSkin` to `ChannelProfileVisualSchema` and `ResolvedChannelConfig`.
- `studio/src/types/production-bible.ts` & `studio/src/agents/visual-director/{schema,index}.ts` — Add optional `detailLoupe` onto beats + validation fallback.
- `studio/src/remotion/{types,render,render-qa,ExplainerVideo}.ts*` & `components/{MotionDiagrams,SceneLayer,EditorialCards}.tsx` — Wire `visualSkin`, `cameraFocus` interpolated SVG `viewBox`, `dimensions[]` CAD ticks, `DetailLoupeOverlay`, and `render-qa` multi-skin + zoom/loupe assertions.
- `studio/src/prompts/system-prompts.ts` — Inject the 5 codified retention hook archetypes cleanly into Layer 2 `StoryArchitect` and `VisualDirector` prompts + `buildMotionDiagramPromptSpec` updates (`detailLoupe`, `cameraFocus`, `dimensions[]`).
- `studio/src/run-pipeline/path-b-explainer.ts` & `studio/scripts/benchmark-explainer.ts` — Pass `visualSkin` & `detailLoupe` cleanly through both orchestrator and CLI harness (including optional `--visual-skin` CLI override).
- Tests: `studio/src/motion-diagrams/motion-diagrams.test.ts`, `studio/src/remotion/components/motion-diagrams-render.test.tsx`, `studio/src/channel-profile/profile.test.ts` (or equivalent resolved config test), `studio/src/agents/visual-director/visual-director.test.ts`, `studio/src/channel-direction/prompt-neutrality.test.ts`, `studio/src/agents/prompt-goldens.test.ts`.

### Non-Goals
- Do **not** build Three.js WebGL shaders, Playwright HTML-screenshot renderers (`render-video.mjs`), `edge-tts`, or per-episode `.tsx`/`.js` code generation.
- Do **not** alter `app/` UI screens (`P4-T2` scope) or start live `600s` `B1`–`B3` benchmarks here (`P4-T1B` after `P3-T5` merges).

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx tsc --noEmit --strict --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --resolveJsonModule --skipLibCheck --baseUrl . scripts/benchmark-explainer.ts

# Unit, layout overlap, all 5 visual skins, cameraFocus/detailLoupe Chromium render-qa, & neutrality checks ($0.00)
npx vitest run src/motion-diagrams/ src/remotion/ src/channel-profile/ src/agents/visual-director/ src/story-tests/ src/prompts/ src/channel-direction/prompt-neutrality.test.ts src/agents/prompt-goldens.test.ts

# Zero-cost Remotion stub test verifying visualSkin + detailLoupe + cameraFocus ($0.00)
npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 45 --stub --renderer remotion --visual-skin halftone-editorial

# Single live 180s verification (ONLY after all $0.00 checks above pass; reuse approved script if available to cut spend)
npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --renderer remotion --max-usd 1.80
```

### Verification Criteria
1. All 5 `STUDIO_VISUAL_SKINS`, `cameraFocus` `viewBox` transitions, `dimensions[]` CAD ticks, and `detailLoupe` insets pass `render-qa.ts` pixel variance & motion assertions (`pixelStd >= 4.5`, `maxMotionDiff >= 1.2`) and `layout.ts` overlap checks at `$0.00`.
2. Zero channel-specific literals added across `studio/src/` (`STATUS` rule 4).
3. `1` live `180s` run verifies hook blueprint opening, smooth `cameraFocus`/`detailLoupe`, `MultimodalCritic` `overallPass: true`, and extracted start/mid/end PNG inspection before opening PR.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P3-T4` (`PR #228` merged), `P4-T1A` (`PR #229` merged).
- **Deliverables:** `skins.ts`, `DetailLoupe.tsx`, `cameraFocus`, `dimensions[]`, retention hook prompts, `$0.00` `render-qa` checks across all 5 skins, `1` live `180s` verified cut, and [phase3-task5.md](../reports/phase3-task5.md).
- **Unblocks:** `P4-T1` Step 1 live `600s` (`B1`–`B3`) benchmarks at full stylized editorial quality.

---

## Revision Log

- **r1 (2026-12-20):** Initial specification adapting the remaining editorial craft patterns from MIT `doorlessai/explainer-video` (`cameraFocus`, circular `detailLoupe`, CAD `dimensions[]`, 5 parameterized `visualSkin` presets, and 5 retention hook blueprints) cleanly into `7AI`'s React/SVG Remotion pipeline.
