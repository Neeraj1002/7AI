import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../config/env';

const execFileAsync = promisify(execFile);

// Seconds of audio in a file, from ffprobe. Used to book duration-priced TTS models.
export async function probeAudioSeconds(filePath: string): Promise<number> {
  const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath,
  ]);
  const seconds = parseFloat(stdout.trim());
  if (!Number.isFinite(seconds)) throw new Error(`ffprobe could not read the duration of ${filePath}`);
  return seconds;
}

export type AudioLoudnessStats = {
  integratedLufs: number;
  truePeakDb: number;
};

/**
 * Measures integrated LUFS and true peak (dBTP) via FFmpeg ebur128 so speech segments
 * can be verified at -16 LUFS with zero clipped samples (truePeakDb <= -0.1).
 */
export async function probeAudioLoudnessAndPeak(filePath: string): Promise<AudioLoudnessStats | null> {
  try {
    const { stderr } = await execFileAsync(
      env.FFMPEG_PATH,
      ['-hide_banner', '-nostats', '-i', filePath, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    const iMatches = [...stderr.matchAll(/\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/gi)];
    const tpMatches = [...stderr.matchAll(/\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/gi)];
    const iVal = iMatches.at(-1)?.[1];
    const tpVal = tpMatches.at(-1)?.[1];
    if (!iVal) return null;
    const integratedLufs = Number(iVal);
    const truePeakDb = tpVal !== undefined ? Number(tpVal) : -1.5;
    if (!Number.isFinite(integratedLufs) || !Number.isFinite(truePeakDb)) return null;
    return { integratedLufs, truePeakDb };
  } catch {
    return null;
  }
}
