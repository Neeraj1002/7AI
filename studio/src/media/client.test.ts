import { describe, it, expect, vi, beforeEach } from 'vitest';

// Sprint 2 Task 1 (D1) — mocked-client test, same rigor the task's own spec
// explicitly allows as an alternative to inspecting a real request payload
// ("confirm by inspecting the real request payload (or a mocked client
// call, same rigor as Week 2's LLM-layer tests)"). This is the layer where
// an unresolved/dropped voice would actually manifest — asserting the exact
// object passed to the real OpenAI SDK call, not just that our own wrapper
// function returns without throwing.

const speechCreateMock = vi.fn();
const transcriptionsCreateMock = vi.fn();

vi.mock('openai', () => {
  class MockAPIError extends Error {}
  class MockOpenAI {
    audio = {
      speech: { create: speechCreateMock },
      transcriptions: { create: transcriptionsCreateMock },
    };
  }
  return { default: Object.assign(MockOpenAI, { APIError: MockAPIError }) };
});

import { synthesizeSpeechViaProvider, transcribeViaProvider, probeSpeechProvider } from './client';
import { DEFAULT_TTS_VOICE } from './registry';

describe('synthesizeSpeechViaProvider (Sprint 2 Task 1, D1)', () => {
  beforeEach(() => {
    speechCreateMock.mockReset();
    speechCreateMock.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) });
  });

  it('passes an explicit voice through to the real OpenAI request payload', async () => {
    await synthesizeSpeechViaProvider({ text: 'hello world', voiceConfig: { voice: 'onyx' }, model: 'tts-1-hd' });
    expect(speechCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ voice: 'onyx', model: 'tts-1-hd', input: 'hello world' }),
    );
  });

  it('falls back to DEFAULT_TTS_VOICE when no voice is given — the unchanged hardcoded behavior every existing call site relies on', async () => {
    await synthesizeSpeechViaProvider({ text: 'hello world', voiceConfig: {}, model: 'tts-1-hd' });
    expect(speechCreateMock).toHaveBeenCalledWith(expect.objectContaining({ voice: DEFAULT_TTS_VOICE }));
  });
});

// Bugs Task 12 (R10.9) - the transient path (429 / 5xx) classification had never been exercised here.
import OpenAI from 'openai';
import { TransientStageError, NonTransientStageError } from '../run-pipeline/retry-with-backoff';

describe('synthesizeSpeechViaProvider error classification', () => {
  const apiError = (status: number) => Object.assign(new OpenAI.APIError(status as never, {} as never, `HTTP ${status}`, {} as never), { status });
  it.each([429, 500, 503])('a %i is transient (retryable)', async (status) => {
    speechCreateMock.mockRejectedValue(apiError(status));
    await expect(synthesizeSpeechViaProvider({ text: 'x', voiceConfig: {}, model: 'tts-1-hd' })).rejects.toBeInstanceOf(TransientStageError);
  });
  it('a 400 is not retried', async () => {
    speechCreateMock.mockRejectedValue(apiError(400));
    await expect(synthesizeSpeechViaProvider({ text: 'x', voiceConfig: {}, model: 'tts-1-hd' })).rejects.toBeInstanceOf(NonTransientStageError);
  });
});

// Review of #104: gpt-4o-mini-tts is booked by measured audio duration; tts-1-hd stays per character.
const probeMock = vi.hoisted(() => vi.fn());
vi.mock('./probe', () => ({ probeAudioSeconds: probeMock }));

describe('synthesizeSpeechViaProvider cost basis', () => {
  beforeEach(() => {
    speechCreateMock.mockReset();
    speechCreateMock.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) });
    probeMock.mockReset();
  });

  it('books gpt-4o-mini-tts by audio duration, not characters', async () => {
    probeMock.mockResolvedValue(120);
    const r = await synthesizeSpeechViaProvider({ text: 'x'.repeat(5000), voiceConfig: { voice: 'ballad' }, model: 'gpt-4o-mini-tts' });
    expect(r.costBasis).toBe('duration');
    expect(r.costUsd).toBe('0.030000'); // 2 min x $0.015, whatever the character count
  });

  it('books tts-1-hd per character and never probes the audio', async () => {
    const r = await synthesizeSpeechViaProvider({ text: 'x'.repeat(1000), voiceConfig: { voice: 'onyx' }, model: 'tts-1-hd' });
    expect(r.costBasis).toBe('characters');
    expect(r.costUsd).toBe('0.030000');
    expect(probeMock).not.toHaveBeenCalled();
  });

  it('falls back to the per-character figure, never $0, when the audio cannot be measured', async () => {
    probeMock.mockRejectedValue(new Error('no ffprobe'));
    const r = await synthesizeSpeechViaProvider({ text: 'x'.repeat(930), voiceConfig: { voice: 'ballad' }, model: 'gpt-4o-mini-tts' });
    expect(r.costBasis).toBe('characters');
    expect(Number(r.costUsd)).toBeGreaterThan(0);
  });
});

describe('transcribeViaProvider word-timestamp contract & probeSpeechProvider', () => {
  beforeEach(() => {
    speechCreateMock.mockReset();
    transcriptionsCreateMock.mockReset();
  });

  it('rejects a model that does not support word-level timestamps before calling OpenAI', async () => {
    await expect(transcribeViaProvider({ audioPath: __filename, model: 'gpt-4o-transcribe' }))
      .rejects.toBeInstanceOf(NonTransientStageError);
    expect(transcriptionsCreateMock).not.toHaveBeenCalled();
  });

  it('rejects an un-timestamped response on non-empty audio instead of returning empty segments silently', async () => {
    transcriptionsCreateMock.mockResolvedValue({ duration: 4.5, words: [] });
    await expect(transcribeViaProvider({ audioPath: __filename, model: 'whisper-1' }))
      .rejects.toBeInstanceOf(NonTransientStageError);
  });

  it('returns word segments and cost when whisper-1 returns word timestamps', async () => {
    transcriptionsCreateMock.mockResolvedValue({
      duration: 2.0,
      words: [
        { word: 'hello', start: 0.1, end: 0.5 },
        { word: 'world', start: 0.6, end: 1.2 },
      ],
    });
    const r = await transcribeViaProvider({ audioPath: __filename, model: 'whisper-1' });
    expect(r.segments).toEqual([
      { text: 'hello', startMs: 100, endMs: 500 },
      { text: 'world', startMs: 600, endMs: 1200 },
    ]);
    expect(r.audioDurationSeconds).toBe(2.0);
  });

  it('supports OpenAI gpt-transcribe with verbose_json word timestamps as whisper-1 replacement', async () => {
    transcriptionsCreateMock.mockResolvedValue({
      duration: 1.5,
      words: [
        { word: 'steel', start: 0.05, end: 0.45 },
        { word: 'gate', start: 0.5, end: 0.95 },
      ],
    });
    const r = await transcribeViaProvider({ audioPath: __filename, model: 'gpt-transcribe' });
    expect(transcriptionsCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-transcribe',
        response_format: 'verbose_json',
        timestamp_granularities: ['word'],
      }),
    );
    expect(r.provider).toBe('openai');
    expect(r.model).toBe('gpt-transcribe');
    expect(r.segments).toEqual([
      { text: 'steel', startMs: 50, endMs: 450 },
      { text: 'gate', startMs: 500, endMs: 950 },
    ]);
  });

  it('probeSpeechProvider uses active TTS model (gpt-4o-mini-tts)', async () => {
    speechCreateMock.mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(8) });
    await probeSpeechProvider();
    expect(speechCreateMock).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4o-mini-tts' }));
  });
});
