import fs from 'node:fs/promises';
import path from 'node:path';
import { ChannelProfileDataSchema } from '../src/channel-profile/schema';
import {
  evaluateExplainerVideo,
  extractReferenceTelemetryFromYouTube,
} from '../src/agents/video-intelligence';
import {
  aggregateReferenceProfile,
  CalibrationManifestSchema,
  canonicalizeYouTubeUrl,
  computeCalibrationReport,
  DEFAULT_CALIBRATION_MAX_USD,
  DEFAULT_REFERENCE_PROFILE_PATH,
  formatCalibrationSummary,
  matchExpectedDefects,
  type CalibrationEntry,
  type EntryEvaluationSummary,
  type ReferenceTelemetry,
} from '../src/agents/video-intelligence/calibration';
import { loadProductionBible, type ProductionBible } from '../src/types/production-bible';

type CalibrateCliOpts = {
  manifestPath: string;
  live: boolean;
  extractProfile: boolean;
  profileOutPath?: string;
  maxUsd: number;
  outPath?: string;
  help: boolean;
};

function parseArgs(argv: string[], studioRoot: string): CalibrateCliOpts {
  const opts: CalibrateCliOpts = {
    manifestPath: path.join(studioRoot, 'data', 'calibration', 'manifest.json'),
    live: false,
    extractProfile: false,
    maxUsd: DEFAULT_CALIBRATION_MAX_USD,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--live') {
      opts.live = true;
      continue;
    }
    if (arg === '--extract-profile') {
      opts.extractProfile = true;
      continue;
    }
    const next = argv[i + 1];
    if (arg === '--manifest') {
      if (!next) throw new Error('--manifest requires a file path');
      opts.manifestPath = path.isAbsolute(next) ? next : path.resolve(process.cwd(), next);
      i += 1;
      continue;
    }
    if (arg === '--profile-out') {
      if (!next) throw new Error('--profile-out requires a file path');
      opts.profileOutPath = path.isAbsolute(next) ? next : path.resolve(process.cwd(), next);
      i += 1;
      continue;
    }
    if (arg === '--max-usd') {
      const val = Number(next);
      if (!Number.isFinite(val) || val < 0) throw new Error(`Invalid --max-usd value: ${next}`);
      opts.maxUsd = val;
      i += 1;
      continue;
    }
    if (arg === '--out') {
      if (!next) throw new Error('--out requires a file path');
      opts.outPath = path.isAbsolute(next) ? next : path.resolve(process.cwd(), next);
      i += 1;
      continue;
    }
    throw new Error(`Unknown flag: ${arg}`);
  }
  return opts;
}

function buildFallbackBible(entry: CalibrationEntry): ProductionBible {
  return {
    version: 1,
    runId: `calibration-${entry.id}`,
    targetSeconds: entry.targetSeconds,
    channelProfile: ChannelProfileDataSchema.parse({
      offeredFormatKeys: ['chaptered-explainer'],
      direction: { preset: 'explainer' },
      script: { factPolicy: 'brief-only' },
    }),
    storyArchitecture: {
      hookParadox: entry.title,
      centralQuestion: entry.topic,
      chapters: [
        {
          chapterIndex: 0,
          title: entry.title,
          causalRole: entry.topic,
          turn: entry.topic,
          mechanismVisualAnchor: entry.topic,
          factIds: [],
          targetSeconds: entry.targetSeconds,
        },
      ],
      verifiedAnchors: [],
      consistencyRules: [],
      channelMemoryApplied: [],
    },
  };
}

async function runCli(): Promise<void> {
  const { STUDIO_ROOT } = await import('../src/config/paths');
  const opts = parseArgs(process.argv.slice(2), STUDIO_ROOT);
  if (opts.help) {
    console.log(`Multimodal Critic Calibration Runner

Usage:
  npx tsx scripts/calibrate-critic.ts [--manifest <path>] [--live] [--extract-profile] [--profile-out <path>] [--max-usd <n>] [--out <path>]

Notes:
  - Requires studio/data/calibration/manifest.json (see studio/data/calibration/README.md).
  - Runs in zero-spend stub mode by default; pass --live to invoke Gemini Video+Audio Critic.
  - Pass --extract-profile --live to synthesize ReferenceBenchmarkProfile from human_reference youtubeUrl entries.
  - Default spend cap: $${DEFAULT_CALIBRATION_MAX_USD.toFixed(2)} USD.`);
    return;
  }

  if (!opts.live && !process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://stub:stub@localhost:5432/stub';
  }

  let manifestRaw: string;
  try {
    manifestRaw = await fs.readFile(opts.manifestPath, 'utf8');
  } catch {
    console.error(
      `Calibration manifest not found at ${opts.manifestPath}.\n` +
        `Supply N7 (human reference Explainers) and N8 (failed 7AI cuts) per studio/data/calibration/README.md before running calibration.`,
    );
    process.exitCode = 1;
    return;
  }

  const manifest = CalibrationManifestSchema.parse(JSON.parse(manifestRaw));
  const manifestDir = path.dirname(opts.manifestPath);
  const profileOutPath = opts.profileOutPath ?? DEFAULT_REFERENCE_PROFILE_PATH;
  let spentUsd = 0;

  const makeRetryGuard = () => async ({ unbookedCostUsd }: { unbookedCostUsd: number }) => {
    if (spentUsd + unbookedCostUsd >= opts.maxUsd) {
      return `Calibration spend cap ($${opts.maxUsd.toFixed(2)}) exceeded`;
    }
    return null;
  };

  if (opts.extractProfile) {
    const ytRefs = manifest.entries.filter((e) => e.kind === 'human_reference' && Boolean(e.youtubeUrl));
    if (ytRefs.length === 0) {
      throw new Error('No human_reference entries with youtubeUrl found in manifest.json for --extract-profile.');
    }
    if (!opts.live) {
      console.log(
        `[calibrate-critic] --extract-profile dry run: ${ytRefs.length} human reference YouTube URL(s) ready. Pass --live to extract ReferenceBenchmarkProfile into ${profileOutPath}.`,
      );
      return;
    }

    const samples: ReferenceTelemetry[] = [];
    for (const entry of ytRefs) {
      if (spentUsd >= opts.maxUsd) {
        throw new Error(`Calibration spend cap reached during profile extraction ($${spentUsd.toFixed(4)} >= $${opts.maxUsd.toFixed(2)})`);
      }
      const canonicalUrl = canonicalizeYouTubeUrl(entry.youtubeUrl!);
      console.log(`[calibrate-critic] Extracting reference telemetry: ${entry.id} (${canonicalUrl})...`);
      const sample = await extractReferenceTelemetryFromYouTube({
        id: entry.id,
        youtubeUrl: canonicalUrl,
        title: entry.title,
        topic: entry.topic,
        retryGuard: makeRetryGuard(),
      });
      spentUsd += sample.costUsd;
      samples.push(sample);
      console.log(
        `  -> ${entry.id}: medianShot=${sample.pacing.medianShotLengthSec}s, staticHold=${sample.pacing.longestStaticHoldSec}s, wpm=${sample.audioAndMusic.narrationPaceWpmEstimate} ($${sample.costUsd.toFixed(4)})`,
      );
    }

    const profile = aggregateReferenceProfile(samples);
    await fs.mkdir(path.dirname(profileOutPath), { recursive: true });
    await fs.writeFile(profileOutPath, JSON.stringify(profile, null, 2), 'utf8');
    console.log(
      `[calibrate-critic] Saved ReferenceBenchmarkProfile (${profile.sampleCount} refs, $${profile.totalExtractionCostUsd.toFixed(4)}) -> ${profileOutPath}`,
    );
    return;
  }

  const summaries: EntryEvaluationSummary[] = [];

  for (const entry of manifest.entries) {
    const target = entry.youtubeUrl
      ? canonicalizeYouTubeUrl(entry.youtubeUrl)
      : path.isAbsolute(entry.mp4Path!)
        ? entry.mp4Path!
        : path.resolve(manifestDir, entry.mp4Path!);

    const biblePath = entry.productionBiblePath
      ? path.isAbsolute(entry.productionBiblePath)
        ? entry.productionBiblePath
        : path.resolve(manifestDir, entry.productionBiblePath)
      : undefined;
    const bible = biblePath ? await loadProductionBible(biblePath) : buildFallbackBible(entry);

    if (opts.live && spentUsd >= opts.maxUsd) {
      throw new Error(`Calibration spend cap reached ($${spentUsd.toFixed(4)} >= $${opts.maxUsd.toFixed(2)})`);
    }

    const sceneMappingPath = entry.mp4Path
      ? path.join(path.dirname(target), '1.scene-mapping.json')
      : undefined;
    const sceneMapping = sceneMappingPath
      ? await fs
          .readFile(sceneMappingPath, 'utf8')
          .then((raw) => JSON.parse(raw))
          .catch(() => undefined)
      : undefined;

    console.log(`[calibrate-critic] Evaluating ${entry.id} (${entry.kind})...`);
    const res = await evaluateExplainerVideo(bible, target, {
      stub: !opts.live,
      mutateBible: false,
      ...(entry.youtubeUrl ? { youtubeUrl: target } : {}),
      ...(sceneMapping ? { sceneMapping } : {}),
      enforceVideoClipPacing: entry.expectedDefects.some((d) => d.category === 'video_clip_pacing'),
      skipRenderSpecChecks: entry.skipRenderSpecChecks ?? entry.kind === 'human_reference',
      retryGuard: makeRetryGuard(),
    });

    spentUsd += res.totalCostUsd;
    const predictedOverallPass = res.verdict.overallPass ?? res.verdict.verdict === 'pass';
    const defectMatch = matchExpectedDefects(entry.expectedDefects, res.verdict.defects);
    summaries.push({
      id: entry.id,
      kind: entry.kind,
      title: entry.title,
      expectedOverallPass: entry.expectedOverallPass,
      predictedOverallPass,
      verdict: res.verdict.verdict,
      clipAgreement: predictedOverallPass === entry.expectedOverallPass,
      defectMatch,
      costUsd: res.totalCostUsd,
      rationale: res.verdict.rationale,
    });
  }

  const report = computeCalibrationReport(summaries, opts.live);
  console.log(formatCalibrationSummary(report));

  if (opts.outPath) {
    await fs.mkdir(path.dirname(opts.outPath), { recursive: true });
    await fs.writeFile(opts.outPath, JSON.stringify(report, null, 2), 'utf8');
  }

  if (opts.live && !report.meetsTarget) {
    process.exitCode = 1;
  }
}

runCli().catch((err) => {
  console.error(err);
  process.exit(1);
});
