# 7AI Operating Lock & Focus Moratorium

**Read `docs/NORTH_STAR.md` before proposing any architecture, prompt, feature, or content change.**

## 1. The One Active Objective
7AI is currently locked to **one** goal:
- **Prove genuinely watchable 8–10 minute English long-form video quality** (`chaptered-explainer`, `explainer` preset) on our single active **Infrastructure & Systems Explainer** testbed (`docs/NORTH_STAR.md`).

## 2. Strict Moratorium (Do NOT Build, Propose, or Expand)
Until the founder explicitly lifts this moratorium in `docs/NORTH_STAR.md`, agents MUST NOT:
- Create, edit, or run plans/briefs for frozen channels (`NIYT`, `COLD_OPEN`, `START_TO_SHELF`, `MARGIN_AND_MOTIVE`, `CURB_TO_CREEK`) or invent new channels/niches.
- Work on **Shorts**, **Hindi / localization**, new `direction` presets, or new formats.
- Add new `app/` UI screens, multi-tenant admin/billing features, or extra pipeline workflow stages unless a specific failure on one of the 3 benchmark videos directly requires it.
- Edit `docs/NORTH_STAR.md` benchmark topics, scorecard pass criteria, or moratorium status (only the founder owns those).

## 3. Engineering Discipline (Preventing Drift)
- **Creative choices belong in AI reasoning & visual direction**, never hardcoded modulo cycles, uniform word-count slicing, or brittle keyword regexes in TypeScript.
- **Prioritize content quality over workflow plumbing:** Every code or prompt change must map directly to a failing scorecard item on the 3 benchmark runs in `docs/NORTH_STAR.md`.
- **Keep `studio/` and `app/` self-contained:** See `app/AGENTS.md` when touching the Expo app.
