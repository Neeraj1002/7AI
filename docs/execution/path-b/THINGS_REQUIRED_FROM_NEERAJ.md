# Things Required From Neeraj

**Rule:** Never paste passwords, OAuth client secrets, or API keys into chat, reports, or Git commits. Place credentials only in `studio/.env.local` (dev) and `/var/www/7AI/studio/.env` (preview VPS).

---

## 1. Mandatory — Needed Tomorrow (Unblocks Procurement & Phase 1–2)

| # | Item | Exact Action Required | Why Required | Needed By |
|---|---|---|---|---|
| **N1** | **Google AI Studio / Gemini API Paid Key** | 1. Go to `aistudio.google.com` → API Keys.<br>2. Link a Google Cloud Billing account and add **$15–$20 prepaid credit** (moves off Free Tier so prompts are not used for training and rate limits support video QA).<br>3. Add `GEMINI_API_KEY="..."` to `studio/.env.local`. | Enables Gemini Search Grounding (`P2-T1`), cross-provider LLM adapter (`P1-T2`), and Native Video+Audio MP4 Critic (`P3-T1`). | **Immediately (Tomorrow)** |
| **N2** | **fal.ai Developer Account & Credit** | 1. Sign up at `fal.ai` → Dashboard → Billing → add **$20 prepaid credit** (set auto-recharge OFF or low cap).<br>2. Create an API key and set `FAL_KEY="..."` in `studio/.env.local`. | Enables `ai-video` selective generative video via Kling 2.6/3.0 Pro & Veo 3.1 Fast (`P2-T2`). | **Immediately (Tomorrow)** |
| **N3** | **ElevenLabs Developer Subscription & Key** | 1. Sign up at `elevenlabs.io` → subscribe to **Creator ($22/mo)** *(or Starter $6/mo minimum)* — **not** Free tier (no commercial license).<br>2. Generate API key with TTS, SFX, and Speech-to-Text permissions; add `ELEVENLABS_API_KEY="..."` to `studio/.env.local`. | Enables expressive narration, SFX generation, and Scribe STT off retiring `whisper-1` (`P2-T3`). | **Immediately (Tomorrow)** |
| **N4** | **Confirm OpenAI & Anthropic API Balances** | Verify `platform.anthropic.com` and `platform.openai.com` org balances & spend limits have headroom (~$20+ each), since `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are already set in `studio/.env.local`. | Runs `P1-T1` baseline, `P2-T1`/`P2-T2` reasoning, and `gpt-image-2.5-flare` diagrams. | **Immediately (Tomorrow)** |
| **N5** | **Stock Video API Key (`PEXELS_API_KEY` or Pixabay)** | `PEXELS_API_KEY` is currently **absent** from `studio/.env.local`. Request/copy key from `pexels.com/api`; if Pexels key issuance is paused, create a free **Pixabay** API key instead (`PIXABAY_API_KEY`). | Supplies `$0` real-world establishing clips in `P2-T2` (`hybrid` Asset Router). | **Phase 2 (`P2-T2`)** |
| **N6** | **Confirm Preview DB Explainer Channel Config** | Local Postgres (`127.0.0.1:5432`) was unreachable during planning. If you already have an active Explainer channel in the `7aistudio.tech` preview Postgres DB whose `ChannelProfileVersion.data` differs from [`docs/NORTH_STAR.md`](../../NORTH_STAR.md), export its JSON so benchmark fixtures match it 100%. | Ensures all 4 phases match your real live Explainer channel rather than an assumed config. | **Before `P1-T1` Baseline** |
| **N7** | **Supply 3 Human Reference Explainer Videos** | Share 3 specific YouTube URLs (~3–10 min English Explainers, e.g., Practical Engineering, Real Engineering, GoDocs, Wendover) representing the exact quality bar 7AI must beat. | Used for side-by-side blind benchmarking (`P1-T1`) and calibrating the Multimodal Critic (`P3-T1`). | **Before `P1-T1` / `P3-T1`** |

---

## 2. Mandatory — Needed in Phase 1–3 Verification (Not Needed to Buy Tomorrow)

| # | Item | Exact Action Required | Why Required | Needed By |
|---|---|---|---|---|
| **N8** | **Collect 5–10 Historical Failed 7AI Renders** | Identify 5–10 past rendered `.mp4` files (from local `studio/data/` or R2) with timestamps noting real flaws (slideshow stretches, bad pacing, audio issues). | Calibrates the Multimodal Critic (`P3-T1`) so its pass/fail agrees with your taste at `>= 85%`. | **Phase 3 (`P3-T1`)** |
| **N9** | **Enable YouTube Analytics API + OAuth Scope (`G1`)** | In Google Cloud Console (project `714472645139` per `KNOWN_ISSUES_AND_BLOCKERS.md`), enable `YouTube Analytics API` and re-consent your channel OAuth token with `yt-analytics.readonly` scope. | Unlocks real `retentionCurve` data needed for `ChannelMemory` retention attribution (`P3-T2`). *(Also maintain weekly OAuth re-consent while Testing-mode 7-day expiry stands.)* | **Phase 3 (`P3-T2`)** |
| **N10** | **Approve `B1`–`B3` Benchmark Brief Sources** | Confirm/verify the exact source URLs for `B1` (*Mexico City Is Sinking*), `B2` (*Netherlands Dikes*), and `B3` (*Panama Canal French Failure*) in [`docs/NORTH_STAR.md`](../../NORTH_STAR.md). | Prevents garbage-in facts during baseline and blind tests. | **Phase 1 (`P1-T1`)** |
| **N11** | **Blind Watch Grading (`180s` & `600s`)** | Watch `B1`–`B3` outputs yourself (plus 2–3 fresh blind viewers) and record `PASS` / `FAIL` in `docs/NORTH_STAR.md` §4. | Serves as the un-gameable exit gate for Phase 3 (`180s`) and Phase 4 (`600s`). | **Phase 1 (`P1-T1`), Phase 3 Exit, Phase 4 (`P4-T1`)** |

---

## 3. Optional / Phase 2–4 Nice-to-Haves

| # | Item | Exact Action Required | Why Helpful | Needed By |
|---|---|---|---|---|
| **N12** | **Add 3–4 Longer Music Tracks (4+ Min/Mood)** | Download 3–4 monetisation-cleared `4+` minute tracks per mood (`calm`, `tense`, `mysterious`) from YouTube Studio Audio Library into `studio/data/audio-beds/`. | Eliminates 6–7× looping of the single `91s` `calm.mp3` track on 10-minute videos (`P2-T3` / `P4-T1`). | **Phase 2 (`P2-T3`) / Phase 4 (`P4-T1`)** |
| **N13** | **Choose Explainer Voice & Custom Voice Clone (Optional)** | Pick your favorite narration voice from ElevenLabs' catalog (or create a custom designed voice on the Creator tier) for your Explainer channel identity. | Differentiates 7AI from default stock OpenAI voices (`P2-T3`). | **Phase 2 (`P2-T3`)** |
| **N14** | **Verify YouTube Studio Custom Thumbnail Eligibility (`H1`)** | Check YouTube Studio → Settings → Channel → Feature eligibility → Intermediate/Advanced features on your test channel (`KNOWN_ISSUES_AND_BLOCKERS.md` §1 `H1`). | Resolves historical `403` errors when uploading custom thumbnails (`P4-T1` / `P4-T2`). | **Phase 4 (`P4-T1`)** |
| **N15** | **Approve Production VPS Deploys & Budget Ceilings** | Review `B1`–`B3` per-video cost ceilings (`~$2.50` / 3-min test, `~$5–$8` / 10-min video with selective video gen) and manually approve PR merges triggering `.github/workflows/deploy.yml` + VPS Remotion Chromium dependencies. | Protects `7aistudio.tech` production server and weekly spend limits. | **Phase 4** |

---

## 4. Environment Variable Contract (For Coding Agents — Do Not Hardcode)

All new services must register cleanly in `studio/src/config/env.ts` and `studio/.env.example`:
- `GEMINI_API_KEY` *(LLM secondary + Search Grounding + Multimodal MP4 Review)*
- `FAL_KEY` *(Generative Video: Kling / Veo 3.1)*
- `ELEVENLABS_API_KEY` *(Expressive TTS + SFX + Scribe STT)*
- `PIXABAY_API_KEY` *(optional stock fallback if `PEXELS_API_KEY` is empty)*
- `REMOTION_CONCURRENCY` *(optional integer tuning local/VPS Chromium render threads)*
