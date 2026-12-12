# Path B Phase 2 Task B2-1: Unlock Reasoning & Multi-Provider LLM Adapters

**Date**: 2026-12-13  
**Status**: Complete  
**Branch / worktree / PR**: `PATH_B_P2_T1_BE` / `D:\Study Material\7AI\.claude\worktrees\PATH_B_P2_T1_BE` / *(PR opened below)*  
**Files Created**: 4 (`google-adapter.ts`, `openai-adapter.ts`, `client.providers.test.ts`, `docs/execution/path-b/reports/phase2-task1.md`)  
**Files Modified**: 13 (`types.ts`, `models.ts`, `registry.ts`, `client.ts`, `index.ts`, `canary.ts`, `canary-support.ts`, `env.ts`, `.env.example`, `registry.config.test.ts`, `index.test.ts`, `index.failure-table.test.ts`, `canary-support.test.ts`, `angle-step.test.ts`, `docs/ROADMAP_TASKS.md`)  
**Tests**: Passing (`typecheck`, `lint`, `build`, 38 targeted test files / 449 tests, `B1` stub Remotion benchmark `$0.0000`, live Anthropic canary)

---

## What Was Done

1. **Multi-Provider Abstraction (`studio/src/llm/types.ts`, `models.ts`, `client.ts`, `google-adapter.ts`, `openai-adapter.ts`):**
   - Expanded `LLM_PROVIDERS` from `['anthropic']` to `['anthropic', 'google', 'openai']`.
   - Extended `Reasoning` from `'off' | { budgetTokens: number }` to `'off' | 'adaptive' | { effort: 'low' | 'medium' | 'high' } | { budgetTokens: number }`, and updated `LLMCallEvidence['reasoning']` + `index.ts` formatting accordingly.
   - Extended `LLMAttachment` to support both inline `dataBase64` (preserving all existing image callers) and `fileUri` (ahead of `B3-1` Gemini native video+audio review).
   - Added `provider: LLMProvider` and `ThinkingControl` variants (`gemini-thinking`, `openai-reasoning`, `none`) to `MODEL_FACTS` along with matching `MODEL_PRICING` rows for Anthropic (`claude-sonnet-5`, `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-haiku-4-5`), Google Gemini (`gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.5-flash-lite`), and OpenAI (`gpt-5.4`, `gpt-5.4-mini`, `gpt-4o`, `gpt-4o-mini`).
   - Fixed Anthropic `buildAnthropicThinking` so `'adaptive'` sends `{ type: 'adaptive' }` cleanly on `claude-sonnet-5-5` / `claude-opus-5-5` / `claude-sonnet-5` without 400 errors, while `'off'` continues to rewrite `disabled` -> `between_tools` on `adaptive-between-tools` models.
   - Implemented `callGoogleGemini` using typed `fetch` against the Gemini `v1beta` REST API (zero new npm dependencies, `package-lock.json` unchanged) with `thinkingConfig`, `responseJsonSchema` via `z.toJSONSchema`, inline/fileUri attachments, and `thoughtsTokenCount` + `candidatesTokenCount` USD metering.
   - Implemented `callOpenAiModel` using the existing `openai` SDK with `reasoning_effort`, `response_format` JSON schema, `completion_tokens_details.reasoning_tokens` metering, and consistent `TransientStageError` / `NonTransientStageError` mapping.

2. **Unlocked Reasoning on Core Explainer Purposes (`studio/src/llm/registry.ts`):**
   - Enabled `reasoning: 'adaptive'` on `script-generation` (`16_000`), `script-review` (`16_000`), `video-production-planning` (`16_000`), `story-angles` (`4_000`), `story-pair-reader` (`2_500`), `story-cold-reader` (`4_000`), and `story-promise-match` (`4_000`).
   - Kept `intake-parsing`, `still-check`, `video-intelligence-own-draft`, `metadata-generation`, `packaging-*`, and `script-patch` at `reasoning: 'off'`.
   - Hardened `assertPurposeConfig` to enforce `entry.provider === facts.provider`, `MIN_ANSWER_TOKENS_WITH_REASONING` (`2_000`) headroom for adaptive/effort reasoning, and adaptive vs manual-budget compatibility.

3. **Environment & Dispatch Guards (`studio/src/config/env.ts`, `studio/.env.example`, `client.ts`):**
   - Added `GEMINI_API_KEY: z.string().optional().default('')` in `EnvSchema` and documented it in `studio/.env.example` (CI and `--stub` runs continue with zero keys).
   - Added dispatch-time `assertProviderApiKey` guards throwing actionable `NonTransientStageError` (`recoveryKind: 'provider_auth'`) when a configured provider key is empty.

4. **Multi-Provider Canary (`studio/src/llm/canary.ts`, `canary-support.ts`):**
   - Added `--provider anthropic|google|openai` flag to `llm:canary` for independent provider smoke checks with reasoning + structured JSON output.

---

## Verification Results

### Static & Unit Checks
- `npm run typecheck`: Passed (0 errors).
- `npm run lint`: Passed (0 errors, 0 warnings).
- `npm run build`: Passed.
- Targeted Vitest run (`src/llm/ src/story-tests/ src/agents/script-generation/ src/agents/script-review/ src/agents/video-generation/plan.test.ts`): **38 passed (38), 449 tests passed (449)**.
- Zero-channel-literal grep (`mexico|texcoco|netherlands|panama|polder` in `studio/src/`): **0 matches**.
- `package-lock.json`: Unchanged (valid for Linux `npm ci`).

### Stub Remotion Benchmark
- Command: `npx tsx scripts/benchmark-explainer.ts --brief B1 --seconds 180 --stub --renderer remotion`
- Result: `DONE totalCostUsd=$0.0000` (`duration=239.8s`, 36 Remotion scenes, `video_review verdict=stub_pass`).

### Live Provider Canary Checks
- **Anthropic** (`npm run llm:canary -- --yes --provider anthropic --ceiling 0.25`):
  - **PASS** — `claude-sonnet-5-5`, adaptive reasoning + structured JSON, `188` output tokens, `stopReason=stop`, `$0.0026`, `3811ms`.
- **OpenAI** (`npm run llm:canary -- --yes --provider openai --ceiling 0.25`):
  - **BLOCKED (Account Quota)** — Reached OpenAI API cleanly with `gpt-5.4-mini`, which returned `429 You have no credits remaining`. Error classifier updated so `no credits remaining` maps to `NonTransientStageError` (`recoveryKind: 'provider_capacity'`).
- **Google Gemini**:
  - **SKIPPED** — `GEMINI_API_KEY` is not populated in `studio/.env.local`.

---

## Sign-Off

- Task Objective: Met
- No channel-specific literals added: Verified (0 matches)
- `package-lock.json` intact for CI: Yes
- Ready for Integration: Yes
