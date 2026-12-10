import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../src/config/env';
import { AUDIO_BED_MANIFEST } from '../src/audio-bed/manifest';
import { parseEbur128Summary } from '../src/agents/video-intelligence/quality-metrics';

const execFileAsync = promisify(execFile);

async function verifyTrack(filePath: string): Promise<{ lufs: number | null; truePeak: number | null }> {
  const { stderr } = await execFileAsync(
    env.FFMPEG_PATH,
    ['-hide_banner', '-nostats', '-i', filePath, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const summary = parseEbur128Summary(stderr);
  return { lufs: summary.integratedLufs, truePeak: summary.truePeakDb };
}

async function main(): Promise<void> {
  let failures = 0;
  for (const track of AUDIO_BED_MANIFEST) {
    try {
      await fs.access(track.filePath);
    } catch {
      console.error(`[FAIL] missing file: ${track.filePath}`);
      failures += 1;
      continue;
    }
    const { lufs, truePeak } = await verifyTrack(track.filePath);
    const lufsOk = lufs !== null && lufs >= -20.5 && lufs <= -16.0;
    const tpOk = truePeak !== null && truePeak <= -1.5;
    const status = lufsOk && tpOk ? 'PASS' : 'WARN';
    if (!lufsOk || !tpOk) failures += 1;
    console.log(
      `[${status}] ${track.moodTag.padEnd(14)} ${path.basename(track.filePath).padEnd(22)} I=${lufs?.toFixed(1) ?? 'null'} LUFS  TP=${truePeak?.toFixed(2) ?? 'null'} dBTP`,
    );
  }
  if (failures > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
