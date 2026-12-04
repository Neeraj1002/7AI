import { describe, expect, it, vi } from 'vitest';
import type { LLMResponse, Purpose, RetryGuard } from '../llm';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { llmUsageContext } from '../run-pipeline/stage-failure';
import { buildLearningRecord } from './learning';
import { NO_EXTRA_CALLS } from './angle-step';
import { coldReaderUser, promiseMatchUser } from './prompts';
import { runScriptCheck } from './run-script-check';
import type { ColdReaderReply, PromiseMatchReply, StoredStoryTests } from './schemas';
import { buildStoryTestsView } from './view';

function fakeLlm(purpose: Purpose, costUsd = '0.015000'): LLMResponse {
  return {
    text: '{}',
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    usage: { inputTokens: 120, outputTokens: 60 },
    stopReason: 'stop',
    maxOutputTokens: 2000,
    costUsd,
    evidence: {
      purpose,
      model: 'claude-sonnet-5-5',
      attempt: 1,
      kind: 'first',
      limit: 2000,
      outputTokens: 60,
      reasoningTokens: null,
      percentUsed: 3,
      nearMiss: false,
      stopReason: 'stop',
      finishReason: 'end_turn',
      blocks: 'text:1',
      reasoning: 'off',
      durationMs: 42,
    },
  };
}

const cleanShortScript =
  'In 1981, an airline sold an unlimited first-class pass for a flat quarter million dollars. ' +
  'Two buyers flew so relentlessly that they cost the company over a million dollars every year. ' +
  'When auditors ran the fuel numbers in 2007, they pulled the plug on both accounts.';

function validReader(overrides: Partial<ColdReaderReply> = {}): ColdReaderReply {
  return {
    about: 'An airline unlimited pass backfired when two flyers used it constantly.',
    why_care: 'A real contract loophole turned a perk into a massive annual loss.',
    swipe_line: 'none',
    remembered: 'Two buyers flew enough to cost a million a year until an audit shut it down.',
    first_sentence_keeps_me: { keeps: 'yes', why: 'Concrete price and paradox right away.' },
    weakest_sentence: {
      quote: 'When auditors ran the fuel numbers in 2007, they pulled the plug on both accounts.',
      why: 'Slightly abrupt wrap-up.',
    },
    ...overrides,
  };
}

describe('Part B cold-reader runner (runScriptCheck)', () => {
  it('keeps the cold reader strictly blind: sends only script text, never brief, topic, channel, or promise', async () => {
    const seenRequests: Array<{ purpose: Purpose; system: string; user: string; retryGuard: RetryGuard }> = [];
    const metered: Purpose[] = [];

    const out = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: 'A busy commuter scrolling Shorts at lunch.',
      promiseUsed: {
        title: 'Secret Airline Pass Mistake',
        promise: 'How Margin & Motive uncovered the pass loophole',
      },
      deps: {
        meter: async (_llm, p) => { metered.push(p); },
        bookFailure: async () => {},
        call: async ({ purpose, system, user, retryGuard }) => {
          seenRequests.push({ purpose, system, user, retryGuard });
          if (purpose === 'story-cold-reader') {
            return { value: validReader(), llm: fakeLlm(purpose, '0.012000') } as never;
          }
          const match: PromiseMatchReply = {
            about: { match: 'yes', note: 'Captures the airline pass backfire.' },
            remembered: { match: 'yes', note: 'Recalls the two flyers and annual loss.' },
          };
          return { value: match, llm: fakeLlm(purpose, '0.008000') } as never;
        },
      },
    });

    expect(out.status).toBe('ran');
    expect(out.verdict).toBe('pass');
    expect(out.reasons).toEqual([]);
    expect(out.tags.partB).toBe('ran');
    expect(out.hookShape).toEqual({ firstSentenceWordCount: 15, kind: 'statement', hasFigure: true });
    expect(out.promiseMatch.ran).toBe(true);
    expect(out.promiseMatch.note).toContain('Captures the airline pass backfire.');
    expect(out.costUsd).toBeCloseTo(0.02, 6);
    expect(metered).toEqual(['story-cold-reader', 'story-promise-match']);

    expect(seenRequests).toHaveLength(2);
    const [coldReq, matchReq] = seenRequests;
    expect(coldReq.retryGuard).toBe(NO_EXTRA_CALLS);
    expect(coldReq.user).toBe(coldReaderUser(cleanShortScript));
    expect(coldReq.system).toContain('busy commuter');
    expect(coldReq.system + coldReq.user).not.toContain('Secret Airline Pass Mistake');
    expect(coldReq.system + coldReq.user).not.toContain('Margin & Motive');
    expect(coldReq.system + coldReq.user).not.toContain('uncovered the pass loophole');
    expect(matchReq.user).toBe(
      promiseMatchUser(
        { title: 'Secret Airline Pass Mistake', promise: 'How Margin & Motive uncovered the pass loophole' },
        validReader(),
      ),
    );
  });

  it('skips promise-match when Part A was skipped (promiseUsed: null) and still passes clean script', async () => {
    const call = vi.fn(async ({ purpose }: { purpose: Purpose }) => ({
      value: validReader(),
      llm: fakeLlm(purpose),
    }));

    const out = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: null,
      promiseUsed: null,
      deps: { meter: async () => {}, bookFailure: async () => {}, call: call as never },
    });

    expect(call).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('ran');
    expect(out.verdict).toBe('pass');
    expect(out.promiseMatch).toEqual({
      ran: false,
      note: 'Not compared: no angle was chosen',
      about: null,
      remembered: null,
    });
  });

  it.each([
    {
      name: 'cant_tell when why_care starts with "Can\'t tell"',
      reader: validReader({ why_care: "Can't tell why a viewer would watch this." }),
      match: null,
      expectedReasons: ['cant_tell'],
    },
    {
      name: 'first_sentence_no on robotic imperative opener',
      reader: validReader({
        first_sentence_keeps_me: { keeps: 'no', why: 'Reads like an outline instruction, not a spoken hook.' },
      }),
      match: null,
      expectedReasons: ['first_sentence_no'],
    },
    {
      name: 'swipe_early when Short swipe falls in first 2 sentences',
      reader: validReader({
        swipe_line: 'Two buyers flew so relentlessly that they cost the company over a million dollars every year.',
      }),
      match: null,
      expectedReasons: ['swipe_early'],
    },
    {
      name: 'promise_mismatch when chosen promise differs from what reader took away',
      reader: validReader(),
      match: {
        about: { match: 'no', note: 'Missed the bankruptcy angle.' },
        remembered: { match: 'yes', note: 'Remembered the core figure.' },
      } satisfies PromiseMatchReply,
      expectedReasons: ['promise_mismatch'],
    },
  ])('flags FAIL cleanly for $name', async ({ reader, match, expectedReasons }) => {
    const out = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: null,
      promiseUsed: match ? { title: 'Bankruptcy', promise: 'Why the carrier filed Chapter 11' } : null,
      deps: {
        meter: async () => {},
        bookFailure: async () => {},
        call: async ({ purpose }) => ({
          value: purpose === 'story-cold-reader' ? reader : match,
          llm: fakeLlm(purpose),
        }) as never,
      },
    });

    expect(out.status).toBe('ran');
    expect(out.verdict).toBe('fail');
    expect(out.reasons).toEqual(expectedReasons);
  });

  it('applies the 15% swipe-early boundary on long-form scripts and allows late swipes', async () => {
    const intro = 'Start with two figures from one company before any context exists yet. ';
    const filler = 'Auditors tracked every domestic leg across the fleet during peak quarters. '.repeat(8);
    const lateLine = 'The final ledger settled quietly behind closed doors.';
    const longScript = `${intro}${filler}${lateLine}`;

    const earlyOut = await runScriptCheck({
      scriptText: longScript,
      format: 'long',
      persona: null,
      promiseUsed: null,
      deps: {
        meter: async () => {},
        bookFailure: async () => {},
        call: async ({ purpose }) => ({
          value: validReader({ swipe_line: intro.trim() }),
          llm: fakeLlm(purpose),
        }) as never,
      },
    });
    expect(earlyOut.verdict).toBe('fail');
    expect(earlyOut.reasons).toEqual(['swipe_early']);
    expect(earlyOut.swipeAtPercent).toBe(0);

    const lateOut = await runScriptCheck({
      scriptText: longScript,
      format: 'long',
      persona: null,
      promiseUsed: null,
      deps: {
        meter: async () => {},
        bookFailure: async () => {},
        call: async ({ purpose }) => ({
          value: validReader({ swipe_line: lateLine }),
          llm: fakeLlm(purpose),
        }) as never,
      },
    });
    expect(lateOut.verdict).toBe('pass');
    expect(lateOut.swipeAtPercent).toBeGreaterThan(80);
  });

  it('records not_run when reader invents a swipe_line absent from script and avoids promise-match spend', async () => {
    const call = vi.fn(async ({ purpose }: { purpose: Purpose }) => ({
      value: validReader({ swipe_line: 'Completely hallucinated sentence never spoken.' }),
      llm: fakeLlm(purpose),
    }));

    const out = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: null,
      promiseUsed: { title: 'Angle', promise: 'Promise' },
      deps: { meter: async () => {}, bookFailure: async () => {}, call: call as never },
    });

    expect(call).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('not_run');
    expect(out.notRunReason).toBe('the reader quoted a line that is not in the script');
    expect(out.verdict).toBeNull();
    expect(out.tags.partB).toBe('not_run');
  });

  it('respects PART_B_CAP_USD before calls, handles provider errors gracefully, and builds view/learning records', async () => {
    // 1. Over cap before cold reader runs
    const capCall = vi.fn();
    const capped = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: null,
      promiseUsed: { title: 'T', promise: 'P' },
      priorSpentUsd: 0.149,
      deps: { meter: async () => {}, bookFailure: async () => {}, call: capCall as never },
    });
    expect(capCall).not.toHaveBeenCalled();
    expect(capped.status).toBe('not_run');
    expect(capped.notRunReason).toBe('the budget for this step was reached');

    // 2. Cold reader failure books failed call without throwing
    const bookFailure = vi.fn(async () => {});
    const readerErr = new NonTransientStageError(
      'story-cold-reader did not return valid JSON',
      undefined,
      llmUsageContext(fakeLlm('story-cold-reader', '0.000080')),
    );
    const failedReader = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: null,
      promiseUsed: null,
      deps: {
        meter: async () => {},
        bookFailure,
        call: async () => { throw readerErr; },
      },
    });
    expect(bookFailure).toHaveBeenCalledTimes(1);
    expect(failedReader.status).toBe('not_run');
    expect(failedReader.notRunReason).toBe('the reader returned an unreadable reply');
    expect(failedReader.costUsd).toBeCloseTo(0.00008, 6);

    // 3. Promise match failure never turns a passing cold read into a FAIL
    const matchOutage = await runScriptCheck({
      scriptText: cleanShortScript,
      format: 'short',
      persona: null,
      promiseUsed: { title: 'Angle', promise: 'Promise' },
      deps: {
        meter: async () => {},
        bookFailure,
        call: async ({ purpose }) => {
          if (purpose === 'story-cold-reader') return { value: validReader(), llm: fakeLlm(purpose) } as never;
          throw new Error('promise match invalid JSON');
        },
      },
    });
    expect(matchOutage.status).toBe('ran');
    expect(matchOutage.verdict).toBe('pass');
    expect(matchOutage.promiseMatch).toEqual({
      ran: false,
      note: 'Not compared: the check could not run',
      about: null,
      remembered: null,
    });

    // 4. Roundtrip through buildStoryTestsView + buildLearningRecord
    const intakePartA: StoredStoryTests = {
      version: 1,
      angleStep: {
        status: 'chosen',
        notRunReason: null,
        angles: [{ id: 'a1', title: 'Angle', promise: 'Promise', figureFlag: null }],
        readerRuns: [],
        mark: 'clear_winner',
        readerTopId: 'a1',
        chosenId: 'a1',
        choseReaderPick: true,
        chosenAt: '2026-12-03T10:00:00Z',
      },
      calls: [],
      costUsd: 0,
      tags: { storyTests: 'on', partA: 'used' },
    };
    const view = buildStoryTestsView({
      intakeOutput: { storyTests: intakePartA },
      runStatus: 'paused_gate1',
      runStage: 'gate1',
      scriptReviewOutput: { storyTest: matchOutage },
      currentScriptText: cleanShortScript,
    });
    expect(view?.scriptCheck?.verdict).toBe('pass');
    expect(view?.scriptCheck?.scriptChanged).toBe(false);
    expect(view?.scriptCheck?.promiseMatch.note).toBe('Not compared: the check could not run');

    const learning = buildLearningRecord({
      run: { id: 'r1', channelId: 'c1', tenantId: 't1' },
      intakeOutput: { storyTests: intakePartA },
      scriptReviewOutput: { storyTest: matchOutage },
      packaging: null,
    });
    expect(learning.scriptCheck?.verdict).toBe('pass');
    expect(learning.scriptCheck?.hookShape?.hasFigure).toBe(true);
  });
});
