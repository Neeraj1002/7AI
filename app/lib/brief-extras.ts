// Sprint 4 FE E3 / N2 — New brief helpers: source-link validation and the run input (Freeform sends no formatKey).

export const MAX_SOURCES = 20;
const MAX_SOURCE_LENGTH = 500; // matches runs.create's sources[] schema

export type SourcesResult = { sources: string[]; error: string | null };

// Empty rows are ignored. Every other row must be an http(s) URL; the first bad row is named.
export function validateSources(rows: string[]): SourcesResult {
  const sources: string[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const value = rows[i].trim();
    if (!value) continue;
    let ok = false;
    try {
      const u = new URL(value);
      ok = (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.');
    } catch {
      ok = false;
    }
    if (!ok) return { sources: [], error: `Source ${i + 1} isn't a valid link (start with https://).` };
    if (value.length > MAX_SOURCE_LENGTH) {
      return { sources: [], error: `Source ${i + 1} is too long (max ${MAX_SOURCE_LENGTH} characters).` };
    }
    sources.push(value);
  }
  if (sources.length > MAX_SOURCES) return { sources: [], error: `At most ${MAX_SOURCES} sources.` };
  return { sources, error: null };
}

export function extractLinksFromBriefText(briefText: string, explicitSources: string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string) => {
    if (out.length >= MAX_SOURCES) return;
    const cleaned = raw.trim().replace(/[),.;!?'"\]]+$/, '');
    if (!cleaned || cleaned.length > MAX_SOURCE_LENGTH) return;
    try {
      const u = new URL(cleaned);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.')) {
        const norm = u.toString();
        if (!seen.has(norm)) {
          seen.add(norm);
          out.push(norm);
        }
      }
    } catch {
      // Ignore malformed URL.
    }
  };
  for (const s of explicitSources) push(s);
  for (const m of briefText.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) ?? []) push(m);
  return out;
}

export type BriefReadinessAdvisory = {
  ready: boolean;
  warnings: string[];
  extractedSources: string[];
};

export function evaluateBriefReadiness(params: {
  briefText: string;
  sources?: string[];
  factPolicy?: 'brief-only' | 'brief-plus-common';
}): BriefReadinessAdvisory {
  const extractedSources = extractLinksFromBriefText(params.briefText, params.sources ?? []);
  const warnings: string[] = [];
  const trimmedLen = params.briefText.trim().length;
  if (trimmedLen > 0 && trimmedLen < 40) {
    warnings.push(
      `Brief is short (${trimmedLen} chars; recommended >= 40 chars) — add concrete facts or source links to reduce script-review rejections.`,
    );
  }
  if (params.factPolicy === 'brief-only' && extractedSources.length === 0 && trimmedLen > 0 && trimmedLen < 160) {
    warnings.push(
      'This channel uses brief-only fact policy with no source URLs and a short brief — supply a source URL or detailed factual notes.',
    );
  }
  return { ready: warnings.length === 0, warnings, extractedSources };
}

// Freeform is "no formatKey": the key is only present when a format is picked. A picked key the channel does not
// offer (e.g. after switching channel) is treated as Freeform rather than sent.
export function formatKeyField(formatKey: string | null, offered: { key: string }[]): { formatKey?: string } {
  return formatKey !== null && offered.some((f) => f.key === formatKey) ? { formatKey } : {};
}
