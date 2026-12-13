# Architecture Consistency Review & Validation Strategy

**Date:** 2026-12-11  
**Scope:** Part 7 Consistency Audit across all 10 tasks + Part 10 Explainer Validation Protocol.

---

## PART A — Architecture Consistency Review (Part 7 Checklist)

| # | Audit Check | Result | Verification & Design Guardrail |
|---|---|---|---|
| 1 | **Do any two tasks propose incompatible designs?** | **Pass** | `P1-T2` defines `ProductionBible`, `RenderTimeline`, `ai-video/`, and multi-provider `llm/` **before** any Phase 2/3 task begins. No Phase 2 task invents its own intermediate file format. |
| 2 | **Do multiple modules claim ownership of the same responsibility?** | **Pass** | Clear boundaries: `StoryArchitect` owns narrative arc/chapters; `ScriptWriter` owns prose; `VisualDirector` owns beat breakdown/continuity; `AssetRouter` owns vendor choice/caching; `Remotion Compositor` owns pixel/audio assembly; `MultimodalCritic` owns defect diagnosis; `LoopController` owns retry/repair decisions. |
| 3 | **Are contracts consistent across stages?** | **Pass** | Every stage reads and appends to the single Zod-validated `ProductionBible` (`version: 1`) instead of mutating `intake.output`, `gate1.output`, or `gate2.output` ad-hoc. |
| 4 | **Are provider integrations replaceable without rebuilding?** | **Pass** | Strict single-file SDK boundary enforced identically across `llm/client.ts` (`@ai-sdk/anthropic`, `@ai-sdk/google`), `ai-video/client.ts` (`fal.ai`), `ai-visuals/client.ts` (`openai`), `media/client.ts` (`elevenlabs`, `openai`), and `compositor/` (`remotion`). |
| 5 | **Do new features fit existing tenant, user, channel, and pipeline design?** | **Pass** | `ChannelMemory` keys by `(tenantId, channelId)` matching `ChannelProfileVersion` and `PerformanceSnapshot`. `ProductionBible` snapshots map cleanly into `PipelineRun` in Phase 4 (`P4-T1`) while keeping `benchmark-explainer.ts` isolated in Phases 1–3. |
| 6 | **Does the DB design support the lifecycle safely?** | **Pass** | Zero migrations in Phases 1–2; additive `channel_memories` table in Phase 3 (`P3-T2`) and nullable columns in Phase 4 (`P4-T1`) follow `schema.prisma`'s `VARCHAR + CHECK` convention and non-breaking `deploy.sh` rollout rules. |
| 7 | **Do retries, recovery, and cost accounting work end-to-end?** | **Pass** | Every provider boundary normalizes errors to `TransientStageError` / `NonTransientStageError`, writes usage telemetry on both success and failure, enforces `maxRunCostUsd` + `maxGenerativeVideoSeconds`, and hashes assets via SHA-256 so resume/surgical repair never double-bills. |
| 8 | **Are we introducing speculative or unnecessary infrastructure?** | **Pass** | Explicitly rejected: message brokers (Redis/BullMQ), distributed worker fleets, vector databases, Python sidecars (LiteLLM), and autonomous multi-agent chat frameworks. Uses existing TypeScript/Node + Postgres + Remotion CLI + local disk / R2. |
| 9 | **Do future phases depend on unvalidated assumptions?** | **Mitigated** | Two key assumptions are explicitly spike-tested early before Phase 4 commitment:<br>1. *Assumption:* Remotion handles 16:9 Explainer templates + Chromium runs reliably on dev & VPS -> validated in **`P2-T4`**.<br>2. *Assumption:* Gemini Video+Audio Critic agrees with human taste -> calibrated against real failed & human clips in **`P3-T1`** before automating `P3-T2` or `P4-T2`. |

### Residual Compatibility Risks Explicitly Tracked
1. **VPS Chromium Dependencies (`P4-T1`):** Remotion requires Chromium/system libraries on Ubuntu VPS (`7aistudio.tech`); `P2-T4` & `P4-T1` explicitly verify headless Linux rendering inside CI (`ubuntu-latest`) before VPS deployment.
2. **Legacy Studio Tests Compatibility:** Freezing legacy `video-generation/long-form.ts` & `state-machine.ts` during Phases 1–3 keeps all existing CI checks (`deploy.yml`) green until `P4-T1` swaps Explainer execution cleanly.
3. **Two-Graph Audio Separation:** Any Remotion / FFmpeg audio post-processing (`loudnorm` / `probeAudioTimeline`) must preserve the lesson from `#158` (avoid single-graph video+audio bugs on FFmpeg 8.0.1 and verify zero `>0.5s` audio holes).

---

## PART B — Controlled Validation Strategy (Part 10)

### 1. Focus & Benchmark Suite
Strictly focused on **English YouTube Explainers** (`explainer` preset, [`docs/NORTH_STAR.md`](../../NORTH_STAR.md)):
- **B1 (`L14`):** *Why Mexico City Is Sinking* — tests maps, geological cross-sections, subsidence data charts, and physical fluid/soil motion.
- **B2 (`L3`):** *A Country Built Below the Sea* (Netherlands) — tests historical/modern timeline progression, elevation cross-sections, dike/floodgate motion, and scale numbers.
- **B3 (`L2`):** *Why the French Failed at Panama* — tests competing engineering designs (`split-compare`), route geography (`map-route`), casualty/cost statistics (`stat-chart`), and causal narrative turns.

*Scale Rule:* Validate at **`180s` (3 min)** throughout Phases 1–3 for 3–4× faster iteration, then validate at **`600s` (8–10 min)** in Phase 4 (`P4-T1`).

### 2. Evaluation Rubric (Separating Technical Pass from Creative Watchability)

#### Tier 1 — Technical Correctness Gates (Automated, Zero Creative Credit)
A run failing any Tier 1 check is **broken**, never evaluated for creative quality:
- `ffprobe` verifies `1920x1080`, CFR `30fps`, `yuv420p`, exact duration match.
- `ebur128` verifies `-14 ±1.5 LUFS`, `<= -1.0 dBTP`, zero `>0.5s` audio packet holes (`probeAudioTimeline`).
- `0` unverified facts/numbers/dates outside `ProductionBible.research.verifiedFacts[]`.
- `0` overlapping cards/captions or clipped map labels.

#### Tier 2 — 10-Dimension Creative Quality Scorecard (Human Watch Test + Multimodal Critic)
Every benchmark cut (`B1`, `B2`, `B3`) is watched end-to-end against a **human reference Explainer** and scored `PASS` / `FAIL` across these 10 dimensions (mapping directly to `docs/NORTH_STAR.md`'s 5 binary criteria):
1. **Story Quality:** Clear causal thread ("because/therefore") with zero listicle padding.
2. **Opening & Retention Potential (0–30s Hook):** Immediate paradox/stake; stranger does not click away.
3. **Factual Accuracy:** Hedges intact, units explicit, zero AI invention.
4. **Visual Relevance:** Visuals depict the exact physical mechanism being narrated.
5. **Visual Consistency:** Cohesive diagram palette, recurring locations/objects stay consistent across scenes.
6. **Motion Quality:** Real generative video on physical mechanisms; smooth camera/card animation; zero slideshow fatigue or uncanny warping.
7. **Narration Quality:** Natural human-like cadence, expressive variation across chapters, crisp pronunciation of technical terms.
8. **Sound Design:** Non-repetitive music mood fit, clean ducking, purposeful SFX aligned to reveals/cards.
9. **Editing & Pacing:** Cuts land on spoken clauses; rhythmic variation (no metronomic 5s slicing); smooth transitions.
10. **Overall Coherence:** Feels like a cohesive mini-documentary Explainer you would recommend to a stranger.

### 3. Controlled Comparison Protocol (Isolating Variables)
Never change prompts, models, voice, and renderer simultaneously without recording the delta:
1. **Establish Fixed Baseline (`P1-T1`):** Run `B1` at `180s` on current pipeline → save MP4 + `ProductionBible` + Scorecard in `docs/NORTH_STAR.md`.
2. **Single-Variable A/B Replay:** Because `ProductionBible` snapshots every intermediate stage (`research`, `storyArchitecture`, `script`, `visualPlan`, `renderedAssets`), `benchmark-explainer.ts` supports `--from-stage <stage> --bible <path>`:
   - Testing **Story/Prompt changes:** Hold visual/voice models fixed; compare Draft A vs Draft B blind.
   - Testing **Voice/Audio (`P2-T3`):** Render identical `visualPlan` with OpenAI `cedar` vs ElevenLabs direction; listen blind.
   - Testing **Video Gen (`P2-T2`) & Remotion (`P2-T4`):** Render identical `script` + `audio` with Legacy Stills/FFmpeg vs Selective Veo/Kling + Remotion.
   - Testing **Critic Calibration (`P3-T1`):** Run Critic blind on 5–10 historical bad cuts + 3 human clips; require `>= 85%` agreement with founder flags before turning on automated `P3-T2` loops.
3. **Exit Gate (`P3` → `P4` → Launch):**
   - **Phase 3 Exit (`180s`):** `3/3` (`B1`, `B2`, `B3`) pass all 10 scorecard dimensions judged blindly by the founder + 2–3 fresh testers against human Explainers.
   - **Phase 4 Exit (`600s`):** `3/3` pass at 8–10 minutes (`600s`) inside `studio/` + `app/`.
   - **Market Proof (Post-Launch):** Track YouTube `30s retention >= 60%`, `APV >= 40–45%`, and comment accuracy sentiment into `ChannelMemory`.
