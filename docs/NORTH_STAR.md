# 7AI North Star — Single Active Long-Form Benchmark

**Status:** `MORATORIUM ACTIVE` · **Owner:** Founder (Neeraj)  
**Roadmap:** [`docs/ROADMAP_TASKS.md`](./ROADMAP_TASKS.md)  
**Rule:** Only the founder updates the Benchmark Briefs, Quality Scorecard, or Moratorium Status. Every agent session starts here and works strictly on resolving the top blocker for this single testbed.

---

## 1. The Locked Test Identity
- **Category:** English Visual / Infrastructure & Systems Explainer
- **Execution Mode (Path B):** Headless CLI benchmark loop first (bypassing `state-machine.ts` & `app/` gates). Prove quality at **3 minutes (`180s`)** first for 3–4× faster/cheaper iteration, then scale to **8–10 minutes (`600s`, `chaptered-explainer`, `16:9`)**.
- **Direction Preset:** `explainer`
- **Visual Strategy:** Commodity rendering (Remotion) + Asset Router mixing **selective generative video (Veo/Kling)** for physical mechanisms, editorial diagrams/cards (`map-route`, `stat-chart`, `split-compare`, `timeline`), and stylized stills.
- **Origin:** Combines the global megaproject demand of `docs/channel_bibles/INFRASTRUCTURE_ENGINEERING_CONTENT_PLAN.md` with the illustrated-diagram discipline of `docs/channel_bibles/CURB_TO_CREEK_CHANNEL_CONFIG.md`.

### Locked `ChannelProfileData` JSON
```json
{
  "offeredFormatKeys": ["chaptered-explainer"],
  "direction": {
    "preset": "explainer",
    "note": "Explain real physical systems, megaprojects, and engineering failures through concrete scale, mechanisms, and design trade-offs. Let the viewer trace how the system works and why it succeeds or fails."
  },
  "script": {
    "guide": "Write crisp, visual documentary journalism for curious non-specialists. Anchor claims to verified figures with explicit units and dates, separate documented design facts from disputed causes, and explain technical terms by what they physically do. Keep every chapter driven by cause and consequence rather than lists.",
    "bannedOpeners": [
      "In today's video",
      "Have you ever wondered",
      "Welcome back to",
      "Imagine a world",
      "Picture this",
      "Let's dive in"
    ],
    "bannedEndings": [
      "Like and subscribe",
      "Only time will tell",
      "Thanks for watching",
      "What do you think"
    ],
    "factPolicy": "brief-only"
  },
  "visual": {
    "defaultSource": "hybrid",
    "stylePrompt": "Architectural and engineering field-diagram illustrations on warm ivory and slate backgrounds. Clean side elevations, scale cues, and one bold accent trace for the active physical mechanism. Leave breathing room at edges for editorial cards and overlays.",
    "negativePrompt": "no text in generated images, agency seals, brand marks, logos, recognizable faces, sensational disaster gore, impossible physics"
  },
  "audio": {
    "defaultVoice": "cedar",
    "defaultMoodTag": "calm"
  },
  "packaging": {
    "generateThumbnails": false,
    "titleGuidance": "Lead with the physical paradox, scale, or failure mechanism in plain words. Withhold the core engineering answer so the click earns curiosity.",
    "descriptionTemplate": "{summary}\n\nSources\n{sources}\n\nIllustrations and synthetic narration explain the engineering case. Edited by {editor}.\n{hashtags}",
    "hashtagsBase": ["#Engineering", "#Infrastructure", "#HowItWorks"],
    "editorCredit": true,
    "selfDeclaredMadeForKids": false,
    "categoryId": "27",
    "defaultLanguage": "en"
  },
  "storyTests": {
    "readerPersona": "A curious generalist watching on a phone or laptop who wants to understand how a real physical system works or failed, and will drop off during vague filler or slideshow stretches."
  }
}
```

---

## 2. Fixed Benchmark Briefs (Never Swap Mid-Test)
Source from `docs/channel_bibles/INFRASTRUCTURE_ENGINEERING_CONTENT_PLAN.md` (with verified URLs supplied in each run):
1. **B1 (`L14`):** *Why Mexico City Is Sinking* — lake-bed geology, aquifer extraction, subsidence mechanics, drainage fix.
2. **B2 (`L3`):** *A Country Built Below the Sea* — Netherlands dikes, polders, 1953 flood trigger, barrier gates.
3. **B3 (`L2`):** *Why the French Failed at Panama* — sea-level vs lock design, landslides, malaria/yellow fever, US engineering shift.

*(Optional Day-1 zero-prep technical smoke test only: `T3` from `docs/channel_bibles/CURB_TO_CREEK_PRIVATE_TEST_BRIEFS.md`.)*

---

## 3. Binary Quality Scorecard (8–10 Min Watch Test)
Every benchmark run is graded `PASS` / `FAIL` by the founder watching the full rendered MP4:
1. **30-Second Hook:** Concrete paradox/scale establishes why to keep watching without cliché setup.
2. **Visual Storytelling (No Slideshow Fatigue):** Visuals actively illustrate the spoken mechanism; no long stretches of repetitive Ken Burns stills or mismatched B-roll.
3. **Pacing & Transitions:** Smooth visual/audio transitions across chapters; zero dead air, abrupt cuts, or uniform robotic rhythm.
4. **Audio & Voice Naturalness:** Natural cadence, clear emphasis on numbers/turns, balanced music/SFX dynamics across 10 minutes.
5. **Factual & Visual Integrity:** Zero hallucinated numbers, unreadable card overlaps, or visual artifacts.

---

## 4. Baseline & Active Blockers *(Founder-Updated Only)*
| Run | Brief | Hook | Visuals | Pacing | Audio | Integrity | Top Blocker Observed |
|---|---|---|---|---|---|---|---|
| `2026-12-11_08-33-32` (`180s`, `$0.98`, `23.3m`) | `B1` | `FAIL` | `FAIL` | `FAIL` | `PARTIAL` | `FAIL` | `00:00–00:12` stock query pollution (dragonfly field + startup chart); `7×` un-zoomed colliding `map-route` overlays; `6×` repeated dark `stat-chart` (`01:28` clipped `"Sinking rate vs."`); static Ken Burns stills + visual contradictions (`01:38` magma well, `01:58` downhill sewer); flat `163.7 WPM` voice; `7` `script_review` issues unfixed; `video_review` crashed at `-ss 166.67` (`frame8.jpg`). |
| `2026-12-12_20-26-30` (`180s`, `$0.81` combined: `$0.15` script + `$0.66` plan/Remotion) | `B1` | `PARTIAL` | `FAIL` | `PARTIAL` | `PARTIAL` | `FAIL` | `00:00–00:03` opaque title card covers hook; `00:49–00:52` live-action lime stock clip breaks diagram style; `00:32` & `01:20–01:26` British Georgian rowhouses/column instead of Mexico City; `00:53–01:16` Tenochtitlan Aztec islands reappear in modern 20M-resident pumping scenes; `3×` duplicate `stat-chart` (`00:34` `meters` badge on `cm/yr` shown 45s before annual rate narration, `02:36` ends video on chart) & `3×` blank `map-route` cards; `02:05` sewer arrow points forward on "slope reverses"; `02:32` unexplained vertical blue line; `100%` static Ken Burns + flat `171 WPM` voice & static music loop; 5-frame `video_review` returned false `pass`. |
| — | `B2 / B3` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | Hold baseline until `B2-3`–`B3-1` resolve visual continuity, card deduplication, generative mechanism motion, dynamic audio, and native video+audio review, then scale passing `180s` loop to `600s` (`B4-1`). |

---

## 5. Exit Criteria to Lift the Moratorium
Unfreeze other channels, Shorts, and secondary features **only** when:
- **3/3** benchmark videos (`B1`, `B2`, `B3`) score **PASS** on all 5 scorecard criteria without manual script rewrites or manual shot-level fixes.
