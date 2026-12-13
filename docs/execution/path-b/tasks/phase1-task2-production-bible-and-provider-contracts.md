# Path B Phase 1 Task 2: Unified `ProductionBible` Contract, Reasoning Unlock & Multi-Provider Contracts

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md`, `docs/decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md`, and `docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`.** This file states only Phase 1 Task 2's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.
**Status**: **Partially Implemented** — Multi-provider LLM adapters (`anthropic`, `google`, `openai`), `reasoning: 'adaptive'` unlock, `GEMINI_API_KEY`, and `llm:canary --provider` are **Implemented** in PR `#212` (`PATH_B_P2_T1_BE`, `B2-1`; see [`reports/phase2-task1.md`](../reports/phase2-task1.md)). `ProductionBibleSchema`, `studio/src/ai-video/`, `studio/src/research/`, and `FAL_KEY`/`ELEVENLABS_API_KEY`/`PIXABAY_API_KEY` remain open.

**Objective**: Establish the shared architecture contracts before any Phase 2/3 feature is built by: (1) defining the versioned Zod `ProductionBible` schema (`studio/src/types/production-bible.ts`) and disk persistence helper, (2) unlocking adaptive reasoning and adding `@ai-sdk/google` (Gemini) inside `studio/src/llm/` (`ADR-003`), and (3) defining provider-independent interfaces and pricing registries for `studio/src/ai-video/` (`fal.ai` Veo/Kling) and `studio/src/research/` (`ADR-002`, `ADR-003`).
**Duration**: 3 days (senior backend engineer; contracts, SDK adapter wiring, unit & contract tests).
**Depends On**: `P1-T1` (headless benchmark runner structure), Founder Action `N1` (`GEMINI_API_KEY` Paid tier for optional live canary).
**Owning Component**: Shared Contracts (`studio/src/types/production-bible.ts`), LLM Layer (`studio/src/llm/`), AI Video Boundary (`studio/src/ai-video/`), Research Boundary (`studio/src/research/`), Env Config (`studio/src/config/env.ts`).
**Success Criteria**:
1. `ProductionBibleSchema` (`version: 1`) cleanly validates `runMeta`, `research`, `storyArchitecture`, `script`, `visualPlan`, `renderedAssets`, `qaReports`, and `finalArtifact` with unit-tested atomic JSON persistence.
2. `studio/src/llm/` supports `provider: 'google'` (via `@ai-sdk/google`) and `reasoning: 'adaptive'` (fixing `assertPurposeConfig` / `buildThinking` so `claude-sonnet-5-5` & Gemini models can reason when enabled per purpose), while all legacy purposes keep existing behavior unless explicitly opted in.
3. `studio/src/ai-video/` and `studio/src/research/` define clean single-boundary contracts (`types.ts`, `registry.ts`, `stub.ts`) mirroring `studio/src/ai-visuals/`, with zero SDK imports outside `client.ts`.
4. `env.ts` and `.env.example` register `GEMINI_API_KEY`, `FAL_KEY`, `ELEVENLABS_API_KEY`, and `PIXABAY_API_KEY` as optional env strings matching existing stub-safe startup conventions.

---

## Task Requirement

### Context (Existing Behaviour)
1. **No unified run artifact:** Stages exchange data by mutating untyped JSON bags (`intake.output`, `gate1.output`, `gate2.output`) and constructing dummy structs like the 1-beat `storySpine` (`state-machine.ts:399-413`).
2. **Anthropic-only & Reasoning `"off"` (`studio/src/llm/`):** `LLM_PROVIDERS` (`llm/types.ts:37`) is `['anthropic'] as const`. `LLM_REGISTRY` (`llm/registry.ts:41-215`) sets `reasoning: "off"` on all 19 purposes, and `assertPurposeConfig()` (`registry.ts:234-238`) + `buildThinking()` (`client.ts:97-99`) throw an error if any `adaptive-between-tools` model (`claude-sonnet-5-5`) requests reasoning.
3. **Missing boundaries for Generative Video & Research:** No `studio/src/ai-video/` module exists; `studio/src/content-evidence/` handles URL fetching (`fetcher.ts`) only, with no search-grounding adapter interface; `studio/src/config/env.ts` lacks `GEMINI_API_KEY`, `FAL_KEY`, `ELEVENLABS_API_KEY`.

### Required Behaviour & Acceptance Criteria
- [ ] `studio/src/types/production-bible.ts` exports `ProductionBibleSchema`, sub-schemas (`ResearchDossierSchema`, `StoryArchitectureSchema`, `VisualPlanSchema`, `ShotAssetManifestSchema`, `QAReportSchema`, `ChannelMemorySnapshotSchema`), and `saveProductionBible` / `loadProductionBible` atomic disk helpers.
- [ ] `studio/src/llm/types.ts`, `models.ts`, `registry.ts`, and `client.ts` support:
  - `LLMProviders`: `'anthropic' | 'google'`
  - `Reasoning`: `'off' | 'adaptive' | { budgetTokens: number }`
  - `assertPurposeConfig()` allows `reasoning: 'adaptive'` on `adaptive-disableable` / `adaptive-between-tools` / Google thinking models while rejecting manual `budgetTokens` on adaptive-only models.
  - `rewriteThinkingBody()` only rewrites `disabled -> between_tools` when `reasoning === 'off'`, passing native `adaptive` thinking cleanly when enabled.
  - `@ai-sdk/google` installed and isolated strictly inside `studio/src/llm/client.ts` (`MODEL_FACTS` & `MODEL_PRICING` include current Gemini Flash/Pro entries with `reasoningTokens` metering).
- [ ] New `studio/src/ai-video/` skeleton (`types.ts`, `registry.ts`, `stub.ts`, `index.ts`) defines `VideoClipRequest`, `VideoClipResult`, `VIDEO_MODELS_REGISTRY` (`kling-pro`, `veo-fast`, `veo-lite`), per-second pricing, and deterministic stub output (actual `fal.ai` HTTP client wired in `P2-T2`).
- [ ] New `studio/src/research/` boundary (`types.ts`, `stub.ts`, `index.ts`) defines `ResearchQuery`, `ResearchDossier`, `VerifiedFact` contracts compatible with `content-evidence/packet.ts`.
- [ ] `studio/src/config/env.ts` & `studio/.env.example` add optional keys (`GEMINI_API_KEY`, `FAL_KEY`, `ELEVENLABS_API_KEY`, `PIXABAY_API_KEY`, `AI_VIDEO_STUB`, `RESEARCH_STUB`) without breaking boot when empty.
- [ ] Existing `studio` CI test suite (`llm/registry.test.ts`, `llm/schema-limits.test.ts`, etc.) stays 100% green.
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

**No Postgres schema changes.**  
`ProductionBible` persists to JSON on disk for Phases 1–3 (`studio/data/benchmarks/`).

---

## Business Logic / State Transition

### What this task implements
Shared type contracts, provider boundaries, and configuration validation used by all Phase 2 and Phase 3 modules. Does not alter `state-machine.ts` transitions or production stage execution.

### Preconditions
- `P1-T1` defines the `benchmark-explainer.ts` folder structure.

### Postconditions
- Parallel Phase 2 teams (`P2-T1`, `P2-T2`, `P2-T3`, `P2-T4`) can develop independently against locked `ProductionBible` and boundary types with zero contract drift.

### Failure Modes & Handling
- **Missing API key (`GEMINI_API_KEY`, `FAL_KEY`, etc.) when non-stubbed:** Throw `NonTransientStageError` with clear `recoveryKind: 'missing_credential'` before issuing network requests.
- **Google model pricing lookup:** `resolvePricing(model)` throws loudly if a new Gemini model lacks `MODEL_PRICING` entry (`registry.ts:271-274` pattern).
- **Backward compatibility:** Existing `LLM_REGISTRY` entries keep `reasoning: "off"` unless upgraded cleanly in `P2-T1`/`P2-T2`/`P3-T1` (or new Path B purposes added like `story-architect`, `visual-director`, `multimodal-video-critic`, `research-grounding` with `reasoning: "adaptive"`).

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/llm/`: `types.ts`, `models.ts`, `registry.ts`, `client.ts`, `index.ts`, `registry.test.ts`, `schema-limits.test.ts`.
2. `studio/src/ai-visuals/`: `types.ts`, `registry.ts`, `stub.ts`, `index.ts` (to mirror identical conventions in `ai-video/`).
3. `studio/src/content-evidence/packet.ts` and `studio/src/config/env.ts` + `studio/.env.example`.

### Files to Create
- `studio/src/types/production-bible.ts` — Versioned `ProductionBibleSchema` + atomic read/write helpers.
- `studio/src/types/production-bible.test.ts` — Schema roundtrip & version-validation unit tests.
- `studio/src/ai-video/types.ts`, `registry.ts`, `stub.ts`, `index.ts`, `registry.test.ts` — Generative video capability boundary & per-second pricing registry.
- `studio/src/research/types.ts`, `stub.ts`, `index.ts` — Research & factual grounding capability boundary.

### Files to Modify
- `studio/package.json` & `studio/package-lock.json` — Install `@ai-sdk/google` (and `@google/genai` only if Files API video upload is needed cleanly in `llm/client.ts` or `P3-T1`).
- `studio/src/llm/types.ts`, `models.ts`, `registry.ts`, `client.ts` — Multi-provider `'google'` + `'adaptive'` reasoning support + new Path B `Purpose` entries (`research-grounding`, `story-architect`, `script-critic`, `visual-director`, `multimodal-video-critic`).
- `studio/src/config/env.ts` & `studio/.env.example` — Add new optional keys & stub flags.

### Architecture, Contracts & Interfaces
```ts
// Core ProductionBible contract (studio/src/types/production-bible.ts)
export type ProductionBible = {
  version: 1;
  runId: string;
  targetSeconds: number;
  channelProfile: ChannelProfileData;
  channelMemory?: ChannelMemorySnapshot;
  research?: ResearchDossier;
  storyArchitecture?: StoryArchitecture;
  script?: {
    drafts: Array<{ attempt: number; text: string; chapters: ScriptChapter[]; criticVerdict?: ScriptCriticVerdict }>;
    sanctionedScriptText?: string;
    sanctionedChapters?: ScriptChapter[];
    status: 'drafting' | 'approved' | 'rejected';
  };
  visualPlan?: VisualPlan;
  renderedAssets?: {
    narrationSegments: NarrationSegment[];
    wordTimestamps: WordTimestamp[];
    shotAssets: ShotAssetManifest[];
    musicTracks: AudioBedTrack[];
    sfxCues: ScheduledSfxCue[];
  };
  qaReports?: {
    deterministic?: DeterministicQualityReport;
    multimodalVerdicts: MultimodalCriticVerdict[];
    repairHistory: RepairAction[];
  };
  finalArtifact?: { mp4Path: string; srtPath?: string; totalCostUsd: number };
};
```
- **Non-Goals:** Do **not** implement the fal.ai HTTP polling loop (`P2-T2`), Gemini Search Grounding prompt logic (`P2-T1`), ElevenLabs integration (`P2-T3`), Remotion templates (`P2-T4`), or Gemini Video Critic prompts (`P3-T1`) here—define clean, tested contracts and stubs only.

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/llm/ src/types/production-bible.test.ts src/ai-video/
```

### Expected Results
- All `llm/`, `production-bible`, and `ai-video` unit/contract tests pass.
- `assertPurposeConfig` verifies `reasoning: 'adaptive'` works cleanly for `claude-sonnet-5-5` and Gemini models while keeping existing legacy purposes intact.
- Boundary grep confirms `@ai-sdk/google` and `@ai-sdk/anthropic` are imported **only** in `studio/src/llm/client.ts`.
- Optional live smoke check (`--live` gated): 1 tiny `callLLM({ purpose: 'research-grounding' })` call via `GEMINI_API_KEY` confirming real response & `UsageEvent` cost calculation.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P1-T1` (directory layout), `N1` (optional for live smoke check).
- **Deliverables:** `ProductionBible` schema, multi-provider & reasoning-enabled `llm/`, `ai-video/` & `research/` boundaries, updated `env.ts`.
- **Unblocks:** `P2-T1`, `P2-T2`, `P2-T3`, `P2-T4`, `P3-T1` in parallel.

### Links & References
- [`docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md`](../../../decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md)
- [`docs/decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md`](../../../decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md)
- [`docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`](../../../decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md)
