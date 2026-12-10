# 7AI Operating Lock & Focus Moratorium (Path B)

**Read `docs/NORTH_STAR.md` and `docs/ROADMAP_TASKS.md` before proposing any architecture, prompt, feature, or content change.**

## 1. The One Active Objective
7AI is locked to **one** R&D goal:
- **Prove genuinely watchable English Visual Explainer quality** (`explainer` preset) on our 3 fixed **Infrastructure & Systems** benchmarks (`B1`, `B2`, `B3`) via a **headless Intelligence-first loop**—starting at **3 minutes (`180s`)** for fast iteration, then scaling to **8–10 minutes (`600s`)** once `3/3` beat human explainers.

## 2. Strict Moratorium (Do NOT Build, Patch, or Expand)
Until the founder explicitly lifts this moratorium in `docs/NORTH_STAR.md`, agents MUST NOT:
- **Patch legacy plumbing:** Do NOT invest time fixing `studio/src/run-pipeline/state-machine.ts`, `app/` UI screens, `visual-repair.ts`, or custom FFmpeg/Canvas rendering (`map-render.ts`, `xfade.ts`, `pacing.ts`). Treat rendering (Remotion) and asset APIs as commodities.
- **Expand scope:** Do NOT create, edit, or run plans/briefs for frozen channels (`NIYT`, `COLD_OPEN`, `START_TO_SHELF`, `MARGIN_AND_MOTIVE`, `CURB_TO_CREEK`), **Shorts**, **Hindi / localization**, new presets, or multi-tenant/admin features.
- **Alter goalposts:** Do NOT edit `docs/NORTH_STAR.md` benchmark topics, scorecard pass criteria, or moratorium status (only the founder owns those).

## 3. Engineering Discipline (80% Intelligence Rule)
- **80% of engineering effort** goes to the **Creative Director (Story Architect + Visual Director) + Multimodal Video/Audio Critic + Channel Memory** loop.
- **Creative choices belong in AI reasoning**, never hardcoded modulo cycles, uniform word-count slicing, or brittle regexes in TypeScript.
- **Keep `studio/` and `app/` self-contained:** See `app/AGENTS.md` if ever explicitly asked to touch `app/`.
