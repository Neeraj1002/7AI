import crypto from 'node:crypto';

export const MAX_SHARE_TTL_SECONDS = 15 * 60;

export type VideoSharePayload = {
  tenantId: string;
  runId: string;
  artifact: 'video';
  clipIndex?: number;
  exp: number;
};

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

/**
 * Sprint 7 Task 5 (P13) — Mints a short-lived (<= 15 min) HMAC-SHA256 signed
 * share token scoped strictly to `(tenantId, runId, artifact='video')`.
 * Never embeds or leaks a user's bearer/session token.
 */
export function mintVideoShareToken(params: {
  tenantId: string;
  runId: string;
  secret: string;
  clipIndex?: number;
  ttlSeconds?: number;
  nowMs?: number;
}): { token: string; expiresAt: number } {
  const ttl = Math.max(1, Math.min(MAX_SHARE_TTL_SECONDS, params.ttlSeconds ?? MAX_SHARE_TTL_SECONDS));
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const exp = nowSec + ttl;
  const payload: VideoSharePayload = {
    tenantId: params.tenantId,
    runId: params.runId,
    artifact: 'video',
    ...(params.clipIndex !== undefined && { clipIndex: params.clipIndex }),
    exp,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', params.secret).update(encoded).digest();
  return {
    token: `${encoded}.${base64UrlEncode(sig)}`,
    expiresAt: exp,
  };
}

export function verifyVideoShareToken(params: {
  token: string;
  secret: string;
  expectedTenantId?: string;
  expectedRunId?: string;
  expectedClipIndex?: number;
  nowMs?: number;
}): { ok: true; payload: VideoSharePayload } | { ok: false; reason: string } {
  const parts = params.token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'Malformed share token' };
  const [encoded, providedSigB64] = parts;
  const expectedSig = crypto.createHmac('sha256', params.secret).update(encoded).digest();
  const providedSig = base64UrlDecode(providedSigB64);
  if (expectedSig.length !== providedSig.length || !crypto.timingSafeEqual(expectedSig, providedSig)) {
    return { ok: false, reason: 'Invalid share token signature' };
  }

  let payload: VideoSharePayload;
  try {
    payload = JSON.parse(base64UrlDecode(encoded).toString('utf8')) as VideoSharePayload;
  } catch {
    return { ok: false, reason: 'Corrupt share token payload' };
  }

  if (payload.artifact !== 'video' || !payload.tenantId || !payload.runId) {
    return { ok: false, reason: 'Invalid share token scope' };
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (payload.exp < nowSec) {
    return { ok: false, reason: 'Share token expired' };
  }
  if (params.expectedTenantId && payload.tenantId !== params.expectedTenantId) {
    return { ok: false, reason: 'Share token tenant mismatch' };
  }
  if (params.expectedRunId && payload.runId !== params.expectedRunId) {
    return { ok: false, reason: 'Share token run mismatch' };
  }
  if (params.expectedClipIndex !== undefined && payload.clipIndex !== params.expectedClipIndex) {
    return { ok: false, reason: 'Share token clip mismatch' };
  }
  return { ok: true, payload };
}
