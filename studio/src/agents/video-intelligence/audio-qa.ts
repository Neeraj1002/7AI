import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import type { TranscriptSegment } from '../../media';
import { normalizeToken } from '../video-generation/captions-ass';

const execFileAsync = promisify(execFile);

export type AudioDefect = {
  kind: 'dropped_word' | 'proper_noun_mismatch' | 'chunk_join_clip' | 'audio_clipping' | 'silent_chunk';
  severity: 'warn' | 'fail';
  detail: string;
  timestampSec?: number;
  chunkIndex?: number;
  word?: string;
};

/**
 * Extracts capitalized proper-noun / high-signal tokens from scripted prose
 * (skipping sentence-initial common capitalized words) so ASR intelligibility
 * checks catch mispronounced names, places, or technical terms.
 */
export function extractHighSignalProperNouns(scriptText: string): string[] {
  const sentences = scriptText.split(/[.!?…\n]+/).map((s) => s.trim()).filter(Boolean);
  const nouns = new Set<string>();
  for (const sentence of sentences) {
    const words = sentence.split(/\s+/).filter(Boolean);
    for (let i = 1; i < words.length; i += 1) {
      const raw = words[i].replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      if (raw.length >= 3 && /^[A-Z][a-zA-Z0-9'-]+$/.test(raw)) {
        const norm = normalizeToken(raw);
        if (norm.length >= 3) nouns.add(norm);
      }
    }
  }
  return [...nouns];
}

export function checkAsrScriptIntelligibility(params: {
  scriptText: string;
  transcriptWords: TranscriptSegment[];
  maxDroppedFraction?: number;
}): AudioDefect[] {
  const defects: AudioDefect[] = [];
  const expectedTokens = params.scriptText
    .trim()
    .split(/\s+/)
    .map(normalizeToken)
    .filter(Boolean);
  const heardTokens = params.transcriptWords
    .map((w) => normalizeToken(w.text))
    .filter(Boolean);

  if (expectedTokens.length === 0) return defects;
  if (heardTokens.length === 0) {
    defects.push({
      kind: 'dropped_word',
      severity: 'fail',
      detail: 'ASR transcript is empty for non-empty script',
    });
    return defects;
  }

  const heardSet = new Set(heardTokens);
  const properNouns = extractHighSignalProperNouns(params.scriptText);
  for (const noun of properNouns) {
    if (!heardSet.has(noun)) {
      defects.push({
        kind: 'proper_noun_mismatch',
        severity: 'warn',
        word: noun,
        detail: `Proper noun "${noun}" was not clearly recognized in ASR transcript`,
      });
    }
  }

  let matchedCount = 0;
  let searchFrom = 0;
  for (const exp of expectedTokens) {
    const idx = heardTokens.indexOf(exp, searchFrom);
    if (idx !== -1) {
      matchedCount += 1;
      searchFrom = idx + 1;
    } else if (heardSet.has(exp)) {
      matchedCount += 1;
    }
  }
  const droppedFraction = 1 - matchedCount / expectedTokens.length;
  const maxDrop = params.maxDroppedFraction ?? 0.25;
  if (droppedFraction > maxDrop) {
    defects.push({
      kind: 'dropped_word',
      severity: droppedFraction > 0.40 ? 'fail' : 'warn',
      detail: `${Math.round(droppedFraction * 100)}% of scripted words were missing from ASR transcript (threshold ${Math.round(maxDrop * 100)}%)`,
    });
  }

  return defects;
}

export async function probeVolumeStats(
  audioPath: string,
): Promise<{ meanVolumeDb: number | null; maxVolumeDb: number | null }> {
  try {
    const { stderr } = await execFileAsync(env.FFMPEG_PATH, [
      '-i',
      audioPath,
      '-af',
      'volumedetect',
      '-f',
      'null',
      '-',
    ]);
    const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    const maxMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    return {
      meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
      maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null,
    };
  } catch {
    return { meanVolumeDb: null, maxVolumeDb: null };
  }
}

export async function probeMeanVolumeDb(audioPath: string): Promise<number | null> {
  const stats = await probeVolumeStats(audioPath);
  return stats.meanVolumeDb;
}

export async function checkChunkJoinContinuity(params: {
  chunkPaths: string[];
  maxRmsJumpDb?: number;
  hardRmsJumpDb?: number;
  maxPeakDb?: number;
}): Promise<AudioDefect[]> {
  const defects: AudioDefect[] = [];
  if (params.chunkPaths.length === 0) return defects;
  const maxJump = params.maxRmsJumpDb ?? 8.0;
  const hardJump = params.hardRmsJumpDb ?? 12.0;
  const maxPeakDb = params.maxPeakDb ?? -0.05;
  const statsList = await Promise.all(params.chunkPaths.map((p) => probeVolumeStats(p)));

  for (let i = 0; i < statsList.length; i += 1) {
    const curr = statsList[i];
    if (curr.meanVolumeDb !== null && curr.meanVolumeDb < -50) {
      defects.push({
        kind: 'silent_chunk',
        severity: 'fail',
        chunkIndex: i,
        detail: `Narration chunk ${i + 1} is effectively silent (mean volume ${curr.meanVolumeDb.toFixed(1)} dB)`,
      });
    }
    if (curr.maxVolumeDb !== null && curr.maxVolumeDb >= maxPeakDb) {
      defects.push({
        kind: 'audio_clipping',
        severity: 'fail',
        chunkIndex: i,
        detail: `Narration chunk ${i + 1} clips at ${curr.maxVolumeDb.toFixed(2)} dBFS (limit < ${maxPeakDb} dBFS)`,
      });
    }
    if (i === 0) continue;
    const prevMean = statsList[i - 1].meanVolumeDb;
    const currMean = curr.meanVolumeDb;
    if (prevMean === null || currMean === null) continue;
    const diff = Math.abs(currMean - prevMean);
    if (diff > maxJump) {
      defects.push({
        kind: 'chunk_join_clip',
        severity: diff > hardJump ? 'fail' : 'warn',
        chunkIndex: i,
        detail: `Loudness jump of ${diff.toFixed(1)} dB between narration chunks ${i} and ${i + 1} (warn > ${maxJump.toFixed(1)} dB, fail > ${hardJump.toFixed(1)} dB)`,
      });
    }
  }
  return defects;
}

export async function runAudioQa(params: {
  scriptText: string;
  transcriptWords: TranscriptSegment[];
  chunkPaths?: string[];
  audioPath?: string;
}): Promise<{ passed: boolean; defects: AudioDefect[] }> {
  const scriptDefects = checkAsrScriptIntelligibility({
    scriptText: params.scriptText,
    transcriptWords: params.transcriptWords,
  });
  const joinDefects = params.chunkPaths?.length
    ? await checkChunkJoinContinuity({ chunkPaths: params.chunkPaths })
    : [];
  const trackDefects: AudioDefect[] = [];
  if (params.audioPath) {
    const stats = await probeVolumeStats(params.audioPath);
    if (stats.meanVolumeDb !== null && stats.meanVolumeDb < -45) {
      trackDefects.push({
        kind: 'silent_chunk',
        severity: 'fail',
        detail: `Audio track is effectively silent (mean volume ${stats.meanVolumeDb.toFixed(1)} dB)`,
      });
    }
    if (stats.maxVolumeDb !== null && stats.maxVolumeDb >= -0.05) {
      trackDefects.push({
        kind: 'audio_clipping',
        severity: 'fail',
        detail: `Audio track clips digitally (max volume ${stats.maxVolumeDb.toFixed(2)} dBFS)`,
      });
    }
  }
  const defects = [...scriptDefects, ...joinDefects, ...trackDefects];
  return {
    passed: !defects.some((d) => d.severity === 'fail'),
    defects,
  };
}
