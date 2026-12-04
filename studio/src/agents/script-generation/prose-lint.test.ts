import { describe, it, expect } from 'vitest';
import { lintScriptOutput } from './prose-lint';

describe('lintScriptOutput', () => {
  it('catches verbatim defects from 46ZO1S9H008 across chapters', () => {
    const issues = lintScriptOutput({
      scriptText: '',
      chapters: [
        {
          title: 'Two Numbers That Don’t Match',
          text: 'Start with two figures from one company. Nothing here is investment advice. This video does not argue that the match means anything on its own.',
        },
        {
          title: 'The Income Statement',
          text: 'Begin with the 2018 results. Put those on a simple stat chart and the relationship is plain.',
        },
        {
          title: 'How the Model Works',
          text: 'A split-compare visual makes the asymmetry clear. Trace what the mismatch implies, and note that this part is inference from the structure.',
        },
        {
          title: 'The Timeline',
          text: 'Lay the dates on a timeline card. Return to where we started.',
        },
        {
          title: 'Return to the Two Numbers',
          text: 'A supported change in conditions would alter the result.',
        },
      ],
    });

    const kinds = new Set(issues.map((i) => i.kind));
    expect(kinds).toContain('imperative_opener');
    expect(kinds).toContain('visual_jargon');
    expect(kinds).toContain('meta_disclaimer');
    expect(kinds).toContain('prompt_echo');
    expect(issues.map((i) => i.excerpt).join(' | ')).toContain('Start with two figures from one company.');
    expect(issues.map((i) => i.excerpt).join(' | ')).toContain('stat chart');
    expect(issues.map((i) => i.excerpt).join(' | ')).toContain('split-compare visual');
    expect(issues.map((i) => i.excerpt).join(' | ')).toContain('timeline card');
  });

  it('produces zero false positives on natural journalistic narration', () => {
    const issues = lintScriptOutput({
      scriptText: '',
      chapters: [
        {
          title: 'Two Numbers',
          text: 'In January 2019, investors priced The We Company at forty-seven billion dollars. Seven months later, its own SEC filing put future lease commitments at roughly that same forty-seven-billion-dollar mark.',
        },
        {
          title: 'The Ledger',
          text: 'For every dollar WeWork brought in during 2018, it lost more than a dollar. Long-term fixed leases stayed locked in even if flexible tenants walked out.',
        },
      ],
    });
    expect(issues).toEqual([]);
  });

  it('respects explicit creator mandates when quoted verbatim', () => {
    const issues = lintScriptOutput(
      {
        scriptText: 'Start with this fact from 1981: American sold unlimited passes.',
      },
      {
        firstSentence: 'Start with this fact from 1981: American sold unlimited passes.',
        exactHedges: [],
        requiredTerms: [],
      },
    );
    expect(issues).toEqual([]);
  });
});
