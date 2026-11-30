// Sprint 7 Task 3 (P10 / P23) — Deterministic URL extraction & pre-flight brief readiness check.

export const MAX_BRIEF_SOURCES = 20;
const MAX_URL_LENGTH = 500;
const MIN_READY_BRIEF_CHARS = 40;

/**
 * Deterministically extracts HTTP(S) URLs from free-form brief text,
 * strips trailing punctuation, deduplicates with explicit sources, and bounds to maxSources.
 */
export function extractUrlsFromText(
  text: string,
  explicitSources: string[] = [],
  maxSources = MAX_BRIEF_SOURCES,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  const pushIfValid = (raw: string) => {
    if (out.length >= maxSources) return;
    const cleaned = raw.trim().replace(/[),.;!?'"\]]+$/, '');
    if (!cleaned || cleaned.length > MAX_URL_LENGTH) return;
    try {
      const u = new URL(cleaned);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.')) {
        const normalized = u.toString();
        if (!seen.has(normalized)) {
          seen.add(normalized);
          out.push(normalized);
        }
      }
    } catch {
      // Ignore malformed URLs.
    }
  };

  for (const s of explicitSources) pushIfValid(s);
  const matches = text.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/gi) ?? [];
  for (const m of matches) pushIfValid(m);

  return out;
}

export type BriefReadinessResult = {
  ready: boolean;
  warnings: string[];
  extractedSources: string[];
};

/**
 * Lightweight pre-flight check (`P23`) run before spending LLM/image budget.
 * Surfaces non-blocking warnings when a `brief-only` channel has zero valid sources
 * or when the brief text is too thin to ground a script.
 */
export function checkBriefReadiness(params: {
  briefText: string;
  sources?: string[];
  factPolicy: 'brief-only' | 'brief-plus-common';
}): BriefReadinessResult {
  const extractedSources = extractUrlsFromText(params.briefText, params.sources ?? []);
  const warnings: string[] = [];
  const trimmedLen = params.briefText.trim().length;

  if (trimmedLen < MIN_READY_BRIEF_CHARS) {
    warnings.push(
      `Brief is short (${trimmedLen} chars; recommended >= ${MIN_READY_BRIEF_CHARS} chars) — add concrete facts or source links to reduce script-review rejections.`,
    );
  }
  if (params.factPolicy === 'brief-only' && extractedSources.length === 0 && trimmedLen < 160) {
    warnings.push(
      'Channel uses brief-only fact policy with no source URLs and a short brief — supply at least one source URL or detailed factual notes.',
    );
  }

  return {
    ready: warnings.length === 0,
    warnings,
    extractedSources,
  };
}
