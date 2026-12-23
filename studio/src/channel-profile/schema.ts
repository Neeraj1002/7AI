import { z } from 'zod';
import { SELECTABLE_VOICE_KEYS, TTS_MODEL_TIERS } from '../media';
import { VISUAL_SOURCES, AUDIO_LAYERS } from '../agents/video-generation/plan';
import { findFormat } from '../formats/manifest';
import { DIRECTION_PRESET_KEYS } from '../channel-direction/presets';
import { VISUAL_SKIN_KEYS } from '../motion-diagrams/skins';
import { ART_STYLE_KEYS, STYLE_TWIST_MAX } from './visual-presets';

// Sprint 4 Task 1 (R1): the data a ChannelProfileVersion row holds. Only what
// Sprint 4 Tasks 2-6 read; later sprints extend these same objects rather than
// adding parallel columns. Every field and every object is optional (an empty
// `{}` is a valid profile that falls through to legacy/platform defaults), and
// every object is .strict() so a typo'd field name fails loudly at write time.

export const ChannelProfileScriptSchema = z
  .object({
    guide: z.string().optional(),
    targetSeconds: z.number().int().min(15).max(60).optional(),
    bannedOpeners: z.array(z.string()).optional(),
    bannedEndings: z.array(z.string()).optional(),
    factPolicy: z.enum(['brief-only', 'brief-plus-common']).optional(),
  })
  .strict();

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export const CardPaletteOverrideSchema = z
  .object({
    bg: z.string().regex(HEX_COLOR, 'hex color #RRGGBB required').optional(),
    surface: z.string().regex(HEX_COLOR, 'hex color #RRGGBB required').optional(),
    text: z.string().regex(HEX_COLOR, 'hex color #RRGGBB required').optional(),
    muted: z.string().regex(HEX_COLOR, 'hex color #RRGGBB required').optional(),
    accent: z.string().regex(HEX_COLOR, 'hex color #RRGGBB required').optional(),
    border: z.string().regex(HEX_COLOR, 'hex color #RRGGBB required').optional(),
  })
  .strict();

export const ChannelProfileVisualSchema = z
  .object({
    defaultSource: z.enum(VISUAL_SOURCES).optional(),
    stylePrompt: z.string().optional(),
    negativePrompt: z.string().optional(),
    secondsPerStill: z.number().min(1).max(10).optional(),
    cardPalette: CardPaletteOverrideSchema.optional(),
    visualSkin: z.enum(VISUAL_SKIN_KEYS).optional(),
    // Path B P4-T3: the composer's Art Medium and optional one-line setting/era twist. Absent on every profile written
    // before P4-T3, which keeps its raw stylePrompt/negativePrompt exactly as before (resolveProfileVisualStyle).
    artStyle: z.enum(ART_STYLE_KEYS).optional(),
    styleTwist: z.string().trim().max(STYLE_TWIST_MAX).optional(),
  })
  .strict();

// Sprint 6 Task 3 (decision 2): one optional line describing the cold reader, empty by default (the platform's neutral
// reader is used). It must never name a channel or a niche.
export const ChannelProfileStoryTestsSchema = z
  .object({
    readerPersona: z.string().optional(),
  })
  .strict();

export const ChannelProfileAudioSchema = z
  .object({
    // P4-T4 (r2): an OpenAI catalog id (unchanged) or a curated ElevenLabs preset (`el-*`).
    defaultVoice: z.enum(SELECTABLE_VOICE_KEYS).optional(),
    defaultMoodTag: z.enum(AUDIO_LAYERS).optional(),
    // P4-T4: ElevenLabs TTS tier; unset = 'multilingual' (studio quality). 'flash' halves narration credits.
    ttsModelTier: z.enum(TTS_MODEL_TIERS).optional(),
  })
  .strict();

export const ChannelProfilePackagingSchema = z
  .object({
    titleGuidance: z.string().optional(),
    descriptionTemplate: z.string().optional(), // supports {summary} {sources} {editor} {hashtags}
    hashtagsBase: z.array(z.string()).optional(),
    editorCredit: z.boolean().optional(),
    generateThumbnails: z.boolean().optional(),
    // R18 (Task 5): sent explicitly on upload (YouTube status.selfDeclaredMadeForKids,
    // snippet.categoryId, snippet.defaultLanguage), never left to Studio defaults.
    selfDeclaredMadeForKids: z.boolean().optional(),
    categoryId: z.string().optional(), // YouTube numeric category id as a string, e.g. "27"
    defaultLanguage: z.string().optional(), // BCP-47, e.g. "en"
  })
  .strict();

// Sprint 4 Task 9 (R1b): the formats this channel offers, in display order. Each key must
// exist in the format manifest and appear once; any mix of short and long. An absent field
// (every profile version written before this) means "none offered". The UI recommends 2-4;
// the server enforces no count.
export const OfferedFormatKeysSchema = z
  .array(z.string().refine((key) => findFormat(key) !== undefined, { message: 'unknown format key' }))
  .refine((keys) => new Set(keys).size === keys.length, { message: 'duplicate format key' });

// Path B P4-T2: how many human stops a calibrated channel keeps. Absent means 'two_gate' (every gate pauses, as
// before). 'single_gate' lets the pipeline pick the angle and pass Gate 1 by itself, but only when the research has no
// gaps and the script critic has no blocking finding; Gate 2 (the finished video) always waits for a person.
// 'autonomous_private' follows the same gate rules; it never publishes anything as public on its own.
export const AUTONOMY_MODES = ['two_gate', 'single_gate', 'autonomous_private'] as const;
export type AutonomyMode = (typeof AUTONOMY_MODES)[number];
export const DEFAULT_AUTONOMY_MODE: AutonomyMode = 'two_gate';

export const ChannelProfileDataSchema = z
  .object({
    autonomyMode: z.enum(AUTONOMY_MODES).optional(),
    offeredFormatKeys: OfferedFormatKeysSchema.optional(),
    direction: z.object({
      preset: z.enum(DIRECTION_PRESET_KEYS),
      note: z.string().max(300).optional(),
    }).strict().optional(),
    script: ChannelProfileScriptSchema.optional(),
    visual: ChannelProfileVisualSchema.optional(),
    audio: ChannelProfileAudioSchema.optional(),
    packaging: ChannelProfilePackagingSchema.optional(),
    storyTests: ChannelProfileStoryTestsSchema.optional(),
  })
  .strict();
export type ChannelProfileData = z.infer<typeof ChannelProfileDataSchema>;
