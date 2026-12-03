import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import type { VisualSource } from '../video-generation/plan';
import {
  QUALITY_SPEC,
  SHORT_PROFILE,
  qualityProfileFor,
  type QualityProfile,
  QUALITY_ROW_KEYS,
  type QualityMetrics,
  type QualityRow,
  type QualityRows,
  type QualitySpec,
} from '../video-generation/quality-spec';
import { LONG_LENGTH_HARD_TOLERANCE } from '../script-generation/long-form';

// Sprint 4 Task 8 (R7) — deterministic quality measurement. Zero LLM cost.
// Everything is measured against the same QUALITY_SPEC the renderer (R1-R6)
// builds toward. Only HARD failures block (see hardFailureReason); everything
// else is recorded and shown to the human approver at Gate 2. A deterministic
// renderer issue won't fix itself on a regen, so blocking on soft metrics would
// just burn the regen budget.

const execFileAsync = promisify(execFile);
// ffmpeg writes filter stats to stderr and its null muxer produces no file.
const MAX_BUFFER = 64 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Pure parsers / evaluators (unit-tested)
// ---------------------------------------------------------------------------

export function parseEbur128Summary(stderr: string): { integratedLufs: number | null; truePeakDb: number | null } {
  const idx = stderr.lastIndexOf('Summary:');
  const tail = idx >= 0 ? stderr.slice(idx) : stderr;
  const i = /\bI:\s+(-?\d+(?:\.\d+)?|-inf)\s+LUFS/.exec(tail);
  const p = /\bPeak:\s+(-?\d+(?:\.\d+)?|-inf)\s+dBFS/.exec(tail);
  const num = (m: RegExpExecArray | null): number | null => {
    if (!m) return null;
    return m[1] === '-inf' ? -120 : parseFloat(m[1]);
  };
  return { integratedLufs: num(i), truePeakDb: num(p) };
}

export function parseSceneCutTimes(stderr: string): number[] {
  const times: number[] = [];
  for (const m of stderr.matchAll(/pts_time:(\d+(?:\.\d+)?)/g)) times.push(parseFloat(m[1]));
  return times;
}

export function summarizeShots(cutTimes: number[], durationSeconds: number): { longestShotSeconds: number; shotCount: number } {
  const bounds = [0, ...cutTimes.filter((t) => t > 0 && t < durationSeconds), durationSeconds].sort((a, b) => a - b);
  let longest = 0;
  for (let i = 1; i < bounds.length; i += 1) longest = Math.max(longest, bounds[i] - bounds[i - 1]);
  return { longestShotSeconds: Number(longest.toFixed(2)), shotCount: bounds.length - 1 };
}

export function parseFrameRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [n, d] = rate.split('/').map(Number);
  if (!Number.isFinite(n) || !d) return Number.isFinite(n) ? n : null;
  return n / d;
}

// The only things that BLOCK a video (deterministic fail, no LLM call): ones
// that would ship a visibly/audibly broken file.
export function hardFailureReason(
  m: QualityMetrics,
  profile: QualityProfile = SHORT_PROFILE,
  durations?: { videoSeconds?: number; narrationSeconds?: number },
  options: { enforceLongShotPacing?: boolean } = {},
): string | null {
  if (!m.hasAudio) return 'Video has no audio track';
  const { width, height, fps } = profile;
  if (m.width !== width || m.height !== height) {
    return `Wrong resolution ${m.width}x${m.height} (expected ${width}x${height})`;
  }
  if (m.fps === null || Math.abs(m.fps - fps) > 0.1) {
    return `Wrong frame rate ${m.fps === null ? 'unknown' : m.fps.toFixed(2)} fps (expected ${fps} fps constant)`;
  }
  // Declared 30 but averaging far from it = variable frame rate. The loose bound
  // tolerates the ~0.1-0.2% duration rounding concat leaves behind.
  if (m.avgFps !== null && Math.abs(m.avgFps - fps) > 1) {
    return `Variable frame rate (declared ${fps} fps, averaging ${m.avgFps.toFixed(2)} fps)`;
  }
  const { targetLufs, hardToleranceLufs } = QUALITY_SPEC.loudness;
  if (m.integratedLufs === null || Math.abs(m.integratedLufs - targetLufs) > hardToleranceLufs) {
    return `Loudness ${m.integratedLufs === null ? 'unmeasurable' : `${m.integratedLufs.toFixed(1)} LUFS`} is outside the ${targetLufs} ±${hardToleranceLufs} LUFS band`;
  }
  // Long-form AI-stills can opt into turning the existing pacing warning into
  // a bounded regeneration signal. Shorts and other callers keep the historic
  // warning-only behavior unless they explicitly enable this check.
  if (
    options.enforceLongShotPacing &&
    profile.videoKind === 'long' &&
    m.longestShotSeconds !== null &&
    m.longestShotSeconds > profile.maxShotSeconds
  ) {
    return `Longest AI still shot is ${m.longestShotSeconds.toFixed(1)}s (pacing limit: ${profile.maxShotSeconds}s); redistribute scene starts more evenly across the narration`;
  }
  // Sprint 4 Task 10 (R2): long-form length bounds, and the video must follow the narration.
  const video = durations?.videoSeconds;
  if (video !== undefined) {
    if (profile.minDurationSec !== null && video < profile.minDurationSec) {
      return `Duration ${video.toFixed(1)}s is under the ${profile.minDurationSec}s minimum`;
    }
    if (profile.videoKind === 'long' && video > profile.maxDurationSec) {
      return `Duration ${video.toFixed(1)}s is over the ${profile.maxDurationSec}s maximum`;
    }
    const narration = durations?.narrationSeconds;
    if (profile.minNarrationFraction !== null && narration && narration > 0 && video < narration * profile.minNarrationFraction) {
      return `Duration ${video.toFixed(1)}s is under the ${(narration * profile.minNarrationFraction).toFixed(1)}s minimum for a ${narration.toFixed(1)}s narration: the video is cut off before the voiceover ends`;
    }
    if (profile.narrationToleranceFraction !== null && narration && narration > 0) {
      const gap = Math.abs(video - narration) / narration;
      if (gap > profile.narrationToleranceFraction) {
        return `Video length ${video.toFixed(1)}s differs from the narration (${narration.toFixed(1)}s) by ${(gap * 100).toFixed(1)}%, more than ${profile.narrationToleranceFraction * 100}%`;
      }
    }
  }
  return null;
}

type MetricsInput = Omit<QualityMetrics, 'softWarnings' | 'rows' | 'spec'>;

// Sprint 4 (Gate 2 per-row flags). The one place the soft-warning rules live: each
// checked row is evaluated once, and both the warning text list and the per-row warn
// flags come from it, so they cannot disagree. A row is omitted when it does not apply
// to this video or cannot be evaluated (never reported as warn:false in that case).
export function evaluateQualityRows(
  m: MetricsInput,
  visualSource: VisualSource | undefined,
  profile: QualityProfile = SHORT_PROFILE,
): QualityRows {
  const rows: QualityRows = {};
  const row = (warn: boolean, message: string): QualityRow => ({ warn, message: warn ? message : null });
  const { targetLufs, toleranceLufs, maxTruePeakDb } = QUALITY_SPEC.loudness;
  if (m.integratedLufs !== null) {
    rows.loudness = row(
      Math.abs(m.integratedLufs - targetLufs) > toleranceLufs,
      `Loudness ${m.integratedLufs.toFixed(1)} LUFS is outside ${targetLufs} ±${toleranceLufs}`,
    );
  }
  if (m.truePeakDb !== null) {
    rows.truePeak = row(m.truePeakDb > maxTruePeakDb, `True peak ${m.truePeakDb.toFixed(1)} dBTP is above ${maxTruePeakDb}`);
  }
  if (m.videoCodec !== null) {
    rows.videoCodec = row(m.videoCodec !== QUALITY_SPEC.video.codec, `Video codec is ${m.videoCodec}, expected ${QUALITY_SPEC.video.codec}`);
  }
  if (m.videoProfile !== null) {
    rows.videoProfile = row(m.videoProfile !== QUALITY_SPEC.video.profile, `H.264 profile is ${m.videoProfile}, expected ${QUALITY_SPEC.video.profile}`);
  }
  if (m.pixFmt !== null) {
    rows.pixelFormat = row(m.pixFmt !== QUALITY_SPEC.video.pixFmt, `Pixel format is ${m.pixFmt}, expected ${QUALITY_SPEC.video.pixFmt}`);
  }
  if (m.audioSampleRate !== null) {
    rows.audioSampleRate = row(m.audioSampleRate !== QUALITY_SPEC.audio.sampleRate, `Audio sample rate is ${m.audioSampleRate} Hz, expected ${QUALITY_SPEC.audio.sampleRate}`);
  }
  if (m.audioBitrateKbps !== null) {
    rows.audioBitrate = row(m.audioBitrateKbps < QUALITY_SPEC.audio.minBitrateKbps, `Audio bitrate ${m.audioBitrateKbps} kbps is below ${QUALITY_SPEC.audio.minBitrateKbps}`);
  }
  if ((visualSource === 'ai-stills' || visualSource === 'hybrid') && m.longestShotSeconds !== null) {
    rows.longestShot = row(
      m.longestShotSeconds > profile.maxShotSeconds,
      `Longest single shot is ${m.longestShotSeconds.toFixed(1)}s (spec: ≤ ${profile.maxShotSeconds}s)`,
    );
  }
  if (visualSource === 'stock-footage' && m.shotCount !== null) {
    rows.shotCount = row(
      m.shotCount < QUALITY_SPEC.stock.minBeats,
      `Only ${m.shotCount} distinct shot(s) detected in a stock-footage video (spec: a cut per beat)`,
    );
  }
  if (profile.checkCaptions && m.captionsExpected && m.captionsDetected !== null) {
    rows.captions = row(m.captionsDetected === false, 'Captions are enabled but none were detected in the frame');
  }
  return rows;
}

// Spec rows that missed but never block — recorded and shown at Gate 2 (same order as before).
export function collectSoftWarnings(
  m: MetricsInput,
  visualSource: VisualSource | undefined,
  profile: QualityProfile = SHORT_PROFILE,
): string[] {
  const rows = evaluateQualityRows(m, visualSource, profile);
  return QUALITY_ROW_KEYS.flatMap((key) => {
    const r = rows[key];
    return r?.warn && r.message ? [r.message] : [];
  });
}

// For runs measured before `rows` existed: derive it from the stored metrics and the
// run's visual source. Returns the metrics unchanged when rows are already there, and
// without rows when the metrics are too incomplete to evaluate (absent, not false).
export function withQualityRows(
  m: QualityMetrics,
  visualSource: VisualSource | undefined,
  profile: QualityProfile = SHORT_PROFILE,
): QualityMetrics {
  if (m.rows) return m;
  const rows = evaluateQualityRows(m, visualSource, profile);
  return Object.keys(rows).length > 0 ? { ...m, rows } : m;
}

// Sprint 4 Task 12 (R6): the numbers the checks used for this run, so the app never keeps its own
// copy. Every figure comes from QUALITY_SPEC or the profile (LONG_FORM_SPEC for a long video); the
// length window is the same +/-20% the script's length rule uses.
export function qualitySpecFor(profile: QualityProfile, targetSeconds?: number): QualitySpec {
  return {
    loudnessLufs: { target: QUALITY_SPEC.loudness.targetLufs, tolerance: QUALITY_SPEC.loudness.toleranceLufs },
    truePeakMaxDb: QUALITY_SPEC.loudness.maxTruePeakDb,
    longestShotMaxSec: profile.maxShotSeconds,
    resolution: { width: profile.width, height: profile.height },
    fps: profile.fps,
    ...(profile.videoKind === 'long' &&
      targetSeconds !== undefined && {
        durationSec: { target: targetSeconds, tolerance: Math.round(targetSeconds * LONG_LENGTH_HARD_TOLERANCE) },
      }),
  };
}

// The Length row of a long video: measured length against the run's target. Soft (never blocks;
// the hard window is 96 to 918 s, checked at review).
export function durationRow(durationSeconds: number, targetSeconds: number): QualityRow {
  const tolerance = Math.round(targetSeconds * LONG_LENGTH_HARD_TOLERANCE);
  const warn = Math.abs(durationSeconds - targetSeconds) > tolerance;
  return {
    warn,
    message: warn
      ? `Video is ${Number(durationSeconds.toFixed(1))}s long, target ${targetSeconds}s ±${tolerance}s`
      : null,
  };
}

// What runs.get returns: the metrics plus `spec`, and for a long run the Length row. The row is
// absent (not false) when the length was not recorded for this run.
export function withQualitySpec(m: QualityMetrics, profile: QualityProfile, targetSeconds?: number): QualityMetrics {
  const isLong = profile.videoKind === 'long';
  const lengthRow =
    isLong && targetSeconds !== undefined && m.durationSeconds !== undefined
      ? durationRow(m.durationSeconds, targetSeconds)
      : undefined;
  return {
    ...m,
    ...(lengthRow && { rows: { ...m.rows, duration: lengthRow } }),
    spec: qualitySpecFor(profile, isLong ? targetSeconds : undefined),
  };
}

// Compact, human-readable block for the Gate 2 message.
export function formatQualityMetrics(m: QualityMetrics): string {
  const f = (n: number | null, digits: number, unit: string) => (n === null ? 'n/a' : `${n.toFixed(digits)}${unit}`);
  const captions = !m.captionsExpected ? 'off' : m.captionsDetected === null ? 'unchecked' : m.captionsDetected ? 'detected' : 'NOT detected';
  const lines = [
    `Quality: ${f(m.integratedLufs, 1, ' LUFS')} / ${f(m.truePeakDb, 1, ' dBTP')} · ${m.width}x${m.height}@${f(m.fps, 0, 'fps')} ${m.videoCodec ?? '?'} ${m.videoProfile ?? ''} · longest shot ${f(m.longestShotSeconds, 1, 's')} (${m.shotCount ?? '?'} shots) · captions ${captions}`,
  ];
  if (m.softWarnings.length > 0) lines.push(`Quality notes: ${m.softWarnings.join('; ')}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Measurement (ffprobe / ffmpeg)
// ---------------------------------------------------------------------------

type ProbeStream = {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  sample_rate?: string;
  bit_rate?: string;
};

async function probeStreams(videoPath: string): Promise<{ video?: ProbeStream; audio?: ProbeStream; durationSeconds: number }> {
  const { stdout } = await execFileAsync(
    env.FFPROBE_PATH,
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,profile,pix_fmt,width,height,r_frame_rate,avg_frame_rate,sample_rate,bit_rate:format=duration', '-of', 'json', videoPath],
    { maxBuffer: MAX_BUFFER },
  );
  const parsed = JSON.parse(stdout) as { streams?: ProbeStream[]; format?: { duration?: string } };
  const streams = parsed.streams ?? [];
  return {
    video: streams.find((s) => s.codec_type === 'video'),
    audio: streams.find((s) => s.codec_type === 'audio'),
    durationSeconds: parseFloat(parsed.format?.duration ?? '0'),
  };
}

async function measureLoudness(videoPath: string) {
  try {
    const { stderr } = await execFileAsync(env.FFMPEG_PATH, ['-hide_banner', '-nostats', '-i', videoPath, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { maxBuffer: MAX_BUFFER });
    return parseEbur128Summary(stderr);
  } catch {
    return { integratedLufs: null, truePeakDb: null };
  }
}

// Sprint 5 Task 8 (R3): when the renderer's own scene boundaries are known (a long AI-stills video), the longest shot
// is read from them, not from picture-difference cut detection. Detection cannot see a cut between two stills that
// look alike, so it reported two 5 s scenes as one 10.4 s shot (real run, 19 Oct: the plan's longest scene was 6.4 s)
// and failed a video whose scenes were all inside the limit. The planned boundaries are exactly what was rendered.
export function shotsFromPlan(sceneSeconds: number[]): { longestShotSeconds: number; shotCount: number } {
  return { longestShotSeconds: Number(Math.max(...sceneSeconds).toFixed(2)), shotCount: sceneSeconds.length };
}

async function measureShots(videoPath: string, durationSeconds: number) {
  try {
    const { stderr } = await execFileAsync(
      env.FFMPEG_PATH,
      ['-hide_banner', '-nostats', '-i', videoPath, '-an', '-vf', `select='gt(scene,${QUALITY_SPEC.shot.sceneThreshold})',showinfo`, '-f', 'null', '-'],
      { maxBuffer: MAX_BUFFER },
    );
    return summarizeShots(parseSceneCutTimes(stderr), durationSeconds);
  } catch {
    return { longestShotSeconds: null, shotCount: null };
  }
}

// Burned-in caption presence. The render writes `<attempt>.ass` beside
// `<attempt>.mp4` only when captions are on; sample the frame at up to three
// cue midpoints and look for the caption signature in the centre band: solid
// white glyph pixels AND black outline pixels. Returns null when it can't be
// evaluated (no cue file next to the video).
async function detectCaptions(videoPath: string): Promise<boolean | null> {
  const assPath = videoPath.replace(/\.mp4$/i, '.ass');
  let ass: string;
  try {
    ass = await fs.readFile(assPath, 'utf-8');
  } catch {
    return null;
  }
  const times: number[] = [];
  for (const m of ass.matchAll(/^Dialogue: \d+,(\d+):(\d+):(\d+)\.(\d+),(\d+):(\d+):(\d+)\.(\d+),/gm)) {
    const s = +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 100;
    const e = +m[5] * 3600 + +m[6] * 60 + +m[7] + +m[8] / 100;
    times.push((s + e) / 2);
  }
  if (times.length === 0) return false;
  const picks = [0.25, 0.5, 0.75].map((q) => times[Math.min(times.length - 1, Math.floor(times.length * q))]);
  const { height, width } = QUALITY_SPEC.video;
  const top = Math.round(height * QUALITY_SPEC.captions.bandTopFraction);
  const bandH = Math.round(height * (QUALITY_SPEC.captions.bandBottomFraction - QUALITY_SPEC.captions.bandTopFraction));
  let hits = 0;
  for (const t of picks) {
    try {
      const { stdout } = (await execFileAsync(
        env.FFMPEG_PATH,
        ['-v', 'error', '-ss', t.toFixed(2), '-i', videoPath, '-frames:v', '1', '-vf', `crop=${width}:${bandH}:0:${top},format=gray`, '-f', 'rawvideo', '-'],
        { maxBuffer: MAX_BUFFER, encoding: 'buffer' },
      )) as unknown as { stdout: Buffer };
      let white = 0;
      let black = 0;
      for (const px of stdout) {
        if (px >= 235) white += 1;
        else if (px <= 20) black += 1;
      }
      const total = stdout.length || 1;
      if (white / total >= 0.003 && black / total >= 0.003) hits += 1;
    } catch {
      /* a frame that can't be sampled just doesn't count as a hit */
    }
  }
  return hits >= 1;
}

export async function measureQualityMetrics(params: {
  videoPath: string;
  captionsEnabled: boolean;
  visualSource?: VisualSource;
  // Sprint 4 Task 10: long-form passes its own profile (no caption check, longer shots allowed).
  profile?: QualityProfile;
  // Task 9 callers pass the kind; the profile is derived from it (secondsPerStill sets the shot allowance).
  videoKind?: 'short' | 'long';
  secondsPerStill?: number | null;
  // Sprint 5 Task 8 (R3): the rendered length of each scene, when known; replaces cut detection for the shot figures.
  plannedShotSeconds?: number[];
}): Promise<QualityMetrics> {
  const profile = params.profile ?? qualityProfileFor(params.videoKind, params.secondsPerStill);
  const probe = await probeStreams(params.videoPath);
  const [loudness, shots, captionsDetected] = await Promise.all([
    probe.audio ? measureLoudness(params.videoPath) : Promise.resolve({ integratedLufs: null, truePeakDb: null }),
    params.plannedShotSeconds && params.plannedShotSeconds.length > 0
      ? Promise.resolve(shotsFromPlan(params.plannedShotSeconds))
      : measureShots(params.videoPath, probe.durationSeconds),
    params.captionsEnabled && profile.checkCaptions ? detectCaptions(params.videoPath) : Promise.resolve(null),
  ]);
  const v = probe.video;
  const a = probe.audio;
  const base: MetricsInput = {
    integratedLufs: loudness.integratedLufs,
    truePeakDb: loudness.truePeakDb,
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    fps: parseFrameRate(v?.r_frame_rate ?? v?.avg_frame_rate),
    avgFps: parseFrameRate(v?.avg_frame_rate),
    videoCodec: v?.codec_name ?? null,
    videoProfile: v?.profile ?? null,
    pixFmt: v?.pix_fmt ?? null,
    audioCodec: a?.codec_name ?? null,
    audioSampleRate: a?.sample_rate ? Number(a.sample_rate) : null,
    audioBitrateKbps: a?.bit_rate ? Math.round(Number(a.bit_rate) / 1000) : null,
    hasAudio: Boolean(a),
    longestShotSeconds: shots.longestShotSeconds,
    shotCount: shots.shotCount,
    captionsExpected: params.captionsEnabled && profile.checkCaptions,
    captionsDetected,
    durationSeconds: Number(probe.durationSeconds.toFixed(2)),
  };
  return {
    ...base,
    softWarnings: collectSoftWarnings(base, params.visualSource, profile),
    rows: evaluateQualityRows(base, params.visualSource, profile),
  };
}

// Sprint 5 Task 8 (R3/R5): a stable code for each deterministic failure, so the pipeline decides what
// to repair from the code and never from the wording. Kept beside the messages it classifies; the
// test pins every message to its code.
export const HARD_FAILURE_CODES = [
  'no_audio',
  'resolution',
  'frame_rate',
  'loudness',
  'shot_length',
  'duration',
  'narration_gap',
  'silent_audio',
  'aspect_ratio',
  'other',
] as const;
export type HardFailureCode = (typeof HARD_FAILURE_CODES)[number];

// Timing defects are repaired by re-timing the scenes already made, never by new pictures. A video that
// is too short or too long is a narration-length problem (R7), which re-timing cannot fix.
export const TIMING_FAILURE_CODES: readonly HardFailureCode[] = ['shot_length', 'narration_gap'];

// Technical/platform defects that prevent safe upload (broken render or >60s Short).
// Subjective or quality-cap failures are NOT in this list: the creator can still preview
// the draft and choose to publish with an explicit warning.
export const HARD_BLOCKED_REVIEW_CODES: readonly HardFailureCode[] = [
  'no_audio',
  'silent_audio',
  'aspect_ratio',
  'resolution',
  'frame_rate',
];

export function isHardBlockedReviewFailure(
  reasonCode: HardFailureCode | string | null | undefined,
  isLongForm: boolean,
): boolean {
  if (!reasonCode) return false;
  if ((HARD_BLOCKED_REVIEW_CODES as readonly string[]).includes(reasonCode)) return true;
  if (!isLongForm && reasonCode === 'duration') return true;
  return false;
}

export function classifyHardFailure(reason: string): HardFailureCode {
  if (reason.startsWith('Video has no audio')) return 'no_audio';
  if (reason.startsWith('Wrong resolution')) return 'resolution';
  if (reason.startsWith('Wrong frame rate') || reason.startsWith('Variable frame rate')) return 'frame_rate';
  if (reason.startsWith('Loudness')) return 'loudness';
  if (reason.startsWith('Longest AI still shot')) return 'shot_length';
  if (/^Duration .* (is under|is over|exceeds)/.test(reason)) return 'duration';
  if (reason.startsWith('Video length') && reason.includes('differs from the narration')) return 'narration_gap';
  if (reason.startsWith('Audio is effectively silent')) return 'silent_audio';
  if (reason.startsWith('Aspect ratio')) return 'aspect_ratio';
  return 'other';
}
