import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  countSpokenWords,
  elevenlabsAlignmentToWordSegments,
  synthesizeElevenLabsSpeech,
  validateNativeWordAlignment,
} from './elevenlabs-client';
import { resolveElevenLabsTtsModel, resolveMediaPurpose } from './registry';

const probeMock = vi.hoisted(() => vi.fn());
vi.mock('./probe', () => ({
  probeAudioSeconds: probeMock,
  probeAudioLoudnessAndPeak: vi.fn(),
}));

// Builds an ElevenLabs-shaped character alignment for `text`: each character lasts `charSec`, and any
// character listed in `pauses` is followed by that many extra seconds of silence.
function buildAlignment(text: string, charSec = 0.05, pauses: Record<number, number> = {}) {
  const characters: string[] = [];
  const character_start_times_seconds: number[] = [];
  const character_end_times_seconds: number[] = [];
  let t = 0.1;
  [...text].forEach((ch, i) => {
    characters.push(ch);
    character_start_times_seconds.push(Number(t.toFixed(3)));
    t += charSec;
    character_end_times_seconds.push(Number(t.toFixed(3)));
    t += pauses[i] ?? 0;
  });
  return { characters, character_start_times_seconds, character_end_times_seconds };
}

describe('elevenlabsAlignmentToWordSegments', () => {
  it('turns a multi-word sentence into word timings, punctuation attached to its word', () => {
    const text = 'Aquifer levels dropped, fast.';
    const words = elevenlabsAlignmentToWordSegments(buildAlignment(text))!;
    expect(words.map((w) => w.text)).toEqual(['Aquifer', 'levels', 'dropped,', 'fast.']);
    // First word starts at its first character and ends at its last.
    expect(words[0].startMs).toBeCloseTo(100, 5);
    expect(words[0].endMs).toBeCloseTo(100 + 7 * 50, 5);
    for (let i = 1; i < words.length; i += 1) expect(words[i].startMs).toBeGreaterThanOrEqual(words[i - 1].endMs);
  });

  it('keeps hyphenated numbers as one word and drops speechless tokens (lone dashes, ellipses)', () => {
    const text = 'About twenty-five meters — then ... 1,953 deaths.';
    const words = elevenlabsAlignmentToWordSegments(buildAlignment(text))!;
    expect(words.map((w) => w.text)).toEqual(['About', 'twenty-five', 'meters', 'then', '1,953', 'deaths.']);
    expect(words).toHaveLength(countSpokenWords(text));
  });

  it('carries real pauses into the gaps between words', () => {
    const text = 'Seal. Then wait.';
    // A 0.8 s pause after "Seal." (index 4 is the period).
    const words = elevenlabsAlignmentToWordSegments(buildAlignment(text, 0.05, { 4: 0.8 }))!;
    expect(words[1].startMs - words[0].endMs).toBeGreaterThanOrEqual(800);
  });

  it('returns null for missing, mismatched or non-finite alignment arrays', () => {
    expect(elevenlabsAlignmentToWordSegments(undefined)).toBeNull();
    expect(elevenlabsAlignmentToWordSegments({ characters: ['a'] })).toBeNull();
    expect(
      elevenlabsAlignmentToWordSegments({
        characters: ['a', 'b'],
        character_start_times_seconds: [0],
        character_end_times_seconds: [0.1, 0.2],
      }),
    ).toBeNull();
    expect(
      elevenlabsAlignmentToWordSegments({
        characters: ['a'],
        character_start_times_seconds: ['x'],
        character_end_times_seconds: [0.1],
      }),
    ).toBeNull();
  });
});

describe('validateNativeWordAlignment', () => {
  it('accepts full coverage inside the audio and rejects partial coverage or overrun', () => {
    const text = 'Gravity pulls the clay downward every year.';
    const segments = elevenlabsAlignmentToWordSegments(buildAlignment(text))!;
    expect(validateNativeWordAlignment({ requestText: text, segments, audioDurationSeconds: 3 })).toHaveLength(7);
    // Two words missing -> below 98 % coverage -> null (caller falls back to Scribe).
    expect(validateNativeWordAlignment({ requestText: text, segments: segments.slice(0, 5), audioDurationSeconds: 3 })).toBeNull();
    // Timings run past the audio -> null.
    expect(validateNativeWordAlignment({ requestText: text, segments, audioDurationSeconds: 1 })).toBeNull();
    expect(validateNativeWordAlignment({ requestText: text, segments: null })).toBeNull();
  });
});

describe('synthesizeElevenLabsSpeech /with-timestamps', () => {
  let tmpDir: string;
  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'el-native-test-'));
  });
  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    probeMock.mockReset();
    probeMock.mockResolvedValue(4);
  });

  const text = 'The locks lift ships twenty-six meters.';

  it('returns native word timestamps from `alignment` with zero extra calls', async () => {
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            audio_base64: Buffer.from('mp3').toString('base64'),
            alignment: buildAlignment(text),
            normalized_alignment: buildAlignment('The locks lift ships twenty six meters.'),
          }),
          { status: 200 },
        ),
    );
    const res = await synthesizeElevenLabsSpeech(
      { text, voice: 'el-brian', model: resolveElevenLabsTtsModel('flash') },
      { apiKey: 'k', fetchFn: fetchFn as unknown as typeof fetch, tmpDir },
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(res.model).toBe('eleven_flash_v2_5');
    expect(res.alignmentSource).toBe('elevenlabs-native');
    expect(res.wordTimestamps?.map((w) => w.text)).toEqual(['The', 'locks', 'lift', 'ships', 'twenty-six', 'meters.']);
    const body = JSON.parse(String((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.model_id).toBe('eleven_flash_v2_5');
  });

  it('falls back to `normalized_alignment` when `alignment` is absent, and to no timings when neither validates', async () => {
    const normalizedOnly = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ audio_base64: Buffer.from('mp3').toString('base64'), normalized_alignment: buildAlignment(text) }),
          { status: 200 },
        ),
    );
    const a = await synthesizeElevenLabsSpeech({ text }, { apiKey: 'k', fetchFn: normalizedOnly as unknown as typeof fetch, tmpDir });
    expect(a.wordTimestamps).toHaveLength(6);

    // Normalized text spelled the number out ("twenty six" = 2 words) and plain alignment is missing -> the
    // word count no longer matches the request -> no native timings, so the caller transcribes (Scribe).
    const mismatch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            audio_base64: Buffer.from('mp3').toString('base64'),
            normalized_alignment: buildAlignment('The locks lift ships twenty six meters, every single time.'),
          }),
          { status: 200 },
        ),
    );
    const b = await synthesizeElevenLabsSpeech({ text }, { apiKey: 'k', fetchFn: mismatch as unknown as typeof fetch, tmpDir });
    expect(b.wordTimestamps).toBeUndefined();
    expect(b.alignmentSource).toBeUndefined();
  });
});

describe('ttsModelTier routing', () => {
  it('routes flash to eleven_flash_v2_5 and leaves the default on eleven_multilingual_v2', () => {
    expect(resolveMediaPurpose('tts', 'cedar', 'elevenlabs')).toEqual({ provider: 'elevenlabs', model: 'eleven_multilingual_v2' });
    expect(resolveMediaPurpose('tts', 'cedar', 'elevenlabs', 'flash')).toEqual({ provider: 'elevenlabs', model: 'eleven_flash_v2_5' });
    // Tier never changes OpenAI routing.
    expect(resolveMediaPurpose('tts', 'cedar', 'openai', 'flash').provider).toBe('openai');
  });

  it('speaks an el-* preset through its paired OpenAI voice when routed to OpenAI', () => {
    expect(resolveMediaPurpose('tts', 'el-brian', 'openai')).toEqual({ provider: 'openai', model: 'gpt-4o-mini-tts' });
  });
});
