import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';

const MAX_EXCERPT_BYTES = 64 * 1024;
const MAX_EXCERPT_CHARS = 6_000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8_000;

export const AUTHORIZED_EXCERPT_PRODUCER = 'content-evidence-fetcher' as const;

export function isPrivateOrBlockedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::') return true;
    if (norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) return true;
    if (norm.startsWith('::ffff:')) {
      return isPrivateOrBlockedIp(norm.slice('::ffff:'.length));
    }
    return false;
  }
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local') || lower.endsWith('.internal')) {
    return true;
  }
  if (net.isIP(lower)) {
    return isPrivateOrBlockedIp(lower);
  }
  return false;
}

export function stripHtmlToExcerpt(raw: string, maxChars = MAX_EXCERPT_CHARS): string {
  const withoutBlocks = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const textOnly = withoutBlocks
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return textOnly.slice(0, maxChars);
}

export type FetchedSourceResult =
  | {
      citation: string;
      status: 'approved-excerpt';
      excerpt: string;
      fetchedAt: string;
      excerptHash: string;
      authorizedBy: typeof AUTHORIZED_EXCERPT_PRODUCER;
    }
  | {
      citation: string;
      status: 'citation-only';
      availability: 'fetch-blocked' | 'unfetched';
      reason: string;
    };

export async function fetchSourceExcerpt(
  rawUrl: string,
  deps?: {
    fetchFn?: typeof fetch;
    lookupFn?: (hostname: string) => Promise<string[]>;
  },
): Promise<FetchedSourceResult> {
  const fetchFn = deps?.fetchFn ?? fetch;
  const lookupFn = deps?.lookupFn ?? (async (host: string) => {
    const records = await dns.lookup(host, { all: true });
    return records.map((r) => r.address);
  });

  let currentUrl: URL;
  try {
    currentUrl = new URL(rawUrl);
  } catch {
    return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: 'Invalid URL' };
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (currentUrl.protocol !== 'http:' && currentUrl.protocol !== 'https:') {
      return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: `Blocked protocol: ${currentUrl.protocol}` };
    }
    if (isBlockedHostname(currentUrl.hostname)) {
      return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: 'Blocked private or local hostname' };
    }
    if (!net.isIP(currentUrl.hostname)) {
      try {
        const ips = await lookupFn(currentUrl.hostname);
        if (ips.length === 0 || ips.some(isPrivateOrBlockedIp)) {
          return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: 'Resolved to blocked/private IP' };
        }
      } catch {
        return { citation: rawUrl, status: 'citation-only', availability: 'unfetched', reason: 'DNS resolution failed' };
      }
    }

    let response: Response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        response = await fetchFn(currentUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
          headers: { Accept: 'text/html, text/plain, application/xhtml+xml' },
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        citation: rawUrl,
        status: 'citation-only',
        availability: 'unfetched',
        reason: err instanceof Error ? err.message : 'Fetch failed',
      };
    }

    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get('location');
      if (!loc || hop === MAX_REDIRECTS) {
        return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: 'Too many redirects' };
      }
      try {
        currentUrl = new URL(loc, currentUrl);
      } catch {
        return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: 'Invalid redirect URL' };
      }
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: `HTTP ${response.status} access restricted` };
    }
    if (!response.ok) {
      return { citation: rawUrl, status: 'citation-only', availability: 'unfetched', reason: `HTTP ${response.status}` };
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (!contentType.includes('text/html') && !contentType.includes('text/plain') && !contentType.includes('application/xhtml+xml')) {
      return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: `Unsupported MIME type: ${contentType || 'unknown'}` };
    }

    const buf = await response.arrayBuffer();
    const bounded = Buffer.from(buf).subarray(0, MAX_EXCERPT_BYTES).toString('utf8');
    const excerpt = stripHtmlToExcerpt(bounded);
    if (!excerpt) {
      return { citation: rawUrl, status: 'citation-only', availability: 'unfetched', reason: 'Empty text content after stripping HTML' };
    }

    const fetchedAt = new Date().toISOString();
    const excerptHash = createHash('sha256').update(excerpt, 'utf8').digest('hex');
    return {
      citation: rawUrl,
      status: 'approved-excerpt',
      excerpt,
      fetchedAt,
      excerptHash,
      authorizedBy: AUTHORIZED_EXCERPT_PRODUCER,
    };
  }

  return { citation: rawUrl, status: 'citation-only', availability: 'fetch-blocked', reason: 'Redirect loop' };
}
