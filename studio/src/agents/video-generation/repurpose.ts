import { env } from '../../config/env';
import { execFileWithAbort } from '../../run-pipeline/abort-exec';
import type { TranscriptSegment } from '../../media';
import { normalizeFocalBox, type FocalBox } from './framing';
import { QUALITY_SPEC } from './quality-spec';
import type { PacingIntent } from './pacing';

export type LongSceneInput = {
  sceneId: string;
  startSec: number;
  endSec: number;
  pacingIntent?: PacingIntent;
  focalBox?: FocalBox;
};

export type RepurposedShortCandidate = {
  candidateIndex: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  sceneIds: string[];
  transcriptText: string;
  cohesionScore: number;
  cropXExpression: string;
};

function isSentenceEnd(word: string): boolean {
  return /[.!?…]["'”’)\]]*$/.test(word.trim());
}

/**
 * Sprint 7 Task 5 — Pure Long-to-Short segment selector.
 * Picks 1–3 non-overlapping, self-contained 30–55 s beat windows aligned to
 * complete sentence boundaries from `whisper-1` word timestamps.
 */
export function selectShortClipsFromLong(params: {
  scenes: LongSceneInput[];
  words: TranscriptSegment[];
  minSeconds?: number;
  maxSeconds?: number;
  maxCandidates?: number;
}): RepurposedShortCandidate[] {
  const minSec = params.minSeconds ?? 30;
  const maxSec = params.maxSeconds ?? 55;
  const maxCandidates = params.maxCandidates ?? 3;
  const { scenes, words } = params;
  if (scenes.length === 0) return [];

  const candidates: RepurposedShortCandidate[] = [];

  for (let i = 0; i < scenes.length; i += 1) {
    const startSec = scenes[i].startSec;
    for (let j = i; j < scenes.length; j += 1) {
      const endSec = scenes[j].endSec;
      const dur = endSec - startSec;
      if (dur < minSec) continue;
      if (dur > maxSec) break;

      const spanWords = words.filter(
        (w) => w.startMs / 1000 >= startSec - 0.1 && w.endMs / 1000 <= endSec + 0.1,
      );
      if (words.length > 0 && spanWords.length > 0) {
        const lastWord = spanWords[spanWords.length - 1].text;
        if (!isSentenceEnd(lastWord) && j < scenes.length - 1) {
          continue;
        }
      }

      const slice = scenes.slice(i, j + 1);
      const hasHook = slice.some((s) => s.pacingIntent === 'hook-fast');
      const hasReveal = slice.some((s) => s.pacingIntent === 'reveal-hold' || s.pacingIntent === 'explanatory-hold');
      const cohesionScore =
        (hasHook ? 3 : 0) +
        (hasReveal ? 4 : 0) +
        Math.min(3, slice.length * 0.5) -
        Math.abs(dur - 42) * 0.05;

      const normFocal = slice.map((s) => normalizeFocalBox(s.focalBox)).find(Boolean);
      const cropXExpression = normFocal
        ? `max(0,min(iw-ow,(${((normFocal.x0 + normFocal.x1) / 2).toFixed(4)})*iw-ow/2))`
        : '(iw-ow)/2';

      candidates.push({
        candidateIndex: candidates.length,
        startSec: Number(startSec.toFixed(3)),
        endSec: Number(endSec.toFixed(3)),
        durationSec: Number(dur.toFixed(3)),
        sceneIds: slice.map((s) => s.sceneId),
        transcriptText: spanWords.map((w) => w.text).join(' '),
        cohesionScore: Number(cohesionScore.toFixed(3)),
        cropXExpression,
      });
    }
  }

  candidates.sort((a, b) => b.cohesionScore - a.cohesionScore);
  const picked: RepurposedShortCandidate[] = [];
  for (const c of candidates) {
    if (picked.length >= maxCandidates) break;
    const overlaps = picked.some((p) => !(c.endSec <= p.startSec || c.startSec >= p.endSec));
    if (!overlaps) {
      picked.push({ ...c, candidateIndex: picked.length });
    }
  }
  return picked.sort((a, b) => a.startSec - b.startSec).map((c, idx) => ({ ...c, candidateIndex: idx }));
}

export async function renderRepurposedShortClip(params: {
  sourceVideoPath: string;
  candidate: RepurposedShortCandidate;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<{ outputPath: string; width: number; height: number }> {
  const { width, height, fps, pixFmt } = QUALITY_SPEC.video;
  const dur = Math.max(0.5, params.candidate.endSec - params.candidate.startSec);
  const vf = `[0:v]scale=-1:${height}:flags=lanczos,crop=${width}:${height}:'${params.candidate.cropXExpression}':0,fps=${fps},setsar=1,format=${pixFmt}[outv]`;
  const af = `[0:a]aformat=channel_layouts=stereo,loudnorm=I=${QUALITY_SPEC.loudness.targetLufs}:TP=${QUALITY_SPEC.loudness.normalizeTruePeakDb}:LRA=${QUALITY_SPEC.loudness.normalizeLra},aresample=${QUALITY_SPEC.audio.sampleRate}[outa]`;

  await execFileWithAbort(env.FFMPEG_PATH, [
    '-y',
    '-ss',
    params.candidate.startSec.toFixed(3),
    '-t',
    dur.toFixed(3),
    '-i',
    params.sourceVideoPath,
    '-filter_complex',
    `${vf};${af}`,
    '-map',
    '[outv]',
    '-map',
    '[outa]',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(QUALITY_SPEC.video.crf),
    '-c:a',
    'aac',
    '-b:a',
    `${QUALITY_SPEC.audio.bitrateKbps}k`,
    params.outputPath,
  ], { signal: params.signal });
  return { outputPath: params.outputPath, width, height };
}
