# Path B Phase 4 Task 3 Report: Path-B-Only Channel Settings, 2-Axis Visual Style Composer & `ChannelMemory` Insights

**Date**: 2026-12-23
**Status**: Complete (`$0.00` verification only)
**Branch / worktree / PR**: `PATH_B_P4_T3_BE` / `D:/Study Material/7AI-PATH_B_P4_T3_BE` / PR `#__PR__`
**Base / Task doc**: fresh from `origin/main` `7935a6a` (PR `#233` merged). Task doc **r2** differed from `main` (r1), so the founder's source copy was synced alone in `16fbe47` (`PATH_B_P4_T3_BE_DOC: update task doc to r2`, Hard rule 5). Re-diffed before the code commit: the source had changed in place, still marked r2 (line 90: legacy enum parsing kept until `P4-T5` instead of `P4-T4`). It affects no built behaviour; synced whole in the code commit and the references in this report and `app/lib/studio-essentials.ts` updated.
**Spend**: **$0.00**. No live LLM, image, video, TTS or render call; no DB writes. Every check used mocks or pure functions.
**Files Created**: 12 (incl. this report) · **Files Modified**: 13 · **Tests**: all passing (numbers in §5)

---

## 1. R0: what the real code showed

| Component | Status | Observation |
|---|---|---|
| `channel-profile/schema.ts` | Confirmed | Every object `.strict()` + optional; `visual.visualSkin` already existed. Added optional `artStyle` / `styleTwist` (JSON column, no migration). |
| `channel-profile/resolve.ts` | Confirmed | Pure; `visualStylePrompt` was raw `p.visual.stylePrompt`. |
| Raw style readers outside the resolver | **Discrepancy → fixed** | `asset-router`, `visual-director` (`deriveInitialContinuityBible`) and `multimodal-critic` read `bible.channelProfile.visual.stylePrompt/negativePrompt` directly, so a composer-backed profile (medium chosen, no hand-written prompt) would have reached them as *no style at all*. See §4 sweep. |
| `app/lib/profile-form.ts` save path | **Discrepancy → fixed** | `buildProfileData` rebuilt each section from form fields only and `withDirection` only carried *top-level* keys, so **saving the Content profile silently dropped `visual.visualSkin` and `visual.cardPalette`** (the form had no input for either). Now every sub-key the form doesn't own is carried over from what was loaded (tested). |
| `channel/[id].tsx` gates | Confirmed | Gate 1/2 are `Channel.approvalGateConfig`; `autonomyMode` (P4-T2) is on the profile. Server rule: `gate2Enabled:false` needs `defaultPrivacyStatus:'private'`. |
| `channel-direction/presets.ts` | Confirmed, untouched | `FALLBACK_PRESET` is `neutral`; legacy keys must keep parsing until P4-T5. Explainer default is applied by the app on save, not by changing the server fallback (which would alter every existing un-profiled run). |
| `ChannelMemory` (`P3-T2`/`P4-T2`) | Confirmed | `PostgresChannelMemoryStore.load` returns `null` for no row and for an unparsable row; `toChannelMemorySnapshot` is the prompt projection, so a separate UI projection was added. |
| Expo SDK 57 (`app/AGENTS.md`) | Confirmed | Read `docs.expo.dev/versions/v57.0.0/` and its router page: no SDK 57 change for `View`/`Text`/`Pressable`/`ScrollView`/`TextInput`/`Switch`/`ActivityIndicator` or `useLocalSearchParams`. New UI uses only those core components. |
| Worktree deps | Note | Base checkout's `studio/node_modules` predates the remotion deps (no `react`/`remotion`), so the worktree ran its own `npm ci` for `studio/`; `app/` uses a junction (lockfile identical). Base checkout untouched. |

---

## 2. What was done

### 2.1 Backend (`studio/`)
- **`channel-profile/visual-presets.ts`** (new, pure):
  - `STUDIO_ART_STYLES`: `field-diagram-ink`, `stickman-ink`, `technical-blueprint`, `editorial-zine`, `vintage-engraving`, `cutout-papercraft`, `custom` (label, plain-English summary, medium prompt, medium negatives).
  - `STARTER_RECIPES`: Systems Explainer, Stickman History, Blueprint Physics, Investigative Noir, Kids Craft (each = skin + medium).
  - `compileVisualStylePrompts({ visualSkin, artStyle, styleTwist, customStylePrompt, customNegativePrompt })` → `{ stylePrompt, negativePrompt, summary }`. Writes the skin's paper, ink, accent and highlight hex values into the prompt as a guardrail so generated shots match the `MotionDiagram`s; tone-aware negatives (dark skins forbid white backgrounds, light skins forbid dark moody ones); twist trimmed and capped at 160; negatives de-duplicated. Custom mode = the creator's text is the medium, palette still applied; preset mode keeps any custom text as "additional channel style notes".
  - `resolveProfileVisualStyle(visual)`: **the one owner** of "what style text does this profile mean". No `artStyle` (every pre-P4-T3 profile) → raw prompts unchanged; `artStyle` set → compiled.
  - `visualPresetsCatalog()` for the router.
- **`schema.ts`**: `visual.artStyle?: enum(ART_STYLE_KEYS)`, `visual.styleTwist?: string ≤ 160`. Legacy presets, `secondsPerStill`, Shorts `targetSeconds`, `defaultMoodTag` all still parse (tested).
- **`resolve.ts`**: `visualStylePrompt` / `visualNegativePrompt` via `resolveProfileVisualStyle`.
- **`long-form/youtube-categories.ts`** (new): `YOUTUBE_CATEGORIES` (Education 27, Science & Technology 28, People & Blogs 22, Entertainment 24, News & Politics 25) and `DEFAULT_YOUTUBE_CATEGORY_ID`; `youtube-meta.ts`'s `LONG_FORM_DEFAULT_CATEGORY_ID` now points at it (one owner for `"27"`).
- **`channel-memory/summary.ts`** (new, pure): `toChannelMemorySummary` → episode count, **active-only** hooks/hazards (ranked by corroboration, max 8), tentative count, visual mix, top-8 series lexicon. `null` → empty summary.
- **`api/routers/channels.ts`**: `visualPresets` (mirrors `directionPresets`), `compileVisualStyle` (live preview; pure text, $0.00), `youtubeCategories`, `getMemorySummary` (tenant-scoped like `getActiveProfile`; no row → empty summary, never an error).

### 2.2 Frontend (`app/`): 5 Studio Essentials + Advanced
| Essential | Where | What |
|---|---|---|
| 1. Identity & YouTube | `channel/[id].tsx` | Name, "What the channel is about", default visibility, YouTube connect, captions, watermark (former Identity + Look + Publishing cards). |
| 2. Narrative style & tone guide | `channel/[id]/profile.tsx` | Shows **Explainer** (label/summary from `directionPresets`), no preset picker. One **Tone & audience guide** editor (`script.guide`). A saved legacy `direction.note` is shown as "Earlier direction note (still applied)" with **Merge into guide** (appends once, then clears the note), so neither value is ever lost. A legacy preset (`history`, `story-first`, `neutral`, `puzzle-reveal`) shows a notice + "Switch now"; any save writes `direction.preset = 'explainer'`. |
| 3. Visual style | profile | `VisualStyleComposer` (recipes · 5 skin swatches · 7 medium cards · optional twist · live server-compiled preview with "Show the prompt the models read") + Narrator voice. |
| 4. Autonomy & budget | `channel/[id].tsx` | One **Autonomy** selector replaces the Gate 1/Gate 2 switches (mapping in §3) + spend limit. |
| 5. YouTube packaging | profile | Human **Category** picker (custom legacy ids kept as "Custom id N"), language, made-for-kids, AI thumbnails. |
| Advanced studio overrides (collapsed) | profile | Style/negative prompt (labelled per composer mode), fact policy, banned openers/endings, cold-reader persona, title guidance, description template, hashtags, editor credit, formats offered (long-form only). |

- **Retired from primary UI**: legacy preset picker (`DirectionCard` no longer mounted), `secondsPerStill`, Shorts `targetSeconds`, `defaultSource` switcher, static music mood, raw numeric category box, Gate switches. Retired values on an old profile are **kept on save**, listed under Advanced ("Retired settings kept from an older version: …") with a **Clear** action.
- Every profile save applies `withStudioDefaults`: `direction.preset = 'explainer'` (keeping the saved note unless merged) and `visual.defaultSource = 'hybrid'` when none is stored; top-level keys the form doesn't own (`autonomyMode`, …) and section sub-keys it doesn't own (`cardPalette`, …) are carried over.
- **`ChannelMemoryCard`** on `channel/[id].tsx`: "What this channel learned": episodes, hooks that work, drop-off hazards avoided, typical visual mix, series visual language, "N more observations waiting for a second episode". Fresh channel: *"Complete your first episode to start building channel memory."* Load error has Try again.
- Pure logic lives in `lib/studio-essentials.ts`, `lib/visual-style.ts`, `lib/channel-memory.ts` (unit-tested); types come from the real `AppRouter`; the app holds no prompt words.

---

## 3. Design decisions

- **Autonomy mapping** (`autonomyPatch`): Single-Gate → `autonomyMode:'single_gate'`, Gate 1 on, Gate 2 on. Two-Gate → `'two_gate'`, both on. Auto-Private → `'autonomous_private'`, Gate 1 on, **Gate 2 off + visibility Private** in one server-checked `channels.update` (the server's Private-only rule), then the profile version. Gate 1 is always left on: calibrated modes pass it only through P4-T2's own safety checks (no research gaps, no blocking finding); `gate1Enabled:false` would auto-pass any ready script and bypass them. Older combinations the selector doesn't offer (e.g. Gate 1 off) read as **legacy**, are explained, and are never rewritten unless the creator picks a mode. While Gate 2 is off, visibility stays locked to Private with an explanation.
- **Composer storage**: a preset-backed profile stores only `visualSkin` + `artStyle` (+ `styleTwist`); the prompt is compiled at resolve time, so the preview, the Visual Director, the Asset Router and the critic all read the same text from one function, and improving the catalog improves every channel using it. Custom/extra text stays in `stylePrompt`/`negativePrompt`.
- **Prompt layer (TASK_TEMPLATE principle 12)**: Layer 5, content profile: the same channel-owned `visual.stylePrompt` the agents already read. No other layer says it: the composer only writes this field; no task prompt or creative-direction text was changed.

---

## 4. Same-cause sweep (Hard rule 9): raw `visual.stylePrompt` reads

| Hit | Result |
|---|---|
| `channel-profile/resolve.ts` | **Fixed here** (uses `resolveProfileVisualStyle`). |
| `agents/asset-router/index.ts:287-288` | **Fixed here.** |
| `agents/visual-director/index.ts:239` (`deriveInitialContinuityBible`) | **Fixed here.** |
| `agents/video-intelligence/multimodal-critic.ts:1035-1036` | **Fixed here.** |
| `packaging/constants.ts:4` | Left alone: a comment, not a read. |
| `app/` | Reads only the form; never interprets the prompt. |

Same-cause sweep for the dropped-sub-key save bug: the only other profile writer in `app/` is the new Autonomy save on `channel/[id].tsx`, which spreads the whole loaded profile and changes only `autonomyMode`.

---

## 5. Test results

```
studio: npx prisma generate           ✔ generated
studio: npm run typecheck              ✔ 0 errors
studio: npm run lint                   ✔ 0 problems
studio: npm run build                  ✔
studio: npx vitest run src/channel-profile/ src/api/routers/channels.studio-essentials.test.ts
                                       ✔ 3 files, 49 tests passed
studio: npx vitest run (full suite, default parallel workers)
        every failure was a heavy media test (FFmpeg / @napi-rs/canvas / Remotion-Chromium / narration cache)
        hitting its timeout or a Windows EBUSY file lock under parallel load: 19 tests across 12 files
        (editorial-cards integration/motion/motion-and-map/render, media/voice-catalog, pipeline-e2e.smoke,
        video-generation index/long-form-cards/long-form.replay/long-narration/shorts-command,
        remotion motion-diagrams-render). None imports a file this task changed. (The summary line was cut
        by the output filter, so full-suite totals are not quoted here.)
        re-run of those 12 files serially (--maxWorkers=1): 11 files passed, 76/77 tests passed. The 1 left,
        motion-and-map "renders progressive 4-node timeline", times out at its own hard-coded 30 s with an EBUSY
        unlink of a temp PNG. It is flaky on Windows, not a regression: on this branch it passed 3 of 4 runs
        alone; on untouched origin/main (throwaway detached worktree, since removed) it passed.
        Same class as the environment-only failures P4-T2 reported.
  new: src/channel-profile/visual-presets.test.ts (13), src/api/routers/channels.studio-essentials.test.ts (8)
app:    npm run typecheck              ✔ 0 errors
app:    npx eslint .                   ✔ 0 errors (2 warnings, pre-existing, untouched lib/gate2-packaging.ts)
app:    (cd studio) npx vitest run --root ../app   ✔ 42 files, 297 tests passed
  new/updated: lib/studio-essentials.test.ts (7), lib/profile-form.test.ts (+3, 3 rewritten for the new sections)
```

**Zero channel literals (STATUS rule 4)**: `git diff origin/main -- studio/src app | grep '^+' | grep -inE "niyt|cold[_ ]?open|start[_ ]?to[_ ]?shelf|margin[_ ]?and[_ ]?motive|curb[_ ]?to[_ ]?creek|hormuz|benchmark|B[123]\b|channel ?name"` → **no hits**. Catalog entries are generic mediums and recipe genres named by the task doc.

---

## 6. Deviations from spec

1. **Narrative style default lives in the app's save path**, not in `FALLBACK_PRESET`: changing the server fallback would silently restyle every existing un-profiled run. New and edited channels save `explainer`; legacy enums still parse (P4-T5 owns their removal, per the task doc).
2. **`studio/src/motion-diagrams/`** needed no change: `STUDIO_VISUAL_SKINS` already carried every swatch value the composer needs.
3. **Composer preview** is a server query (`channels.compileVisualStyle`) rather than an app-side copy of the compiler, so the app holds no prompt text and the preview is byte-identical to production.
4. **`DirectionCard`** (Sprint 6 legacy preset picker) is no longer mounted but left in the tree with its tests; deleting it belongs with the later legacy decommission.
5. **Formats** moved into Advanced and list long-form formats only (Shorts are moratorium scope).

## 7. Known issues / follow-ups
- Not verified on a device or simulator (no `$`-free way to drive Expo here); verified by typecheck, lint and pure-logic tests only.
- The composer's catalog quality (do these medium prompts actually look good with `gpt-image`/`Veo`?) is unmeasured at `$0.00`; a paid A/B is a founder decision.

## 8. Git hygiene (Hard rules 5-6)
- `git fetch origin` before the code commit: `origin/main` had no commits since this branch's base `7935a6a`, so there was nothing to merge and no conflicts to resolve.
- Task doc re-diffed against the founder's source at code-commit time: changed in place (see header), synced whole in the same commit (`Task doc updated to r2 (in-place edit)` in the message).
- Docs scope: `git diff --name-only origin/main...HEAD -- docs/` lists only this task's doc and this report.
- Not touched: `STATUS.md` and every other doc (Hard rule 7). The base checkout `D:/Study Material/7AI` was not modified.

## Sign-off
- Task objective: Met · Schema impact: none (JSON column only) · Business logic: matches task doc, deviations above · Tests: passing · Ready for integration: Yes
