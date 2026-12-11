import type { ExactMandates, IntakeParsed } from '../types/pipeline.types';

export type PartitionedBrief = {
  rawBrief: string;
  narrativeBrief: string;
  visualDirectives: string[];
  explicitConstraints: string[];
  exactMandates: ExactMandates;
};

const LIST_PREFIX_RE = /^(?:[-*\u2022]|\d+[.)])\s+/;
const VISUAL_HEADER_KEYWORDS =
  '(?:Visuals?|Visual\\s+cues?|Visual\\s+directions?|Pictures?|Editorial\\s+cards?|B-roll|Scene\\s+props)';
const VISUAL_HEADER_RE = new RegExp(`^${VISUAL_HEADER_KEYWORDS}\\s*:\\s*(.*)$`, 'i');
const INLINE_VISUAL_HEADER_RE = new RegExp(`^(.*?)[\\s;]+(${VISUAL_HEADER_KEYWORDS}\\s*:\\s*.*)$`, 'i');
const NARRATIVE_HEADER_RE =
  /^(?:Topic|Facts?|Background|Record|Context|Sources?|Constraint|Constraints|Angle|Rules?|Format|Chapters?|DOCUMENTED|INFERRED|IMAGINED|COMMENTARY-ONLY)\s*:/i;
const CONSTRAINT_HEADER_RE = /^(?:Constraint|Constraints|Rules?)\s*:\s*(.*)$/i;

const EXACT_END_SENTENCE_RE =
  /\b(first|last)\s+sentence\s+(?:must be\s+)?exactly\s*:?\s*["\u201c]([^"\u201d]+)["\u201d]/gi;
const EXACT_HEDGES_RE = /(?:use these\s+)?exact hedge words\s*:?\s*([^;.\n]+)/gi;
const REQUIRED_TERM_RE = /the word\s+["\u201c]([^"\u201d]+)["\u201d]/gi;
const QUOTED_RE = /["\u201c]([^"\u201d]+)["\u201d]/g;

/**
 * Extracts explicit creator mandates (verbatim first/last sentence, required exact hedges,
 * and required terms) so downstream prose linters never reject creator-mandated phrasing.
 */
export function extractExactMandates(text: string): ExactMandates {
  let firstSentence: string | undefined;
  let lastSentence: string | undefined;
  const exactHedges: string[] = [];
  const requiredTerms: string[] = [];

  for (const m of text.matchAll(EXACT_END_SENTENCE_RE)) {
    const val = m[2]?.trim();
    if (!val) continue;
    if (m[1].toLowerCase() === 'first') firstSentence = val;
    else lastSentence = val;
  }
  for (const m of text.matchAll(EXACT_HEDGES_RE)) {
    for (const q of m[1].matchAll(QUOTED_RE)) {
      const h = q[1]?.trim();
      if (h && !exactHedges.includes(h)) exactHedges.push(h);
    }
  }
  for (const m of text.matchAll(REQUIRED_TERM_RE)) {
    const t = m[1]?.trim();
    if (t && !requiredTerms.includes(t)) requiredTerms.push(t);
  }

  return {
    ...(firstSentence !== undefined && { firstSentence }),
    ...(lastSentence !== undefined && { lastSentence }),
    exactHedges,
    requiredTerms,
  };
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * Deterministically partitions raw brief text into:
 * - `narrativeBrief`: topic, facts, sources, and editorial guardrails (stripped of visual/staging directives)
 * - `visualDirectives`: untruncated Visuals/Pictures/Editorial cards/Scene props lines for Video Planners
 * - `explicitConstraints`: extracted Constraint(s) lines
 * - `exactMandates`: verbatim sentence/word mandates
 */
export function partitionBriefText(rawBrief?: string | null): PartitionedBrief {
  const safeRaw = typeof rawBrief === 'string' ? rawBrief : '';
  const normalized = safeRaw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const narrativeLines: string[] = [];
  const visualDirectives: string[] = [];
  const explicitConstraints: string[] = [];

  type Mode = 'narrative' | 'visual' | 'constraint';
  let mode: Mode = 'narrative';

  const pushNonVisualLine = (currentMode: Mode, rawLine: string, withoutBullet: string): Mode => {
    const constraintMatch = withoutBullet.match(CONSTRAINT_HEADER_RE);
    if (constraintMatch) {
      const body = constraintMatch[1].trim();
      if (body) explicitConstraints.push(body);
      narrativeLines.push(rawLine);
      return 'constraint';
    }

    if (NARRATIVE_HEADER_RE.test(withoutBullet)) {
      narrativeLines.push(rawLine);
      return 'narrative';
    }

    if (currentMode === 'constraint') {
      explicitConstraints.push(withoutBullet);
      narrativeLines.push(rawLine);
      return 'constraint';
    }

    narrativeLines.push(rawLine);
    return currentMode;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      // Preserve mode === 'visual' across blank lines in multi-paragraph Visuals blocks
      // until an explicit narrative or constraint header appears.
      if (mode === 'constraint') mode = 'narrative';
      if (mode !== 'visual') narrativeLines.push('');
      continue;
    }

    const withoutBullet = trimmed.replace(LIST_PREFIX_RE, '');
    const visualMatch = withoutBullet.match(VISUAL_HEADER_RE);
    if (visualMatch) {
      mode = 'visual';
      const body = visualMatch[1].trim();
      if (body) visualDirectives.push(withoutBullet);
      continue;
    }

    const isExplicitNonVisualHeader =
      CONSTRAINT_HEADER_RE.test(withoutBullet) || NARRATIVE_HEADER_RE.test(withoutBullet);

    if (mode === 'visual' && !isExplicitNonVisualHeader) {
      visualDirectives.push(withoutBullet);
      continue;
    }

    const inlineVisualMatch = rawLine.match(INLINE_VISUAL_HEADER_RE);
    if (inlineVisualMatch && inlineVisualMatch[1].trim()) {
      const prefixRaw = inlineVisualMatch[1].trimEnd();
      const prefixWithoutBullet = prefixRaw.trim().replace(LIST_PREFIX_RE, '');
      pushNonVisualLine(mode, prefixRaw, prefixWithoutBullet);
      mode = 'visual';
      const visualSegment = inlineVisualMatch[2].trim();
      const visualSegmentMatch = visualSegment.match(VISUAL_HEADER_RE);
      if (visualSegmentMatch?.[1]?.trim()) {
        visualDirectives.push(visualSegment);
      }
      continue;
    }

    mode = pushNonVisualLine(mode, rawLine, withoutBullet);
  }

  const collapsedNarrative = narrativeLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const narrativeBrief = collapsedNarrative || normalized.trim();
  return {
    rawBrief: safeRaw,
    narrativeBrief,
    visualDirectives: dedupeStrings(visualDirectives),
    explicitConstraints: dedupeStrings(explicitConstraints),
    exactMandates: extractExactMandates(narrativeBrief),
  };
}

/** True when a short constraint string is actually a visual staging / card instruction. */
export function isVisualOnlyDirective(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  if (/^(?:Visuals?|Pictures?|Editorial\s+cards?|Visual\s+cues?|B-roll|Scene\s+props)\s*:/i.test(s)) {
    return true;
  }
  return (
    /^(?:use|show|display|include|render|add|create)\b/i.test(s) &&
    /\b(?:editorial\s+card|stat[- ]chart|split[- ]compare|timeline\s+card|map[- ]route|quote[- ]highlight|place[- ]date[- ]lower[- ]third|lower[- ]third|ai\s+stills?|stock\s+footage|b-roll)\b/i.test(
      s,
    )
  );
}

/**
 * Resolves separated brief concerns for any run, transparently falling back to
 * deterministic `partitionBriefText(run.briefText)` for pre-Sprint-8 run rows.
 */
export function resolveBriefParts(run: {
  briefText?: string | null;
  intakeParsed?: IntakeParsed | null;
}): PartitionedBrief & { topic: string; constraints: string[] } {
  const safeBrief = typeof run.briefText === 'string' ? run.briefText : '';
  const deterministic = partitionBriefText(safeBrief);
  const parsed = run.intakeParsed;
  const narrativeBrief = parsed?.narrativeBrief?.trim() || deterministic.narrativeBrief;
  const visualDirectives = dedupeStrings([
    ...(parsed?.visualDirectives ?? []),
    ...deterministic.visualDirectives,
  ]);
  const constraints = dedupeStrings(
    (parsed?.constraints ?? deterministic.explicitConstraints).filter((c) => !isVisualOnlyDirective(c)),
  );
  const exactMandates: ExactMandates = parsed?.exactMandates ?? deterministic.exactMandates;
  const topic = parsed?.topic?.trim() || narrativeBrief.slice(0, 80).trim() || 'Untitled';
  return {
    rawBrief: safeBrief,
    narrativeBrief,
    visualDirectives,
    explicitConstraints: deterministic.explicitConstraints,
    exactMandates,
    topic,
    constraints,
  };
}
