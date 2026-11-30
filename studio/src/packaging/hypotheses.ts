import { openingWords } from './opening';

export type OpeningPromiseAlignment = {
  aligned: boolean;
  sharedKeywords: string[];
  mismatchNote: string | null;
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'what', 'when', 'where',
  'which', 'would', 'could', 'should', 'about', 'there', 'their', 'have', 'been',
  'were', 'does', 'into', 'than', 'then', 'they', 'them', 'how', 'why', 'who',
]);

function keywords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !STOP_WORDS.has(w)),
    ),
  ];
}

/**
 * Sprint 7 Task 4 — Verifies that the chosen packaging title/curiosity promise
 * aligns with the video's actual opening 5–10 seconds (`openingWords`), surfacing
 * a concrete mismatch note at Gate 2 instead of shipping clickbait drop-offs.
 */
export function assessOpeningPromiseAlignment(params: {
  title: string;
  question?: string;
  scriptText: string;
  videoKind: 'short' | 'long';
}): OpeningPromiseAlignment {
  const opening = openingWords(params.scriptText, params.videoKind);
  const openingSet = new Set(keywords(opening));
  const promiseTerms = keywords(`${params.title} ${params.question ?? ''}`);

  if (promiseTerms.length === 0) {
    return { aligned: true, sharedKeywords: [], mismatchNote: null };
  }
  const shared = promiseTerms.filter(
    (t) => openingSet.has(t) || [...openingSet].some((o) => o.startsWith(t.slice(0, 5)) || t.startsWith(o.slice(0, 5))),
  );
  const aligned = shared.length >= 1;
  return {
    aligned,
    sharedKeywords: shared,
    mismatchNote: aligned
      ? null
      : `Packaging title ("${params.title}") shares no key terms with the opening seconds of narration.`,
  };
}

/**
 * Selects up to `maxCount` packaging hypotheses maximizing distinct curiosity devices
 * before thumbnail generation spend.
 */
export function selectDiversePackagingHypotheses<T extends { device: string; score?: number }>(
  candidates: T[],
  maxCount = 3,
): T[] {
  const sorted = [...candidates].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const selected: T[] = [];
  const usedDevices = new Set<string>();

  for (const c of sorted) {
    if (selected.length >= maxCount) break;
    if (!usedDevices.has(c.device)) {
      usedDevices.add(c.device);
      selected.push(c);
    }
  }
  for (const c of sorted) {
    if (selected.length >= maxCount) break;
    if (!selected.includes(c)) selected.push(c);
  }
  return selected;
}
