# Path B Phase 2 Task B2-2: Story Architect + Autonomous Script Critic Loop

**Date**: 2026-12-13  
**Status**: Complete  
**Branch / worktree / PR**: `PATH_B_P2_T2_BE` / `D:\Study Material\7AI\.claude\worktrees\PATH_B_P2_T2_BE` / *(PR opened below)*  
**Files Created**: 5 (`studio/src/story-tests/story-architect.ts`, `studio/src/story-tests/story-architect.test.ts`, `studio/src/agents/script-review/critic-loop.ts`, `studio/src/agents/script-review/critic-loop.test.ts`, `docs/execution/path-b/reports/phase2-task2.md`)  
**Files Modified**: 14 (`studio/src/story-tests/beat-sheet.ts`, `studio/src/llm/types.ts`, `studio/src/llm/registry.ts`, `studio/src/llm/prompt-index.ts`, `studio/src/llm/registry.config.test.ts`, `studio/src/llm/schema-limits.test.ts`, `studio/src/prompts/system-prompts.ts`, `studio/src/agents/prompt-goldens.json`, `studio/src/agents/script-generation/index.ts`, `studio/src/agents/script-generation/prose-lint.ts`, `studio/src/agents/script-review/index.ts`, `studio/src/run-pipeline/state-machine.structured-usage.test.ts`, `studio/scripts/benchmark-explainer.ts`, `docs/ROADMAP_TASKS.md`)  
**Tests**: Passing (`typecheck`, `lint`, `build`, CLI `tsc`, 43 targeted Vitest suites / 483 tests including `prompt-goldens.test.ts` and `state-machine.structured-usage.test.ts` under CI env, `B1` `--stub --renderer remotion` E2E `$0.0000`, live `B1` Story Architect + Critic Loop `$0.1484`, live Run 1 checkpoint repair `$0.1339`, and live `--from-stage plan` Remotion E2E `$0.6608` / `$0.8092` combined)

---

## What Was Done

1. **Stage 1 — Story Architect (`studio/src/story-tests/beat-sheet.ts`, `story-architect.ts`, `llm/`, `prompts/system-prompts.ts`):**
   - Extended `StorySpineBeatSchema` and `StorySpineSchema` (`version: 1` backwards-compatible) with optional `chapterTitle`, `mechanismAnchors`, `hookRationale`, `verifiedAnchors`, and `consistencyRules`, and updated `renderStorySpineBlock` to surface those anchors and cross-chapter invariants to the Writer.
   - Added `'story-architect'` to `PURPOSES`, `LLM_REGISTRY` (`claude-sonnet-5-5`, `maxOutputTokens: 8_000`, `reasoning: 'adaptive'`), and `PROMPT_INDEX`, plus `buildStoryArchitectSystemPrompt` (Layer 1 safety/fact policy + Layer 2 task contract + Layer 3 `directionBlock`, zero channel literals).
   - Implemented `designStorySpine` (with `StoryArchitectReplySchema` having `0` optional parameters per Anthropic grammar limits, `CallLedger` / `retryGuard` bounded JSON repair, and `EvidencePacket` `brief-only` enforcement) and deterministic `buildStubStorySpine` for `$0.00` stub runs.

2. **Stage 2 — Writer Targeted Rewrite & Deterministic Phrase Guard (`studio/src/agents/script-generation/index.ts`, `prose-lint.ts`):**
   - Added optional `priorDraft` (`scriptText` + `chapters`) to `GenerateScriptParams`, injecting `<previous-draft-data>` alongside `fixNotes` only during revision rounds so Round 1 snapshot tests remain unchanged while targeted rewrites fix cited defects without discarding grounded chapters.
   - Preserved `storySpine` on `ScriptGenerationOutput` (`ScriptGenerationStoredSchema`).
   - Added `findBannedPhraseViolations` to `prose-lint.ts` for deterministic checking of `bannedOpeners` and `bannedEndings`.

3. **Stage 3 — Autonomous Fact & Narrative Critic Loop (`studio/src/agents/script-review/critic-loop.ts`, `index.ts`, `prompts/system-prompts.ts`):**
   - Built `runDeterministicScriptAudit` combining `lintScriptOutput`, `findBannedPhraseViolations`, and `checkBrief` / `numericVerdicts` (`SR-2` exact mandates, `SR-1`/`SR-8` brief-only numbers/hedges, plus candidate absolute/hedge hints with sentence context).
   - Added optional `deterministicHints` to `reviewScript` and updated `reviewRules` (Layer 2) to check cross-chapter physical/causal consistency, unsupported sweeping absolutes under `brief-only`, and concrete hook stakes vs. dry catalogs.
   - Implemented `runScriptCriticLoop` combining deterministic checks, adaptive-reasoning `reviewScript`, and blind `runScriptCheck` (`story-cold-reader` + `story-promise-match`), synthesizing prioritized `fixNotes` (`synthesizeCriticFixNotes`) and auto-iterating `Writer <-> Critic` up to `maxIterations = 3` (early stop on pass, hard cap at round 3, and clean abort on `retryGuard` or `maxTotalUsd`).

4. **Headless Benchmark Harness (`studio/scripts/benchmark-explainer.ts`):**
   - Wired `Story Architect -> Writer <-> Autonomous Critic Loop` for both `--stub` (`$0.00`) and live runs, persisting `storySpine`, `script`, `scriptReview`, `scriptColdReader`, and `scriptCriticLoop` into `checkpoint.json` and itemized `storyArchitectUsd` / `scriptUsd` / `scriptReviewUsd` / `coldReaderUsd` into `run-summary.json`.
   - Added `--stop-after <stage>` and `--max-critic-rounds <1-5>` flags and `--from-stage script_review` support so script iteration and `--from-stage plan` resume seamlessly.

---

## Live `B1` Verification & Before/After Comparison

### 1. Run 1 Baseline (`2026-12-11_08-33-32`) vs. Run 1 Repaired via Critic Loop (`2026-12-12_20-19-01`, `--from-stage script_review`)
- **Command**: `npx tsx scripts/benchmark-explainer.ts --from-stage script_review --manifest ".../B1/2026-12-11_08-33-32/checkpoint.json" --stop-after script_review --max-usd 0.50`
- **Cost**: `$0.1339` (`scriptUsd=$0.0466`, `scriptReviewUsd=$0.0705`, `coldReaderUsd=$0.0167`)
- **Round 1 -> Round 2 Convergence**:
  - **Round 1** evaluated Run 1's original `script.txt` (`453` words): flagged `outcome=needs_attention` (`"Every liter pumped out leaves the ground permanently lower."` — unsupported sweeping absolute in Ch. 3) + advisory finding on Ch. 1/Ch. 7 `"stays put"` contradicting Ch. 5 `"tilts"`.
  - **Round 2** applied synthesized `fixNotes` + `priorDraft` (`488` words) and converged to **`outcome=ready` (`0` attention findings)** and **`coldReaderVerdict=pass`**:
    - Ch. 1 (`"As surrounding streets drop, the column stays put..."`) -> `"Around the base of the Angel of Independence, extra stone steps have had to be added, because the streets surrounding it keep dropping."`
    - Ch. 3 (`"Every liter pumped out leaves the ground permanently lower."`) -> `"Where pumping keeps pulling pressure down, the clay keeps compacting, and the lost height cannot be restored."`
    - Ch. 7 (`"Each one marks a moment when the street dropped further than the monument."`) -> `"Back at the Angel of Independence, the added steps show what the ground has been doing around it."`

### 2. Fresh Live `B1` Story Architect + Critic Loop (`2026-12-12_20-16-14`) + Resumed `--from-stage plan` Remotion Render (`2026-12-12_20-26-30`)
- **Script Stage Command**: `npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --stop-after script_review --max-usd 1.50`
  - **Cost**: `$0.1484` (`intake=$0.0023`, `storyArchitect=$0.0468`, `writer=$0.0536`, `review=$0.0345`, `coldReader=$0.0113`)
  - **Story Architect (`storySpine`)**: Proposed 3 competing hooks, selected hook 0 (`"Around the Angel of Independence, workers have had to add extra stone steps to the base because the surrounding streets keep dropping away from the monument."`), mapped 3 causal beats (`hook-fast` -> `explanatory-hold` -> `reveal-hold`), 6 unit/basis `verifiedAnchors`, and 10 `consistencyRules` (including keeping `10+ m` cumulative century subsidence distinct from `20-50 cm/yr` peak local InSAR rates).
  - **Critic Loop**: Converged on **Round 1** (`passed=true`, `outcome=ready`, `0` attention findings, `0` deterministic blockers, `coldReaderVerdict=pass`, `swipe_line="none"`, `first_sentence_keeps_me="yes"`, `promiseMatch="yes"`).
  - **Before vs. After (`Run 1` vs `2026-12-12_20-16-14`)**:
    - Run 1: `7` `script_review` findings (`6` `attention`, `1` `optional`, `outcome=needs_attention`, ignored by harness); Ch. 1 `"the column stays put"` contradicted Ch. 5 `"tilts landmarks"`; Ch. 3 claimed `"Every liter pumped out leaves the ground permanently lower"`.
    - B2-2 Live `B1`: `0` `attention` findings (`outcome=ready`), `0` unsupported absolutes, `coldReader=pass`, Ch. 1 frames `"The Angel is not rising. The streets around it are dropping away"` and Ch. 3 states `"It tilts landmarks"` consistently with the brief. *(One `optional` note flagged Ch. 3's final phrase `"monuments that stay put"`.)*
- **Resumed Plan -> Remotion Video -> Video Review Command**: `npx tsx scripts/benchmark-explainer.ts --from-stage plan --manifest ".../B1/2026-12-12_20-16-14/checkpoint.json" --renderer remotion --max-usd 2.50`
  - **OpenAI credit verification**: `npm run llm:canary -- --yes --provider openai --ceiling 0.25` passed (`$0.0002`, `gpt-5.4-mini`, `stopReason=stop`).
  - **Result**: `plan` ok (`$0.1557`, 36 scenes), `video` Remotion ok (`164.6s`, `1920x1080`, `30fps`, `h264 High`, `yuv420p`, `aac 48 kHz`, `-14.0 LUFS`, `0` soft warnings, `29/29` stills checked with `0` stillFlagged, `$0.4926`), `video_review` **`verdict=pass`** (`$0.0126`).
  - **Combined live B1 E2E cost**: `$0.1484 + $0.6608 = $0.8092`.

---

## Verification Results

```text
> npm run typecheck                                        -> 0 errors
> npm run lint                                             -> 0 errors, 0 warnings
> npm run build                                            -> 0 errors
> npx tsc --noEmit ... scripts/benchmark-explainer.ts      -> 0 errors
> npx vitest run --maxWorkers=2 --testTimeout=30000 src/agents/prompt-goldens.test.ts src/run-pipeline/state-machine.structured-usage.test.ts src/llm/ src/story-tests/ src/agents/script-generation/ src/agents/script-review/ src/run-pipeline/brief-preflight.test.ts src/run-pipeline/brief-separation.regression.test.ts
  -> 43 files passed (43), 483 tests passed (483)
> npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --stub --renderer remotion
  -> DONE totalCostUsd=$0.0000, verdict=stub_pass, duration=239.8s, 36 scenes (run 2026-12-12_20-16-51)
```

### Channel-Literal Check (`STATUS` Rule 4 / Key Principle 11)
`Select-String` across `studio/src/**/*.{ts,tsx}` for `mexico|texcoco|netherlands|panama|polder` returned **0 matches**.

---

## Sign-Off

- Task Objective: Met
- Non-Goals Respected: `state-machine.ts`, `app/`, `schema.prisma`, `long-render.ts`, `remotion/`, and frozen channels untouched
- Zero channel-specific literals in `studio/src/`: Verified (`0` matches)
- Ready for Integration: Yes
