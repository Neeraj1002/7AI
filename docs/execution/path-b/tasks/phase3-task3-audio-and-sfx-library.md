# Path B Phase 3 Task 3: Preset-Scoped Curated SFX & Music Library (`explainer` Active · `kids-explainer` Deferred)

**Read `docs/execution/templates/TASK_TEMPLATE.md` in full before starting, then `AGENTS.md`, `docs/NORTH_STAR.md`, and `docs/decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md` (§5).** This file specifies Phase 3 Task 3's exact contracts, prompts, credit-saving controls, and acoustic QA gates.

**Revision**: r1, 2026-12-15, first issue.

**Objective**: Replace hit-or-miss per-run SFX generation and 1-track-per-mood music repetition with a **preset-scoped, human-auditionable, pre-normalized local library** checked into the repo:
- **Active Scope (Execute Now):** Build ONLY the **`explainer`** library (`15` curated SFX + `8` new `90s` instrumental beds supplementing existing YouTube Audio Library tracks → `3` tracks/mood across `calm`, `mysterious`, `tense`, `inspirational`).
- **Deferred Scope (Spec Only — DO NOT Execute Now):** Document the complete **`kids-explainer`** pack specification below so it is ready immediately after `P4-T1` lifts the moratorium, with **zero credits or runtime spent on Kids during Phase 3**.

**Duration**: 1 day (backend engineer; one-shot idempotent fetch/normalization script + preset-aware lookup in `audio-bed/` & `audio-director/` + unit tests).
**Depends On**: `P2-T3` (ElevenLabs adapter + `AudioDirector`) and `P3-T1` (SFX audibility gate & `normVersion`).
**Owning Component**: `studio/src/audio-bed/` (`types.ts`, `manifest.ts`, `sfx-manifest.ts`, `client.ts`), `studio/src/agents/audio-director/`, `studio/scripts/build-audio-library.ts`, `.gitignore`.
**Success Criteria**:
1. Running `npx tsx scripts/build-audio-library.ts --category explainer` fetches each missing `explainer` asset **at most once** (idempotent `.json` receipts, zero duplicate API spend on re-run), normalizes every file cleanly, passes automated broadband + `200 Hz–5 kHz` phone-audibility gates, and writes reproducible manifests.
2. Runtime `AudioDirector` and `audio-bed/client.ts` select assets by **`(presetKey, moodTag)` / `(presetKey, sfxKind/tag)`** first, falling back to legacy mood-only tracks or live ElevenLabs SFX only when no library asset matches — yielding **`$0.00` SFX/music cost** on standard Explainer runs.
3. Zero API calls, tokens, or files are generated for `kids-explainer` until the founder lifts the moratorium (`--allow-deferred` explicit guard).

---

## Task Requirement

### Context (Existing Behaviour)
1. **Per-run SFX generation is noisy & wasteful:** Calling ElevenLabs `/v1/sound-generation` dynamically on every run produces un-auditioned hits/misses (e.g., `B1` `2026-12-15_05-08-29` produced a `<150 Hz` sub-bass `reveal-swell` drone inaudible on laptop/phone speakers and a generic metallic shutter click from feeding raw spoken clause text `"The streets around it dropped"` into ElevenLabs).
2. **Flat 1-track-per-mood music library:** `studio/src/audio-bed/manifest.ts` currently holds only `1` YouTube Audio Library track per mood (`upbeat`, `calm`, `mysterious`, `inspirational`, `tense`), forcing heavy looping across 3–10 min Explainers and offering zero preset separation between future categories (e.g., minimalist documentary `calm` vs. warm music-box `kids` `calm`).
3. **ElevenLabs Billing Mechanics (Critical Cost Control):**
   - `POST /v1/sound-generation`: Leaving `duration_seconds` unset charges a flat **200 credits/clip**; passing `duration_seconds` explicitly bills **40 credits/sec** (e.g., `0.5s`–`1.4s` costs **`20–56` credits/clip — 4×–10× cheaper**).
   - `POST /v1/music`: Accepts `prompt`, `model_id` (`music_v1` / `music_v2` / `music_v2_5`), `music_length_ms` (`3000–600000`), **`force_instrumental: true`**, and optional `seed`. Paid self-serve tiers (`Starter+`) include a **commercial license for monetized YouTube uploads, no attribution required**.

### Required Behaviour & Acceptance Criteria
- [ ] **Preset-Scoped Types & Selection (`studio/src/audio-bed/`):**
  - Extend `AudioBedTrack` (`types.ts`) with optional `presetKeys?: readonly string[]`.
  - Add `pickTrackByPresetAndMood` / `pickDistinctChapterTracks(..., { presetKey })` preferring tracks matching `presetKey` first, falling back to untagged legacy tracks only when no preset-matched track exists.
  - Add `studio/src/audio-bed/sfx-library.ts` (typed manifest loader + `pickSfxFromLibrary({ presetKey, kind, tags, seed })`) rotating variants deterministically so consecutive beats don't repeat the identical click/swell.
  - Update `AudioDirector` (`studio/src/agents/audio-director/index.ts`) to resolve curated library SFX first (`$0.00`), falling back to live `generateSfx` only when a bespoke `sfxHint` matches no library entry.
  - Keep existing `assertMonetisableLicense` gate passing for **every** track in `AUDIO_BED_MANIFEST` (both existing YouTube Audio Library tracks and new ElevenLabs paid-tier tracks).
- [ ] **Zero-Waste Idempotent Fetch Script (`studio/scripts/build-audio-library.ts`):**
  - Supports `--dry-run`, `--category <explainer|kids-explainer>`, `--kind <sfx|music|all>`, `--only <id1,id2>`, `--max-retries <0|1>` (default `1`), and `--allow-deferred` (hard block refusing `kids-explainer` unless explicitly passed post-`P4-T1`).
  - **Pre-flight permission & balance check FIRST** before looping (`GET https://api.elevenlabs.io/v1/user/subscription` or single lightweight capability check): fail loudly with `NonTransientStageError` if `ELEVENLABS_API_KEY`/`ELEVENLABS_KEY` lacks SFX or Music permission — **zero retry burn on HTTP 401/403**.
  - **Deterministic receipt skip:** Store `<id>.mp3` + `<id>.json` receipt (`specHash`, `prompt`, `promptInfluence`, `durationSeconds`, `model`, `seed`, `normVersion`, `license`, `measuredLufs`, `midBandMeanDb`, `truePeakDb`, `createdAt`). Re-runs skip any existing asset whose `specHash` matches and passes validation — **zero duplicate API requests**.
  - **Explicit `duration_seconds` on 100% of SFX calls** and **`force_instrumental: true` + `music_length_ms: 90000` on 100% of music calls**.
  - **No muffled adjectives** in prompts (`"subtle"`, `"restrained"`, `"understated"`, `"low"` forbidden in `build-audio-library.ts` specs — enforced by a unit test!).
- [ ] **Automated Acoustic Normalization & Quality Gate (`$0` FFmpeg):**
  - **SFX pipeline:** `highpass=f=120,loudnorm=I=-16:TP=-1.5:LRA=7`, strip trailing silence (`<-50 dB`), convert `48 kHz` stereo MP3 (`192 kbps`). Verify:
    1. Broadband loudness within `-16 ± 1.5 LUFS` and `truePeak <= -1.0 dBTP`.
    2. **Phone-audibility band check:** Run `highpass=f=200,lowpass=f=5000,volumedetect` and require `mean_volume >= -26 dB` (rejects pure sub-bass drones like the old `reveal-swell` automatically!). At most **1** automatic prompt-brightened retry if band check fails.
  - **Music bed pipeline:** Trim leading/trailing dead air, apply subtle vocal-pocket EQ (`equalizer=f=1600:t=q:w=0.9:g=-2.5` so narrator voice stays effortlessly clear), `loudnorm=I=-18:TP=-1.5:LRA=11`, seamless `0.5s` loop tail safety, `48 kHz` stereo MP3 (`192 kbps`). Verify duration within `±10%` of `90s`, zero `>2.0s` mid-track dead silence, and `truePeak <= -1.0 dBTP`.
- [ ] **`.gitignore` Carve-Out:** Add `!**/data/sfx-library/` next to existing `!**/data/audio-beds/` in `.gitignore` so curated repo assets are versioned while `studio/data/sfx-cache/` stays ignored.
- [ ] **Zero channel-specific literals** in `studio/src/` (`STATUS` rule 4; preset keys `'explainer'` / `'kids-explainer'` belong strictly in config/data manifests, never brief/channel titles).

---

## Schema Impact

**No database/Prisma schema changes.** Curated assets live on disk under:
- `studio/data/audio-beds/explainer/` (+ future `studio/data/audio-beds/kids-explainer/`)
- `studio/data/sfx-library/explainer/` (+ future `studio/data/sfx-library/kids-explainer/`)

And are registered in TypeScript/JSON manifests (`studio/src/audio-bed/manifest.ts` & `studio/src/audio-bed/sfx-library.ts`).

---

## Business Logic / State Transition

### Preconditions
- `ELEVENLABS_API_KEY` (or `ELEVENLABS_KEY` alias in `env.ts`) active on a **paid** ElevenLabs tier (`Starter+`) with `sound_generation` enabled (and `music_generation` enabled for music beds — if the current tier returns HTTP 401/403 on `/v1/music`, stop cleanly after saving SFX and report the exact missing permission/tier so the founder decides whether to upgrade or add YouTube Audio Library tracks manually).

### Postconditions
- All **15** `explainer` SFX clips and **8** `explainer` `90s` beds (or cleanly documented subset if `/v1/music` lacks permission) exist on disk with valid `.json` receipts, passing broadband + mid-band acoustic checks.
- Standard `explainer` runs hit the local library at **`$0.00` SFX/music cost** with deterministic variant rotation and **3 distinct tracks per mood** (`calm`, `mysterious`, `tense`, `inspirational`).

### Failure Modes & Handling
- **HTTP 401/403 on `/v1/music` or `/v1/sound-generation`:** Fail immediately without retrying (`NonTransientStageError`); preserve every already-completed asset receipt on disk.
- **HTTP 429 / 5xx transient:** Bounded exponential backoff (`<= 2` retries), resuming cleanly via existing `.json` receipts on restart.
- **Generated SFX fails `200 Hz–5 kHz` audibility gate:** Append `"bright crisp mid-high presence, zero sub-bass rumble"` once (`max-retries: 1`); if attempt 2 still fails, mark `status: "needs_human_audition"` in the report instead of looping endlessly.
- **Accidental Kids fetch while moratorium is active:** CLI refuses `--category kids-explainer` without `--allow-deferred`.

---

## Implementation

### R0. Inspect First (Record Confirmed / Discrepancy / Unknown in Report)
1. `studio/src/audio-bed/{types,manifest,sfx-manifest,client,index}.ts`
2. `studio/src/media/elevenlabs-client.ts` (reuse API key resolution & HTTP error mapping; verify `/v1/music` payload against live docs/response before batching).
3. `studio/src/agents/audio-director/index.ts` (SFX selection & mix gain hierarchy).
4. `.gitignore` (`!**/data/audio-beds/` carve-out convention).

### Files to Create
- `studio/scripts/build-audio-library.ts` — Idempotent, dry-runnable, acoustic-gated fetcher + normalizer CLI.
- `studio/src/audio-bed/sfx-library.ts` — Preset-scoped SFX manifest loader & deterministic selector (`pickSfxFromLibrary`).
- `studio/src/audio-bed/sfx-library.test.ts` — Unit tests for preset lookup, fallback, prompt hygiene (no muffled words / channel literals), and receipt idempotency.
- `studio/data/sfx-library/explainer/` — 15 normalized `.mp3` + `.json` receipts.
- `studio/data/audio-beds/explainer/` — 8 normalized `90s` `.mp3` + `.json` receipts.
- `docs/execution/path-b/reports/phase3-task3.md` — Full asset table (file paths, durations, LUFS, mid-band dB, credit cost, audition checklist).

### Files to Modify
- `.gitignore` — Add `!**/data/sfx-library/`.
- `studio/src/audio-bed/types.ts` — Add optional `presetKeys?: readonly string[]`.
- `studio/src/audio-bed/manifest.ts` & `client.ts` — Register `explainer` beds with `presetKeys: ['explainer']` and add preset-aware selection with backward-compatible fallback.
- `studio/src/agents/audio-director/index.ts` — Check `pickSfxFromLibrary` before live `generateSfx`, and pass `presetKey` to `pickDistinctChapterTracks`.

---

### Pack A — ACTIVE (`--category explainer`, Execute Now)

All prompts avoid muffled adjectives (`"subtle"`, `"low"`, `"restrained"`, `"understated"`) and specify crisp, dry, phone-audible physics. **Total SFX duration = `12.8s` (`~512 credits` @ `40 credits/sec`).**

#### A1. `explainer` SFX Manifest (`15` Clips · `POST /v1/sound-generation` · `highpass=120` → `-16 LUFS`)

| ID | Kind / Tags | `duration_seconds` | `prompt_influence` | Exact Prompt |
|---|---|---:|---:|---|
| `exp-chapter-chime-01` | `chapter-slate` | `0.8` | `0.65` | `Clean warm wooden marimba chime single note with crisp airy harmonic decay, bright mid-range presence, dry studio recording, documentary chapter transition cue, no sub-bass rumble` |
| `exp-chapter-chime-02` | `chapter-slate` | `0.8` | `0.65` | `Crisp soft glass-bell harmonic ding with smooth short decay, warm mid-high clarity, dry close-mic studio recording, modern documentary section marker, no harsh metallic ring` |
| `exp-reveal-riser-01` | `reveal-swell` | `1.3` | `0.65` | `Clean bowed-glass and airy brushed-cymbal riser swell building smoothly into crisp shimmer, 400Hz to 4kHz mid-high presence, dry documentary reveal cue, no sub-bass drone` |
| `exp-reveal-riser-02` | `reveal-swell` | `1.4` | `0.65` | `Warm ascending harmonic synth-pad and soft airy whoosh swell, clear mid-range tone peaking cleanly at the end, documentary reveal transition, dry studio mix, no deep bass rumble` |
| `exp-card-tick-01` | `card-tick` | `0.5` | `0.70` | `Crisp dry mechanical drafting pencil tap and soft fine paper flick, clean high-frequency editorial UI click, close-mic studio recording, no reverb` |
| `exp-card-tick-02` | `card-tick` | `0.5` | `0.70` | `Clean tactile analog toggle click on wood desk, crisp mid-high transient, minimalist infographic card pop sound, dry close-mic recording` |
| `exp-map-ping-01` | `map-ping`, `card-tick` | `0.6` | `0.65` | `Clean crystalline radar map pin ping, focused mid-high tonal blip with tidy short tail, dry documentary cartography cue, no harsh beep` |
| `exp-chart-pop-01` | `chart-pop`, `card-tick` | `0.5` | `0.65` | `Clean crisp hollow wood-block pop for animated data bar appearance, bright friendly mid-range transient, dry close-mic UI Foley` |
| `exp-paper-slide-01` | `paper-slide`, `ambient-transition` | `0.7` | `0.65` | `Crisp architectural blueprint sheet sliding swiftly across smooth drafting table, clean dry mid-high paper texture, close-mic studio Foley` |
| `exp-air-whoosh-01` | `air-whoosh`, `ambient-transition` | `0.8` | `0.65` | `Clean smooth band-passed air wipe transition whoosh, crisp mid-frequency breeze sweeping left to right, modern explainer motion cue, no heavy bass boom` |
| `exp-earth-settle-01` | `mechanism`, `earth`, `stone`, `soil`, `ground` | `1.1` | `0.60` | `Clear close-mic shifting dry gravel, sand grains, and muted stone settling shift with crisp mid-frequency grit texture, realistic documentary geology Foley` |
| `exp-water-flow-01` | `mechanism`, `water`, `drain`, `tunnel`, `flow` | `1.2` | `0.60` | `Clean close-mic rushing pressurized water surge through a smooth concrete pipe, bright mid-range splash texture, dry documentary engineering Foley` |
| `exp-water-drip-01` | `mechanism`, `water`, `aquifer`, `pore`, `leak` | `0.7` | `0.65` | `Crisp single resonant water drop and compact bubble pop inside hollow stone cavity, clear mid-high detail, dry close-mic Foley` |
| `exp-mechanical-latch-01` | `mechanism`, `valve`, `gate`, `steel`, `machine` | `0.7` | `0.65` | `Crisp solid steel mechanical valve click and precise damped latch engage, clean industrial Foley with mid-range body, dry close-mic recording` |
| `exp-electric-pulse-01` | `mechanism`, `power`, `grid`, `circuit`, `cable` | `1.2` | `0.60` | `Clean brief electrical relay click followed by tidy rising mid-frequency power-on hum, crisp technology explainer sound cue, no harsh static` |

#### A2. `explainer` Music Beds (`8` New `90s` Tracks · `POST /v1/music` · `force_instrumental: true` · `music_length_ms: 90000`)

*(Supplements existing `calm-1`, `mysterious-1`, `tense-1`, `inspirational-1` YT Audio Library beds → **`3` distinct tracks/mood**! Keep `upbeat-1` as-is unless explicitly requested.)*

| ID | `moodTag` | `presetKeys` | Exact Prompt (`force_instrumental: true`, `music_length_ms: 90000`) |
|---|---|---|---|
| `exp-calm-02` | `calm` | `['explainer']` | `Minimalist modern science documentary underscore, steady soft felt-piano ostinato and gentle warm muted pluck pulse, 88 BPM, seamless loopable bed, spacious uncluttered arrangement leaving vocal frequencies open, no vocals, no lead melody, clean ending` |
| `exp-calm-03` | `calm` | `['explainer']` | `Clean analytical engineering explainer background track, light marimba arpeggio with subtle brushed shaker rhythm and soft warm synth pad, 94 BPM, seamless loopable groove, sparse mid-range for clear voiceover, no vocals, no sudden drops` |
| `exp-mysterious-02` | `mysterious` | `['explainer']` | `Curious investigative documentary underscore, soft pizzicato strings and restrained glass-harp harmonics over gentle warm bass pulse, 84 BPM, intriguing wonder without horror, uncluttered vocal pocket, seamless loop, no vocals` |
| `exp-mysterious-03` | `mysterious` | `['explainer']` | `Modern mystery-mechanism explainer background music, delicate muted kalimba motif with soft analog arpeggio pulse, 90 BPM, inquisitive and poised tone, leaves speech frequencies completely clear, seamless loopable bed, no vocals` |
| `exp-tense-02` | `tense` | `['explainer']` | `Controlled engineering-crisis documentary underscore, crisp muted woodblock clock-tick pulse and tight staccato low-mid synth bass, 102 BPM, focused urgency without cinematic brass or trailer drums, voiceover-friendly sparse mix, seamless loop, no vocals` |
| `exp-tense-03` | `tense` | `['explainer']` | `Measured structural-failure tension bed, soft rhythmic string tremolo pulses and steady subtle percussion tick, 96 BPM, suspenseful analytical mood, uncluttered mid-range leaving narration intelligible, seamless loop, no vocals` |
| `exp-inspirational-02` | `inspirational` | `['explainer']` | `Uplifting problem-solved documentary underscore, warm acoustic guitar harmonics, soft marimba chords, and gentle forward percussion pulse, 98 BPM, hopeful grounded engineering triumph, never cheesy or overly loud, voiceover-safe mid-range, seamless loop, no vocals` |
| `exp-inspirational-03` | `inspirational` | `['explainer']` | `Clean optimistic systems-thinking explainer music bed, bright soft electric piano progressions with airy warm pad and steady light shaker beat, 100 BPM, sense of clarity and resolution, uncluttered for narration, seamless loop, no vocals` |

---

### Pack B — DEFERRED (`--category kids-explainer`, **DO NOT EXECUTE UNTIL POST-`P4-T1` MORATORIUM LIFT**)

> [!CAUTION]
> **MORATORIUM LOCK:** Per `AGENTS.md` and `docs/NORTH_STAR.md`, this pack is **pre-authored specification only**. `build-audio-library.ts` MUST reject `--category kids-explainer` unless `--allow-deferred` is explicitly passed after the founder lifts the moratorium for Kids content post-`P4-T1`.

#### B1. `kids-explainer` SFX Manifest (`12` Clips · Explicit `duration_seconds` · Warm, Playful, Zero Scary Audio)

| ID | Kind / Tags | `duration_seconds` | `prompt_influence` | Exact Prompt |
|---|---|---:|---:|---|
| `kids-chapter-chime-01` | `chapter-slate` | `0.8` | `0.65` | `Cheerful warm wooden xylophone ascending two-note chime, bright clean playful kids-show section transition, dry close-mic studio recording` |
| `kids-chapter-chime-02` | `chapter-slate` | `0.8` | `0.65` | `Gentle bright glockenspiel arpeggio sparkle, friendly curious kids educational video marker, clean dry mix, no harsh treble` |
| `kids-reveal-riser-01` | `reveal-swell` | `1.1` | `0.65` | `Playful upward soft slide-whistle and sparkling kalimba shimmer, lighthearted aha-moment discovery sound for kids explainer, clean dry studio audio` |
| `kids-card-tick-01` | `card-tick`, `pop` | `0.45` | `0.70` | `Cheerful crisp hollow mouth-pop bubble UI sound, friendly kids animation card entrance, clean dry close-mic recording` |
| `kids-sparkle-01` | `sparkle`, `magic` | `0.8` | `0.65` | `Warm delicate magical fairy chime twinkle on celesta, joyful kids science discovery accent, crisp airy mid-high presence, dry mix` |
| `kids-boing-01` | `boing`, `motion` | `0.6` | `0.65` | `Friendly soft rubbery spring boing, gentle comedic kids animation bounce without harshness, clean dry close-mic Foley` |
| `kids-page-turn-01` | `paper-slide`, `page-turn` | `0.6` | `0.65` | `Crisp friendly storybook hardcover page turning smoothly, warm close-mic studio Foley for kids visual storytelling` |
| `kids-magic-whoosh-01` | `air-whoosh` | `0.7` | `0.65` | `Light playful swish whoosh with tiny soft bell shimmer tail, friendly kids transition sound, bright mid-band clarity` |
| `kids-question-ding-01` | `question`, `clue` | `0.6` | `0.65` | `Friendly bouncy marimba double-tap question cue, curious kids quiz prompt tone, crisp dry studio recording` |
| `kids-happy-tada-01` | `synthesis`, `payoff` | `1.0` | `0.65` | `Short cheerful acoustic ukulele chord strum and bright glockenspiel sparkle, gentle celebratory kids explainer wrap-up cue, dry mix` |
| `kids-splash-01` | `mechanism`, `water`, `nature` | `0.9` | `0.60` | `Bright playful shallow water splash and happy bubbling plop, friendly kids nature explainer Foley, close-mic dry audio` |
| `kids-nature-rustle-01` | `mechanism`, `forest`, `animal` | `0.9` | `0.60` | `Crisp gentle leafy bush rustle with light cheerful twig snap, friendly kids outdoor discovery Foley, dry close-mic recording` |

#### B2. `kids-explainer` Music Beds (`8` Tracks · `90s` · `force_instrumental: true` · Warm, Playful, Non-Scary)

| ID | `moodTag` | `presetKeys` | Exact Prompt (`force_instrumental: true`, `music_length_ms: 90000`) |
|---|---|---|---|
| `kids-upbeat-01` | `upbeat` | `['kids-explainer']` | `Cheerful bright kids science explainer background music, bouncy acoustic ukulele, playful marimba, light hand-claps and shaker rhythm, 112 BPM, warm happy educational tone, uncluttered vocal pocket for kids narrator, seamless loop, no vocals` |
| `kids-upbeat-02` | `upbeat` | `['kids-explainer']` | `Sunny curious children's discovery underscore, light pizzicato strings, warm wooden xylophone melody, soft tambourine groove, 108 BPM, lively yet gentle for clear voiceover, seamless loop, no vocals` |
| `kids-calm-01` | `calm` | `['kids-explainer']` | `Gentle cozy children's storybook background bed, warm soft acoustic guitar fingerpicking and delicate music-box chime accents, 82 BPM, safe soothing bedtime-explainer tone, sparse mid-range for clear voiceover, seamless loop, no vocals` |
| `kids-calm-02` | `calm` | `['kids-explainer']` | `Warm curious quiet-time kids learning music, soft felt piano and gentle harp plucks, 86 BPM, friendly calm wonder, completely clear for narrator speech, seamless loop, no vocals` |
| `kids-mysterious-01` | `mysterious` | `['kids-explainer']` | `Playful curious tiptoe mystery music for kids explainer, bouncy pizzicato bass, soft bassoon-like woodwind plucks, delicate glockenspiel sparks, 96 BPM, whimsical detective wonder and NEVER scary, voiceover-safe mix, seamless loop, no vocals` |
| `kids-mysterious-02` | `mysterious` | `['kids-explainer']` | `Lighthearted children's puzzle-solving underscore, cheerful plucked kalimba and gentle sneaking shaker pulse, 92 BPM, curious adventure mood with zero dark horror tones, seamless loop, no vocals` |
| `kids-inspirational-01` | `inspirational` | `['kids-explainer']` | `Joyful uplifting kids discovery wrap-up music, warm glockenspiel chimes, friendly acoustic guitar strums, soft uplifting strings and gentle shaker, 104 BPM, encouraging wonder and pride, voiceover-friendly mix, seamless loop, no vocals` |
| `kids-inspirational-02` | `inspirational` | `['kids-explainer']` | `Bright hopeful children's science finale bed, warm toy-piano chords, light acoustic bass, joyful gentle clapping beat, 106 BPM, warm smile tone leaving narrator clear, seamless loop, no vocals` |

---

### Non-Goals
- Do **not** generate any `kids-explainer` assets during Phase 3.
- Do **not** call ElevenLabs Music per video at runtime — music stays strictly curated & local (`$0.00`/video).
- Do **not** edit `STATUS.md`, `docs/NORTH_STAR.md`, or `state-machine.ts`.

---

## Testing

### Test Commands
```bash
cd studio
npx tsx scripts/build-audio-library.ts --category explainer --dry-run
npx tsx scripts/build-audio-library.ts --category explainer
npx tsx scripts/build-audio-library.ts --category explainer   # Must report 0 API calls (100% cache/receipt skip!)
npm run typecheck
npm run lint
npm run build
npx vitest run src/audio-bed/ src/agents/audio-director/
```

### Expected Results
1. `--dry-run` prints exact asset list, explicit durations, and estimated credit spend with `0` HTTP calls.
2. Live run fetches all `15` `explainer` SFX + `8` `90s` beds (or cleanly halts music if plan lacks `/v1/music` permission, preserving all `15` SFX receipts!), validates broadband + `200 Hz–5 kHz` phone-audibility gates, and reports exact credit/cost receipt summary.
3. Immediate second run skips 100% of completed assets (`0` HTTP requests — proves zero waste).
4. `--category kids-explainer` without `--allow-deferred` exits non-zero immediately with a moratorium guard message.
5. `sfx-library.test.ts` + `audio-bed/client.test.ts` + `audio-director.test.ts` all pass (`0` muffled adjectives, `0` channel literals, deterministic rotation & fallback verified).

---

## Additional Info

### Deliverables
- `studio/scripts/build-audio-library.ts` + `studio/src/audio-bed/sfx-library.ts` + `explainer` curated `.mp3`/`.json` packs.
- `docs/execution/path-b/reports/phase3-task3.md` containing a clickable **Audition Sheet** (every file path, prompt, duration, broadband LUFS, `200 Hz–5 kHz` mean dB, credit cost) so the founder can spot-audition once and lock the channel's sonic palette permanently.

### Links & References
- [`docs/decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md`](../../../decisions/ADR_002_SELECTIVE_VIDEO_GEN_AND_PRODUCTION_BIBLE.md) (§5)
- [`docs/execution/path-b/tasks/phase2-task3-voice-audio-direction-and-stt-migration.md`](./phase2-task3-voice-audio-direction-and-stt-migration.md)
- [`docs/execution/path-b/tasks/phase3-task2-surgical-repair-and-channel-memory.md`](./phase3-task2-surgical-repair-and-channel-memory.md)
