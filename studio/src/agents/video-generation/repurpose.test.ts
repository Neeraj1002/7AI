import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../../config/env';
import { measureQualityMetrics } from '../video-intelligence/quality-metrics';
import { renderRepurposedShortClip, selectShortClipsFromLong } from './repurpose';

const execFileAsync = promisify(execFile);

describe('Sprint 7 Task 5: Long-to-Short companion clipper', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })));
  });

  it('selects non-overlapping 30-55s sentence-aligned clips with focalBox crop', () => {
    const scenes = [
      { sceneId: '0:0', startSec: 0, endSec: 18, pacingIntent: 'hook-fast' as const, focalBox: { x: 0.6, y: 0.2, width: 0.2, height: 0.3 } },
      { sceneId: '0:1', startSec: 18, endSec: 36, pacingIntent: 'reveal-hold' as const },
      { sceneId: '1:0', startSec: 40, endSec: 60, pacingIntent: 'standard' as const },
      { sceneId: '1:1', startSec: 60, endSec: 78, pacingIntent: 'reveal-hold' as const },
    ];
    const words = [
      { text: 'First', startMs: 500, endMs: 900 },
      { text: 'stop.', startMs: 35000, endMs: 35600 },
      { text: 'Next', startMs: 41000, endMs: 41500 },
      { text: 'end.', startMs: 77000, endMs: 77500 },
    ];
    const clips = selectShortClipsFromLong({ scenes, words, maxCandidates: 3 });
    expect(clips.length).toBe(2);
    expect(clips[0].durationSec).toBeGreaterThanOrEqual(30);
    expect(clips[0].cropXExpression).toContain('0.7000');
  });

  it('renders a 1080x1920 30fps vertical clip via FFmpeg with clean audio timeline', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), '7ai-repurpose-'));
    dirs.push(dir);
    const sourcePath = path.join(dir, 'long.mp4');
    const outPath = path.join(dir, 'short.mp4');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=1280x720:r=30:d=4',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      sourcePath,
    ]);

    const res = await renderRepurposedShortClip({
      sourceVideoPath: sourcePath,
      candidate: {
        candidateIndex: 0,
        startSec: 0.5,
        endSec: 3.5,
        durationSec: 3,
        sceneIds: ['0:0'],
        transcriptText: 'Test clip.',
        cohesionScore: 5,
        cropXExpression: '(iw-ow)/2',
      },
      outputPath: outPath,
    });
    expect(res.width).toBe(1080);
    expect(res.height).toBe(1920);

    const { stdout } = await execFileAsync(env.FFPROBE_PATH, [
      '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', outPath,
    ]);
    const parsed = JSON.parse(stdout) as { streams: Array<{ width: number; height: number }> };
    expect(parsed.streams[0]).toEqual({ width: 1080, height: 1920 });

    const metrics = await measureQualityMetrics({
      videoPath: outPath,
      captionsEnabled: false,
      videoKind: 'short',
    });
    expect(metrics.width).toBe(1080);
    expect(metrics.height).toBe(1920);
    expect(metrics.integratedLufs).not.toBeNull();
    expect(metrics.integratedLufs!).toBeGreaterThan(-17);
    expect(metrics.integratedLufs!).toBeLessThan(-11);
    expect(metrics.truePeakDb).not.toBeNull();
    expect(metrics.truePeakDb!).toBeLessThanOrEqual(-1.0);
  }, 30_000);
});
