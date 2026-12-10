import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

vi.hoisted(() => {
  process.env.MEDIA_STUB = '1';
  process.env.AI_VISUALS_STUB = '1';
});

import { generateVideo } from './index';
import { DATA_DIR } from '../../config/paths';
import { env } from '../../config/env';
import { parseEbur128Summary } from '../video-intelligence/quality-metrics';

const execFileAsync = promisify(execFile);

// The inline snapshot covers the shared Shorts mux for both AI stills and
// stock footage. Paths and measured loudness values are normalised so it
// holds across machines; deliberate render changes must update this contract.
function normalise(args: string[], outputDir: string, ttsAudioPath: string): string[] {
  return args.map((a) =>
    a
      .split(ttsAudioPath).join('<tts>')
      .split(outputDir).join('<out>')
      .split(DATA_DIR).join('<data>')
      .replace(/(measured_\w+|offset)=-?[\d.]+/g, '$1=<n>')
      .replace(/voiceDurationSeconds=[\d.]+/g, 'x')
      .replace(/st=[\d.]+/g, 'st=<n>')
      .replace(/volume=-?[\d.]+dB/g, 'volume=<db>')
      .replace(/\\/g, '/'),
  );
}

describe('Shorts render command', () => {
  it('uses a constant frame clock and the shared AAC target', async () => {
    const runId = `shorts-golden-${Date.now()}`;
    const result = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      scriptText: 'The old bridge was built in 1412. It still carries every load that crosses it today. Stone remembers.',
      brandAssets: { captionsEnabled: true } as never,
      plan: {
        visualSource: 'ai-stills',
        stockFootageQuery: 'bridge',
        stillScenePrompts: ['a stone bridge at dawn', 'a stone bridge at dusk', 'a stone bridge in rain'],
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        pacingNotes: 'golden',
        rationale: 'golden',
      },
    });
    const notes = JSON.parse(await fs.readFile(result.artifacts.ffmpegArgsJsonPath, 'utf-8')) as { args: string[]; cwd: string; filterGraphs: { video: string; audio: string } };
    // setpts after fps cut a 36 s stock picture to 13 s on the production ffmpeg: it must not come back.
    expect(notes.filterGraphs.video).not.toContain('setpts');
    // Video and audio are separate graphs: in one graph the production ffmpeg dropped ~3 s chunks of audio under a stock picture.
    expect(notes.args.filter((a) => a === '-filter_complex')).toHaveLength(2);
    expect(notes.filterGraphs.video).toContain('[outv]');
    expect(notes.filterGraphs.video).not.toContain('[outa]');
    expect(notes.filterGraphs.audio).toContain('[outa]');
    expect(notes.filterGraphs.audio).not.toContain('[outv]');
    const normalised = normalise(notes.args, notes.cwd, result.artifacts.ttsAudioPath);
    expect(normalised).toMatchInlineSnapshot(`
      [
        "-y",
        "-i",
        "<out>/1-stills.mp4",
        "-i",
        "<tts>",
        "-filter_complex",
        "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,tpad=stop_mode=clone:stop_duration=1.20,ass=1.ass:fontsdir=../../fonts[outv]",
        "-filter_complex",
        "[1:a]aformat=channel_layouts=stereo,apad=pad_dur=0.700,loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=<n>:measured_TP=<n>:measured_LRA=<n>:measured_thresh=<n>:offset=<n>:linear=true,aresample=48000[outa]",
        "-map",
        "[outv]",
        "-map",
        "[outa]",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "20",
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "30",
        "-fps_mode",
        "cfr",
        "-video_track_timescale",
        "15360",
        "-movflags",
        "+faststart",
        "-c:a",
        "aac",
        "-b:a",
        "320k",
        "-ar",
        "48000",
        "-shortest",
        "1.mp4",
      ]
    `);
    expect(result.output.aspectRatio).toBe('9:16');
    
    await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
  }, 120_000);

  it('mixes event-synced SFX cues (without room-tone) into Shorts audio at -14 LUFS / <= -1.0 dBTP with separate filtergraphs', async () => {
    const runId = `shorts-sfx-${Date.now()}`;
    const result = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      scriptText:
        'In 1911 the expedition left port at dawn. Every chronometer on board was synchronized to the second. By midnight the signal vanished from the log.',
      brandAssets: { captionsEnabled: true } as never,
      plan: {
        visualSource: 'ai-stills',
        stockFootageQuery: 'ship',
        stillScenePrompts: ['a ship leaving port at dawn', 'brass chronometer dial', 'dark ocean at midnight'],
        shortScenes: [
          { words: 'In 1911 the expedition left port at dawn.', prompt: 'a ship leaving port at dawn' },
          {
            words: 'Every chronometer on board was synchronized to the second.',
            prompt: 'brass chronometer dial',
            visualKind: 'editorial-card',
          },
          {
            words: 'By midnight the signal vanished from the log.',
            prompt: 'dark ocean at midnight',
            pacingIntent: 'reveal-hold',
          },
        ],
        editorialCards: [
          null,
          { kind: 'quote-highlight', quote: 'Every chronometer was synchronized to the second.', attribution: 'Log 1911', highlightSpan: 'to the second' },
          null,
        ],
        captionStyle: 'phrase-grouped',
        audioLayer: 'calm',
        pacingNotes: 'sfx-test',
        rationale: 'sfx-test',
      },
    });

    const notes = JSON.parse(await fs.readFile(result.artifacts.ffmpegArgsJsonPath, 'utf-8')) as {
      args: string[];
      filterGraphs: { video: string; audio: string };
    };
    expect(notes.args.filter((a) => a === '-filter_complex')).toHaveLength(2);
    expect(notes.filterGraphs.video).toContain('[outv]');
    expect(notes.filterGraphs.video).not.toContain('[outa]');
    expect(notes.filterGraphs.audio).toContain('[outa]');
    expect(notes.filterGraphs.audio).toContain('amix=inputs=');
    expect(notes.args.some((a) => a.includes('amb-room-tone'))).toBe(false);
    expect(notes.args.some((a) => a.includes('sfx-transition-whoosh'))).toBe(false);
    expect(result.output.sfxCueCount).toBeGreaterThanOrEqual(1);
    expect(result.usage.metadata.sfxCueCount).toBe(result.output.sfxCueCount);

    const { stderr } = await execFileAsync(env.FFMPEG_PATH, [
      '-hide_banner',
      '-nostats',
      '-i',
      result.output.videoPath,
      '-af',
      'ebur128=peak=true',
      '-f',
      'null',
      '-',
    ]);
    const loudness = parseEbur128Summary(stderr);
    expect(loudness.integratedLufs).not.toBeNull();
    expect(loudness.integratedLufs!).toBeGreaterThanOrEqual(-15.5);
    expect(loudness.integratedLufs!).toBeLessThanOrEqual(-12.5);
    expect(loudness.truePeakDb).not.toBeNull();
    expect(loudness.truePeakDb!).toBeLessThanOrEqual(-1.0);

    await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
  }, 120_000);
});
