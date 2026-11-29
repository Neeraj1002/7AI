import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import { buildAudioFilterGraph, buildBedSilenceFilter, computeBedGainDb, measureIntegratedLufs, parseLoudnormJson } from './audio-mix';
import { parseEbur128Summary } from '../video-intelligence/quality-metrics';
import { audioTimelineProblem, probeAudioTimeline } from './audio-guards';

const execFileAsync = promisify(execFile);

describe('buildAudioFilterGraph (Sprint 4 Task 8, R1)', () => {
  it('always masters: a voice-only render still gets loudnorm to -14 LUFS / -1.5 dBTP and 48 kHz stereo', () => {
    const g = buildAudioFilterGraph({ voiceInputIndex: 1 });
    expect(g).toContain('loudnorm=I=-14:TP=-1.5:LRA=11');
    expect(g).toContain('aresample=48000');
    expect(g).toContain('aformat=channel_layouts=stereo');
    expect(g).not.toContain('amix');
    expect(g.endsWith('[outa]')).toBe(true);
  });

  it('with a bed: the voice is the sidechain key, the mix is not renormalised, loudnorm is last', () => {
    const g = buildAudioFilterGraph({ voiceInputIndex: 1, bedInputIndex: 3, bedGainDb: -6.1 });
    expect(g).toContain('[1:a]aformat=channel_layouts=stereo,asplit=2[voice][key]');
    expect(g).toContain('[3:a]aformat=channel_layouts=stereo,volume=-6.1dB[bedq]');
    expect(g).toContain('[bedq][key]sidechaincompress=threshold=0.02:ratio=8:attack=20:release=300[ducked]');
    expect(g).toContain('amix=inputs=2:duration=first:normalize=0');
    expect(g).not.toContain('weights');
    expect(g.indexOf('amix')).toBeLessThan(g.indexOf('loudnorm'));
  });

  it('pass 2 applies the pass-1 measurement linearly; pass 1 stops at a JSON-printing loudnorm', () => {
    const measured = { inputI: -25.3, inputTp: -9.1, inputLra: 4.2, inputThresh: -35.4, targetOffset: 0.3 };
    const two = buildAudioFilterGraph({ voiceInputIndex: 0, measured });
    expect(two).toContain('measured_I=-25.3:measured_TP=-9.1:measured_LRA=4.2:measured_thresh=-35.4:offset=0.3:linear=true');
    const one = buildAudioFilterGraph({ voiceInputIndex: 0, measureOnly: true });
    expect(one).toContain('print_format=json');
    expect(one).not.toContain('aresample');
  });
});

describe('parseLoudnormJson', () => {
  it('reads the measurement block ffmpeg prints at the end of stderr', () => {
    const stderr = `size=N/A
{
	"input_i" : "-25.31",
	"input_tp" : "-9.10",
	"input_lra" : "4.20",
	"input_thresh" : "-35.41",
	"output_i" : "-14.40",
	"target_offset" : "0.30"
}`;
    expect(parseLoudnormJson(stderr)).toEqual({ inputI: -25.31, inputTp: -9.1, inputLra: 4.2, inputThresh: -35.41, targetOffset: 0.3 });
  });

  it('returns undefined (single-pass fallback) when there is no parsable block', () => {
    expect(parseLoudnormJson('nothing here')).toBeUndefined();
    expect(parseLoudnormJson('{"input_i":"-inf"}')).toBeUndefined();
  });
});

describe('computeBedGainDb', () => {
  it('puts the bed 15 dB under the measured voice, for quiet and loud beds alike', () => {
    expect(computeBedGainDb(-25.7, -34.6)).toBe(-6.1); // quiet synthetic bed: raised
    expect(computeBedGainDb(-25.7, -14)).toBe(-26.7); // loud licensed track: pulled well down
  });

  it('clamps extreme measurements and falls back to 0 dB when unmeasurable', () => {
    expect(computeBedGainDb(-25, -90)).toBe(12);
    expect(computeBedGainDb(-25, 0)).toBe(-40);
    expect(computeBedGainDb(null, -30)).toBe(0);
    expect(computeBedGainDb(-25, null)).toBe(0);
  });
});

describe('buildAudioFilterGraph with silenceWindows (Sprint 6 Task 9, R2)', () => {
  it('produces the exact same filter graph when silenceWindows is empty or undefined', () => {
    const base = buildAudioFilterGraph({ voiceInputIndex: 1, bedInputIndex: 2, bedGainDb: -6.0 });
    expect(buildAudioFilterGraph({ voiceInputIndex: 1, bedInputIndex: 2, bedGainDb: -6.0, silenceWindows: [] })).toBe(base);
    expect(buildBedSilenceFilter([])).toBeUndefined();
  });

  it('inserts smooth volume attenuation before sidechaincompress when silenceWindows are provided and passes real FFmpeg loudnorm', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audio-mix-silence-'));
    try {
      const voicePath = path.join(dir, 'voice.wav');
      const bedPath = path.join(dir, 'bed.wav');
      const outPath = path.join(dir, 'mixed.m4a');

      await execFileAsync(env.FFMPEG_PATH, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=4', '-ar', '24000', voicePath]);
      await execFileAsync(env.FFMPEG_PATH, ['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=5', '-ar', '48000', '-ac', '2', bedPath]);

      const graph = buildAudioFilterGraph({
        voiceInputIndex: 0,
        bedInputIndex: 1,
        bedGainDb: -15,
        voiceDurationSeconds: 4,
        silenceWindows: [{ startSec: 1.5, endSec: 2.8, fadeSec: 0.3 }],
      });
      expect(graph).toContain("volume='1-0.937*");
      expect(graph.indexOf('volume=')).toBeLessThan(graph.indexOf('sidechaincompress'));

      await execFileAsync(env.FFMPEG_PATH, [
        '-y', '-i', voicePath, '-i', bedPath,
        '-filter_complex', graph,
        '-map', '[outa]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000',
        outPath,
      ]);

      const lufs = await measureIntegratedLufs(outPath);
      expect(lufs).not.toBeNull();
      expect(lufs!).toBeGreaterThanOrEqual(-15.5);
      expect(lufs!).toBeLessThanOrEqual(-12.5);

      const { stderr: ebuStderr } = await execFileAsync(env.FFMPEG_PATH, [
        '-hide_banner', '-nostats', '-i', outPath, '-af', 'ebur128=peak=true', '-f', 'null', '-',
      ]);
      const ebu = parseEbur128Summary(ebuStderr);
      expect(ebu.truePeakDb).not.toBeNull();
      expect(ebu.truePeakDb!).toBeLessThanOrEqual(-1.0);
      expect(audioTimelineProblem(await probeAudioTimeline(outPath))).toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
