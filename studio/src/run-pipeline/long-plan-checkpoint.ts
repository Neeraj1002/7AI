import crypto from 'node:crypto';
import { resolvePurpose } from '../llm';
import { ProductionPlanSchema, type ProductionPlan } from '../agents/video-generation/plan';
import type { VideoKind } from '../formats/manifest';
import type { PipelineStage } from '../types';

export function planCheckpointHash(inputs: Record<string, unknown>): string {
  return crypto.createHash('sha256').update(JSON.stringify({ version: 1, planner: resolvePurpose('video-production-planning'), ...inputs })).digest('hex');
}

export function reusableStagePlan(
  stage: Pick<PipelineStage, 'status' | 'output'> | null,
  inputHash: string,
  videoKind: VideoKind = 'long',
): ProductionPlan | undefined {
  if (stage?.status !== 'failed') return undefined;
  const saved = (stage?.output as { recoveryPlan?: { inputHash?: unknown; plan?: unknown } } | null)?.recoveryPlan;
  if (saved?.inputHash !== inputHash) return undefined;
  const parsed = ProductionPlanSchema.safeParse(saved.plan);
  if (!parsed.success) return undefined;
  if (videoKind === 'long') {
    if (
      (parsed.data.visualSource !== 'ai-stills' && parsed.data.visualSource !== 'hybrid') ||
      !parsed.data.longScenes?.length
    ) {
      return undefined;
    }
  }
  return parsed.data;
}

export function reusableLongPlan(stage: Pick<PipelineStage, 'status' | 'output'> | null, inputHash: string): ProductionPlan | undefined {
  return reusableStagePlan(stage, inputHash, 'long');
}
