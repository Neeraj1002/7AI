import { LENGTHS, type Option } from './pipeline-options';
import { flags } from './feature-flags';
import { formatKeyField } from './brief-extras';
import { longRunFields, type VideoKind } from './long-brief';

export const DEFAULT_VISUAL_SOURCE = 'hybrid';
export const DEFAULT_SHORT_LENGTH: (typeof LENGTHS)[number] = 45;
export const DEFAULT_VOICE = 'alloy';
export const BY_SCRIPT_MOOD_LABEL = 'By script mood';

export type ChannelDefaultsLike = {
  defaultVisualSource?: string | null;
  defaultVoice?: string | null;
  defaultAudioLayer?: string | null;
  defaultShortLength?: number | null;
};

export type BriefOptionParams = {
  visualSource?: string;
  voice?: string;
  audioLayer?: string;
  targetDurationSec?: string;
};

/**
 * Returns the visual source options available for the selected video kind.
 * Long-form supports AI + Motion ('hybrid') and AI images ('ai-stills') only.
 */
export function visualOptionsForKind(visualSources: readonly Option[], isLong: boolean): Option[] {
  return isLong ? visualSources.filter((v) => v.value !== 'stock-footage') : [...visualSources];
}

/**
 * Normalizes a visual source value for the selected video kind, replacing legacy
 * 'auto' or unsupported 'stock-footage' (on Long-form) with 'hybrid'.
 */
export function resolveVisualForKind(visual: string | null | undefined, isLong: boolean): string {
  if (!visual || visual === 'auto') return DEFAULT_VISUAL_SOURCE;
  if (isLong && visual === 'stock-footage') return DEFAULT_VISUAL_SOURCE;
  return visual;
}

/**
 * Resolves the Short length chip value from explicit route params, channel defaults,
 * or the 45s platform default.
 */
export function resolveShortLength(
  paramTargetDurationSec: string | undefined,
  channelDefaultShortLength: number | null | undefined,
): (typeof LENGTHS)[number] {
  const fromParam = Number(paramTargetDurationSec);
  if ((LENGTHS as readonly number[]).includes(fromParam)) {
    return fromParam as (typeof LENGTHS)[number];
  }
  if (
    channelDefaultShortLength !== null &&
    channelDefaultShortLength !== undefined &&
    (LENGTHS as readonly number[]).includes(channelDefaultShortLength)
  ) {
    return channelDefaultShortLength as (typeof LENGTHS)[number];
  }
  return DEFAULT_SHORT_LENGTH;
}

/**
 * Resolves initial New brief option selections directly from route params and channel defaults.
 */
export function resolveInitialBriefOptions(args: {
  params?: BriefOptionParams;
  channel?: ChannelDefaultsLike;
  isLong: boolean;
}): {
  visual: string;
  length: (typeof LENGTHS)[number];
  voice: string;
  music: string | null;
} {
  const { params, channel, isLong } = args;
  return {
    visual: resolveVisualForKind(params?.visualSource ?? channel?.defaultVisualSource ?? DEFAULT_VISUAL_SOURCE, isLong),
    length: resolveShortLength(params?.targetDurationSec, channel?.defaultShortLength),
    voice: params?.voice ?? channel?.defaultVoice ?? DEFAULT_VOICE,
    music: params?.audioLayer ?? channel?.defaultAudioLayer ?? null,
  };
}

/**
 * Builds Background music sheet options: omits 'By script mood' when the channel
 * already configures a default mood, and includes it otherwise.
 */
export function musicSheetOptions(
  moodTags: readonly Option[],
  channelDefaultAudioLayer: string | null | undefined,
): { value: string | null; label: string }[] {
  const choices = moodTags.map((m) => ({ value: m.value, label: m.label }));
  return channelDefaultAudioLayer ? choices : [{ value: null, label: BY_SCRIPT_MOOD_LABEL }, ...choices];
}

/**
 * Builds the `runs.create` mutation payload with explicit non-'auto' visualSource
 * and channel-default-aware options for both Shorts and Long-form.
 */
export function buildCreateRunPayload(args: {
  channelId: string;
  briefText: string;
  sources: string[];
  activeKey: string | null;
  formats: { key: string }[];
  voice: string;
  visual: string;
  music: string | null;
  length: (typeof LENGTHS)[number];
  kind: VideoKind;
  minutes: number | null;
  formatLocksLength: boolean;
  maxSpendUsd: number | null;
  /** P4-T4: ElevenLabs narration tier picked for this run; null keeps the channel's own setting. */
  ttsModelTier?: string | null;
}) {
  const isLong = args.kind === 'long';
  const effectiveVisual = resolveVisualForKind(args.visual, isLong);
  return {
    channelId: args.channelId,
    briefText: args.briefText.trim(),
    ...(args.sources.length > 0 ? { sources: args.sources } : {}),
    ...(formatKeyField(args.activeKey, args.formats) as { formatKey?: never }),
    voice: args.voice as never,
    visualSource: effectiveVisual as never,
    ...(args.music ? { audioLayer: args.music as never } : {}),
    ...(isLong && args.ttsModelTier ? { ttsModelTier: args.ttsModelTier as never } : {}),
    ...(!isLong && !args.activeKey && flags.briefLength ? ({ targetDurationSec: args.length } as object) : {}),
    ...longRunFields({
      kind: args.kind,
      minutes: args.minutes,
      formatLocksLength: args.formatLocksLength,
      maxSpendUsd: args.maxSpendUsd,
    }),
  };
}
