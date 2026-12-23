import { describe, it, expect, vi } from 'vitest';

// Sprint 5 Task 8 (R10 Part B): options.list lists the enabled catalog voices, with signed preview links when previews exist.
const r2 = vi.hoisted(() => ({ configured: true }));
const elKey = vi.hoisted(() => ({ value: 'test-key' as string | undefined }));
vi.mock('../../config/env', async (orig) => {
  const actual = await orig<typeof import('../../config/env')>();
  return {
    ...actual,
    env: new Proxy(actual.env, {
      get: (target, prop) => (prop === 'ELEVENLABS_API_KEY' ? elKey.value : Reflect.get(target, prop)),
    }),
  };
});
vi.mock('../../storage/r2-client', () => ({
  isR2Configured: () => r2.configured,
  getPresignedDownloadUrl: async ({ key }: { key: string }) => `https://signed.example/${key}`,
}));
vi.mock('../../media', async (orig) => {
  const actual = await orig<typeof import('../../media')>();
  return { ...actual, TTS_VOICES: { ...actual.TTS_VOICES, coral: { ...actual.TTS_VOICES.coral, previews: { sad: 'voice-previews/coral/sad.mp3', hopeful: 'voice-previews/coral/hopeful.mp3' } } } };
});

import { optionsRouter } from './options';

const caller = () => optionsRouter.createCaller({ tenantId: 't', userId: 'u', role: 'owner' } as never);

describe('options.list voices', () => {
  it('lists every enabled voice with its catalog fields; key is the stored id', async () => {
    const voices = (await caller().list()).voices.filter((v) => v.provider === 'openai');
    expect(voices).toHaveLength(15);
    const ballad = voices.find((v) => v.key === 'ballad-documentary')!;
    expect(ballad).toMatchObject({ label: 'Ballad (documentary)', provider: 'openai', model: 'gpt-4o-mini-tts' });
    expect(ballad.defaultDirection).toMatch(/documentary narrator/);
    expect(ballad.toneTags.length).toBeGreaterThan(0);
    expect(ballad.licenceNote.length).toBeGreaterThan(0);
  });

  it('signs the two preview links of every voice, null without storage', async () => {
    const voices = (await caller().list()).voices.filter((v) => v.provider === 'openai');
    expect(voices.find((v) => v.key === 'coral')!.previews).toEqual({ sad: 'https://signed.example/voice-previews/coral/sad.mp3', hopeful: 'https://signed.example/voice-previews/coral/hopeful.mp3' });
    // every catalog voice has its two previews (uploaded 19 Oct 2026)
    expect(voices.every((v) => v.previews?.sad.includes(`voice-previews/${v.key}/sad.mp3`))).toBe(true);
    r2.configured = false;
    expect((await caller().list()).voices.find((v) => v.key === 'coral')!.previews).toBeNull();
    r2.configured = true;
  });

  it('P4-T4: lists the ElevenLabs voices only when the ElevenLabs key is set, plus both TTS tiers with prices', async () => {
    const withKey = await caller().list();
    const el = withKey.voices.filter((v) => v.provider === 'elevenlabs');
    expect(el.map((v) => v.key)).toEqual(['el-brian', 'el-george', 'el-daniel', 'el-chris', 'el-alice', 'el-rachel']);
    expect(el[0]).toMatchObject({ model: 'eleven_multilingual_v2', previews: null });
    expect(withKey.ttsModelTiers).toEqual([
      { key: 'multilingual', label: 'Studio (Multilingual)', model: 'eleven_multilingual_v2', usdPer1kChars: 0.18 },
      { key: 'flash', label: 'Balanced (Flash)', model: 'eleven_flash_v2_5', usdPer1kChars: 0.09 },
    ]);
    elKey.value = undefined;
    expect((await caller().list()).voices.some((v) => v.provider === 'elevenlabs')).toBe(false);
    elKey.value = 'test-key';
  });
});
