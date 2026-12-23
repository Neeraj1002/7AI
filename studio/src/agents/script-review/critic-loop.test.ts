import { describe, expect, it, vi } from 'vitest';
import type { LLMResponse, Purpose } from '../../llm';
import { buildUserMessage, type GenerateScriptParams, type ScriptGenerationResult } from '../script-generation';
import { findBannedPhraseViolations } from '../script-generation/prose-lint';
import {
  runDeterministicScriptAudit,
  runScriptCriticLoop,
  synthesizeCriticFixNotes,
} from './critic-loop';
import type { ScriptReviewResult } from './index';
import { reviewResultFromReply } from './review-result';
import type { StoredScriptCheck } from '../../story-tests/schemas';

function fakeLlm(_purpose: Purpose, costUsd = '0.010000'): LLMResponse {
  return {
    text: '{}',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    usage: { inputTokens: 300, outputTokens: 150 },
    stopReason: 'stop',
    maxOutputTokens: 16000,
    costUsd,
  };
}

function makeScriptResult(text: string, costUsd = '0.020000'): ScriptGenerationResult {
  const chapters = [
    { title: 'Chapter One', text },
    { title: 'Chapter Two', text: 'Engineers reinforced the sluice gates using documented concrete caissons.' },
    { title: 'Chapter Three', text: 'Measurements recorded a roughly 4-meter tide differential across the basin.' },
  ];
  return {
    output: {
      scriptText: chapters.map((c) => c.text).join('\n\n'),
      captions: '',
      hashtags: ['Engineering'],
      chapters,
    },
    llm: fakeLlm('script-generation', costUsd),
    calls: [fakeLlm('script-generation', costUsd)],
  };
}

function makeReview(
  attemptId: string,
  scriptText: string,
  findings: Array<{
    severity: 'attention' | 'optional';
    title: string;
    explanation: string;
    quote?: string;
    location?: string;
    briefDetail?: string;
    suggestedEdit?: string;
  }>,
  costUsd = '0.010000',
): ScriptReviewResult {
  return {
    output: reviewResultFromReply(attemptId, scriptText, { findings }, true),
    llm: fakeLlm('script-review', costUsd),
    calls: [fakeLlm('script-review', costUsd)],
  };
}

function makeColdReader(verdict: 'pass' | 'fail', costUsd = 0.005): StoredScriptCheck {
  return {
    version: 1,
    status: 'ran',
    notRunReason: null,
    scriptHash: 'a'.repeat(64),
    format: 'long',
    reader: {
      about: 'How engineers manage a 4-meter tidal barrier.',
      why_care: verdict === 'pass' ? 'A concrete mechanical puzzle.' : "Can't tell why it matters.",
      swipe_line: verdict === 'pass' ? 'none' : 'Welcome to this explainer.',
      remembered: 'The 4-meter differential drives turbine flow.',
      first_sentence_keeps_me: {
        keeps: verdict === 'pass' ? 'yes' : 'no',
        why: verdict === 'pass' ? 'Immediate physical stake.' : 'Generic opener.',
      },
      weakest_sentence: {
        quote: 'Measurements recorded a 4-meter tide differential across the basin.',
        why: 'Slightly dry phrasing.',
      },
    },
    swipeAtPercent: verdict === 'pass' ? null : 0,
    verdict,
    reasons: verdict === 'pass' ? [] : ['first_sentence_no'],
    promiseMatch: { ran: true, note: 'Matches.', about: { match: 'yes', note: 'Matches.' }, remembered: { match: 'yes', note: 'Matches.' } },
    promiseUsed: null,
    calls: [
      {
        purpose: 'story-cold-reader',
        model: 'claude-sonnet-5-5',
        inputTokens: 200,
        outputTokens: 80,
        costUsd,
        durationMs: 120,
      },
    ],
    costUsd,
    tags: { partB: 'ran' },
    hookShape: { firstSentenceWordCount: 10, kind: 'statement', hasFigure: true },
  };
}

const baseWriterParams: GenerateScriptParams = {
  topic: 'Tidal Sluice Mechanics',
  constraints: ['Use only brief facts'],
  briefText: 'Facts:\n- Tide differential reaches roughly 4 meters.\n- Engineers reinforced sluice gates with concrete caissons.',
  factPolicy: 'brief-only',
  bannedOpeners: ["In today's video", 'Imagine a world'],
  bannedEndings: ['Only time will tell', 'Thanks for watching'],
  targetSeconds: 180,
  videoKind: 'long',
};

describe('deterministic audit, banned phrases, and priorDraft prompt', () => {
  it('detects banned openers and endings deterministically', () => {
    const violations = findBannedPhraseViolations(
      "In today's video, we look at steel gates. Only time will tell.",
      baseWriterParams.bannedOpeners,
      baseWriterParams.bannedEndings,
    );
    expect(violations.map((v) => v.kind)).toEqual(['banned_opener', 'banned_ending']);
  });

  it('flags brief-only numeric violations, prose lint, and absolute candidates in deterministic audit', () => {
    const audit = runDeterministicScriptAudit({
      scriptOutput: {
        scriptText: 'Start with a stat chart. Every valve handles 999 tons across 4 meters.',
      },
      briefText: baseWriterParams.briefText,
      factPolicy: 'brief-only',
      bannedOpeners: baseWriterParams.bannedOpeners,
      bannedEndings: baseWriterParams.bannedEndings,
    });
    expect(audit.blockingIssues.some((b) => b.category === 'deterministic_prose')).toBe(true);
    expect(audit.blockingIssues.some((b) => b.category === 'deterministic_brief')).toBe(true);
    expect(audit.advisoryHints.some((h) => h.includes('Every'))).toBe(true);
  });

  it('injects <previous-draft-data> into buildUserMessage only when priorDraft is passed', () => {
    const withoutPrior = buildUserMessage(baseWriterParams);
    expect(withoutPrior).not.toContain('<previous-draft-data>');
    const withPrior = buildUserMessage({
      ...baseWriterParams,
      priorDraft: { scriptText: 'Draft text', chapters: [{ title: 'Ch1', text: 'Draft text' }] },
      fixNotes: 'Fix contradiction',
    });
    expect(withPrior).toContain('<previous-draft-data>');
    expect(withPrior).toContain('## Ch1');
    expect(withPrior).toContain('Fix contradiction');
  });
});

describe('runScriptCriticLoop (B2-2 bounded Writer <-> Critic loop)', () => {
  it('stops early on round 1 when deterministic audit, reviewScript, and cold reader all pass', async () => {
    const cleanText = 'A roughly 4 meter tide differential pushes against concrete sluice gates.';
    const genMock = vi.fn(async () => makeScriptResult(cleanText, '0.025000'));
    const revMock = vi.fn(async (p) => makeReview(p.generationAttemptId!, p.scriptText, [], '0.012000'));
    const coldMock = vi.fn(async () => makeColdReader('pass', 0.008));

    const res = await runScriptCriticLoop({
      writerParams: baseWriterParams,
      nicheDescription: 'Infrastructure explainer',
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });

    expect(res.passed).toBe(true);
    expect(res.stopReason).toBe('passed');
    expect(res.iterationsCompleted).toBe(1);
    expect(genMock).toHaveBeenCalledTimes(1);
    expect(revMock).toHaveBeenCalledTimes(1);
    expect(coldMock).toHaveBeenCalledTimes(1);
    expect(res.scriptCostUsd).toBeCloseTo(0.025, 6);
    expect(res.reviewCostUsd).toBeCloseTo(0.012, 6);
    expect(res.coldReaderCostUsd).toBeCloseTo(0.008, 6);
    expect(res.totalCostUsd).toBeCloseTo(0.045, 6);
  });

  it('converges on round 2 after passing prioritized fixNotes + priorDraft to the Writer', async () => {
    const draft1 = 'Every sluice gate stays put forever while roughly 4 meters of tide presses against it.';
    const draft2 = 'Roughly 4 meters of tide differential presses against reinforced concrete sluice gates.';

    const genMock = vi
      .fn()
      .mockResolvedValueOnce(makeScriptResult(draft1, '0.020000'))
      .mockResolvedValueOnce(makeScriptResult(draft2, '0.022000'));

    const revMock = vi
      .fn()
      .mockImplementationOnce(async (p) =>
        makeReview(
          p.generationAttemptId!,
          p.scriptText,
          [
            {
              severity: 'attention',
              title: 'Unsupported sweeping absolute',
              explanation: 'Brief does not state every gate stays put forever.',
              quote: 'Every sluice gate stays put forever',
              location: 'Chapter One',
              suggestedEdit: 'Remove "Every" and "stays put forever".',
            },
          ],
          '0.010000',
        ),
      )
      .mockImplementationOnce(async (p) => makeReview(p.generationAttemptId!, p.scriptText, [], '0.011000'));

    const coldMock = vi
      .fn()
      .mockResolvedValueOnce(makeColdReader('fail', 0.006))
      .mockResolvedValueOnce(makeColdReader('pass', 0.006));

    const res = await runScriptCriticLoop({
      writerParams: baseWriterParams,
      nicheDescription: 'Infrastructure explainer',
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });

    expect(res.passed).toBe(true);
    expect(res.stopReason).toBe('passed');
    expect(res.iterationsCompleted).toBe(2);
    expect(genMock).toHaveBeenCalledTimes(2);
    const secondCallParams = genMock.mock.calls[1][0];
    expect(secondCallParams.priorDraft?.scriptText).toContain(draft1);
    expect(secondCallParams.fixNotes).toContain('Unsupported sweeping absolute');
    expect(secondCallParams.fixNotes).toContain('Weak opening hook');
    expect(res.rounds[1].resolvedFromPreviousRound).toEqual(
      expect.arrayContaining(['Unsupported sweeping absolute', 'Weak opening hook (first sentence fails to hook)']),
    );
    expect(res.totalCostUsd).toBeCloseTo(0.075, 6);
  });

  it('stops cleanly at hard cap maxIterations = 3 when blocking defects persist', async () => {
    const stubbornDraft = 'Every gate holds back roughly 4 meters of tide forever.';
    const genMock = vi.fn(async () => makeScriptResult(stubbornDraft, '0.015000'));
    const revMock = vi.fn(async (p) =>
      makeReview(
        p.generationAttemptId!,
        p.scriptText,
        [
          {
            severity: 'attention',
            title: 'Unsupported absolute persists',
            explanation: 'Still asserts forever.',
            quote: 'Every gate holds back',
          },
        ],
        '0.008000',
      ),
    );
    const coldMock = vi.fn(async () => makeColdReader('pass', 0.004));

    const res = await runScriptCriticLoop({
      writerParams: baseWriterParams,
      nicheDescription: 'Infrastructure explainer',
      maxIterations: 3,
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });

    expect(res.passed).toBe(false);
    expect(res.stopReason).toBe('max_iterations');
    expect(res.iterationsCompleted).toBe(3);
    expect(genMock).toHaveBeenCalledTimes(3);
    expect(revMock).toHaveBeenCalledTimes(3);
  });

  it('aborts cleanly before round 2 rewrite when maxTotalUsd or retryGuard is reached', async () => {
    const draft1 = 'Roughly 4 meters of tide differential shifts across the sluice basin.';
    const genMock = vi.fn(async () => makeScriptResult(draft1, '0.030000'));
    const revMock = vi.fn(async (p) =>
      makeReview(
        p.generationAttemptId!,
        p.scriptText,
        [{ severity: 'attention', title: 'Minor claim issue', explanation: 'Needs tightening.' }],
        '0.020000',
      ),
    );
    const coldMock = vi.fn(async () => makeColdReader('pass', 0.01));

    // Case A: maxTotalUsd cap blocks round 2 rewrite
    const capRes = await runScriptCriticLoop({
      writerParams: baseWriterParams,
      nicheDescription: 'Infrastructure explainer',
      priorSpentUsd: 0.04,
      maxTotalUsd: 0.11,
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });
    expect(capRes.passed).toBe(false);
    expect(capRes.stopReason).toBe('budget_guard');
    expect(capRes.guardReason).toContain('Spend cap reached');
    expect(capRes.iterationsCompleted).toBe(1);
    expect(genMock).toHaveBeenCalledTimes(1);

    // Case B: retryGuard blocks round 2 rewrite
    const retryGuard = vi.fn(async ({ unbookedCostUsd }: { unbookedCostUsd: number }) =>
      unbookedCostUsd > 0 ? 'Operator spend guard triggered' : null,
    );
    const guardRes = await runScriptCriticLoop({
      writerParams: { ...baseWriterParams, retryGuard },
      nicheDescription: 'Infrastructure explainer',
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });
    expect(guardRes.passed).toBe(false);
    expect(guardRes.stopReason).toBe('budget_guard');
    expect(guardRes.guardReason).toBe('Operator spend guard triggered');
    expect(guardRes.iterationsCompleted).toBe(1);
  });

  it('prioritizes deterministic brief and review blockers ahead of advisory notes in synthesizeCriticFixNotes', () => {
    const notes = synthesizeCriticFixNotes({
      blockingIssues: [
        { key: '3', category: 'cold_reader', title: 'Hook weak', detail: 'Too slow.' },
        { key: '1', category: 'deterministic_brief', title: 'Unmatched number', detail: 'SR-1 error.' },
        { key: '2', category: 'review_attention', title: 'Contradiction', detail: 'Ch1 vs Ch3.' },
      ],
      advisoryFindings: ['Optional polish'],
      lengthOutOfRange: true,
    });
    const idxBrief = notes.indexOf('[deterministic_brief]');
    const idxRev = notes.indexOf('[review_attention]');
    const idxCold = notes.indexOf('[cold_reader]');
    expect(idxBrief).toBeLessThan(idxRev);
    expect(idxRev).toBeLessThan(idxCold);
    expect(notes).toContain('Advisory length note');
    expect(notes).toContain('Advisory polish: Optional polish');
  });

  it('defaults to maxIterations = 2, passes full-script swipeScope, and grounds model findings', async () => {
    const draft = 'So what changed next? Roughly 4 meters of tide presses against the concrete gate.';
    const genMock = vi.fn(async () => makeScriptResult(draft, '0.010000'));
    const revMock = vi.fn(async (p) =>
      makeReview(
        p.generationAttemptId!,
        p.scriptText,
        [
          {
            severity: 'attention',
            title: 'SR-9: "So what changed next?" is not in the brief.',
            explanation: 'Delete this sentence.',
          },
        ],
        '0.005000',
      ),
    );
    const coldMock = vi.fn(async (p) => {
      expect(p.swipeScope).toBe('full-script');
      return makeColdReader('pass', 0.003);
    });

    const res = await runScriptCriticLoop({
      writerParams: {
        ...baseWriterParams,
        briefText:
          'Roughly 4 meters of tide presses against the concrete gate. Harmless rhetorical transitions are allowed: "So what changed next?".',
      },
      nicheDescription: 'Infrastructure explainer',
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });

    expect(res.maxIterations).toBe(2);
    expect(res.passed).toBe(true);
    expect(res.rounds[0]?.advisoryFindings.some((a) => a.includes('Reviewer correction'))).toBe(true);
  });

  it('treats late-script cold-reader swipe (>= 65% in) as advisory polish when hook and promise pass', async () => {
    const ch1 = 'Roughly 4 meters of tide presses against the concrete sluice gate.';
    const ch2 = 'Engineers reinforced the sluice gates using documented concrete caissons.';
    const ch3 = 'Monitoring stations measure subtle basin flow changes across the outer wall.';
    const lateColdReader: StoredScriptCheck = {
      ...makeColdReader('fail', 0.005),
      reasons: ['swipe_early'],
      swipeAtPercent: 79,
      reader: {
        ...makeColdReader('pass').reader!,
        swipe_line: ch3,
      },
    };

    const genMock = vi.fn(async () => ({
      output: {
        scriptText: [ch1, ch2, ch3].join('\n\n'),
        captions: '',
        hashtags: ['Engineering'],
        chapters: [
          { title: 'Tidal Force', text: ch1 },
          { title: 'Reinforcement', text: ch2 },
          { title: 'Monitoring', text: ch3 },
        ],
      },
      llm: fakeLlm('script-generation', '0.015000'),
      calls: [fakeLlm('script-generation', '0.015000')],
    }));
    const revMock = vi.fn(async (p) => makeReview(p.generationAttemptId!, p.scriptText, [], '0.008000'));
    const coldMock = vi.fn(async () => lateColdReader);

    const res = await runScriptCriticLoop({
      writerParams: baseWriterParams,
      nicheDescription: 'Infrastructure explainer',
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });

    expect(res.passed).toBe(true);
    expect(res.rounds[0]?.advisoryFindings.some((a) => a.includes('Late-script pacing note (79% in, Chapter 3: Monitoring)'))).toBe(true);
  });

  it('omits priorDraft and adds anti-echo instruction if Writer echoes identical scriptHash', async () => {
    const badDraft = 'Every sluice gate stays put forever while roughly 4 meters of tide presses against it.';
    const fixedDraft = 'Roughly 4 meters of tide differential presses against reinforced concrete sluice gates.';

    const genMock = vi
      .fn()
      .mockResolvedValueOnce(makeScriptResult(badDraft, '0.015000'))
      .mockResolvedValueOnce(makeScriptResult(badDraft, '0.015000')) // identical echo on round 2
      .mockResolvedValueOnce(makeScriptResult(fixedDraft, '0.016000')); // round 3 drops priorDraft

    const revMock = vi
      .fn()
      .mockImplementation(async (p) =>
        p.scriptText.includes('Every')
          ? makeReview(
              p.generationAttemptId!,
              p.scriptText,
              [
                {
                  severity: 'attention',
                  title: 'Unsupported absolute',
                  explanation: 'Remove Every and forever.',
                  quote: 'Every sluice gate stays put forever',
                },
              ],
              '0.008000',
            )
          : makeReview(p.generationAttemptId!, p.scriptText, [], '0.008000'),
      );
    const coldMock = vi.fn(async () => makeColdReader('pass', 0.004));

    const res = await runScriptCriticLoop({
      writerParams: baseWriterParams,
      nicheDescription: 'Infrastructure explainer',
      maxIterations: 3,
      deps: { generateScript: genMock, reviewScript: revMock, runScriptCheck: coldMock },
    });

    expect(res.passed).toBe(true);
    expect(genMock).toHaveBeenCalledTimes(3);
    expect(genMock.mock.calls[2][0].priorDraft).toBeUndefined();
    expect(genMock.mock.calls[2][0].fixNotes).toContain('CRITICAL: Your previous revision returned the prior draft unchanged');
  });

  it('grounds numbers appearing in approved-excerpt evidence sources under brief-only policy', () => {
    const briefText = 'Topic: Flood defenses. The storm killed 1,836 people in the Netherlands.';
    const scriptOutput = {
      scriptText: 'The storm killed 1,836 people in the Netherlands, while 2,551 died across the region.',
    };
    const withoutEvidence = runDeterministicScriptAudit({
      scriptOutput,
      briefText,
      factPolicy: 'brief-only',
    });
    expect(withoutEvidence.blockingIssues.some((b) => b.detail.includes('2,551'))).toBe(true);

    const withEvidence = runDeterministicScriptAudit({
      scriptOutput,
      briefText,
      factPolicy: 'brief-only',
      evidence: {
        version: 1,
        briefText,
        factPolicy: 'brief-only',
        hash: 'a'.repeat(64),
        sources: [
          {
            id: 'source-1',
            citation: 'https://source.example/flood',
            status: 'approved-excerpt',
            excerpt: 'Total deaths across all affected countries reached 2,551.',
            excerptHash: 'b'.repeat(64),
          },
        ],
      },
    });
    expect(withEvidence.blockingIssues).toEqual([]);
  });
});
