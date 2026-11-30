import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../config/env';
import {
  clearCancellation,
  getRunAbortSignal,
  registerRunAbortController,
  requestCancellation,
  RunCancelledError,
  throwIfCancelled,
} from './cancellation-registry';
import { execFileWithAbort } from './abort-exec';
import { withRetryAndCircuitBreaker } from './retry-with-backoff';
import { applyPacingToTimedScenes, computeSceneTargetDurations } from '../agents/video-generation/pacing';
import { allocateFrames, renderChapterSegments } from '../agents/video-generation/long-render';
import { renderProfileFor } from '../agents/video-generation/render-profile';
import { buildAudioFilterGraph } from '../agents/video-generation/audio-mix';
import { measureQualityMetrics } from '../agents/video-intelligence/quality-metrics';
import { alignShortScenes } from '../agents/video-generation/scene-alignment';

const execFileAsync = promisify(execFile);

describe('Sprint 7 Task 6: durable AbortSignal cancellation (B6) & deterministic E2E smoke (P24)', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('aborts an active FFmpeg child process mid-stage via AbortController without retrying RunCancelledError', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 's7-t6-abort-'));
    dirs.push(tmp);
    const runId = 'run-abort-smoke-1';
    const controller = registerRunAbortController(runId);
    const signal = getRunAbortSignal(runId);
    expect(signal).toBe(controller.signal);

    const outPath = path.join(tmp, 'never-finished.mp4');
    let attempts = 0;
    const promise = withRetryAndCircuitBreaker(
      async () => {
        attempts += 1;
        return execFileWithAbort(
          env.FFMPEG_PATH,
          ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:r=30:d=120', '-c:v', 'libx264', outPath],
          { signal },
        );
      },
      { maxRetries: 3, baseDelayMs: 50 },
    );

    setTimeout(() => requestCancellation(runId), 150);

    await expect(promise).rejects.toThrow(RunCancelledError);
    expect(attempts).toBe(1);
    expect(() => throwIfCancelled(runId, signal)).toThrow(RunCancelledError);
    clearCancellation(runId);
  }, 15_000);

  it('runs $0 deterministic Short + mini-Long E2E smoke with real FFmpeg render, pacing, and quality probe', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 's7-t6-e2e-'));
    dirs.push(tmp);

    // 1. Short semantic alignment + variable pacing
    const shortAligned = alignShortScenes({
      scenes: [
        { words: 'First hook', pacingIntent: 'hook-fast' },
        { words: 'Second reveal', pacingIntent: 'reveal-hold', minReadableSeconds: 2.0, isCritical: true },
      ],
      totalDurationSec: 4.0,
      words: [
        { text: 'First', startMs: 0, endMs: 500 },
        { text: 'hook', startMs: 500, endMs: 1100 },
        { text: 'Second', startMs: 1400, endMs: 2200 },
        { text: 'reveal', startMs: 2200, endMs: 3600 },
      ],
    });
    expect(shortAligned).toHaveLength(2);
    expect(shortAligned[0].endSec - shortAligned[0].startSec).toBeLessThan(shortAligned[1].endSec - shortAligned[1].startSec);

    // 2. Mini-Long variable pacing + real FFmpeg render + audio loudnorm + quality probe
    const durations = computeSceneTargetDurations({
      videoKind: 'long',
      totalDurationSec: 6.0,
      scenes: [
        { pacingIntent: 'hook-fast', wordCount: 6 },
        { pacingIntent: 'reveal-hold', wordCount: 8, minReadableSeconds: 3.2, isCritical: true },
      ],
    });
    const retimed = applyPacingToTimedScenes(
      [
        { chapterIndex: 0, startSec: 0, endSec: 3.0 },
        { chapterIndex: 0, startSec: 3.0, endSec: 6.0 },
      ],
      [
        { words: 'Hook beat', pacingIntent: 'hook-fast' },
        { words: 'Reveal beat', pacingIntent: 'reveal-hold', minReadableSeconds: 3.2, isCritical: true },
      ],
      'long',
    );
    expect(retimed[1].endSec - retimed[1].startSec).toBeGreaterThanOrEqual(3.2 - 1e-6);
    expect(Math.abs(durations.reduce((a, b) => a + b, 0) - 6.0)).toBeLessThanOrEqual(1e-6);

    const profile = renderProfileFor('long');
    const imgPath = path.join(tmp, 'frame.png');
    const audioWav = path.join(tmp, 'voice.wav');
    const mixedM4a = path.join(tmp, 'mixed.m4a');
    const finalMp4 = path.join(tmp, 'final.mp4');

    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=darkslategray:s=1920x1080:d=1', '-frames:v', '1', imgPath,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=320:duration=6.0', '-ar', '48000', '-ac', '1', '-af', 'volume=-18dB', audioWav,
    ]);

    const frames = allocateFrames([retimed[0].endSec, 6.0], profile.fps);
    const chapterPaths = await renderChapterSegments({
      workDir: path.join(tmp, 'chapters'),
      profile,
      chapters: [
        {
          chapterIndex: 0,
          transitionIn: 'dip-to-black',
          scenes: [
            { sceneIndex: 0, imagePath: imgPath, frames: frames[0], move: 'push-in' },
            { sceneIndex: 1, imagePath: imgPath, frames: frames[1], move: 'hold' },
          ],
        },
      ],
    });

    const audioGraph = buildAudioFilterGraph({ voiceInputIndex: 0 });
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-i', audioWav, '-filter_complex', audioGraph, '-map', '[outa]', '-c:a', 'aac', '-b:a', '192k', mixedM4a,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-i', chapterPaths[0], '-i', mixedM4a, '-c:v', 'copy', '-c:a', 'copy', '-shortest', finalMp4,
    ]);

    const metrics = await measureQualityMetrics({
      videoPath: finalMp4,
      captionsEnabled: false,
      visualSource: 'ai-stills',
      videoKind: 'long',
    });
    expect(metrics.width).toBe(1920);
    expect(metrics.height).toBe(1080);
  }, 45_000);
});
