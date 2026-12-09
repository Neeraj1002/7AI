import { validateCardLayout } from './layout';
import {
  EDITORIAL_CARD_KINDS,
  EditorialCardSpecSchema,
  type CardFormat,
  type EditorialCardKind,
  type EditorialCardSpec,
} from './types';

export type DirectiveCardRequirement = {
  kind: EditorialCardKind;
  chapterIndex?: number;
  line: string;
};

export type ParsedBriefDirectives = {
  requirements: DirectiveCardRequirement[];
  requiredKinds: EditorialCardKind[];
  hasDirectives: boolean;
};

const DIRECTIVE_PATTERNS: ReadonlyArray<{ kind: EditorialCardKind; re: RegExp }> = [
  { kind: 'stat-chart', re: /\bstat[- ]charts?\b/i },
  { kind: 'split-compare', re: /\bsplit[- ]compares?(?:\s+(?:card|visual))?\b/i },
  { kind: 'place-date-lower-third', re: /\b(?:place[- ]date[- ]lower[- ]third|lower[- ]third)\b/i },
  { kind: 'quote-highlight', re: /\bquote[- ]highlights?\b/i },
  { kind: 'prompt-output', re: /\bprompt[- ]outputs?\b/i },
  { kind: 'map-route', re: /\bmap[- ]routes?\b/i },
  { kind: 'chapter-slate', re: /\bchapter[- ]slates?\b/i },
  { kind: 'timeline', re: /\btimeline\s+(?:cards?|visuals?)\b|\btimeline\b/i },
];

const CHAPTER_NUM_RE = /\b(?:ch(?:apter)?\.?\s*#?\s*)(\d+)\b/i;

/**
 * Deterministically parses creator `visualDirectives` / `briefVisualCues` lines for
 * mandated editorial card kinds and optional 0-based `chapterIndex` targets.
 */
export function parseBriefVisualDirectives(visualText?: string | null): ParsedBriefDirectives {
  if (!visualText?.trim()) {
    return { requirements: [], requiredKinds: [], hasDirectives: false };
  }
  const requirements: DirectiveCardRequirement[] = [];
  const seen = new Set<string>();
  const kindSet = new Set<EditorialCardKind>();

  for (const rawLine of visualText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const chMatch = line.match(CHAPTER_NUM_RE);
    const chNum = chMatch ? Number(chMatch[1]) : undefined;
    const chapterIndex =
      chNum !== undefined && Number.isInteger(chNum) && chNum >= 1 ? chNum - 1 : undefined;

    for (const { kind, re } of DIRECTIVE_PATTERNS) {
      if (!re.test(line)) continue;
      const escapedKind = kind.replace('-', '[- ]?');
      if (new RegExp(`\\b(?:no|without|avoid|never|skip|don'?t|do\\s+not)\\b[^.\\n]{0,30}\\b${escapedKind}\\b`, 'i').test(line)) {
        continue;
      }
      const dedupeKey = `${kind}:${chapterIndex ?? 'any'}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      kindSet.add(kind);
      requirements.push({ kind, ...(chapterIndex !== undefined && { chapterIndex }), line });
    }
  }

  return {
    requirements,
    requiredKinds: EDITORIAL_CARD_KINDS.filter((k) => kindSet.has(k)),
    hasDirectives: requirements.length > 0,
  };
}

export function directivesForChapter(
  directives: ParsedBriefDirectives,
  chapterIndex: number,
  chapterCount?: number,
): DirectiveCardRequirement[] {
  return directives.requirements.filter((req) => {
    if (req.chapterIndex === undefined) return true;
    // If brief references chapters beyond available count, treat gracefully at chapterCount-1
    const target = chapterCount && req.chapterIndex >= chapterCount ? chapterCount - 1 : req.chapterIndex;
    return target === chapterIndex;
  });
}

export type CardDiagnostic = {
  location: string;
  kind?: string;
  reason: string;
};

/**
 * Inspects un-sanitized raw cards from Short (`editorialCards[]`) or Long (`scenes`) output
 * so invalid card attempts can trigger targeted repair instead of silent erasure.
 */
export function inspectRawEditorialCardEntries(
  entries: ReadonlyArray<{ location: string; rawCard: unknown; format: CardFormat; captionsEnabled?: boolean }>,
): CardDiagnostic[] {
  const issues: CardDiagnostic[] = [];
  for (const entry of entries) {
    if (entry.rawCard === null || entry.rawCard === undefined) continue;
    const parsed = EditorialCardSpecSchema.safeParse(entry.rawCard);
    if (!parsed.success) {
      const rawKind =
        typeof entry.rawCard === 'object' && entry.rawCard !== null && 'kind' in entry.rawCard
          ? String((entry.rawCard as { kind?: unknown }).kind ?? 'unknown')
          : 'unknown';
      const detail = parsed.error.issues
        .map((iss) => `${iss.path.join('.') || 'card'}: ${iss.message}`)
        .join('; ');
      issues.push({ location: entry.location, kind: rawKind, reason: `invalid schema (${detail})` });
      continue;
    }
    const layout = validateCardLayout(parsed.data, {
      format: entry.format,
      captionsEnabled: entry.captionsEnabled ?? entry.format === 'short',
    });
    if (!layout.ok) {
      issues.push({
        location: entry.location,
        kind: parsed.data.kind,
        reason: `layout overflow/violation (${layout.reason})`,
      });
    }
  }
  return issues;
}

export function findMissingBriefDirectives(params: {
  directives: ParsedBriefDirectives;
  editorialCards?: Array<EditorialCardSpec | null | undefined>;
  sceneChapterIndexes?: number[];
  chapterCount?: number;
}): DirectiveCardRequirement[] {
  const { directives, editorialCards, sceneChapterIndexes, chapterCount } = params;
  if (!directives.hasDirectives) return [];
  const cards = editorialCards ?? [];
  const missing: DirectiveCardRequirement[] = [];

  for (const req of directives.requirements) {
    let satisfied = false;
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      if (!card || card.kind !== req.kind) continue;
      if (req.chapterIndex !== undefined && sceneChapterIndexes) {
        const expectedChapter =
          chapterCount && req.chapterIndex >= chapterCount ? chapterCount - 1 : req.chapterIndex;
        if (sceneChapterIndexes[i] !== expectedChapter) continue;
      }
      satisfied = true;
      break;
    }
    if (!satisfied) missing.push(req);
  }
  return missing;
}

export function formatDirectiveComplianceError(params: {
  cardIssues: CardDiagnostic[];
  missingDirectives: DirectiveCardRequirement[];
}): string {
  const parts: string[] = [];
  if (params.cardIssues.length > 0) {
    parts.push(
      `Invalid editorialCard entries: ${params.cardIssues
        .map((c) => `[${c.location}${c.kind ? ` kind=${c.kind}` : ''}] ${c.reason}`)
        .join(' | ')}`,
    );
  }
  if (params.missingDirectives.length > 0) {
    parts.push(
      `Missing brief-mandated editorialCard kinds: ${params.missingDirectives
        .map((m) => `${m.kind}${m.chapterIndex !== undefined ? ` (Ch. ${m.chapterIndex + 1})` : ''} from "${m.line.slice(0, 100)}"`)
        .join('; ')}`,
    );
  }
  return parts.join(' ');
}
