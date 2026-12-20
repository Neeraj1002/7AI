import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

vi.hoisted(() => {
  process.env.MEDIA_STUB = '1';
});

import {
  narrateChapters,
  normalizeSpeechAudio,
  probeAudioDurationSeconds,
  SILENCE_TRIM_VERSION,
  TTS_TARGET_LUFS,
  CHAPTER_GAP_SECONDS,
  CLUE_REVEAL_GAP_SECONDS,
  CHUNK_GAP_SECONDS,
  chapterGapSecondsFor,
  chunkKey,
  splitIntoChunks,
} from './long-narration';
import { expandCommaGroupedNumbersForTts } from './spoken-numbers';
import { measureIntegratedLufs } from './audio-mix';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';

const execFileAsync = promisify(execFile);

// Real ffmpeg, stubbed TTS/Whisper (MEDIA_STUB): checks the chunking, the gaps, the timings and the
// per-chunk cache without spending anything.
const sentence = 'The old bridge was built in 1412 and it still carries every load that crosses it today. ';
const chapters = [
  { title: 'Short one', text: sentence.repeat(3).trim() },
  { title: 'Very long', text: sentence.repeat(55).trim() }, // ~4,900 characters: two chunks
  { title: 'Last', text: sentence.repeat(2).trim() },
];

describe('narrateChapters (Sprint 4 Task 9, R3)', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'narration-'));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('chunks the long chapter, joins with the gaps, and times each chapter', async () => {
    expect(splitIntoChunks(chapters[1].text).length).toBe(2);
    const paid: Array<{ ttsCharacters: number; transcriptionSeconds: number }> = [];
    const n = await narrateChapters({
      chapters,
      workDir: path.join(dir, 'work'),
      outputPath: path.join(dir, 'a.mp3'),
      onPaid: (p) => {
        paid.push(p);
      },
    });

    expect(n.chunks).toHaveLength(4);
    expect(n.chapterTimings).toHaveLength(3);
    // Gaps: 250 ms between chapters, 80 ms between the chunks of one chapter.
    expect(n.chapterTimings[1].startSec - n.chapterTimings[0].endSec).toBeCloseTo(CHAPTER_GAP_SECONDS, 2);
    expect(n.chunks[2].startSec - n.chunks[1].endSec).toBeCloseTo(CHUNK_GAP_SECONDS, 2);
    expect(n.chapterTimings[2].endSec).toBeLessThanOrEqual(n.durationSeconds + 0.1);
    expect(n.chapterTimings[2].endSec).toBeGreaterThan(n.durationSeconds - 0.3);
    // Word times are offset onto the full timeline and stay ordered.
    for (let i = 1; i < n.words.length; i += 1) expect(n.words[i].startMs).toBeGreaterThanOrEqual(n.words[i - 1].startMs);
    expect(n.words.at(-1)!.endMs / 1000).toBeLessThanOrEqual(n.durationSeconds + 0.2);
    // Spend is reported per request: a TTS call and a Whisper call for each chunk.
    expect(paid.filter((p) => p.ttsCharacters > 0)).toHaveLength(4);
    expect(paid.filter((p) => p.transcriptionSeconds > 0)).toHaveLength(4);
    expect(n.ttsCharacters).toBe(chapters.reduce((s, c) => s + splitIntoChunks(c.text).join('').length, 0));
  }, 120_000);

  it('a second call (retry or restart) pays for nothing: every chunk comes from the cache', async () => {
    const paid = vi.fn();
    const n = await narrateChapters({
      chapters,
      workDir: path.join(dir, 'work'),
      outputPath: path.join(dir, 'b.mp3'),
      onPaid: paid,
    });
    expect(paid).not.toHaveBeenCalled();
    expect(n.cachedChunks).toBe(4);
    expect(n.ttsCostUsd).toBe(0);
    expect(n.words.length).toBeGreaterThan(100);
  }, 120_000);

  it('regenerates only a missing cached narration chunk', async () => {
    const args = { chapters, workDir: path.join(dir, 'work'), outputPath: path.join(dir, 'c.mp3') };
    const first = await narrateChapters(args);
    await fs.rm(first.chunks[0].audioPath);
    const paid = vi.fn();
    const resumed = await narrateChapters({ ...args, outputPath: path.join(dir, 'd.mp3'), onPaid: paid });
    expect(resumed.cachedChunks).toBe(3);
    expect(paid).toHaveBeenCalledTimes(2); // TTS and transcription for the missing chunk.
    expect(paid.mock.calls.every(([p]) => p.chapterIndex === 0 && p.chunkIndex === 0)).toBe(true);
  }, 120_000);

  it('invalidates chunkKey when effectiveDirection changes', () => {
    const k1 = chunkKey('coral', 'gpt-4o-mini-tts', null, 'Hello world.');
    const k2 = chunkKey('coral', 'gpt-4o-mini-tts', 'Measured documentary cadence.', 'Hello world.');
    expect(k1).not.toBe(k2);
  });

  it('uses clue/reveal pauses when chapterSceneRoles indicate a clue or reveal transition', async () => {
    expect(chapterGapSecondsFor({ chapterIndex: 0 })).toBe(0);
    expect(chapterGapSecondsFor({ chapterIndex: 1 })).toBe(CHAPTER_GAP_SECONDS);
    expect(chapterGapSecondsFor({ chapterIndex: 1, presetKey: 'puzzle-reveal' })).toBe(0.65);
    expect(chapterGapSecondsFor({ chapterIndex: 1, prevChapterHasClue: true })).toBe(CLUE_REVEAL_GAP_SECONDS);
    expect(chapterGapSecondsFor({ chapterIndex: 1, nextChapterIsReveal: true })).toBe(CLUE_REVEAL_GAP_SECONDS);

    const n = await narrateChapters({
      chapters: chapters.slice(0, 2),
      chapterSceneRoles: [{ hasClue: true }, { opensReveal: true }],
      workDir: path.join(dir, 'work-clue'),
      outputPath: path.join(dir, 'clue.mp3'),
    });
    expect(n.chapterTimings[1].startSec - n.chapterTimings[0].endSec).toBeCloseTo(CLUE_REVEAL_GAP_SECONDS, 2);
  }, 120_000);

  it('keeps contrasting male voice for male-attributed quotes under ballad-documentary while preserving female attribution contrast', async () => {
    const n = await narrateChapters({
      voice: 'ballad-documentary',
      multiVoice: true,
      chapters: [
        {
          title: 'Male Quote',
          text: 'The customer wrote back in anger. He sent a tablet to Ur: "Why have you treated my servant with such contempt at the gate?" The messenger returned.',
        },
        {
          title: 'Female Quote',
          text: 'Later she signed her own reply: "Do not deliver poor copper to our household again."',
        },
      ],
      workDir: path.join(dir, 'work-gender-quotes'),
      outputPath: path.join(dir, 'gender-quotes.mp3'),
    });
    const maleQuoteChunk = n.chunks.find((c) => c.chapterIndex === 0 && c.speakerRole === 'quote');
    const femaleQuoteChunk = n.chunks.find((c) => c.chapterIndex === 1 && c.speakerRole === 'quote');
    expect(maleQuoteChunk?.voice).toBe('ash');
    expect(femaleQuoteChunk?.voice).toBe('sage');
  }, 120_000);

  it('normalizes quiet raw speech audio consistently to -16 LUFS via normalizeSpeechAudio', async () => {
    const rawPath = path.join(dir, 'quiet-raw.mp3');
    const normPath = path.join(dir, 'norm-speech.mp3');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=240:duration=2.0',
      '-af',
      'volume=-28dB',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      rawPath,
    ]);
    await normalizeSpeechAudio(rawPath, normPath);
    const lufs = await measureIntegratedLufs(normPath);
    expect(lufs).not.toBeNull();
    expect(lufs!).toBeGreaterThanOrEqual(TTS_TARGET_LUFS - 1.5);
    expect(lufs!).toBeLessThanOrEqual(TTS_TARGET_LUFS + 1.5);
  }, 30_000);

  it('caches Short-form segmented narration on disk for both unquoted and quoted scripts and reports $0 paid on retry', async () => {
    const { synthesizeSegmentedNarration } = await import('./long-narration');
    const unquotedArgs = {
      text: 'This is a plain short script without any quotes.',
      voice: 'coral',
      multiVoice: true,
      workDir: path.join(dir, 'short-unquoted-work'),
      outputPath: path.join(dir, 'short-unquoted-1.mp3'),
    };
    const first = await synthesizeSegmentedNarration(unquotedArgs);
    expect(first.usedQuoteVoice).toBe(false);
    expect(first.paidCharacters).toBeGreaterThan(0);

    const retry = await synthesizeSegmentedNarration({
      ...unquotedArgs,
      outputPath: path.join(dir, 'short-unquoted-2.mp3'),
    });
    expect(retry.paidCharacters).toBe(0);
    expect(retry.paidCostUsd).toBe(0);
    expect(retry.cachedChunks).toBe(1);

    const quotedArgs = {
      text: 'The founder paused and wrote: "Keep the ledger honest." Everyone nodded.',
      voice: 'coral',
      multiVoice: true,
      workDir: path.join(dir, 'short-quoted-work'),
      outputPath: path.join(dir, 'short-quoted-1.mp3'),
    };
    const firstQuoted = await synthesizeSegmentedNarration(quotedArgs);
    expect(firstQuoted.usedQuoteVoice).toBe(true);
    expect(firstQuoted.paidCharacters).toBeGreaterThan(0);

    const retryQuoted = await synthesizeSegmentedNarration({
      ...quotedArgs,
      outputPath: path.join(dir, 'short-quoted-2.mp3'),
    });
    expect(retryQuoted.paidCharacters).toBe(0);
    expect(retryQuoted.paidCostUsd).toBe(0);
    expect(retryQuoted.cachedChunks).toBeGreaterThanOrEqual(1);
  }, 60_000);

  it('strips leading/trailing silence and clamps excessive intra-chunk pauses without distorting speech', async () => {
    const rawPath = path.join(dir, 'padded-speech.mp3');
    const trimmedPath = path.join(dir, 'trimmed-speech.mp3');
    // 0.6s silence + 0.5s tone + 1.1s internal silence + 0.5s tone + 0.6s trailing silence = 3.3s total
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.6',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5:sample_rate=24000',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=1.1',
      '-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.5:sample_rate=24000',
      '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=0.6',
      '-filter_complex', '[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[out]',
      '-map', '[out]',
      '-c:a', 'libmp3lame', '-b:a', '128k',
      rawPath,
    ]);
    const beforeDur = await probeAudioDurationSeconds(rawPath);
    expect(beforeDur).toBeGreaterThan(3.1);

    await normalizeSpeechAudio(rawPath, trimmedPath, undefined, { trimSilence: true });
    const afterDur = await probeAudioDurationSeconds(trimmedPath);
    // Expected: ~0.5s + ~0.35s clamped pause + ~0.5s ≈ 1.35s (definitely < 2.2s and > 1.0s)
    expect(afterDur).toBeGreaterThan(1.0);
    expect(afterDur).toBeLessThan(2.2);

    // Cache key changes when SILENCE_TRIM_VERSION or repairNonce is added
    const baseKey = chunkKey('cedar', 'eleven_multilingual_v2', 'calm', 'Hello world');
    const trimmedKey = chunkKey('cedar', 'eleven_multilingual_v2', 'calm', 'Hello world', 'narrator', [
      SILENCE_TRIM_VERSION,
    ]);
    const repairedKey = chunkKey('cedar', 'eleven_multilingual_v2', 'calm', 'Hello world', 'narrator', [
      SILENCE_TRIM_VERSION,
      'repair:r1-abc',
    ]);
    expect(trimmedKey).not.toBe(baseKey);
    expect(repairedKey).not.toBe(trimmedKey);
  }, 30_000);

  it('expands comma-grouped 4+ digit counts before initial TTS while preserving calendar years', async () => {
    const sample =
      'Between 1953 and 1986, engineers moved from 1,836 casualties to over 2,000 sensors by 1997.';
    const expanded = expandCommaGroupedNumbersForTts(sample);
    expect(expanded).toBe(
      'Between 1953 and 1986, engineers moved from one thousand eight hundred thirty-six casualties to over two thousand sensors by 1997.',
    );
    expect(expandCommaGroupedNumbersForTts('Scale factor 1,234.5 holds.')).toBe('Scale factor 1,234.5 holds.');

    const n = await narrateChapters({
      chapters: [{ title: 'Counts and years', text: sample }],
      workDir: path.join(dir, 'num-expand-work'),
      outputPath: path.join(dir, 'num-expand.mp3'),
    });
    expect(n.chunks[0]?.text).toContain('one thousand eight hundred thirty-six');
    expect(n.chunks[0]?.text).toContain('two thousand');
    expect(n.chunks[0]?.text).toContain('1953');
    expect(n.chunks[0]?.text).toContain('1986');
    expect(n.chunks[0]?.text).toContain('1997');
  }, 60_000);
});
