import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ScriptChapterSchema } from '../agents/script-generation/long-form';
import type { ScriptGenerationOutput } from '../agents/script-generation';
import { ChannelProfileDataSchema } from '../channel-profile/schema';
import { DetailLoupeSpecSchema } from '../motion-diagrams/types';
// Path B P4-T2: the kinds of cross-episode visual motif ChannelMemory keeps (owned here so the bible snapshot and
// `channel-memory/schema.ts` share one list without a runtime import cycle).
export const SERIES_MOTIF_KINDS = ['system_diagram', 'map_projection', 'color_semantic', 'visual_motif'] as const;
import { ResearchDossierSchema } from '../research/types';
import { StorySpineSchema, type StorySpine } from '../story-tests/beat-sheet';
import {
  CRITIC_DEFECT_SEVERITIES,
  CRITIC_DIMENSION_KEYS,
  CRITIC_REPAIR_TARGETS,
  type CriticDefectSeverity,
  type CriticDimensionKey,
  type CriticRepairTarget,
} from '../agents/video-intelligence/critic-constants';

export {
  CRITIC_DEFECT_SEVERITIES,
  CRITIC_DIMENSION_KEYS,
  CRITIC_REPAIR_TARGETS,
  type CriticDefectSeverity,
  type CriticDimensionKey,
  type CriticRepairTarget,
};

export { ResearchDossierSchema, VerifiedFactSchema, ResearchSourceSchema } from '../research/types';
export type { ResearchDossier, VerifiedFact, ResearchSource } from '../research/types';

export const ChannelMemorySnapshotSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().optional(),
  provenHookPatterns: z.array(z.string()).default([]),
  dropOffHazards: z.array(z.string()).default([]),
  visualMixStats: z.record(z.string(), z.number()).optional(),
  scorecardHistory: z
    .array(
      z.object({
        runId: z.string().min(1),
        passed: z.boolean(),
        notes: z.string().optional(),
      }),
    )
    .default([]),
  postMortems: z.array(z.string()).default([]),
  // Path B P4-T2: cross-episode motifs the Visual Director reads back (absent on bibles written before P4-T2).
  seriesVisualLexicon: z
    .array(
      z.object({
        kind: z.enum(SERIES_MOTIF_KINDS),
        label: z.string().min(1),
        descriptor: z.string().min(1),
        episodeCount: z.number().int().min(1),
      }),
    )
    .optional(),
});
export type ChannelMemorySnapshot = z.infer<typeof ChannelMemorySnapshotSchema>;

export const StoryArchitectureChapterSchema = z.object({
  chapterIndex: z.number().int().min(0),
  title: z.string().min(1),
  causalRole: z.string().min(1),
  turn: z.string().min(1),
  mechanismVisualAnchor: z.string().min(1),
  factIds: z.array(z.string()).default([]),
  targetSeconds: z.number().positive(),
});
export type StoryArchitectureChapter = z.infer<typeof StoryArchitectureChapterSchema>;

export const StoryArchitectureSchema = z.object({
  hookParadox: z.string().min(1),
  centralQuestion: z.string().min(1),
  chapters: z.array(StoryArchitectureChapterSchema).min(1),
  verifiedAnchors: z
    .array(
      z.object({
        claim: z.string().min(1),
        unitBasis: z.string().optional(),
        sourceRef: z.string().optional(),
      }),
    )
    .default([]),
  consistencyRules: z.array(z.string()).default([]),
  channelMemoryApplied: z.array(z.string()).default([]),
  storySpine: StorySpineSchema.optional(),
});
export type StoryArchitecture = z.infer<typeof StoryArchitectureSchema>;

export const VIDEO_CROP_MAX_SCALE = 1.25;
export const VideoCropOverrideSchema = z.object({
  scale: z.number().min(1).max(VIDEO_CROP_MAX_SCALE),
  anchorX: z.number().min(0).max(1),
  anchorY: z.number().min(0).max(1),
  reason: z.string().optional(),
});
export type VideoCropOverride = z.infer<typeof VideoCropOverrideSchema>;

export const VisualPlanBeatSchema = z.object({
  beatId: z.string().min(1),
  chapterIndex: z.number().int().min(0),
  clauseText: z.string().min(1),
  spokenAnchor: z.string().min(1),
  visualStrategy: z.enum(['generative-video', 'editorial-card', 'motion-diagram', 'ai-still', 'stock-clip']),
  cameraIntent: z.string().optional(),
  transitionOut: z.string().optional(),
  pacingIntent: z.string().optional(),
  estimatedDurationSec: z.number().positive().optional(),
  focalBox: z
    .object({
      x0: z.number().min(0).max(1),
      y0: z.number().min(0).max(1),
      x1: z.number().min(0).max(1),
      y1: z.number().min(0).max(1),
    })
    .optional(),
  continuityRefs: z.array(z.string()).optional(),
  cardSpec: z.record(z.string(), z.unknown()).optional(),
  motionDiagram: z.record(z.string(), z.unknown()).optional(),
  detailLoupe: DetailLoupeSpecSchema.optional(),
  videoPrompt: z.string().optional(),
  videoMode: z.enum(['text-to-video', 'image-to-video']).optional(),
  videoDurationSec: z.number().positive().optional(),
  videoModel: z.enum(['kling-pro', 'veo-fast', 'veo-lite']).optional(),
  stillPrompt: z.string().optional(),
  initialStateStillPrompt: z.string().optional(),
  visualInvariant: z.string().optional(),
  stockQuery: z.string().optional(),
  sfxHint: z.string().optional(),
  maxHoldSec: z.number().positive().max(30).optional(),
  purpose: z.string().optional(),
  /**
   * P4-T4 (AC4): $0.00 deterministic punch-in set by the RepairController when the Critic flags only a
   * corner/edge text artifact (watermark, hallucinated glyphs) on an otherwise passing generative-video clip.
   * The Remotion renderer scales the clip about (anchorX, anchorY) so the flagged edge leaves the frame,
   * instead of paying for a full Veo/Kling regeneration.
   */
  videoCropOverride: VideoCropOverrideSchema.optional(),
});
export type VisualPlanBeat = z.infer<typeof VisualPlanBeatSchema>;

export const VisualPlanSchema = z.object({
  continuityBible: z.record(z.string(), z.unknown()).default({}),
  audioDirection: z.record(z.string(), z.unknown()).default({}),
  beats: z.array(VisualPlanBeatSchema),
});
export type VisualPlan = z.infer<typeof VisualPlanSchema>;

export const ShotAssetManifestSchema = z.object({
  beatId: z.string().min(1),
  strategy: z.enum(['generative-video', 'editorial-card', 'motion-diagram', 'ai-still', 'stock-clip']),
  plannedStrategy: z.enum(['generative-video', 'editorial-card', 'motion-diagram', 'ai-still', 'stock-clip']).optional(),
  filePath: z.string().optional(),
  stillFallbackPath: z.string().optional(),
  contentHash: z.string().optional(),
  durationSec: z.number().nonnegative().optional(),
  costUsd: z.number().nonnegative().default(0),
  cached: z.boolean().default(false),
  sourceId: z.string().optional(),
  sourceUrl: z.string().optional(),
  downgradeReason: z.string().optional(),
});
export type ShotAssetManifest = z.infer<typeof ShotAssetManifestSchema>;

export const DeterministicQualityReportSchema = z.object({
  passed: z.boolean(),
  checks: z.array(
    z.object({
      name: z.string().min(1),
      passed: z.boolean(),
      detail: z.string().optional(),
    }),
  ),
});
export type DeterministicQualityReport = z.infer<typeof DeterministicQualityReportSchema>;

export const MultimodalCriticDefectSchema = z.object({
  beatId: z.string().optional(),
  chapterIndex: z.number().int().min(0).optional(),
  timestampSec: z.number().nonnegative().optional(),
  endSec: z.number().nonnegative().optional(),
  category: z.string().min(1),
  severity: z.enum(CRITIC_DEFECT_SEVERITIES).default('blocking'),
  repairTarget: z.enum(CRITIC_REPAIR_TARGETS).optional(),
  detail: z.string().min(1),
  fixGuidance: z.string().optional(),
});
export type MultimodalCriticDefect = z.infer<typeof MultimodalCriticDefectSchema>;

export const MultimodalCriticVerdictSchema = z.object({
  verdict: z.enum(['pass', 'surgical_fix', 'rewrite', 'stub_pass']),
  overallPass: z.boolean().optional(),
  rationale: z.string().min(1),
  dimensionScores: z.record(z.string(), z.number().min(1).max(10)).optional(),
  defects: z.array(MultimodalCriticDefectSchema).default([]),
  model: z.string().optional(),
  costUsd: z.number().nonnegative().optional(),
  deterministicPassed: z.boolean().optional(),
  proxyUsed: z.boolean().optional(),
  chunkedReview: z.boolean().optional(),
  evaluatedAt: z.string().optional(),
});
export type MultimodalCriticVerdict = z.infer<typeof MultimodalCriticVerdictSchema>;

export const RepairActionSchema = z.object({
  round: z.number().int().min(1),
  beatId: z.string().optional(),
  beatIds: z.array(z.string()).optional(),
  repairTarget: z.enum(CRITIC_REPAIR_TARGETS).optional(),
  repairNonce: z.string().optional(),
  action: z.string().min(1),
  costUsd: z.number().nonnegative().default(0),
  beforeVerdict: z.string().optional(),
  afterVerdict: z.string().optional(),
  beforeScore: z.number().optional(),
  afterScore: z.number().optional(),
  detail: z.string().optional(),
  escalated: z.boolean().optional(),
});
export type RepairAction = z.infer<typeof RepairActionSchema>;

export const QAReportSchema = z.object({
  deterministic: DeterministicQualityReportSchema.optional(),
  multimodalVerdicts: z.array(MultimodalCriticVerdictSchema).default([]),
  repairHistory: z.array(RepairActionSchema).default([]),
});
export type QAReport = z.infer<typeof QAReportSchema>;

export const ScriptDraftEntrySchema = z.object({
  attempt: z.number().int().min(1),
  text: z.string().min(1),
  chapters: z.array(ScriptChapterSchema).default([]),
  criticVerdict: z.record(z.string(), z.unknown()).optional(),
});
export type ScriptDraftEntry = z.infer<typeof ScriptDraftEntrySchema>;

export const ProductionBibleScriptSchema = z.object({
  drafts: z.array(ScriptDraftEntrySchema).default([]),
  sanctionedScriptText: z.string().optional(),
  sanctionedChapters: z.array(ScriptChapterSchema).optional(),
  status: z.enum(['drafting', 'approved', 'rejected']),
  rejectionReason: z.string().optional(),
});
export type ProductionBibleScript = z.infer<typeof ProductionBibleScriptSchema>;

export const ProductionBibleSchema = z.object({
  version: z.literal(1),
  runId: z.string().min(1),
  targetSeconds: z.number().positive(),
  budgetUsd: z.number().nonnegative().optional(),
  channelProfile: ChannelProfileDataSchema,
  channelMemory: ChannelMemorySnapshotSchema.optional(),
  research: ResearchDossierSchema.optional(),
  storyArchitecture: StoryArchitectureSchema.optional(),
  script: ProductionBibleScriptSchema.optional(),
  visualPlan: VisualPlanSchema.optional(),
  renderedAssets: z
    .object({
      narrationSegments: z.array(z.record(z.string(), z.unknown())).default([]),
      wordTimestamps: z.array(z.record(z.string(), z.unknown())).default([]),
      shotAssets: z.array(ShotAssetManifestSchema).default([]),
      musicTracks: z.array(z.record(z.string(), z.unknown())).default([]),
      sfxCues: z.array(z.record(z.string(), z.unknown())).default([]),
    })
    .optional(),
  qaReports: QAReportSchema.optional(),
  finalArtifact: z
    .object({
      mp4Path: z.string().min(1),
      srtPath: z.string().optional(),
      totalCostUsd: z.number().nonnegative(),
    })
    .optional(),
});
export type ProductionBible = z.infer<typeof ProductionBibleSchema>;

/**
 * Maps an existing `StorySpine` (`beat-sheet.ts`) into `ProductionBible['storyArchitecture']`.
 */
export function storySpineToStoryArchitecture(
  spine: StorySpine,
  options: {
    centralQuestion: string;
    targetSeconds: number;
    channelMemoryApplied?: string[];
  },
): StoryArchitecture {
  const hook = spine.competingHooks[spine.selectedHookIndex] ?? spine.competingHooks[0] ?? options.centralQuestion;
  const perBeatSeconds = Math.max(1, Math.round(options.targetSeconds / Math.max(1, spine.beats.length)));
  return StoryArchitectureSchema.parse({
    hookParadox: hook,
    centralQuestion: options.centralQuestion,
    chapters: spine.beats.map((b, idx) => ({
      chapterIndex: idx,
      title: b.chapterTitle ?? `Chapter ${idx + 1}`,
      causalRole: `${b.want} -> ${b.obstacle}`,
      turn: b.turn,
      mechanismVisualAnchor: b.mechanismAnchors?.[0] ?? b.payoff,
      factIds: b.evidenceRef ? [b.evidenceRef] : [],
      targetSeconds: perBeatSeconds,
    })),
    verifiedAnchors: spine.verifiedAnchors ?? [],
    consistencyRules: spine.consistencyRules ?? [],
    channelMemoryApplied: options.channelMemoryApplied ?? [],
    storySpine: spine,
  });
}

/**
 * Maps `ScriptGenerationOutput` (`ScriptGenerationStoredSchema`) into `ProductionBible['script']`.
 */
export function scriptOutputToBibleScript(
  output: Pick<ScriptGenerationOutput, 'scriptText' | 'chapters'>,
  status: ProductionBibleScript['status'],
  options?: {
    drafts?: ScriptDraftEntry[];
    rejectionReason?: string;
  },
): ProductionBibleScript {
  const chapters = output.chapters ?? [];
  const drafts =
    options?.drafts && options.drafts.length > 0
      ? options.drafts
      : [{ attempt: 1, text: output.scriptText, chapters }];
  return ProductionBibleScriptSchema.parse({
    drafts,
    ...(status === 'approved'
      ? {
          sanctionedScriptText: output.scriptText,
          sanctionedChapters: chapters,
        }
      : {}),
    status,
    ...(options?.rejectionReason ? { rejectionReason: options.rejectionReason } : {}),
  });
}

/**
 * Atomically writes a validated `ProductionBible` JSON file using temp-write + rename.
 */
export async function saveProductionBible(filePath: string, bible: ProductionBible): Promise<ProductionBible> {
  const validated = ProductionBibleSchema.parse(bible);
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(validated, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
  return validated;
}

/**
 * Reads and validates a `ProductionBible` JSON file from disk.
 */
export async function loadProductionBible(filePath: string): Promise<ProductionBible> {
  const raw = await fs.readFile(filePath, 'utf8');
  return ProductionBibleSchema.parse(JSON.parse(raw));
}
