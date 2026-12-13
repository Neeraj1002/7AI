# Path B Phase 2 Task 1: Search-Grounded Research, Story Architect & Autonomous Script Critic Loop

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` and `docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`.** This file states only Phase 2 Task 1's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.
**Status**: **Partially Implemented (PR pending)** — Story Architect (`story-architect.ts`), Writer targeted `priorDraft` rewrite, `findBannedPhraseViolations`, and Autonomous Script Critic Loop (`critic-loop.ts`) are **Implemented** on branch `PATH_B_P2_T2_BE` (`B2-2`, commit `27420b5`, pending merge). Gemini Google Search Grounding (`studio/src/research/client.ts`) and `ProductionBible` persistence remain open.

**Objective**: Upgrade Explainer script quality from 1-shot ungrounded drafting to an intelligent editorial pipeline by: (1) adding Gemini Google Search Grounding inside `studio/src/research/` to enrich and verify facts beyond pasted brief URLs, (2) introducing a reasoning-enabled **Story Architect** (`story-architect`) before prose generation, and (3) wiring an autonomous **Writer ↔ Script/Fact Critic loop** (combining `checkBrief`, `groundModelFindings`, `prose-lint.ts`, Part B retention critique across full chapters, and `patchScriptFromFindings`) bounded to `<= 2` auto-revisions before any visual/audio spend.
**Duration**: 4 to 5 days (backend engineer; prompt-layer compliance, unit/mocked loop tests, and live `B1`–`B3` script A/B checks).
**Depends On**: `P1-T2` (`ProductionBible`, `research/` contract, `@ai-sdk/google` + `reasoning: 'adaptive'`), Founder Action `N1` (`GEMINI_API_KEY`).
**Owning Component**: Research (`studio/src/research/`), Story Architect (`studio/src/agents/story-architect/`), Script Generation & Review (`studio/src/agents/script-generation/`, `studio/src/agents/script-review/`, `studio/src/story-tests/`).
**Success Criteria**:
1. Given any Explainer brief (`B1`–`B3`), `research/` merges pasted `fetcher.ts` excerpts with Google Search Grounding results into `ProductionBible.research.verifiedFacts[]` with explicit URLs, units, dates, and uncertainty flags.
2. `StoryArchitect` (`purpose: 'story-architect'`, reasoning ON) reads `research` + `ChannelMemory` and emits a chapter-by-chapter `StoryArchitecture` (opening paradox, causal "because/therefore" thread per chapter, turning point, physical mechanism anchor) consumed directly by `ScriptWriter` (replacing the dead 1-beat `storySpine` stub).
3. Script Critique combines deterministic `checkBrief` + `groundModelFindings` + `prose-lint.ts` + LLM Narrative/Cold-Reader Critic (covering *all* chapters, fixing `LONG_SWIPE_FRACTION = 0.15` blind spot) and auto-iterates up to `2` rounds via `fixNotes` before locking `ProductionBible.script.status = 'approved'`.
4. Zero invented figures/dates pass into `sanctionedScriptText`; every prompt edit respects `PROMPT_LAYERS.md` Layers 1–8; zero channel-specific literals exist in `studio/src/`.

---

## Task Requirement

### Context (Existing Behaviour)
1. **No web-search research:** `runIntakeStage` (`state-machine.ts:295-308`) runs `fetcher.ts` on URLs explicitly pasted in the brief. If a user submits a 2-sentence Explainer topic or misses one engineering metric, the writer must either stall or invent details.
2. **Dummy `storySpine` & 1-shot drafting:** `state-machine.ts:399-413` builds a fake 1-beat `storySpine` that is never passed to `generateScript`. `generateLongScript` generates all chapters in one call without a causal narrative arc.
3. **Dead grounding & 1-shot review:** `checkBrief` (`script-review/brief-checks.ts:17`) and `groundModelFindings` (`grounded-findings.ts:36`) have zero production callers. `state-machine.ts:376` hardcodes `fixNotes = undefined`, `script-review/index.ts:13` sets `MAX_SCRIPT_REVIEW_AUTO_RETRY_ATTEMPTS = 0`, and `story-tests/script-check.ts:54-69` (`locateSwipe`) ignores boredom/drop-off after the first `15%` (`LONG_SWIPE_FRACTION`) of the script.

### Required Behaviour & Acceptance Criteria
- [ ] `studio/src/research/client.ts` implements Google Search Grounding via `@ai-sdk/google` (`llm/client.ts` boundary or `research-grounding` tool invocation), merging with `content-evidence/fetcher.ts` outputs into `ResearchDossier` (`verifiedFacts[]`, `sources[]`, `openQuestions[]`). Untrusted external web text stays inside `<untrusted_source_excerpt>` delimiters (`PROMPT_LAYERS.md` Rule 7).
- [ ] `studio/src/agents/story-architect/index.ts` implements `buildStoryArchitecture(bible)` (`reasoning: 'adaptive'`, `story-architect` purpose) producing `hookParadox`, `centralQuestion`, `chapters[]` (`title`, `causalRole`, `turn`, `mechanismVisualAnchor`, `factIds[]`, `targetSeconds`), and optional `channelMemoryApplied[]`.
- [ ] `ScriptWriter` drafts spoken Explainer narration strictly grounded in `ResearchDossier.verifiedFacts[]` and `StoryArchitecture`, keeping `brief-only` policy strict and passing `ChannelProfileData` rules cleanly via `PROMPT_LAYERS.md`.
- [ ] Autonomous `runScriptCriticLoop(bible, { maxIterations: 2, budgetCapUsd })`:
  - Runs deterministic `checkBrief` (numeric/unit/hedge violations) + `groundModelFindings` + `lintScriptOutput` (`prose-lint.ts`) — wiring previously dead modules into the loop.
  - Runs LLM Narrative + Full-Script Cold Reader (`story-cold-reader` updated to score **every chapter** for retention sag, cliché openings, and causal breaks, not just `first 15%`).
  - If blocking findings exist and `iteration < 2`, re-prompts `ScriptWriter` / `patchScriptFromFindings` with structured `fixNotes` and re-verifies.
  - Fails fast (`bible.script.status = 'rejected'`) before any image/video/TTS spend if unresolvable factual fabrication remains after 2 loops.
- [ ] Every new/edited prompt explicitly documents its `PROMPT_LAYERS.md` layer (`Layer 2` task prompts only; zero channel-specific text).
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

**No schema changes.**  
`ResearchDossier`, `StoryArchitecture`, draft history, and critic verdicts persist inside `ProductionBible` JSON (`P1-T2`).

---

## Business Logic / State Transition

### What this task implements
The complete pre-visual intelligence loop (`Research → Story Architect → Scriptwriter ↔ Critic`) operating cleanly on `ProductionBible` and callable from `benchmark-explainer.ts` (`P1-T1`).

### Preconditions
- `P1-T2` (`ProductionBible`, `@ai-sdk/google` in `llm/client.ts`, adaptive reasoning support).

### Postconditions
- `bible.research`, `bible.storyArchitecture`, and `bible.script.sanctionedChapters` are populated, factually cited against `verifiedFacts[]`, and have survived `>= 1` full Critic pass.

### Failure Modes & Handling
- **Search grounding rate-limited / unreachable:** Fall back gracefully to user-supplied `briefText` + `fetcher.ts` excerpts; record warning in `bible.research.gaps[]`.
- **Critic paraphrased quote (`not_found`):** Instead of collapsing the whole review to `'unavailable'` (`review-result.ts:73`), normalize whitespace/punctuation fuzzy-match or fall back cleanly to chapter-level location without dropping valid findings.
- **Infinite loop prevention:** Hard cap `MAX_SCRIPT_CRITIC_LOOPS = 2`; never exceed `budgetCapUsd`.

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/content-evidence/fetcher.ts`, `packet.ts`, `script-context.ts`.
2. `studio/src/agents/script-generation/index.ts`, `long-form.ts`, `prose-lint.ts`, `patch.ts`.
3. `studio/src/agents/script-review/brief-checks.ts`, `grounded-findings.ts`, `review-result.ts`, `numbers.ts`.
4. `studio/src/story-tests/run-script-check.ts`, `script-check.ts`, `prompts.ts`.

### Files to Create
- `studio/src/research/client.ts` — Gemini Google Search Grounding adapter + `fetcher.ts` merger + `research.test.ts`.
- `studio/src/agents/story-architect/index.ts` & `story-architect.test.ts` — Reasoning-driven causal arc & chapter planner.
- `studio/src/agents/script-critic/index.ts` & `script-critic.test.ts` — Unified deterministic + multimodal-prose critic & bounded `<= 2` repair loop.

### Files to Modify
- `studio/src/llm/client.ts` & `registry.ts` — Expose `enableSearchGrounding?: boolean` option inside `LLMRequest` (implemented via `@ai-sdk/google` `google.tools.googleSearch({})` inside `client.ts` only); enable `'adaptive'` reasoning on `story-architect`, `script-generation`, `script-review`, `story-cold-reader`.
- `studio/src/prompts/system-prompts.ts` — Add Layer 2 task prompts for `StoryArchitect` and full-episode `ScriptCritic` (no channel literals; update prompt snapshot tests).
- `studio/scripts/benchmark-explainer.ts` — Wire `P2-T1` pipeline option (`--pipeline path-b`).

### Non-Goals
- Do **not** alter legacy `state-machine.ts` `runScriptGenerationStage` or `runScriptReviewStage` in this task (Phase 4 `P4-T1` handles production cutover).
- Do **not** edit `DIRECTION_PRESETS` (`presets.ts`) text without founder sign-off (`PROMPT_LAYERS.md`).

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/research/ src/agents/story-architect/ src/agents/script-critic/ src/agents/script-generation/ src/agents/script-review/ src/story-tests/
```

### Expected Results
- Unit tests verify: (a) `checkBrief` catches injected fake numbers/dropped hedges and triggers auto-revision loop, (b) `StoryArchitect` passes chapter turns & visual anchors into `ScriptWriter`, (c) `ScriptCritic` flags boring middle chapters (past 15%) and forces a rewrite on iteration 1, (d) `MAX_SCRIPT_CRITIC_LOOPS = 2` halts cleanly on persistent failure without asset spend.
- Optional live A/B test (`B1` at `180s`): compare 1-shot legacy script vs `P2-T1` script on hook punchiness and causal clarity.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P1-T2`, `N1`.
- **Deliverables:** `research/` grounding module, `story-architect/`, `script-critic/` bounded loop, wired into `benchmark-explainer.ts`.

### Links & References
- [`docs/decisions/PROMPT_LAYERS.md`](../../../decisions/PROMPT_LAYERS.md)
- [`docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`](../../../decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md)
- [`docs/execution/path-b/BUSINESS_LOGIC.md`](../BUSINESS_LOGIC.md)
