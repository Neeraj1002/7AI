import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '../config/env';
import { compositeCardOverlay, renderEditorialCard } from '../editorial-cards';
import { measureIntegratedLufs } from '../agents/video-generation/audio-mix';
import { selectFramingMove } from '../agents/video-generation/framing';
import {
  allocateFrames,
  joinAndMux,
  mixLongAudio,
  renderChapterSegments,
} from '../agents/video-generation/long-render';
import { RENDER_PROFILES } from '../agents/video-generation/render-profile';

const execFileAsync = promisify(execFile);

describe('editorial cards + AI stills + FFmpeg end-to-end integration (R2/R4)', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'editorial-e2e-'));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('renders a multi-scene MP4 mixing chapter-slate, quote-highlight, lower-third still, and focalBox still at exact frame count and -14 LUFS', async () => {
    const profile = RENDER_PROFILES.long;
    const cardsDir = path.join(tmpDir, 'cards');
    const workDir = path.join(tmpDir, 'work');
    await fs.mkdir(workDir, { recursive: true });

    // 1. Code-drawn editorial cards ($0)
    const chapterCard = await renderEditorialCard({
      card: { kind: 'chapter-slate', chapterNumber: 1, title: 'The Sealed Archive', subtitle: 'Opening record' },
      format: 'long',
      outputDir: cardsDir,
      durationSeconds: 3.0,
    });
    const quoteCard = await renderEditorialCard({
      card: { kind: 'quote-highlight', quote: 'Every ledger entry matched the harbour log.', attribution: 'Chief Clerk', highlightSpan: 'harbour log' },
      format: 'long',
      outputDir: cardsDir,
      durationSeconds: 5.0,
    });
    const lowerThird = await renderEditorialCard({
      card: { kind: 'place-date-lower-third', place: 'North Pier', date: '14 October 1924' },
      format: 'long',
      outputDir: cardsDir,
      durationSeconds: 3.0,
    });

    // 2. Stubbed AI stills (2 stills, one composited with lower-third, one with off-center focalBox)
    const still1 = path.join(tmpDir, 'still-1.png');
    const still2 = path.join(tmpDir, 'still-2.png');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=1536x1024', '-frames:v', '1', still1,
    ]);
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'color=c=0x334155:s=1536x1024,drawbox=x=1200:y=200:w=220:h=220:color=orange:t=fill', '-frames:v', '1', still2,
    ]);
    const compositedStill1 = await compositeCardOverlay({
      baseImagePath: still1,
      overlayImagePath: lowerThird.imagePath,
      outputPath: path.join(cardsDir, 'composited-still-1.png'),
      width: profile.width,
      height: profile.height,
    });

    // 3. Allocate exact frames across 4 scenes (total 13.0s = 390 frames @ 30fps)
    const sceneEnds = [3.0, 6.0, 11.0, 13.0];
    const frames = allocateFrames(sceneEnds, profile.fps);
    const totalFrames = frames.reduce((a, b) => a + b, 0);
    expect(totalFrames).toBe(390);

    const chapterPaths = await renderChapterSegments({
      chapters: [
        {
          chapterIndex: 0,
          scenes: [
            {
              sceneIndex: 0,
              imagePath: chapterCard.imagePath,
              frames: frames[0],
              move: selectFramingMove(0, { critical: true }),
            },
            {
              sceneIndex: 1,
              imagePath: compositedStill1,
              frames: frames[1],
              move: selectFramingMove(1, { textMode: 'overlay' }),
            },
            {
              sceneIndex: 2,
              imagePath: quoteCard.imagePath,
              frames: frames[2],
              move: selectFramingMove(2, { critical: true }),
            },
            {
              sceneIndex: 3,
              imagePath: still2,
              frames: frames[3],
              move: 'push-in',
              focalBox: { x0: 0.78, y0: 0.2, x1: 0.92, y1: 0.42 },
            },
          ],
        },
      ],
      workDir: path.join(workDir, 'segments'),
      profile,
    });

    // 4. Synthetic narration audio (13.0s) normalized to -14 LUFS
    const rawVoice = path.join(tmpDir, 'voice.wav');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=13.0', '-ar', '48000', '-ac', '1', rawVoice,
    ]);
    const mixed = await mixLongAudio({
      voicePath: rawVoice,
      voiceDurationSeconds: 13.0,
      tailSeconds: 0,
      bedTracks: [],
      workDir,
      outputPath: path.join(workDir, 'mixed.m4a'),
    });

    const outMp4 = path.join(tmpDir, 'final.mp4');
    const { frameCount } = await joinAndMux({
      chapterPaths,
      audioPath: mixed.audioPath,
      workDir,
      outputPath: outMp4,
    });

    expect(frameCount).toBe(totalFrames);
    const lufs = await measureIntegratedLufs(outMp4);
    expect(lufs).toBeGreaterThanOrEqual(-15.5);
    expect(lufs).toBeLessThanOrEqual(-12.5);
  }, 60_000);
});
