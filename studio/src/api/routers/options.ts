import { router, publicProcedure } from '../trpc';
import {
  ELEVENLABS_VOICE_CATALOG,
  TTS_MODEL_TIERS,
  TTS_VOICES,
  TTS_VOICE_KEYS,
  resolveElevenLabsTtsModel,
  resolveMediaPurpose,
  resolveTtsPricing,
} from '../../media';
import { env } from '../../config/env';
import { getPresignedDownloadUrl, isR2Configured } from '../../storage/r2-client';
import { VISUAL_SOURCES, AUDIO_LAYERS } from '../../agents/video-generation/plan';

// Sprint 3 Task 9 (R5, optional) — read-only, tenant-independent static data
// (voice/visual-source/mood-tag labels and keys) so the app's own picker
// lists come from the real backend constants instead of a hardcoded copy
// that can drift. No input, no auth beyond the existing global hook —
// nothing here is sensitive or scoped to a caller.
const PREVIEW_LINK_SECONDS = 60 * 60;

// Signed links for a voice's preview files; null when none were generated or storage is not configured.
async function signPreviews(previews: { sad: string; hopeful: string } | null): Promise<{ sad: string; hopeful: string } | null> {
  if (!previews || !isR2Configured()) return null;
  try {
    return {
      sad: await getPresignedDownloadUrl({ key: previews.sad, expiresInSeconds: PREVIEW_LINK_SECONDS }),
      hopeful: await getPresignedDownloadUrl({ key: previews.hopeful, expiresInSeconds: PREVIEW_LINK_SECONDS }),
    };
  } catch (error) {
    console.error(`[options] could not sign voice previews: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

export const optionsRouter = router({
  list: publicProcedure.query(async () => ({
    // Sprint 5 Task 8 (R10 Part B): the enabled voices of the catalog. `key` is the catalog id a channel or run stores
    // (kept as `key` for the app); the model is PR #104's mapping; previews are signed links to the two fixed
    // sentences, null until generated.
    voices: await Promise.all(TTS_VOICE_KEYS.map(async (key) => {
      const voice = TTS_VOICES[key];
      return {
        key,
        label: voice.label,
        provider: 'openai' as const,
        model: resolveMediaPurpose('tts', key).model,
        toneTags: voice.toneTags,
        defaultDirection: voice.defaultDirection,
        licenceNote: voice.licenceNote,
        previews: await signPreviews(voice.previews),
      };
    })).then((openAiVoices) => [
      ...openAiVoices,
      // P4-T4 (AC1): the curated ElevenLabs documentary voices, offered only when the ElevenLabs key is configured.
      // `key` is the el-* preset id a channel or run stores; the model shown is the default (multilingual) tier.
      ...(env.ELEVENLABS_API_KEY
        ? ELEVENLABS_VOICE_CATALOG.map((voice) => ({
            key: voice.id,
            label: voice.label,
            provider: 'elevenlabs' as const,
            model: resolveElevenLabsTtsModel(undefined),
            toneTags: voice.toneTags,
            defaultDirection: '',
            licenceNote: 'ElevenLabs premade voice (commercial use under the ElevenLabs plan).',
            previews: null,
          }))
        : []),
    ]),
    // P4-T4 (AC1): ElevenLabs model tiers with their real per-1k-character price, for New Brief and Channel settings.
    ttsModelTiers: TTS_MODEL_TIERS.map((tier) => {
      const model = resolveElevenLabsTtsModel(tier);
      return {
        key: tier,
        label: tier === 'flash' ? 'Balanced (Flash)' : 'Studio (Multilingual)',
        model,
        usdPer1kChars: Math.round(resolveTtsPricing(model).perCharacterUsd * 1000 * 10_000) / 10_000,
      };
    }),
    visualSources: VISUAL_SOURCES,
    moodTags: AUDIO_LAYERS,
  })),
});
