import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NonTransientStageError, TransientStageError } from '../run-pipeline/retry-with-backoff';
import {
  MEDIA_REGISTRY,
  resolveMediaPurpose,
  resolveTranscriptionCapabilities,
  resolveElevenLabsVoiceId,
  WHISPER_RETIREMENT_DATE,
} from './registry';
import {
  buildSfxCacheKey,
  generateElevenLabsSfx,
  probeElevenLabsProvider,
  synthesizeElevenLabsSpeech,
  transcribeElevenLabsScribe,
  validateAndNormalizeWordTimestamps,
} from './elevenlabs-client';
import { generateSfxViaProvider } from './client';

const probeMock = vi.hoisted(() => vi.fn());
vi.mock('./probe', () => ({
  probeAudioSeconds: probeMock,
  probeAudioLoudnessAndPeak: vi.fn(),
}));

describe('whisper-1 deprecation migration & STT capability contracts', () => {
  it('removes whisper-1 from active MEDIA_REGISTRY routing ahead of 2027-02-26', () => {
    expect(WHISPER_RETIREMENT_DATE).toBe('2027-02-26');
    expect(MEDIA_REGISTRY.transcription.model).not.toBe('whisper-1');
    expect(MEDIA_REGISTRY.transcription).toEqual({ provider: 'elevenlabs', model: 'scribe_v2' });
    expect(resolveMediaPurpose('transcription')).toEqual({ provider: 'elevenlabs', model: 'scribe_v2' });
    expect(resolveMediaPurpose('transcription', 'openai')).toEqual({
      provider: 'openai',
      model: 'gpt-transcribe',
    });
  });

  it('verifies word-timestamp support for Scribe v1/v2/v3 and rejects OpenAI gpt-transcribe pre-network', () => {
    for (const model of ['scribe_v1', 'scribe_v2', 'scribe_v3']) {
      const caps = resolveTranscriptionCapabilities(model);
      expect(caps.supportsWordTimestamps).toBe(true);
      expect(caps.responseFormat).toBe('verbose_json');
      expect(caps.deprecated).not.toBe(true);
    }
    expect(resolveTranscriptionCapabilities('gpt-transcribe').supportsWordTimestamps).toBe(false);
    expect(resolveTranscriptionCapabilities('whisper-1').deprecated).toBe(true);
  });

  it('keeps elevenlabs-client.ts isolated strictly behind media/client.ts', async () => {
    const srcRoot = path.resolve(__dirname, '..');
    const offenders: string[] = [];

    async function walk(dir: string): Promise<void> {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name) || /\.test\.(ts|tsx)$/.test(entry.name)) continue;
        if (path.basename(full) === 'client.ts' && dir === __dirname) continue;
        const text = await fs.readFile(full, 'utf8');
        if (
          /from\s+['"][^'"]*elevenlabs-client['"]/.test(text) ||
          /import\(\s*['"][^'"]*elevenlabs-client['"]\s*\)/.test(text)
        ) {
          offenders.push(path.relative(srcRoot, full));
        }
      }
    }

    await walk(srcRoot);
    expect(offenders).toEqual([]);
  });
});

describe('ElevenLabs TTS, Scribe STT, and SHA-256 SFX adapters', () => {
  let tmpDir: string;
  let audioFixture: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'el-media-test-'));
    audioFixture = path.join(tmpDir, 'sample.mp3');
    await fs.writeFile(audioFixture, Buffer.from('fake-mp3-bytes'));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    probeMock.mockReset();
    probeMock.mockResolvedValue(3.2);
  });

  it('sends previous_text, next_text, voice_settings, and resolved voiceId to ElevenLabs TTS', async () => {
    const fetchFn = vi.fn(async () => new Response(Buffer.from('mp3-audio-payload'), { status: 200 }));
    const res = await synthesizeElevenLabsSpeech(
      {
        text: 'Gravity pulls the clay downward every year.',
        voice: 'cedar',
        previousText: 'Earlier pumping drained the aquifer.',
        nextText: 'Engineers built a deeper tunnel.',
        voiceSettings: { stability: 0.45, similarityBoost: 0.8, style: 0.25, speed: 1.02 },
        seed: 42,
      },
      { apiKey: 'test-el-key', fetchFn: fetchFn as unknown as typeof fetch, tmpDir },
    );

    expect(res.provider).toBe('elevenlabs');
    expect(res.model).toBe('eleven_multilingual_v2');
    expect(res.characterCount).toBe('Gravity pulls the clay downward every year.'.length);
    expect(Number(res.costUsd)).toBeGreaterThan(0);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(`/text-to-speech/${resolveElevenLabsVoiceId('cedar')}`);
    const parsedBody = JSON.parse(String(init.body));
    expect(parsedBody).toMatchObject({
      text: 'Gravity pulls the clay downward every year.',
      model_id: 'eleven_multilingual_v2',
      previous_text: 'Earlier pumping drained the aquifer.',
      next_text: 'Engineers built a deeper tunnel.',
      seed: 42,
      voice_settings: {
        stability: 0.45,
        similarity_boost: 0.8,
        style: 0.25,
        speed: 1.02,
      },
    });
  });

  it('classifies ElevenLabs 402 quota exhaustion as NonTransientStageError and 429 as TransientStageError', async () => {
    const quotaFetch = vi.fn(
      async () => new Response(JSON.stringify({ detail: { status: 'quota_exceeded' } }), { status: 402 }),
    );
    await expect(
      synthesizeElevenLabsSpeech(
        { text: 'Hello' },
        { apiKey: 'test-el-key', fetchFn: quotaFetch as unknown as typeof fetch, tmpDir },
      ),
    ).rejects.toBeInstanceOf(NonTransientStageError);

    const rateFetch = vi.fn(async () => new Response('too many requests', { status: 429 }));
    await expect(
      synthesizeElevenLabsSpeech(
        { text: 'Hello' },
        { apiKey: 'test-el-key', fetchFn: rateFetch as unknown as typeof fetch, tmpDir },
      ),
    ).rejects.toBeInstanceOf(TransientStageError);
  });

  it('parses ElevenLabs Scribe word timestamps, ignores spacing/audio_event tokens, and rejects missing words', async () => {
    const okFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            text: 'Aquifer levels dropped.',
            words: [
              { text: 'Aquifer', start: 0.05, end: 0.55, type: 'word' },
              { text: ' ', start: 0.55, end: 0.6, type: 'spacing' },
              { text: 'levels', start: 0.6, end: 1.05, type: 'word' },
              { text: '[breath]', start: 1.05, end: 1.12, type: 'audio_event' },
              { text: 'dropped.', start: 1.12, end: 1.68, type: 'word' },
            ],
          }),
          { status: 200 },
        ),
    );
    const stt = await transcribeElevenLabsScribe(
      { audioPath: audioFixture, model: 'scribe_v2', languageCode: 'en' },
      { apiKey: 'test-el-key', fetchFn: okFetch as unknown as typeof fetch },
    );
    expect(stt.provider).toBe('elevenlabs');
    expect(stt.model).toBe('scribe_v2');
    expect(stt.segments).toEqual([
      { text: 'Aquifer', startMs: 50, endMs: 550 },
      { text: 'levels', startMs: 600, endMs: 1050 },
      { text: 'dropped.', startMs: 1120, endMs: 1680 },
    ]);

    const emptyFetch = vi.fn(
      async () => new Response(JSON.stringify({ text: '', words: [] }), { status: 200 }),
    );
    await expect(
      transcribeElevenLabsScribe(
        { audioPath: audioFixture, model: 'scribe_v2' },
        { apiKey: 'test-el-key', fetchFn: emptyFetch as unknown as typeof fetch },
      ),
    ).rejects.toBeInstanceOf(NonTransientStageError);
  });

  it('rejects negative or inverted word timestamp boundaries', () => {
    expect(() =>
      validateAndNormalizeWordTimestamps([{ text: 'bad', startMs: 900, endMs: 400 }]),
    ).toThrow(/Inverted word timestamp/);
    expect(() =>
      validateAndNormalizeWordTimestamps([{ text: 'bad', startMs: -100, endMs: 200 }]),
    ).toThrow(/Negative word timestamp/);
  });

  it('caches ElevenLabs SFX deterministically by SHA-256 and falls back to procedural CC0 on error', async () => {
    const sfxCacheDir = path.join(tmpDir, 'sfx-cache');
    const fetchFn = vi.fn(async () => new Response(Buffer.from('sfx-mp3-bytes'), { status: 200 }));

    const first = await generateElevenLabsSfx(
      { prompt: 'subtle mechanical latch click', durationSeconds: 0.8 },
      { apiKey: 'test-el-key', fetchFn: fetchFn as unknown as typeof fetch, sfxCacheDir },
    );
    expect(first.cached).toBe(false);
    expect(first.provider).toBe('elevenlabs');
    expect(first.contentHash).toBe(
      buildSfxCacheKey({
        prompt: 'subtle mechanical latch click',
        durationSeconds: 0.8,
        model: 'eleven_text_to_sound_v2',
      }),
    );

    const second = await generateElevenLabsSfx(
      { prompt: 'subtle mechanical latch click', durationSeconds: 0.8 },
      { apiKey: 'test-el-key', fetchFn: fetchFn as unknown as typeof fetch, sfxCacheDir },
    );
    expect(second.cached).toBe(true);
    expect(second.costUsd).toBe('0.000000');
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const failingFetch = vi.fn(async () => new Response('server error', { status: 500 }));
    const fallback = await generateSfxViaProvider(
      { prompt: 'soft transition chime', kind: 'chapter-slate', durationSeconds: 0.75 },
      { apiKey: 'test-el-key', fetchFn: failingFetch as unknown as typeof fetch, cacheDir: sfxCacheDir },
    );
    expect(fallback.provider).toBe('procedural');
    expect(fallback.fallbackUsed).toBe(true);
    expect(fallback.costUsd).toBe('0.000000');
  });

  it('probes scoped ElevenLabs keys via minimal TTS when user_read permission is omitted', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ detail: { status: 'missing_permissions' } }), { status: 401 }),
      )
      .mockResolvedValueOnce(new Response(Buffer.from('ok'), { status: 200 }));

    await expect(
      probeElevenLabsProvider({ apiKey: 'scoped-key', fetchFn: fetchFn as unknown as typeof fetch }),
    ).resolves.toBeUndefined();
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(String(fetchFn.mock.calls[0][0])).toContain('/user');
    expect(String(fetchFn.mock.calls[1][0])).toContain('/text-to-speech/');
  });
});
