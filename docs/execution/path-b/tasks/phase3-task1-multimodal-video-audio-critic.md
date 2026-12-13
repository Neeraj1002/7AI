# Path B Phase 3 Task 1: Native Video+Audio Multimodal Critic (`Gemini`) & Calibration Suite

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md` and `docs/execution/path-b/ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md`.** This file states only Phase 3 Task 1's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-12-11, first issue.

**Objective**: Replace blind `<= 12` static-JPEG Haiku video evaluation (`video-intelligence/index.ts`) with a **native Video+Audio Multimodal Critic** powered by Gemini (`google` Files API MP4 ingestion) that actually watches the rendered video and listens to the audio mix, and calibrate it against `5–10` historical failed 7AI cuts + `3` human reference Explainers until its defect detection achieves `>= 85%` agreement with founder scorecard flags.
**Duration**: 4 days (backend/AI engineer; Gemini Files API integration, structured defect taxonomy, calibration runner & tests).
**Depends On**: `P1-T2` (`ProductionBible`, `@ai-sdk/google`), `P2-T4` (`Remotion` rendered MP4s), Founder Actions `N1` (`GEMINI_API_KEY` Paid tier), `N7` (`3` human reference Explainer URLs), `N8` (`5–10` failed 7AI cuts with timestamps).
**Owning Component**: Video Intelligence / Multimodal Critic (`studio/src/agents/video-intelligence/`, `studio/src/llm/client.ts`), Calibration Script (`studio/scripts/calibrate-critic.ts`).
**Success Criteria**:
1. Deterministic pre-gate (`ffprobe`, `ebur128`, `probeAudioTimeline`, `audioQa`) blocks broken renders at `$0` LLM cost *before* uploading video to Gemini.
2. `studio/src/llm/client.ts` supports uploading rendered `.mp4` files (`<= 2 GB`) via Google Files API (cleaning up ephemeral remote files post-call), keeping zero Google SDK imports outside `client.ts`.
3. `evaluateExplainerVideo(bible, mp4Path)` (`purpose: 'multimodal-video-critic'`, reasoning ON) evaluates the actual rendered MP4 + audio against `ProductionBible.visualPlan.beats` and emits structured, timestamped `MultimodalCriticVerdict` (`overallPass`, `dimensionScores`, `defects[]` mapped cleanly to `beatId`, `severity: 'blocking' | 'acceptable'`, `repairTarget: 'video_clip' | 'still' | 'card' | 'audio_line' | 'pacing' | 'script'`).
4. Calibration suite (`calibrate-critic.ts`) passes `>= 85%` recall/precision against founder-labeled defects on the historical failed cuts AND passes all `3` human reference Explainers without false-positive rejections.

---

## Task Requirement

### Context (Existing Behaviour)
1. **Blind static-frame review (`studio/src/agents/video-intelligence/`):** `reviewVideo` (`index.ts:216, 563-591`) calls `selectEvidenceFrames` (`MAX_REVIEW_FRAMES = 12` — checking ~10% of scenes in a 10-min video), extracts 1 JPEG per timestamp, and calls `claude-haiku-4-5` with `reasoning: "off"`. It has **zero visibility** into motion warping, transitions, card animation overlaps, `stock-clip` mid-clip relevance, or dead stretches.
2. **Deaf & non-blocking `audio-qa.ts`:** `runAudioQa` only diffs Whisper tokens against `scriptText` (`index.ts:512-517` omits `chunkPaths`, and `audioQa.passed` never fails `reviewVideo` at lines 600–603).
3. **Long-form skips `probeAudioTimeline` (`long-form.ts:909` vs `index.ts:1666`).**

### Required Behaviour & Acceptance Criteria
- [ ] Extend `studio/src/llm/client.ts` (`Attachment` handling for `video/mp4`) to upload local MP4s through the Google Files API (`fileUri` cleanup in `finally`), polling until `ACTIVE`, with strict `2 GB` size guard and `GEMINI_API_KEY` Paid-tier enforcement (`413`/`429` normalized to `NonTransientStageError`/`TransientStageError`).
- [ ] New `evaluateExplainerVideo(bible, mp4Path)` in `studio/src/agents/video-intelligence/multimodal-critic.ts`:
  - Runs zero-cost deterministic checks first (`ffprobe`, `ebur128` `-14 ±1.5 LUFS` / `<= -1.0 dBTP`, `probeAudioTimeline` zero `>0.5s` audio holes, `audioQa` with `chunkPaths` where `passed === false` is **blocking**).
  - For videos `<= 5 min` (`180s`), inspects the full rendered MP4 in 1 pass; for `8–10 min` (`600s` in Phase 4), inspects chapter-grouped MP4 chunks or full MP4 with chapter boundary timestamps + `ProductionBible.visualPlan.beats` expectations (`clauseText`, `visualStrategy`, `editorialCard` summary).
  - Scores all 10 quality dimensions (hook 0–30s pull, visual-narration sync, motion quality, card legibility, narration prosody/emotion, music/SFX balance, pacing variety, factual consistency) and returns typed `MultimodalCriticVerdict` mapping every `blocking` defect directly to a `beatId` and `repairTarget`.
  - Distinguishes `'blocking'` (uncanny video artifact, unreadable card, visual contradicts narration, robotic stumble, >3s dead stretch) from `'acceptable'` (minor transition polish — *"do not regenerate"* threshold preventing infinite burn).
- [ ] `studio/scripts/calibrate-critic.ts` runs offline/live calibration across `studio/data/calibration/manifest.json` (`5–10` failed cuts + `3` human reference clips) and prints confusion matrix + timestamp overlap score against founder labels.
- [ ] No channel-specific literal added to `studio/src/` (`STATUS` rule 4).

---

## Schema Impact

**No schema changes.**  
`MultimodalCriticVerdict` persists in `ProductionBible.qaReports.multimodalVerdicts[]` (`P1-T2`).

---

## Business Logic / State Transition

### What this task implements
Stateless quality evaluation stage (`MP4 + ProductionBible -> MultimodalCriticVerdict`) plus offline calibration verification before enabling autonomous surgical healing (`P3-T2`).

### Preconditions
- `P1-T2` (`ProductionBible`, `@ai-sdk/google`), `P2-T4` (rendered MP4s), `N1` (`GEMINI_API_KEY` Paid tier), `N7` + `N8` (calibration video set).

### Postconditions
- `bible.qaReports.deterministic` and `bible.qaReports.multimodalVerdicts[]` contain exact, timestamped, `beatId`-mapped verdicts ready for `P3-T2` surgical repair.

### Failure Modes & Handling
- **Files API upload timeout or `413` (>2GB):** Encode lightweight `720p` review proxy via FFmpeg if master 1080p MP4 exceeds upload budget/bandwidth, while keeping final output 1080p.
- **Files API cleanup failure:** Best-effort `files.delete()` in `finally` (Gemini Files API auto-expires files in 48h anyway).
- **Deterministic pre-gate fails:** Skip Gemini call completely (saves tokens) and emit blocking deterministic defect (`audio_hole`, `lufs_out_of_range`, `duration_mismatch`).

---

## Implementation

### R0. Read the real code first and confirm
Inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/agents/video-intelligence/`: `index.ts`, `audio-qa.ts`, `evidence.ts`, `quality-metrics.ts`.
2. `studio/src/llm/client.ts` & `studio/src/llm/registry.ts` (`video-intelligence-own-draft`, `multimodal-video-critic`).

### Files to Create
- `studio/src/agents/video-intelligence/multimodal-critic.ts` & `multimodal-critic.test.ts` — Deterministic gate + Gemini Video+Audio MP4 evaluator.
- `studio/scripts/calibrate-critic.ts` — Calibration runner comparing Critic verdicts against founder labels (`N7`/`N8`).
- `studio/data/calibration/README.md` — Documents expected local calibration video layout (raw `.mp4` files stay gitignored).

### Files to Modify
- `studio/src/llm/client.ts` & `registry.ts` — Add Google Files API MP4 upload/delete support inside `client.ts` when attachment `mediaType === 'video/mp4'`; configure `multimodal-video-critic` on Gemini Pro/Flash with adaptive reasoning.
- `studio/src/agents/video-intelligence/audio-qa.ts` — Ensure `audioQa.passed` fails blocking intelligibility/clipping issues cleanly.
- `studio/src/prompts/system-prompts.ts` — Add Layer 2 `buildMultimodalVideoCriticPrompt` (zero channel literals).
- `studio/scripts/benchmark-explainer.ts` — Wire `evaluateExplainerVideo` at end of Path B run.

### Non-Goals
- Do **not** implement the surgical auto-repair loop here (`P3-T2` handles regeneration after `P3-T1` calibration passes `>= 85%`).
- Do **not** remove legacy `reviewVideo` until `P4-T1` cutover.

---

## Testing

### Test Commands
```bash
cd studio
npm run typecheck
npm run lint
npm run build
npx vitest run src/agents/video-intelligence/ src/llm/
```

### Expected Results
- Mocked unit tests verify: (a) deterministic `probeAudioTimeline` / `ebur128` / `audioQa` failures short-circuit before Gemini call (`0` LLM calls), (b) `video/mp4` attachment routes through Google Files API + `finally` delete cleanup, (c) `MultimodalCriticVerdict` maps defects cleanly to valid `beatId`s.
- Calibration verification (`npx tsx scripts/calibrate-critic.ts --live`): `>= 85%` agreement on founder-labeled defects across `5–10` bad cuts and `3/3` pass on human reference Explainers.

---

## Additional Info

### Dependencies & Deliverables
- **Depends On:** `P1-T2`, `P2-T4`, `N1`, `N7`, `N8`.
- **Deliverables:** Gemini MP4 critic module, calibrated prompts/rubric, `calibrate-critic.ts` report proving founder-taste alignment.
- **Unblocks:** `P3-T2` (Surgical Self-Healing + ChannelMemory).

### Links & References
- [`docs/decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md`](../../../decisions/ADR_003_MULTIPROVIDER_LLM_REASONING_AND_VIDEO_AUDIO_CRITIC.md)
- [`docs/execution/path-b/ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md`](../ARCHITECTURE_CONSISTENCY_AND_VALIDATION.md)
