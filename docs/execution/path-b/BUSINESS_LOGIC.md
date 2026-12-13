# Path B Business Logic & Control Flow (`docs/execution/path-b/`)

**Rule (`TASK_TEMPLATE.md`):** Single source of truth for state transitions, loop caps, invariants, and failure handling across the Path B Explainer pipeline.

---

## 1. End-to-End Execution Flow (Deterministic DAG + Bounded Critique Loops)

```text
[Brief + ChannelProfile + ChannelMemory]
   │
   ▼
1. Research & Fact Grounding
   ├─ Extract inline URLs + SSRF-safe fetch (content-evidence/fetcher.ts)
   └─ If facts thin/unverified: Grounded Search (Gemini Google Search) -> verifiedFacts[]
   │
   ▼
2. Story Architect (Reasoning ON)
   └─ Produces chapter causal plan (hookParadox, chapters[], turns, mechanismAnchors)
   │
   ▼
3. Scriptwriter ↔ Script & Fact Critic (Bounded Loop: max 2 revisions)
   ├─ Draft prose per chapter from Story Architecture + verifiedFacts[]
   ├─ Critic checks: checkBrief (numbers/hedges) + prose-lint + LLM narrative/hook critic
   └─ Loop back with structured fixNotes if blocking defects found (<= 2 iterations)
   │  [FAIL-FAST GATE: Zero image/video spend if script fails grounding or exceeds loop cap]
   ▼
4. Visual Director & Asset Router (Reasoning ON)
   ├─ Splits sanctioned script by semantic spoken clauses (never uniform word math)
   ├─ Maintains rolling ContinuityBible across all beats
   └─ Assigns per-beat strategy within budget:
      • generative-video (~15-25%, Veo 3.1 / Kling) for physical mechanisms & hook
      • editorial-card ($0, Remotion React templates) for numbers/maps/comparisons/timelines
      • ai-still (OpenAI gpt-image-2.5-flare) for schematic diagrams & elevations
      • stock-clip (Pexels, $0) for verified generic establishing context
   │
   ▼
5. Audio & Asset Synthesis (Parallelized with Rate-Limit & Budget Guards)
   ├─ Expressive TTS per chapter role (ElevenLabs / OpenAI) + word timestamps (Scribe / gpt-transcribe)
   ├─ Generative video clips + AI stills + Stock clips (SHA-256 cached on disk)
   └─ Music beds + Event-synced SFX cues
   │
   ▼
6. Remotion Commodity Render
   └─ Deterministic 16:9 30fps MP4 composition + .srt + loudness normalization (-14 LUFS)
   │
   ▼
7. Multimodal Critic ↔ Surgical Self-Healing (Bounded Loop: max 2 repair rounds)
   ├─ Deterministic pre-gate: ffprobe, ebur128, audio timeline hole check (<0.5s gap)
   ├─ Native Video+Audio Critic (Gemini): watches chapter/full MP4 + listens to audio
   └─ If localized defects found (bad clip, visual-narration drift, audio glitch):
      Regenerate ONLY failing shot/audio assets -> re-render -> re-verify (<= 2 rounds)
   │
   ▼
8. Human Watch Test / Gate (Phase 4: Single High-Leverage Approval) -> Publish -> Retention -> ChannelMemory
```

---

## 2. Hard Invariants

1. **Zero Media Spend Before Script Approval:** Neither `ai-video`, `ai-visuals`, nor `tts` may dispatch until `ProductionBible.script.status === 'approved'`.
2. **Idempotent Asset Caching:** Every paid asset call keys a deterministic SHA-256 content hash (`(provider, model, prompt/text, dimensions, duration)`), preventing duplicate spend on crash/resume or surgical repair of unrelated shots.
3. **Hard Budget & Loop Ceilings:**
   - Script Writer ↔ Critic loop: `MAX_SCRIPT_CRITIC_LOOPS = 2`.
   - Video Render ↔ Multimodal Critic loop: `MAX_VIDEO_REPAIR_LOOPS = 2`, and surgical repair regenerates at most `MAX_REPAIR_SHOT_FRACTION = 0.30` of shots before escalating (`needs_attention`) rather than silently burning budget.
   - Generative Video cap per run: enforced via `maxGenerativeVideoSeconds` (default `45s` on a `180s` cut; `90s` on a `600s` cut) and `maxRunCostUsd`.
4. **Fact-Policy Lock:** Explainer outputs stay `'brief-only'` against `ProductionBible.research.verifiedFacts[]` (every number, date, and attribution originates from user brief, fetched excerpt, or grounded search source with citation).
5. **Channel-Agnostic Code (`STATUS` Rule 4):** All niche prompts, diagram aesthetics, and voices come from `ChannelProfileData` / `ChannelMemory`—zero hardcoded engineering or topic literals in `studio/src/`.

---

## 3. Failure Handling & Recovery

- **Provider Transient Error (429 / 5xx / timeout):** Normalized to `TransientStageError` inside `client.ts` boundaries; retried with exponential backoff via existing `withRetryAndCircuitBreaker`.
- **Provider Non-Transient Error (400 / moderation / quota exhausted):** Normalized to `NonTransientStageError`; parks headless run cleanly with partial `ProductionBible` persisted to disk so resumption skips already-cached assets.
- **Asset Moderation Block / Missing Stock:** `AssetRouter` falls back deterministically (`stock-clip -> ai-still`, or re-prompts `ai-video -> ai-still` if budget/moderation blocks a single clip) and logs the fallback in `ProductionBible.qaReports`.
- **Remotion / Render Crash:** Preserves all generated shot/audio assets; re-running `composeExplainerVideo` resumes immediately without re-billing AI APIs.
