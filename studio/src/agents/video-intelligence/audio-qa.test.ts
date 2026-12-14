import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import { checkChunkJoinContinuity, runAudioQa } from './audio-qa';

const execFileAsync = promisify(execFile);

describe('audio-qa blocking intelligibility, clipping, and chunk-join continuity', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('fails runAudioQa when >40% of words are dropped from ASR transcript', async () => {
    const res = await runAudioQa({
      scriptText: 'One two three four five six seven eight nine ten.',
      transcriptWords: [
        { text: 'One', startMs: 0, endMs: 200 },
        { text: 'two', startMs: 200, endMs: 400 },
      ],
    });
    expect(res.passed).toBe(false);
    expect(res.defects.some((d) => d.kind === 'dropped_word' && d.severity === 'fail')).toBe(true);
  });

  it('fails checkChunkJoinContinuity and runAudioQa on severe (>12 dB) loudness jump or digital clipping', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'audio-qa-test-'));
    dirs.push(tmp);
    const normalChunk = path.join(tmp, 'c0.wav');
    const quietChunk = path.join(tmp, 'c1.wav');
    const clippedChunk = path.join(tmp, 'c2.wav');

    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-af', 'volume=-16dB', normalChunk,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-af', 'volume=-34dB', quietChunk,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.6', '-af', 'volume=25dB', clippedChunk,
    ]);

    const jumpDefects = await checkChunkJoinContinuity({ chunkPaths: [normalChunk, quietChunk] });
    expect(jumpDefects.some((d) => d.kind === 'chunk_join_clip' && d.severity === 'fail')).toBe(true);

    const qaClipped = await runAudioQa({
      scriptText: 'Hello world.',
      transcriptWords: [
        { text: 'Hello', startMs: 0, endMs: 300 },
        { text: 'world.', startMs: 300, endMs: 600 },
      ],
      chunkPaths: [normalChunk, clippedChunk],
    });
    expect(qaClipped.passed).toBe(false);
    expect(qaClipped.defects.some((d) => d.kind === 'audio_clipping' && d.severity === 'fail')).toBe(true);
  }, 30_000);
});
