# Path B Phase 4 Task 3: Path-B-Only Channel Settings, `VisualSkin` Picker & `ChannelMemory` Insights UX

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `app/AGENTS.md`, and `docs/execution/path-b/tasks/phase4-task2-calibrated-autonomy-and-single-gate-ux.md`.** This file states only Phase 4 Task 3's specifics — the template governs everything else, so do not skip it.

**Revision**: r2, 2026-12-23, added backend+frontend 2-axis Visual Style Composer (`STUDIO_ART_STYLES` + Skin×Medium prompt compiler + `channels.visualPresets` + optional `artStyle`/`styleTwist` on `ChannelProfileVisualSchema`, zero DB migration) alongside `VisualSkinPicker` and `Custom` fallback.  
*(r1, 2026-12-23, first issue.)*

**Objective**: Transform `app/` channel setup & settings (`channel/[id].tsx` + `channel/[id]/profile.tsx`) from a ~25-knob Sprint-4 developer cockpit into a streamlined **Path-B-Only Creator Studio** exposing `VisualSkin` swatches, unified `Autonomy` & human YouTube category controls, consolidated Tone/Style guidance, read-only `ChannelMemory` compounding insights, and collapsed `Advanced` overrides — while hiding legacy presets (`history`, `story-first`, `neutral`, `puzzle-reveal`), Shorts knobs, and obsolete Path A fields (`secondsPerStill`, `defaultSource`, static `defaultMoodTag`).
**Duration**: 2 to 3 days (full-stack `studio/` API projection + Expo `app/`).
**Depends On**: `P4-T2` (Calibrated Single-Gate Autonomy & `ProductionIntelligence` projections).
**Owning Component**: Expo Channel Screens (`app/app/(app)/channel/[id].tsx`, `app/app/(app)/channel/[id]/profile.tsx`, `app/lib/profile-form.ts`), Studio tRPC (`studio/src/api/routers/channels.ts`, `studio/src/channel-profile/`).
**Success Criteria**:
1. Creating or editing a channel in `app/` exposes **5 clear Studio Essentials** (`Identity & YouTube`, `Narrative Style & Tone Guide`, `Visual Style Composer` (`VisualSkin` × `Art Medium` + `Voice`), `Autonomy & Budget`, `YouTube Packaging` with human category names) plus a collapsed **`Advanced studio overrides`** accordion.
2. Legacy Path A UI artifacts (`secondsPerStill`, `script.targetSeconds` for Shorts, manual `defaultSource` switcher, static `defaultMoodTag` dropdown, raw numeric `"27"` category box, and legacy non-Explainer presets `history` / `story-first` / `neutral` / `puzzle-reveal`) are retired from primary creator screens without breaking backend Zod backward-compatibility for historical records.
3. `Channel` screen (`channel/[id].tsx`) displays a read-only **`What This Channel Learned` (`ChannelMemory`)** card summarizing active `provenHookPatterns`, `dropOffHazards`, `visualMixStats`, and `seriesVisualLexicon`.
4. All `studio` and `app` checks (`typecheck`, `lint`, `build`, `vitest`) pass with `$0.00` live AI/video spend and zero channel-specific literals.

---

## Task Requirement

### Context (Existing Behaviour vs. Path B Reality)
1. Today, `app/app/(app)/channel/[id].tsx` (`667` lines) and `app/app/(app)/channel/[id]/profile.tsx` (`708` lines) split channel setup across two screens and **7 folded sections**, asking creators for three separate tone/rule text inputs (`Niche description`, `Direction note`, `Script guide`), raw numeric YouTube `categoryId` (`"27"`), legacy `secondsPerStill` (ignored by Path B's variable-clause `VisualDirector`), and manual `Gate 1` / `Gate 2` toggle edge cases.
2. Meanwhile, `ChannelProfileVisualSchema` (`studio/src/channel-profile/schema.ts`) already supports `visualSkin` (`warm-drafting-plate`, `blueprint-force-slate`, `halftone-editorial`, `noir-dossier`, `playful-papercraft`), and `ChannelMemory` (`P3-T2` + `P4-T2`) already captures compounding channel learning, yet neither is surfaced in `app/`.
3. With 7AI committed exclusively to Path B (`explainer` long-form), legacy presets (`history`, `story-first`, `neutral`, `puzzle-reveal`) and Shorts-only configuration controls only confuse creators.

### Acceptance Criteria
- [ ] **UI Retirement of Legacy Presets & Obsolete Knobs (`app/`):**
  - Default new channels cleanly to `direction.preset = 'explainer'` and `visual.defaultSource = 'hybrid'` without asking users to pick among legacy presets (`history`, `story-first`, `neutral`, `puzzle-reveal`) or manual `AI + Motion` / `AI images` / `Stock` toggles.
  - Hide `visual.secondsPerStill`, `script.targetSeconds` (Shorts 15–60s), and `audio.defaultMoodTag` (since `AudioDirector` picks mood per chapter) from primary settings UI (moving any still-needed override safely into collapsed `Advanced` or omitting obsolete Path A pacing fields).
- [ ] **2-Axis Visual Style Composer — Backend Registry + Frontend Picker (`studio/` + `app/`):**
  - **Backend (`studio/src/channel-profile/` + `studio/src/motion-diagrams/` + `channels.ts`):**
    - Add a curated `STUDIO_ART_STYLES` catalog (`field-diagram-ink`, `stickman-ink`, `technical-blueprint`, `editorial-zine`, `vintage-engraving`, `cutout-papercraft`, plus `'custom'`) and starter recipe bundles (*Systems Explainer*, *Stickman History*, *Blueprint Physics*, *Investigative Noir*, *Kids Craft*), zero channel-specific literals.
    - Add a pure `compileVisualStylePrompts({ visualSkin, artStyle, styleTwist, customStylePrompt, customNegativePrompt })` helper that merges the chosen `Art Medium` with the active `VisualSkin`'s paper background & accent palette guardrails (preventing `gpt-image`/`Veo` from clashing with `MotionDiagram`s) into `visual.stylePrompt` and `visual.negativePrompt`.
    - Add optional `artStyle` and `styleTwist` fields inside `ChannelProfileVisualSchema` (`studio/src/channel-profile/schema.ts`, stored in `ChannelProfileVersion.data` `Json` — zero Postgres migrations) and expose `channels.visualPresets` in `studio/src/api/routers/channels.ts` (mirroring `channels.directionPresets`) returning the 5 `STUDIO_VISUAL_SKINS` + `STUDIO_ART_STYLES` + starter recipes.
  - **Frontend (`app/`):**
    - Render a visual **2-Axis Style Composer** (`VisualSkin` color/paper swatches × `Art Medium` visual cards + optional 1-line era/setting twist + live plain-English preview of the resulting look, plus `Custom` mode unlocking raw `stylePrompt` editing).
    - Tapping a starter recipe or mixing Skin × Medium auto-compiles `visual.stylePrompt` & `visual.negativePrompt` cleanly so beginners never write prompt engineering while full manual override stays available via `Custom` / `Advanced`.
- [ ] **Consolidated Guidance & Unified Autonomy UX:**
  - Combine `Script guide` + `Direction note` UX into one clear optional **"Tone & Audience Guide"** editor (preserving backward compatibility in `profile-form.ts` so existing `direction.note` / `script.guide` values are never lost).
  - Replace confusing `Gate 1` / `Gate 2` toggle interactions on `channel/[id].tsx` with one clear **`Autonomy`** selector (`Single-Gate (Recommended)` / `Two-Gate` / `Auto-Private`), preserving the server's `Private`-only safety constraint cleanly in the UI.
  - Replace raw numeric `categoryId` input (`"27"`) with a typed human-readable **YouTube Category** selector (`Education` -> `"27"`, `Science & Technology` -> `"28"`, `People & Blogs` -> `"22"`, `Entertainment` -> `"24"`, `News & Politics` -> `"25"`, plus custom fallback if legacy ID differs).
- [ ] **Collapsed `"Advanced studio overrides"` Drawer:**
  - Group power-user fields (`stylePrompt` custom text, `negativePrompt`, `factPolicy`, `bannedOpeners`, `bannedEndings`, `readerPersona`, `titleGuidance`, `descriptionTemplate`, `hashtagsBase`, `editorCredit`, `offeredFormatKeys`) under one collapsed `"Advanced studio overrides"` section.
- [ ] **Read-Only `ChannelMemory` Insights Card:**
  - Expose a lightweight `channels.getMemorySummary` tRPC query in `studio/src/api/routers/channels.ts` returning `provenHookPatterns` (active), `dropOffHazards` (active), `visualMixStats`, `seriesVisualLexicon`, and episode count from `PostgresChannelMemoryStore`.
  - Render a clean read-only **"What This Channel Learned"** card on `channel/[id].tsx` (gracefully empty/helpful on 0-episode fresh channels).
- [ ] **Testing Spend Lock (`$0.00`):** Verify all `studio/` and `app/` logic strictly with unit/integration mocks (`$0.00` live AI/rendering).
- [ ] **Zero Channel Literals (`STATUS` rule 4):** Proven by scan across `studio/` and `app/`.

---

## Schema Impact

**No new Postgres migrations required.**  
All fields (`visual.visualSkin`, optional `visual.artStyle` / `visual.styleTwist`, `autonomyMode` from `P4-T2`, `script.guide`, `direction.note`, `packaging.*`) live inside `ChannelProfileVersion.data` (`Json`), and `ChannelMemory` already exists in Postgres (`channel_memories`, `P3-T2`).

---

## Business Logic / State Transition

### What this task implements
Simplifies creator channel configuration and closes the visibility loop by surfacing `ChannelMemory` learning inside the Channel workspace while retiring legacy presets and Path A sliders from user-facing forms.

### Preconditions
- `P4-T2` (`autonomyMode`, `seriesVisualLexicon`) is merged on `main`.
- Existing `ChannelProfileDataSchema` preserves optional keys so older saved profile JSON versions load without error.

### Postconditions
- Saving channel settings or profile updates creates a valid `ChannelProfileVersion` with `direction.preset = 'explainer'`, chosen `visualSkin`, unified `autonomyMode`, and valid numeric YouTube `categoryId`.
- Channels with `>= 1` analyzed episodes display real learned hooks, avoided hazards, and `seriesVisualLexicon` cues in `app/`.

### Failure Modes & Handling
- **Fresh DB / 0-episode channel:** `channels.getMemorySummary` returns empty counts cleanly; UI renders *"Complete your first episode to start building channel memory."*
- **Historical profile containing `preset: 'history'` or `secondsPerStill`:** `profile-form.ts` preserves untouched keys on save without throwing validation errors, while gently defaulting edited narrative style to `'explainer'`.

---

## Implementation

### Files to Create
- `studio/src/channel-profile/visual-presets.ts` — Curated `STUDIO_ART_STYLES` catalog (`6` 2D mediums + `custom`), starter recipes, and pure `compileVisualStylePrompts` compiler (`visualSkin` + `artStyle` + optional `styleTwist`).
- `app/components/VisualStyleComposer.tsx` — 2-axis `VisualSkin` palette swatches × `Art Medium` visual cards + starter recipes + optional twist + live compiled summary (`Custom` mode unlocks raw `stylePrompt`).
- `app/components/ChannelMemoryCard.tsx` — Read-only insights card showing proven hooks, avoided hazards, visual mix, and `seriesVisualLexicon`.
- `studio/src/long-form/youtube-categories.ts` (or extend `studio/src/long-form/youtube-meta.ts`) — Human-readable YouTube Category ID map shared cleanly.

### Files to Modify
- `studio/src/channel-profile/schema.ts` & `resolve.ts` — Add optional `artStyle` & `styleTwist` on `ChannelProfileVisualSchema` and resolve compiled `stylePrompt` defaults cleanly when preset-backed.
- `studio/src/api/routers/channels.ts` — Add `visualPresets` query (returning skins, art styles, and starter recipes) and `getMemorySummary` read-only query backed by `PostgresChannelMemoryStore` + `toChannelMemorySnapshot`.
- `studio/src/channel-profile/defaults.ts` (if present) / `schema.ts` — Ensure `explainer` is the clean creation default while keeping legacy enum parsing backward-compatible until `P4-T5`.
- `app/app/(app)/channel/[id].tsx` & `app/app/(app)/channel/[id]/profile.tsx` — Streamline into Path-B-only **5 Studio Essentials** + collapsed `Advanced` drawer + `VisualStyleComposer` + `ChannelMemoryCard`.
- `app/lib/profile-form.ts` & related tests (`app/components/*.test.ts`) — Update form mapping/tests for `visualSkin`, `artStyle`, `styleTwist`, unified `autonomyMode`, human `categoryId`, merged guide UX, and collapsed `Advanced`.

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/api/ src/channel-profile/ src/channel-memory/

cd ../app
npm run typecheck
npx eslint .
cd ../studio && npx vitest run --root ../app
```

### Expected Results
- `studio` and `app` typecheck, lint, build, and Vitest suites pass with zero failures and `$0.00` live LLM/media spend.
- Channel settings UI works cleanly on both a fresh empty Postgres DB (`0` episodes) and populated `ChannelMemory` fixtures.
- Zero channel-specific literals in `studio/src/` or `app/`.
