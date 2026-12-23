import { z } from 'zod';
import { PACING_INTENTS } from '../video-generation/pacing';
import { AUDIO_LAYERS } from '../video-generation/plan';
import { AI_VIDEO_MODEL_KEYS } from '../../ai-video/types';

export const DEFAULT_GENERATIVE_VIDEO_FRACTION = 0.05;

// P4-T4: 195 -> 480 words. A standard 350–450-word 600 s chapter is now ONE chapter-coherent call (~4 calls
// per episode instead of ~9), so the system prompt, continuity bible and emitted-cards summary are sent ~4 times
// instead of ~9. If a call still hits the output ceiling (LLMCutOffError), that part alone is halved at a
// sentence boundary and retried (see MIN_WORDS_TO_HALVE_ON_CUTOFF).
export const MAX_WORDS_PER_VISUAL_BATCH = 480;

export const VISUAL_STRATEGIES = [
  'generative-video',
  'editorial-card',
  'motion-diagram',
  'ai-still',
  'stock-clip',
] as const;
export type VisualStrategy = (typeof VISUAL_STRATEGIES)[number];

export const CAMERA_INTENTS = [
  'push-in',
  'pull-out',
  'pan-to-focal',
  'static-diagram',
  'none',
] as const;
export type CameraIntent = (typeof CAMERA_INTENTS)[number];

export const TRANSITION_OUTS = ['cut', 'cross-dissolve', 'dip-to-black'] as const;
export type TransitionOut = (typeof TRANSITION_OUTS)[number];

export const ContinuityEntitySchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(120),
  visualDescriptor: z.string().trim().min(1).max(400),
  orientationRule: z.string().trim().min(1).max(200),
  era: z.string().trim().min(1).max(80),
  lastChapterIndex: z.number().int().min(0).optional(),
});
export type ContinuityEntity = z.infer<typeof ContinuityEntitySchema>;

export const ContinuityBibleSchema = z.object({
  paletteTokens: z.array(z.string().trim().min(1)).default([]),
  eraSetting: z.string().trim().min(1).default('present-day'),
  eraProgression: z
    .array(
      z.object({
        chapterIndex: z.number().int().min(0),
        eraLabel: z.string().trim().min(1),
      }),
    )
    .default([]),
  scaleRules: z.array(z.string().trim().min(1)).default([]),
  recurringEntities: z.array(ContinuityEntitySchema).default([]),
});
export type ContinuityBible = z.infer<typeof ContinuityBibleSchema>;

export const VisualDirectorBeatReplySchema = z.object({
  clauseText: z.string().trim().min(1),
  spokenAnchor: z.string().trim().min(1),
  estimatedDurationSec: z.number().positive().max(25),
  pacingIntent: z.enum(PACING_INTENTS).default('standard'),
  visualStrategy: z.enum(VISUAL_STRATEGIES),
  cameraIntent: z.enum(CAMERA_INTENTS),
  transitionOut: z.enum(TRANSITION_OUTS),
  focalBox: z
    .object({
      x0: z.number().min(0).max(1),
      y0: z.number().min(0).max(1),
      x1: z.number().min(0).max(1),
      y1: z.number().min(0).max(1),
    })
    .nullable()
    .optional(),
  continuityRefs: z.array(z.string().trim().min(1)).default([]),
  cardSpec: z.record(z.string(), z.unknown()).nullable().optional(),
  motionDiagramSpec: z.record(z.string(), z.unknown()).nullable().optional(),
  detailLoupe: z.record(z.string(), z.unknown()).nullable().optional(),
  videoPrompt: z.string().trim().min(1).nullable().optional(),
  videoMode: z.enum(['text-to-video', 'image-to-video']).nullable().optional(),
  videoDurationSec: z.number().positive().max(12).nullable().optional(),
  videoModel: z.enum(AI_VIDEO_MODEL_KEYS).nullable().optional(),
  stillPrompt: z.string().trim().min(1).nullable().optional(),
  initialStateStillPrompt: z.string().trim().min(1).nullable().optional(),
  visualInvariant: z.string().trim().min(1).nullable().optional(),
  stockQuery: z.string().trim().min(1).max(120).nullable().optional(),
  sfxHint: z.string().trim().min(1).max(160).nullable().optional(),
});
export type VisualDirectorBeatReply = z.infer<typeof VisualDirectorBeatReplySchema>;

export const VisualDirectorChapterReplySchema = z.object({
  continuityBible: z.object({
    paletteTokens: z.array(z.string().trim().min(1)).default([]),
    eraSetting: z.string().trim().min(1),
    scaleRules: z.array(z.string().trim().min(1)).default([]),
    recurringEntities: z.array(ContinuityEntitySchema).default([]),
  }),
  audioLayer: z.enum(AUDIO_LAYERS).nullable().optional(),
  beats: z.array(VisualDirectorBeatReplySchema).min(1),
});
export type VisualDirectorChapterReply = z.infer<typeof VisualDirectorChapterReplySchema>;

export function mergeContinuityBible(
  prev: ContinuityBible,
  incoming: VisualDirectorChapterReply['continuityBible'],
  chapterIndex: number,
): ContinuityBible {
  const entityMap = new Map<string, ContinuityEntity>();
  for (const existing of prev.recurringEntities) {
    entityMap.set(existing.id, existing);
  }
  for (const next of incoming.recurringEntities) {
    entityMap.set(next.id, { ...next, lastChapterIndex: chapterIndex });
  }

  const paletteTokens = [...new Set([...prev.paletteTokens, ...incoming.paletteTokens])];
  const scaleRules = [...new Set([...prev.scaleRules, ...incoming.scaleRules])];
  const eraProgression = [
    ...prev.eraProgression.filter((e) => e.chapterIndex !== chapterIndex),
    { chapterIndex, eraLabel: incoming.eraSetting },
  ].sort((a, b) => a.chapterIndex - b.chapterIndex);

  return {
    paletteTokens,
    eraSetting: incoming.eraSetting,
    eraProgression,
    scaleRules,
    recurringEntities: Array.from(entityMap.values()),
  };
}
