import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../prisma-client';

export type ResolvedTextMode = 'none' | 'generated' | 'overlay';
export type VisualRepairOutcome = 'pending' | 'repaired' | 'unresolved' | 'failed' | 'uncertain';

export type VisualRepairRecordInput = {
  pipelineRunId: string;
  briefRevision: string;
  presetKey?: string | null;
  sceneId: string;
  provider?: string | null;
  model?: string | null;
  defectCategory: string;
  repairReason: string;
  operationKey: string;
  resolvedTextMode: ResolvedTextMode;
  outcome: VisualRepairOutcome;
  actualCostUsd?: number | null;
  usageEventId?: string | null;
};

export type VisualRepairRecordDto = {
  id: string;
  pipelineRunId: string;
  briefRevision: string;
  presetKey: string | null;
  sceneId: string;
  provider: string | null;
  model: string | null;
  defectCategory: string;
  repairReason: string;
  operationKey: string;
  resolvedTextMode: ResolvedTextMode;
  outcome: VisualRepairOutcome;
  actualCostUsd: number | null;
  usageEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export interface VisualRepairRecordStore {
  recordDispatch(input: VisualRepairRecordInput): Promise<VisualRepairRecordDto>;
  settleOutcome(params: {
    pipelineRunId: string;
    operationKey: string;
    outcome: VisualRepairOutcome;
    actualCostUsd: number | null;
    usageEventId?: string | null;
    provider?: string | null;
    model?: string | null;
  }): Promise<VisualRepairRecordDto>;
  listForRun(pipelineRunId: string): Promise<VisualRepairRecordDto[]>;
}

function toDto(row: {
  id: string;
  pipelineRunId: string;
  briefRevision: string;
  presetKey: string | null;
  sceneId: string;
  provider: string | null;
  model: string | null;
  defectCategory: string;
  repairReason: string;
  operationKey: string;
  resolvedTextMode: string;
  outcome: string;
  actualCostUsd: Prisma.Decimal | null;
  usageEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): VisualRepairRecordDto {
  return {
    ...row,
    resolvedTextMode: row.resolvedTextMode as ResolvedTextMode,
    outcome: row.outcome as VisualRepairOutcome,
    actualCostUsd: row.actualCostUsd !== null ? Number(row.actualCostUsd) : null,
  };
}

export class InMemoryVisualRepairRecordStore implements VisualRepairRecordStore {
  private readonly records = new Map<string, VisualRepairRecordDto>();

  private key(pipelineRunId: string, operationKey: string) {
    return `${pipelineRunId}::${operationKey}`;
  }

  async recordDispatch(input: VisualRepairRecordInput): Promise<VisualRepairRecordDto> {
    const k = this.key(input.pipelineRunId, input.operationKey);
    const existing = this.records.get(k);
    if (existing) return { ...existing };
    const now = new Date();
    const rec: VisualRepairRecordDto = {
      id: randomUUID(),
      pipelineRunId: input.pipelineRunId,
      briefRevision: input.briefRevision,
      presetKey: input.presetKey ?? null,
      sceneId: input.sceneId,
      provider: input.provider ?? null,
      model: input.model ?? null,
      defectCategory: input.defectCategory,
      repairReason: input.repairReason,
      operationKey: input.operationKey,
      resolvedTextMode: input.resolvedTextMode,
      outcome: input.outcome,
      actualCostUsd: input.actualCostUsd ?? null,
      usageEventId: input.usageEventId ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(k, rec);
    return { ...rec };
  }

  async settleOutcome(params: {
    pipelineRunId: string;
    operationKey: string;
    outcome: VisualRepairOutcome;
    actualCostUsd: number | null;
    usageEventId?: string | null;
    provider?: string | null;
    model?: string | null;
  }): Promise<VisualRepairRecordDto> {
    const k = this.key(params.pipelineRunId, params.operationKey);
    const existing = this.records.get(k);
    if (!existing) throw new Error(`VisualRepairRecord not found for ${k}`);
    existing.outcome = params.outcome;
    // Preserve null when cost is unknown; 0 is explicitly zero.
    existing.actualCostUsd = params.actualCostUsd;
    if (params.usageEventId !== undefined) existing.usageEventId = params.usageEventId;
    if (params.provider !== undefined) existing.provider = params.provider;
    if (params.model !== undefined) existing.model = params.model;
    existing.updatedAt = new Date();
    return { ...existing };
  }

  async listForRun(pipelineRunId: string): Promise<VisualRepairRecordDto[]> {
    return [...this.records.values()]
      .filter((r) => r.pipelineRunId === pipelineRunId)
      .map((r) => ({ ...r }));
  }
}

export const prismaVisualRepairRecordStore: VisualRepairRecordStore = {
  async recordDispatch(input) {
    const row = await prisma.visualRepairRecord.upsert({
      where: { pipelineRunId_operationKey: { pipelineRunId: input.pipelineRunId, operationKey: input.operationKey } },
      create: {
        pipelineRunId: input.pipelineRunId,
        briefRevision: input.briefRevision,
        presetKey: input.presetKey ?? null,
        sceneId: input.sceneId,
        provider: input.provider ?? null,
        model: input.model ?? null,
        defectCategory: input.defectCategory,
        repairReason: input.repairReason,
        operationKey: input.operationKey,
        resolvedTextMode: input.resolvedTextMode,
        outcome: input.outcome,
        actualCostUsd: input.actualCostUsd !== undefined && input.actualCostUsd !== null ? input.actualCostUsd.toFixed(6) : null,
        usageEventId: input.usageEventId ?? null,
      },
      update: {},
    });
    return toDto(row);
  },

  async settleOutcome(params) {
    const row = await prisma.visualRepairRecord.update({
      where: { pipelineRunId_operationKey: { pipelineRunId: params.pipelineRunId, operationKey: params.operationKey } },
      data: {
        outcome: params.outcome,
        actualCostUsd: params.actualCostUsd !== null ? params.actualCostUsd.toFixed(6) : null,
        ...(params.usageEventId !== undefined && { usageEventId: params.usageEventId }),
        ...(params.provider !== undefined && { provider: params.provider }),
        ...(params.model !== undefined && { model: params.model }),
      },
    });
    return toDto(row);
  },

  async listForRun(pipelineRunId) {
    const rows = await prisma.visualRepairRecord.findMany({
      where: { pipelineRunId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toDto);
  },
};
