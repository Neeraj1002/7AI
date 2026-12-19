// What the client must know about each model it can call: the output ceiling,
// how the model's hidden reasoning is controlled, and when a request has to
// stream. Read from Anthropic's model and thinking documentation on
// 2026-10-19, never from memory:
//   https://platform.claude.com/docs/en/models/overview
//   https://platform.claude.com/docs/en/models/sonnet-5/overview
//   https://platform.claude.com/docs/en/models/haiku-4-5/overview
//   https://platform.claude.com/docs/en/build-with-claude/thinking
// Part B (R7) added the pinned id and structured-output columns, read on 2026-10-19 from:
//   https://platform.claude.com/docs/en/models/overview  ("Every Claude model ID is a pinned snapshot, including
//     the dateless IDs used from the 4.6 generation on"; Claude Haiku 4.5 is the one model in use whose id is an
//     alias of a dated snapshot, `claude-haiku-4-5-20251001`)
//   https://platform.claude.com/docs/en/build-with-claude/structured-outputs  (its `supportedModels` list names
//     claude-sonnet-5-5, claude-sonnet-5 and claude-haiku-4-5-20251001)

import type { LLMProvider } from './types';

export type ThinkingControl =
  // Adaptive thinking is ON when the request says nothing, and `thinking: { type: "disabled" }` turns it off
  // (Claude Sonnet 5). A manual `budget_tokens` is a 400 error.
  | 'adaptive-disableable'
  // Adaptive thinking is on by default and `disabled` is a 400 error; the lowest setting is
  // `thinking: { type: "between_tools" }` (Claude Sonnet 5.5 / Opus 5.5). `budget_tokens` is a 400 error.
  // The installed @ai-sdk/anthropic cannot express `between_tools`, so client.ts rewrites `disabled` on the wire.
  | 'adaptive-between-tools'
  // Thinking is OFF unless the request enables it with a `budget_tokens` (Claude Haiku 4.5).
  | 'extended'
  // Google Gemini 2.5 thinking: 'off' -> thinkingBudget: 0 (when supported; 2.5-pro minimum is 128),
  // 'adaptive' -> thinkingBudget: -1 (dynamic), or manual { budgetTokens }.
  | 'gemini-thinking'
  // OpenAI reasoning models (gpt-5, gpt-5-mini, etc.): 'off' -> 'none'/'minimal', 'adaptive' -> 'medium',
  // or explicit { effort: 'low' | 'medium' | 'high' }.
  | 'openai-reasoning'
  // Non-reasoning model (e.g. gpt-4o, gpt-4o-mini): only 'off' is supported.
  | 'none';

export type ModelFacts = {
  provider: LLMProvider;
  // Synchronous API output limit.
  maxOutputTokens: number;
  thinking: ThinkingControl;
  // Above this many requested output tokens the provider documents that a request should stream
  // ("The SDK requires streaming when max_tokens is greater than 21,333, to avoid HTTP timeouts").
  streamingAboveTokens: number;
  // The id the provider pins to a snapshot. For a dateless id it is the id itself; for
  // an alias (Haiku 4.5) it is the dated snapshot the alias points at.
  pinnedId: string;
  // Whether the model takes a hidden-reasoning setting at all. `thinking` above says how it is controlled.
  supportsReasoning: boolean;
  // Whether the provider accepts a JSON-schema output request for this model.
  supportsStructuredOutput: boolean;
  // Minimum prompt prefix tokens required by Anthropic ephemeral caching (verified 2026-12-19).
  minCacheTokens?: number;
};

export const MODEL_FACTS: Record<string, ModelFacts> = {
  // ---- Anthropic ----
  'claude-sonnet-5': { provider: 'anthropic', maxOutputTokens: 128_000, thinking: 'adaptive-disableable', streamingAboveTokens: 21_333, pinnedId: 'claude-sonnet-5', supportsReasoning: true, supportsStructuredOutput: true, minCacheTokens: 1_024 },
  // `claude-haiku-4-5` is an alias of the pinned snapshot `claude-haiku-4-5-20251001`.
  'claude-haiku-4-5': { provider: 'anthropic', maxOutputTokens: 64_000, thinking: 'extended', streamingAboveTokens: 21_333, pinnedId: 'claude-haiku-4-5-20251001', supportsReasoning: true, supportsStructuredOutput: true, minCacheTokens: 4_096 },
  'claude-sonnet-5-5': { provider: 'anthropic', maxOutputTokens: 128_000, thinking: 'adaptive-between-tools', streamingAboveTokens: 21_333, pinnedId: 'claude-sonnet-5-5', supportsReasoning: true, supportsStructuredOutput: true, minCacheTokens: 512 },
  'claude-opus-5-5': { provider: 'anthropic', maxOutputTokens: 128_000, thinking: 'adaptive-between-tools', streamingAboveTokens: 21_333, pinnedId: 'claude-opus-5-5', supportsReasoning: true, supportsStructuredOutput: true, minCacheTokens: 512 },

  // ---- Google Gemini ----
  'gemini-2.5-pro': { provider: 'google', maxOutputTokens: 65_536, thinking: 'gemini-thinking', streamingAboveTokens: 65_536, pinnedId: 'gemini-2.5-pro', supportsReasoning: true, supportsStructuredOutput: true },
  'gemini-2.5-flash': { provider: 'google', maxOutputTokens: 65_536, thinking: 'gemini-thinking', streamingAboveTokens: 65_536, pinnedId: 'gemini-2.5-flash', supportsReasoning: true, supportsStructuredOutput: true },
  'gemini-2.5-flash-lite': { provider: 'google', maxOutputTokens: 65_536, thinking: 'gemini-thinking', streamingAboveTokens: 65_536, pinnedId: 'gemini-2.5-flash-lite', supportsReasoning: true, supportsStructuredOutput: true },
  'gemini-3.5-flash-lite': { provider: 'google', maxOutputTokens: 65_536, thinking: 'gemini-thinking', streamingAboveTokens: 65_536, pinnedId: 'gemini-3.5-flash-lite', supportsReasoning: true, supportsStructuredOutput: true },
  'gemini-3.8-flash': { provider: 'google', maxOutputTokens: 65_536, thinking: 'gemini-thinking', streamingAboveTokens: 65_536, pinnedId: 'gemini-3.8-flash', supportsReasoning: true, supportsStructuredOutput: true },

  // ---- OpenAI ----
  'gpt-5.4': { provider: 'openai', maxOutputTokens: 128_000, thinking: 'openai-reasoning', streamingAboveTokens: 128_000, pinnedId: 'gpt-5.4', supportsReasoning: true, supportsStructuredOutput: true },
  'gpt-5.4-mini': { provider: 'openai', maxOutputTokens: 128_000, thinking: 'openai-reasoning', streamingAboveTokens: 128_000, pinnedId: 'gpt-5.4-mini', supportsReasoning: true, supportsStructuredOutput: true },
  'gpt-4o': { provider: 'openai', maxOutputTokens: 16_384, thinking: 'none', streamingAboveTokens: 16_384, pinnedId: 'gpt-4o', supportsReasoning: false, supportsStructuredOutput: true },
  'gpt-4o-mini': { provider: 'openai', maxOutputTokens: 16_384, thinking: 'none', streamingAboveTokens: 16_384, pinnedId: 'gpt-4o-mini', supportsReasoning: false, supportsStructuredOutput: true },
};

export function resolveModelFacts(model: string): ModelFacts {
  const facts = MODEL_FACTS[model];
  if (!facts) {
    throw new Error(`No model facts for model '${model}' - add one to llm/models.ts's MODEL_FACTS.`);
  }
  return facts;
}
