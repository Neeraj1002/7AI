# Sprint 7 Task 3: Source-Grounded Evidence Intake (`P10`/`P23`/`P22`) & Beat-Sheet Narrative Architecture (`P12`)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `docs/decisions/PROMPT_LAYERS.md` in full.** The template defines the Git Workflow, the Hard rules (1 to 9: never push to `main`, own branch, worktree isolation, task doc sync, pull `main` before ready, who owns which doc, close after merge, same-cause sweep), the `STATUS.md` ownership rule, and the report shape. This file states only Sprint 7 Task 3's specifics — the template governs everything else, so do not skip it.

**Revision**: r1, 2026-11-29, first issue (planned post-Sprint-6 Task 13).

**Objective**: Eliminate manual brief formatting overhead and upstream hallucination risk by (1) unifying brief/URL intake with deterministic pre-flight validation (`P10`/`P23`), (2) unlocking safe, bounded URL/source excerpt fetching for `content-evidence/packet.ts` (`'approved-excerpt'`) alongside unified `P22` prompt-layer/injection isolation, and (3) introducing a structured **beat-sheet + competing-hook** outline step before prose generation (`P12`) backed by winning-run examples.
**Duration**: 6 to 8 days (single backend+light-FE engineer; offline unit + safe-fetch security/sandbox tests + optional live-canary check).
**Depends On**: Sprint 6 Task 6 (`script-review` overhaul) merged to `main` (recommended; can execute largely in parallel with Sprint 7 Tasks 1 and 2 since it owns intake/evidence/pre-prose stages).
**Owning Component**: Brief Intake (`studio/src/run-pipeline/parse-brief.ts`, `preflight.ts`), Content Evidence (`studio/src/content-evidence/`), Story / Script Planning (`studio/src/story-tests/`, `studio/src/agents/script-generation/`), Prompt Layers (`P22`), Intake UI (`app/app/(app)/new-brief.tsx`, `app/lib/brief-extras.ts`).
**Success Criteria**:
1. Creators can paste free-form brief text containing URLs in one box (`P10`): deterministic code extracts links without LLM invention, surfaces editable chips (`topic`, `sources`, `constraints`), and runs a cheap pre-flight brief check (`P23` — warning on missing sources for source-strict channels or thin briefs *before* spending script/image budget).
2. `studio/src/content-evidence/packet.ts` supports an authorized, SSRF-safe, size-bounded excerpt fetcher producing attributed `'approved-excerpt'` snippets (replacing `'unfetched; no factual text supplied'` for reachable public URLs, with clean fallback/warnings on paywalled/403 URLs).
3. Prompt Layer `P22` enforcement is complete: platform safety lines live cleanly in Layer 1, `'brief-only'` fact policy applies uniformly across Short & Long writers/reviewers, and external excerpts / stage context pass strictly inside delimited data blocks protected against prompt injection.
4. Before drafting full narration prose (`script-generation/index.ts` & `long-form.ts`), an explicit **Story Spine / Beat Sheet** (`openLoop`, `want`, `obstacle`, `turn`, `payoff`, `pacingIntent`) + **3 competing opening hooks** (`story-tests/angle-step.ts` extension) drives script writing and exports `pacingIntent` hints consumed cleanly by Sprint 7 Task 1.
5. Zero channel-specific literals exist in code (`STATUS` rule 4 / Key Principle 11), `Studio CI Test Gate` + `App` CI stay green, and `npm run typecheck`, `npm run lint`, `npm run build`, plus full test suites pass.

---

## Task Requirement

### Context
Downstream polishing (TTS, music, continuity, pacing) cannot fix weak or ungrounded storytelling, and today's upstream flow bottlenecks both creator effort and script quality:

1. **Manual brief bottleneck & separated inputs (`P10`/`P23`):** `studio/src/run-pipeline/parse-brief.ts:17` calls Haiku (`intake-parsing`) returning only `{ topic, constraints }` from `briefText`, while `app/app/(app)/new-brief.tsx:74-88` keeps `briefText` and `sources` as separate inputs. No pre-flight check flags an under-sourced brief for a `brief-only`/`strict` channel until Stage 3 (`script_generation`) fails or invents detail.
2. **Dead `'approved-excerpt'` branch (`packet.ts`):** `studio/src/content-evidence/packet.ts:47-65,109` currently stamps every citation with `availability: 'unfetched; no factual text supplied'` and throws `NonTransientStageError` if `status === 'approved-excerpt'` because no approved excerpt producer exists yet. Creators must manually copy-paste evidence tables into briefs.
3. **One-pass drafting & inconsistent Layer 1 rules (`P12`/`P22`):** `script-generation/index.ts` and `long-form.ts` write scripts without an intermediate dramatic spine (tension curve, chapter open loops, competing hooks), and `PROMPT_LAYERS.md` explicitly records `P22` gaps: platform safety lines and `'brief-only'` strictness still vary between Short and Long prompts.

### Acceptance Criteria
- [ ] Deterministic link extractor extracts HTTP(S) URLs from `briefText` cleanly (deduplicated with explicit `sources[]`, bounded to `MAX_SOURCES`) in both shared backend validation and `app/lib/brief-extras.ts` preview chips (`P10`).
- [ ] Lightweight pre-flight `checkBriefReadiness` (`P23`) returns non-blocking/advisory warnings *or* explicit missing-source notices before run creation when `factPolicy` requires sources and zero valid citations/excerpts exist (matching `PLAN.md` P23: thin brief flagged before spend).
- [ ] New authorized excerpt producer in `studio/src/content-evidence/` safely fetches public HTTP(S) sources with strict SSRF protection (blocking loopback, link-local, RFC1918 private IPs, redirects to blocked hosts, non-HTML/text MIME types, and >64 KB stripped excerpts), extracts clean attributed `'approved-excerpt'` passages (retaining URL + fetch timestamp + bounded excerpt hash), and records clear `'fetch-blocked'` / `'unfetched'` metadata on 403/timeout without breaking runs.
- [ ] `packet.ts` accepts validated `'approved-excerpt'` entries produced by this authorized producer while still blocking untrusted/raw fabricated `'approved-excerpt'` payloads.
- [ ] Platform safety rules and unified `'brief-only'` factual strictness (`P22`) are defined once in Layer 1 (`PROMPT_LAYERS.md`) and shared across Short writer, Long writer, and `script-review`, passing external excerpts solely inside escaped/delimited `<untrusted_source_excerpt>` data blocks.
- [ ] `script-generation` runs a structured **Story Spine + 3-Hook Selection** pass (or extends `story-tests/angle-step.ts`) generating a chapter/beat outline (`pacingIntent`, `turn`, `evidenceRef`) before writing full prose, saving the spine + winner examples reference (`tasteLibrary` read-only hook from top runs) for downstream `Task 1` pacing & `video-intelligence` audit.
- [ ] No channel-specific literal added to code (`STATUS` rule 4): report includes grep proof across `studio/` and `app/`.
- [ ] Every new/edited prompt names its exact layer (`1`..`8`) per `docs/decisions/PROMPT_LAYERS.md`.

---

## Schema Impact

**No schema changes.**
All extracted links, fetched evidence packets, beat sheets, hook comparisons, and brief readiness flags live in existing `PipelineRun.intakeParsed` / `creationOptions` and `PipelineStage.output` (`Json` columns) plus run-scoped `DATA_DIR` stage snapshots (`content-evidence/stage-snapshot.ts`).

---

## Business Logic / State Transition

### What this task implements
No new `PipelineRunStatus` or `StageName` enums. Enhances intake readiness (pre-run advisory check + `parse-brief.ts`), evidence enrichment at intake/evidence packet construction, and a pre-prose beat-sheet step inside `script_generation` (or `story_angle`).

### Preconditions
- `new-brief.tsx` submits `briefText` (with optional inline URLs) + optional `sources[]` + `ResolvedChannelConfig` (`factPolicy`, `presetKey`).

### Postconditions & Cache Invalidation Rules
- **Source determinism:** Detected URLs live visibly in `intakeParsed` / `sources[]` so Gate 1 shows the exact fetched sources and excerpts (`approved-excerpt` vs `citation-only`) used to write the script.
- **Fact isolation:** Unfetched URLs must **never** be treated as factual content—only verified `'approved-excerpt'` snippets (and user-written `briefText`) may be cited as factual claims.
- **Beat-sheet handoff:** Emitted `storySpine` (`beats[]`) maps `1:1` to chapters/sections so Sprint 7 Task 1 (`pacing.ts`) and Task 10 cards know which beats carry `'hook-fast'`, `'escalation'`, or `'reveal-hold'`.

### Failure Modes & Handling
- **SSRF / Redirect to private IP / Timeout / Paywall (403):** Abort fetch cleanly, classify source cleanly (`status: 'citation-only'`, clear `availability: 'fetch-blocked (<reason>)'`), surface warning at preflight/Gate 1, and continue per channel `factPolicy` rather than failing silently or crashing the worker.
- **Prompt injection inside fetched HTML/excerpt:** Strip scripts/styles/hidden text, delimit excerpts strictly as Layer 8 data (`PROMPT_LAYERS.md` Rule 7), and add injection-resistance unit tests.

---

## Implementation

### R0. Read the real code first and confirm
Before editing, inspect and record a **Confirmed / Discrepancy / Unknown** table in your report for:
1. `studio/src/run-pipeline/`: `parse-brief.ts`, `preflight.ts`, `preflight-gate.ts`, `resolved-config.ts`.
2. `studio/src/content-evidence/`: `packet.ts`, `stage-snapshot.ts`, `packet.test.ts`, `consumer.test.ts`.
3. `studio/src/story-tests/`: `angle-step.ts`, `script-step.ts`, `learning.ts`, `prompts.ts`.
4. `studio/src/agents/script-generation/`: `index.ts`, `long-form.ts`.
5. `app/app/(app)/new-brief.tsx` & `app/lib/brief-extras.ts`.

---

### R1. Unified Brief Intake, Link Extraction & Pre-Flight Check (`P10`, `P23`)

#### Where
- `studio/src/run-pipeline/parse-brief.ts` & `preflight.ts`
- `studio/src/api/routers/runs.ts` *(brief readiness preview endpoint / create validation)*
- `app/lib/brief-extras.ts` & `app/app/(app)/new-brief.tsx`

#### Fix
1. Add a deterministic URL extractor (`extractBriefSources(briefText, explicitSources)`) matching `MAX_SOURCES` rules with zero LLM guessing.
2. Add lightweight pure readiness validator (`evaluateBriefReadiness`) flagging missing evidence on strict `factPolicy` runs, ultra-thin briefs relative to requested runtime (`targetDurationSec`), or contradictory constraints—surfacing clear inline advisories in `new-brief.tsx` (`P10` chips + `P23` readiness notice) before run creation.

#### Verify
- Unit tests (`studio` + `app`) verifying inline URL extraction deduplication, `MAX_SOURCES` bounds, and readiness warnings on thin/unsourced vs rich briefs.

---

### R2. SSRF-Safe Authorized Excerpt Fetcher (`content-evidence/`)

#### Where
- `studio/src/content-evidence/fetcher.ts` *(new pure-boundary + DNS-checked HTTP fetcher)*
- `studio/src/content-evidence/packet.ts`

#### Fix
1. Implement `fetchApprovedExcerpts(sources, opts)` with strict security controls:
   - Validate scheme (`https:`/`http:` only), resolve DNS and block loopback (`127.0.0.0/8`, `::1`), private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), link-local/metadata (`169.254.0.0/16`, `fe80::/10`), and re-validate every redirect hop (`<= 3` hops).
   - Enforce response byte cap (`<= 1 MB` raw read), request timeout (`<= 8 s`), HTML-to-readable-text extraction (dropping `<script>`, `<style>`, nav noise), and normalized excerpt length caps.
   - Sign/mark produced records via a module-scoped trusted factory (`createAuthorizedPacketProducer`) so `packet.ts` accepts genuine fetched `'approved-excerpt'` items while rejecting arbitrary unverified `'approved-excerpt'` injections.
2. Format source context cleanly in delimited blocks (`<evidence_source id="S1" status="approved-excerpt">...</evidence_source>`).

#### Verify
- Unit tests covering private-IP/metadata/redirect SSRF blocking, HTML sanitization + prompt-injection delimiter escaping, timeout fallback to `'citation-only'`, and trusted vs untrusted `'approved-excerpt'` validation in `packet.ts`.

---

### R3. Unified `P22` Platform Rules & Beat-Sheet Story Spine (`P12`)

#### Where
- `studio/src/prompts/system-prompts.ts` *(shared Layer 1/Layer 2 blocks only — coordinate cleanly if any open PR touches it)* or unified helper imported by Short & Long script writers
- `studio/src/story-tests/angle-step.ts`, `script-step.ts`, `learning.ts`
- `studio/src/agents/script-generation/index.ts` & `long-form.ts`

#### Fix
1. Consolidate Layer 1 platform safety lines (nothing graphic, no unverified accusations against living people, unified `'brief-only'` fact strictness prohibiting "common knowledge" inventions when `brief-only` is selected) into one exported constant shared identically by Short writer, Long writer, and `script-review` (`P22`).
2. Add a structured **Story Spine + 3-Hook Competition** pre-prose step (`buildStorySpine`):
   - Generates 3 hook candidates scored by clarity/stake/curiosity gap without inventing unsupported facts.
   - Outputs an explicit chapter/beat outline (`hook-fast` opener, concrete tension turns, `pacingIntent`, evidence citation IDs `S1..Sn`) that feeds directly into prose generation (`index.ts` / `long-form.ts`) and reads optional high-performing reference snippets from `story-tests/learning.ts` (`tasteLibrary`).

#### Verify
- Prompt snapshot/contract tests proving identical Layer 1 safety + `'brief-only'` phrasing across Short and Long generators, delimited untrusted source wrapping, and valid beat-sheet JSON -> prose handoff under stubbed LLM outputs.

---

### R4. Same-Cause Sweep (Hard Rule 9)

Search `studio/` and `app/` for:
1. `'unfetched; no factual text supplied'` and `'approved-excerpt'` — verify only authorized fetcher entries unlock `'approved-excerpt'`.
2. `'brief-only'` / `"verifiably-safe general knowledge"` across `script-generation/` and `script-review/` — confirm unified Layer 1 strictness (`P22`).
3. `briefText` + `sources` parsing across `studio/` and `app/` — verify URL extractor logic shares consistent rules.

---

## Key Code Patterns to Follow

1. **Prompt Layer discipline (`PROMPT_LAYERS.md`):** Keep platform locks in Layer 1, call mechanics in Layer 2, craft family voice in Layer 3 (`presets.ts`), and channel rules in Layer 5. Fetched web content is strictly **untrusted Layer 8 data**.
2. **SSRF defense in depth:** Validate resolved IP addresses *before* opening sockets and disallow unvalidated cross-origin redirects; never fetch inside browser/client UI (`app/`).
3. **Zero channel coupling:** Never hardcode URL domains, topic categories, or niche taste examples in code (`STATUS` rule 4).

---

## Not in this task

- Per-scene FFmpeg pacing cuts / stock B-roll (`Sprint 7 Task 1`), dual-voice TTS / SFX (`Sprint 7 Task 2`), or animated cards (`Sprint 7 Task 4`).
- Complex CMS / multi-table DB `sources` normalization (`PLAN.md` `P10` explicitly keeps `intakeParsed` / `creationOptions` JSON storage with no Prisma migration).

---

## Testing

### Test Commands
Run from `<worktree>/studio` and `<worktree>/app`:
```bash
# In studio/
npm run typecheck
npm run lint
npm run build
npx vitest run src/content-evidence/
npx vitest run src/story-tests/
npx vitest run src/agents/script-generation/
npx vitest run src/run-pipeline/

# In app/
npm run typecheck
npx eslint .
cd ../studio && npx vitest run --root ../app
```
*(Plus full `studio` `npm test` solo before PR ready.)*

### Expected Results
- Both `studio` and `app` typecheck, lint, build, and test suites pass (`0` errors/warnings).
- SSRF security suite confirms loopback/RFC1918/metadata/redirect blocks cleanly.

---

## Report

Write your completion report at: `docs/execution/sprint7/reports/task3.md` (following `TASK_TEMPLATE.md` Report Template + Hard rules 5, 6, 7, 9). Include:
1. Branch name, worktree path, PR number, and exact task doc revision (`r1`).
2. `R0` Confirmed / Discrepancy / Unknown table.
3. Intake URL chip + readiness check behaviour (`studio` + `app`).
4. SSRF & excerpt security test matrix (`packet.ts` / `fetcher.ts`).
5. Prompt Layer (`P22`) diff + Beat-Sheet sample JSON output.
6. Same-cause sweep table + channel-literal grep proof across `studio/` and `app/`.

Do **not** edit `docs/STATUS.md`, `docs/execution/sprint6/PLAN.md`, or any other task doc (Hard rule 7).

---

## Links & References

- `docs/execution/templates/TASK_TEMPLATE.md`
- `docs/decisions/PROMPT_LAYERS.md` (`P22`, `P23`)
- `docs/execution/sprint6/PLAN.md` (`P10`, `P12`, `P18`, `P22`, `P23`)
- `studio/src/content-evidence/packet.ts` · `studio/src/run-pipeline/parse-brief.ts` · `studio/src/story-tests/` · `app/app/(app)/new-brief.tsx`

---

## Revision log
- r1, 2026-11-29: first issue (planned post-Sprint-6 Task 13). Adds unified URL+brief intake & readiness validation (`P10`/`P23`), SSRF-safe `'approved-excerpt'` fetching, unified Layer 1 `P22` rules, and beat-sheet/competing-hook narrative planning (`P12`).
