import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import type { TranscriptSegment } from '../../media';

const execFileAsync = promisify(execFile);

// P4-T4: ElevenLabs `/with-timestamps` timings describe the RAW TTS audio. Narration chunks are then
// silence-trimmed (`buildTtsSilenceTrimFilter`: leading/trailing silence removed, every internal pause longer
// than `maxInternalPauseSec` shortened to `clampedPauseSec`). This module predicts those edits from an
// ffmpeg `silencedetect` pass over the raw audio (same threshold), remaps the native word timings through
// them, and accepts the result ONLY if the predicted trimmed length matches the measured one. Any mismatch
// returns null and the caller transcribes the trimmed audio exactly as before (Scribe fallback), so captions
// never drift.

export type SilenceInterval = { startSec: number; endSec: number };
export type SilenceEdit = { startSec: number; endSec: number }; // a span of RAW audio that the trim removes

// Predicted vs measured trimmed duration may differ by MP3 frame padding and detector windowing.
export const NATIVE_REMAP_DURATION_TOLERANCE_SEC = 0.15;

/** Parses `silencedetect` stderr. An open `silence_start` with no end runs to the end of the file. */
export function parseSilenceDetectOutput(stderr: string, rawDurationSec: number): SilenceInterval[] {
  const out: SilenceInterval[] = [];
  let openStart: number | undefined;
  for (const line of stderr.split(/\r?\n/)) {
    const s = /silence_start:\s*(-?[\d.]+)/.exec(line);
    if (s) {
      openStart = Math.max(0, Number(s[1]));
      continue;
    }
    const e = /silence_end:\s*([\d.]+)/.exec(line);
    if (e && openStart !== undefined) {
      out.push({ startSec: openStart, endSec: Number(e[1]) });
      openStart = undefined;
    }
  }
  if (openStart !== undefined && rawDurationSec > openStart) out.push({ startSec: openStart, endSec: rawDurationSec });
  return out.filter((i) => Number.isFinite(i.startSec) && Number.isFinite(i.endSec) && i.endSec > i.startSec);
}

/**
 * The raw-audio spans the trim filter removed, in order, or null when the measurements do not fit the filter's
 * behaviour. Leading/trailing silence is removed whole. Every internal pause longer than `maxInternalPauseSec`
 * is shortened to one common kept length. How much `silenceremove` keeps differs between ffmpeg builds
 * (measured on this machine's build: `stop_duration + stop_silence`, not `stop_silence`), so the kept length is
 * calibrated per chunk from the measured raw vs trimmed durations rather than assumed. It must land in the
 * plausible range [clampedPauseSec, maxInternalPauseSec + clampedPauseSec] (± tolerance) or the chunk falls back
 * to transcription.
 */
export function computeSilenceTrimEdits(params: {
  silences: SilenceInterval[];
  rawDurationSec: number;
  trimmedDurationSec: number;
  maxInternalPauseSec: number;
  clampedPauseSec: number;
  edgeEpsilonSec?: number;
  toleranceSec?: number;
}): SilenceEdit[] | null {
  const eps = params.edgeEpsilonSec ?? 0.02;
  const tol = params.toleranceSec ?? NATIVE_REMAP_DURATION_TOLERANCE_SEC;
  const edgeEdits: SilenceEdit[] = [];
  const longPauses: SilenceInterval[] = [];
  for (const s of params.silences) {
    const isLeading = s.startSec <= eps;
    const isTrailing = s.endSec >= params.rawDurationSec - eps;
    if (isLeading || isTrailing) {
      edgeEdits.push({ startSec: s.startSec, endSec: s.endSec });
    } else if (s.endSec - s.startSec > params.maxInternalPauseSec) {
      longPauses.push(s);
    }
  }
  const edgeRemoved = edgeEdits.reduce((sum, e) => sum + (e.endSec - e.startSec), 0);
  const internalRemoved = params.rawDurationSec - edgeRemoved - params.trimmedDurationSec;
  if (internalRemoved < -tol) return null; // trimmed audio is longer than raw minus its edges: not our filter
  if (longPauses.length === 0) {
    return Math.abs(internalRemoved) <= tol ? edgeEdits.sort((a, b) => a.startSec - b.startSec) : null;
  }
  const totalLong = longPauses.reduce((sum, s) => sum + (s.endSec - s.startSec), 0);
  const keptSec = (totalLong - Math.max(0, internalRemoved)) / longPauses.length;
  if (keptSec < params.clampedPauseSec - tol || keptSec > params.maxInternalPauseSec + params.clampedPauseSec + tol) {
    return null;
  }
  const internalEdits: SilenceEdit[] = [];
  for (const s of longPauses) {
    const removeFrom = s.startSec + keptSec;
    // Which end of the pause is kept does not move any word: no word lies inside a silence.
    if (removeFrom < s.endSec) internalEdits.push({ startSec: removeFrom, endSec: s.endSec });
  }
  return [...edgeEdits, ...internalEdits].sort((a, b) => a.startSec - b.startSec);
}

function remapPointSec(tSec: number, edits: SilenceEdit[]): number {
  let removed = 0;
  for (const e of edits) {
    if (tSec >= e.endSec) removed += e.endSec - e.startSec;
    else if (tSec > e.startSec) removed += tSec - e.startSec;
    else break;
  }
  return tSec - removed;
}

/**
 * Remaps raw-audio word timings through the silence edits and accepts them only when the predicted trimmed
 * duration matches the measured one. Returns null on any mismatch (caller falls back to transcription).
 */
export function remapNativeWordsThroughSilenceTrim(params: {
  words: TranscriptSegment[];
  edits: SilenceEdit[];
  rawDurationSec: number;
  trimmedDurationSec: number;
  toleranceSec?: number;
}): TranscriptSegment[] | null {
  if (params.words.length === 0) return null;
  const tolerance = params.toleranceSec ?? NATIVE_REMAP_DURATION_TOLERANCE_SEC;
  const totalRemoved = params.edits.reduce((sum, e) => sum + (e.endSec - e.startSec), 0);
  const predicted = params.rawDurationSec - totalRemoved;
  if (!(Math.abs(predicted - params.trimmedDurationSec) <= tolerance)) return null;
  const maxMs = params.trimmedDurationSec * 1000 + 250;
  const out: TranscriptSegment[] = [];
  for (const w of params.words) {
    const startMs = remapPointSec(w.startMs / 1000, params.edits) * 1000;
    const endMs = remapPointSec(w.endMs / 1000, params.edits) * 1000;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < -5 || endMs > maxMs) return null;
    out.push({ text: w.text, startMs: Math.max(0, startMs), endMs: Math.max(startMs, endMs) });
  }
  return out;
}

/** Runs `silencedetect` over `audioPath` with the trim filter's own threshold. */
export async function detectSilences(params: {
  audioPath: string;
  thresholdDb: number;
  minSilenceSec: number;
  rawDurationSec: number;
}): Promise<SilenceInterval[]> {
  const { stderr } = await execFileAsync(
    env.FFMPEG_PATH,
    [
      '-hide_banner',
      '-nostats',
      '-i',
      params.audioPath,
      '-af',
      `silencedetect=noise=${params.thresholdDb}dB:d=${params.minSilenceSec}`,
      '-f',
      'null',
      '-',
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return parseSilenceDetectOutput(String(stderr), params.rawDurationSec);
}
