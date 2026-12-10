> **[FROZEN — DO NOT RUN OR EDIT UNTIL `docs/NORTH_STAR.md` MORATORIUM LIFTS]**

# `Margin & Motive` — Channel Bible & Run Config

> **Portable Cartridge:** Any new chat window (Antigravity, Claude, ChatGPT, Gemini) can manage this channel by reading this file alongside `.agents/skills/youtube-channel-manager/SKILL.md`.

## 1. Channel Snapshot
- **Channel Name:** `Margin & Motive` *(working manager name: `Margin & Motive manager`)*
- **YouTube Handle:** `@marginandmotive-h9c`
- **Niche & Promise:** Corporate & financial forensics—unpacking the hidden incentives, pricing traps, and balance-sheet mechanics behind real business outcomes from public records.
- **Status / Phase:** `Private Calibration (0/3 clean runs)` <!-- Update to `Live Public` after Launch Gate passes -->
- **Identity Tuple:** `sage | explainer | editorial financial journalism (slate & brass) | Monday 18:30 IST Long + 2–3 repurposed Shorts`
- **AI Thumbnails & Title Concepts:** `OFF (generateThumbnails: false)` — *Manager delivers custom high-CTR Title + Thumbnail spec per brief*
- **Budget Plan:** `$20/week` | Long `maxCostUsd`: `$3.00`

---

## 2. Phone Setup Card (7AI Mobile/Web App)

### A. Tap Settings (Pickers & Toggles)
- **Default visibility:** `Private` *(switch to `Public` only after 3/3 clean Private calibration runs)*
- **Approval gates:** `Gate 1 = ON`, `Gate 2 = ON`
- **Direction preset:** `explainer`
- **Offered formats:** `chaptered-explainer`, `cost-vs-price`, `worse-than-you-thought`, `underdog-vs-giant`, `myth-vs-fact`
- **Fact policy (Shorts):** `brief-only` *(Long always forces `brief-only`)*
- **Default visuals:** `hybrid` *(AI + Motion)*
- **Seconds per still:** *(leave blank for auto)*
- **Default voice:** `sage`
- **Default music mood:** `tense`
- **AI thumbnails & title concepts (`generateThumbnails`):** `No`
- **Editor credit:** `Yes`
- **Made for kids:** `No`
- **Category ID:** `27`
- **Default language:** `en`

### B. 1-Tap Copy Blocks

**Direction Note** *(max 300 chars)*
```text
Trace every business outcome to its underlying incentive, contract term, or balance-sheet bottleneck. Ground claims in public filings and documented records, keep tone analytical rather than sensational, and never give investment or legal advice.
```

**Script Guide** *(no numeric lengths, no verbatim preset sentences, no ambiguous "no text")*
```text
Write in crisp third-person editorial journalism. Separate documented filings and figures from inferred business motives, and preserve exact hedge words whenever estimates or disputes exist. Never imply financial, legal, or investment advice, and never make unverified accusations against living individuals. Treat every corporate case as an incentive puzzle rather than a morality play, keeping pacing urgent and concrete.
```

**Story Tests — Reader Persona**
```text
Curious generalist scrolling on mobile with no specialist background, drawn to concrete stakes, clear incentives, and honest cause-and-effect.
```

**Banned Openers**
```text
In today's video
Have you ever wondered
Welcome back to
In the world of business
Picture this
Let's dive in
```

**Banned Endings**
```text
Thanks for watching
Don't forget to like and subscribe
What do you think? Let us know in the comments
Time will tell
And that's why
```

**Visual Style Prompt**
```text
Editorial financial documentary still, crisp architectural lighting, deep slate and warm brass color palette, tactile paper ledgers, boardrooms, retail floors, and industrial infrastructure in sharp focus, clean uncluttered composition with generous negative space for data overlays
```

**Visual Negative Prompt** *(always specify `"no text in generated images"` or `"no on-screen text"`)*
```text
no text in generated images, garbled numbers, fake stock tickers, distorted charts, neon cyberpunk clichés, cartoon clip art, brand logos, watermarks, gore
```

**Title Guidance**
```text
Front-load the financial anomaly, hidden cost, or structural contradiction in the first half of the title, staying concise for mobile feeds. Never use generic "The History of X" or "How X Works" phrasing, and ensure the opening minute pays off the curiosity gap honestly.
```

**Description Template** *(supports `{summary}`, `{sources}`, `{editor}`, `{hashtags}`)*
```text
{summary}

Sources:
{sources}

Visual reconstructions and data cards are illustrative; all facts rely on cited public records. Not financial or legal advice.
Produced with 7AI • Edited by {editor}
{hashtags}
```

**Hashtags Base**
```text
#BusinessForensics #Economics #CorporateHistory #FinanceExplained
```

---

## 3. YouTube Studio Setup & Post-Publish Checklist
- **Official Name / Handle:** `Margin & Motive` (`@marginandmotive-h9c`)
- **Avatar / Banner Brief:** Deep slate (`#0F172A`) + warm brass (`#D97706`) minimalist `M&M` geometric ledger monogram; clean banner reading *"Margin & Motive — Real Incentives. Public Records."*
- [ ] Channel phone-verified in YouTube Studio *(required so custom thumbnails never return `403`)*
- [ ] Approving 7AI user has a real `User.name` set *(no blank or `@` email, or `{editor}` falls back to `the team`)*
- [ ] Weekly OAuth Testing Mode reconnect reminder set (every 7 days)
- [ ] Playlists created: `Corporate Autopsies -> <playlistId>`, `60-Second Pricing & Incentive Traps -> <playlistId>`
- [ ] Synthetic-media awareness configured in Studio *(7AI sets `containsSyntheticMedia: true` automatically on `hybrid` runs)*
- [ ] **Per-Upload Manual Handoff:** Upload custom high-CTR thumbnail -> Pin first comment -> Link Short's **Related Video** to companion Long -> Add End Screens / Test & Compare

---

## 4. Standing Rules (Truth Layers & Sensitivity)
- **Truth Layers:** Layer A (primary cited filings, figures, verbatim quotes) -> Layer B (plain contextual bridges) -> Layer C (explicit hedge words `"reportedly"`, `"estimated"`, `"disputed"` when uncertain).
- **Max Sensitivity Level:** Level 1 (Green) & Level 2 (Amber) primary; Level 3 (living executives / active companies) strictly from verbatim SEC, court, or official public records with zero defamation or investment advice. Zero Level 4 topics (no graphic violence, gossip, medical/financial directives, copyrighted clip reliance).
- **Custom Packaging Rule:** Every brief includes 2–3 researched high-CTR title options (`<= 60` chars) + a custom thumbnail design brief (0–4 complementary words, 1–2 focal subjects, high contrast).

---

## 5. Weekly Cadence & Format Rotation
- **Cadence:** `1 Long (8–10m, Monday 18:30 IST) + 2–3 repurposed Shorts (Wed/Fri/Sun via repurposeToShorts) + 0–1 native Short`
- **Rotation Rule:** Never publish consecutive videos with identical `formatKey` + opening visual motif.

---

## 6. Topic Dedup, Custom Packaging & Experiment Log
*(Keep 1 line per video. If this exceeds ~50–75 rows, archive older rows to `MARGIN_AND_MOTIVE_LOG_ARCHIVE.md` and keep the latest 20–30 rows here.)*

| Date | Ep | Topic | Format | Title / Thumbnail Angle | Opening Motif | Status | CTR / Retention / Notes |
|---|---|---|---|---|---|---|---|
| 2026-12-03 | T1 | American Airlines AAirpass ($250K lifetime pass) | `cost-vs-price` | Why a $250,000 Plane Ticket Cost Airlines Millions / Frame-0 brass boarding pass | First-class cabin & ticket ledger | `Queued (Private)` | *Calibration 0/3* |
| 2026-12-03 | T2 | Kodak 1975 Digital Camera Prototype | `Freeform (45s)` | Why Kodak Walked Past Its Own Digital Camera in 1975 / Cassette rig vs film | 1975 lab bench cassette prototype | `Queued (Private)` | *Tests `quoteVoice` + Editorial Cards* |
| 2026-12-03 | T3 | WeWork 2019 Form S-1 Valuation & Lease Math | `chaptered-explainer` | The 2019 Document That Broke WeWork's $47B Valuation / `$47B ON PAPER` | Glass office vs red-marked S-1 | `Queued (Private)` | *Long calibration ($3.00 cap) + `repurposeToShorts`* |

---

## 7. Calibration Briefs (Private Test Queue)

### Brief T1 — Core Short (`cost-vs-price`)
- **Settings:** `Short` | `cost-vs-price` | Length: *(omit, runs at `40s`)* | `hybrid` | `sage` | `tense` | `Private` | Source: `https://en.wikipedia.org/wiki/AAirpass`
- **Titles:** `Why a $250,000 Plane Ticket Cost Airlines Millions` | `The Unlimited Flight Pass That Backfired on American` | `How 2 Flyers Cost American Airlines $1M+ Every Year`
```text
Topic: How American Airlines' $250,000 unlimited lifetime AAirpass (launched 1981) turned into a multi-million-dollar liability.
Facts: In 1981, American Airlines sold an unlimited lifetime first-class AAirpass for $250,000, plus $150,000 for a companion pass, selling a reported 66 lifetime passes before discontinuing unlimited sales. Price hikes to $600,000 in 1990 and $1.01 million in 1993 failed to stop losses. A 2007 internal audit estimated top flyers Steve Rothstein (10,000+ flights booked, roughly 2,500 of 3,000 tracked reservations canceled) and Jacques Vroom (38 million miles) were each costing the airline over $1 million annually before American revoked both passes in 2008.
Constraint: Use exact hedge words "reported", "estimated", and "roughly" for disputed or approximate totals.
Visuals: Use place-date-lower-third over-still for "Dallas-Fort Worth, 1981", and a stat-chart Editorial Card comparing the $250,000 pass price against the estimated $1M+ annual loss per top flyer. Keep AI stills clear of airline logos.
```

### Brief T2 — Quote + Visual Stress-Test Short (`Freeform 45s`)
- **Settings:** `Short` | `Freeform` | Length: `45s` | `hybrid` | `sage` | `tense` | `Private` | Source: `https://en.wikipedia.org/wiki/Steven_Sasson`
- **Titles:** `Why Kodak Walked Past Its Own Digital Camera in 1975` | `The 1975 Prototype That Threatened Kodak's Film Monopoly` | `"No One Wants Photos on TV": Kodak's $0 Mistake`
```text
Topic: Why Kodak invented the digital camera in 1975 yet failed to commercialize it—testing incentive lock-in and quote-voice switching.
Facts: In December 1975, Kodak engineer Steven Sasson built the first self-contained digital camera prototype, recording a 100-by-100 pixel black-and-white image onto a digital cassette tape for TV playback. When he demonstrated the device to Kodak executives, he later recalled they were “convinced that no one would ever want to look at their pictures on a television set.” Because Kodak's margins depended on film, chemicals, and paper prints, management treated filmless photography as irrelevant rather than a core product.
Constraint: Include the verbatim quote attributed to Steven Sasson with male pronouns ("he") so multi-voice quote switching triggers cleanly.
Visuals: Use place-date-lower-third over-still for "Rochester, New York — December 1975", a quote-highlight Editorial Card for Sasson's quote, and a split-compare card contrasting "Film & Chemical Margins" vs "Filmless Digital Sensor".
```

### Brief T3 — Long-Form Calibration (`chaptered-explainer`, `600s`)
- **Settings:** `Long` | `chaptered-explainer` | Length: `600s` | `hybrid` | `sage` | `tense` | Max spend: `$3.00` | `Private` | Source: `https://en.wikipedia.org/wiki/WeWork`
- **Titles:** `The 2019 Document That Broke WeWork's $47B Valuation` | `How WeWork's Lease Math Blew Up in One SEC Filing` | `Why $47 Billion Vanished the Day WeWork Filed Its S-1`
- **Thumbnails (`1280×720`):** Concept A (Glass skyscraper office vs red-marked paper S-1 sheet, text: `$47B ON PAPER`) | Concept B (Towering stack of commercial lease contracts balanced on one brass coin, text: `THE TRAP`)
```text
Topic: Forensic breakdown of how WeWork's August 2019 Form S-1 SEC filing exposed the structural mismatch between its $47 billion private valuation and its long-term lease obligations.
Facts: After a SoftBank-led funding round valued The We Company at $47 billion in January 2019, the company filed its Form S-1 registration statement in August 2019 ahead of a planned IPO. The S-1 disclosed $1.82 billion in 2018 revenue alongside a net loss of $1.93 billion, followed by $1.54 billion in revenue and over $900 million in net losses during the first half of 2019. Crucially, the filing showed roughly $47 billion in future long-term lease commitments paired with short-term member rentals, alongside related-party governance disclosures involving co-founder Adam Neumann. Public-market scrutiny forced WeWork to withdraw its S-1 on September 30, 2019, Neumann stepped down as CEO, and the company later filed for Chapter 11 bankruptcy in late 2023.
Constraint: Frame strictly as corporate balance-sheet mechanics and governance incentives from public filings; do not speculate on private motives or give investment advice. Leave chapter structure open for Story Tests angle selection.
Visuals: Use stat-chart cards for 2018 revenue ($1.82B) vs net loss ($1.93B), split-compare for "Long-Term Fixed Leases (~$47B)" vs "Short-Term Flexible Tenants", and a timeline card from Jan 2019 ($47B valuation) to Sep 30, 2019 (S-1 withdrawn) and late 2023 (Chapter 11).
```

---

## 8. Raw `ChannelProfileData` JSON (Backup / API Reference)
```json
{
  "offeredFormatKeys": [
    "chaptered-explainer",
    "cost-vs-price",
    "worse-than-you-thought",
    "underdog-vs-giant",
    "myth-vs-fact"
  ],
  "direction": {
    "preset": "explainer",
    "note": "Trace every business outcome to its underlying incentive, contract term, or balance-sheet bottleneck. Ground claims in public filings and documented records, keep tone analytical rather than sensational, and never give investment or legal advice."
  },
  "script": {
    "guide": "Write in crisp third-person editorial journalism. Separate documented filings and figures from inferred business motives, and preserve exact hedge words whenever estimates or disputes exist. Never imply financial, legal, or investment advice, and never make unverified accusations against living individuals. Treat every corporate case as an incentive puzzle rather than a morality play, keeping pacing urgent and concrete.",
    "bannedOpeners": [
      "In today's video",
      "Have you ever wondered",
      "Welcome back to",
      "In the world of business",
      "Picture this",
      "Let's dive in"
    ],
    "bannedEndings": [
      "Thanks for watching",
      "Don't forget to like and subscribe",
      "What do you think? Let us know in the comments",
      "Time will tell",
      "And that's why"
    ],
    "factPolicy": "brief-only"
  },
  "visual": {
    "defaultSource": "hybrid",
    "stylePrompt": "Editorial financial documentary still, crisp architectural lighting, deep slate and warm brass color palette, tactile paper ledgers, boardrooms, retail floors, and industrial infrastructure in sharp focus, clean uncluttered composition with generous negative space for data overlays",
    "negativePrompt": "no text in generated images, garbled numbers, fake stock tickers, distorted charts, neon cyberpunk clichés, cartoon clip art, brand logos, watermarks, gore"
  },
  "audio": {
    "defaultVoice": "sage",
    "defaultMoodTag": "tense"
  },
  "packaging": {
    "generateThumbnails": false,
    "titleGuidance": "Front-load the financial anomaly, hidden cost, or structural contradiction in the first half of the title, staying concise for mobile feeds. Never use generic \"The History of X\" or \"How X Works\" phrasing, and ensure the opening minute pays off the curiosity gap honestly.",
    "descriptionTemplate": "{summary}\n\nSources:\n{sources}\n\nVisual reconstructions and data cards are illustrative; all facts rely on cited public records. Not financial or legal advice.\nProduced with 7AI • Edited by {editor}\n{hashtags}",
    "hashtagsBase": [
      "#BusinessForensics",
      "#Economics",
      "#CorporateHistory",
      "#FinanceExplained"
    ],
    "editorCredit": true,
    "selfDeclaredMadeForKids": false,
    "categoryId": "27",
    "defaultLanguage": "en"
  },
  "storyTests": {
    "readerPersona": "Curious generalist scrolling on mobile with no specialist background, drawn to concrete stakes, clear incentives, and honest cause-and-effect."
  }
}
```
