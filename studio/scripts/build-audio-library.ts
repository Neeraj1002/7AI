import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../src/config/env';
import { NonTransientStageError, TransientStageError } from '../src/run-pipeline/retry-with-backoff';
import {
  AUDIO_BEDS_DIR,
  CURATED_MUSIC_SPECS,
  type CuratedMusicCategory,
  type CuratedMusicSpec,
} from '../src/audio-bed/manifest';
import {
  CURATED_SFX_SPECS,
  SFX_LIBRARY_DIR,
  SFX_LIBRARY_NORM_VERSION,
  computeSfxSpecHash,
  validateSfxSpecPromptHygiene,
  type CuratedSfxCategory,
  type CuratedSfxReceipt,
  type CuratedSfxSpec,
} from '../src/audio-bed/sfx-library';
import { mapElevenLabsHttpError } from '../src/media/elevenlabs-client';
import { probeAudioLoudnessAndPeak, probeAudioSeconds } from '../src/media/probe';
import { ELEVENLABS_SFX_MODEL } from '../src/media/registry';

const execFileAsync = promisify(execFile);

const ELEVENLABS_API_BASE = 'https://api.elevenlabs.io/v1';
const REQUEST_TIMEOUT_MS = 120_000;
const CREDITS_PER_SFX_SECOND = 40;
const SFX_TARGET_LUFS = -16;
const SFX_LUFS_TOLERANCE = 1.5;
const SFX_MAX_TRUE_PEAK_DB = -1.0;
const SFX_MIN_MID_BAND_MEAN_DB = -26.0;
const MUSIC_TARGET_SECONDS = 90;
const MUSIC_DURATION_TOLERANCE_RATIO = 0.1;
const MUSIC_MAX_TRUE_PEAK_DB = -1.0;
const MUSIC_NORM_VERSION = 1;
const BRIGHT_RETRY_SUFFIX = ', bright crisp mid-high presence, zero sub-bass rumble';

type Category = CuratedSfxCategory & CuratedMusicCategory;
type KindFilter = 'sfx' | 'music' | 'all';

type CliOptions = {
  category: Category;
  kind: KindFilter;
  dryRun: boolean;
  allowDeferred: boolean;
  reprocessLocal: boolean;
  maxRetries: 0 | 1;
  only: Set<string> | null;
};

type MusicReceipt = {
  id: string;
  category: CuratedMusicCategory;
  moodTag: string;
  presetKeys: string[];
  specHash: string;
  prompt: string;
  musicLengthMs: number;
  forceInstrumental: true;
  model: string;
  seed: number | null;
  normVersion: number;
  license: string;
  durationSeconds: number;
  measuredLufs: number | null;
  midBandMeanDb: number | null;
  truePeakDb: number | null;
  midTrackSilenceCount: number;
  status: 'ok' | 'needs_human_audition';
  createdAt: string;
};

function printUsage(): void {
  console.log(`Usage: npx tsx scripts/build-audio-library.ts [options]
Options:
  --category <explainer|kids-explainer>   Pack category (default: explainer)
  --kind <sfx|music|all>                  Asset kind filter (default: all)
  --only <id1,id2>                        Comma-separated asset IDs
  --max-retries <0|1>                     Max prompt-brightened SFX retries on acoustic gate fail (default: 1)
  --dry-run                               Print plan, explicit durations, and credit estimate with 0 HTTP calls
  --reprocess-local                       Re-run local FFmpeg normalization & gates on cached MP3s ($0 API cost)
  --allow-deferred                        Required to execute deferred categories (kids-explainer)
  --help                                  Show this message`);
}

function parseArgs(argv: string[]): CliOptions {
  let category: Category = 'explainer';
  let kind: KindFilter = 'all';
  let dryRun = false;
  let allowDeferred = false;
  let reprocessLocal = false;
  let maxRetries: 0 | 1 = 1;
  let only: Set<string> | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--reprocess-local') {
      reprocessLocal = true;
    } else if (arg === '--allow-deferred') {
      allowDeferred = true;
    } else if (arg === '--category') {
      const val = argv[++i];
      if (val !== 'explainer' && val !== 'kids-explainer') {
        throw new NonTransientStageError(`Invalid --category '${val ?? ''}'. Expected 'explainer' or 'kids-explainer'.`);
      }
      category = val;
    } else if (arg === '--kind') {
      const val = argv[++i];
      if (val !== 'sfx' && val !== 'music' && val !== 'all') {
        throw new NonTransientStageError(`Invalid --kind '${val ?? ''}'. Expected 'sfx', 'music', or 'all'.`);
      }
      kind = val;
    } else if (arg === '--max-retries') {
      const raw = Number(argv[++i]);
      if (raw !== 0 && raw !== 1) {
        throw new NonTransientStageError(`Invalid --max-retries '${String(raw)}'. Expected 0 or 1.`);
      }
      maxRetries = raw;
    } else if (arg === '--only') {
      const raw = argv[++i] ?? '';
      const ids = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (ids.length === 0) {
        throw new NonTransientStageError('--only requires at least one comma-separated asset ID.');
      }
      only = new Set(ids);
    } else {
      throw new NonTransientStageError(`Unknown flag '${arg}'. Run with --help for usage.`);
    }
  }

  return { category, kind, dryRun, allowDeferred, reprocessLocal, maxRetries, only };
}

function computeMusicSpecHash(spec: CuratedMusicSpec): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        id: spec.id,
        category: spec.category,
        moodTag: spec.moodTag,
        prompt: spec.prompt,
        musicLengthMs: spec.musicLengthMs,
        forceInstrumental: spec.forceInstrumental,
        model: spec.model,
        normVersion: MUSIC_NORM_VERSION,
      }),
    )
    .digest('hex');
}

async function isCachedAssetValid(
  mp3Path: string,
  receiptPath: string,
  expectedSpecHash: string,
  expectedNormVersion: number,
): Promise<boolean> {
  try {
    const st = await fs.stat(mp3Path);
    if (st.size <= 0) return false;
    const raw = JSON.parse(await fs.readFile(receiptPath, 'utf8')) as {
      specHash?: unknown;
      normVersion?: unknown;
      status?: unknown;
    };
    return (
      raw.specHash === expectedSpecHash &&
      raw.normVersion === expectedNormVersion &&
      (raw.status === 'ok' || raw.status === 'needs_human_audition')
    );
  } catch {
    return false;
  }
}

async function measureBroadbandMeanDb(filePath: string): Promise<number | null> {
  try {
    const { stderr } = await execFileAsync(
      env.FFMPEG_PATH,
      ['-hide_banner', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const m = /mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i.exec(stderr);
    if (!m) return null;
    if (m[1] === '-inf') return -120;
    const num = Number(m[1]);
    return Number.isFinite(num) ? num : null;
  } catch {
    return null;
  }
}

async function measureMidBandMeanDb(filePath: string): Promise<number | null> {
  try {
    const { stderr } = await execFileAsync(
      env.FFMPEG_PATH,
      ['-hide_banner', '-i', filePath, '-af', 'highpass=f=200,lowpass=f=5000,volumedetect', '-f', 'null', '-'],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const m = /mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i.exec(stderr);
    if (!m) return null;
    if (m[1] === '-inf') return -120;
    const num = Number(m[1]);
    return Number.isFinite(num) ? num : null;
  } catch {
    return null;
  }
}

async function detectMidTrackSilences(
  filePath: string,
  totalDurationSec: number,
): Promise<{ count: number; trailingCutoffSec: number | null }> {
  const { stderr } = await execFileAsync(
    env.FFMPEG_PATH,
    ['-hide_banner', '-i', filePath, '-af', 'silencedetect=noise=-50dB:d=2.0', '-f', 'null', '-'],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  let count = 0;
  let trailingCutoffSec: number | null = null;
  for (const match of stderr.matchAll(/silence_start:\s*(\d+(?:\.\d+)?)/g)) {
    const start = Number(match[1]);
    if (!Number.isFinite(start) || start <= 1.0) continue;
    if (start >= MUSIC_TARGET_SECONDS * (1 - MUSIC_DURATION_TOLERANCE_RATIO) && start < totalDurationSec - 2.0) {
      trailingCutoffSec = start;
    }
    if (start < Math.max(1.0, totalDurationSec - 2.5)) {
      count += 1;
    }
  }
  return { count, trailingCutoffSec };
}

async function normalizeSfxFile(rawPath: string, outPath: string): Promise<{
  durationSeconds: number;
  measuredLufs: number | null;
  broadbandMeanDb: number | null;
  truePeakDb: number | null;
  midBandMeanDb: number | null;
}> {
  const tmpPass1 = `${outPath}.${process.pid}.${Date.now()}.pass1.mp3`;
  const tmpPass2 = `${outPath}.${process.pid}.${Date.now()}.pass2.mp3`;
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  try {
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      rawPath,
      '-af',
      'highpass=f=120,areverse,silenceremove=start_periods=1:start_silence=0.03:start_threshold=-50dB,areverse,alimiter=level=0:limit=0.75:attack=1:release=30,loudnorm=I=-16:TP=-2.0:LRA=7',
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      tmpPass1,
    ]);

    let finalTemp = tmpPass1;
    let loudness = await probeAudioLoudnessAndPeak(tmpPass1);
    let midBandMeanDb = await measureMidBandMeanDb(tmpPass1);

    // Only apply linear loudness trim when EBU R128 integrated gating succeeded (> -60 LUFS).
    // Very short transients (<0.4s) fall below EBU R128's 400ms integration gate and read -70 LUFS.
    if (loudness && loudness.integratedLufs > -60) {
      let deltaDb = 0;
      if (
        Math.abs(loudness.integratedLufs - SFX_TARGET_LUFS) > SFX_LUFS_TOLERANCE ||
        loudness.truePeakDb > SFX_MAX_TRUE_PEAK_DB
      ) {
        const targetDelta = SFX_TARGET_LUFS - loudness.integratedLufs;
        const tpSafeDelta = -1.8 - loudness.truePeakDb;
        deltaDb = Math.max(-12, Math.min(12, loudness.truePeakDb > SFX_MAX_TRUE_PEAK_DB ? Math.min(targetDelta, tpSafeDelta) : targetDelta));
      } else if (
        midBandMeanDb !== null &&
        midBandMeanDb < SFX_MIN_MID_BAND_MEAN_DB &&
        loudness.integratedLufs > -18 &&
        loudness.truePeakDb < -3.0
      ) {
        // Use remaining allowed -16 + 1.5 LUFS ceiling headroom to maximize mid-band clarity cleanly.
        const maxSafeGain = Math.min(
          SFX_TARGET_LUFS + SFX_LUFS_TOLERANCE - 0.1 - loudness.integratedLufs,
          -2.0 - loudness.truePeakDb,
        );
        if (maxSafeGain > 0.3) {
          deltaDb = maxSafeGain;
        }
      }

      if (Math.abs(deltaDb) > 0.2) {
        await execFileAsync(env.FFMPEG_PATH, [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          tmpPass1,
          '-af',
          `volume=${deltaDb.toFixed(2)}dB,alimiter=level=0:limit=0.75:attack=1:release=30`,
          '-ar',
          '48000',
          '-ac',
          '2',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '192k',
          tmpPass2,
        ]);
        finalTemp = tmpPass2;
        loudness = await probeAudioLoudnessAndPeak(tmpPass2);
        midBandMeanDb = await measureMidBandMeanDb(tmpPass2);
      }
    } else if (loudness && loudness.truePeakDb > SFX_MAX_TRUE_PEAK_DB) {
      const tpDelta = Math.min(-0.5, -1.8 - loudness.truePeakDb);
      await execFileAsync(env.FFMPEG_PATH, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        tmpPass1,
        '-af',
        `volume=${tpDelta.toFixed(2)}dB,alimiter=level=0:limit=0.75:attack=1:release=30`,
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        tmpPass2,
      ]);
      finalTemp = tmpPass2;
      loudness = await probeAudioLoudnessAndPeak(tmpPass2);
      midBandMeanDb = await measureMidBandMeanDb(tmpPass2);
    }

    await fs.rename(finalTemp, outPath);
    const [durationSeconds, broadbandMeanDb] = await Promise.all([
      probeAudioSeconds(outPath),
      measureBroadbandMeanDb(outPath),
    ]);

    return {
      durationSeconds: Number(durationSeconds.toFixed(3)),
      measuredLufs: loudness ? Number(loudness.integratedLufs.toFixed(2)) : null,
      broadbandMeanDb: broadbandMeanDb !== null ? Number(broadbandMeanDb.toFixed(2)) : null,
      truePeakDb: loudness ? Number(loudness.truePeakDb.toFixed(2)) : null,
      midBandMeanDb: midBandMeanDb !== null ? Number(midBandMeanDb.toFixed(2)) : null,
    };
  } finally {
    await fs.unlink(tmpPass1).catch(() => undefined);
    await fs.unlink(tmpPass2).catch(() => undefined);
  }
}

async function normalizeMusicFile(rawPath: string, outPath: string): Promise<{
  durationSeconds: number;
  measuredLufs: number | null;
  truePeakDb: number | null;
  midBandMeanDb: number | null;
  midTrackSilenceCount: number;
}> {
  const tmpTrimmed = `${outPath}.${process.pid}.${Date.now()}.trimmed.wav`;
  const tmpPass1 = `${outPath}.${process.pid}.${Date.now()}.pass1.mp3`;
  const tmpPass2 = `${outPath}.${process.pid}.${Date.now()}.pass2.mp3`;
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  try {
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      rawPath,
      '-af',
      'silenceremove=start_periods=1:start_threshold=-55dB,areverse,silenceremove=start_periods=1:start_threshold=-55dB,areverse',
      '-ar',
      '48000',
      '-ac',
      '2',
      tmpTrimmed,
    ]);

    let trimmedDuration = await probeAudioSeconds(tmpTrimmed);
    const silCheck = await detectMidTrackSilences(tmpTrimmed, trimmedDuration);
    if (silCheck.trailingCutoffSec !== null) {
      trimmedDuration = silCheck.trailingCutoffSec;
    }

    const fadeOutStart = Math.max(0.5, Number((trimmedDuration - 0.5).toFixed(3)));
    const filterChain = [
      ...(silCheck.trailingCutoffSec !== null ? [`atrim=0:${trimmedDuration.toFixed(3)}`] : []),
      'equalizer=f=1600:t=q:w=0.9:g=-2.5',
      'loudnorm=I=-18:TP=-2.0:LRA=11',
      'alimiter=level=0:limit=0.75:attack=2:release=50',
      'afade=t=in:st=0:d=0.15',
      `afade=t=out:st=${fadeOutStart}:d=0.5`,
    ].join(',');

    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      tmpTrimmed,
      '-af',
      filterChain,
      '-ar',
      '48000',
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '192k',
      tmpPass1,
    ]);

    let finalTemp = tmpPass1;
    let loudness = await probeAudioLoudnessAndPeak(tmpPass1);
    if (
      loudness &&
      loudness.integratedLufs > -60 &&
      (Math.abs(loudness.integratedLufs - -18) > 1.5 || loudness.truePeakDb > MUSIC_MAX_TRUE_PEAK_DB)
    ) {
      const targetDelta = -18 - loudness.integratedLufs;
      const tpSafeDelta = -1.8 - loudness.truePeakDb;
      const deltaDb = Math.max(-8, Math.min(8, loudness.truePeakDb > MUSIC_MAX_TRUE_PEAK_DB ? Math.min(targetDelta, tpSafeDelta) : targetDelta));
      await execFileAsync(env.FFMPEG_PATH, [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        tmpPass1,
        '-af',
        `volume=${deltaDb.toFixed(2)}dB,alimiter=level=0:limit=0.75:attack=2:release=50`,
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'libmp3lame',
        '-b:a',
        '192k',
        tmpPass2,
      ]);
      finalTemp = tmpPass2;
      loudness = await probeAudioLoudnessAndPeak(tmpPass2);
    }

    await fs.rename(finalTemp, outPath);
    const [durationSeconds, midBandMeanDb] = await Promise.all([
      probeAudioSeconds(outPath),
      measureMidBandMeanDb(outPath),
    ]);
    const finalSilences = await detectMidTrackSilences(outPath, durationSeconds);

    return {
      durationSeconds: Number(durationSeconds.toFixed(3)),
      measuredLufs: loudness ? Number(loudness.integratedLufs.toFixed(2)) : null,
      truePeakDb: loudness ? Number(loudness.truePeakDb.toFixed(2)) : null,
      midBandMeanDb: midBandMeanDb !== null ? Number(midBandMeanDb.toFixed(2)) : null,
      midTrackSilenceCount: finalSilences.count,
    };
  } finally {
    await fs.unlink(tmpTrimmed).catch(() => undefined);
    await fs.unlink(tmpPass1).catch(() => undefined);
    await fs.unlink(tmpPass2).catch(() => undefined);
  }
}

async function runPreflightSubscriptionCheck(
  apiKey: string,
  estimatedCredits: number,
): Promise<{ httpCalls: number }> {
  let res: Response;
  try {
    res = await fetch(`${ELEVENLABS_API_BASE}/user/subscription`, {
      method: 'GET',
      headers: { 'xi-api-key': apiKey },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new TransientStageError('ElevenLabs pre-flight subscription check failed due to network error', error, {
      provider: 'elevenlabs',
    });
  }

  if (res.ok) {
    const sub = (await res.json()) as {
      tier?: string;
      character_count?: number;
      character_limit?: number;
    };
    const used = Number(sub.character_count ?? 0);
    const limit = Number(sub.character_limit ?? 0);
    const remaining = Math.max(0, limit - used);
    console.log(
      `[preflight] ElevenLabs tier=${sub.tier ?? 'unknown'} credits_used=${used} credits_limit=${limit} remaining=${remaining}`,
    );
    if (limit > 0 && remaining < estimatedCredits) {
      throw new NonTransientStageError(
        `ElevenLabs remaining credits (${remaining}) are below estimated Pack spend (${estimatedCredits} credits).`,
        undefined,
        { provider: 'elevenlabs', recoveryKind: 'provider_capacity' },
      );
    }
    return { httpCalls: 1 };
  }

  const bodyText = await res.text().catch(() => '');
  if ((res.status === 401 || res.status === 403) && bodyText.includes('missing_permissions') && bodyText.includes('user_read')) {
    console.warn(
      '[preflight] Scoped ElevenLabs API key lacks user_read permission for /v1/user/subscription; proceeding to direct capability gate (0 retries on HTTP 401/403).',
    );
    return { httpCalls: 1 };
  }

  throw mapElevenLabsHttpError(res.status, bodyText, { provider: 'elevenlabs', endpoint: '/v1/user/subscription' });
}

async function fetchWithTransientRetry(
  url: string,
  init: RequestInit,
  context: Record<string, unknown>,
): Promise<{ buffer: Buffer; httpCalls: number }> {
  let httpCalls = 0;
  const maxTransientAttempts = 3; // initial + up to 2 retries on 429/5xx

  for (let attempt = 1; attempt <= maxTransientAttempts; attempt += 1) {
    httpCalls += 1;
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (error) {
      if (attempt >= maxTransientAttempts) {
        throw new TransientStageError('ElevenLabs request failed due to network/timeout error', error, context);
      }
      await new Promise((r) => setTimeout(r, 1500 * attempt));
      continue;
    }

    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) {
        throw new NonTransientStageError('ElevenLabs returned an empty audio buffer', undefined, context);
      }
      return { buffer: buf, httpCalls };
    }

    const bodyText = await res.text().catch(() => '');
    const mapped = mapElevenLabsHttpError(res.status, bodyText, { ...context });
    if (mapped instanceof NonTransientStageError) {
      // 401 / 403 / 402 / 400: fail immediately with zero retries!
      throw mapped;
    }
    if (attempt >= maxTransientAttempts) {
      throw mapped;
    }
    await new Promise((r) => setTimeout(r, 1500 * attempt));
  }

  throw new TransientStageError('ElevenLabs request exhausted transient retries', undefined, context);
}

function isSfxAcousticGatePassing(stats: {
  durationSeconds?: number;
  measuredLufs: number | null;
  broadbandMeanDb?: number | null;
  truePeakDb: number | null;
  midBandMeanDb: number | null;
}): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const isShortTransient =
    stats.durationSeconds !== undefined &&
    stats.durationSeconds < 0.45 &&
    stats.measuredLufs !== null &&
    stats.measuredLufs <= -60;
  if (isShortTransient) {
    if (
      stats.broadbandMeanDb === undefined ||
      stats.broadbandMeanDb === null ||
      stats.broadbandMeanDb < -24 ||
      stats.broadbandMeanDb > -6
    ) {
      reasons.push(`short-transient broadbandMean=${stats.broadbandMeanDb ?? 'null'} outside [-24, -6] dBFS`);
    }
  } else if (stats.measuredLufs === null || Math.abs(stats.measuredLufs - SFX_TARGET_LUFS) > SFX_LUFS_TOLERANCE) {
    reasons.push(`LUFS=${stats.measuredLufs ?? 'null'} outside -16 ± 1.5`);
  }
  if (stats.truePeakDb === null || stats.truePeakDb > SFX_MAX_TRUE_PEAK_DB) {
    reasons.push(`truePeak=${stats.truePeakDb ?? 'null'} > ${SFX_MAX_TRUE_PEAK_DB} dBTP`);
  }
  if (stats.midBandMeanDb === null || stats.midBandMeanDb < SFX_MIN_MID_BAND_MEAN_DB) {
    reasons.push(`midBandMean=${stats.midBandMeanDb ?? 'null'} < ${SFX_MIN_MID_BAND_MEAN_DB} dB`);
  }
  return { ok: reasons.length === 0, reasons };
}

function isMusicAcousticGatePassing(stats: {
  durationSeconds: number;
  truePeakDb: number | null;
  midTrackSilenceCount: number;
}): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const minDur = MUSIC_TARGET_SECONDS * (1 - MUSIC_DURATION_TOLERANCE_RATIO);
  const maxDur = MUSIC_TARGET_SECONDS * (1 + MUSIC_DURATION_TOLERANCE_RATIO);
  if (stats.durationSeconds < minDur || stats.durationSeconds > maxDur) {
    reasons.push(`duration=${stats.durationSeconds}s outside [${minDur}, ${maxDur}]s`);
  }
  if (stats.truePeakDb === null || stats.truePeakDb > MUSIC_MAX_TRUE_PEAK_DB) {
    reasons.push(`truePeak=${stats.truePeakDb ?? 'null'} > ${MUSIC_MAX_TRUE_PEAK_DB} dBTP`);
  }
  if (stats.midTrackSilenceCount > 0) {
    reasons.push(`midTrackSilenceCount=${stats.midTrackSilenceCount} (>2.0s dead air)`);
  }
  return { ok: reasons.length === 0, reasons };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.category === 'kids-explainer' && !opts.allowDeferred) {
    console.error(
      "[moratorium-guard] Refusing '--category kids-explainer' while Path B moratorium is active. Pass '--allow-deferred' only after P4-T1 lifts the moratorium.",
    );
    process.exit(1);
  }

  const hygieneViolations = validateSfxSpecPromptHygiene();
  if (hygieneViolations.length > 0) {
    throw new NonTransientStageError(`SFX prompt hygiene failed:\n${hygieneViolations.join('\n')}`);
  }

  const sfxSpecs: CuratedSfxSpec[] =
    opts.kind === 'music'
      ? []
      : CURATED_SFX_SPECS.filter(
          (s) => s.category === opts.category && (!opts.only || opts.only.has(s.id)),
        );
  const musicSpecs: CuratedMusicSpec[] =
    opts.kind === 'sfx'
      ? []
      : CURATED_MUSIC_SPECS.filter(
          (m) => m.category === opts.category && (!opts.only || opts.only.has(m.id)),
        );

  if (sfxSpecs.length === 0 && musicSpecs.length === 0) {
    throw new NonTransientStageError(
      `No matching curated assets found for category='${opts.category}', kind='${opts.kind}'.`,
    );
  }

  const pendingSfx: Array<{ spec: CuratedSfxSpec; mp3Path: string; receiptPath: string; specHash: string }> = [];
  const cachedSfxIds: string[] = [];
  for (const spec of sfxSpecs) {
    const mp3Path = path.join(SFX_LIBRARY_DIR, spec.category, `${spec.id}.mp3`);
    const receiptPath = path.join(SFX_LIBRARY_DIR, spec.category, `${spec.id}.json`);
    const specHash = computeSfxSpecHash(spec, ELEVENLABS_SFX_MODEL, SFX_LIBRARY_NORM_VERSION);
    if (await isCachedAssetValid(mp3Path, receiptPath, specHash, SFX_LIBRARY_NORM_VERSION)) {
      cachedSfxIds.push(spec.id);
    } else {
      pendingSfx.push({ spec, mp3Path, receiptPath, specHash });
    }
  }

  const pendingMusic: Array<{ spec: CuratedMusicSpec; mp3Path: string; receiptPath: string; specHash: string }> = [];
  const cachedMusicIds: string[] = [];
  for (const spec of musicSpecs) {
    const mp3Path = path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.mp3`);
    const receiptPath = path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.json`);
    const specHash = computeMusicSpecHash(spec);
    if (await isCachedAssetValid(mp3Path, receiptPath, specHash, MUSIC_NORM_VERSION)) {
      cachedMusicIds.push(spec.id);
    } else {
      pendingMusic.push({ spec, mp3Path, receiptPath, specHash });
    }
  }

  const totalSfxDuration = sfxSpecs.reduce((acc, s) => acc + s.durationSeconds, 0);
  const totalSfxCreditsAll = sfxSpecs.reduce(
    (acc, s) => acc + Math.round(s.durationSeconds * CREDITS_PER_SFX_SECOND),
    0,
  );
  const pendingSfxCredits = pendingSfx.reduce(
    (acc, item) => acc + Math.round(item.spec.durationSeconds * CREDITS_PER_SFX_SECOND),
    0,
  );
  const totalMusicDuration = musicSpecs.reduce((acc, m) => acc + m.musicLengthMs / 1000, 0);

  if (opts.dryRun) {
    console.log(`[dry-run] category=${opts.category} kind=${opts.kind} http_calls=0`);
    console.log(
      `[dry-run] SFX: count=${sfxSpecs.length} cached=${cachedSfxIds.length} pending=${pendingSfx.length} totalDuration=${totalSfxDuration.toFixed(1)}s estCreditsAll=${totalSfxCreditsAll} estCreditsPending=${pendingSfxCredits}`,
    );
    for (const s of sfxSpecs) {
      const state = cachedSfxIds.includes(s.id) ? 'cached' : 'pending';
      console.log(
        `  [sfx] ${s.id.padEnd(26)} kind=${s.kind.padEnd(18)} dur=${s.durationSeconds.toFixed(2)}s infl=${s.promptInfluence.toFixed(2)} estCredits=${Math.round(s.durationSeconds * CREDITS_PER_SFX_SECOND)} status=${state}`,
      );
    }
    console.log(
      `[dry-run] Music: count=${musicSpecs.length} cached=${cachedMusicIds.length} pending=${pendingMusic.length} totalDuration=${totalMusicDuration.toFixed(0)}s (plan-metered /v1/music, force_instrumental=true, music_length_ms=90000)`,
    );
    for (const m of musicSpecs) {
      const state = cachedMusicIds.includes(m.id) ? 'cached' : 'pending';
      console.log(
        `  [music] ${m.id.padEnd(24)} mood=${m.moodTag.padEnd(14)} len=${m.musicLengthMs}ms instrumental=${m.forceInstrumental} status=${state}`,
      );
    }
    return;
  }

  if (opts.reprocessLocal) {
    let reprocessedSfx = 0;
    let reprocessedMusic = 0;
    for (const spec of sfxSpecs) {
      const mp3Path = path.join(SFX_LIBRARY_DIR, spec.category, `${spec.id}.mp3`);
      const receiptPath = path.join(SFX_LIBRARY_DIR, spec.category, `${spec.id}.json`);
      const specHash = computeSfxSpecHash(spec, ELEVENLABS_SFX_MODEL, SFX_LIBRARY_NORM_VERSION);
      const prevReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8')) as CuratedSfxReceipt;
      const tmpCopy = `${mp3Path}.${process.pid}.${Date.now()}.src.mp3`;
      await fs.copyFile(mp3Path, tmpCopy);
      let stats: Awaited<ReturnType<typeof normalizeSfxFile>>;
      try {
        stats = await normalizeSfxFile(tmpCopy, mp3Path);
      } finally {
        await fs.unlink(tmpCopy).catch(() => undefined);
      }
      const gate = isSfxAcousticGatePassing(stats);
      const status: CuratedSfxReceipt['status'] = gate.ok ? 'ok' : 'needs_human_audition';
      const nextReceipt: CuratedSfxReceipt = {
        ...prevReceipt,
        specHash,
        durationSeconds: stats.durationSeconds,
        measuredLufs: stats.measuredLufs,
        midBandMeanDb: stats.midBandMeanDb,
        truePeakDb: stats.truePeakDb,
        status,
      };
      await fs.writeFile(receiptPath, JSON.stringify(nextReceipt, null, 2), 'utf8');
      reprocessedSfx += 1;
      console.log(
        `[reprocess-sfx] ${spec.id} -> status=${status} dur=${stats.durationSeconds}s LUFS=${stats.measuredLufs} midBand=${stats.midBandMeanDb}dB TP=${stats.truePeakDb}dBTP${gate.ok ? '' : ` (${gate.reasons.join('; ')})`}`,
      );
    }
    for (const spec of musicSpecs) {
      const mp3Path = path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.mp3`);
      const receiptPath = path.join(AUDIO_BEDS_DIR, spec.category, `${spec.id}.json`);
      const specHash = computeMusicSpecHash(spec);
      const prevReceipt = JSON.parse(await fs.readFile(receiptPath, 'utf8')) as MusicReceipt;
      const tmpCopy = `${mp3Path}.${process.pid}.${Date.now()}.src.mp3`;
      await fs.copyFile(mp3Path, tmpCopy);
      let stats: Awaited<ReturnType<typeof normalizeMusicFile>>;
      try {
        stats = await normalizeMusicFile(tmpCopy, mp3Path);
      } finally {
        await fs.unlink(tmpCopy).catch(() => undefined);
      }
      const gate = isMusicAcousticGatePassing(stats);
      const status: MusicReceipt['status'] = gate.ok ? 'ok' : 'needs_human_audition';
      const nextReceipt: MusicReceipt = {
        ...prevReceipt,
        specHash,
        durationSeconds: stats.durationSeconds,
        measuredLufs: stats.measuredLufs,
        midBandMeanDb: stats.midBandMeanDb,
        truePeakDb: stats.truePeakDb,
        midTrackSilenceCount: stats.midTrackSilenceCount,
        status,
      };
      await fs.writeFile(receiptPath, JSON.stringify(nextReceipt, null, 2), 'utf8');
      reprocessedMusic += 1;
      console.log(
        `[reprocess-music] ${spec.id} -> status=${status} dur=${stats.durationSeconds}s LUFS=${stats.measuredLufs} midBand=${stats.midBandMeanDb}dB TP=${stats.truePeakDb}dBTP silences=${stats.midTrackSilenceCount}${gate.ok ? '' : ` (${gate.reasons.join('; ')})`}`,
      );
    }
    console.log(`[reprocess-local] done sfx=${reprocessedSfx} music=${reprocessedMusic} http_calls=0`);
    return;
  }

  if (pendingSfx.length === 0 && pendingMusic.length === 0) {
    console.log(
      `[build-audio-library] 100% cached (${cachedSfxIds.length} SFX, ${cachedMusicIds.length} music). http_calls=0 credits_spent=0`,
    );
    return;
  }

  const apiKey = (env.ELEVENLABS_API_KEY ?? '').trim();
  if (!apiKey) {
    throw new NonTransientStageError(
      'ELEVENLABS_API_KEY / ELEVENLABS_KEY is missing; set it in studio/.env.local before fetching.',
      undefined,
      { provider: 'elevenlabs', recoveryKind: 'missing_api_key' },
    );
  }

  let totalHttpCalls = 0;
  let totalCreditsSpent = 0;

  const preflight = await runPreflightSubscriptionCheck(apiKey, pendingSfxCredits);
  totalHttpCalls += preflight.httpCalls;

  let sfxCompleted = 0;
  let sfxAuditionCount = 0;

  for (const item of pendingSfx) {
    const { spec, mp3Path, receiptPath, specHash } = item;
    let prompt = spec.prompt;
    let retriesUsed = 0;
    let finalStats: Awaited<ReturnType<typeof normalizeSfxFile>> | null = null;
    let gatePassed = false;
    let gateReasons: string[] = [];

    for (let attempt = 0; attempt <= opts.maxRetries; attempt += 1) {
      const { buffer, httpCalls } = await fetchWithTransientRetry(
        `${ELEVENLABS_API_BASE}/sound-generation?output_format=mp3_44100_128`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text: prompt,
            model_id: ELEVENLABS_SFX_MODEL,
            prompt_influence: spec.promptInfluence,
            duration_seconds: spec.durationSeconds,
          }),
        },
        { provider: 'elevenlabs', endpoint: '/v1/sound-generation', assetId: spec.id },
      );
      totalHttpCalls += httpCalls;
      totalCreditsSpent += Math.round(spec.durationSeconds * CREDITS_PER_SFX_SECOND);

      const tmpRaw = `${mp3Path}.${process.pid}.${Date.now()}.raw.mp3`;
      await fs.mkdir(path.dirname(mp3Path), { recursive: true });
      await fs.writeFile(tmpRaw, buffer);
      try {
        finalStats = await normalizeSfxFile(tmpRaw, mp3Path);
      } finally {
        await fs.unlink(tmpRaw).catch(() => undefined);
      }

      const gate = isSfxAcousticGatePassing(finalStats);
      gatePassed = gate.ok;
      gateReasons = gate.reasons;
      if (gate.ok) break;

      if (attempt < opts.maxRetries) {
        retriesUsed += 1;
        prompt = `${spec.prompt}${BRIGHT_RETRY_SUFFIX}`;
        console.warn(`[sfx] ${spec.id} failed acoustic gate (${gate.reasons.join('; ')}); retrying once with brightened prompt.`);
      }
    }

    const status: CuratedSfxReceipt['status'] = gatePassed ? 'ok' : 'needs_human_audition';
    if (!gatePassed) {
      sfxAuditionCount += 1;
      console.warn(`[sfx] ${spec.id} marked needs_human_audition (${gateReasons.join('; ')})`);
    } else {
      sfxCompleted += 1;
    }

    const receipt: CuratedSfxReceipt = {
      id: spec.id,
      category: spec.category,
      kind: spec.kind,
      tags: [...spec.tags],
      specHash,
      prompt,
      promptInfluence: spec.promptInfluence,
      durationSeconds: finalStats?.durationSeconds ?? spec.durationSeconds,
      model: ELEVENLABS_SFX_MODEL,
      seed: null,
      normVersion: SFX_LIBRARY_NORM_VERSION,
      license: spec.license,
      measuredLufs: finalStats?.measuredLufs ?? null,
      midBandMeanDb: finalStats?.midBandMeanDb ?? null,
      truePeakDb: finalStats?.truePeakDb ?? null,
      status,
      retriesUsed,
      creditsEstimated: Math.round(spec.durationSeconds * CREDITS_PER_SFX_SECOND) * (1 + retriesUsed),
      createdAt: new Date().toISOString(),
    };
    const tmpReceipt = `${receiptPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpReceipt, JSON.stringify(receipt, null, 2), 'utf8');
    await fs.rename(tmpReceipt, receiptPath);

    console.log(
      `[sfx] ${spec.id} -> status=${status} dur=${receipt.durationSeconds}s LUFS=${receipt.measuredLufs} midBand=${receipt.midBandMeanDb}dB TP=${receipt.truePeakDb}dBTP`,
    );
  }

  let musicCompleted = 0;
  let musicHaltedReason: string | null = null;

  for (const item of pendingMusic) {
    const { spec, mp3Path, receiptPath, specHash } = item;
    try {
      const { buffer, httpCalls } = await fetchWithTransientRetry(
        `${ELEVENLABS_API_BASE}/music?output_format=mp3_44100_128`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            prompt: spec.prompt,
            model_id: spec.model,
            music_length_ms: spec.musicLengthMs,
            force_instrumental: spec.forceInstrumental,
          }),
        },
        { provider: 'elevenlabs', endpoint: '/v1/music', assetId: spec.id },
      );
      totalHttpCalls += httpCalls;

      const tmpRaw = `${mp3Path}.${process.pid}.${Date.now()}.raw.mp3`;
      await fs.mkdir(path.dirname(mp3Path), { recursive: true });
      await fs.writeFile(tmpRaw, buffer);
      let stats: Awaited<ReturnType<typeof normalizeMusicFile>>;
      try {
        stats = await normalizeMusicFile(tmpRaw, mp3Path);
      } finally {
        await fs.unlink(tmpRaw).catch(() => undefined);
      }

      const gate = isMusicAcousticGatePassing(stats);
      const status: MusicReceipt['status'] = gate.ok ? 'ok' : 'needs_human_audition';
      if (!gate.ok) {
        console.warn(`[music] ${spec.id} marked needs_human_audition (${gate.reasons.join('; ')})`);
      }
      musicCompleted += 1;

      const receipt: MusicReceipt = {
        id: spec.id,
        category: spec.category,
        moodTag: spec.moodTag,
        presetKeys: [...spec.presetKeys],
        specHash,
        prompt: spec.prompt,
        musicLengthMs: spec.musicLengthMs,
        forceInstrumental: spec.forceInstrumental,
        model: spec.model,
        seed: null,
        normVersion: MUSIC_NORM_VERSION,
        license: spec.license,
        durationSeconds: stats.durationSeconds,
        measuredLufs: stats.measuredLufs,
        midBandMeanDb: stats.midBandMeanDb,
        truePeakDb: stats.truePeakDb,
        midTrackSilenceCount: stats.midTrackSilenceCount,
        status,
        createdAt: new Date().toISOString(),
      };
      const tmpReceipt = `${receiptPath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpReceipt, JSON.stringify(receipt, null, 2), 'utf8');
      await fs.rename(tmpReceipt, receiptPath);

      console.log(
        `[music] ${spec.id} -> status=${status} dur=${receipt.durationSeconds}s LUFS=${receipt.measuredLufs} midBand=${receipt.midBandMeanDb}dB TP=${receipt.truePeakDb}dBTP silences=${receipt.midTrackSilenceCount}`,
      );
    } catch (error) {
      if (
        error instanceof NonTransientStageError &&
        (error.context?.statusCode === 401 || error.context?.statusCode === 403 || error.context?.recoveryKind === 'auth_failed')
      ) {
        // Count the failed /v1/music probe call without retrying!
        totalHttpCalls += 1;
        musicHaltedReason = error.message;
        console.error(`[music] Halting /v1/music immediately without retrying (${error.message}).`);
        break;
      }
      throw error;
    }
  }

  console.log(
    `[summary] category=${opts.category} http_calls=${totalHttpCalls} sfx_cached=${cachedSfxIds.length} sfx_ok=${sfxCompleted} sfx_audition=${sfxAuditionCount} music_cached=${cachedMusicIds.length} music_ok=${musicCompleted} est_sfx_credits=${totalCreditsSpent}${musicHaltedReason ? ` music_halted="${musicHaltedReason}"` : ''}`,
  );

  if (musicHaltedReason && opts.kind === 'music') {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
