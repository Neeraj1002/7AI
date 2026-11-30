import type { FastifyInstance } from 'fastify';
import { MVP_TENANT_ID } from '../types';
import { resolveRequestIdentity, verifyExportLinkToken, type ExportLinkFormat } from '../auth';
import { getPresetAttributionDashboard } from '../models/repositories/dashboard.repository';
import { formatAttributionCsv } from '../agents/performance-analytics/attribution';

type ExportQuery = {
  format?: string;
  videoKind?: string;
  channelId?: string;
  t?: string;
};

function parseFormat(raw: string | undefined): ExportLinkFormat | null {
  if (raw === undefined || raw === 'csv') return 'csv';
  if (raw === 'json') return 'json';
  return null;
}

function parseVideoKind(raw: string | undefined): 'short' | 'long' | undefined | null {
  if (raw === undefined || raw === '') return undefined;
  if (raw === 'short' || raw === 'long') return raw;
  return null;
}

/**
 * Sprint 6 Task 9 FE (R1): signed/authenticated preset attribution export endpoint.
 * Accepts either a short-lived tenant-scoped `t` token (for expo-web-browser downloads)
 * or an `Authorization` header (session or ops token).
 */
export async function registerDashboardExportRoute(fastify: FastifyInstance): Promise<void> {
  fastify.get<{ Querystring: ExportQuery }>('/dashboard/presets/export', async (request, reply) => {
    const format = parseFormat(request.query.format);
    if (!format) {
      return reply.code(400).send({ error: 'invalid format; expected csv or json' });
    }
    const videoKind = parseVideoKind(request.query.videoKind);
    if (videoKind === null) {
      return reply.code(400).send({ error: 'invalid videoKind; expected short or long' });
    }
    const channelId = request.query.channelId?.trim() || undefined;

    const identity = resolveRequestIdentity(request.headers.authorization);
    const link = request.query.t ? verifyExportLinkToken(request.query.t) : null;
    const linkMatches = Boolean(
      link &&
        link.format === format &&
        (link.channelId ?? undefined) === channelId &&
        (link.videoKind ?? undefined) === videoKind,
    );

    const tenantId = linkMatches
      ? link!.tenantId
      : identity.kind === 'session'
        ? identity.tenantId
        : identity.kind === 'ops-token'
          ? MVP_TENANT_ID
          : null;

    if (!tenantId) {
      return reply.code(401).send({ error: 'unauthorized' });
    }

    const dashboard = await getPresetAttributionDashboard(tenantId, { channelId, videoKind });

    if (format === 'json') {
      reply.header('Content-Disposition', 'attachment; filename="7ai-preset-analytics.json"');
      reply.type('application/json; charset=utf-8');
      return reply.send(dashboard);
    }

    const csv = formatAttributionCsv(dashboard);
    reply.header('Content-Disposition', 'attachment; filename="7ai-preset-analytics.csv"');
    reply.type('text/csv; charset=utf-8');
    return reply.send(csv);
  });
}
