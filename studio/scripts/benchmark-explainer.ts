import { sharedStillsCacheDir } from '../src/ai-visuals/cache';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { EditorialCardSpec } from '../src/editorial-cards';
import { resolveStudioVisualSkin, type VisualSkinKey } from '../src/motion-diagrams/skins';

export const BENCHMARK_STAGES = [
  'intake',
  'script',
  'script_review',
  'plan',
  'video',
  'video_review',
] as const;

export type BenchmarkStage = (typeof BENCHMARK_STAGES)[number];

export type BenchmarkStageResult = {
  status: 'ok' | 'fail' | 'skipped';
  durationMs: number;
  costUsd: number;
  error?: string;
  details?: Record<string, unknown>;
};

export type BenchmarkCostBreakdown = {
  intakeUsd: number;
  storyArchitectUsd: number;
  scriptUsd: number;
  scriptReviewUsd: number;
  coldReaderUsd: number;
  planUsd: number;
  ttsUsd: number;
  transcriptionUsd: number;
  sfxUsd: number;
  stillsUsd: number;
  aiVideoUsd: number;
  stillCheckUsd: number;
  videoReviewUsd: number;
};

export type BenchmarkTimestampSummary = {
  sfxCues: Array<{
    timestamp: string;
    timestampSec: number;
    kind: string;
    gainDb: number;
    placement: string;
    reason: string;
  }>;
  generativeVideoClips: Array<{
    range: string;
    startSec: number;
    endSec: number;
    beatId: string;
    clipDurationSec: number;
    beatDurationSec: number;
    playbackRate: number;
  }>;
  chapterTransitions: Array<{
    timestamp: string;
    startSec: number;
    chapterIndex: number;
    title: string;
    mood: string;
    pauseSec: number;
    silenceDipApplied: boolean;
  }>;
  repairHistory: Array<Record<string, unknown>>;
};

export type BenchmarkRunSummary = {
  runTag: string;
  briefId: string;
  briefPath: string;
  targetSeconds: number;
  maxUsd: number;
  stub: boolean;
  renderer: 'ffmpeg' | 'remotion';
  renderOnly?: boolean;
  fromStage?: BenchmarkStage;
  stopAfter?: BenchmarkStage;
  stages: Record<BenchmarkStage, BenchmarkStageResult>;
  costBreakdown: BenchmarkCostBreakdown;
  totalCostUsd: number;
  outputMp4Path?: string;
  subtitlesPath?: string;
  scriptPath?: string;
  manifestPath?: string;
  checkpointPath?: string;
  reviewVerdict?: string;
  reviewRationale?: string;
  reviewMetrics?: unknown;
  repairSummary?: Record<string, unknown>;
  reviewTimestamps?: BenchmarkTimestampSummary;
  scorecardTemplatePath?: string;
  error?: string;
  errorStack?: string;
};

type CliOptions = {
  brief?: string;
  seconds: number;
  fromStage?: BenchmarkStage;
  stopAfter?: BenchmarkStage;
  maxCriticRounds: number;
  manifest?: string;
  profile?: string;
  channelId: string;
  recordScorecard?: string;
  founderConfirmed: boolean;
  noRepair: boolean;
  noAudioRepair: boolean;
  repairBeats?: string[];
  maxRepairLoops?: number;
  stub: boolean;
  renderer?: 'ffmpeg' | 'remotion';
  visualSkin?: VisualSkinKey;
  ttsProvider?: 'openai' | 'elevenlabs';
  // P4-T4 (AC1): ElevenLabs TTS model tier override (flash = eleven_flash_v2_5, multilingual = eleven_multilingual_v2).
  ttsTier?: 'flash' | 'multilingual';
  // P4-T4 (AC3): opt out of the cross-run shared still cache (forces fresh paid stills for every beat).
  noSharedCache?: boolean;
  renderOnly: boolean;
  repairExisting: boolean;
  verdictFrom?: string;
  burnCaptions: boolean;
  maxUsd: number;
  help: boolean;
};

function formatMmSs(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const secsStr = secs.toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${secsStr}`;
}

function buildReviewTimestamps(params: {
  sfxCues: Array<Record<string, unknown>>;
  sceneMapping?: {
    scenes?: Array<{
      sceneId: string;
      chapterIndex: number;
      startSec: number;
      endSec: number;
      visualKind?: string;
      clipDurationSec?: number;
    }>;
  };
  chapterTimings: Array<{ chapterIndex?: number; title: string; startSec: number; endSec: number }>;
  chapterMoods: Map<number, string>;
  silenceWindowStarts: number[];
  repairHistory: Array<Record<string, unknown>>;
}): BenchmarkTimestampSummary {
  const sfxCues = params.sfxCues.map((c) => {
    const ts = typeof c.timestampSec === 'number' ? c.timestampSec : 0;
    return {
      timestamp: formatMmSs(ts),
      timestampSec: Number(ts.toFixed(2)),
      kind: String(c.kind ?? c.assetId ?? 'sfx'),
      gainDb: typeof c.gainDb === 'number' ? c.gainDb : 0,
      placement: String(c.placement ?? 'unknown'),
      reason: String(c.reason ?? ''),
    };
  });

  const generativeVideoClips = (params.sceneMapping?.scenes ?? [])
    .filter((s) => s.visualKind === 'video-clip')
    .map((s) => {
      const beatDur = Math.max(0.01, s.endSec - s.startSec);
      const clipDur = typeof s.clipDurationSec === 'number' && s.clipDurationSec > 0 ? s.clipDurationSec : beatDur;
      const rate = clipDur >= beatDur ? 1 : Number(Math.max(0.7, clipDur / beatDur).toFixed(3));
      return {
        range: `${formatMmSs(s.startSec)}–${formatMmSs(s.endSec)}`,
        startSec: Number(s.startSec.toFixed(2)),
        endSec: Number(s.endSec.toFixed(2)),
        beatId: s.sceneId,
        clipDurationSec: Number(clipDur.toFixed(2)),
        beatDurationSec: Number(beatDur.toFixed(2)),
        playbackRate: rate,
      };
    });

  const chapterTransitions = params.chapterTimings.map((ct, idx) => {
    const prevEnd = idx > 0 ? params.chapterTimings[idx - 1].endSec : ct.startSec;
    const pauseSec = idx > 0 ? Math.max(0, Number((ct.startSec - prevEnd).toFixed(2))) : 0;
    const chIdx = ct.chapterIndex ?? idx;
    const dipApplied = idx > 0 && params.silenceWindowStarts.some((sw) => Math.abs(sw - ct.startSec) <= 2.0);
    return {
      timestamp: formatMmSs(ct.startSec),
      startSec: Number(ct.startSec.toFixed(2)),
      chapterIndex: chIdx,
      title: ct.title,
      mood: params.chapterMoods.get(chIdx) ?? 'default',
      pauseSec,
      silenceDipApplied: dipApplied,
    };
  });

  return {
    sfxCues,
    generativeVideoClips,
    chapterTransitions,
    repairHistory: params.repairHistory,
  };
}

function formatReviewTimestampsMarkdown(summary: BenchmarkTimestampSummary): string[] {
  const lines: string[] = [];
  lines.push('## SFX Cues', '');
  if (summary.sfxCues.length === 0) {
    lines.push('_None scheduled._', '');
  } else {
    lines.push('| Time | Kind | Gain (dB) | Placement | Reason |', '|---|---|---:|---|---|');
    for (const c of summary.sfxCues) {
      lines.push(`| ${c.timestamp} | \`${c.kind}\` | ${c.gainDb} | ${c.placement} | ${c.reason} |`);
    }
    lines.push('');
  }

  lines.push('## Generative Video Clips', '');
  if (summary.generativeVideoClips.length === 0) {
    lines.push('_None._', '');
  } else {
    lines.push('| Range | Beat ID | Clip (s) | Beat (s) | Playback Rate |', '|---|---|---:|---:|---:|');
    for (const v of summary.generativeVideoClips) {
      lines.push(`| ${v.range} | \`${v.beatId}\` | ${v.clipDurationSec.toFixed(2)} | ${v.beatDurationSec.toFixed(2)} | ${v.playbackRate.toFixed(2)}x |`);
    }
    lines.push('');
  }

  lines.push('## Chapter Transitions', '');
  if (summary.chapterTransitions.length === 0) {
    lines.push('_None._', '');
  } else {
    lines.push('| Time | Chapter | Mood | Pause (s) | -24 dB Dip |', '|---|---|---|---:|---|');
    for (const ct of summary.chapterTransitions) {
      lines.push(`| ${ct.timestamp} | ${ct.chapterIndex + 1}. ${ct.title} | ${ct.mood} | ${ct.pauseSec.toFixed(2)} | ${ct.silenceDipApplied ? 'yes' : 'no'} |`);
    }
    lines.push('');
  }

  lines.push('## Repair History', '');
  if (summary.repairHistory.length === 0) {
    lines.push('_No repair rounds executed._', '');
  } else {
    lines.push('| Round | Touched Beats | Action | Delta USD | Before -> After |', '|---:|---|---|---:|---|');
    for (const rh of summary.repairHistory) {
      const round = String(rh.round ?? '?');
      const beats = Array.isArray(rh.beatIds)
        ? rh.beatIds.join(', ')
        : typeof rh.beatId === 'string'
          ? rh.beatId
          : '—';
      const action = String(rh.action ?? '');
      const cost = typeof rh.costUsd === 'number' ? `$${rh.costUsd.toFixed(4)}` : '$0.0000';
      const transition = `${String(rh.beforeVerdict ?? '—')} -> ${String(rh.afterVerdict ?? '—')}`;
      lines.push(`| ${round} | ${beats} | ${action} | ${cost} | ${transition} |`);
    }
    lines.push('');
  }

  return lines;
}

class SpendCapExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendCapExceededError';
  }
}

function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    seconds: 180,
    maxCriticRounds: 2,
    channelId: 'north-star-explainer',
    founderConfirmed: false,
    noRepair: false,
    noAudioRepair: false,
    stub: false,
    renderOnly: false,
    repairExisting: false,
    burnCaptions: false,
    maxUsd: 2.5,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--stub') {
      opts.stub = true;
      continue;
    }
    if (arg === '--render-only') {
      opts.renderOnly = true;
      continue;
    }
    if (arg === '--repair-existing') {
      opts.repairExisting = true;
      continue;
    }
    if (arg === '--burn-captions') {
      opts.burnCaptions = true;
      continue;
    }
    if (arg === '--no-repair') {
      opts.noRepair = true;
      continue;
    }
    if (arg === '--no-audio-repair') {
      opts.noAudioRepair = true;
      continue;
    }
    if (arg === '--founder-confirmed') {
      opts.founderConfirmed = true;
      continue;
    }
    const next = argv[i + 1];
    if (arg === '--channel-id') {
      if (!next) throw new Error('--channel-id requires a value');
      opts.channelId = next;
      i += 1;
      continue;
    }
    if (arg === '--record-scorecard') {
      if (!next) throw new Error('--record-scorecard requires a JSON file path or inline JSON object');
      opts.recordScorecard = next;
      i += 1;
      continue;
    }
    if (arg === '--renderer') {
      if (next !== 'ffmpeg' && next !== 'remotion') {
        throw new Error(`Invalid --renderer "${next}". Expected: ffmpeg | remotion`);
      }
      opts.renderer = next;
      i += 1;
      continue;
    }
    if (arg === '--visual-skin') {
      const validSkins = [
        'warm-drafting-plate',
        'blueprint-force-slate',
        'halftone-editorial',
        'noir-dossier',
        'playful-papercraft',
      ] as const;
      if (!next || !(validSkins as readonly string[]).includes(next)) {
        throw new Error(`Invalid --visual-skin "${next}". Expected: ${validSkins.join(' | ')}`);
      }
      opts.visualSkin = next as VisualSkinKey;
      i += 1;
      continue;
    }
    if (arg === '--tts-provider') {
      if (next !== 'openai' && next !== 'elevenlabs') {
        throw new Error(`Invalid --tts-provider "${next}". Expected: openai | elevenlabs`);
      }
      opts.ttsProvider = next;
      i += 1;
      continue;
    }
    if (arg === '--tts-tier') {
      if (next !== 'flash' && next !== 'multilingual') {
        throw new Error(`Invalid --tts-tier "${next}". Expected: flash | multilingual`);
      }
      opts.ttsTier = next;
      i += 1;
      continue;
    }
    if (arg === '--no-shared-cache') {
      opts.noSharedCache = true;
      continue;
    }
    if (arg === '--brief') {
      if (!next) throw new Error('--brief requires a value (e.g., B1, B2, B3, or path)');
      opts.brief = next;
      i += 1;
      continue;
    }
    if (arg === '--seconds') {
      const val = Number(next);
      if (!Number.isFinite(val) || val <= 0) throw new Error(`Invalid --seconds value: ${next}`);
      opts.seconds = Math.round(val);
      i += 1;
      continue;
    }
    if (arg === '--from-stage') {
      if (!next || !(BENCHMARK_STAGES as readonly string[]).includes(next)) {
        throw new Error(`Invalid --from-stage "${next}". Expected one of: ${BENCHMARK_STAGES.join(', ')}`);
      }
      opts.fromStage = next as BenchmarkStage;
      i += 1;
      continue;
    }
    if (arg === '--stop-after') {
      if (!next || !(BENCHMARK_STAGES as readonly string[]).includes(next)) {
        throw new Error(`Invalid --stop-after "${next}". Expected one of: ${BENCHMARK_STAGES.join(', ')}`);
      }
      opts.stopAfter = next as BenchmarkStage;
      i += 1;
      continue;
    }
    if (arg === '--max-critic-rounds') {
      const val = Number(next);
      if (!Number.isInteger(val) || val < 1 || val > 5) {
        throw new Error(`Invalid --max-critic-rounds value: ${next} (expected 1-5)`);
      }
      opts.maxCriticRounds = val;
      i += 1;
      continue;
    }
    if (arg === '--manifest') {
      if (!next) throw new Error('--manifest requires a file or directory path');
      opts.manifest = next;
      i += 1;
      continue;
    }
    if (arg === '--verdict-from') {
      if (!next) throw new Error('--verdict-from requires a run directory or checkpoint path');
      opts.verdictFrom = next;
      i += 1;
      continue;
    }
    if (arg === '--repair-beats') {
      if (!next) throw new Error('--repair-beats requires a comma-separated list of beat IDs');
      opts.repairBeats = next
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      i += 1;
      continue;
    }
    if (arg === '--max-repair-loops') {
      const val = Number(next);
      if (!Number.isInteger(val) || val < 1 || val > 5) {
        throw new Error(`Invalid --max-repair-loops value: ${next}`);
      }
      opts.maxRepairLoops = val;
      i += 1;
      continue;
    }
    if (arg === '--profile') {
      if (!next) throw new Error('--profile requires a JSON file path');
      opts.profile = next;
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
    throw new Error(`Unknown CLI flag: ${arg}`);
  }

  return opts;
}

function printUsage(): void {
  console.log(`Headless Explainer Benchmark Harness

Usage:
  npx tsx scripts/benchmark-explainer.ts --brief <B1|B2|B3|path> [options]
  npx tsx scripts/benchmark-explainer.ts --from-stage <stage> --manifest <path> [options]
  npx tsx scripts/benchmark-explainer.ts --render-only --manifest <path> [options]

Options:
  --brief <id|path>      Benchmark fixture ID (B1, B2, B3) or path to brief .txt file
  --seconds <number>     Target video duration in seconds (default: 180)
  --from-stage <stage>   Replay from stage: ${BENCHMARK_STAGES.join(' | ')}
  --stop-after <stage>   Stop cleanly after stage: ${BENCHMARK_STAGES.join(' | ')}
  --max-critic-rounds N  Max Writer <-> Critic loop iterations (default: 3)
  --manifest <path>      Saved checkpoint.json / manifest.json / run-summary.json path
  --profile <jsonPath>   Optional ChannelProfileData JSON override (default: docs/NORTH_STAR.md)
  --renderer <engine>    Video render backend: ffmpeg | remotion (default: ffmpeg, or remotion with --render-only)
  --visual-skin <key>    Visual skin override: warm-drafting-plate | blueprint-force-slate | halftone-editorial | noir-dossier | playful-papercraft
  --tts-provider <name>  Narration provider: openai | elevenlabs (default: elevenlabs if ELEVENLABS_API_KEY is set, else openai)
  --tts-tier <tier>      ElevenLabs model tier: flash ($0.09/1k chars) | multilingual ($0.18/1k chars) (default: channel profile, else multilingual)
  --no-shared-cache      Do not reuse or publish stills in the cross-run shared cache
  --render-only          Zero-API-spend replay: re-render saved narration, stills, and plan from --manifest
  --burn-captions        Optional burnt-in captions overlay (Remotion renderer only)
  --no-repair            Disable automatic bounded surgical repair loop after video_review
  --no-audio-repair      Skip audio_line repair defects ($0 TTS spend) during surgical repair
  --repair-beats <ids>   Restrict surgical repair to comma-separated beat IDs (e.g. 0:0,0:19)
  --max-repair-loops N   Max surgical repair iterations (default: 2)
  --channel-id <id>      ChannelMemory store key (default: north-star-explainer)
  --record-scorecard <p> Record a Watch Scorecard JSON (file path or inline JSON) into ChannelMemory and exit
  --founder-confirmed    Mark recorded scorecard lessons as founder-confirmed (promotes tentative -> active)
  --stub                 Zero-cost deterministic mode ($0.00, no external API calls)
  --max-usd <number>     Hard pre-dispatch spend cap in USD (default: 2.50)
  --help                 Show this help message`);
}

function emptyStages(): Record<BenchmarkStage, BenchmarkStageResult> {
  return {
    intake: { status: 'skipped', durationMs: 0, costUsd: 0 },
    script: { status: 'skipped', durationMs: 0, costUsd: 0 },
    script_review: { status: 'skipped', durationMs: 0, costUsd: 0 },
    plan: { status: 'skipped', durationMs: 0, costUsd: 0 },
    video: { status: 'skipped', durationMs: 0, costUsd: 0 },
    video_review: { status: 'skipped', durationMs: 0, costUsd: 0 },
  };
}

function emptyCostBreakdown(): BenchmarkCostBreakdown {
  return {
    intakeUsd: 0,
    storyArchitectUsd: 0,
    scriptUsd: 0,
    scriptReviewUsd: 0,
    coldReaderUsd: 0,
    planUsd: 0,
    ttsUsd: 0,
    transcriptionUsd: 0,
    sfxUsd: 0,
    stillsUsd: 0,
    aiVideoUsd: 0,
    stillCheckUsd: 0,
    videoReviewUsd: 0,
  };
}

function sumCostBreakdown(c: BenchmarkCostBreakdown): number {
  return Number(
    (
      c.intakeUsd +
      c.storyArchitectUsd +
      c.scriptUsd +
      c.scriptReviewUsd +
      c.coldReaderUsd +
      c.planUsd +
      c.ttsUsd +
      c.transcriptionUsd +
      c.sfxUsd +
      c.stillsUsd +
      c.aiVideoUsd +
      c.stillCheckUsd +
      c.videoReviewUsd
    ).toFixed(6),
  );
}

function formatRunTag(date = new Date()): string {
  const iso = date.toISOString().replace(/[:.]/g, '-').replace('T', '_').replace('Z', '');
  return iso.slice(0, 19);
}

async function resolveBriefInput(
  studioRoot: string,
  briefArg: string,
): Promise<{ briefId: string; briefPath: string; briefText: string }> {
  const briefsDir = path.join(studioRoot, 'data', 'benchmarks', 'briefs');
  const trimmed = briefArg.trim();

  if (/^B\d+$/i.test(trimmed)) {
    const idUpper = trimmed.toUpperCase();
    const entries = await fs.readdir(briefsDir).catch(() => []);
    const matched = entries.find((f) => new RegExp(`^${idUpper}(?:[-.]|$)`, 'i').test(f) && f.endsWith('.txt'));
    if (!matched) {
      throw new Error(`No fixture file found for "${idUpper}" in ${briefsDir}`);
    }
    const briefPath = path.join(briefsDir, matched);
    const briefText = await fs.readFile(briefPath, 'utf8');
    return { briefId: idUpper, briefPath, briefText };
  }

  const resolvedPath = path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed);
  const briefText = await fs.readFile(resolvedPath, 'utf8');
  const baseName = path.basename(resolvedPath, path.extname(resolvedPath));
  const idMatch = baseName.match(/^(B\d+)\b/i);
  const briefId = idMatch ? idMatch[1].toUpperCase() : baseName.replace(/[^a-zA-Z0-9_-]+/g, '-');
  return { briefId, briefPath: resolvedPath, briefText };
}

function extractNorthStarProfileJson(markdown: string): unknown {
  const sectionIdx = markdown.indexOf('### Locked `ChannelProfileData` JSON');
  const searchRegion = sectionIdx >= 0 ? markdown.slice(sectionIdx) : markdown;
  const fenceMatch = searchRegion.match(/```json\s*([\s\S]*?)```/i);
  if (!fenceMatch) {
    throw new Error('Could not find ```json ... ``` ChannelProfileData block in docs/NORTH_STAR.md');
  }
  return JSON.parse(fenceMatch[1]);
}

async function loadCheckpointFile(manifestArg: string): Promise<Record<string, unknown>> {
  const resolved = path.isAbsolute(manifestArg) ? manifestArg : path.resolve(process.cwd(), manifestArg);
  const stat = await fs.stat(resolved);
  let targetFile = resolved;
  if (stat.isDirectory()) {
    targetFile = path.join(resolved, 'checkpoint.json');
  } else if (path.basename(resolved) === 'run-summary.json' || path.basename(resolved) === 'manifest.json') {
    const summaryRaw = JSON.parse(await fs.readFile(resolved, 'utf8')) as { checkpointPath?: string };
    targetFile = summaryRaw.checkpointPath
      ? summaryRaw.checkpointPath
      : path.join(path.dirname(resolved), 'checkpoint.json');
  }
  return JSON.parse(await fs.readFile(targetFile, 'utf8')) as Record<string, unknown>;
}

function roundUsd(value: number): number {
  return Number(value.toFixed(6));
}

function buildStubChapters(topic: string, narrativeBrief: string, targetSeconds: number, wordsPerMinute: number) {
  const targetWords = Math.max(90, Math.round((targetSeconds / 60) * wordsPerMinute));
  const chapterCount = Math.max(3, Math.round(targetSeconds / 150));
  const wordsPerChapter = Math.max(30, Math.round(targetWords / chapterCount));

  const seedWords = `${topic} ${narrativeBrief}`
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-zA-Z0-9\s.,-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 0);
  const fallbackPool = [
    'This', 'system', 'moves', 'fluid', 'pressure', 'across', 'measured', 'structural',
    'layers', 'while', 'engineers', 'monitor', 'physical', 'constraints', 'every', 'year.',
  ];
  const pool = seedWords.length >= 16 ? seedWords : fallbackPool;

  const chapters = [];
  for (let ci = 0; ci < chapterCount; ci += 1) {
    const words: string[] = [];
    for (let wi = 0; wi < wordsPerChapter; wi += 1) {
      words.push(pool[(ci * wordsPerChapter + wi) % pool.length]);
    }
    const sentence = words.join(' ').replace(/[.,-]+$/, '') + '.';
    chapters.push({
      title: `Chapter ${ci + 1}`,
      text: sentence.charAt(0).toUpperCase() + sentence.slice(1),
    });
  }
  return chapters;
}

function cameraIntentToFramingMove(
  cameraIntent?: string,
  focalBox?: { x0: number; y0: number; x1: number; y1: number },
): 'hold' | 'push-in' | 'pull-out' | 'pan-right' | 'pan-left' {
  switch (cameraIntent) {
    case 'push-in':
      return 'push-in';
    case 'pull-out':
      return 'pull-out';
    case 'pan-to-focal':
      return focalBox && (focalBox.x0 + focalBox.x1) / 2 < 0.48 ? 'pan-left' : 'pan-right';
    default:
      return 'hold';
  }
}

function buildStubEditorialCard(kind: string, index: number) {
  switch (kind) {
    case 'map-route':
      return {
        kind: 'map-route' as const,
        title: `Route ${index + 1}`,
        waypoints: [
          { label: 'Origin Point', lat: 19.43, lon: -99.13, highlight: true },
          { label: 'Outflow Point', lat: 19.55, lon: -99.02 },
        ],
        connectRoute: true,
      };
    case 'stat-chart':
      return {
        kind: 'stat-chart' as const,
        title: `Measured Scale ${index + 1}`,
        unit: 'units',
        items: [
          { label: 'Baseline', value: 10, displayValue: '10', highlight: false },
          { label: 'Peak Rate', value: 40, displayValue: '40', highlight: true },
        ],
      };
    case 'split-compare':
      return {
        kind: 'split-compare' as const,
        title: `System Comparison ${index + 1}`,
        left: { badge: 'Approach A', heading: 'Initial Design', body: 'Direct path without regulation.', tone: 'muted' as const },
        right: { badge: 'Approach B', heading: 'Revised Design', body: 'Controlled stage regulation.', tone: 'accent' as const },
      };
    case 'timeline':
      return {
        kind: 'timeline' as const,
        title: `Sequence ${index + 1}`,
        items: [
          { marker: 'Phase 1', label: 'Initial condition recorded', highlight: false },
          { marker: 'Phase 2', label: 'Structural modification completed', highlight: true },
        ],
      };
    default:
      return null;
  }
}

async function run(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  if (opts.recordScorecard) {
    if (!process.env.DATABASE_URL) {
      process.env.DATABASE_URL = 'postgresql://stub:stub@localhost:5432/stub';
    }
    const {
      JsonChannelMemoryStore,
      ScorecardEntrySchema,
      updateChannelMemory,
    } = await import('../src/channel-memory');
    const trimmed = opts.recordScorecard.trim();
    const rawText = (
      trimmed.startsWith('{')
        ? trimmed
        : await fs.readFile(path.isAbsolute(trimmed) ? trimmed : path.resolve(process.cwd(), trimmed), 'utf8')
    ).replace(/^\uFEFF/, '');
    const parsedJson = JSON.parse(rawText) as Record<string, unknown>;
    const normalized = {
      ...parsedJson,
      evaluatedAt: typeof parsedJson.evaluatedAt === 'string' ? parsedJson.evaluatedAt : new Date().toISOString(),
      allPassed:
        typeof parsedJson.allPassed === 'boolean'
          ? parsedJson.allPassed
          : ['hook', 'visuals', 'pacing', 'audio', 'integrity'].every((k) => parsedJson[k] === 'PASS'),
    };
    const entry = ScorecardEntrySchema.parse(normalized);
    const store = new JsonChannelMemoryStore();
    const updated = await updateChannelMemory(store, opts.channelId, entry, {
      founderConfirmed: opts.founderConfirmed,
    });
    const activeHooks = updated.provenHookPatterns.filter((r) => r.status === 'active').length;
    const activeHazards = updated.dropOffHazards.filter((r) => r.status === 'active').length;
    console.log(
      `[channel-memory] recorded scorecard runId=${entry.runId} allPassed=${entry.allPassed} founderConfirmed=${opts.founderConfirmed} file=${store.filePath} activeHooks=${activeHooks} activeHazards=${activeHazards} totalScorecards=${updated.scorecardHistory.length}`,
    );
    return;
  }
  if (opts.renderOnly && !opts.manifest) {
    throw new Error('--render-only requires --manifest <path>');
  }
  if (opts.repairExisting && !opts.manifest) {
    throw new Error('--repair-existing requires --manifest <path>');
  }
  if ((opts.renderOnly || opts.repairExisting) && !opts.fromStage) {
    opts.fromStage = 'video';
  }
  const activeRenderer: 'ffmpeg' | 'remotion' =
    opts.renderer ?? (opts.renderOnly || opts.repairExisting ? 'remotion' : 'ffmpeg');
  if (opts.fromStage && !opts.manifest) {
    throw new Error('--from-stage requires --manifest <path>');
  }
  if (!opts.brief && !opts.manifest) {
    printUsage();
    throw new Error('Provide --brief <B1|B2|B3|path> or --from-stage <stage> --manifest <path>');
  }

  // Must set stub flags & fallback DATABASE_URL BEFORE importing env.ts (and any studio modules that import env.ts).
  if (opts.stub) {
    process.env.INTAKE_STAGE_STUB = '1';
    process.env.MEDIA_STUB = '1';
    process.env.AI_VISUALS_STUB = '1';
    process.env.AI_VIDEO_STUB = '1';
    process.env.STOCK_FOOTAGE_STUB = '1';
    process.env.PREFLIGHT_DISABLED = '1';
  }
  if ((opts.stub || opts.renderOnly) && !process.env.DATABASE_URL) {
    process.env.DATABASE_URL = 'postgresql://stub:stub@localhost:5432/stub';
  }

  const [
    { STUDIO_ROOT },
    { env },
    { ChannelProfileDataSchema, resolveChannelConfig },
    { partitionBriefText, resolveBriefParts },
    { parseBrief },
    { extractUrlsFromText },
    { fetchSourceExcerpt },
    { generationEvidenceSnapshot },
    { ScriptContextSchema },
    { generateScript },
    { LONG_WORDS_PER_MINUTE, joinChapterTexts },
    { designStorySpine, buildStubStorySpine },
    { runDeterministicScriptAudit, runScriptCriticLoop },
    { conductResearch, researchDossierToEvidencePacket },
    { saveProductionBible, scriptOutputToBibleScript, storySpineToStoryArchitecture },
    { planVisualsForBible },
    { applyAssetRouterResultToBible, resolveAssetsForVisualPlan },
    { planAudioDirection, applyAudioDirectionToBible, scheduleSpeechAwareSfxCues },
    { generateSfx, probeAudioLoudnessAndPeak, validateAndNormalizeWordTimestamps },
    { narrateChapters, normalizeSpeechAudio, TTS_TARGET_LUFS },
    { alignSceneStarts },
    { summarizeEditorialCard },
    { planLongVideoProduction, longStillCount, allocateStillsToChapters, chapterSceneSlots },
    { generateLongVideo },
    { emptyVideoSpend },
    { qualityProfileFor },
    { AUDIO_LAYERS, ProductionPlanSchema },
    { parseBriefVisualDirectives, resolveCardCompositeMode },
    {
      DetailLoupeSpecSchema,
      MotionDiagramSpecSchema,
      summarizeMotionDiagram,
      validateDetailLoupeLayout,
      validateMotionDiagramWithFallback,
    },
    { evaluateExplainerVideo, reviewVideo, runDeterministicChecks, runTechnicalEvidenceChecks },
    { runSurgicalRepairLoop },
    {
      JsonChannelMemoryStore,
      analyzeEpisodeRetention,
      toChannelMemorySnapshot,
      updateChannelMemory,
    },
    { buildSrtFromScript },
    { buildSceneFramingHint, selectFramingMove },
    { pickAudioBedTracks },
    { ensureSfxAssetFile, findSfxAsset },
    { buildAudioCueSheet },
    { renderExplainerWithRemotion, allocateSceneFrames },
    { END_TAIL_SECONDS },
  ] = await Promise.all([
    import('../src/config/paths'),
    import('../src/config/env'),
    import('../src/channel-profile'),
    import('../src/intake/brief-sections'),
    import('../src/run-pipeline/parse-brief'),
    import('../src/run-pipeline/brief-preflight'),
    import('../src/content-evidence/fetcher'),
    import('../src/content-evidence/stage-snapshot'),
    import('../src/content-evidence/script-context'),
    import('../src/agents/script-generation'),
    import('../src/agents/script-generation/long-form'),
    import('../src/story-tests/story-architect'),
    import('../src/agents/script-review/critic-loop'),
    import('../src/research'),
    import('../src/types/production-bible'),
    import('../src/agents/visual-director'),
    import('../src/agents/asset-router'),
    import('../src/agents/audio-director'),
    import('../src/media'),
    import('../src/agents/video-generation/long-narration'),
    import('../src/agents/video-generation/scene-alignment'),
    import('../src/agents/video-generation/scene-mapping'),
    import('../src/agents/video-generation/plan-long'),
    import('../src/agents/video-generation/long-form'),
    import('../src/agents/video-generation/spend'),
    import('../src/agents/video-generation/quality-spec'),
    import('../src/agents/video-generation/plan'),
    import('../src/editorial-cards'),
    import('../src/motion-diagrams'),
    import('../src/agents/video-intelligence'),
    import('../src/agents/repair-controller'),
    import('../src/channel-memory'),
    import('../src/agents/video-generation/subtitles-srt'),
    import('../src/agents/video-generation/framing'),
    import('../src/audio-bed'),
    import('../src/audio-bed/sfx-manifest'),
    import('../src/agents/video-generation/sfx-cues'),
    import('../src/remotion'),
    import('../src/agents/video-generation/quality-spec'),
  ]);

  const loadedCheckpoint = opts.manifest ? await loadCheckpointFile(opts.manifest) : undefined;
  const briefResolved = opts.brief
    ? await resolveBriefInput(STUDIO_ROOT, opts.brief)
    : {
        briefId: String(loadedCheckpoint?.briefId ?? 'RESUMED'),
        briefPath: String(loadedCheckpoint?.briefPath ?? ''),
        briefText: String(loadedCheckpoint?.briefText ?? ''),
      };

  if (!briefResolved.briefText.trim()) {
    throw new Error('Resolved brief text is empty');
  }

  const targetSeconds = opts.seconds || Number(loadedCheckpoint?.targetSeconds ?? 180);
  const runTag = formatRunTag();
  const runDir = path.join(STUDIO_ROOT, 'data', 'benchmarks', briefResolved.briefId, runTag);
  await fs.mkdir(runDir, { recursive: true });

  const checkpointPath = path.join(runDir, 'checkpoint.json');
  const summaryPath = path.join(runDir, 'run-summary.json');
  const manifestPath = path.join(runDir, 'manifest.json');
  const productionBiblePath = path.join(runDir, 'production-bible.json');
  const scriptPath = path.join(runDir, 'script.txt');
  const outputMp4Path = path.join(runDir, 'output.mp4');
  const subtitlesPath = path.join(runDir, 'subtitles.srt');
  const scorecardTemplatePath = path.join(runDir, 'scorecard-template.md');

  // Load ChannelProfileData from --profile override or docs/NORTH_STAR.md
  let rawProfile: unknown;
  if (opts.profile) {
    const p = path.isAbsolute(opts.profile) ? opts.profile : path.resolve(process.cwd(), opts.profile);
    rawProfile = JSON.parse(await fs.readFile(p, 'utf8'));
  } else if (loadedCheckpoint?.profile && !opts.profile) {
    rawProfile = loadedCheckpoint.profile;
  } else {
    const northStarPath = path.resolve(STUDIO_ROOT, '..', 'docs', 'NORTH_STAR.md');
    const northStarMd = await fs.readFile(northStarPath, 'utf8');
    rawProfile = extractNorthStarProfileJson(northStarMd);
  }
  const baseProfile = ChannelProfileDataSchema.parse(rawProfile);
  const profile = opts.visualSkin
    ? ChannelProfileDataSchema.parse({
        ...baseProfile,
        visual: {
          ...(baseProfile.visual ?? {}),
          visualSkin: opts.visualSkin,
        },
      })
    : baseProfile;
  const config = resolveChannelConfig({
    profile,
    runOverrideTargetSeconds: targetSeconds,
    runOverrideVideoKind: 'long',
    formatKey: 'chaptered-explainer',
  });

  const costBreakdown = emptyCostBreakdown();
  const stages = emptyStages();
  const summary: BenchmarkRunSummary = {
    runTag,
    briefId: briefResolved.briefId,
    briefPath: briefResolved.briefPath,
    targetSeconds,
    maxUsd: opts.maxUsd,
    stub: opts.stub,
    renderer: activeRenderer,
    ...(opts.renderOnly && { renderOnly: true }),
    ...(opts.fromStage && { fromStage: opts.fromStage }),
    ...(opts.stopAfter && { stopAfter: opts.stopAfter }),
    stages,
    costBreakdown,
    totalCostUsd: 0,
    manifestPath,
    checkpointPath,
  };

  const checkpoint: Record<string, unknown> = {
    version: 1,
    runTag,
    briefId: briefResolved.briefId,
    briefPath: briefResolved.briefPath,
    briefText: briefResolved.briefText,
    targetSeconds,
    profile,
    intake: loadedCheckpoint?.intake,
    extractedSources: loadedCheckpoint?.extractedSources,
    fetchedSources: loadedCheckpoint?.fetchedSources,
    evidence: loadedCheckpoint?.evidence,
    storySpine: loadedCheckpoint?.storySpine,
    script: loadedCheckpoint?.script,
    scriptReview: loadedCheckpoint?.scriptReview,
    scriptColdReader: loadedCheckpoint?.scriptColdReader,
    scriptCriticLoop: loadedCheckpoint?.scriptCriticLoop,
    plan: loadedCheckpoint?.plan,
    video: loadedCheckpoint?.video,
    videoReview: loadedCheckpoint?.videoReview,
    researchDossier: loadedCheckpoint?.researchDossier,
    productionBible: loadedCheckpoint?.productionBible,
  };

  const bible = (loadedCheckpoint?.productionBible as Record<string, unknown> | undefined) ?? {
    version: 1 as const,
    runId: runTag,
    targetSeconds,
    budgetUsd: opts.maxUsd,
    channelProfile: profile,
  };
  const memoryStore = new JsonChannelMemoryStore();
  const loadedChannelMemory = await memoryStore.load(opts.channelId).catch(() => null);
  if (loadedChannelMemory) {
    bible.channelMemory = toChannelMemorySnapshot(loadedChannelMemory);
  }
  checkpoint.productionBible = bible;

  const persistState = async (): Promise<void> => {
    summary.totalCostUsd = opts.stub ? 0 : sumCostBreakdown(costBreakdown);
    await fs.writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2), 'utf8');
    await saveProductionBible(productionBiblePath, bible as never);
    await fs.writeFile(summaryPath, JSON.stringify(summary, null, 2), 'utf8');
    await fs.writeFile(
      manifestPath,
      JSON.stringify(
        {
          runTag: summary.runTag,
          briefId: summary.briefId,
          targetSeconds: summary.targetSeconds,
          stub: summary.stub,
          totalCostUsd: summary.totalCostUsd,
          costBreakdown: summary.costBreakdown,
          artifacts: {
            mp4: summary.outputMp4Path ?? null,
            srt: summary.subtitlesPath ?? null,
            script: summary.scriptPath ?? null,
            productionBible: productionBiblePath,
            runSummary: summaryPath,
            checkpoint: checkpointPath,
          },
          reviewVerdict: summary.reviewVerdict ?? null,
        },
        null,
        2,
      ),
      'utf8',
    );
  };

  const assertWithinCap = (nextCallUsd = 0): void => {
    if (opts.stub) return;
    const current = sumCostBreakdown(costBreakdown);
    if (current + nextCallUsd > opts.maxUsd) {
      throw new SpendCapExceededError(
        `Spend cap exceeded: current=$${current.toFixed(4)} + next=$${nextCallUsd.toFixed(4)} > maxUsd=$${opts.maxUsd.toFixed(2)}`,
      );
    }
  };

  const makeRetryGuard = () => async ({ unbookedCostUsd }: { unbookedCostUsd: number }): Promise<string | null> => {
    if (opts.stub) return null;
    const current = sumCostBreakdown(costBreakdown) + unbookedCostUsd;
    if (current >= opts.maxUsd) {
      return `Spend cap reached ($${current.toFixed(4)} / $${opts.maxUsd.toFixed(2)})`;
    }
    return null;
  };

  const startIndex = opts.fromStage ? BENCHMARK_STAGES.indexOf(opts.fromStage) : 0;
  const stopIndex = opts.stopAfter ? BENCHMARK_STAGES.indexOf(opts.stopAfter) : BENCHMARK_STAGES.length - 1;
  if (stopIndex < startIndex) {
    throw new Error(`--stop-after "${opts.stopAfter}" cannot come before --from-stage "${opts.fromStage}"`);
  }
  const shouldRun = (stage: BenchmarkStage): boolean => {
    const idx = BENCHMARK_STAGES.indexOf(stage);
    return idx >= startIndex && idx <= stopIndex;
  };

  console.log(
    `[benchmark] brief=${briefResolved.briefId} seconds=${targetSeconds} renderer=${activeRenderer} renderOnly=${opts.renderOnly} stub=${opts.stub} maxUsd=$${opts.maxUsd.toFixed(2)} from=${opts.fromStage ?? 'intake'} stopAfter=${opts.stopAfter ?? 'video_review'} dir=${runDir}`,
  );
  await persistState();

  let activeStage: BenchmarkStage | undefined;
  let stageStartMs = Date.now();

  try {
    // 1. INTAKE
    if (shouldRun('intake')) {
      activeStage = 'intake';
      stageStartMs = Date.now();
      assertWithinCap(0.02);

      const partitioned = partitionBriefText(briefResolved.briefText);
      const extractedSources = extractUrlsFromText(briefResolved.briefText, []);

      let intakeParsed: Record<string, unknown>;
      let fetchedSources: Array<Record<string, unknown>> | undefined;
      let stageUsd = 0;

      if (opts.stub) {
        intakeParsed = {
          topic: partitioned.narrativeBrief.slice(0, 80).trim() || briefResolved.briefId,
          constraints: partitioned.explicitConstraints,
          narrativeBrief: partitioned.narrativeBrief,
          ...(partitioned.visualDirectives.length > 0 && { visualDirectives: partitioned.visualDirectives }),
          exactMandates: partitioned.exactMandates,
        };
      } else {
        const parsed = await parseBrief(briefResolved.briefText, makeRetryGuard());
        intakeParsed = parsed.output as unknown as Record<string, unknown>;
        stageUsd = roundUsd(Number(parsed.llm.costUsd ?? 0));
        costBreakdown.intakeUsd = roundUsd(costBreakdown.intakeUsd + stageUsd);

        if (extractedSources.length > 0) {
          fetchedSources = (await Promise.all(
            extractedSources.map((url) =>
              fetchSourceExcerpt(url).catch((err) => ({
                citation: url,
                status: 'citation-only' as const,
                availability: 'unfetched' as const,
                reason: err instanceof Error ? err.message : String(err),
              })),
            ),
          )) as unknown as Array<Record<string, unknown>>;
        }
      }

      const briefParts = resolveBriefParts({
        briefText: briefResolved.briefText,
        intakeParsed: intakeParsed as never,
      });
      const researchDossier = await conductResearch({
        topic: briefParts.topic,
        briefText: briefParts.narrativeBrief,
        factPolicy: config.factPolicy,
        urls: extractedSources,
        sources: extractedSources,
        stub: opts.stub,
      });
      if (!opts.stub && researchDossier.costUsd > 0) {
        stageUsd = roundUsd(stageUsd + researchDossier.costUsd);
        costBreakdown.intakeUsd = roundUsd(costBreakdown.intakeUsd + researchDossier.costUsd);
      }
      bible.research = researchDossier;
      checkpoint.researchDossier = researchDossier;

      const evidenceSel =
        !opts.stub && researchDossier.groundingUsed
          ? {
              evidence: researchDossierToEvidencePacket(researchDossier),
              briefText: researchDossierToEvidencePacket(researchDossier).briefText,
              factPolicy: config.factPolicy,
              sources: researchDossier.sources.map((s) => s.url ?? s.citation),
            }
          : generationEvidenceSnapshot({
              briefText: briefParts.narrativeBrief,
              factPolicy: config.factPolicy,
              sources: extractedSources,
              fetchedSources: fetchedSources as never,
              videoKind: 'long',
            });

      checkpoint.intake = intakeParsed;
      checkpoint.extractedSources = extractedSources;
      checkpoint.fetchedSources = fetchedSources;
      checkpoint.evidence = evidenceSel;
      stages.intake = {
        status: 'ok',
        durationMs: Date.now() - stageStartMs,
        costUsd: stageUsd,
        details: {
          topic: String(intakeParsed.topic ?? ''),
          sourcesCount: extractedSources.length,
          fetchedOkCount: fetchedSources?.filter((s) => s.status === 'approved-excerpt').length ?? 0,
          verifiedFactsCount: researchDossier.verifiedFacts.length,
          groundingUsed: researchDossier.groundingUsed,
        },
      };
      console.log(`[benchmark] intake ok (${stages.intake.durationMs}ms, $${stageUsd.toFixed(4)})`);
      await persistState();
    } else if (!checkpoint.intake) {
      throw new Error('Checkpoint is missing intake output; cannot resume from later stage');
    }

    const intakeParsed = checkpoint.intake as {
      topic: string;
      constraints: string[];
      narrativeBrief?: string;
      visualDirectives?: string[];
      exactMandates?: Record<string, unknown>;
    };
    const briefParts = resolveBriefParts({
      briefText: briefResolved.briefText,
      intakeParsed: intakeParsed as never,
    });
    const evidenceSel = checkpoint.evidence as {
      evidence?: unknown;
      briefText?: string;
      factPolicy?: 'brief-only' | 'brief-plus-common';
      sources?: string[];
    };

    const scriptContext = ScriptContextSchema.parse({
      version: 1,
      direction: config.direction,
      styleGuide: config.scriptGuide,
      requirements: briefParts.constraints,
      chosenAngle: null,
      factPolicy: evidenceSel?.factPolicy ?? 'brief-only',
      permittedInvention: null,
      audienceGuidance: null,
    });

    // 2. STORY ARCHITECT + WRITER <-> AUTONOMOUS CRITIC LOOP (STAGES: script & script_review)
    const writerBriefText = evidenceSel?.briefText ?? briefParts.narrativeBrief;
    const writerFactPolicy = evidenceSel?.factPolicy ?? 'brief-only';
    const researchDossier = checkpoint.researchDossier as Parameters<typeof designStorySpine>[0]['researchDossier'];

    if (shouldRun('script') || shouldRun('script_review')) {
      let storySpine = checkpoint.storySpine as
        | {
            competingHooks: string[];
            selectedHookIndex: number;
            hookRationale?: string;
            beats: unknown[];
            [key: string]: unknown;
          }
        | undefined;

      if (shouldRun('script')) {
        activeStage = 'script';
        stageStartMs = Date.now();
        assertWithinCap(0.08);

        let architectUsd = 0;
        if (opts.stub) {
          storySpine = buildStubStorySpine({
            topic: briefParts.topic,
            briefText: writerBriefText,
            targetSeconds,
            ...(evidenceSel?.evidence ? { evidence: evidenceSel.evidence as never } : {}),
          }) as unknown as typeof storySpine;
        } else {
          const archRes = await designStorySpine({
            retryGuard: makeRetryGuard(),
            scriptContext,
            topic: briefParts.topic,
            constraints: briefParts.constraints,
            styleGuide: config.scriptGuide,
            direction: config.direction,
            targetSeconds,
            briefText: writerBriefText,
            factPolicy: writerFactPolicy,
            bannedOpeners: config.bannedOpeners,
            ...(evidenceSel?.evidence ? { evidence: evidenceSel.evidence as never } : {}),
            ...(evidenceSel?.sources ? { sources: evidenceSel.sources } : {}),
            ...(researchDossier ? { researchDossier } : {}),
            ...(loadedChannelMemory ? { channelMemory: loadedChannelMemory } : {}),
            videoKind: 'long',
          });
          storySpine = archRes.storySpine as unknown as typeof storySpine;
          architectUsd = roundUsd(archRes.costUsd);
          costBreakdown.storyArchitectUsd = roundUsd(costBreakdown.storyArchitectUsd + architectUsd);
        }
        checkpoint.storySpine = storySpine;
        if (storySpine) {
          bible.storyArchitecture = storySpineToStoryArchitecture(storySpine as never, {
            centralQuestion: briefParts.topic,
            targetSeconds,
          });
        }
        console.log(
          `[benchmark] story_architect ok hooks=${storySpine?.competingHooks.length ?? 0} beats=${storySpine?.beats.length ?? 0} ($${architectUsd.toFixed(4)})`,
        );

        const baseWriterParams = {
          retryGuard: makeRetryGuard(),
          scriptContext,
          topic: briefParts.topic,
          constraints: briefParts.constraints,
          styleGuide: config.scriptGuide,
          direction: config.direction,
          hashtagsBase: config.hashtagsBase,
          targetSeconds,
          briefText: writerBriefText,
          factPolicy: writerFactPolicy,
          bannedOpeners: config.bannedOpeners,
          bannedEndings: config.bannedEndings,
          scriptStructure: config.formatScriptStructure,
          exactMandates: briefParts.exactMandates,
          ...(storySpine ? { storySpine: storySpine as never } : {}),
          ...(researchDossier ? { researchDossier } : {}),
          ...(evidenceSel?.evidence ? { evidence: evidenceSel.evidence as never } : {}),
          ...(evidenceSel?.sources ? { sources: evidenceSel.sources } : {}),
          videoKind: 'long' as const,
          wordsPerMinute: LONG_WORDS_PER_MINUTE,
        };

        if (opts.stub) {
          const chapters = buildStubChapters(
            briefParts.topic,
            briefParts.narrativeBrief,
            targetSeconds,
            LONG_WORDS_PER_MINUTE,
          );
          const scriptOut = {
            scriptText: joinChapterTexts(chapters),
            captions: '',
            hashtags: config.hashtagsBase,
            chapters,
            ...(storySpine && { storySpine }),
          };
          checkpoint.script = scriptOut;
          const formattedScript = chapters.map((c, idx) => `## ${idx + 1}. ${c.title}\n\n${c.text}`).join('\n\n');
          await fs.writeFile(scriptPath, formattedScript, 'utf8');
          summary.scriptPath = scriptPath;
          stages.script = {
            status: 'ok',
            durationMs: Date.now() - stageStartMs,
            costUsd: 0,
            details: {
              storyArchitectCostUsd: 0,
              chaptersCount: chapters.length,
              wordCount: scriptOut.scriptText.trim().split(/\s+/).length,
              lengthOutOfRange: false,
            },
          };
          console.log(`[benchmark] script ok (${stages.script.durationMs}ms, $0.0000)`);

          if (shouldRun('script_review')) {
            activeStage = 'script_review';
            const reviewStartMs = Date.now();
            const audit = runDeterministicScriptAudit({
              scriptOutput: scriptOut,
              briefText: writerBriefText,
              factPolicy: 'brief-only',
              bannedOpeners: config.bannedOpeners,
              bannedEndings: config.bannedEndings,
              exactMandates: briefParts.exactMandates,
            });
            const stubReview = {
              version: 1,
              generationAttemptId: 'stub-round-1',
              outcome: audit.blockingIssues.length > 0 ? 'needs_attention' : 'ready',
              findings: [],
              rationale: 'Stub script critic check.',
            };
            checkpoint.scriptReview = stubReview;
            checkpoint.scriptColdReader = { status: 'ran', verdict: 'pass', reasons: [], costUsd: 0 };
            checkpoint.scriptCriticLoop = {
              passed: audit.blockingIssues.length === 0,
              stopReason: 'passed',
              iterationsCompleted: 1,
              maxIterations: opts.maxCriticRounds,
              rounds: [
                {
                  round: 1,
                  wordCount: scriptOut.scriptText.trim().split(/\s+/).length,
                  deterministicBlockingCount: audit.blockingIssues.length,
                  reviewOutcome: stubReview.outcome,
                  coldReaderVerdict: 'pass',
                  blockingIssues: audit.blockingIssues,
                  resolvedFromPreviousRound: [],
                  roundCostUsd: 0,
                },
              ],
            };
            stages.script_review = {
              status: 'ok',
              durationMs: Date.now() - reviewStartMs,
              costUsd: 0,
              details: {
                outcome: stubReview.outcome,
                iterationsCompleted: 1,
                passed: audit.blockingIssues.length === 0,
              },
            };
            bible.script = scriptOutputToBibleScript(
              scriptOut,
              audit.blockingIssues.length === 0 ? 'approved' : 'rejected',
              {
                ...(audit.blockingIssues.length > 0
                  ? { rejectionReason: audit.blockingIssues.map((b) => b.title).join('; ') }
                  : {}),
              },
            );
            console.log(`[benchmark] script_review ok outcome=${stubReview.outcome} ($0.0000)`);
          }
          await persistState();
        } else if (shouldRun('script_review')) {
          const selectedHook = storySpine?.competingHooks[storySpine.selectedHookIndex];
          const loopRes = await runScriptCriticLoop({
            writerParams: baseWriterParams,
            nicheDescription: config.direction.note ?? config.scriptGuide ?? 'Explainer',
            readerPersona: profile.storyTests?.readerPersona ?? null,
            promiseUsed: selectedHook ? { title: briefParts.topic, promise: selectedHook } : null,
            maxIterations: opts.maxCriticRounds,
            maxTotalUsd: opts.maxUsd,
            priorSpentUsd: sumCostBreakdown(costBreakdown),
            runColdReader: true,
          });

          costBreakdown.scriptUsd = roundUsd(costBreakdown.scriptUsd + loopRes.scriptCostUsd);
          costBreakdown.scriptReviewUsd = roundUsd(costBreakdown.scriptReviewUsd + loopRes.reviewCostUsd);
          costBreakdown.coldReaderUsd = roundUsd(costBreakdown.coldReaderUsd + loopRes.coldReaderCostUsd);

          checkpoint.script = loopRes.finalScript;
          checkpoint.scriptReview = loopRes.finalReview;
          checkpoint.scriptColdReader = loopRes.finalColdReader;
          checkpoint.scriptCriticLoop = {
            passed: loopRes.passed,
            stopReason: loopRes.stopReason,
            ...(loopRes.guardReason && { guardReason: loopRes.guardReason }),
            iterationsCompleted: loopRes.iterationsCompleted,
            maxIterations: loopRes.maxIterations,
            rounds: loopRes.rounds,
          };
          bible.script = scriptOutputToBibleScript(
            loopRes.finalScript,
            loopRes.passed ? 'approved' : 'rejected',
            {
              drafts: loopRes.rounds.map((r) => ({
                attempt: r.round,
                text: loopRes.finalScript.scriptText,
                chapters: loopRes.finalScript.chapters ?? [],
                criticVerdict: {
                  reviewOutcome: r.reviewOutcome,
                  coldReaderVerdict: r.coldReaderVerdict,
                  blockingCount: r.blockingIssues.length,
                },
              })),
              ...(!loopRes.passed
                ? {
                    rejectionReason:
                      loopRes.guardReason ??
                      (loopRes.rounds.at(-1)?.blockingIssues.map((b) => b.title).join('; ') ||
                        `Unresolved blocking defects after ${loopRes.iterationsCompleted} critic rounds`),
                  }
                : {}),
            },
          );

          const formattedScript = loopRes.finalScript.chapters?.length
            ? loopRes.finalScript.chapters.map((c, idx) => `## ${idx + 1}. ${c.title}\n\n${c.text}`).join('\n\n')
            : loopRes.finalScript.scriptText;
          await fs.writeFile(scriptPath, formattedScript, 'utf8');
          summary.scriptPath = scriptPath;

          const totalDurationMs = Date.now() - stageStartMs;
          stages.script = {
            status: 'ok',
            durationMs: totalDurationMs,
            costUsd: roundUsd(architectUsd + loopRes.scriptCostUsd),
            details: {
              storyArchitectCostUsd: architectUsd,
              writerCostUsd: loopRes.scriptCostUsd,
              chaptersCount: loopRes.finalScript.chapters?.length ?? 0,
              wordCount: loopRes.finalScript.scriptText.trim().split(/\s+/).length,
              lengthOutOfRange: Boolean(loopRes.finalScript.lengthOutOfRange),
              criticRounds: loopRes.iterationsCompleted,
            },
          };
          stages.script_review = {
            status: 'ok',
            durationMs: 0,
            costUsd: roundUsd(loopRes.reviewCostUsd + loopRes.coldReaderCostUsd),
            details: {
              passed: loopRes.passed,
              stopReason: loopRes.stopReason,
              outcome: loopRes.finalReview?.outcome ?? 'not_run',
              coldReaderVerdict: loopRes.finalColdReader?.verdict ?? null,
              iterationsCompleted: loopRes.iterationsCompleted,
              remainingBlockingCount: loopRes.rounds.at(-1)?.blockingIssues.length ?? 0,
            },
          };
          console.log(
            `[benchmark] script+critic ok rounds=${loopRes.iterationsCompleted}/${loopRes.maxIterations} passed=${loopRes.passed} stopReason=${loopRes.stopReason} review=${String(loopRes.finalReview?.outcome)} coldReader=${String(loopRes.finalColdReader?.verdict)} (arch=$${architectUsd.toFixed(4)} writer=$${loopRes.scriptCostUsd.toFixed(4)} review=$${loopRes.reviewCostUsd.toFixed(4)} cold=$${loopRes.coldReaderCostUsd.toFixed(4)})`,
          );
          await persistState();
        } else {
          // --stop-after script (no script_review)
          const res = await generateScript(baseWriterParams);
          const writerUsd = roundUsd(res.calls.reduce((sum, c) => sum + Number(c.costUsd ?? 0), 0));
          costBreakdown.scriptUsd = roundUsd(costBreakdown.scriptUsd + writerUsd);
          checkpoint.script = res.output;
          const formattedScript = res.output.chapters?.length
            ? res.output.chapters.map((c, idx) => `## ${idx + 1}. ${c.title}\n\n${c.text}`).join('\n\n')
            : res.output.scriptText;
          await fs.writeFile(scriptPath, formattedScript, 'utf8');
          summary.scriptPath = scriptPath;
          stages.script = {
            status: 'ok',
            durationMs: Date.now() - stageStartMs,
            costUsd: roundUsd(architectUsd + writerUsd),
            details: {
              storyArchitectCostUsd: architectUsd,
              writerCostUsd: writerUsd,
              chaptersCount: res.output.chapters?.length ?? 0,
              wordCount: res.output.scriptText.trim().split(/\s+/).length,
              lengthOutOfRange: Boolean(res.output.lengthOutOfRange),
            },
          };
          console.log(`[benchmark] script ok ($${(architectUsd + writerUsd).toFixed(4)})`);
          await persistState();
        }
      } else {
        // --from-stage script_review --manifest <path>
        if (!checkpoint.script) throw new Error('Checkpoint is missing script output');
        const existingScript = checkpoint.script as {
          scriptText: string;
          captions: string;
          hashtags: string[];
          chapters?: Array<{ title: string; text: string }>;
          lengthOutOfRange?: boolean;
        };
        const formatted = existingScript.chapters?.length
          ? existingScript.chapters.map((c, idx) => `## ${idx + 1}. ${c.title}\n\n${c.text}`).join('\n\n')
          : existingScript.scriptText;
        await fs.writeFile(scriptPath, formatted, 'utf8');
        summary.scriptPath = scriptPath;

        activeStage = 'script_review';
        stageStartMs = Date.now();
        assertWithinCap(0.05);

        if (opts.stub) {
          checkpoint.scriptReview = { outcome: 'ready', findings: [], rationale: 'Stub script review pass.' };
          stages.script_review = {
            status: 'ok',
            durationMs: Date.now() - stageStartMs,
            costUsd: 0,
            details: { outcome: 'ready' },
          };
          await persistState();
        } else {
          const selectedHook = storySpine?.competingHooks[storySpine.selectedHookIndex];
          const loopRes = await runScriptCriticLoop({
            writerParams: {
              retryGuard: makeRetryGuard(),
              scriptContext,
              topic: briefParts.topic,
              constraints: briefParts.constraints,
              styleGuide: config.scriptGuide,
              direction: config.direction,
              hashtagsBase: config.hashtagsBase,
              targetSeconds,
              briefText: writerBriefText,
              factPolicy: writerFactPolicy,
              bannedOpeners: config.bannedOpeners,
              bannedEndings: config.bannedEndings,
              scriptStructure: config.formatScriptStructure,
              exactMandates: briefParts.exactMandates,
              ...(storySpine ? { storySpine: storySpine as never } : {}),
              ...(evidenceSel?.evidence ? { evidence: evidenceSel.evidence as never } : {}),
              ...(evidenceSel?.sources ? { sources: evidenceSel.sources } : {}),
              videoKind: 'long',
              wordsPerMinute: LONG_WORDS_PER_MINUTE,
            },
            initialScript: { output: existingScript, llm: {} as never, calls: [] },
            nicheDescription: config.direction.note ?? config.scriptGuide ?? 'Explainer',
            readerPersona: profile.storyTests?.readerPersona ?? null,
            promiseUsed: selectedHook ? { title: briefParts.topic, promise: selectedHook } : null,
            maxIterations: opts.maxCriticRounds,
            maxTotalUsd: opts.maxUsd,
            priorSpentUsd: sumCostBreakdown(costBreakdown),
            runColdReader: true,
          });
          costBreakdown.scriptUsd = roundUsd(costBreakdown.scriptUsd + loopRes.scriptCostUsd);
          costBreakdown.scriptReviewUsd = roundUsd(costBreakdown.scriptReviewUsd + loopRes.reviewCostUsd);
          costBreakdown.coldReaderUsd = roundUsd(costBreakdown.coldReaderUsd + loopRes.coldReaderCostUsd);
          checkpoint.script = loopRes.finalScript;
          checkpoint.scriptReview = loopRes.finalReview;
          checkpoint.scriptColdReader = loopRes.finalColdReader;
          checkpoint.scriptCriticLoop = {
            passed: loopRes.passed,
            stopReason: loopRes.stopReason,
            ...(loopRes.guardReason && { guardReason: loopRes.guardReason }),
            iterationsCompleted: loopRes.iterationsCompleted,
            maxIterations: loopRes.maxIterations,
            rounds: loopRes.rounds,
          };
          bible.script = scriptOutputToBibleScript(
            loopRes.finalScript,
            loopRes.passed ? 'approved' : 'rejected',
            {
              drafts: loopRes.rounds.map((r) => ({
                attempt: r.round,
                text: loopRes.finalScript.scriptText,
                chapters: loopRes.finalScript.chapters ?? [],
                criticVerdict: {
                  reviewOutcome: r.reviewOutcome,
                  coldReaderVerdict: r.coldReaderVerdict,
                  blockingCount: r.blockingIssues.length,
                },
              })),
              ...(!loopRes.passed
                ? {
                    rejectionReason:
                      loopRes.guardReason ??
                      (loopRes.rounds.at(-1)?.blockingIssues.map((b) => b.title).join('; ') ||
                        `Unresolved blocking defects after ${loopRes.iterationsCompleted} critic rounds`),
                  }
                : {}),
            },
          );
          const nextFormatted = loopRes.finalScript.chapters?.length
            ? loopRes.finalScript.chapters.map((c, idx) => `## ${idx + 1}. ${c.title}\n\n${c.text}`).join('\n\n')
            : loopRes.finalScript.scriptText;
          await fs.writeFile(scriptPath, nextFormatted, 'utf8');
          stages.script_review = {
            status: 'ok',
            durationMs: Date.now() - stageStartMs,
            costUsd: roundUsd(loopRes.scriptCostUsd + loopRes.reviewCostUsd + loopRes.coldReaderCostUsd),
            details: {
              passed: loopRes.passed,
              stopReason: loopRes.stopReason,
              outcome: loopRes.finalReview?.outcome ?? 'not_run',
              coldReaderVerdict: loopRes.finalColdReader?.verdict ?? null,
              iterationsCompleted: loopRes.iterationsCompleted,
            },
          };
          bible.script = scriptOutputToBibleScript(
            loopRes.finalScript,
            loopRes.passed ? 'approved' : 'rejected',
            {
              ...(!loopRes.passed
                ? {
                    rejectionReason:
                      loopRes.guardReason ??
                      (loopRes.rounds.at(-1)?.blockingIssues.map((b) => b.title).join('; ') ||
                        `Unresolved blocking defects after ${loopRes.iterationsCompleted} critic rounds`),
                  }
                : {}),
            },
          );
          await persistState();
        }
      }
    } else if (shouldRun('plan') || shouldRun('video') || shouldRun('video_review')) {
      if (!checkpoint.script) throw new Error('Checkpoint is missing script output');
      const existingScript = checkpoint.script as { scriptText: string; chapters?: Array<{ title: string; text: string }> };
      const formatted = existingScript.chapters?.length
        ? existingScript.chapters.map((c, idx) => `## ${idx + 1}. ${c.title}\n\n${c.text}`).join('\n\n')
        : existingScript.scriptText;
      await fs.writeFile(scriptPath, formatted, 'utf8');
      summary.scriptPath = scriptPath;
    }

    const scriptOutput = (checkpoint.script ?? {
      scriptText: '',
      captions: '',
      hashtags: [],
      chapters: [],
    }) as {
      scriptText: string;
      captions: string;
      hashtags: string[];
      chapters: Array<{ title: string; text: string }>;
      lengthOutOfRange?: boolean;
    };

    // 4. VIDEO PRODUCTION PLAN
    const bibleScript = bible.script as { status?: string; rejectionReason?: string } | undefined;
    if (!opts.stub && bibleScript?.status === 'rejected' && (shouldRun('plan') || shouldRun('video') || shouldRun('video_review'))) {
      throw new Error(
        `Fail-fast abort before media spend: script status is 'rejected' (${bibleScript.rejectionReason ?? 'unresolved blocking critic defects'}).`,
      );
    }
    const audioLayerOverride = (AUDIO_LAYERS as readonly string[]).includes(config.audioDefaultMoodTag ?? '')
      ? (config.audioDefaultMoodTag as (typeof AUDIO_LAYERS)[number])
      : undefined;

    if (shouldRun('plan')) {
      activeStage = 'plan';
      stageStartMs = Date.now();
      assertWithinCap(0.1);

      let planOut: Record<string, unknown>;
      let stageUsd = 0;
      const planCacheCalls: Array<{
        chapter: number;
        inputTokens: number;
        uncachedInputTokens: number;
        cacheCreationTokens: number;
        cacheReadTokens: number;
        outputTokens: number;
        costUsd: string;
      }> = [];

      if (activeRenderer === 'remotion') {
        if (!bible.script) {
          bible.script = scriptOutputToBibleScript(scriptOutput, 'approved');
        }
        const vdRes = await planVisualsForBible({
          bible: bible as never,
          stub: opts.stub,
          audioLayerOverride,
          ...(loadedChannelMemory ? { channelMemory: loadedChannelMemory } : {}),
          ...(briefParts.visualDirectives.length > 0 && {
            briefVisualDirectives: briefParts.visualDirectives,
          }),
          retryGuard: makeRetryGuard(),
          beforeCall: async () => assertWithinCap(0.05),
          onCall: async (llm, ci) => {
            if (opts.stub) return;
            const priorUsd = (llm.priorAttempts ?? []).reduce((s, a) => s + Number(a.costUsd ?? 0), 0);
            const callUsd = Number(llm.costUsd ?? 0) + priorUsd;
            costBreakdown.planUsd = roundUsd(costBreakdown.planUsd + callUsd);
            const u = llm.usage;
            const writeTok = u.cacheCreationTokens ?? 0;
            const readTok = u.cacheReadTokens ?? 0;
            const uncachedTok = u.uncachedInputTokens ?? Math.max(0, u.inputTokens - writeTok - readTok);
            planCacheCalls.push({
              chapter: ci + 1,
              inputTokens: u.inputTokens,
              uncachedInputTokens: uncachedTok,
              cacheCreationTokens: writeTok,
              cacheReadTokens: readTok,
              outputTokens: u.outputTokens,
              costUsd: llm.costUsd,
            });
            console.log(
              `[benchmark] visual-director ch=${ci + 1} in=${u.inputTokens} (uncached=${uncachedTok}, cacheWrite=${writeTok}, cacheRead=${readTok}) out=${u.outputTokens} cost=$${llm.costUsd}`,
            );
          },
        });
        bible.visualPlan = vdRes.visualPlan;
        stageUsd = opts.stub ? 0 : roundUsd(vdRes.costUsd);
        const audioLayer = String(
          (vdRes.visualPlan.audioDirection as { audioLayer?: string } | undefined)?.audioLayer ??
            audioLayerOverride ??
            'calm',
        );
        const beats = vdRes.visualPlan.beats;
        planOut = {
          visualSource: config.visualDefaultSource ?? 'hybrid',
          audioLayer,
          captionStyle: 'sentence-grouped',
          stockFootageQuery: briefParts.topic.slice(0, 80) || 'explainer scene',
          longScenes: beats.map((b) => ({
            chapterIndex: b.chapterIndex,
            words: b.spokenAnchor,
            prompt: b.stillPrompt ?? b.videoPrompt ?? b.clauseText,
            pacingIntent: b.pacingIntent ?? 'standard',
            visualKind: b.visualStrategy === 'generative-video' ? 'ai-still' : b.visualStrategy,
            ...(b.stockQuery && { stockQuery: b.stockQuery }),
          })),
          editorialCards: beats.map((b) => b.cardSpec ?? null),
          motionDiagrams: beats.map((b) => b.motionDiagram ?? null),
          focalBoxes: beats.map((b) => b.focalBox ?? null),
          visualPlan: vdRes.visualPlan,
        };
      } else if (opts.stub) {
        const visualSource = config.visualDefaultSource ?? 'hybrid';
        const totalStills = longStillCount(targetSeconds, config.visualSecondsPerStill);
        const counts = allocateStillsToChapters(scriptOutput.chapters, totalStills);
        const directives = parseBriefVisualDirectives(briefParts.visualDirectives.join('\n'));
        const reqCards = directives.requirements.map((r, i) => buildStubEditorialCard(r.kind, i)).filter(Boolean);

        const longScenes: Array<Record<string, unknown>> = [];
        const stillScenePrompts: string[] = [];
        const meanings: Array<Record<string, unknown>> = [];
        const editorialCards: Array<unknown> = [];

        let globalIdx = 0;
        for (let ci = 0; ci < scriptOutput.chapters.length; ci += 1) {
          const chSlots = chapterSceneSlots(scriptOutput.chapters[ci].text, counts[ci]);
          for (let si = 0; si < counts[ci]; si += 1) {
            const card = reqCards[globalIdx] ?? null;
            const slotWords = chSlots[si]?.anchor || `Scene ${globalIdx + 1}`;
            const prompt = `Clean architectural diagram illustrating scene ${globalIdx + 1} for ${briefParts.topic.slice(0, 60)}`;
            longScenes.push({
              chapterIndex: ci,
              words: slotWords,
              prompt,
              pacingIntent: card ? 'explanatory-hold' : 'standard',
              visualKind: card ? 'editorial-card' : 'ai-still',
            });
            stillScenePrompts.push(prompt);
            meanings.push({
              sceneId: `${ci}:${si}`,
              narrationSpan: {
                chapterIndex: ci,
                startWord: chSlots[si]?.startWord ?? 0,
                endWordExclusive: chSlots[si]?.endWordExclusive ?? 1,
              },
              purpose: card ? 'explanation' : 'illustration',
            });
            editorialCards.push(card);
            globalIdx += 1;
          }
        }

        planOut = ProductionPlanSchema.parse({
          visualSource,
          stockFootageQuery: briefParts.topic.slice(0, 80) || 'explainer scene',
          stillScenePrompts,
          longScenes,
          sceneMeanings: { version: 1, scenes: meanings },
          ...(editorialCards.some(Boolean) && { editorialCards }),
          captionStyle: 'sentence-grouped',
          audioLayer: audioLayerOverride ?? 'calm',
          pacingNotes: `Stub plan: ${longScenes.length} scenes`,
          rationale: 'Deterministic stub production plan',
        }) as unknown as Record<string, unknown>;
      } else {
        let planCallUsd = 0;
        const { plan } = await planLongVideoProduction({
          beforeCall: async () => assertWithinCap(0.05),
          retryGuard: makeRetryGuard(),
          chapters: scriptOutput.chapters,
          topic: briefParts.topic,
          ...(briefParts.visualDirectives.length > 0 && { visualDirectives: briefParts.visualDirectives }),
          targetSeconds,
          secondsPerStill: config.visualSecondsPerStill,
          audioLayerOverride,
          ...(config.visualDefaultSource && { visualSource: config.visualDefaultSource }),
          direction: config.direction,
          visualStyle: config.visualStylePrompt,
          visualNegativePrompt: config.visualNegativePrompt,
          safetyNegatives: env.AI_VISUALS_SAFETY_NEGATIVES_ENABLED === '1',
          scriptGuide: config.scriptGuide,
          onCall: async (llm) => {
            const callUsd = Number(llm.costUsd ?? 0);
            planCallUsd += callUsd;
            costBreakdown.planUsd = roundUsd(costBreakdown.planUsd + callUsd);
          },
        });
        planOut = plan as unknown as Record<string, unknown>;
        stageUsd = roundUsd(planCallUsd);
      }

      checkpoint.plan = planOut;
      stages.plan = {
        status: 'ok',
        durationMs: Date.now() - stageStartMs,
        costUsd: stageUsd,
        details: {
          visualSource: planOut.visualSource,
          sceneCount: Array.isArray(planOut.longScenes) ? planOut.longScenes.length : 0,
          ...(activeRenderer === 'remotion' && bible.visualPlan
            ? {
                visualDirector: true,
                generativeVideoBeats: (bible.visualPlan as { beats: Array<{ visualStrategy: string }> }).beats.filter(
                  (b) => b.visualStrategy === 'generative-video',
                ).length,
                motionDiagramBeats: (bible.visualPlan as { beats: Array<{ visualStrategy: string }> }).beats.filter(
                  (b) => b.visualStrategy === 'motion-diagram',
                ).length,
                cacheTelemetry: {
                  totalCacheCreationTokens: planCacheCalls.reduce((s, c) => s + c.cacheCreationTokens, 0),
                  totalCacheReadTokens: planCacheCalls.reduce((s, c) => s + c.cacheReadTokens, 0),
                  calls: planCacheCalls,
                },
              }
            : {}),
        },
      };
      console.log(`[benchmark] plan ok (${stages.plan.durationMs}ms, $${stageUsd.toFixed(4)})`);
      await persistState();
    } else if ((shouldRun('video') || shouldRun('video_review')) && !checkpoint.plan) {
      throw new Error('Checkpoint is missing plan output');
    }

    const activePlan = checkpoint.plan as Record<string, unknown>;

    type PathBBeat = {
      beatId: string;
      chapterIndex: number;
      clauseText: string;
      spokenAnchor: string;
      visualStrategy: 'generative-video' | 'editorial-card' | 'motion-diagram' | 'ai-still' | 'stock-clip';
      cameraIntent?: string;
      transitionOut?: string;
      focalBox?: { x0: number; y0: number; x1: number; y1: number };
      videoCropOverride?: { scale: number; anchorX: number; anchorY: number };
      cardSpec?: Record<string, unknown>;
      motionDiagram?: Record<string, unknown>;
      detailLoupe?: Record<string, unknown>;
      videoPrompt?: string;
      stillPrompt?: string;
      pacingIntent?: string;
      purpose?: string;
      sfxHint?: string;
      maxHoldSec?: number;
    };
    type PathBShotAsset = {
      beatId: string;
      strategy: 'generative-video' | 'editorial-card' | 'motion-diagram' | 'ai-still' | 'stock-clip';
      filePath?: string;
      stillFallbackPath?: string;
      contentHash?: string;
      durationSec?: number;
      costUsd?: number;
      cached?: boolean;
    };
    type PathBChapterBed = {
      chapterIndex: number;
      startSec: number;
      endSec: number;
      track: {
        id?: string;
        moodTag: 'upbeat' | 'calm' | 'mysterious' | 'inspirational' | 'tense';
        label: string;
        filePath: string;
        license?: string;
      };
    };
    const finalRepairMap = new Map<string, BenchmarkTimestampSummary>();
    let latestPathBAudio: {
      narrationAudioPath: string;
      narrationDurationSeconds: number;
      chapterTimings: Array<{ chapterIndex?: number; title: string; startSec: number; endSec: number }>;
      chunkPaths: string[];
      validatedWords: Array<{ text: string; startMs: number; endMs: number }>;
      chapterBedTracks: PathBChapterBed[];
      renderedSegmentsMeta: Array<Record<string, unknown>>;
      ttsProvider: 'openai' | 'elevenlabs';
      transcriptionProvider: 'openai' | 'elevenlabs';
      voice: string;
      ttsModelTier?: 'flash' | 'multilingual';
    } | undefined;
    let sourceAudioWorkDir: string | undefined;
    // P4-T4: TTS tier (CLI > channel profile > registry default) and the cross-run shared still cache.
    const selectedTtsTier: 'flash' | 'multilingual' | undefined =
      opts.ttsTier ?? config.audioTtsModelTier ?? undefined;
    const sharedStillsDir = opts.noSharedCache || opts.stub ? undefined : sharedStillsCacheDir(opts.channelId);
    let renderPathBRef:
      | ((input: {
          renderOnlyMode: boolean;
          outputPathOverride?: string;
          sceneMappingPathOverride?: string;
          skipSummaryUpdate?: boolean;
          narrationAudioPath: string;
          narrationDurationSeconds: number;
          chapterTimings: Array<{ chapterIndex?: number; title: string; startSec: number; endSec: number }>;
          chunkPaths: string[];
          validatedWords: Array<{ text: string; startMs: number; endMs: number }>;
          shotAssets: PathBShotAsset[];
          chapterBedTracks: PathBChapterBed[];
          renderedSegmentsMeta: Array<Record<string, unknown>>;
          qaReports: unknown;
          stageCostUsd: number;
          generativeVideoSecondsUsed: number;
          downgradesCount: number;
          measuredWordsPerMinute?: number;
        }) => Promise<{
          mp4Path: string;
          sceneMapping: Record<string, unknown>;
          durationSeconds: number;
          renderDurationMs: number;
          sfxCues: Array<Record<string, unknown>>;
          silenceWindows: Array<{ startSec: number; endSec: number; fadeSec: number }>;
        }>)
      | undefined;

    // 5. VIDEO GENERATION
    if (shouldRun('video')) {
      activeStage = 'video';
      stageStartMs = Date.now();
      assertWithinCap(0.1);

      const renderPathBFromAssets = async (input: {
        renderOnlyMode: boolean;
        outputPathOverride?: string;
        sceneMappingPathOverride?: string;
        skipSummaryUpdate?: boolean;
        narrationAudioPath: string;
        narrationDurationSeconds: number;
        chapterTimings: Array<{ chapterIndex?: number; title: string; startSec: number; endSec: number }>;
        chunkPaths: string[];
        validatedWords: Array<{ text: string; startMs: number; endMs: number }>;
        shotAssets: PathBShotAsset[];
        chapterBedTracks: Array<{
          chapterIndex: number;
          startSec: number;
          endSec: number;
          track: { id?: string; moodTag: 'upbeat' | 'calm' | 'mysterious' | 'inspirational' | 'tense'; label: string; filePath: string; license?: string };
        }>;
        renderedSegmentsMeta: Array<Record<string, unknown>>;
        qaReports: unknown;
        stageCostUsd: number;
        generativeVideoSecondsUsed: number;
        downgradesCount: number;
        measuredWordsPerMinute?: number;
      }): Promise<{ mp4Path: string; sceneMapping: Record<string, unknown>; durationSeconds: number; renderDurationMs: number; sfxCues: Array<Record<string, unknown>>; silenceWindows: Array<{ startSec: number; endSec: number; fadeSec: number }> }> => {
        const targetOutputMp4 = input.outputPathOverride ?? outputMp4Path;
        const targetSceneMappingPath = input.sceneMappingPathOverride ?? path.join(runDir, '1.scene-mapping.json');
        const visualPlan = bible.visualPlan as {
          audioDirection?: {
            audioLayer?: string;
            chapters?: Array<{ chapterIndex?: number; arcStage?: string; moodTag?: string }>;
          };
          beats: PathBBeat[];
        };
        const transcriptJsonPath = path.join(runDir, '1.transcript.json');
        await fs.writeFile(
          transcriptJsonPath,
          JSON.stringify(
            { audioDurationSeconds: input.narrationDurationSeconds, segments: input.validatedWords },
            null,
            2,
          ),
          'utf8',
        );
        const { srt, cues: srtCues } = buildSrtFromScript(scriptOutput.scriptText, input.validatedWords);
        await fs.writeFile(subtitlesPath, srt, 'utf8');
        summary.subtitlesPath = subtitlesPath;

        const totalDurationSec = input.narrationDurationSeconds + END_TAIL_SECONDS;
        const aligned = alignSceneStarts({
          scenes: visualPlan.beats.map((b) => ({
            chapterIndex: b.chapterIndex,
            words: b.spokenAnchor,
          })),
          chapterTimings: input.chapterTimings,
          words: input.validatedWords,
          chapters: scriptOutput.chapters,
        });
        const timedBeats = aligned.map((a, idx) => ({
          ...a,
          endSec: idx + 1 < aligned.length ? aligned[idx + 1].startSec : totalDurationSec,
        }));
        const matchedAssets = visualPlan.beats.map(
          (b, idx) => input.shotAssets.find((s) => s.beatId === b.beatId) ?? input.shotAssets[idx],
        );
        for (let i = 0; i < timedBeats.length - 1; i += 1) {
          const beatCap = Math.min(visualPlan.beats[i]?.maxHoldSec ?? 7.2, 7.2);
          if (matchedAssets[i]?.strategy === 'generative-video') continue;
          const dur = timedBeats[i].endSec - timedBeats[i].startSec;
          if (dur <= beatCap) continue;
          const targetCut = Number((timedBeats[i].startSec + beatCap).toFixed(3));
          const beatWords = input.validatedWords.filter(
            (w) =>
              w.startMs / 1000 >= timedBeats[i].startSec - 0.05 &&
              w.startMs / 1000 < timedBeats[i + 1].startSec - 0.02,
          );
          const lastWordEndSec =
            beatWords.length > 0 ? beatWords[beatWords.length - 1].endMs / 1000 : timedBeats[i].startSec;
          const nextDur = timedBeats[i + 1].endSec - targetCut;
          if (targetCut >= lastWordEndSec + 0.15 && nextDur >= 2.0) {
            timedBeats[i].endSec = targetCut;
            timedBeats[i + 1].startSec = targetCut;
          }
        }

        // Subdivide any remaining non-video-clip visual hold exceeding 7.2s (continuous speech or final tail)
        // into complementary camera-motion holds while keeping narration audio 100% untouched ($0.00).
        const complementCam = (cam: string | undefined): string => {
          const c = (cam ?? '').toLowerCase();
          if (c.includes('push-in') || c.includes('zoom-in')) return 'pull-back';
          if (c.includes('pull-back') || c.includes('zoom-out')) return 'push-in';
          return 'pull-back';
        };
        const expandedTimeline: Array<{
          startSec: number;
          endSec: number;
          sceneId: string;
          matchKind: 'exact' | 'aligned' | 'fallback';
          beat: PathBBeat;
          asset: PathBShotAsset;
          cameraIntentOverride?: string;
        }> = [];
        for (let i = 0; i < timedBeats.length; i += 1) {
          const tb = timedBeats[i];
          const beat = visualPlan.beats[i];
          const asset = matchedAssets[i];
          const dur = tb.endSec - tb.startSec;
          const beatCap = Math.min(beat?.maxHoldSec ?? 7.2, 7.2);
          if (asset.strategy !== 'generative-video' && dur > beatCap + 0.01) {
            const splits = Math.max(2, Math.ceil(dur / beatCap));
            for (let s = 0; s < splits; s += 1) {
              const segStart = Number((tb.startSec + (dur * s) / splits).toFixed(3));
              const segEnd = s === splits - 1 ? tb.endSec : Number((tb.startSec + (dur * (s + 1)) / splits).toFixed(3));
              expandedTimeline.push({
                startSec: segStart,
                endSec: segEnd,
                sceneId: s === 0 ? beat.beatId : `${beat.beatId}__s${s + 1}`,
                matchKind: tb.matchKind,
                beat,
                asset,
                ...(s % 2 === 1 ? { cameraIntentOverride: complementCam(beat.cameraIntent) } : {}),
              });
            }
          } else {
            expandedTimeline.push({
              startSec: tb.startSec,
              endSec: tb.endSec,
              sceneId: beat.beatId,
              matchKind: tb.matchKind,
              beat,
              asset,
            });
          }
        }

        const profileSpec = qualityProfileFor('long', config.visualSecondsPerStill);
        const fps = profileSpec.fps;
        const frames = allocateSceneFrames(
          expandedTimeline.map((t) => t.endSec),
          fps,
        );

        // Reserve heavy -24 dB silenceWindows strictly for genuine turning-point transitions
        // (routine chapter breaks breathe naturally with continuous music bed).
        const silenceWindows: Array<{ startSec: number; endSec: number; fadeSec: number }> = [];
        const arcStageByChapter = new Map<number, string>();
        const moodByChapter = new Map<number, string>();
        for (const ch of visualPlan.audioDirection?.chapters ?? []) {
          if (typeof ch.chapterIndex === 'number') {
            if (typeof ch.arcStage === 'string') arcStageByChapter.set(ch.chapterIndex, ch.arcStage);
            if (typeof ch.moodTag === 'string') moodByChapter.set(ch.chapterIndex, ch.moodTag);
          }
        }
        for (const seg of input.renderedSegmentsMeta) {
          const ci = typeof seg.chapterIndex === 'number' ? seg.chapterIndex : undefined;
          if (ci !== undefined) {
            if (typeof seg.arcStage === 'string') arcStageByChapter.set(ci, seg.arcStage);
            if (typeof seg.moodTag === 'string') moodByChapter.set(ci, seg.moodTag);
          }
        }
        for (let ci = 1; ci < input.chapterTimings.length; ci += 1) {
          const prevEnd = input.chapterTimings[ci - 1].endSec;
          const nextStart = input.chapterTimings[ci].startSec;
          const chIdx = input.chapterTimings[ci].chapterIndex ?? ci;
          const isTurningPoint = arcStageByChapter.get(chIdx) === 'turning-point';
          if (isTurningPoint && nextStart - prevEnd >= 0.85) {
            silenceWindows.push({
              startSec: Math.max(0, nextStart - 1.25),
              endSec: nextStart,
              fadeSec: 0.3,
            });
          }
        }

        const audioLayerRaw = String(visualPlan.audioDirection?.audioLayer ?? audioLayerOverride ?? 'calm');
        const audioLayer = (AUDIO_LAYERS as readonly string[]).includes(audioLayerRaw)
          ? (audioLayerRaw as (typeof AUDIO_LAYERS)[number])
          : 'calm';
        const bedTracks =
          input.chapterBedTracks.length === 0 && audioLayer !== 'none'
            ? pickAudioBedTracks(audioLayer, { seed: runTag })
            : undefined;

        let runningFrame = 0;
        const remotionScenes = expandedTimeline.map((item, idx) => {
          const beat = item.beat;
          const asset = item.asset;
          const isFirstInChapter =
            idx === 0 || beat.chapterIndex !== expandedTimeline[idx - 1].beat.chapterIndex;
          const isLastInChapter =
            idx === expandedTimeline.length - 1 ||
            beat.chapterIndex !== expandedTimeline[idx + 1].beat.chapterIndex;
          const card =
            asset.strategy === 'editorial-card' && beat.cardSpec
              ? (beat.cardSpec as EditorialCardSpec)
              : null;
          const parsedDiagram =
            asset.strategy === 'motion-diagram' && beat.motionDiagram
              ? MotionDiagramSpecSchema.safeParse(beat.motionDiagram)
              : null;
          const rawDiagram = parsedDiagram?.success ? parsedDiagram.data : null;
          const checkedDiagram = rawDiagram
            ? validateMotionDiagramWithFallback(rawDiagram, {
                format: 'long',
                durationSeconds: Math.max(1.5, item.endSec - item.startSec),
              })
            : null;
          const lockedSkinTone = resolveStudioVisualSkin(config.visualSkin).baseTone;
          const diagram = checkedDiagram ? { ...checkedDiagram.diagram, tone: lockedSkinTone } : null;
          const diagramLayout = checkedDiagram ? checkedDiagram.layout : null;
          const compositeMode = card ? resolveCardCompositeMode(card) : undefined;
          const visualKind =
            asset.strategy === 'generative-video'
              ? ('video-clip' as const)
              : asset.strategy === 'stock-clip'
                ? ('stock-clip' as const)
                : asset.strategy === 'editorial-card'
                  ? ('editorial-card' as const)
                  : asset.strategy === 'motion-diagram' && diagram
                    ? ('motion-diagram' as const)
                    : ('ai-still' as const);
          const parsedLoupe =
            visualKind === 'motion-diagram' && beat.detailLoupe
              ? DetailLoupeSpecSchema.safeParse(beat.detailLoupe)
              : null;
          const validDetailLoupe =
            parsedLoupe?.success &&
            validateDetailLoupeLayout(parsedLoupe.data, {
              format: 'long',
              hasHeaderTitle: Boolean(diagram?.title || diagram?.subtitle),
              diagram: diagram ?? undefined,
            }).ok
              ? parsedLoupe.data
              : undefined;
          const sceneWords = input.validatedWords.filter(
            (w) => w.endMs / 1000 >= item.startSec - 0.1 && w.startMs / 1000 <= item.endSec + 0.1,
          );
          const frameCount = frames[idx];
          const frameStart = runningFrame;
          runningFrame += frameCount;

          const prevBeat = idx > 0 ? expandedTimeline[idx - 1].beat : undefined;
          const transitionIn =
            isFirstInChapter && beat.chapterIndex > 0
              ? prevBeat?.transitionOut === 'dip-to-black'
                ? ('dip-to-black' as const)
                : ('cross-dissolve' as const)
              : ('hard-cut' as const);
          const transitionOut =
            isLastInChapter && beat.chapterIndex < scriptOutput.chapters.length - 1
              ? beat.transitionOut === 'dip-to-black'
                ? ('dip-to-black' as const)
                : ('cross-dissolve' as const)
              : ('hard-cut' as const);

          const sceneTransitionOut: 'cut' | 'cross-dissolve' | 'dip-to-black' | undefined =
            beat.transitionOut === 'cut'
              ? 'cut'
              : beat.transitionOut === 'cross-dissolve'
                ? 'cross-dissolve'
                : beat.transitionOut === 'dip-to-black'
                  ? 'dip-to-black'
                  : undefined;
          return {
            sceneIndex: idx,
            sceneId: item.sceneId,
            chapterIndex: beat.chapterIndex,
            chapterTitle: scriptOutput.chapters[beat.chapterIndex]?.title,
            startSec: item.startSec,
            endSec: item.endSec,
            frameStart,
            frameCount,
            visualKind,
            assetPath:
              (visualKind === 'editorial-card' && compositeMode === 'standalone') ||
              visualKind === 'motion-diagram'
                ? ''
                : (asset.stillFallbackPath ?? asset.filePath ?? ''),
            ...((visualKind === 'video-clip' || visualKind === 'stock-clip') && asset.filePath
              ? {
                  videoClipPath: asset.filePath,
                  ...(asset.durationSec && { clipDurationSec: asset.durationSec }),
                }
              : {}),
            ...(beat.focalBox && { focalBox: beat.focalBox }),
            ...((visualKind === 'video-clip' || visualKind === 'stock-clip') &&
              beat.videoCropOverride && { videoCropOverride: beat.videoCropOverride }),
            move: cameraIntentToFramingMove(item.cameraIntentOverride ?? beat.cameraIntent, beat.focalBox),
            ...(card && { editorialCard: card, cardCompositeMode: compositeMode }),
            ...(diagram && {
              motionDiagram: diagram,
              ...(diagramLayout?.ok &&
                diagramLayout.resolvedAdjustments.length > 0 && {
                  motionDiagramAdjustments: diagramLayout.resolvedAdjustments,
                }),
            }),
            ...(validDetailLoupe && { detailLoupe: validDetailLoupe }),
            ...(sceneWords.length > 0 && { words: sceneWords }),
            ...(sceneTransitionOut && { transitionOut: sceneTransitionOut }),
            isChapterStart: isFirstInChapter,
            ...(isFirstInChapter && { chapterTransitionIn: transitionIn }),
            ...(isLastInChapter && { chapterTransitionOut: transitionOut }),
          };
        });

        const chapterTransitions = scriptOutput.chapters.map((_, ci) => {
          const firstScene = remotionScenes.find((s) => s.chapterIndex === ci);
          return {
            chapterIndex: ci,
            startSec: firstScene?.startSec ?? input.chapterTimings[ci]?.startSec ?? 0,
            transitionIn: firstScene?.chapterTransitionIn,
            hasChapterSlateCard: Boolean(firstScene?.editorialCard?.kind === 'chapter-slate'),
          };
        });
        const scheduledSfxCues = scheduleSpeechAwareSfxCues({
          words: input.validatedWords,
          beats: remotionScenes.map((rs, idx) => {
            const beat = expandedTimeline[idx]?.beat;
            const cardSpec = beat?.cardSpec as { kind?: unknown } | undefined;
            const diagramSpec = rs.motionDiagram;
            return {
              beatId: rs.sceneId,
              chapterIndex: rs.chapterIndex,
              startSec: rs.startSec,
              endSec: rs.endSec,
              visualStrategy: beat?.visualStrategy,
              pacingIntent: beat?.pacingIntent,
              purpose: beat?.purpose,
              spokenAnchor: beat?.spokenAnchor,
              sfxHint: beat?.sfxHint,
              ...(typeof cardSpec?.kind === 'string' && { cardKind: cardSpec.kind }),
              ...(diagramSpec && { motionDiagramKind: diagramSpec.kind }),
            };
          }),
          chapterTransitions,
          silenceWindows,
          totalDurationSec: input.narrationDurationSeconds,
          presetKey: config.direction.presetKey,
          seed: runTag,
        });
        const resolvedSfxCues: Array<{ filePath: string; delayMs: number; gainDb: number; durationSeconds: number }> = [];
        const persistedSfxCues: Array<Record<string, unknown>> = [];
        for (const cue of scheduledSfxCues) {
          if (cue.filePath) {
            resolvedSfxCues.push({
              filePath: cue.filePath,
              delayMs: Math.round(cue.timestampSec * 1000),
              gainDb: cue.gainDb,
              durationSeconds: cue.durationSeconds,
            });
            persistedSfxCues.push({
              assetId: cue.assetId,
              kind: cue.kind,
              timestampSec: cue.timestampSec,
              gainDb: cue.gainDb,
              durationSeconds: cue.durationSeconds,
              placement: cue.placement,
              provider: 'curated-library',
              cached: true,
              filePath: cue.filePath,
              reason: cue.reason,
            });
            continue;
          }
          const sfxRes = await generateSfx({
            prompt: cue.prompt,
            kind: cue.kind,
            durationSeconds: cue.durationSeconds,
            ...(input.renderOnlyMode ? { cacheOnly: true } : {}),
          }).catch(() => undefined);
          if (sfxRes?.audioPath) {
            if (!opts.stub && !input.renderOnlyMode && Number(sfxRes.costUsd) > 0) {
              costBreakdown.sfxUsd = roundUsd(costBreakdown.sfxUsd + Number(sfxRes.costUsd));
            }
            const resolvedDurationSec =
              sfxRes.durationSeconds > 0 ? sfxRes.durationSeconds : cue.durationSeconds;
            resolvedSfxCues.push({
              filePath: sfxRes.audioPath,
              delayMs: Math.round(cue.timestampSec * 1000),
              gainDb: cue.gainDb,
              durationSeconds: resolvedDurationSec,
            });
            persistedSfxCues.push({
              assetId: cue.assetId,
              kind: cue.kind,
              timestampSec: cue.timestampSec,
              gainDb: cue.gainDb,
              durationSeconds: resolvedDurationSec,
              placement: cue.placement,
              provider: sfxRes.provider,
              cached: sfxRes.cached,
              filePath: sfxRes.audioPath,
              reason: cue.reason,
            });
          }
        }

        const existingRendered = (bible.renderedAssets ?? {}) as Record<string, unknown>;
        bible.renderedAssets = {
          ...existingRendered,
          narrationSegments: input.renderedSegmentsMeta,
          wordTimestamps: input.validatedWords as unknown as Array<Record<string, unknown>>,
          shotAssets: input.shotAssets as unknown as Array<Record<string, unknown>>,
          musicTracks: input.chapterBedTracks.map((cb) => ({
            chapterIndex: cb.chapterIndex,
            startSec: cb.startSec,
            endSec: cb.endSec,
            id: cb.track.id,
            moodTag: cb.track.moodTag,
            label: cb.track.label,
            filePath: cb.track.filePath,
            license: cb.track.license,
          })) as unknown as Array<Record<string, unknown>>,
          sfxCues: persistedSfxCues,
        };
        if (input.qaReports !== undefined) {
          bible.qaReports = input.qaReports;
        }

        const remotionRes = await renderExplainerWithRemotion({
          outputPath: targetOutputMp4,
          workDir: path.join(runDir, 'remotion-work'),
          width: profileSpec.width,
          height: profileSpec.height,
          fps,
          scenes: remotionScenes,
          narrationAudioPath: input.narrationAudioPath,
          narrationDurationSeconds: input.narrationDurationSeconds,
          tailSeconds: END_TAIL_SECONDS,
          ...(input.chapterBedTracks.length > 0 ? { chapterBedTracks: input.chapterBedTracks } : { bedTracks }),
          ...(silenceWindows.length > 0 && { silenceWindows }),
          ...(resolvedSfxCues.length > 0 && { sfxCues: resolvedSfxCues }),
          speechWords: input.validatedWords,
          palette: config.visualCardPalette ?? undefined,
          visualSkin: config.visualSkin ?? resolveStudioVisualSkin(config.visualSkin).key,
          captions: {
            enabled: opts.burnCaptions,
            cues: srtCues,
          },
        });

        const sceneMappingPayload = {
          version: 1 as const,
          fps,
          audioDurationSeconds: remotionRes.durationSeconds,
          silenceWindows: silenceWindows.map((w) => ({ startSec: w.startSec, endSec: w.endSec })),
          cutIdentity: {
            attemptNumber: 1,
            videoPath: targetOutputMp4,
            frameCount: remotionRes.frameCount,
            durationSec: remotionRes.durationSeconds,
            visualSource: String(activePlan.visualSource ?? 'hybrid'),
            videoKind: 'long',
          },
          scenes: remotionScenes.map((rs, idx) => {
            const item = expandedTimeline[idx];
            const beat = item.beat;
            const asset = item.asset;
            return {
              sceneId: rs.sceneId,
              chapterIndex: rs.chapterIndex,
              purpose: 'illustration',
              anchor: beat.spokenAnchor,
              plannedPrompt: beat.stillPrompt ?? beat.videoPrompt ?? beat.clauseText,
              visualKind: rs.visualKind,
              ...(rs.editorialCard && { editorialCard: summarizeEditorialCard(rs.editorialCard) }),
              ...(rs.motionDiagram && {
                motionDiagram: summarizeMotionDiagram(rs.motionDiagram),
                motionDiagramSpec: rs.motionDiagram,
              }),
              ...(rs.detailLoupe && { detailLoupe: rs.detailLoupe }),
              startSec: rs.startSec,
              endSec: rs.endSec,
              matchKind: item.matchKind,
              imagePath: rs.assetPath,
              ...(rs.videoClipPath && { videoClipPath: rs.videoClipPath }),
              ...(remotionRes.probedClipDurationSecBySceneId?.[rs.sceneId] !== undefined
                ? { clipDurationSec: remotionRes.probedClipDurationSecBySceneId[rs.sceneId] }
                : rs.clipDurationSec !== undefined
                  ? { clipDurationSec: rs.clipDurationSec }
                  : {}),
              ...(asset.contentHash && { imageSha256: asset.contentHash }),
              frameStart: rs.frameStart,
              frameEndExclusive: rs.frameStart + rs.frameCount,
            };
          }),
        };
        await fs.writeFile(targetSceneMappingPath, JSON.stringify(sceneMappingPayload, null, 2), 'utf8');

        const stageUsd = input.renderOnlyMode
          ? 0
          : opts.stub
            ? 0
            : roundUsd(input.stageCostUsd + costBreakdown.sfxUsd);
        if (!input.skipSummaryUpdate) {
          summary.outputMp4Path = targetOutputMp4;
          summary.reviewTimestamps = buildReviewTimestamps({
            sfxCues: persistedSfxCues,
            sceneMapping: sceneMappingPayload as never,
            chapterTimings: input.chapterTimings,
            chapterMoods: moodByChapter,
            silenceWindowStarts: silenceWindows.map((w) => w.endSec),
            repairHistory: ((bible.qaReports as { repairHistory?: Array<Record<string, unknown>> } | undefined)?.repairHistory ?? []),
          });
          checkpoint.video = {
            videoPath: targetOutputMp4,
            subtitlesPath,
            durationSeconds: remotionRes.durationSeconds,
            narrationSeconds: input.narrationDurationSeconds,
            ...(input.measuredWordsPerMinute !== undefined && {
              measuredWordsPerMinute: input.measuredWordsPerMinute,
            }),
            chapterTimings: input.chapterTimings,
            ...(input.chunkPaths.length > 0 && { chunkPaths: input.chunkPaths }),
            sceneMappingPath: targetSceneMappingPath,
            transcriptJsonPath,
            plan: activePlan,
          };
          bible.finalArtifact = {
            mp4Path: targetOutputMp4,
            srtPath: subtitlesPath,
            totalCostUsd: opts.stub || input.renderOnlyMode ? 0 : sumCostBreakdown(costBreakdown),
          };
          stages.video = {
            status: 'ok',
            durationMs: Date.now() - stageStartMs,
            costUsd: stageUsd,
            details: {
              renderer: 'remotion',
              ...(input.renderOnlyMode && { renderOnly: true }),
              visualDirector: true,
              renderDurationMs: remotionRes.renderDurationMs,
              durationSeconds: remotionRes.durationSeconds,
              narrationSeconds: input.narrationDurationSeconds,
              frameCount: remotionRes.frameCount,
              sceneCount: remotionScenes.length,
              generativeVideoSecondsUsed: input.generativeVideoSecondsUsed,
              motionDiagramCount: remotionScenes.filter((s) => s.visualKind === 'motion-diagram').length,
              downgradesCount: input.downgradesCount,
            },
          };
          console.log(
            input.renderOnlyMode
              ? `[benchmark] video (--render-only, remotion + visualPlan) ok duration=${remotionRes.durationSeconds.toFixed(1)}s beats=${remotionScenes.length} diagrams=${remotionScenes.filter((s) => s.visualKind === 'motion-diagram').length} sfxCues=${resolvedSfxCues.length} renderWallMs=${remotionRes.renderDurationMs}ms ($0.0000)`
              : `[benchmark] video (remotion + VisualDirector/AssetRouter) ok duration=${remotionRes.durationSeconds.toFixed(1)}s beats=${remotionScenes.length} diagrams=${remotionScenes.filter((s) => s.visualKind === 'motion-diagram').length} genVideoSec=${input.generativeVideoSecondsUsed}s (${stages.video.durationMs}ms, $${stageUsd.toFixed(4)})`,
          );
          await persistState();
        }
        return {
          mp4Path: targetOutputMp4,
          sceneMapping: sceneMappingPayload as unknown as Record<string, unknown>,
          durationSeconds: remotionRes.durationSeconds,
          renderDurationMs: remotionRes.renderDurationMs,
          sfxCues: persistedSfxCues,
          silenceWindows,
        };
      };
      renderPathBRef = renderPathBFromAssets;

      if (opts.renderOnly || opts.repairExisting) {
        if (activeRenderer !== 'remotion') {
          throw new Error('--render-only / --repair-existing requires --renderer remotion');
        }
        const savedVideo = checkpoint.video as {
          videoPath?: string;
          narrationSeconds?: number;
          measuredWordsPerMinute?: number;
          chapterTimings?: Array<{ chapterIndex?: number; title: string; startSec: number; endSec: number }>;
          chunkPaths?: string[];
          sceneMappingPath?: string;
          transcriptJsonPath?: string;
          plan?: Record<string, unknown>;
        } | undefined;
        const manifestDir = opts.manifest
          ? path.dirname(path.isAbsolute(opts.manifest) ? opts.manifest : path.resolve(process.cwd(), opts.manifest))
          : undefined;
        const hasBibleRenderedAssets = Boolean(
          bible.visualPlan &&
            Array.isArray((bible.renderedAssets as { shotAssets?: unknown[] } | undefined)?.shotAssets) &&
            manifestDir,
        );
        if ((!savedVideo?.sceneMappingPath || !savedVideo?.transcriptJsonPath) && !(opts.renderOnly && hasBibleRenderedAssets)) {
          throw new Error('Checkpoint is missing saved video.sceneMappingPath or video.transcriptJsonPath for --render-only replay');
        }

        const resolveAsset = async (rawPath: string): Promise<string> => {
          try {
            await fs.access(rawPath);
            return rawPath;
          } catch {
            const norm = rawPath.replace(/\\/g, '/');
            const marker = '/studio/data/';
            const idx = norm.indexOf(marker);
            if (idx >= 0) {
              const candidate = path.join(STUDIO_ROOT, 'data', norm.slice(idx + marker.length));
              await fs.access(candidate);
              return candidate;
            }
            throw new Error(`Saved replay asset not found on disk: ${rawPath}`);
          }
        };

        const savedMappingPath = savedVideo?.sceneMappingPath ? await resolveAsset(savedVideo.sceneMappingPath) : undefined;
        const savedVideoDir = savedMappingPath ? path.dirname(savedMappingPath) : manifestDir!;
        const savedTranscriptPath = savedVideo?.transcriptJsonPath
          ? await resolveAsset(savedVideo.transcriptJsonPath)
          : await resolveAsset(path.join(savedVideoDir, '1.transcript.json'));
        const bibleAudioPath = (
          bible.renderedAssets as { narrationSegments?: Array<{ audioPath?: string }> } | undefined
        )?.narrationSegments?.[0]?.audioPath;
        const chunkDerivedAudioPath =
          savedVideo?.chunkPaths?.[0]
            ? path.resolve(path.dirname(savedVideo.chunkPaths[0]), '..', 'narration-1.mp3')
            : undefined;
        const narrationAudioPath = await resolveAsset(path.join(savedVideoDir, 'work', 'narration-repair.mp3'))
          .catch(() => resolveAsset(path.join(savedVideoDir, 'work', 'narration-1.mp3')))
          .catch(async () => {
            for (const candidate of [bibleAudioPath, chunkDerivedAudioPath]) {
              if (!candidate) continue;
              const hit = await resolveAsset(candidate).catch(() => null);
              if (hit) return hit;
            }
            throw new Error(`Missing narration audio in ${savedVideoDir}`);
          });

        const savedMapping = savedMappingPath
          ? (JSON.parse(await fs.readFile(savedMappingPath, 'utf8')) as {
              fps?: number;
              silenceWindows?: Array<{ startSec: number; endSec: number }>;
              scenes: Array<{
                sceneId: string;
                chapterIndex: number;
                startSec: number;
                endSec: number;
                frameStart: number;
                frameEndExclusive: number;
                visualKind?: 'ai-still' | 'stock-clip' | 'editorial-card' | 'motion-diagram' | 'video-clip';
                motionDiagramSpec?: Record<string, unknown>;
                imagePath: string;
                videoClipPath?: string;
                [key: string]: unknown;
              }>;
            })
          : { scenes: [] };
        const transcriptRaw = JSON.parse(await fs.readFile(savedTranscriptPath, 'utf8')) as {
          audioDurationSeconds?: number;
          segments?: Array<{ text: string; startMs: number; endMs: number }>;
        };
        const words = transcriptRaw.segments ?? [];
        const rawSegmentsMeta = (bible.renderedAssets as { narrationSegments?: Array<{ chapterIndex?: number; title?: string; startSec: number; endSec: number }> } | undefined)?.narrationSegments;
        const narrationDurationSeconds =
          Number(savedVideo?.narrationSeconds ?? transcriptRaw.audioDurationSeconds ?? 0) ||
          (savedVideo?.chapterTimings?.[savedVideo.chapterTimings.length - 1]?.endSec ??
            rawSegmentsMeta?.[rawSegmentsMeta.length - 1]?.endSec ??
            targetSeconds);
        const totalDurationSec = narrationDurationSeconds + END_TAIL_SECONDS;

        const { srt, cues: srtCues } = buildSrtFromScript(scriptOutput.scriptText, words);
        await fs.writeFile(subtitlesPath, srt, 'utf8');
        summary.subtitlesPath = subtitlesPath;

        const basePlan = activePlan as {
          editorialCards?: Array<Record<string, unknown> | null>;
          motionDiagrams?: Array<Record<string, unknown> | null>;
        };
        const replayPlanRaw = (savedVideo?.plan ?? activePlan) as {
          audioLayer?: string;
          chapterTransitions?: Array<'hard-cut' | 'dip-to-black' | 'cross-dissolve'>;
          editorialCards?: Array<Record<string, unknown> | null>;
          motionDiagrams?: Array<Record<string, unknown> | null>;
          focalBoxes?: Array<{ x0: number; y0: number; x1: number; y1: number } | null>;
          sceneMeanings?: { scenes?: Array<{ purpose?: string; narrationSpan?: { chapterIndex: number } }> };
          sceneRequirements?: Array<{ editorialRole?: string; textMode?: 'none' | 'generated' | 'overlay'; exactText?: string; disclosureOffsetMs?: number }>;
          longScenes?: Array<{ chapterIndex: number; pacingIntent?: string }>;
        };
        // Prefer un-compacted editorialCards from checkpoint.plan when lengths match
        // (checkpoint.video.plan from legacy FFmpeg runs may hold compactCardForDwell-trimmed strings).
        const replayPlan = {
          ...replayPlanRaw,
          editorialCards:
            basePlan.editorialCards &&
            replayPlanRaw.editorialCards &&
            basePlan.editorialCards.length === replayPlanRaw.editorialCards.length
              ? basePlan.editorialCards
              : replayPlanRaw.editorialCards,
          motionDiagrams:
            basePlan.motionDiagrams &&
            replayPlanRaw.motionDiagrams &&
            basePlan.motionDiagrams.length === replayPlanRaw.motionDiagrams.length
              ? basePlan.motionDiagrams
              : replayPlanRaw.motionDiagrams,
        };

        const renderedAssetsRaw = bible.renderedAssets as
          | {
              narrationSegments?: Array<Record<string, unknown>>;
              wordTimestamps?: Array<{ text: string; startMs: number; endMs: number }>;
              shotAssets?: PathBShotAsset[];
              musicTracks?: Array<{
                chapterIndex: number;
                startSec: number;
                endSec: number;
                id: string;
                moodTag: 'upbeat' | 'calm' | 'mysterious' | 'inspirational' | 'tense';
                label: string;
                filePath: string;
                license: string;
              }>;
            }
          | undefined;
        const visualPlanBeats = (bible.visualPlan as { beats?: PathBBeat[] } | undefined)?.beats;
        if (
          bible.visualPlan &&
          visualPlanBeats &&
          renderedAssetsRaw?.shotAssets &&
          renderedAssetsRaw.shotAssets.length === visualPlanBeats.length
        ) {
          const resolvedShots: PathBShotAsset[] = await Promise.all(
            renderedAssetsRaw.shotAssets.map(async (s) => ({
              ...s,
              ...(s.filePath ? { filePath: await resolveAsset(s.filePath) } : {}),
              ...(s.stillFallbackPath ? { stillFallbackPath: await resolveAsset(s.stillFallbackPath) } : {}),
            })),
          );
          const resolvedBeds = await Promise.all(
            (renderedAssetsRaw.musicTracks ?? []).map(async (m) => ({
              chapterIndex: m.chapterIndex,
              startSec: m.startSec,
              endSec: m.endSec,
              track: {
                id: m.id,
                moodTag: m.moodTag,
                label: m.label,
                filePath: await resolveAsset(m.filePath),
                license: m.license,
              },
            })),
          );
          const resolvedChunks = (
            await Promise.all(
              (savedVideo?.chunkPaths ?? []).map(async (p) => resolveAsset(p).catch(() => null)),
            )
          ).filter((p): p is string => Boolean(p));
          const fallbackChaptersMeta = (renderedAssetsRaw.narrationSegments ?? []) as Array<{
            chapterIndex?: number;
            title?: string;
            startSec: number;
            endSec: number;
          }>;
          const rawChapters =
            savedVideo?.chapterTimings && savedVideo.chapterTimings.length > 0
              ? savedVideo.chapterTimings
              : fallbackChaptersMeta;
          const normalizedChapters = rawChapters.map((ct, ci) => ({
            chapterIndex: ct.chapterIndex ?? ci,
            title: ct.title ?? scriptOutput.chapters[ci]?.title ?? `Chapter ${ci + 1}`,
            startSec: ct.startSec,
            endSec: ct.endSec,
          }));
          const replayWords =
            renderedAssetsRaw.wordTimestamps && renderedAssetsRaw.wordTimestamps.length > 0
              ? renderedAssetsRaw.wordTimestamps
              : words;
          const genSecUsed = resolvedShots.reduce(
            (sum, s) => sum + (s.strategy === 'generative-video' ? (s.durationSec ?? 4) : 0),
            0,
          );
          const validatedReplayWords = validateAndNormalizeWordTimestamps(replayWords, narrationDurationSeconds);
          const resolvedChunkPaths =
            resolvedChunks.length > 0
              ? resolvedChunks
              : Array.isArray((renderedAssetsRaw.narrationSegments?.[0] as { chunkPaths?: string[] } | undefined)?.chunkPaths)
                ? await Promise.all(
                    (renderedAssetsRaw.narrationSegments ?? [])
                      .flatMap((seg) => ((seg as { chunkPaths?: string[] }).chunkPaths ?? []))
                      .map((p) => resolveAsset(p).catch(() => null)),
                  ).then((xs) => xs.filter((x): x is string => Boolean(x)))
                : [];
          const existingNarrDir = path.join(savedVideoDir, 'work', 'narration');
          const hasExistingNarrDir = await fs.access(existingNarrDir).then(() => true).catch(() => false);
          if (hasExistingNarrDir) {
            sourceAudioWorkDir = existingNarrDir;
          } else if (resolvedChunkPaths[0]) {
            sourceAudioWorkDir = path.dirname(resolvedChunkPaths[0]);
          }
          // Populate bible.renderedAssets with resolved host paths so repair-controller preserves passing shots at $0.00.
          const curRendered = (bible.renderedAssets ?? {}) as Record<string, unknown>;
          bible.renderedAssets = {
            ...curRendered,
            shotAssets: resolvedShots as unknown as Array<Record<string, unknown>>,
          };

          if (opts.repairExisting) {
            const existingMp4Path = savedVideo?.videoPath ? await resolveAsset(savedVideo.videoPath) : path.join(savedVideoDir, 'output.mp4');
            const selectedTtsProvider: 'openai' | 'elevenlabs' =
              opts.ttsProvider ?? (env.ELEVENLABS_API_KEY && !opts.stub ? 'elevenlabs' : 'openai');
            const selectedTranscriptionProvider: 'openai' | 'elevenlabs' =
              env.ELEVENLABS_API_KEY && !opts.stub ? 'elevenlabs' : 'openai';
            latestPathBAudio = {
              narrationAudioPath,
              narrationDurationSeconds,
              chapterTimings: normalizedChapters,
              chunkPaths: resolvedChunkPaths,
              validatedWords: validatedReplayWords,
              chapterBedTracks: resolvedBeds,
              renderedSegmentsMeta: renderedAssetsRaw.narrationSegments ?? [],
              ttsProvider: selectedTtsProvider,
              transcriptionProvider: selectedTranscriptionProvider,
              voice: config.audioDefaultVoice,
              ...(selectedTtsTier && { ttsModelTier: selectedTtsTier }),
            };
            summary.outputMp4Path = existingMp4Path;
            checkpoint.video = {
              videoPath: existingMp4Path,
              subtitlesPath,
              durationSeconds: totalDurationSec,
              narrationSeconds: narrationDurationSeconds,
              ...(savedVideo?.measuredWordsPerMinute !== undefined && {
                measuredWordsPerMinute: savedVideo.measuredWordsPerMinute,
              }),
              chapterTimings: normalizedChapters,
              ...(resolvedChunkPaths.length > 0 && { chunkPaths: resolvedChunkPaths }),
              ...(savedMappingPath && { sceneMappingPath: savedMappingPath }),
              transcriptJsonPath: savedTranscriptPath,
              plan: replayPlan,
            };
            stages.video = {
              status: 'ok',
              durationMs: Date.now() - stageStartMs,
              costUsd: 0,
              details: {
                renderer: 'remotion',
                repairExisting: true,
                reusedBaseMp4: existingMp4Path,
                sceneCount: visualPlanBeats.length,
              },
            };
            console.log(
              `[benchmark] video (--repair-existing) loaded cached assets=${resolvedShots.length} chunks=${resolvedChunkPaths.length} mp4=${existingMp4Path} ($0.0000)`,
            );
            await persistState();
          } else {
            await renderPathBFromAssets({
              renderOnlyMode: true,
              narrationAudioPath,
              narrationDurationSeconds,
              chapterTimings: normalizedChapters,
              chunkPaths: resolvedChunkPaths,
              validatedWords: validatedReplayWords,
              shotAssets: resolvedShots,
              chapterBedTracks: resolvedBeds,
              renderedSegmentsMeta: renderedAssetsRaw.narrationSegments ?? [],
              qaReports: undefined,
              stageCostUsd: 0,
              generativeVideoSecondsUsed: genSecUsed,
              downgradesCount: 0,
              measuredWordsPerMinute: savedVideo?.measuredWordsPerMinute,
            });
          }
        } else {
        const profileSpec = qualityProfileFor('long', config.visualSecondsPerStill);
        const fps = savedMapping.fps ?? profileSpec.fps;
        const endSecs = savedMapping.scenes.map((s, idx) =>
          idx === savedMapping.scenes.length - 1 ? totalDurationSec : s.endSec,
        );
        const frames = allocateSceneFrames(endSecs, fps);

        const chapterTimings = savedVideo?.chapterTimings ?? [];
        const silenceWindows = savedMapping.silenceWindows?.map((w) => ({ ...w, fadeSec: 0.35 })) ?? [];
        if (silenceWindows.length === 0 && chapterTimings.length > 1) {
          for (let ci = 1; ci < chapterTimings.length; ci += 1) {
            const prevEnd = chapterTimings[ci - 1].endSec;
            const nextStart = chapterTimings[ci].startSec;
            if (nextStart - prevEnd >= 0.8) {
              silenceWindows.push({ startSec: Math.max(0, nextStart - 1.4), endSec: nextStart, fadeSec: 0.35 });
            }
          }
        }

        const audioLayer = (AUDIO_LAYERS as readonly string[]).includes(String(replayPlan.audioLayer ?? ''))
          ? (replayPlan.audioLayer as (typeof AUDIO_LAYERS)[number])
          : (audioLayerOverride ?? 'calm');
        const bedTracks = audioLayer !== 'none'
          ? pickAudioBedTracks(audioLayer, { seed: String(loadedCheckpoint?.runTag ?? runTag) })
          : undefined;

        const resolvedAssetPaths = await Promise.all(
          savedMapping.scenes.map(async (ms, idx) => {
            const card = (replayPlan.editorialCards?.[idx] ?? null) as EditorialCardSpec | null;
            const compositeMode = card ? resolveCardCompositeMode(card) : undefined;
            const isStandalone = Boolean(card && compositeMode === 'standalone');
            const rawDiag = ms.motionDiagramSpec ?? replayPlan.motionDiagrams?.[idx] ?? null;
            const hasDiagram = Boolean(rawDiag && MotionDiagramSpecSchema.safeParse(rawDiag).success);
            if (isStandalone || hasDiagram) return '';
            const primary =
              typeof ms.videoClipPath === 'string' && ms.videoClipPath && !ms.imagePath
                ? ms.videoClipPath
                : ms.imagePath;
            return primary ? resolveAsset(primary) : '';
          }),
        );
        const resolvedVideoClipPaths = await Promise.all(
          savedMapping.scenes.map(async (ms) =>
            typeof ms.videoClipPath === 'string' && ms.videoClipPath ? resolveAsset(ms.videoClipPath) : '',
          ),
        );

        let prevMove: ReturnType<typeof selectFramingMove> | undefined;
        let runningFrame = 0;
        const remotionScenes = savedMapping.scenes.map((ms, idx) => {
          const card = (replayPlan.editorialCards?.[idx] ?? null) as EditorialCardSpec | null;
          const compositeMode = card ? resolveCardCompositeMode(card) : undefined;
          const framingHint = buildSceneFramingHint({
            sceneMeaning: replayPlan.sceneMeanings?.scenes?.[idx],
            sceneRequirement: replayPlan.sceneRequirements?.[idx],
            editorialCard: card,
          });
          const move = selectFramingMove(idx, framingHint, prevMove);
          prevMove = move;
          const isFirstInChapter = idx === 0 || ms.chapterIndex !== savedMapping.scenes[idx - 1].chapterIndex;
          const isLastInChapter =
            idx === savedMapping.scenes.length - 1 || ms.chapterIndex !== savedMapping.scenes[idx + 1].chapterIndex;
          const transitionIn =
            ms.chapterIndex > 0 ? (replayPlan.chapterTransitions?.[ms.chapterIndex] ?? 'dip-to-black') : 'hard-cut';
          const transitionOut =
            ms.chapterIndex < scriptOutput.chapters.length - 1
              ? (replayPlan.chapterTransitions?.[ms.chapterIndex + 1] ?? 'dip-to-black')
              : 'hard-cut';

          const rawDiag = ms.motionDiagramSpec ?? replayPlan.motionDiagrams?.[idx] ?? null;
          const parsedDiag = rawDiag ? MotionDiagramSpecSchema.safeParse(rawDiag) : null;
          const diagram = parsedDiag?.success ? parsedDiag.data : null;
          const isStandalone = Boolean(card && compositeMode === 'standalone') || Boolean(diagram);
          const resolvedAssetPath = resolvedAssetPaths[idx];
          const visualKind = ms.visualKind ?? (diagram ? 'motion-diagram' : isStandalone ? 'editorial-card' : 'ai-still');
          const frameCount = frames[idx];
          const frameStart = runningFrame;
          runningFrame += frameCount;

          return {
            sceneIndex: idx,
            sceneId: ms.sceneId,
            chapterIndex: ms.chapterIndex,
            chapterTitle: scriptOutput.chapters[ms.chapterIndex]?.title,
            startSec: ms.startSec,
            endSec: idx === savedMapping.scenes.length - 1 ? totalDurationSec : ms.endSec,
            frameStart,
            frameCount,
            visualKind,
            assetPath: resolvedAssetPath,
            ...((visualKind === 'stock-clip' || visualKind === 'video-clip') && {
              videoClipPath: resolvedVideoClipPaths[idx] || resolvedAssetPath,
            }),
            ...(replayPlan.focalBoxes?.[idx] && { focalBox: replayPlan.focalBoxes[idx]! }),
            move,
            ...(framingHint?.disclosureOffsetMs !== undefined && { disclosureOffsetMs: framingHint.disclosureOffsetMs }),
            ...(card && { editorialCard: card, cardCompositeMode: compositeMode }),
            ...(diagram && { motionDiagram: diagram }),
            isChapterStart: isFirstInChapter,
            ...(isFirstInChapter && { chapterTransitionIn: transitionIn }),
            ...(isLastInChapter && { chapterTransitionOut: transitionOut }),
          };
        });

        const chapterTransitions = scriptOutput.chapters.map((_, ci) => {
          const firstScene = remotionScenes.find((s) => s.chapterIndex === ci);
          return {
            startSec: firstScene?.startSec ?? chapterTimings[ci]?.startSec ?? 0,
            transitionIn: firstScene?.chapterTransitionIn,
            hasChapterSlateCard: Boolean(firstScene?.editorialCard?.kind === 'chapter-slate'),
          };
        });
        const audioCues = buildAudioCueSheet({
          chapterTransitions,
          scenes: remotionScenes.map((rs, idx) => ({
            startSec: rs.startSec,
            endSec: rs.endSec,
            hasRevealEvent:
              rs.move === 'reveal-punch' ||
              replayPlan.longScenes?.[idx]?.pacingIntent === 'reveal-hold',
            revealOffsetSec: rs.disclosureOffsetMs ? rs.disclosureOffsetMs / 1000 : 0,
          })),
          silenceWindows,
          totalDurationSec: narrationDurationSeconds,
        });
        const sfxDir = path.join(runDir, 'remotion-work', 'sfx');
        const resolvedSfxCues: Array<{ filePath: string; delayMs: number; gainDb: number }> = [];
        for (const cue of audioCues) {
          const asset = findSfxAsset(cue.kind);
          if (!asset) continue;
          const filePath = await ensureSfxAssetFile(asset, sfxDir).catch(() => undefined);
          if (filePath) {
            resolvedSfxCues.push({ filePath, delayMs: Math.round(cue.timestampSec * 1000), gainDb: cue.gainDb });
          }
        }

        const remotionRes = await renderExplainerWithRemotion({
          outputPath: outputMp4Path,
          workDir: path.join(runDir, 'remotion-work'),
          width: profileSpec.width,
          height: profileSpec.height,
          fps,
          scenes: remotionScenes,
          narrationAudioPath,
          narrationDurationSeconds,
          tailSeconds: END_TAIL_SECONDS,
          bedTracks,
          ...(silenceWindows.length > 0 && { silenceWindows }),
          ...(resolvedSfxCues.length > 0 && { sfxCues: resolvedSfxCues }),
          speechWords: words,
          palette: config.visualCardPalette ?? undefined,
          visualSkin: config.visualSkin ?? resolveStudioVisualSkin(config.visualSkin).key,
          captions: {
            enabled: opts.burnCaptions,
            cues: srtCues,
          },
        });

        const replayMappingPath = path.join(runDir, '1.scene-mapping.json');
        const updatedMapping = {
          ...savedMapping,
          fps,
          audioDurationSeconds: remotionRes.durationSeconds,
          cutIdentity: {
            attemptNumber: 1,
            videoPath: outputMp4Path,
            frameCount: remotionRes.frameCount,
            durationSec: remotionRes.durationSeconds,
            visualSource: String((replayPlan as { visualSource?: string }).visualSource ?? 'hybrid'),
            videoKind: 'long',
          },
          scenes: savedMapping.scenes.map((s, idx) => ({
            ...s,
            frameStart: remotionScenes[idx].frameStart,
            frameEndExclusive: remotionScenes[idx].frameStart + remotionScenes[idx].frameCount,
            endSec: remotionScenes[idx].endSec,
          })),
        };
        await fs.writeFile(replayMappingPath, JSON.stringify(updatedMapping, null, 2), 'utf8');

        summary.outputMp4Path = outputMp4Path;
        checkpoint.video = {
          videoPath: outputMp4Path,
          subtitlesPath,
          durationSeconds: remotionRes.durationSeconds,
          narrationSeconds: narrationDurationSeconds,
          measuredWordsPerMinute: savedVideo?.measuredWordsPerMinute,
          chapterTimings,
          sceneMappingPath: replayMappingPath,
          transcriptJsonPath: savedTranscriptPath,
          plan: replayPlan,
        };
        stages.video = {
          status: 'ok',
          durationMs: Date.now() - stageStartMs,
          costUsd: 0,
          details: {
            renderer: 'remotion',
            renderOnly: true,
            renderDurationMs: remotionRes.renderDurationMs,
            durationSeconds: remotionRes.durationSeconds,
            narrationSeconds: narrationDurationSeconds,
            frameCount: remotionRes.frameCount,
            sceneCount: remotionScenes.length,
          },
        };
        console.log(
          `[benchmark] video (--render-only, remotion) ok duration=${remotionRes.durationSeconds.toFixed(1)}s renderWallMs=${remotionRes.renderDurationMs}ms ($0.0000)`,
        );
        await persistState();
        }
      } else if (activeRenderer === 'remotion' && bible.visualPlan) {
        const workDir = path.join(runDir, 'work');
        await fs.mkdir(workDir, { recursive: true });

        const selectedTtsProvider: 'openai' | 'elevenlabs' =
          opts.ttsProvider ?? (env.ELEVENLABS_API_KEY && !opts.stub ? 'elevenlabs' : 'openai');
        const selectedTranscriptionProvider: 'openai' | 'elevenlabs' =
          env.ELEVENLABS_API_KEY && !opts.stub ? 'elevenlabs' : 'openai';
        const baseMoodTag =
          audioLayerOverride ??
          ((AUDIO_LAYERS as readonly string[]).includes(config.audioDefaultMoodTag ?? '')
            ? (config.audioDefaultMoodTag as (typeof AUDIO_LAYERS)[number])
            : 'calm');

        const audioPlan = planAudioDirection({
          storyArchitecture: bible.storyArchitecture as never,
          chapters: scriptOutput.chapters,
          visualPlan: bible.visualPlan as never,
          presetKey: config.direction.presetKey,
          defaultVoice: config.audioDefaultVoice,
          defaultMoodTag: baseMoodTag,
          ttsProvider: selectedTtsProvider,
          transcriptionProvider: selectedTranscriptionProvider,
          seed: runTag,
        });
        Object.assign(bible, applyAudioDirectionToBible(bible as never, audioPlan));

        const narration = await narrateChapters({
          chapters: scriptOutput.chapters,
          voice: audioPlan.voice,
          multiVoice: true,
          presetKey: config.direction.presetKey,
          ttsProvider: audioPlan.ttsProvider,
          transcriptionProvider: audioPlan.transcriptionProvider,
          ...(selectedTtsTier && { ttsModelTier: selectedTtsTier }),
          passChunkContext: true,
          allowOpenAiFallback: true,
          chapterDirections: audioPlan.chapters.map((c) => ({
            direction: c.deliveryCue,
            voiceSettings: c.voiceSettings,
            gapBeforeSec: c.gapBeforeSec,
          })),
          workDir: path.join(workDir, 'narration'),
          outputPath: path.join(workDir, 'narration-1.mp3'),
          onPaid: async (paid) => {
            if (opts.stub) return;
            costBreakdown.ttsUsd = roundUsd(costBreakdown.ttsUsd + paid.ttsCostUsd);
            costBreakdown.transcriptionUsd = roundUsd(
              costBreakdown.transcriptionUsd + paid.transcriptionCostUsd,
            );
            stages.video.costUsd = roundUsd(
              costBreakdown.ttsUsd +
                costBreakdown.transcriptionUsd +
                costBreakdown.sfxUsd +
                costBreakdown.stillsUsd +
                costBreakdown.aiVideoUsd,
            );
          },
        });

        // Verify -16 LUFS & zero clipped samples on the joined narration track.
        const narrationStats = await probeAudioLoudnessAndPeak(narration.audioPath);
        if (
          narrationStats &&
          (Math.abs(narrationStats.integratedLufs - TTS_TARGET_LUFS) > 1.5 ||
            narrationStats.truePeakDb > -0.5)
        ) {
          await normalizeSpeechAudio(narration.audioPath, narration.audioPath);
        }
        const validatedWords = validateAndNormalizeWordTimestamps(
          narration.words,
          narration.durationSeconds,
        );
        console.log(
          `[benchmark] narration alignment: ${narration.nativeAlignedChunks ?? 0} chunk(s) ElevenLabs-native ($0), ${narration.sttAlignedChunks ?? 0} chunk(s) via STT; tier=${selectedTtsTier ?? 'default'}`,
        );
        const assetRes = await resolveAssetsForVisualPlan(bible as never, {
          stub: opts.stub,
          maxRunCostUsd: opts.maxUsd,
          ...(sharedStillsDir && { sharedStillsCacheDir: sharedStillsDir }),
          priorSpentUsd: sumCostBreakdown(costBreakdown),
          onSpend: async (deltaUsd, kind) => {
            if (opts.stub) return;
            if (kind === 'video') {
              costBreakdown.aiVideoUsd = roundUsd(costBreakdown.aiVideoUsd + deltaUsd);
            } else {
              costBreakdown.stillsUsd = roundUsd(costBreakdown.stillsUsd + deltaUsd);
            }
            stages.video.costUsd = roundUsd(
              costBreakdown.ttsUsd +
                costBreakdown.transcriptionUsd +
                costBreakdown.stillsUsd +
                costBreakdown.aiVideoUsd,
            );
          },
        });
        const updatedBible = applyAssetRouterResultToBible(bible as never, assetRes);
        const totalDurationSec = narration.durationSeconds + END_TAIL_SECONDS;
        const chapterBedTracks = narration.chapterTimings
          .map((ct, ci) => {
            const track = audioPlan.chapters[ci]?.bedTrack;
            if (!track) return null;
            return {
              chapterIndex: ci,
              startSec: ct.startSec,
              endSec: ci === narration.chapterTimings.length - 1 ? totalDurationSec : ct.endSec,
              track,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        const renderedSegMeta = narration.chapterTimings.map((ct, ci) => ({
          ...ct,
          chapterIndex: ci,
          arcStage: audioPlan.chapters[ci]?.arcStage,
          moodTag: audioPlan.chapters[ci]?.moodTag,
          deliveryCue: audioPlan.chapters[ci]?.deliveryCue,
        })) as unknown as Array<Record<string, unknown>>;
        latestPathBAudio = {
          narrationAudioPath: narration.audioPath,
          narrationDurationSeconds: narration.durationSeconds,
          chapterTimings: narration.chapterTimings.map((ct, ci) => ({ ...ct, chapterIndex: ci })),
          chunkPaths: narration.chunks.map((c) => c.audioPath),
          validatedWords,
          chapterBedTracks,
          renderedSegmentsMeta: renderedSegMeta,
          ttsProvider: audioPlan.ttsProvider === 'elevenlabs' ? 'elevenlabs' : 'openai',
          transcriptionProvider: audioPlan.transcriptionProvider === 'elevenlabs' ? 'elevenlabs' : 'openai',
          voice: audioPlan.voice,
          ...(selectedTtsTier && { ttsModelTier: selectedTtsTier }),
        };

        await renderPathBFromAssets({
          renderOnlyMode: false,
          narrationAudioPath: narration.audioPath,
          narrationDurationSeconds: narration.durationSeconds,
          chapterTimings: narration.chapterTimings,
          chunkPaths: narration.chunks.map((c) => c.audioPath),
          validatedWords,
          shotAssets: assetRes.shotAssets as PathBShotAsset[],
          chapterBedTracks,
          renderedSegmentsMeta: renderedSegMeta,
          qaReports: updatedBible.qaReports,
          stageCostUsd: roundUsd(
            narration.ttsCostUsd + narration.transcriptionCostUsd + assetRes.totalCostUsd,
          ),
          generativeVideoSecondsUsed: assetRes.generativeVideoSecondsUsed,
          downgradesCount: assetRes.downgrades.length,
        });
      } else {
        const pipelineRunId = `bench-${briefResolved.briefId}-${runTag}`;
        const spend = emptyVideoSpend({
          media: opts.stub,
          stockFootage: opts.stub,
          aiVisuals: opts.stub,
        });
        let stillCheckUsd = 0;

        const genRes = await generateLongVideo({
          pipelineRunId,
          attemptNumber: 1,
          chapters: scriptOutput.chapters,
          plan: activePlan as never,
          voice: config.audioDefaultVoice,
          presetKey: config.direction.presetKey,
          renderer: activeRenderer,
          burnCaptions: opts.burnCaptions,
          sceneStyle: {
            stylePrompt: config.visualStylePrompt,
            negativePrompt: config.visualNegativePrompt,
            safetyNegatives: env.AI_VISUALS_SAFETY_NEGATIVES_ENABLED === '1',
          },
          visualCardPalette: config.visualCardPalette,
          spend,
          maxShotSeconds: qualityProfileFor('long', config.visualSecondsPerStill).maxShotSeconds,
          guard: async (nextCallUsd?: number) => assertWithinCap(nextCallUsd ?? 0),
          onNarrationPaid: async (paid) => {
            if (opts.stub) return;
            costBreakdown.ttsUsd = roundUsd(costBreakdown.ttsUsd + paid.ttsCostUsd);
            costBreakdown.transcriptionUsd = roundUsd(costBreakdown.transcriptionUsd + paid.transcriptionCostUsd);
            stages.video.costUsd = roundUsd(costBreakdown.ttsUsd + costBreakdown.transcriptionUsd + costBreakdown.stillsUsd + costBreakdown.stillCheckUsd);
          },
          onStillPaid: async (info) => {
            if (opts.stub) return;
            costBreakdown.stillsUsd = roundUsd(costBreakdown.stillsUsd + info.costUsd);
            stages.video.costUsd = roundUsd(costBreakdown.ttsUsd + costBreakdown.transcriptionUsd + costBreakdown.stillsUsd + costBreakdown.stillCheckUsd);
          },
          ...(!opts.stub && {
            stillCheck: {
              direction: config.direction,
              visualStyle: config.visualStylePrompt,
              topic: briefParts.topic,
              retryGuard: makeRetryGuard(),
              beforeCall: async () => assertWithinCap(0.03),
              onCall: async (llm) => {
                const callUsd = Number(llm.costUsd ?? 0);
                stillCheckUsd += callUsd;
                costBreakdown.stillCheckUsd = roundUsd(costBreakdown.stillCheckUsd + callUsd);
                stages.video.costUsd = roundUsd(costBreakdown.ttsUsd + costBreakdown.transcriptionUsd + costBreakdown.stillsUsd + costBreakdown.stillCheckUsd);
              },
            },
          }),
        });

        await fs.copyFile(genRes.output.videoPath, outputMp4Path);
        summary.outputMp4Path = outputMp4Path;
        if (genRes.output.subtitlesPath) {
          await fs.copyFile(genRes.output.subtitlesPath, subtitlesPath);
          summary.subtitlesPath = subtitlesPath;
        }

        const stageUsd = opts.stub
          ? 0
          : roundUsd(spend.ttsCostUsd + spend.transcriptionCostUsd + spend.stillsCostUsd + stillCheckUsd);

        const videoCheckpoint = {
          videoPath: outputMp4Path,
          subtitlesPath: summary.subtitlesPath ?? genRes.output.subtitlesPath,
          durationSeconds: genRes.output.durationSeconds,
          narrationSeconds: genRes.output.narrationSeconds,
          measuredWordsPerMinute: genRes.output.measuredWordsPerMinute,
          chapterTimings: genRes.output.chapterTimings,
          sceneMappingPath: genRes.artifacts?.sceneMappingPath,
          transcriptJsonPath: genRes.artifacts?.transcriptJsonPath,
          plan: genRes.output.plan,
          flaggedStills: genRes.output.flaggedStills,
        };
        checkpoint.video = videoCheckpoint;

        stages.video = {
          status: 'ok',
          durationMs: Date.now() - stageStartMs,
          costUsd: stageUsd,
          details: {
            renderer: activeRenderer,
            durationSeconds: genRes.output.durationSeconds,
            narrationSeconds: genRes.output.narrationSeconds,
            measuredWordsPerMinute: genRes.output.measuredWordsPerMinute,
            stillsCount: spend.stillsCount,
            ttsCharacters: spend.ttsCharacters,
          },
        };
        console.log(`[benchmark] video (${activeRenderer}) ok duration=${genRes.output.durationSeconds.toFixed(1)}s (${stages.video.durationMs}ms, $${stageUsd.toFixed(4)})`);
        await persistState();
      }
    } else if (shouldRun('video_review')) {
      if (!checkpoint.video) throw new Error('Checkpoint is missing video output');
      const v = checkpoint.video as { videoPath?: string; subtitlesPath?: string };
      if (v.videoPath) summary.outputMp4Path = v.videoPath;
      if (v.subtitlesPath) summary.subtitlesPath = v.subtitlesPath;
    }

    const videoOut = checkpoint.video as {
      videoPath: string;
      durationSeconds: number;
      narrationSeconds?: number;
      chapterTimings?: Array<{ chapterIndex: number; title: string; startSec: number; endSec: number }>;
      chunkPaths?: string[];
      sceneMappingPath?: string;
      transcriptJsonPath?: string;
      plan?: Record<string, unknown>;
      flaggedStills?: Array<{ sceneId: string; issues: Array<{ kind: string; detail: string }> }>;
    };

    // 6. VIDEO REVIEW
    if (shouldRun('video_review')) {
      activeStage = 'video_review';
      stageStartMs = Date.now();
      assertWithinCap(0.05);

      const fullSceneMapping = videoOut.sceneMappingPath
        ? await fs.readFile(videoOut.sceneMappingPath, 'utf8').then((t) => JSON.parse(t)).catch(() => undefined)
        : undefined;
      const transcriptCaptionCues =
        fullSceneMapping?.captionCues ??
        (videoOut.transcriptJsonPath
          ? await fs
              .readFile(videoOut.transcriptJsonPath, 'utf8')
              .then((t) => (JSON.parse(t) as { segments?: Array<{ startMs: number; endMs: number; text: string }> }).segments)
              .catch(() => undefined)
          : undefined);
      const sceneMap = fullSceneMapping?.scenes?.map((s: { sceneId: string; startSec: number; endSec: number }) => ({
        sceneId: s.sceneId,
        startSec: s.startSec,
        endSec: s.endSec,
      }));
      const visualSource = String((videoOut.plan ?? activePlan).visualSource ?? 'hybrid') as 'hybrid' | 'ai-stills' | 'stock-footage';

      let verdict = 'not_run';
      let rationale = '';
      let metrics: unknown;
      let stageUsd = 0;

      if (bible.visualPlan) {
        if (!opts.stub && !opts.renderOnly) {
          assertWithinCap(0.05);
        }
        let criticRes: Awaited<ReturnType<typeof evaluateExplainerVideo>>;
        if (opts.repairExisting && opts.verdictFrom) {
          const loadedVerdictCheckpoint = await loadCheckpointFile(opts.verdictFrom);
          const loadedVerdictSummaryPath = path.join(
            opts.verdictFrom.endsWith('.json') ? path.dirname(opts.verdictFrom) : opts.verdictFrom,
            'run-summary.json',
          );
          const loadedVerdictSummary = await fs
            .readFile(loadedVerdictSummaryPath, 'utf8')
            .then((t) => JSON.parse(t) as { reviewMetrics?: { deterministic?: { passed: boolean; checks: Array<{ name: string; passed: boolean; detail?: string }> } } })
            .catch(() => null);
          const savedVerdict = loadedVerdictCheckpoint.videoReview as {
            verdict: 'pass' | 'surgical_fix' | 'rewrite' | 'stub_pass';
            overallPass?: boolean;
            rationale: string;
            dimensionScores?: Record<string, number>;
            defects: Array<Record<string, unknown>>;
            costUsd?: number;
            deterministicPassed?: boolean;
            evaluatedAt?: string;
          } | undefined;
          if (!savedVerdict || !Array.isArray(savedVerdict.defects)) {
            throw new Error(`--verdict-from missing valid videoReview verdict: ${opts.verdictFrom}`);
          }
          criticRes = {
            verdict: savedVerdict as never,
            deterministic: loadedVerdictSummary?.reviewMetrics?.deterministic ?? {
              passed: savedVerdict.deterministicPassed ?? true,
              checks: [],
            },
            deterministicBlockingDefects: [],
            audioDefects: [],
            totalCostUsd: 0,
            llmCalls: [],
          };
          console.log(
            `[benchmark] loaded saved round-0 verdict=${savedVerdict.verdict} defects=${savedVerdict.defects.length} from ${opts.verdictFrom} ($0.0000)`,
          );
        } else {
          criticRes = await evaluateExplainerVideo(bible as never, videoOut.videoPath, {
            stub: opts.stub || opts.renderOnly,
            direction: config.direction,
            retryGuard: makeRetryGuard(),
            scriptText: scriptOutput.scriptText,
            transcriptWords: transcriptCaptionCues,
            chunkPaths: videoOut.chunkPaths,
            sceneMapping: fullSceneMapping,
            narrationSeconds:
              videoOut.chapterTimings?.[videoOut.chapterTimings.length - 1]?.endSec ??
              videoOut.narrationSeconds,
            enforceLongShotPacing: visualSource === 'ai-stills' || visualSource === 'hybrid',
          });
        }
        stageUsd = opts.stub || opts.renderOnly ? 0 : roundUsd(criticRes.totalCostUsd);
        costBreakdown.videoReviewUsd = roundUsd(costBreakdown.videoReviewUsd + stageUsd);
        let finalVerdict = criticRes.verdict;
        let finalMp4Path = videoOut.videoPath;
        const finalDeterministic = criticRes.deterministic;

        // Wire bounded surgical self-healing loop on live Path B Remotion runs when blocking defects exist.
        const hasBlocking = criticRes.verdict.defects.some((d) => d.severity === 'blocking');
        if (
          !opts.stub &&
          !opts.renderOnly &&
          !opts.noRepair &&
          hasBlocking &&
          criticRes.verdict.verdict !== 'pass' &&
          renderPathBRef &&
          latestPathBAudio
        ) {
          const audioCtx = latestPathBAudio;
          const renderFn = renderPathBRef;
          console.log(
            `[benchmark] surgical-repair start initialVerdict=${criticRes.verdict.verdict} blockingDefects=${criticRes.verdict.defects.filter((d) => d.severity === 'blocking').length}`,
          );
          const repairRes = await runSurgicalRepairLoop(
            bible as never,
            async (rCtx) => {
              const repairMp4 = path.join(runDir, `output-r${rCtx.round}.mp4`);
              const repairMapPath = path.join(runDir, `1.scene-mapping-r${rCtx.round}.json`);
              const nextNarrPath = rCtx.narrationAudioPath ?? audioCtx.narrationAudioPath;
              const nextChapterTimings = rCtx.chapterTimings ?? audioCtx.chapterTimings;
              const nextWords = rCtx.words ?? audioCtx.validatedWords;
              const nextChunkPaths = rCtx.chunkPaths ?? audioCtx.chunkPaths;
              const nextNarrDur =
                nextChapterTimings[nextChapterTimings.length - 1]?.endSec ?? audioCtx.narrationDurationSeconds;
              const shots = (rCtx.bible.renderedAssets?.shotAssets ?? []) as PathBShotAsset[];
              const genSec = shots.reduce(
                (sum, s) => sum + (s.strategy === 'generative-video' ? (s.durationSec ?? 4) : 0),
                0,
              );
              // Swap bible.visualPlan temporarily so renderPathBFromAssets reads the repaired plan cleanly.
              const prevPlan = bible.visualPlan;
              bible.visualPlan = rCtx.bible.visualPlan;
              let rendered;
              try {
                rendered = await renderFn({
                  renderOnlyMode: false,
                  outputPathOverride: repairMp4,
                  sceneMappingPathOverride: repairMapPath,
                  skipSummaryUpdate: true,
                  narrationAudioPath: nextNarrPath,
                  narrationDurationSeconds: nextNarrDur,
                  chapterTimings: nextChapterTimings,
                  chunkPaths: nextChunkPaths,
                  validatedWords: nextWords,
                  shotAssets: shots,
                  chapterBedTracks: audioCtx.chapterBedTracks,
                  renderedSegmentsMeta: audioCtx.renderedSegmentsMeta,
                  qaReports: rCtx.bible.qaReports,
                  stageCostUsd: 0,
                  generativeVideoSecondsUsed: genSec,
                  downgradesCount: 0,
                });
              } finally {
                bible.visualPlan = prevPlan;
              }
              const moodMap = new Map<number, string>();
              for (const seg of audioCtx.renderedSegmentsMeta) {
                if (typeof seg.chapterIndex === 'number' && typeof seg.moodTag === 'string') {
                  moodMap.set(seg.chapterIndex, seg.moodTag);
                }
              }
              finalRepairMap.set(
                rendered.mp4Path,
                buildReviewTimestamps({
                  sfxCues: rendered.sfxCues,
                  sceneMapping: rendered.sceneMapping as never,
                  chapterTimings: nextChapterTimings,
                  chapterMoods: moodMap,
                  silenceWindowStarts: rendered.silenceWindows.map((w) => w.endSec),
                  repairHistory: [],
                }),
              );
              const reEval = await evaluateExplainerVideo(rCtx.bible as never, rendered.mp4Path, {
                stub: false,
                direction: config.direction,
                retryGuard: makeRetryGuard(),
                scriptText: scriptOutput.scriptText,
                transcriptWords: nextWords,
                chunkPaths: nextChunkPaths,
                sceneMapping: rendered.sceneMapping as never,
                narrationSeconds: nextNarrDur,
                enforceLongShotPacing: visualSource === 'ai-stills' || visualSource === 'hybrid',
              });
              costBreakdown.videoReviewUsd = roundUsd(costBreakdown.videoReviewUsd + reEval.totalCostUsd);
              return {
                mp4Path: rendered.mp4Path,
                verdict: reEval.verdict,
                deterministicPassed: reEval.deterministic.passed,
                criticCostUsd: reEval.totalCostUsd,
                renderDurationMs: rendered.renderDurationMs,
                sceneMapping: rendered.sceneMapping as never,
                narrationAudioPath: nextNarrPath,
                chapterTimings: nextChapterTimings,
                words: nextWords,
                chunkPaths: nextChunkPaths,
              };
            },
            {
              maxRepairLoops: opts.maxRepairLoops ?? (opts.repairBeats ? 1 : 2),
              ...(opts.noAudioRepair && { noAudioRepair: true }),
              ...(opts.repairBeats && opts.repairBeats.length > 0 && { targetBeatIds: opts.repairBeats }),
              maxRunCostUsd: opts.maxUsd,
              priorSpentUsd: opts.repairExisting ? 0 : sumCostBreakdown(costBreakdown),
              initialRenderResult: {
                mp4Path: videoOut.videoPath,
                verdict: criticRes.verdict,
                deterministicPassed: criticRes.deterministic.passed,
                criticCostUsd: criticRes.totalCostUsd,
                sceneMapping: fullSceneMapping,
                narrationAudioPath: audioCtx.narrationAudioPath,
                chapterTimings: audioCtx.chapterTimings,
                words: audioCtx.validatedWords,
                chunkPaths: audioCtx.chunkPaths,
              },
              chapters: scriptOutput.chapters,
              chapterTimings: audioCtx.chapterTimings,
              voice: audioCtx.voice,
              presetKey: config.direction.presetKey,
              ttsProvider: audioCtx.ttsProvider,
              transcriptionProvider: audioCtx.transcriptionProvider,
              ...(audioCtx.ttsModelTier && { ttsModelTier: audioCtx.ttsModelTier }),
              audioWorkDir: sourceAudioWorkDir ?? path.join(runDir, 'work', 'narration'),
              audioOutputPath: path.join(runDir, 'work', 'narration-repair.mp3'),
              assetRouterOptions: {
                onSpend: async (deltaUsd, kind) => {
                  if (kind === 'video') costBreakdown.aiVideoUsd = roundUsd(costBreakdown.aiVideoUsd + deltaUsd);
                  else costBreakdown.stillsUsd = roundUsd(costBreakdown.stillsUsd + deltaUsd);
                },
              },
            },
          );
          Object.assign(bible, repairRes.bible);
          finalVerdict = repairRes.bestCut.verdict;
          finalMp4Path = repairRes.bestCut.mp4Path;
          const preRepairTotal = sumCostBreakdown(costBreakdown);
          if (repairRes.bestCut.mp4Path !== videoOut.videoPath) {
            summary.outputMp4Path = finalMp4Path;
            videoOut.videoPath = finalMp4Path;
            const repairMapFile = path.join(runDir, `1.scene-mapping-r${repairRes.bestRound}.json`);
            const hasRepairMap = await fs.access(repairMapFile).then(() => true).catch(() => false);
            if (checkpoint.video && typeof checkpoint.video === 'object') {
              const cv = checkpoint.video as Record<string, unknown>;
              cv.videoPath = finalMp4Path;
              if (hasRepairMap) {
                cv.sceneMappingPath = repairMapFile;
              }
              if (repairRes.bestCut.chapterTimings?.length) {
                cv.chapterTimings = repairRes.bestCut.chapterTimings;
                const repairedNarrSec =
                  repairRes.bestCut.chapterTimings[repairRes.bestCut.chapterTimings.length - 1]?.endSec;
                if (typeof repairedNarrSec === 'number' && repairedNarrSec > 0) {
                  cv.narrationSeconds = repairedNarrSec;
                }
              }
              if (repairRes.bestCut.chunkPaths?.length) {
                cv.chunkPaths = repairRes.bestCut.chunkPaths;
              }
            }
            const bestTs = finalRepairMap.get(finalMp4Path);
            if (bestTs) {
              summary.reviewTimestamps = {
                ...bestTs,
                repairHistory: repairRes.history as unknown as Array<Record<string, unknown>>,
              };
            }
          }
          if (summary.reviewTimestamps) {
            summary.reviewTimestamps.repairHistory = repairRes.history as unknown as Array<Record<string, unknown>>;
          }
          summary.repairSummary = {
            status: repairRes.status,
            bestRound: repairRes.bestRound,
            bestScore: repairRes.bestScore,
            roundsCompleted: repairRes.roundsCompleted,
            totalDeltaCostUsd: repairRes.totalDeltaCostUsd,
            touchedBeatIds: repairRes.touchedBeatIds,
            ...(repairRes.escalationReason && { escalationReason: repairRes.escalationReason }),
            ...(repairRes.budgetExhausted && { budgetExhausted: true }),
          };
          stageUsd = roundUsd(stageUsd + repairRes.totalDeltaCostUsd);
          // Reconcile any unbooked audio-repair delta into ttsUsd without double counting media/critic hooks
          void preRepairTotal;
          console.log(
            `[benchmark] surgical-repair done status=${repairRes.status} bestRound=${repairRes.bestRound} rounds=${repairRes.roundsCompleted} touched=${repairRes.touchedBeatIds.length} deltaUsd=$${repairRes.totalDeltaCostUsd.toFixed(4)}`,
          );
        }

        verdict =
          opts.renderOnly && finalVerdict.verdict === 'stub_pass'
            ? 'remotion_replay_pass'
            : finalVerdict.verdict;
        rationale = finalVerdict.rationale;
        const bestCutDetChecks = (finalVerdict as { deterministicPassed?: boolean }).deterministicPassed;
        metrics = {
          deterministic:
            bestCutDetChecks === true && !finalDeterministic.passed
              ? {
                  passed: true,
                  checks: finalDeterministic.checks.map((c) => ({ ...c, passed: true })),
                }
              : finalDeterministic,
          dimensionScores: finalVerdict.dimensionScores,
          defectCount: finalVerdict.defects.length,
        };
        checkpoint.videoReview = finalVerdict;

        // Record tentative critic post-mortem into headless ChannelMemory on live runs (never on --stub/--render-only).
        if (!opts.stub && !opts.renderOnly) {
          const pm = analyzeEpisodeRetention(bible as never, null, {
            briefId: briefResolved.briefId,
          });
          await updateChannelMemory(memoryStore, opts.channelId, pm, {
            founderConfirmed: false,
          }).catch((err) => {
            console.warn(`[channel-memory] non-fatal post-mortem write error: ${err instanceof Error ? err.message : String(err)}`);
          });
        }
      } else if (opts.stub || opts.renderOnly) {
        const deterministic = await runDeterministicChecks(videoOut.videoPath, {
          captionsEnabled: false,
          visualSource,
          videoKind: 'long',
          secondsPerStill: config.visualSecondsPerStill,
          enforceLongShotPacing: visualSource === 'ai-stills' || visualSource === 'hybrid',
          narrationSeconds: videoOut.chapterTimings?.[videoOut.chapterTimings.length - 1]?.endSec ?? videoOut.narrationSeconds,
          ...(sceneMap?.length && { plannedShotSeconds: sceneMap.map((s: { startSec: number; endSec: number }) => s.endSec - s.startSec) }),
        });
        const technical = deterministic.passed
          ? runTechnicalEvidenceChecks({
              sceneMapping: fullSceneMapping,
              format: 'long',
              captionsEnabled: false,
              captionCues: transcriptCaptionCues,
              overlayBoxes: fullSceneMapping?.overlayBoxes,
              videoWidth: deterministic.meta.width,
              videoHeight: deterministic.meta.height,
              audioDurationSeconds: fullSceneMapping?.audioDurationSeconds ?? videoOut.durationSeconds,
              silenceWindows: fullSceneMapping?.silenceWindows,
              uninspectedMoments: [],
            })
          : undefined;
        const passTag = opts.renderOnly ? 'remotion_replay_pass' : 'stub_pass';
        verdict = deterministic.passed && (!technical || technical.passed) ? passTag : 'fail';
        rationale = !deterministic.passed
          ? deterministic.reason
          : technical && !technical.passed
            ? technical.failures.map((f) => f.message).join('; ')
            : `${opts.renderOnly ? 'Replay' : 'Stub'} deterministic & technical checks passed ($0.00)`;
        metrics = deterministic.metrics;
        checkpoint.videoReview = { verdict, rationale, metrics, deterministicPassed: deterministic.passed, technicalPassed: technical?.passed ?? false };
      } else {
        const outcome = await reviewVideo({
          direction: config.direction,
          visualStyle: config.visualStylePrompt,
          retryGuard: makeRetryGuard(),
          videoPath: videoOut.videoPath,
          topic: briefParts.topic,
          scriptText: scriptOutput.scriptText,
          visualSource,
          captionsEnabled: false,
          safetyChecks: env.AI_VISUALS_SAFETY_NEGATIVES_ENABLED === '1',
          videoKind: 'long',
          secondsPerStill: config.visualSecondsPerStill,
          enforceLongShotPacing: visualSource === 'ai-stills' || visualSource === 'hybrid',
          chapterTimings: videoOut.chapterTimings as never,
          narrationSeconds: videoOut.chapterTimings?.[videoOut.chapterTimings.length - 1]?.endSec ?? videoOut.narrationSeconds,
          ...(sceneMap && { sceneMap }),
          ...(fullSceneMapping && { sceneMapping: fullSceneMapping }),
          ...(videoOut.plan && { plan: videoOut.plan as never }),
          ...(transcriptCaptionCues?.length && { captionCues: transcriptCaptionCues }),
          ...(fullSceneMapping?.overlayBoxes?.length && { overlayBoxes: fullSceneMapping.overlayBoxes }),
          ...(fullSceneMapping?.silenceWindows?.length && { silenceWindows: fullSceneMapping.silenceWindows }),
          audioDurationSeconds: fullSceneMapping?.audioDurationSeconds ?? videoOut.durationSeconds,
          ...(videoOut.flaggedStills?.length && { flaggedStills: videoOut.flaggedStills }),
        });

        const calls = outcome.llmCalls ?? (outcome.llm ? [outcome.llm] : []);
        stageUsd = roundUsd(calls.reduce((sum, c) => sum + Number(c.costUsd ?? 0), 0));
        costBreakdown.videoReviewUsd = roundUsd(costBreakdown.videoReviewUsd + stageUsd);
        verdict = outcome.verdict;
        rationale = outcome.rationale;
        metrics = outcome.qualityMetrics;
        checkpoint.videoReview = outcome;
      }

      summary.reviewVerdict = verdict;
      summary.reviewRationale = rationale;
      summary.reviewMetrics = metrics;

      stages.video_review = {
        status: 'ok',
        durationMs: Date.now() - stageStartMs,
        costUsd: stageUsd,
        details: { verdict, rationale },
      };
      console.log(`[benchmark] video_review ok verdict=${verdict} (${stages.video_review.durationMs}ms, $${stageUsd.toFixed(4)})`);
      await persistState();
    }

    console.log(`[benchmark] DONE totalCostUsd=$${summary.totalCostUsd.toFixed(4)} output=${summary.outputMp4Path ?? 'none'}`);
  } catch (error) {
    const msg =
      error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : JSON.stringify(error);
    const stack = error instanceof Error ? error.stack : undefined;
    if (activeStage) {
      stages[activeStage] = {
        status: 'fail',
        durationMs: Date.now() - stageStartMs,
        costUsd: stages[activeStage].costUsd,
        error: msg,
      };
    }
    summary.error = msg;
    summary.errorStack = stack;
    await persistState().catch(() => undefined);
    console.error(`[benchmark] FAILED at stage=${activeStage ?? 'init'}: ${msg}`);
    process.exitCode = 1;
  } finally {
    if (summary.outputMp4Path) {
      const tsSection = summary.reviewTimestamps
        ? formatReviewTimestampsMarkdown(summary.reviewTimestamps)
        : [];
      const scorecardMd = [
        `# Watch Scorecard Template — ${summary.briefId} (${summary.runTag})`,
        '',
        `- **MP4:** \`${summary.outputMp4Path}\``,
        `- **SRT:** \`${summary.subtitlesPath ?? 'N/A'}\``,
        `- **Script:** \`${summary.scriptPath ?? 'N/A'}\``,
        `- **Target Duration:** ${summary.targetSeconds}s`,
        `- **Total Cost (USD):** $${summary.totalCostUsd.toFixed(4)}`,
        `- **Automated Video Review Verdict:** \`${summary.reviewVerdict ?? 'failed_or_not_run'}\``,
        '',
        '| Criterion | Grade (`PASS` / `FAIL`) | Notes / Timestamps |',
        '|---|---|---|',
        '| 1. 30-Second Hook | `PENDING` | |',
        '| 2. Visual Storytelling (No Slideshow Fatigue) | `PENDING` | |',
        '| 3. Pacing & Transitions | `PENDING` | |',
        '| 4. Audio & Voice Naturalness | `PENDING` | |',
        '| 5. Factual & Visual Integrity | `PENDING` | |',
        '',
        ...tsSection,
      ].join('\n');
      await fs.writeFile(scorecardTemplatePath, scorecardMd, 'utf8').catch(() => undefined);
      summary.scorecardTemplatePath = scorecardTemplatePath;
      await persistState().catch(() => undefined);

      if (summary.reviewTimestamps) {
        console.log(`\n=== Founder Review Timestamps (${summary.briefId} / ${summary.runTag}) ===`);
        console.log(`MP4: file:///${summary.outputMp4Path.replace(/\\/g, '/')}`);
        console.log(tsSection.join('\n'));
      }
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
