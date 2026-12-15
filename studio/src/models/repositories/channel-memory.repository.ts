import { randomUUID } from 'node:crypto';
import type { ChannelMemory as PrismaChannelMemory } from '@prisma/client';
import { prisma } from '../prisma-client';

export type ChannelMemoryRecord = {
  id: string;
  tenantId: string;
  channelId: string;
  version: number;
  memoryData: unknown;
  updatedAt: Date;
};

export class ChannelMemoryVersionConflictError extends Error {
  readonly channelId: string;
  readonly expectedVersion: number;
  constructor(channelId: string, expectedVersion: number) {
    super(
      `ChannelMemory optimistic lock conflict for channel=${channelId} (expected version=${expectedVersion}).`,
    );
    this.name = 'ChannelMemoryVersionConflictError';
    this.channelId = channelId;
    this.expectedVersion = expectedVersion;
  }
}

export interface ChannelMemoryRepository {
  findByChannelId(channelId: string): Promise<ChannelMemoryRecord | null>;
  upsert(params: {
    tenantId: string;
    channelId: string;
    memoryData: unknown;
    expectedVersion?: number;
  }): Promise<ChannelMemoryRecord>;
  listByTenant(tenantId: string): Promise<ChannelMemoryRecord[]>;
}

function toRecord(row: PrismaChannelMemory): ChannelMemoryRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    channelId: row.channelId,
    version: row.version,
    memoryData: row.memoryData,
    updatedAt: row.updatedAt,
  };
}

export class InMemoryChannelMemoryRepository implements ChannelMemoryRepository {
  private readonly rows = new Map<string, ChannelMemoryRecord>();

  async findByChannelId(channelId: string): Promise<ChannelMemoryRecord | null> {
    const found = this.rows.get(channelId);
    return found ? structuredClone(found) : null;
  }

  async upsert(params: {
    tenantId: string;
    channelId: string;
    memoryData: unknown;
    expectedVersion?: number;
  }): Promise<ChannelMemoryRecord> {
    const existing = this.rows.get(params.channelId);
    if (existing) {
      if (params.expectedVersion !== undefined && existing.version !== params.expectedVersion) {
        throw new ChannelMemoryVersionConflictError(params.channelId, params.expectedVersion);
      }
      const next: ChannelMemoryRecord = {
        ...existing,
        tenantId: params.tenantId,
        version: existing.version + 1,
        memoryData: structuredClone(params.memoryData),
        updatedAt: new Date(),
      };
      this.rows.set(params.channelId, next);
      return structuredClone(next);
    }

    if (params.expectedVersion !== undefined && params.expectedVersion !== 0) {
      throw new ChannelMemoryVersionConflictError(params.channelId, params.expectedVersion);
    }

    const created: ChannelMemoryRecord = {
      id: randomUUID(),
      tenantId: params.tenantId,
      channelId: params.channelId,
      version: 1,
      memoryData: structuredClone(params.memoryData),
      updatedAt: new Date(),
    };
    this.rows.set(params.channelId, created);
    return structuredClone(created);
  }

  async listByTenant(tenantId: string): Promise<ChannelMemoryRecord[]> {
    return [...this.rows.values()]
      .filter((r) => r.tenantId === tenantId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map((r) => structuredClone(r));
  }
}

export async function findChannelMemoryByChannelId(channelId: string): Promise<ChannelMemoryRecord | null> {
  const row = await prisma.channelMemory.findUnique({ where: { channelId } });
  return row ? toRecord(row) : null;
}

export async function upsertChannelMemory(params: {
  tenantId: string;
  channelId: string;
  memoryData: unknown;
  expectedVersion?: number;
}): Promise<ChannelMemoryRecord> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.channelMemory.findUnique({
      where: { channelId: params.channelId },
      select: { id: true, version: true },
    });

    if (existing) {
      if (params.expectedVersion !== undefined && existing.version !== params.expectedVersion) {
        throw new ChannelMemoryVersionConflictError(params.channelId, params.expectedVersion);
      }
      const updated = await tx.channelMemory.updateMany({
        where: {
          channelId: params.channelId,
          version: existing.version,
        },
        data: {
          memoryData: params.memoryData as object,
          version: { increment: 1 },
          updatedAt: new Date(),
        },
      });
      if (updated.count === 0) {
        throw new ChannelMemoryVersionConflictError(params.channelId, existing.version);
      }
      const row = await tx.channelMemory.findUniqueOrThrow({ where: { channelId: params.channelId } });
      return toRecord(row);
    }

    if (params.expectedVersion !== undefined && params.expectedVersion !== 0) {
      throw new ChannelMemoryVersionConflictError(params.channelId, params.expectedVersion);
    }

    const row = await tx.channelMemory.create({
      data: {
        tenantId: params.tenantId,
        channelId: params.channelId,
        version: 1,
        memoryData: params.memoryData as object,
      },
    });
    return toRecord(row);
  });
}

export async function listChannelMemoriesByTenant(tenantId: string): Promise<ChannelMemoryRecord[]> {
  const rows = await prisma.channelMemory.findMany({
    where: { tenantId },
    orderBy: { updatedAt: 'desc' },
  });
  return rows.map(toRecord);
}

export const prismaChannelMemoryRepository: ChannelMemoryRepository = {
  findByChannelId: findChannelMemoryByChannelId,
  upsert: upsertChannelMemory,
  listByTenant: listChannelMemoriesByTenant,
};
