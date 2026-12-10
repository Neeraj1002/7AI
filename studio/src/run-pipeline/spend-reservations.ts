import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../models/prisma-client';
import { NonTransientStageError } from './retry-with-backoff';
import {
  currentBudgetWindowStart,
  loadChannelBudgetView,
} from './budget-gate';
import {
  sumUsageCostForRun,
  sumUsageCostForTenantChannelPlatform,
  sumUsageCostForTenantPlatform,
} from '../models/repositories/usage-event.repository';
import type { ChannelPlatform } from '../types';

export const SPEND_OPERATION_KINDS = [
  'production_planning',
  'still_generation',
  'still_check',
  'still_repair',
  'repair_verification',
  'visual_review',
  'targeted_repair',
  'full_regeneration',
  'stock_to_stills_fallback',
] as const;
export type SpendOperationKind = (typeof SPEND_OPERATION_KINDS)[number];

export const RESERVATION_STATUSES = [
  'reserved',
  'dispatched',
  'settled',
  'released',
  'uncertain',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const OUTSTANDING_RESERVATION_STATUSES: readonly ReservationStatus[] = [
  'reserved',
  'dispatched',
  'uncertain',
];

export type SpendReservationRecord = {
  id: string;
  operationKey: string;
  tenantId: string;
  channelId: string;
  pipelineRunId: string;
  approvedInputRevision: string;
  operationKind: SpendOperationKind;
  sceneKey: string | null;
  authorizedAttempt: number;
  status: ReservationStatus;
  reservedUsd: number;
  actualUsd: number | null;
  provider: string | null;
  model: string | null;
  providerRequestId: string | null;
  usageEventId: string | null;
  errorMessage: string | null;
  dispatchedAt: Date | null;
  settledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type BudgetLimits = {
  runMaxCostUsd?: number | null;
  retryAllowanceUsd?: number | null;
  isRetryOrRepair?: boolean;
  channelCeilingUsd?: number | null;
  poolCeilingUsd?: number | null;
  platform?: ChannelPlatform;
  now?: Date;
};

export type ReserveItemInput = {
  operationKey: string;
  tenantId: string;
  channelId: string;
  pipelineRunId: string;
  approvedInputRevision: string;
  operationKind: SpendOperationKind;
  sceneKey?: string | null;
  authorizedAttempt: number;
  reservedUsd: number;
  provider?: string | null;
  model?: string | null;
  initialStatus?: 'reserved' | 'dispatched';
};

export type ReserveOutcome =
  | { ok: true; kind: 'reserved' | 'reused_reserved'; reservations: SpendReservationRecord[] }
  | { ok: false; kind: 'already_dispatched' | 'already_settled' | 'uncertain'; reservations: SpendReservationRecord[]; reason: string }
  | { ok: false; kind: 'budget_exceeded'; scope: 'run' | 'retry_allowance' | 'channel' | 'pool'; reason: string; availableUsd: number; requiredUsd: number };

export class UncertainSpendError extends NonTransientStageError {
  readonly operationKey: string;
  constructor(operationKey: string, detail: string) {
    super(
      `Spend reconciliation required for operation ${operationKey}: ${detail}. Run paused to prevent duplicate purchase.`,
      undefined,
      { recoveryKind: 'uncertain_spend', operationKey },
    );
    this.name = 'UncertainSpendError';
    this.operationKey = operationKey;
  }
}

export const MAX_SCENE_KEY_LENGTH = 80;

/**
 * Bounds `sceneKey` to `@db.VarChar(80)` deterministically so multi-scene batch keys
 * (e.g. 20+ failing scenes in `repair_verification`) never overflow Postgres.
 */
export function boundSceneKey(key: string | null | undefined): string | null {
  if (!key) return null;
  if (key.length <= MAX_SCENE_KEY_LENGTH) return key;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 16);
  return `${key.slice(0, MAX_SCENE_KEY_LENGTH - 17)}_${hash}`;
}

export function buildOperationKey(params: {
  runId: string;
  approvedInputRevision: string;
  operationKind: SpendOperationKind;
  sceneKey?: string | null;
  authorizedAttempt: number;
}): string {
  const raw = [
    params.runId,
    params.approvedInputRevision,
    params.operationKind,
    params.sceneKey ?? '_',
    String(params.authorizedAttempt),
  ].join(':');
  if (raw.length <= 255) return raw;
  const hash = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  return `${params.runId.slice(0, 36)}:${params.operationKind}:${params.authorizedAttempt}:${hash}`;
}

export function buildApprovedInputRevision(inputs: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 32);
}

export interface SpendReservationStore {
  reserveAtomic(items: ReserveItemInput[], limits: BudgetLimits): Promise<ReserveOutcome>;
  markDispatched(operationKey: string, details?: { provider?: string; model?: string; providerRequestId?: string }): Promise<SpendReservationRecord>;
  settle(operationKey: string, details: { actualUsd: number; usageEventId?: string | null; provider?: string; model?: string; providerRequestId?: string }): Promise<{ reservation: SpendReservationRecord; alreadySettled: boolean }>;
  release(operationKey: string, reason?: string): Promise<SpendReservationRecord>;
  markUncertain(operationKey: string, errorMessage: string): Promise<SpendReservationRecord>;
  reconcileUncertain(
    operationKey: string,
    resolution:
      | { kind: 'settled'; actualUsd: number; usageEventId?: string | null; providerRequestId?: string }
      | { kind: 'confirmed_not_charged'; reason?: string },
  ): Promise<SpendReservationRecord>;
  getByOperationKey(operationKey: string): Promise<SpendReservationRecord | null>;
  listOutstandingForRun(pipelineRunId: string): Promise<SpendReservationRecord[]>;
}

function checkLimits(params: {
  requiredUsd: number;
  runSpent: number;
  runOutstanding: number;
  channelSpent: number;
  channelOutstanding: number;
  poolSpent: number;
  poolOutstanding: number;
  limits: BudgetLimits;
}): Extract<ReserveOutcome, { kind: 'budget_exceeded' }> | null {
  const { requiredUsd, limits } = params;
  if (limits.runMaxCostUsd !== undefined && limits.runMaxCostUsd !== null) {
    const used = params.runSpent + params.runOutstanding;
    if (used >= limits.runMaxCostUsd || used + requiredUsd > limits.runMaxCostUsd) {
      return {
        ok: false,
        kind: 'budget_exceeded',
        scope: 'run',
        reason: `Run spend limit reached ($${used.toFixed(4)} used/reserved of $${limits.runMaxCostUsd.toFixed(2)}, need $${requiredUsd.toFixed(4)})`,
        availableUsd: Math.max(0, limits.runMaxCostUsd - used),
        requiredUsd,
      };
    }
  }
  if (limits.isRetryOrRepair && limits.retryAllowanceUsd !== undefined && limits.retryAllowanceUsd !== null) {
    const used = params.runSpent + params.runOutstanding;
    if (used >= limits.retryAllowanceUsd || used + requiredUsd > limits.retryAllowanceUsd) {
      return {
        ok: false,
        kind: 'budget_exceeded',
        scope: 'retry_allowance',
        reason: `Retry/repair allowance reached ($${used.toFixed(4)} used/reserved of $${limits.retryAllowanceUsd.toFixed(2)}, need $${requiredUsd.toFixed(4)})`,
        availableUsd: Math.max(0, limits.retryAllowanceUsd - used),
        requiredUsd,
      };
    }
  }
  if (limits.poolCeilingUsd !== undefined && limits.poolCeilingUsd !== null) {
    const used = params.poolSpent + params.poolOutstanding;
    if (used >= limits.poolCeilingUsd || used + requiredUsd > limits.poolCeilingUsd) {
      return {
        ok: false,
        kind: 'budget_exceeded',
        scope: 'pool',
        reason: `Account weekly spend limit reached ($${used.toFixed(4)} used/reserved of $${limits.poolCeilingUsd.toFixed(2)}, need $${requiredUsd.toFixed(4)})`,
        availableUsd: Math.max(0, limits.poolCeilingUsd - used),
        requiredUsd,
      };
    }
  }
  if (limits.channelCeilingUsd !== undefined && limits.channelCeilingUsd !== null) {
    const used = params.channelSpent + params.channelOutstanding;
    if (used >= limits.channelCeilingUsd || used + requiredUsd > limits.channelCeilingUsd) {
      return {
        ok: false,
        kind: 'budget_exceeded',
        scope: 'channel',
        reason: `Channel weekly spend limit reached ($${used.toFixed(4)} used/reserved of $${limits.channelCeilingUsd.toFixed(2)}, need $${requiredUsd.toFixed(4)})`,
        availableUsd: Math.max(0, limits.channelCeilingUsd - used),
        requiredUsd,
      };
    }
  }
  return null;
}

// Pure in-memory transactional store for unit/concurrency tests without Postgres.
export class InMemorySpendReservationStore implements SpendReservationStore {
  private readonly rows = new Map<string, SpendReservationRecord>();
  private readonly usageTotals: {
    runSpent: (runId: string) => number;
    channelSpent: (tenantId: string, channelId: string) => number;
    poolSpent: (tenantId: string) => number;
  };
  private queue: Promise<void> = Promise.resolve();

  constructor(usageTotals?: {
    runSpent?: (runId: string) => number;
    channelSpent?: (tenantId: string, channelId: string) => number;
    poolSpent?: (tenantId: string) => number;
  }) {
    this.usageTotals = {
      runSpent: usageTotals?.runSpent ?? (() => 0),
      channelSpent: usageTotals?.channelSpent ?? (() => 0),
      poolSpent: usageTotals?.poolSpent ?? (() => 0),
    };
  }

  private withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private sumOutstanding(predicate: (r: SpendReservationRecord) => boolean): number {
    let sum = 0;
    for (const r of this.rows.values()) {
      if (OUTSTANDING_RESERVATION_STATUSES.includes(r.status) && predicate(r)) {
        sum += r.reservedUsd;
      }
    }
    return sum;
  }

  async reserveAtomic(items: ReserveItemInput[], limits: BudgetLimits): Promise<ReserveOutcome> {
    if (items.length === 0) return { ok: true, kind: 'reserved', reservations: [] };
    return this.withLock(() => {
      const existing = items.map((item) => this.rows.get(item.operationKey)).filter((r): r is SpendReservationRecord => Boolean(r));
      if (existing.length > 0) {
        const uncertain = existing.find((r) => r.status === 'uncertain');
        if (uncertain) {
          return {
            ok: false,
            kind: 'uncertain',
            reservations: existing,
            reason: `Operation ${uncertain.operationKey} has an uncertain outcome and requires reconciliation`,
          };
        }
        const dispatched = existing.find((r) => r.status === 'dispatched');
        if (dispatched) {
          return {
            ok: false,
            kind: 'already_dispatched',
            reservations: existing,
            reason: `Operation ${dispatched.operationKey} was already dispatched`,
          };
        }
        const settled = existing.find((r) => r.status === 'settled');
        if (settled) {
          return {
            ok: false,
            kind: 'already_settled',
            reservations: existing,
            reason: `Operation ${settled.operationKey} was already settled`,
          };
        }
        if (existing.length === items.length && existing.every((r) => r.status === 'reserved')) {
          const now = new Date();
          const out = existing.map((r, idx) => {
            if (items[idx]?.initialStatus === 'dispatched') {
              r.status = 'dispatched';
              r.dispatchedAt = now;
              r.updatedAt = now;
            }
            return { ...r };
          });
          return { ok: true, kind: 'reused_reserved', reservations: out };
        }
      }

      const first = items[0];
      const requiredUsd = items.reduce((sum, i) => sum + i.reservedUsd, 0);
      const failure = checkLimits({
        requiredUsd,
        runSpent: this.usageTotals.runSpent(first.pipelineRunId),
        runOutstanding: this.sumOutstanding((r) => r.pipelineRunId === first.pipelineRunId),
        channelSpent: this.usageTotals.channelSpent(first.tenantId, first.channelId),
        channelOutstanding: this.sumOutstanding((r) => r.tenantId === first.tenantId && r.channelId === first.channelId),
        poolSpent: this.usageTotals.poolSpent(first.tenantId),
        poolOutstanding: this.sumOutstanding((r) => r.tenantId === first.tenantId),
        limits,
      });
      if (failure) return failure;

      const now = new Date();
      const created: SpendReservationRecord[] = items.map((item) => {
        const rec: SpendReservationRecord = {
          id: randomUUID(),
          operationKey: item.operationKey,
          tenantId: item.tenantId,
          channelId: item.channelId,
          pipelineRunId: item.pipelineRunId,
          approvedInputRevision: item.approvedInputRevision,
          operationKind: item.operationKind,
          sceneKey: item.sceneKey ?? null,
          authorizedAttempt: item.authorizedAttempt,
          status: item.initialStatus ?? 'reserved',
          reservedUsd: item.reservedUsd,
          actualUsd: null,
          provider: item.provider ?? null,
          model: item.model ?? null,
          providerRequestId: item.operationKey,
          usageEventId: null,
          errorMessage: null,
          dispatchedAt: item.initialStatus === 'dispatched' ? now : null,
          settledAt: null,
          createdAt: now,
          updatedAt: now,
        };
        this.rows.set(rec.operationKey, rec);
        return { ...rec };
      });
      return { ok: true, kind: 'reserved', reservations: created };
    });
  }

  async markDispatched(operationKey: string, details?: { provider?: string; model?: string; providerRequestId?: string }): Promise<SpendReservationRecord> {
    return this.withLock(() => {
      const rec = this.rows.get(operationKey);
      if (!rec) throw new Error(`Reservation not found: ${operationKey}`);
      if (rec.status === 'dispatched') return { ...rec };
      if (rec.status !== 'reserved') throw new UncertainSpendError(operationKey, `cannot dispatch from status ${rec.status}`);
      rec.status = 'dispatched';
      rec.dispatchedAt = new Date();
      rec.updatedAt = new Date();
      if (details?.provider) rec.provider = details.provider;
      if (details?.model) rec.model = details.model;
      if (details?.providerRequestId) rec.providerRequestId = details.providerRequestId;
      return { ...rec };
    });
  }

  async settle(operationKey: string, details: { actualUsd: number; usageEventId?: string | null; provider?: string; model?: string; providerRequestId?: string }): Promise<{ reservation: SpendReservationRecord; alreadySettled: boolean }> {
    return this.withLock(() => {
      const rec = this.rows.get(operationKey);
      if (!rec) throw new Error(`Reservation not found: ${operationKey}`);
      if (rec.status === 'settled') return { reservation: { ...rec }, alreadySettled: true };
      rec.status = 'settled';
      rec.actualUsd = details.actualUsd;
      rec.settledAt = new Date();
      rec.updatedAt = new Date();
      if (details.usageEventId !== undefined) rec.usageEventId = details.usageEventId;
      if (details.provider) rec.provider = details.provider;
      if (details.model) rec.model = details.model;
      if (details.providerRequestId) rec.providerRequestId = details.providerRequestId;
      return { reservation: { ...rec }, alreadySettled: false };
    });
  }

  async release(operationKey: string, reason?: string): Promise<SpendReservationRecord> {
    return this.withLock(() => {
      const rec = this.rows.get(operationKey);
      if (!rec) throw new Error(`Reservation not found: ${operationKey}`);
      if (rec.status === 'settled' || rec.status === 'released') return { ...rec };
      rec.status = 'released';
      rec.errorMessage = reason ?? rec.errorMessage;
      rec.updatedAt = new Date();
      return { ...rec };
    });
  }

  async markUncertain(operationKey: string, errorMessage: string): Promise<SpendReservationRecord> {
    return this.withLock(() => {
      const rec = this.rows.get(operationKey);
      if (!rec) throw new Error(`Reservation not found: ${operationKey}`);
      if (rec.status === 'settled') return { ...rec };
      rec.status = 'uncertain';
      rec.errorMessage = errorMessage;
      rec.updatedAt = new Date();
      return { ...rec };
    });
  }

  async reconcileUncertain(
    operationKey: string,
    resolution:
      | { kind: 'settled'; actualUsd: number; usageEventId?: string | null; providerRequestId?: string }
      | { kind: 'confirmed_not_charged'; reason?: string },
  ): Promise<SpendReservationRecord> {
    return this.withLock(() => {
      const rec = this.rows.get(operationKey);
      if (!rec) throw new Error(`Reservation not found: ${operationKey}`);
      if (resolution.kind === 'settled') {
        rec.status = 'settled';
        rec.actualUsd = resolution.actualUsd;
        rec.settledAt = new Date();
        if (resolution.usageEventId !== undefined) rec.usageEventId = resolution.usageEventId;
        if (resolution.providerRequestId) rec.providerRequestId = resolution.providerRequestId;
      } else {
        rec.status = 'released';
        rec.errorMessage = resolution.reason ?? 'Reconciled: not charged';
      }
      rec.updatedAt = new Date();
      return { ...rec };
    });
  }

  async getByOperationKey(operationKey: string): Promise<SpendReservationRecord | null> {
    const rec = this.rows.get(operationKey);
    return rec ? { ...rec } : null;
  }

  async listOutstandingForRun(pipelineRunId: string): Promise<SpendReservationRecord[]> {
    return [...this.rows.values()]
      .filter((r) => r.pipelineRunId === pipelineRunId && OUTSTANDING_RESERVATION_STATUSES.includes(r.status))
      .map((r) => ({ ...r }));
  }
}

function toDomainReservation(row: {
  id: string;
  operationKey: string;
  tenantId: string;
  channelId: string;
  pipelineRunId: string;
  approvedInputRevision: string;
  operationKind: string;
  sceneKey: string | null;
  authorizedAttempt: number;
  status: string;
  reservedUsd: Prisma.Decimal;
  actualUsd: Prisma.Decimal | null;
  provider: string | null;
  model: string | null;
  providerRequestId: string | null;
  usageEventId: string | null;
  errorMessage: string | null;
  dispatchedAt: Date | null;
  settledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}): SpendReservationRecord {
  return {
    ...row,
    operationKind: row.operationKind as SpendOperationKind,
    status: row.status as ReservationStatus,
    reservedUsd: Number(row.reservedUsd),
    actualUsd: row.actualUsd !== null ? Number(row.actualUsd) : null,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function sumOutstandingReservationsForRun(pipelineRunId: string): Promise<number> {
  if (!UUID_RE.test(pipelineRunId) || typeof prisma.spendReservation?.aggregate !== 'function') return 0;
  try {
    const result = await prisma.spendReservation.aggregate({
      where: { pipelineRunId, status: { in: [...OUTSTANDING_RESERVATION_STATUSES] } },
      _sum: { reservedUsd: true },
    });
    return result._sum.reservedUsd ? Number(result._sum.reservedUsd) : 0;
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2021') return 0;
    throw err;
  }
}

export async function sumOutstandingReservationsForTenantPlatform(
  tenantId: string,
  platform: ChannelPlatform,
  since?: Date,
): Promise<number> {
  if (!UUID_RE.test(tenantId) || typeof prisma.spendReservation?.aggregate !== 'function') return 0;
  try {
    const result = await prisma.spendReservation.aggregate({
      where: {
        tenantId,
        status: { in: [...OUTSTANDING_RESERVATION_STATUSES] },
        channel: { platform },
        ...(since && { createdAt: { gte: since } }),
      },
      _sum: { reservedUsd: true },
    });
    return result._sum.reservedUsd ? Number(result._sum.reservedUsd) : 0;
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2021') return 0;
    throw err;
  }
}

export async function sumOutstandingReservationsForTenantChannelPlatform(
  tenantId: string,
  channelId: string,
  platform: ChannelPlatform,
  since?: Date,
): Promise<number> {
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(channelId) || typeof prisma.spendReservation?.aggregate !== 'function') return 0;
  try {
    const result = await prisma.spendReservation.aggregate({
      where: {
        tenantId,
        channelId,
        status: { in: [...OUTSTANDING_RESERVATION_STATUSES] },
        channel: { platform },
        ...(since && { createdAt: { gte: since } }),
      },
      _sum: { reservedUsd: true },
    });
    return result._sum.reservedUsd ? Number(result._sum.reservedUsd) : 0;
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2021') return 0;
    throw err;
  }
}

export const prismaSpendReservationStore: SpendReservationStore = {
  async reserveAtomic(items: ReserveItemInput[], limits: BudgetLimits): Promise<ReserveOutcome> {
    if (items.length === 0) return { ok: true, kind: 'reserved', reservations: [] };
    const first = items[0];
    const now = limits.now ?? new Date();
    const since = currentBudgetWindowStart(now);
    const platform = limits.platform ?? 'youtube';

    // Resolve channel/pool ceilings outside if not pre-supplied.
    let poolCeilingUsd = limits.poolCeilingUsd;
    let channelCeilingUsd = limits.channelCeilingUsd;
    if (poolCeilingUsd === undefined || channelCeilingUsd === undefined) {
      try {
        const view = await loadChannelBudgetView(first.tenantId, platform);
        poolCeilingUsd = view.poolCeilingUsd;
        channelCeilingUsd = view.ceilings.get(first.channelId) ?? view.poolCeilingUsd;
      } catch {
        // No quota configured — caller may be enforcing runMaxCostUsd only.
      }
    }

    const MAX_SERIAL_RETRIES = 4;
    for (let attempt = 1; attempt <= MAX_SERIAL_RETRIES; attempt += 1) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            const keys = items.map((i) => i.operationKey);
            const existingRows = await tx.spendReservation.findMany({ where: { operationKey: { in: keys } } });
            if (existingRows.length > 0) {
              const existing = existingRows.map(toDomainReservation);
              const uncertain = existing.find((r) => r.status === 'uncertain');
              if (uncertain) {
                return {
                  ok: false,
                  kind: 'uncertain',
                  reservations: existing,
                  reason: `Operation ${uncertain.operationKey} has an uncertain outcome and requires reconciliation`,
                };
              }
              const dispatched = existing.find((r) => r.status === 'dispatched');
              if (dispatched) {
                return {
                  ok: false,
                  kind: 'already_dispatched',
                  reservations: existing,
                  reason: `Operation ${dispatched.operationKey} was already dispatched`,
                };
              }
              const settled = existing.find((r) => r.status === 'settled');
              if (settled) {
                return {
                  ok: false,
                  kind: 'already_settled',
                  reservations: existing,
                  reason: `Operation ${settled.operationKey} was already settled`,
                };
              }
              if (existing.length === items.length && existing.every((r) => r.status === 'reserved')) {
                const updated: SpendReservationRecord[] = [];
                const dispatchedAt = new Date();
                for (let idx = 0; idx < existing.length; idx += 1) {
                  const r = existing[idx];
                  if (items[idx]?.initialStatus === 'dispatched') {
                    const row = await tx.spendReservation.update({
                      where: { operationKey: r.operationKey },
                      data: { status: 'dispatched', dispatchedAt },
                    });
                    updated.push(toDomainReservation(row));
                  } else {
                    updated.push(r);
                  }
                }
                return { ok: true, kind: 'reused_reserved', reservations: updated };
              }
            }

            const [runUsage, runOut, chUsage, chOut, poolUsage, poolOut] = await Promise.all([
              tx.usageEvent.aggregate({ where: { pipelineRunId: first.pipelineRunId }, _sum: { costUsd: true } }),
              tx.spendReservation.aggregate({
                where: { pipelineRunId: first.pipelineRunId, status: { in: [...OUTSTANDING_RESERVATION_STATUSES] } },
                _sum: { reservedUsd: true },
              }),
              tx.usageEvent.aggregate({
                where: { tenantId: first.tenantId, channelId: first.channelId, channel: { platform }, createdAt: { gte: since } },
                _sum: { costUsd: true },
              }),
              tx.spendReservation.aggregate({
                where: { tenantId: first.tenantId, channelId: first.channelId, channel: { platform }, status: { in: [...OUTSTANDING_RESERVATION_STATUSES] }, createdAt: { gte: since } },
                _sum: { reservedUsd: true },
              }),
              tx.usageEvent.aggregate({
                where: { tenantId: first.tenantId, channel: { platform }, createdAt: { gte: since } },
                _sum: { costUsd: true },
              }),
              tx.spendReservation.aggregate({
                where: { tenantId: first.tenantId, channel: { platform }, status: { in: [...OUTSTANDING_RESERVATION_STATUSES] }, createdAt: { gte: since } },
                _sum: { reservedUsd: true },
              }),
            ]);

            const requiredUsd = items.reduce((sum, i) => sum + i.reservedUsd, 0);
            const failure = checkLimits({
              requiredUsd,
              runSpent: runUsage._sum.costUsd ? Number(runUsage._sum.costUsd) : 0,
              runOutstanding: runOut._sum.reservedUsd ? Number(runOut._sum.reservedUsd) : 0,
              channelSpent: chUsage._sum.costUsd ? Number(chUsage._sum.costUsd) : 0,
              channelOutstanding: chOut._sum.reservedUsd ? Number(chOut._sum.reservedUsd) : 0,
              poolSpent: poolUsage._sum.costUsd ? Number(poolUsage._sum.costUsd) : 0,
              poolOutstanding: poolOut._sum.reservedUsd ? Number(poolOut._sum.reservedUsd) : 0,
              limits: { ...limits, poolCeilingUsd, channelCeilingUsd },
            });
            if (failure) return failure;

            const created: SpendReservationRecord[] = [];
            for (const item of items) {
              const row = await tx.spendReservation.create({
                data: {
                  operationKey: item.operationKey,
                  tenantId: item.tenantId,
                  channelId: item.channelId,
                  pipelineRunId: item.pipelineRunId,
                  approvedInputRevision: item.approvedInputRevision,
                  operationKind: item.operationKind,
                  sceneKey: boundSceneKey(item.sceneKey),
                  authorizedAttempt: item.authorizedAttempt,
                  status: item.initialStatus ?? 'reserved',
                  reservedUsd: item.reservedUsd.toFixed(6),
                  provider: item.provider ?? null,
                  model: item.model ?? null,
                  providerRequestId: item.operationKey,
                  ...(item.initialStatus === 'dispatched' && { dispatchedAt: now }),
                },
              });
              created.push(toDomainReservation(row));
            }
            return { ok: true, kind: 'reserved', reservations: created };
          },
          { isolationLevel: 'Serializable' },
        );
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if ((code === 'P2002' || code === 'P2034') && attempt < MAX_SERIAL_RETRIES) continue;
        throw err;
      }
    }
    throw new Error('Failed to acquire spend reservation after serialization retries');
  },

  async markDispatched(operationKey, details) {
    const existing = await prisma.spendReservation.findUnique({ where: { operationKey } });
    if (!existing) throw new Error(`Reservation not found: ${operationKey}`);
    if (existing.status === 'dispatched') return toDomainReservation(existing);
    if (existing.status !== 'reserved') {
      throw new UncertainSpendError(operationKey, `cannot dispatch from status ${existing.status}`);
    }
    const updated = await prisma.spendReservation.update({
      where: { operationKey },
      data: {
        status: 'dispatched',
        dispatchedAt: new Date(),
        ...(details?.provider && { provider: details.provider }),
        ...(details?.model && { model: details.model }),
        ...(details?.providerRequestId && { providerRequestId: details.providerRequestId }),
      },
    });
    return toDomainReservation(updated);
  },

  async settle(operationKey, details) {
    return prisma.$transaction(async (tx) => {
      const existing = await tx.spendReservation.findUnique({ where: { operationKey } });
      if (!existing) throw new Error(`Reservation not found: ${operationKey}`);
      if (existing.status === 'settled') {
        return { reservation: toDomainReservation(existing), alreadySettled: true };
      }
      const updated = await tx.spendReservation.update({
        where: { operationKey },
        data: {
          status: 'settled',
          actualUsd: details.actualUsd.toFixed(6),
          settledAt: new Date(),
          ...(details.usageEventId !== undefined && { usageEventId: details.usageEventId }),
          ...(details.provider && { provider: details.provider }),
          ...(details.model && { model: details.model }),
          ...(details.providerRequestId && { providerRequestId: details.providerRequestId }),
        },
      });
      return { reservation: toDomainReservation(updated), alreadySettled: false };
    });
  },

  async release(operationKey, reason) {
    const existing = await prisma.spendReservation.findUnique({ where: { operationKey } });
    if (!existing) throw new Error(`Reservation not found: ${operationKey}`);
    if (existing.status === 'settled' || existing.status === 'released') return toDomainReservation(existing);
    const updated = await prisma.spendReservation.update({
      where: { operationKey },
      data: { status: 'released', ...(reason && { errorMessage: reason }) },
    });
    return toDomainReservation(updated);
  },

  async markUncertain(operationKey, errorMessage) {
    const existing = await prisma.spendReservation.findUnique({ where: { operationKey } });
    if (!existing) throw new Error(`Reservation not found: ${operationKey}`);
    if (existing.status === 'settled') return toDomainReservation(existing);
    const updated = await prisma.spendReservation.update({
      where: { operationKey },
      data: { status: 'uncertain', errorMessage },
    });
    return toDomainReservation(updated);
  },

  async reconcileUncertain(operationKey, resolution) {
    const updated = await prisma.spendReservation.update({
      where: { operationKey },
      data:
        resolution.kind === 'settled'
          ? {
              status: 'settled',
              actualUsd: resolution.actualUsd.toFixed(6),
              settledAt: new Date(),
              ...(resolution.usageEventId !== undefined && { usageEventId: resolution.usageEventId }),
              ...(resolution.providerRequestId && { providerRequestId: resolution.providerRequestId }),
            }
          : {
              status: 'released',
              errorMessage: resolution.reason ?? 'Reconciled: not charged',
            },
    });
    return toDomainReservation(updated);
  },

  async getByOperationKey(operationKey) {
    const row = await prisma.spendReservation.findUnique({ where: { operationKey } });
    return row ? toDomainReservation(row) : null;
  },

  async listOutstandingForRun(pipelineRunId) {
    const rows = await prisma.spendReservation.findMany({
      where: { pipelineRunId, status: { in: [...OUTSTANDING_RESERVATION_STATUSES] } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toDomainReservation);
  },
};

// Convenience helper for single-run spend checks when reservations are stored in DB.
export async function sumCommittedRunSpendUsd(pipelineRunId: string): Promise<number> {
  const [actual, outstanding] = await Promise.all([
    sumUsageCostForRun(pipelineRunId),
    sumOutstandingReservationsForRun(pipelineRunId),
  ]);
  return actual + outstanding;
}

export async function sumCommittedTenantChannelSpend(params: {
  tenantId: string;
  channelId: string;
  platform: ChannelPlatform;
  since: Date;
}) {
  const [poolActual, poolOutstanding, channelActual, channelOutstanding] = await Promise.all([
    sumUsageCostForTenantPlatform(params.tenantId, params.platform, params.since),
    sumOutstandingReservationsForTenantPlatform(params.tenantId, params.platform, params.since),
    sumUsageCostForTenantChannelPlatform(params.tenantId, params.channelId, params.platform, params.since),
    sumOutstandingReservationsForTenantChannelPlatform(params.tenantId, params.channelId, params.platform, params.since),
  ]);
  return {
    poolCommitted: poolActual + poolOutstanding,
    channelCommitted: channelActual + channelOutstanding,
  };
}

export type StillReservationContext = {
  store: SpendReservationStore;
  tenantId: string;
  channelId: string;
  runId: string;
  approvedInputRevision: string;
  authorizedAttempt: number;
  limits: BudgetLimits;
  stillPriceUsd: number;
  verificationUpperBoundUsd?: number;
};

export function createStillDispatchHooks(params: {
  ctx: StillReservationContext;
  operationKind: 'still_generation' | 'still_repair';
  sceneKeys: string[];
  model?: string;
  perSceneReservedUsd?: number[];
}) {
  const { ctx } = params;
  const idempotencyKeys = params.sceneKeys.map((sceneKey) =>
    buildOperationKey({
      runId: ctx.runId,
      approvedInputRevision: ctx.approvedInputRevision,
      operationKind: params.operationKind,
      sceneKey,
      authorizedAttempt: ctx.authorizedAttempt,
    }),
  );
  const dispatchedKeys = new Set<string>();

  const onBeforeStillDispatch = async (info: { index: number; idempotencyKey?: string }) => {
    const key = info.idempotencyKey ?? idempotencyKeys[info.index];
    if (!key) return;
    const reservedUsd = params.perSceneReservedUsd?.[info.index] ?? ctx.stillPriceUsd;
    const res = await ctx.store.reserveAtomic(
      [
        {
          operationKey: key,
          tenantId: ctx.tenantId,
          channelId: ctx.channelId,
          pipelineRunId: ctx.runId,
          approvedInputRevision: ctx.approvedInputRevision,
          operationKind: params.operationKind,
          sceneKey: params.sceneKeys[info.index] ?? String(info.index),
          authorizedAttempt: ctx.authorizedAttempt,
          reservedUsd,
          provider: 'openai',
          model: params.model ?? null,
          initialStatus: 'dispatched',
        },
      ],
      { ...ctx.limits, isRetryOrRepair: params.operationKind === 'still_repair' || ctx.limits.isRetryOrRepair },
    );
    if (!res.ok) {
      if (res.kind === 'uncertain' || res.kind === 'already_dispatched') {
        throw new UncertainSpendError(key, res.reason);
      }
      if (res.kind === 'already_settled') {
        throw new NonTransientStageError(`Operation ${key} was already settled`);
      }
      throw new NonTransientStageError(`Spend limit reached: ${res.reason}`, undefined, { recoveryKind: 'spend_limit' });
    }
    dispatchedKeys.add(key);
  };

  const settleStill = async (info: { index: number; costUsd: number; model: string; requestId?: string }) => {
    const key = idempotencyKeys[info.index];
    if (!key) return;
    dispatchedKeys.delete(key);
    try {
      await ctx.store.settle(key, {
        actualUsd: info.costUsd,
        provider: 'openai',
        model: info.model,
        providerRequestId: info.requestId ?? key,
      });
    } catch (error) {
      // The image is already generated, cached to disk, and booked via onStillPaid;
      // a missing reservation row must never crash the rest of the batch.
      console.warn(
        `[spend-reservations] settle warning for ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const markPendingUncertain = async (error: unknown) => {
    const msg = error instanceof Error ? error.message : String(error);
    for (const key of dispatchedKeys) {
      try {
        await ctx.store.markUncertain(key, msg);
      } catch (err) {
        console.warn(
          `[spend-reservations] markUncertain warning for ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    dispatchedKeys.clear();
  };

  return { idempotencyKeys, onBeforeStillDispatch, settleStill, markPendingUncertain };
}
