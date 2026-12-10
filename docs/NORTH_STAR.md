# 7AI North Star — Single Active Long-Form Benchmark

**Status:** `MORATORIUM ACTIVE` · **Owner:** Founder (Neeraj)  
**Roadmap:** [`docs/ROADMAP_TASKS.md`](./ROADMAP_TASKS.md)  
**Rule:** Only the founder updates the Benchmark Briefs, Quality Scorecard, or Moratorium Status. Every agent session starts here and works strictly on resolving the top blocker for this single testbed.

---

## 1. The Locked Test Identity
- **Category:** English Visual / Infrastructure & Systems Explainer
- **Format & Length:** `chaptered-explainer` (`600s` / 8–10 min, `16:9`)
- **Direction Preset:** `explainer`
- **Visual Strategy:** `hybrid` — editorial engineering/architectural diagrams on warm ivory & slate tones + `editorial-cards` (`map-route`, `stat-chart`, `split-compare`, `timeline`) + real motion/video for physical mechanisms where static frames fail.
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
| — | B1 / B2 / B3 | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | `NOT_RUN` | Run 1 baseline 10-min explainer first to record real timestamps. |

---

## 5. Exit Criteria to Lift the Moratorium
Unfreeze other channels, Shorts, and secondary features **only** when:
- **3/3** benchmark videos (`B1`, `B2`, `B3`) score **PASS** on all 5 scorecard criteria without manual script rewrites or manual shot-level fixes.
