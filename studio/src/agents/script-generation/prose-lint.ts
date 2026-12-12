import type { ExactMandates } from '../../types/pipeline.types';
import type { ScriptChapter } from './long-form';

export type ProseIssueKind =
  | 'imperative_opener'
  | 'visual_jargon'
  | 'meta_disclaimer'
  | 'prompt_echo';

export type ProseIssue = {
  kind: ProseIssueKind;
  phrase: string;
  excerpt: string;
  guidance: string;
  chapterTitle?: string;
};

type Rule = {
  kind: ProseIssueKind;
  pattern: RegExp;
  startOnly?: boolean;
  guidance: string;
};

const PROSE_RULES: readonly Rule[] = [
  {
    kind: 'imperative_opener',
    startOnly: true,
    pattern: /^\s*(?:Start|Begin)\s+(?:with|by)\b[^.!?\n]{0,90}[.!?]?/i,
    guidance: 'Replace imperative outline instruction with the actual opening scene or concrete fact.',
  },
  {
    kind: 'imperative_opener',
    pattern: /(?:^|[.!?]\s+)(Return\s+to\s+where\s+we\s+started[.!?]?)/i,
    guidance: 'Remove spoken transition cue "Return to where we started" and move straight into the payoff.',
  },
  {
    kind: 'visual_jargon',
    pattern:
      /\b(stat[- ]chart|split[- ]compare(?:\s+visual)?|timeline\s+card|quote[- ]highlight|place[- ]date[- ]lower[- ]third|editorial\s+card|lower[- ]third(?:\s+overlay)?|prompt[- ]output\s+card|map[- ]route\s+card)\b/gi,
    guidance: 'Describe the numbers, contrast, or chronology directly in spoken words without naming UI card/chart types.',
  },
  {
    kind: 'meta_disclaimer',
    pattern: /\b(?:nothing\s+here\s+is|this\s+is\s+not)\s+(?:financial|investment|legal)\s+advice\b[^.!?\n]*[.!?]?/gi,
    guidance: 'Drop boilerplate legal disclaimer from spoken narration; stay strictly factual without announcing caveats aloud.',
  },
  {
    kind: 'meta_disclaimer',
    pattern: /\bnote\s+that\s+this\s+(?:part\s+)?is\s+(?:an?\s+)?inference\b[^.!?\n]*[.!?]?/gi,
    guidance: 'Attribute reasoning naturally ("the filing suggests...") instead of announcing "note that this part is inference".',
  },
  {
    kind: 'meta_disclaimer',
    pattern: /\bthis\s+(?:video|short|episode)\s+(?:does\s+not|doesn'?t|will\s+not|won'?t)\s+(?:argue|claim|speculate|assign)\b[^.!?\n]*[.!?]?/gi,
    guidance: 'Stop talking about what "this video" will or will not do; tell the story directly.',
  },
  {
    kind: 'prompt_echo',
    pattern: /\ba\s+supported\s+change\s+in\s+conditions\s+would\s+alter\s+the\s+result\b[^.!?\n]*[.!?]?/gi,
    guidance: 'State the real-world condition concretely instead of quoting preset template text.',
  },
];

function isMandatedPhrase(excerpt: string, exactMandates?: ExactMandates): boolean {
  if (!exactMandates) return false;
  const norm = excerpt.trim().toLowerCase();
  if (!norm) return false;
  const checks = [
    exactMandates.firstSentence,
    exactMandates.lastSentence,
    ...exactMandates.exactHedges,
    ...exactMandates.requiredTerms,
  ].filter((s): s is string => Boolean(s));
  return checks.some((m) => m.toLowerCase().includes(norm) || norm.includes(m.toLowerCase()));
}

function scanText(text: string, exactMandates?: ExactMandates, chapterTitle?: string): ProseIssue[] {
  const issues: ProseIssue[] = [];
  const seen = new Set<string>();
  for (const rule of PROSE_RULES) {
    if (rule.startOnly) {
      const m = text.match(rule.pattern);
      if (m) {
        const excerpt = (m[1] ?? m[0]).trim();
        if (!isMandatedPhrase(excerpt, exactMandates)) {
          const key = `${rule.kind}:${excerpt.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            issues.push({ kind: rule.kind, phrase: excerpt, excerpt, guidance: rule.guidance, ...(chapterTitle && { chapterTitle }) });
          }
        }
      }
      continue;
    }

    const flags = rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const re = new RegExp(rule.pattern.source, flags);
    for (const m of text.matchAll(re)) {
      const excerpt = (m[1] ?? m[0]).trim();
      if (!excerpt || isMandatedPhrase(excerpt, exactMandates)) continue;
      const key = `${rule.kind}:${excerpt.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({ kind: rule.kind, phrase: excerpt, excerpt, guidance: rule.guidance, ...(chapterTitle && { chapterTitle }) });
    }
  }
  return issues;
}

/**
 * Deterministically detects imperative outline openers, visual/card terminology,
 * prompt template echoes, and spoken compliance disclaimers across Short or Long scripts.
 */
export function lintScriptOutput(
  output: { scriptText: string; chapters?: ScriptChapter[] },
  exactMandates?: ExactMandates,
): ProseIssue[] {
  if (output.chapters && output.chapters.length > 0) {
    const out: ProseIssue[] = [];
    for (const ch of output.chapters) {
      out.push(...scanText(ch.text, exactMandates, ch.title));
    }
    return out;
  }
  return scanText(output.scriptText, exactMandates);
}

export function buildProseRepairMessage(issues: ProseIssue[], isLong: boolean): string {
  const lines = issues.map(
    (issue, idx) =>
      `${idx + 1}. ${issue.chapterTitle ? `[${issue.chapterTitle}] ` : ''}Remove/rewrite ${JSON.stringify(issue.excerpt)} — ${issue.guidance}`,
  );
  return (
    `Some lines in your draft sound like system instructions, visual-card cues, or legal disclaimers instead of natural spoken storytelling:\n` +
    `${lines.join('\n')}\n` +
    `Rewrite ONLY those affected lines to sound like vivid, direct spoken narration using the same verified facts and word-count budget${isLong ? ' (keeping all chapter titles intact)' : ''}. Reply again with ONLY the valid JSON object.`
  );
}

export type BannedPhraseViolation = {
  kind: 'banned_opener' | 'banned_ending';
  phrase: string;
  excerpt: string;
  guidance: string;
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Deterministically checks whether spoken script text opens with a configured banned opener
 * or closes with a configured banned ending.
 */
export function findBannedPhraseViolations(
  scriptText: string,
  bannedOpeners?: string[],
  bannedEndings?: string[],
): BannedPhraseViolation[] {
  const violations: BannedPhraseViolation[] = [];
  const trimmed = scriptText.trim();
  if (!trimmed) return violations;

  const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed;
  for (const raw of bannedOpeners ?? []) {
    const phrase = raw.trim();
    if (!phrase) continue;
    const re = new RegExp(`^${escapeRegExp(phrase)}(?:\\b|[\\s,!?.:\u2014-])`, 'i');
    if (re.test(trimmed)) {
      violations.push({
        kind: 'banned_opener',
        phrase,
        excerpt: firstLine.slice(0, 140),
        guidance: `Remove banned opener ${JSON.stringify(phrase)} and open directly inside a concrete stake or physical contrast.`,
      });
    }
  }

  const normalizedEnd = trimmed.replace(/[.!?\u2026"'\u201d\u2019\s]+$/g, '');
  const lastLine = trimmed.split(/\r?\n/).filter((l) => l.trim()).at(-1)?.trim() ?? trimmed;
  for (const raw of bannedEndings ?? []) {
    const phrase = raw.trim();
    if (!phrase) continue;
    const re = new RegExp(`(?:^|[\\s.!?\u2014-])${escapeRegExp(phrase)}$`, 'i');
    if (re.test(normalizedEnd)) {
      violations.push({
        kind: 'banned_ending',
        phrase,
        excerpt: lastLine.slice(-140),
        guidance: `Remove banned ending ${JSON.stringify(phrase)} and tie the closing line back to the mechanism and opening stake.`,
      });
    }
  }

  return violations;
}
