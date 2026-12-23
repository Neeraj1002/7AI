import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';

// Real ffmpeg; the TTS provider is replaced by a fake that renders a tone/silence pattern and reports the
// word timings a /with-timestamps response would carry. No network, no spend.
const media = vi.hoisted(() => ({
  synthesizeSpeech: vi.fn(),
  transcribe: vi.fn(),
}));
vi.mock('../../media', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../media')>();
  return { ...actual, synthesizeSpeech: media.synthesizeSpeech, transcribe: media.transcribe };
});

import {
  computeSilenceTrimEdits,
  detectSilences,
  parseSilenceDetectOutput,
  remapNativeWordsThroughSilenceTrim,
} from './native-alignment-remap';
import {
  narrateChapters,
  normalizeSpeechAudio,
  probeAudioDurationSeconds,
  TTS_CLAMPED_INTERNAL_PAUSE_SEC,
  TTS_MAX_INTERNAL_PAUSE_SEC,
  TTS_SILENCE_TRIM_THRESHOLD_DB,
} from './long-narration';

const execFileAsync = promisify(execFile);

// Raw "speech": 0.30 s lead silence, word A (1.0 s tone), 1.20 s pause, word B (0.8 s tone), 0.30 s tail.
const LEAD = 0.3;
const A = 1.0;
const PAUSE = 1.2;
const B = 0.8;
const TAIL = 0.3;
const RAW_WORDS = [
  { text: 'Locks', startMs: LEAD * 1000, endMs: (LEAD + A) * 1000 },
  { text: 'lift.', startMs: (LEAD + A + PAUSE) * 1000, endMs: (LEAD + A + PAUSE + B) * 1000 },
];

async function renderPattern(outPath: string): Promise<void> {
  const tone = (d: number) => `sine=frequency=220:sample_rate=44100:duration=${d}`;
  const sil = (d: number) => `anullsrc=r=44100:cl=mono:d=${d}`;
  const parts = [sil(LEAD), tone(A), sil(PAUSE), tone(B), sil(TAIL)];
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  for (const p of parts) args.push('-f', 'lavfi', '-t', '5', '-i', p);
  const labels = parts.map((_, i) => `[${i}:a]aformat=sample_fmts=fltp:channel_layouts=mono:sample_rates=44100[a${i}]`).join(';');
  args.push(
    '-filter_complex',
    `${labels};${parts.map((_, i) => `[a${i}]`).join('')}concat=n=${parts.length}:v=0:a=1[out]`,
    '-map',
    '[out]',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '128k',
    outPath,
  );
  await execFileAsync(env.FFMPEG_PATH, args);
}

describe('native alignment remap — pure functions', () => {
  it('parses silencedetect output, including an open trailing silence', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 0',
      '[silencedetect @ 0x1] silence_end: 0.31 | silence_duration: 0.31',
      '[silencedetect @ 0x1] silence_start: 1.30',
      '[silencedetect @ 0x1] silence_end: 2.50 | silence_duration: 1.2',
      '[silencedetect @ 0x1] silence_start: 3.30',
    ].join('\n');
    expect(parseSilenceDetectOutput(stderr, 3.6)).toEqual([
      { startSec: 0, endSec: 0.31 },
      { startSec: 1.3, endSec: 2.5 },
      { startSec: 3.3, endSec: 3.6 },
    ]);
  });

  it('removes edges fully, calibrates one kept length for long internal pauses, and remaps words after each edit', () => {
    const silences = [
      { startSec: 0, endSec: 0.3 },
      { startSec: 1.3, endSec: 1.7 }, // 0.4 s: not touched (<= 0.55 s)
      { startSec: 2.0, endSec: 3.2 }, // 1.2 s: shortened
      { startSec: 4.0, endSec: 4.3 },
    ];
    // Measured: the filter kept 0.9 s of the long pause (raw 4.3 - edges 0.6 - removed 0.3 = 3.4).
    const edits = computeSilenceTrimEdits({
      silences,
      rawDurationSec: 4.3,
      trimmedDurationSec: 3.4,
      maxInternalPauseSec: 0.55,
      clampedPauseSec: 0.35,
    })!;
    expect(edits.map((e) => [Number(e.startSec.toFixed(3)), Number(e.endSec.toFixed(3))])).toEqual([
      [0, 0.3],
      [2.9, 3.2],
      [4.0, 4.3],
    ]);
    const out = remapNativeWordsThroughSilenceTrim({
      words: [
        { text: 'a', startMs: 300, endMs: 1300 },
        { text: 'b', startMs: 3200, endMs: 4000 },
      ],
      edits,
      rawDurationSec: 4.3,
      trimmedDurationSec: 3.4,
    })!;
    expect(out[0].startMs).toBeCloseTo(0, 5);
    expect(out[0].endMs).toBeCloseTo(1000, 5);
    expect(out[1].startMs).toBeCloseTo(3200 - 300 - 300, 5);
  });

  it('rejects measurements no silence trim could produce (implausible kept pause, or audio grew)', () => {
    const base = { maxInternalPauseSec: 0.55, clampedPauseSec: 0.35, rawDurationSec: 4.3 };
    const silences = [
      { startSec: 0, endSec: 0.3 },
      { startSec: 2.0, endSec: 3.2 },
      { startSec: 4.0, endSec: 4.3 },
    ];
    // Kept length would be 0.05 s (< clamped - tolerance).
    expect(computeSilenceTrimEdits({ ...base, silences, trimmedDurationSec: 2.55 })).toBeNull();
    // Trimmed is longer than raw minus edges.
    expect(computeSilenceTrimEdits({ ...base, silences, trimmedDurationSec: 4.2 })).toBeNull();
    // No long pause, yet 0.5 s vanished internally.
    expect(
      computeSilenceTrimEdits({ ...base, silences: [silences[0], silences[2]], trimmedDurationSec: 3.2 }),
    ).toBeNull();
  });

  it('refuses (returns null) when the predicted trimmed length disagrees with the measured one', () => {
    expect(
      remapNativeWordsThroughSilenceTrim({
        words: [{ text: 'a', startMs: 0, endMs: 500 }],
        edits: [{ startSec: 0, endSec: 0.3 }],
        rawDurationSec: 2,
        trimmedDurationSec: 2, // nothing was actually trimmed
      }),
    ).toBeNull();
  });
});

describe('native alignment remap — real ffmpeg trim', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'native-remap-'));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("predicts the silence filter's own edits closely enough to keep word timings on the trimmed audio", async () => {
    const raw = path.join(dir, 'raw.mp3');
    const trimmed = path.join(dir, 'trimmed.mp3');
    await renderPattern(raw);
    await normalizeSpeechAudio(raw, trimmed, undefined, { trimSilence: true });
    const rawSec = await probeAudioDurationSeconds(raw);
    const trimmedSec = await probeAudioDurationSeconds(trimmed);
    const silences = await detectSilences({
      audioPath: raw,
      thresholdDb: TTS_SILENCE_TRIM_THRESHOLD_DB,
      minSilenceSec: 0.04,
      rawDurationSec: rawSec,
    });
    const edits = computeSilenceTrimEdits({
      silences,
      rawDurationSec: rawSec,
      trimmedDurationSec: trimmedSec,
      maxInternalPauseSec: TTS_MAX_INTERNAL_PAUSE_SEC,
      clampedPauseSec: TTS_CLAMPED_INTERNAL_PAUSE_SEC,
    });
    expect(edits).not.toBeNull();
    const remapped = remapNativeWordsThroughSilenceTrim({
      words: RAW_WORDS,
      edits: edits!,
      rawDurationSec: rawSec,
      trimmedDurationSec: trimmedSec,
    });
    expect(remapped).not.toBeNull();
    // Ground truth from the trimmed file itself: word B starts where its one remaining internal pause ends.
    const trimmedSilences = await detectSilences({
      audioPath: trimmed,
      thresholdDb: TTS_SILENCE_TRIM_THRESHOLD_DB,
      minSilenceSec: 0.04,
      rawDurationSec: trimmedSec,
    });
    const pauseInTrimmed = trimmedSilences.find((s) => s.startSec > 0.05 && s.endSec < trimmedSec - 0.05)!;
    expect(pauseInTrimmed).toBeDefined();
    // Word A starts at the head of the trimmed file; word B lands within 80 ms of where it really is.
    expect(remapped![0].startMs).toBeLessThan(80);
    expect(Math.abs(remapped![1].startMs - pauseInTrimmed.endSec * 1000)).toBeLessThan(80);
    expect(remapped![1].endMs).toBeLessThanOrEqual(trimmedSec * 1000 + 250);
  });
});

describe('narrateChapters uses native timings and skips Scribe (P4-T4)', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'native-narrate-'));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    media.synthesizeSpeech.mockReset();
    media.transcribe.mockReset();
  });

  const fakeTts = (withWords: boolean) => async (text: string) => {
    const audioPath = path.join(dir, `tts-${Math.random().toString(36).slice(2)}.mp3`);
    await renderPattern(audioPath);
    return {
      audioPath,
      characterCount: text.length,
      costUsd: (text.length * 0.00009).toFixed(6),
      provider: 'elevenlabs' as const,
      model: 'eleven_flash_v2_5',
      ...(withWords && { wordTimestamps: RAW_WORDS, alignmentSource: 'elevenlabs-native' as const }),
    };
  };

  it('aligns from native timings at $0.00 transcription and records the chosen model in the request', async () => {
    media.synthesizeSpeech.mockImplementation(fakeTts(true));
    const n = await narrateChapters({
      chapters: [{ title: 'One', text: 'Locks lift.' }],
      ttsProvider: 'elevenlabs',
      ttsModelTier: 'flash',
      workDir: path.join(dir, 'w1'),
      outputPath: path.join(dir, 'n1.mp3'),
    });
    expect(media.transcribe).not.toHaveBeenCalled();
    expect(n.transcriptionCostUsd).toBe(0);
    expect(n.nativeAlignedChunks).toBe(1);
    expect(n.words.map((w) => w.text)).toEqual(['Locks', 'lift.']);
    expect(media.synthesizeSpeech.mock.calls[0][1]).toMatchObject({ provider: 'elevenlabs', model: 'eleven_flash_v2_5' });
  });

  it('falls back to transcription when the provider returned no timings, and when the caller prefers STT', async () => {
    media.synthesizeSpeech.mockImplementation(fakeTts(false));
    media.transcribe.mockResolvedValue({
      segments: RAW_WORDS.map((w) => ({ ...w, startMs: w.startMs - 300, endMs: w.endMs - 300 })),
      audioDurationSeconds: 2.2,
      costUsd: '0.000134',
      provider: 'elevenlabs',
      model: 'scribe_v2',
    });
    const a = await narrateChapters({
      chapters: [{ title: 'One', text: 'Locks lift.' }],
      ttsProvider: 'elevenlabs',
      workDir: path.join(dir, 'w2'),
      outputPath: path.join(dir, 'n2.mp3'),
    });
    expect(media.transcribe).toHaveBeenCalledTimes(1);
    expect(a.sttAlignedChunks).toBe(1);
    expect(a.transcriptionCostUsd).toBeGreaterThan(0);

    media.synthesizeSpeech.mockImplementation(fakeTts(true));
    const b = await narrateChapters({
      chapters: [{ title: 'One', text: 'Locks lift again.' }],
      ttsProvider: 'elevenlabs',
      preferNativeAlignment: false,
      workDir: path.join(dir, 'w3'),
      outputPath: path.join(dir, 'n3.mp3'),
    });
    expect(media.transcribe).toHaveBeenCalledTimes(2);
    expect(b.sttAlignedChunks).toBe(1);
  });
});
