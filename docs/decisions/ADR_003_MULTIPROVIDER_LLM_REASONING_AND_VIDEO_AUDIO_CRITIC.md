# ADR-003: Multi-Provider LLM Reasoning, Native Video+Audio Critic & STT Migration

**Date:** 2026-12-11  
**Status:** Decided  
**Extends:** `docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md` (which locked `@ai-sdk/anthropic` only and explicitly noted future provider additions belong inside `studio/src/llm/client.ts`).  
**Related:** `studio/src/llm/registry.ts`, `studio/src/media/registry.ts`, `studio/src/agents/video-intelligence/index.ts`

---

## 1. Problem

1. **Single-Provider Monoculture (`LLM_PROVIDERS = ['anthropic']`):** `studio/src/llm/registry.ts` forces every LLM and vision task onto Anthropic (`claude-sonnet-5-5` or `claude-haiku-4-5`), and forces `reasoning: "off"` across all 19 purposes.
2. **Blind & Deaf Video Evaluation (`video-intelligence/`):** `reviewVideo` sends `<= 12` static JPEGs (~10% of scenes in a 10-min video) to `claude-haiku-4-5` (`reasoning: "off"`). `audio-qa.ts` never listens to audio, `chunkPaths` is omitted, and `audioQa.passed` does not even fail review.
3. **Lack of Live Factual Grounding:** `parse-brief.ts` / `content-evidence/` only extracts URLs pasted into the brief; there is no web-search grounding stage to gather or verify missing mechanism facts for Explainers.
4. **Hard External Deprecation Deadline (`2027-02-26`):** `studio/src/media/registry.ts:34` records that OpenAI `whisper-1` shuts down on **2027-02-26**, while `gpt-4o-transcribe` lacks `verbose_json` word-level timestamps in the installed SDK—breaking caption/scene alignment if unmigrated.

---

## 2. Alternatives Considered

1. **Alternative A — Stay Anthropic-Only + Sample More JPEGs:** Send 40–60 static JPEGs to `claude-sonnet-5-5` and keep Whisper/OpenAI TTS.
   - *Rejected because:* Still cannot watch motion, transitions, or card animations, still cannot listen to vocal tone/audio mix, leaves `whisper-1` shutdown unresolved, and spikes vision token costs.
2. **Alternative B — Introduce LiteLLM Proxy Server:** Run a separate Python LiteLLM sidecar process to route providers.
   - *Rejected because:* Violates Part 7 ("no speculative infrastructure / sidecars when unneeded"). `studio/src/llm/client.ts` already uses Vercel AI SDK (`ai`), which natively supports `@ai-sdk/google` and `@ai-sdk/openai` in TypeScript.
3. **Alternative C (Selected) — Extend `studio/src/llm/` with `@ai-sdk/google` + Native File/Video Upload + Reasoning ON + ElevenLabs/STT Migration in `media/`:**
   - Keep `client.ts` as the single boundary; add `google` provider support (`@ai-sdk/google` + Google Files API for `.mp4` video+audio uploads) and enable adaptive reasoning on planning/critique purposes.
   - Extend `studio/src/media/` with `elevenlabs` for expressive TTS + SFX + Scribe word-timestamp STT (with OpenAI `gpt-transcribe` / Deepgram Nova-3 evaluated as fallback).

---

## 3. Selected Decisions & Provider Mapping

| Purpose Category | Selected Provider & Capability | Reasoning Setting | Rationale |
|---|---|---|---|
| **Research & Fact Grounding** | `google` (Gemini Flash / Pro with Google Search Grounding) + existing SSRF `fetcher.ts` | Light / Adaptive | Built-in search grounding + 5,000 free requests/month on paid Gemini API eliminates separate search vendor overhead initially. |
| **Story Architect & Scriptwriter** | `anthropic` (`claude-sonnet-5-5`) | **Adaptive ON** (remove forced `disabled` rewrite on reasoning purposes) | Proven narrative/prose control and existing prompt-layer compatibility. |
| **Script & Narrative Critic** | `anthropic` (`claude-sonnet-5-5`) or `google` (Gemini Pro, cross-family critic) | **Adaptive ON** | Cross-family or independent reasoning pass avoids rubber-stamping the writer's own blind spots. |
| **Visual Director & Asset Router** | `anthropic` (`claude-sonnet-5-5`) or `google` (Gemini Pro) | **Adaptive ON** | Constraint satisfaction across semantic beats, continuity, and cost budgets needs thinking enabled. |
| **Native Video+Audio Critic** | `google` (Gemini Pro / Flash via Files API `video/mp4`) | **Adaptive ON** | Watches actual rendered MP4 motion + listens to audio track directly (up to 2 GB/file via Files API). |
| **Expressive TTS + SFX + Word-Timestamp STT** | `elevenlabs` (TTS + SFX API + Scribe) alongside `openai` (`gpt-4o-mini-tts`) | N/A | Fixes flat narration, provides real SFX, and solves the `2027-02-26` `whisper-1` shutdown cleanly behind `media/client.ts`. |

---

## 4. Impact, Compatibility & Evolution

- **Updating `LLM_REGISTRY` (`studio/src/llm/registry.ts`):**
  - Update `LLMProviders` to `'anthropic' | 'google' | 'openai'`.
  - Update `Reasoning` type from `{ budgetTokens }` / `'off'` to support `'adaptive'` (`adaptive-between-tools` / `adaptive-disableable` models like `claude-sonnet-5-5` currently throw in `assertPurposeConfig()` lines 234–238 if reasoning is anything other than `'off'`!).
  - Preserve `NO_EXTRA_CALLS` and `CallLedger` cost/token accounting across new providers.
- **No Call-Site Leakage:** Call sites continue calling `callLLM` / `callLLMJson` / `callMultimodalVideoReview` by `Purpose`—zero SDK imports outside `llm/client.ts`, `media/client.ts`, and `ai-video/client.ts`.
