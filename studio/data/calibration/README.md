# Multimodal Critic Calibration Dataset (`P3-T1`)

Local calibration clips and `manifest.json` live in this directory (`studio/data/calibration/`) and remain **gitignored** so large `.mp4` files are never committed to Git.

## Expected Directory Layout

```text
studio/data/calibration/
├── README.md                  # Tracked in Git
├── manifest.json              # Local calibration manifest (gitignored)
├── failed/                    # N8: 5–10 historical failed 7AI MP4 cuts
│   ├── cut-01.mp4
│   └── ...
└── reference/                 # N7: 3 human reference Explainer MP4s
    ├── ref-01.mp4
    └── ...
```

## `manifest.json` Schema (`version: 1`)

Each entry accepts either a local `mp4Path` or a public `youtubeUrl` (canonicalized to `https://www.youtube.com/watch?v=<id>`).

```json
{
  "version": 1,
  "entries": [
    {
      "id": "failed-01",
      "kind": "failed_cut",
      "mp4Path": "./failed/cut-01.mp4",
      "productionBiblePath": "../benchmarks/B1/2026-12-12_20-26-30/production-bible.json",
      "title": "Why Mexico City Is Sinking (Run 2)",
      "topic": "Subsidence mechanics and drainage reversal",
      "targetSeconds": 180,
      "expectedOverallPass": false,
      "expectedDefects": [
        {
          "timestampSec": 1.5,
          "toleranceSec": 4,
          "category": "hook_covered",
          "repairTarget": "card",
          "description": "Opaque title card covers opening 0-3s hook"
        }
      ]
    },
    {
      "id": "ref-01",
      "kind": "human_reference",
      "youtubeUrl": "https://www.youtube.com/watch?v=yd1JhZzoS6A",
      "title": "Human Reference Explainer 1",
      "topic": "Infrastructure engineering mechanism",
      "targetSeconds": 480,
      "expectedOverallPass": true,
      "expectedDefects": []
    }
  ]
}
```

## Running Calibration & Extracting `ReferenceBenchmarkProfile`

1. Ensure `GEMINI_API_KEY` (Paid tier) is set in `studio/.env.local`.
2. Dry run (zero API spend):
   ```bash
   cd studio
   npx tsx scripts/calibrate-critic.ts
   ```
3. Synthesize global `reference-benchmark-profile.json` from `human_reference` YouTube URLs:
   ```bash
   cd studio
   npx tsx scripts/calibrate-critic.ts --extract-profile --live --max-usd 3.00
   ```
4. Live Gemini calibration (default spend cap `$2.00`):
   ```bash
   cd studio
   npx tsx scripts/calibrate-critic.ts --live --max-usd 7.00 --out data/calibration/calibration-report.json
   ```
4. Exit bar: `>= 85%` clip + defect recall agreement on failed cuts AND `3/3` pass on human reference Explainers.
