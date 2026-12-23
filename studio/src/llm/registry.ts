import { resolveModelFacts } from "./models";
import type { LLMProvider, Purpose, Reasoning } from "./types";

// What a reasoning budget plus the visible answer needs at minimum, so a purpose that turns reasoning on
// cannot be declared with a limit the reasoning alone would spend.
export const MIN_ANSWER_TOKENS_WITH_REASONING = 2_000;

export type RegistryEntry = {
  provider: LLMProvider;
  model: string;
  // The stage name the failure messages start with.
  label: string;
  // A runaway guard, not a size guess: you pay for tokens written, not for the limit. Required, with no
  // default in code, so a new purpose cannot leave it out. Hidden reasoning counts against it.
  maxOutputTokens: number;
  // Required for the same reason. 'off' is sent to the provider explicitly, never left to its default
  // (Claude Sonnet 5 reasons by default and spent a whole 4,096-token cap before writing a word).
  reasoning: Reasoning;
  // R4: opt-in Anthropic ephemeral prompt caching ONLY for multi-call stable large system prompts
  // that clear the model's minimum token threshold and repeat across chapters or critic rounds.
  cacheSystem?: boolean;
};

// Purpose -> provider+model+output limit+reasoning, independently configurable per purpose. A typed
// config map, not env vars or a config file — see the "Registry shape"
// rationale in docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md.
//
// Tiers as the table below actually has them. Sonnet 5.5 (`claude-sonnet-5-5`): `script-generation`,
// `script-review`, `video-production-planning`, `packaging-brief`, `packaging-concepts`,
// `packaging-payoff` and `packaging-defect-check`. Haiku 4.5 (`claude-haiku-4-5`, which supports image
// input): `intake-parsing`, `video-intelligence-own-draft`, `still-check`, `metadata-generation`,
// `packaging-cold-reader`, `packaging-critic` and `packaging-compare`. `script-generation` is the premium
// tier per AGENT_FLEET_DESIGN.md 8.1 ("the one place quality directly drives views, don't
// cost-optimize"); `intake-parsing` was fixed onto the cheap tier in Week 5 Task 4 (see
// `docs/execution/KNOWN_ISSUES_AND_BLOCKERS.md`). Changing a purpose's model or provider is a one-line
// edit here, never a call-site change.
//
// `still-check` has its own entry so tuning `video-intelligence-own-draft` cannot change it.
//
// Output limits (LLM Registry task, R1): 16,000 for script generation, video planning and script
// review; 4,000 for the small structured replies. Every one sits well above that stage's real peak,
// and, except for single-call script review, a cut-off retries once at double the limit with reasoning off (llm/index.ts). Reasoning stays
// off everywhere; turning it on for one purpose is one line here.
export const LLM_REGISTRY: Record<Purpose, RegistryEntry> = {
  "intake-parsing": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Intake parsing",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  // The Storyteller: Handles narrative weight, dramatic loops, and pacing cues
  "script-generation": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Script Generation",
    maxOutputTokens: 16_000,
    reasoning: "adaptive",
    cacheSystem: true,
  },

  "script-review": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Script Review",
    maxOutputTokens: 16_000,
    reasoning: "adaptive",
    cacheSystem: true,
  },

  "video-intelligence-own-draft": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Video Intelligence",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  // Same model, limit and reasoning as `video-intelligence-own-draft` had when the still check borrowed it.
  "still-check": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Still check",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  // ⭐️ UPGRADED: The Visual Director. Takes Sonnet's script and creates
  // hyper-realistic, dark, cinematic prompts for the video generation API.
  "video-production-planning": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Video Planning",
    maxOutputTokens: 16_000,
    reasoning: "adaptive",
    cacheSystem: true,
  },

  "metadata-generation": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Publishing metadata",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  // Sprint 6 Task 1 (R1, R2): curiosity packaging. The brief and the six concepts are the creative step where
  // quality drives clicks, so they take Script Generation's tier; the cold reader only ranks short texts. Sizes
  // measured on the spike (reports/task1-spike.md): six concepts about 3,000 output tokens, a brief about 600.
  "packaging-brief": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Packaging brief",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  "packaging-concepts": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Packaging concepts",
    maxOutputTokens: 8_000,
    reasoning: "off",
  },

  "packaging-cold-reader": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Packaging cold reader",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  // Sprint 6 Task 1 PR B (R4). All four read a picture. The critic, the defect check and the head-to-head are short
  // structured answers on Haiku 4.5 (its image input is already used by Video Intelligence); the payoff check is the
  // hard gate (a scene the script lacks drops a package), so it takes Sonnet 5.5 where the real image check
  // (scripts/packaging-vision-check.ts) showed it reads images.
  "packaging-critic": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Packaging critic",
    maxOutputTokens: 3_000,
    reasoning: "off",
  },

  "packaging-payoff": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Packaging payoff check",
    maxOutputTokens: 4_000,
    reasoning: "off",
  },

  // The defect check also gives face and subject boxes; the first real check showed Haiku missing lettering over a
  // face, so this one is on Sonnet 5.5 as well.
  "packaging-defect-check": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Packaging defect check",
    maxOutputTokens: 2_000,
    reasoning: "off",
  },

  "packaging-compare": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Packaging compare",
    maxOutputTokens: 2_000,
    reasoning: "off",
  },

  // Sprint 6 Task 3 (Part A). The reader must be at least as strong as the writer (Task 6 showed Haiku fails rule
  // checks), so both take Sonnet 5.5, the script writer's model. The registry has one provider (Anthropic), so a
  // different model family is not available; the report says so. Real replies: five angles about 400 output tokens,
  // a pick about 150.
  "story-angles": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Story angles",
    maxOutputTokens: 4_000,
    reasoning: "adaptive",
  },

  "story-pair-reader": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Story pair reader",
    maxOutputTokens: 2_500,
    reasoning: "adaptive",
  },

  // Sprint 6 Task 3 / Sprint 8 Task 8.4 (Part B): blind cold reader on the finished script and promise-match check.
  // Kept on Sonnet 5.5 class per reader-strength rule; conservative output ceilings keep worst-case well below $0.15.
  "story-cold-reader": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Story cold reader",
    maxOutputTokens: 4_000,
    reasoning: "adaptive",
  },

  "story-promise-match": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Story promise match",
    maxOutputTokens: 4_000,
    reasoning: "adaptive",
  },

  // Sprint 7 Task 9: Gate 1 one-tap script patching from selected review findings.
  // Uses the fast/cheap tier (claude-haiku-4-5) with the full script output ceiling (16,000) so long scripts fit.
  "script-patch": {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    label: "Script Patch",
    maxOutputTokens: 16_000,
    reasoning: "off",
  },

  // Path B Task B2-2: Story Architect designs competing paradox hooks, causal beats, and verified anchors.
  "story-architect": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Story Architect",
    maxOutputTokens: 8_000,
    reasoning: "adaptive",
  },

  // Path B Task P2-T1: Gemini Google Search Grounding for fact verification and open-question retrieval.
  "research-grounding": {
    provider: "google",
    model: "gemini-3.5-flash-lite",
    label: "Research Grounding",
    maxOutputTokens: 16_000,
    reasoning: "adaptive",
  },

  // Path B Task B2-3 / P2-T2: Clause-aligned Visual Director with rolling ContinuityBible.
  "visual-director": {
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    label: "Visual Director",
    maxOutputTokens: 32_000,
    // P4-T4: 'medium' -> 'low'. With chapter-coherent ~480-word batches the planning problem is per-clause
    // structure (beat split, strategy, prompts), not open-ended reasoning; 'low' cuts hidden reasoning tokens
    // (billed as output) while the halving retry in planVisualsForBible absorbs any output-ceiling hit.
    // Story/script purposes above stay "adaptive" (task doc Non-Goals).
    reasoning: { effort: "low" },
    cacheSystem: true,
  },

  // Path B Task P3-T1: Native Video+Audio Multimodal Critic (Gemini 3.8 Flash via Files API / YouTube fileUri).
  "multimodal-video-critic": {
    provider: "google",
    model: "gemini-3.8-flash",
    label: "Multimodal Video Critic",
    maxOutputTokens: 32_000,
    reasoning: "adaptive",
  },

};

export function resolvePurpose(purpose: Purpose): RegistryEntry {
  return LLM_REGISTRY[purpose];
}

// The client refuses to build a call from an entry that cannot work: a limit above the model's maximum,
// reasoning requested on a model that rejects the manual budget, or a reasoning budget that leaves no room
// for the answer. Used by callLLM before every call and by the registry test, so a bad entry fails in CI.
export function assertPurposeConfig(purpose: Purpose, entry: RegistryEntry = LLM_REGISTRY[purpose]): void {
  const facts = resolveModelFacts(entry.model);
  if (entry.provider !== facts.provider) {
    throw new Error(
      `LLM purpose '${purpose}' pairs provider '${entry.provider}' with model '${entry.model}' (belongs to '${facts.provider}').`,
    );
  }
  if (!Number.isInteger(entry.maxOutputTokens) || entry.maxOutputTokens <= 0) {
    throw new Error(`LLM purpose '${purpose}' needs a positive integer maxOutputTokens.`);
  }
  if (entry.maxOutputTokens > facts.maxOutputTokens) {
    throw new Error(
      `LLM purpose '${purpose}' asks for ${entry.maxOutputTokens} output tokens but ${entry.model} allows at most ${facts.maxOutputTokens}.`,
    );
  }
  if (entry.reasoning !== "off") {
    if (!facts.supportsReasoning) {
      throw new Error(`LLM purpose '${purpose}' enables reasoning but ${entry.model} does not support it.`);
    }
    if (entry.reasoning === "adaptive" || "effort" in entry.reasoning) {
      if (facts.thinking === "extended") {
        throw new Error(
          `LLM purpose '${purpose}' uses adaptive/effort reasoning but ${entry.model} requires a manual thinking budget.`,
        );
      }
      if (entry.maxOutputTokens < MIN_ANSWER_TOKENS_WITH_REASONING) {
        throw new Error(
          `LLM purpose '${purpose}' has maxOutputTokens ${entry.maxOutputTokens}, below the ${MIN_ANSWER_TOKENS_WITH_REASONING}-token minimum when reasoning is enabled.`,
        );
      }
    } else {
      if (facts.thinking !== "extended" && facts.thinking !== "gemini-thinking") {
        throw new Error(
          `LLM purpose '${purpose}' sets a reasoning budget but ${entry.model} rejects a manual thinking budget (it reasons adaptively).`,
        );
      }
      const minBudget = facts.thinking === "gemini-thinking" ? (entry.model === "gemini-2.5-pro" ? 128 : 1) : 1_024;
      if (!Number.isInteger(entry.reasoning.budgetTokens) || entry.reasoning.budgetTokens < minBudget) {
        throw new Error(`LLM purpose '${purpose}' needs a reasoning budget of at least ${minBudget.toLocaleString("en-US")} tokens.`);
      }
      if (entry.maxOutputTokens < entry.reasoning.budgetTokens + MIN_ANSWER_TOKENS_WITH_REASONING) {
        throw new Error(
          `LLM purpose '${purpose}' has maxOutputTokens ${entry.maxOutputTokens}, below its reasoning budget ${entry.reasoning.budgetTokens} plus ${MIN_ANSWER_TOKENS_WITH_REASONING} for the answer.`,
        );
      }
    }
  }
}

// Per-model pricing, sitting alongside the registry since that's already where
// provider+model gets resolved — see docs/execution/week2/SCHEMA.md's "Where
// costUsd comes from" note. Reconciled against official provider docs (2026-12-19):
//   - Anthropic: platform.claude.com/docs/en/about-claude/pricing (5m TTL cache write/read rates)
//   - Google Gemini: ai.google.dev/gemini-api/docs/pricing
//   - OpenAI: openai.com/api/pricing
// Add an entry here before adding a purpose that resolves to a new model —
// resolvePricing throws rather than silently costing $0.
export type PricingEntry = {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  cacheWritePerMillionUsd?: number;
  cacheReadPerMillionUsd?: number;
};

export const MODEL_PRICING: Record<string, PricingEntry> = {
  // ---- Anthropic ----
  // 5m cache write = 1.25x input; cache read = 0.10x (Sonnet 5, Haiku 4.5) or 0.05x (Sonnet 5.5, Opus 5.5).
  "claude-sonnet-5": {
    inputPerMillionUsd: 2.0,
    outputPerMillionUsd: 10.0,
    cacheWritePerMillionUsd: 2.5,
    cacheReadPerMillionUsd: 0.2,
  },
  "claude-sonnet-5-5": {
    inputPerMillionUsd: 2.0,
    outputPerMillionUsd: 10.0,
    cacheWritePerMillionUsd: 2.5,
    cacheReadPerMillionUsd: 0.1,
  },
  "claude-opus-5-5": {
    inputPerMillionUsd: 4.0,
    outputPerMillionUsd: 20.0,
    cacheWritePerMillionUsd: 5.0,
    cacheReadPerMillionUsd: 0.2,
  },
  "claude-haiku-4-5": {
    inputPerMillionUsd: 1.0,
    outputPerMillionUsd: 5.0,
    cacheWritePerMillionUsd: 1.25,
    cacheReadPerMillionUsd: 0.1,
  },

  // ---- Google Gemini ----
  "gemini-2.5-pro": { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0 },
  "gemini-2.5-flash": { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  "gemini-2.5-flash-lite": { inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4 },
  "gemini-3.5-flash-lite": { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  // Introductory rate through 2026-12-31 ($0.75 / $3.75); standard rate $1.50 / $7.50 starting 2027-01-01.
  "gemini-3.8-flash": { inputPerMillionUsd: 0.75, outputPerMillionUsd: 3.75 },

  // ---- OpenAI ----
  "gpt-5.4": { inputPerMillionUsd: 2.5, outputPerMillionUsd: 15.0 },
  "gpt-5.4-mini": { inputPerMillionUsd: 0.75, outputPerMillionUsd: 4.5 },
  "gpt-4o": { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0 },
  "gpt-4o-mini": { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
};

export function resolvePricing(model: string): PricingEntry {
  const entry = MODEL_PRICING[model];
  if (!entry) {
    throw new Error(
      `No pricing entry for model '${model}' — add one to registry.ts's MODEL_PRICING.`,
    );
  }
  return entry;
}
