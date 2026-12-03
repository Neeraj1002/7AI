import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import { VOICE_CATALOG, resolvePairedQuoteVoice } from '../../media/voice-catalog.config';
import { chunkKey, inferQuoteSpeakerGender, segmentChapterQuotes } from './long-narration';
import { buildAudioCueSheet } from './sfx-cues';
import { buildAudioFilterGraph } from './audio-mix';
import { ensureSfxAssetFile, findSfxAsset, creditLinesForSfx, SFX_MANIFEST } from '../../audio-bed/sfx-manifest';
import { checkAsrScriptIntelligibility, runAudioQa } from '../video-intelligence/audio-qa';

const execFileAsync = promisify(execFile);

describe('Sprint 7 Task 2: multi-voice pairing, cue-sheet SFX & audio QA', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('resolves an enabled contrasting quote voice for every enabled catalog voice', () => {
    for (const entry of VOICE_CATALOG.filter((e) => e.enabled)) {
      const paired = resolvePairedQuoteVoice(entry.id);
      expect(paired).not.toBe(entry.id);
      expect(VOICE_CATALOG.some((e) => e.enabled && e.id === paired)).toBe(true);
    }
  });

  it('keeps male documentary quote voices male when speaker is male or unmarked, and switches to female for female speakers', () => {
    const byId = new Map(VOICE_CATALOG.map((e) => [e.id, e]));
    const malePairForBallad = resolvePairedQuoteVoice('ballad-documentary', { speakerGender: 'male' });
    const neutralPairForBallad = resolvePairedQuoteVoice('ballad-documentary', { speakerGender: 'neutral' });
    const femalePairForBallad = resolvePairedQuoteVoice('ballad-documentary', { speakerGender: 'female' });
    expect(byId.get(malePairForBallad)?.voiceGender).toBe('male');
    expect(byId.get(malePairForBallad)?.providerVoiceId).not.toBe('ballad');
    expect(byId.get(neutralPairForBallad)?.voiceGender).toBe('male');
    expect(byId.get(femalePairForBallad)?.voiceGender).toBe('female');
    expect(resolvePairedQuoteVoice('cedar')).toBe('ash');

    const maleChapter = 'He was unhappy with the shipment. His servant walked back empty. One line reads, "Who am I that you treat me this way?"';
    const maleSegs = segmentChapterQuotes(maleChapter);
    expect(maleSegs.find((s) => s.speakerRole === 'quote')?.speakerGender).toBe('male');

    const femaleChapter = 'She sealed the envelope on the table: "Do not return before the morning train." Nobody answered.';
    const femaleSegs = segmentChapterQuotes(femaleChapter);
    expect(femaleSegs.find((s) => s.speakerRole === 'quote')?.speakerGender).toBe('female');
    expect(inferQuoteSpeakerGender(femaleChapter, femaleChapter.indexOf('"'), femaleChapter.length)).toBe('female');
  });

  it('segments verbatim quotes without inventing or dropping text and separates chunkKey by speakerRole', () => {
    const chapter = 'The witness wrote: "We arrived at the harbour just before midnight and saw the lights go out." Nobody answered.';
    const segs = segmentChapterQuotes(chapter);
    expect(segs).toHaveLength(3);
    expect(segs[0].speakerRole).toBe('narrator');
    expect(segs[1].speakerRole).toBe('quote');
    expect(segs[1].text).toContain('We arrived at the harbour');
    expect(segs[2].speakerRole).toBe('narrator');

    const kNarrator = chunkKey('marin', 'gpt-4o-mini-tts', null, 'Hello world', 'narrator');
    const kQuote = chunkKey('marin', 'gpt-4o-mini-tts', null, 'Hello world', 'quote');
    expect(kNarrator).not.toBe(kQuote);
  });

  it('builds deterministic audio cue sheet enforcing cooldowns and AudioSilenceWindow suppression', () => {
    const cues = buildAudioCueSheet({
      totalDurationSec: 40,
      chapterTimings: [
        { startSec: 0, endSec: 15, title: 'Ch1' },
        { startSec: 15, endSec: 28, title: 'Ch2' },
        { startSec: 28, endSec: 40, title: 'Ch3' },
      ],
      scenes: [
        { startSec: 2, endSec: 6, visualKind: 'editorial-card' },
        { startSec: 4, endSec: 8, visualKind: 'editorial-card' }, // < 6s cooldown: suppressed
        { startSec: 20, endSec: 25, pacingIntent: 'reveal-hold' }, // inside silenceWindow: suppressed
        { startSec: 35, endSec: 39, purpose: 'transition' }, // triggers transition-whoosh outside cooldown
      ],
      silenceWindows: [
        { startSec: 13.6, endSec: 15 }, // pause ending right at Ch2 start: must NOT drop chapter-slate at 15!
        { startSec: 19, endSec: 21 },
      ],
    });

    expect(cues.some((c) => c.timestampSec === 2 && c.kind === 'card-tick')).toBe(true);
    expect(cues.some((c) => c.timestampSec === 4)).toBe(false);
    expect(cues.some((c) => c.timestampSec === 20)).toBe(false);
    expect(cues.some((c) => c.timestampSec === 15 && c.kind === 'chapter-slate')).toBe(true);
    expect(cues.some((c) => c.timestampSec === 35 && c.kind === 'transition-whoosh')).toBe(true);
    expect(cues.some((c) => c.timestampSec === 0 && c.kind === 'room-tone')).toBe(true);
    expect(findSfxAsset('chapter-slate')!.defaultGainDb).toBeGreaterThanOrEqual(-8);
    expect(findSfxAsset('room-tone')!.defaultGainDb).toBeGreaterThanOrEqual(-20);
    expect(creditLinesForSfx(SFX_MANIFEST)).toEqual([]);

    const noRoomTone = buildAudioCueSheet({
      totalDurationSec: 40,
      includeRoomTone: false,
      silenceWindows: [{ startSec: 0, endSec: 2 }],
    });
    expect(noRoomTone.some((c) => c.kind === 'room-tone')).toBe(false);

    const suppressedRoomTone = buildAudioCueSheet({
      totalDurationSec: 15,
      silenceWindows: [{ startSec: 0, endSec: 2 }],
    });
    expect(suppressedRoomTone.some((c) => c.timestampSec === 0 && c.kind === 'room-tone')).toBe(false);
  });

  it('generates all procedural SFX stems with hash-keyed filenames and mixes voice + SFX in FFmpeg', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 's7-t2-mix-'));
    dirs.push(tmp);
    const sfxDir = path.join(tmp, 'sfx');
    const paths = await Promise.all(SFX_MANIFEST.map((a) => ensureSfxAssetFile(a, sfxDir)));
    for (const p of paths) {
      const sfxStat = await fs.stat(p);
      expect(sfxStat.size).toBeGreaterThan(1000);
      expect(path.basename(p)).toMatch(/-[0-9a-f]{8}\.wav$/);
    }
    const asset = findSfxAsset('chapter-slate')!;
    const sfxPath = await ensureSfxAssetFile(asset, sfxDir);
    const voicePath = path.join(tmp, 'voice.wav');
    const outPath = path.join(tmp, 'mixed.m4a');

    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=3.0',
      '-ar', '48000', '-ac', '1', '-af', 'volume=-18dB', voicePath,
    ]);

    const filter = buildAudioFilterGraph({
      voiceInputIndex: 0,
      sfxInputs: [{ inputIndex: 1, delayMs: 500, gainDb: asset.defaultGainDb }],
    });
    expect(filter).toContain('adelay=500|500');
    expect(filter).toContain('amix=inputs=2:duration=first:normalize=0');

    await execFileAsync(env.FFMPEG_PATH, [
      '-y', '-i', voicePath, '-i', sfxPath,
      '-filter_complex', filter,
      '-map', '[outa]', '-c:a', 'aac', '-b:a', '192k', outPath,
    ]);
    const st = await fs.stat(outPath);
    expect(st.size).toBeGreaterThan(1000);
  }, 30_000);

  it('flags missing proper nouns and dropped words in ASR-vs-script intelligibility QA', async () => {
    const defects = checkAsrScriptIntelligibility({
      scriptText: 'The expedition reached Reykjavik before winter arrived in November.',
      transcriptWords: [
        { text: 'The', startMs: 0, endMs: 200 },
        { text: 'expedition', startMs: 200, endMs: 700 },
        { text: 'reached', startMs: 700, endMs: 1100 },
        { text: 'winter', startMs: 1100, endMs: 1600 },
      ],
    });
    expect(defects.some((d) => d.kind === 'proper_noun_mismatch' && d.word === 'reykjavik')).toBe(true);
    expect(defects.some((d) => d.kind === 'dropped_word')).toBe(true);

    const ok = await runAudioQa({
      scriptText: 'The expedition reached Reykjavik before winter.',
      transcriptWords: [
        { text: 'The', startMs: 0, endMs: 200 },
        { text: 'expedition', startMs: 200, endMs: 600 },
        { text: 'reached', startMs: 600, endMs: 900 },
        { text: 'Reykjavik', startMs: 900, endMs: 1400 },
        { text: 'before', startMs: 1400, endMs: 1700 },
        { text: 'winter.', startMs: 1700, endMs: 2100 },
      ],
    });
    expect(ok.passed).toBe(true);
    expect(ok.defects).toHaveLength(0);
  });
});
