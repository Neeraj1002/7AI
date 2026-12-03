# `<CHANNEL_NAME>` — Channel Bible & Run Config

> **Portable Cartridge:** Any new chat window (Antigravity, Claude, ChatGPT, Gemini) can manage this channel by reading this file alongside `.agents/skills/youtube-channel-manager/SKILL.md`.

## 1. Channel Snapshot
- **Channel Name:** `<CHANNEL_NAME>`
- **YouTube Handle:** `@<handle>`
- **Niche & Promise:** `<1-sentence niche & viewer promise>`
- **Status / Phase:** `Private Calibration (0/3 clean runs)` <!-- Update to `Live Public` after Launch Gate passes -->
- **Identity Tuple:** `<voice> | <preset> | <short visual style tag> | <Long day / cadence>`
- **AI Thumbnails & Title Concepts:** `OFF (generateThumbnails: false)` — *Manager delivers custom high-CTR Title + Thumbnail spec per brief*
- **Budget Plan:** `$<X>/week` | Long `maxCostUsd`: `$<Y>`

---

## 2. Phone Setup Card (7AI Mobile/Web App)

### A. Tap Settings (Pickers & Toggles)
- **Default visibility:** `Private` *(switch to `Public` only after 3/3 clean Private calibration runs)*
- **Approval gates:** `Gate 1 = ON`, `Gate 2 = ON`
- **Direction preset:** `<history | story-first | explainer | neutral | puzzle-reveal>`
- **Offered formats:** `<e.g. chaptered-explainer, countdown, worse-than-you-thought, myth-vs-fact>`
- **Fact policy (Shorts):** `<brief-only | brief-plus-common>` *(Long always forces `brief-only`)*
- **Default visuals:** `<hybrid (AI + Motion) | ai-stills | stock-footage>`
- **Seconds per still:** `<e.g. 2.5 or leave blank for auto>`
- **Default voice:** `<voice key>`
- **Default music mood:** `<upbeat | calm | mysterious | inspirational | tense | none>`
- **AI thumbnails & title concepts (`generateThumbnails`):** `No`
- **Editor credit:** `<Yes | No>`
- **Made for kids:** `No`
- **Category ID:** `<e.g. 27>`
- **Default language:** `en`

### B. 1-Tap Copy Blocks

**Direction Note** *(max 300 chars)*
```text
<Direction note>
```

**Script Guide** *(no numeric lengths, no verbatim preset sentences, no ambiguous "no text")*
```text
<Script guide>
```

**Story Tests — Reader Persona**
```text
<Cold-reader persona, e.g. Curious generalist scrolling at night with zero background in this topic>
```

**Banned Openers**
```text
<Comma or line-separated banned openers>
```

**Banned Endings**
```text
<Comma or line-separated banned endings>
```

**Visual Style Prompt**
```text
<Visual style prompt>
```

**Visual Negative Prompt** *(always specify `"no text in generated images"` or `"no on-screen text"`)*
```text
no text in generated images, <other visual exclusions>
```

**Title Guidance**
```text
<Title guidance>
```

**Description Template** *(supports `{summary}`, `{sources}`, `{editor}`, `{hashtags}`)*
```text
{summary}

Sources:
{sources}

Produced with 7AI • Edited by {editor}
{hashtags}
```

**Hashtags Base**
```text
<space or comma-separated base hashtags>
```

---

## 3. YouTube Studio Setup & Post-Publish Checklist
- [ ] Channel phone-verified in YouTube Studio *(required so custom thumbnails never return `403`)*
- [ ] Approving 7AI user has a real `User.name` set *(no blank or `@` email, or `{editor}` falls back to `the team`)*
- [ ] Weekly OAuth Testing Mode reconnect reminder set (every 7 days)
- [ ] Playlists created: `<Playlist Name -> playlistId>`
- [ ] **Per-Upload Manual Handoff:** Upload custom high-CTR thumbnail -> Pin first comment -> Link Short's **Related Video** to companion Long -> Add End Screens / Test & Compare

---

## 4. Standing Rules (Truth Layers & Sensitivity)
- **Truth Layers:** Layer A (primary cited facts) -> Layer B (plain contextual bridges) -> Layer C (explicit hedge words when uncertain).
- **Max Sensitivity Level:** `<Level 1 (Green) | Level 2 (Amber)>` — zero Level 4 topics (no graphic violence, gossip, medical/financial directives, copyrighted clip reliance).
- **Custom Packaging Rule:** Every brief includes 2–3 researched high-CTR title options + a custom thumbnail design brief (0–4 complementary words, 1–2 focal subjects, high contrast).

---

## 5. Weekly Cadence & Format Rotation
- **Cadence:** `<e.g. 1 Long (8–10m) + 1–2 repurposed Shorts + 2–3 native Shorts>`
- **Rotation Rule:** Never publish consecutive videos with identical `formatKey` + opening visual motif.

---

## 6. Topic Dedup, Custom Packaging & Experiment Log
*(Keep 1 line per video. If this exceeds ~50–75 rows, archive older rows to `<CHANNEL>_LOG_ARCHIVE.md` and keep the latest 20–30 rows here.)*

| Date | Ep | Topic | Format | Title / Thumbnail Angle | Opening Motif | Status | CTR / Retention / Notes |
|---|---|---|---|---|---|---|---|
| YYYY-MM-DD | T1 | `<Example topic>` | `<format>` | `<Title + thumb concept>` | `<Visual motif>` | `Private` | `<Gate 1/2 notes or YouTube metrics>` |

---

## 7. Raw `ChannelProfileData` JSON (Backup / API Reference)
```json
{
  "offeredFormatKeys": [],
  "direction": {
    "preset": "explainer",
    "note": ""
  },
  "script": {
    "guide": "",
    "bannedOpeners": [],
    "bannedEndings": [],
    "factPolicy": "brief-plus-common"
  },
  "visual": {
    "defaultSource": "hybrid",
    "stylePrompt": "",
    "negativePrompt": "no text in generated images"
  },
  "audio": {
    "defaultVoice": "alloy",
    "defaultMoodTag": "calm"
  },
  "packaging": {
    "generateThumbnails": false,
    "titleGuidance": "",
    "descriptionTemplate": "{summary}\n\nSources:\n{sources}\n\n{hashtags}",
    "hashtagsBase": [],
    "editorCredit": true,
    "selfDeclaredMadeForKids": false,
    "categoryId": "27",
    "defaultLanguage": "en"
  },
  "storyTests": {
    "readerPersona": ""
  }
}
```
