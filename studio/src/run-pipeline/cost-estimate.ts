import { resolvePurpose, resolvePricing } from '../llm';
import {
  ELEVENLABS_SCRIBE_MODEL,
  ELEVENLABS_SFX_MODEL,
  resolveElevenLabsTtsModel,
  resolveMediaPurpose,
  resolveSfxPricing,
  resolveTtsPricing,
  resolveTranscriptionPricing,
  type TtsModelTier,
} from '../media';
import { DEFAULT_GENERATIVE_VIDEO_FRACTION, MAX_WORDS_PER_VISUAL_BATCH } from '../agents/visual-director/schema';
import { resolveAiVisualsPurpose, resolveImagePricing, resolvePlanningStillUsd } from '../ai-visuals/registry';
import { resolveVideoRatePerSecondUsd, type AiVideoModelKey } from '../ai-video';
import { MAX_HERO_STILLS_LONG, MAX_HERO_STILLS_SHORT } from '../ai-visuals/sizes';
import type { DirectionPresetKey } from '../channel-direction/presets';
import type { VideoKind } from '../formats/manifest';
import { LONG_WORDS_PER_MINUTE } from '../agents/script-generation/long-form';
import { longStillCount } from '../agents/video-generation/plan-long';
import type { VisualSource } from '../agents/video-generation/plan';
import { RENDER_MAX } from '../packaging/constants';

// Sprint 4 Task 9 (R7): a pre-flight cost estimate from the real unit prices
// (never hard-coded rates), so the brief screen can suggest a per-video limit and
// runs.create can refuse a video the channel cannot afford. The token and
// character counts are planning assumptions. Checked against the real 2-minute run of
// 2026-10-11: estimated $0.4125, actually paid $0.4032 (reports/task9.md).

// One pace for the script target and the estimate (calibrated from a real run; see long-form.ts).
export { LONG_WORDS_PER_MINUTE };
export const SHORT_WORDS_PER_MINUTE = 150;
const CHARS_PER_WORD = 6; // average English word plus its space
const TOKENS_PER_WORD = 1.4;
const SHORT_SECONDS_PER_STILL = 2.5;
const ATTEMPTS_WORST_CASE = 3;
// Estimated share of Long-form stills that use `images.edit` continuity references.
const DEFAULT_LONG_CONTINUITY_EDIT_FRACTION = 0.25;
// Phase 4 Task 1: calibrated Path B Explainer visual mix (~5% selective AI video, ~35% $0 deterministic diagrams).
// P4-T4: the video fraction has one owner (visual-director/schema), re-exported here for existing callers.
export { DEFAULT_GENERATIVE_VIDEO_FRACTION };
// P4-T4 (AC2): per-call Visual Director system/schema prompt carried by every batch (low effort, few reasoning tokens).
const VISUAL_DIRECTOR_PROMPT_TOKENS_PER_CALL = 2_500;
const DEFAULT_EXPLAINER_DIAGRAM_FRACTION = 0.35;
const DEFAULT_EXPLAINER_SECONDS_PER_STILL = 7.0;
const EXPLAINER_WORDS_PER_MINUTE = 145;
const DEFAULT_EXPLAINER_SFX_CUES_PER_MIN = 0.8;
const DEFAULT_EXPLAINER_SFX_DURATION_SEC = 2;
// Sprint 5 Task 8 (D1): automatic retries may spend up to this many times the estimate in total; past it the
// run pauses and asks. Also what a new run's default spend limit is built from.
export const RETRY_ALLOWANCE_FACTOR = 2;

// One rule for how many stills a long video gets, shared with the planner that actually asks for them.
export const longFormStillCount = longStillCount;

export type CostEstimate = {
  estimateUsd: number; // one attempt
  worstCaseUsd: number; // three attempts; the still cache means stills are paid once
  suggestedMaxUsd: number;
  // Sprint 5 Task 8 (R8.1): what a run may spend including automatic retries, and the range to show.
  retryAllowanceUsd: number;
  rangeUsd: { minUsd: number; maxUsd: number };
  // packagingUsd (Sprint 6 Task 1): a long video's curiosity packages and thumbnails, or a Short's opening; paid once per run.
  breakdown: {
    stillsUsd: number;
    scriptWorkUsd: number;
    narrationUsd: number;
    transcriptionUsd: number;
    llmUsd: number;
    stillCount: number;
    packagingUsd: number;
    generativeVideoUsd?: number;
    sfxUsd?: number;
  };
};

function llmUsd(purpose: Parameters<typeof resolvePurpose>[0], inputTokens: number, outputTokens: number): number {
  const price = resolvePricing(resolvePurpose(purpose).model);
  return (inputTokens * price.inputPerMillionUsd + outputTokens * price.outputPerMillionUsd) / 1_000_000;
}

const roundUsd = (n: number) => Math.round(n * 10_000) / 10_000;

// The retry allowance (estimate x RETRY_ALLOWANCE_FACTOR), rounded up to the next $0.50: the default
// per-video spend limit.
export function suggestMaxUsd(estimateUsd: number): number {
  return Math.ceil((estimateUsd * RETRY_ALLOWANCE_FACTOR) / 0.5 - 1e-9) * 0.5;
}

export function estimateRunCost(params: {
  videoKind: VideoKind;
  targetSeconds: number;
  secondsPerStill?: number | null;
  editorialCardCount?: number;
  visualSource?: VisualSource;
  hybridStillFraction?: number;
  continuityEditFraction?: number;
  presetKey?: DirectionPresetKey | string | null;
  ttsProvider?: 'openai' | 'elevenlabs';
  // P4-T4 (AC1): ElevenLabs model tier (flash is half the multilingual per-character price).
  ttsModelTier?: TtsModelTier | null;
  // P4-T4 (AC1): ElevenLabs /with-timestamps alignment replaces Scribe; false prices the Scribe fallback.
  nativeAlignment?: boolean;
  generativeVideoFraction?: number;
  videoModel?: AiVideoModelKey;
}): CostEstimate {
  const long = params.videoKind === 'long';
  const isPathBExplainer = long && params.presetKey === 'explainer';
  const words = Math.round((params.targetSeconds / 60) * (long ? LONG_WORDS_PER_MINUTE : SHORT_WORDS_PER_MINUTE));

  const imageModel = resolveAiVisualsPurpose('still-generation').model;
  const imagePricing = resolveImagePricing(imageModel);
  const scriptTokens = Math.round(words * TOKENS_PER_WORD);

  if (isPathBExplainer) {
    const explainerWords = Math.round((params.targetSeconds / 60) * EXPLAINER_WORDS_PER_MINUTE);
    const explainerScriptTokens = Math.round(explainerWords * TOKENS_PER_WORD);
    const genVideoFrac = Math.max(0, Math.min(0.25, params.generativeVideoFraction ?? DEFAULT_GENERATIVE_VIDEO_FRACTION));
    const genVideoSeconds = Math.round(params.targetSeconds * genVideoFrac);
    const generativeVideoUsd =
      genVideoSeconds * resolveVideoRatePerSecondUsd(params.videoModel ?? 'veo-lite', { resolution: '720p', audio: false });

    const stillCoveredSeconds = Math.max(0, params.targetSeconds - genVideoSeconds);
    const rawStillCount = longStillCount(stillCoveredSeconds, params.secondsPerStill ?? DEFAULT_EXPLAINER_SECONDS_PER_STILL);
    const deterministicCount =
      params.editorialCardCount ?? Math.round(rawStillCount * DEFAULT_EXPLAINER_DIAGRAM_FRACTION);
    const nonDiagramStills = Math.max(0, rawStillCount - Math.max(0, deterministicCount));
    const stillFraction =
      params.visualSource === 'stock-footage'
        ? 0
        : params.visualSource === 'hybrid'
          ? Math.max(0, Math.min(1, params.hybridStillFraction ?? 0.5))
          : 1;
    const stillCount = Math.round(nonDiagramStills * stillFraction);
    const heroCount = stillCount > 0 ? Math.min(stillCount, MAX_HERO_STILLS_LONG) : 0;
    const heroFraction = stillCount > 0 ? heroCount / stillCount : 0;
    const stillUnitUsd = resolvePlanningStillUsd(imagePricing, {
      landscape: true,
      continuityEditFraction: params.continuityEditFraction ?? DEFAULT_LONG_CONTINUITY_EDIT_FRACTION,
      heroFraction,
    });
    const stillsUsd = stillCount * stillUnitUsd;

    const useElevenLabs = (params.ttsProvider ?? 'elevenlabs') === 'elevenlabs';
    const narrationUsd =
      explainerWords *
      CHARS_PER_WORD *
      resolveTtsPricing(
        useElevenLabs ? resolveElevenLabsTtsModel(params.ttsModelTier ?? undefined) : resolveMediaPurpose('tts').model,
      ).perCharacterUsd;
    // ElevenLabs returns character alignment with the audio, so word timings cost nothing extra; Scribe is
    // only the per-chunk fallback when that alignment fails validation.
    const nativeAlignment = useElevenLabs && params.nativeAlignment !== false;
    const transcriptionUsd = nativeAlignment
      ? 0
      : params.targetSeconds *
        resolveTranscriptionPricing(
          useElevenLabs ? ELEVENLABS_SCRIBE_MODEL : resolveMediaPurpose('transcription').model,
        ).perSecondUsd;
    const sfxSeconds = Math.max(
      0,
      Math.round((params.targetSeconds / 60) * DEFAULT_EXPLAINER_SFX_CUES_PER_MIN) * DEFAULT_EXPLAINER_SFX_DURATION_SEC,
    );
    const sfxUsd = sfxSeconds * resolveSfxPricing(ELEVENLABS_SFX_MODEL).perSecondUsd;

    const scriptWork =
      llmUsd('intake-parsing', 600, 150) +
      llmUsd('research-grounding', 4_000, 2_500) +
      llmUsd('story-architect', 4_500, 2_500) +
      llmUsd('script-generation', 4_500, explainerScriptTokens + 400) +
      llmUsd('script-review', explainerScriptTokens + 2_000, 1_000) +
      llmUsd('story-cold-reader', 1_200, 500);
    const beatCount = Math.max(12, Math.ceil(params.targetSeconds / (params.secondsPerStill ?? DEFAULT_EXPLAINER_SECONDS_PER_STILL)));
    // P4-T4 (AC2): ~480-word batches, so a 600 s script is ~4 Visual Director calls, each carrying the prompt.
    const visualBatches = Math.max(1, Math.ceil(explainerWords / MAX_WORDS_PER_VISUAL_BATCH));
    const videoWork =
      llmUsd(
        'visual-director',
        explainerScriptTokens + visualBatches * VISUAL_DIRECTOR_PROMPT_TOKENS_PER_CALL,
        beatCount * 120,
      ) +
      llmUsd('multimodal-video-critic', Math.round(params.targetSeconds * 300) + 3_000, 1_500);

    const packagingUsd =
      llmUsd('packaging-brief', explainerScriptTokens + 1_200, 700) +
      llmUsd('packaging-concepts', explainerScriptTokens + 2_200, 3_500) +
      llmUsd('packaging-cold-reader', 1_200, 600) +
      RENDER_MAX *
        (llmUsd('packaging-defect-check', 1_800, 400) +
          llmUsd('packaging-payoff', explainerScriptTokens + 1_800, 700) +
          llmUsd('packaging-critic', 1_800, 300)) +
      RENDER_MAX * 2 * llmUsd('packaging-compare', 1_800, 150) +
      RENDER_MAX * resolvePlanningStillUsd(imagePricing, { landscape: true });

    const llm = scriptWork + videoWork;
    const perAttempt = stillsUsd + generativeVideoUsd + narrationUsd + transcriptionUsd + sfxUsd + llm;
    const rest = generativeVideoUsd + narrationUsd + transcriptionUsd + sfxUsd + videoWork;
    const estimateUsd = roundUsd(perAttempt + packagingUsd);
    return {
      estimateUsd,
      worstCaseUsd: roundUsd(stillsUsd + scriptWork + rest * ATTEMPTS_WORST_CASE + packagingUsd),
      suggestedMaxUsd: suggestMaxUsd(estimateUsd),
      retryAllowanceUsd: roundUsd(estimateUsd * RETRY_ALLOWANCE_FACTOR),
      rangeUsd: { minUsd: estimateUsd, maxUsd: roundUsd(estimateUsd * RETRY_ALLOWANCE_FACTOR) },
      breakdown: {
        stillsUsd: roundUsd(stillsUsd),
        generativeVideoUsd: roundUsd(generativeVideoUsd),
        scriptWorkUsd: roundUsd(scriptWork),
        narrationUsd: roundUsd(narrationUsd),
        transcriptionUsd: roundUsd(transcriptionUsd),
        sfxUsd: roundUsd(sfxUsd),
        llmUsd: roundUsd(llm),
        stillCount,
        packagingUsd: roundUsd(packagingUsd),
      },
    };
  }

  const rawStillCount = long
    ? longStillCount(params.targetSeconds, params.secondsPerStill)
    : Math.min(20, Math.max(6, Math.ceil(params.targetSeconds / (params.secondsPerStill ?? SHORT_SECONDS_PER_STILL))));
  // Standalone editorial cards render deterministically at $0 image-gen API cost.
  const nonCardStills = Math.max(0, rawStillCount - Math.max(0, params.editorialCardCount ?? 0));
  const stillFraction =
    params.visualSource === 'stock-footage'
      ? 0
      : params.visualSource === 'hybrid'
        ? Math.max(0, Math.min(1, params.hybridStillFraction ?? 0.5))
        : 1;
  const stillCount = Math.round(nonCardStills * stillFraction);

  const heroCount =
    stillCount > 0 ? Math.min(stillCount, long ? MAX_HERO_STILLS_LONG : MAX_HERO_STILLS_SHORT) : 0;
  const heroFraction = stillCount > 0 ? heroCount / stillCount : 0;
  const stillUnitUsd = resolvePlanningStillUsd(imagePricing, {
    landscape: long,
    continuityEditFraction: long ? (params.continuityEditFraction ?? DEFAULT_LONG_CONTINUITY_EDIT_FRACTION) : 0,
    heroFraction,
  });
  const stillsUsd = stillCount * stillUnitUsd;
  const narrationUsd = words * CHARS_PER_WORD * resolveTtsPricing(resolveMediaPurpose('tts').model).perCharacterUsd;
  const transcriptionUsd =
    params.targetSeconds * resolveTranscriptionPricing(resolveMediaPurpose('transcription').model).perSecondUsd;

  const sceneTokens = stillCount * 80; // one planner prompt per still
  const scriptWork =
    llmUsd('intake-parsing', 600, 150) +
    llmUsd('script-generation', 3_000 + (long ? 1_500 : 0), scriptTokens + 200) +
    llmUsd('script-review', scriptTokens + 1_500, 700);
  const planningBatches = long ? Math.max(1, Math.ceil(stillCount / 12)) : 1;
  const planningInputTokens = long
    ? planningBatches * (Math.round(scriptTokens / Math.min(planningBatches, 6)) + 2_200)
    : scriptTokens + 2_000;
  const videoWork =
    llmUsd('video-production-planning', planningInputTokens, sceneTokens + planningBatches * 250) +
    // The Video Review call: up to 12 key frames (about 1,600 tokens each) and a short verdict.
    llmUsd('video-intelligence-own-draft', 12 * 1_600 + 800, 300);

  // Sprint 6 Task 1 (decision 4): the packaging step is part of what a video costs. Its text calls are the
  // brief, six concepts and the cold reader; its pictures are RENDER_MAX stills at the same price the video's
  // stills use. It runs once at Gate 2 and is reused by a Revise, so it is added once and not per attempt.
  const packagingUsd = long
    ? llmUsd('packaging-brief', scriptTokens + 1_200, 700) +
      llmUsd('packaging-concepts', scriptTokens + 2_200, 3_500) +
      llmUsd('packaging-cold-reader', 1_200, 600) +
      // PR B: per picture a defect check, the payoff check (the script and one image) and the critic; then every
      // pair of survivors is compared in both orders.
      RENDER_MAX * (llmUsd('packaging-defect-check', 1_800, 400) + llmUsd('packaging-payoff', scriptTokens + 1_800, 700) + llmUsd('packaging-critic', 1_800, 300)) +
      RENDER_MAX * 2 * llmUsd('packaging-compare', 1_800, 150) +
      RENDER_MAX * resolvePlanningStillUsd(imagePricing, { landscape: true })
    // R7: a Short's opening is the curiosity brief and one cold-reader read of its hook line; its picture replaces the first still.
    : llmUsd('packaging-brief', scriptTokens + 1_200, 700) + llmUsd('packaging-cold-reader', 300, 150);

  const llm = scriptWork + videoWork;
  const perAttempt = stillsUsd + narrationUsd + transcriptionUsd + llm;
  // Video retries reuse the approved script and its single automatic review.
  const rest = narrationUsd + transcriptionUsd + videoWork;
  const estimateUsd = roundUsd(perAttempt + packagingUsd);
  return {
    estimateUsd,
    worstCaseUsd: roundUsd(stillsUsd + scriptWork + rest * ATTEMPTS_WORST_CASE + packagingUsd),
    suggestedMaxUsd: suggestMaxUsd(estimateUsd),
    retryAllowanceUsd: roundUsd(estimateUsd * RETRY_ALLOWANCE_FACTOR),
    rangeUsd: { minUsd: estimateUsd, maxUsd: roundUsd(estimateUsd * RETRY_ALLOWANCE_FACTOR) },
    breakdown: {
      stillsUsd: roundUsd(stillsUsd),
      scriptWorkUsd: roundUsd(scriptWork),
      narrationUsd: roundUsd(narrationUsd),
      transcriptionUsd: roundUsd(transcriptionUsd),
      llmUsd: roundUsd(llm),
      stillCount,
      packagingUsd: roundUsd(packagingUsd),
    },
  };
}
