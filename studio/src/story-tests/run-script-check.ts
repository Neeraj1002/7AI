import type { LLMResponse, Purpose } from '../llm';
import { callJson } from '../packaging/generate';
import { failureUsageEvents } from '../run-pipeline/stage-failure';
import {
  ANGLE_CAP_REASON,
  NO_EXTRA_CALLS,
  describeReaderFailure,
  worstCaseCostUsd,
  type AngleStepDeps,
} from './angle-step';
import { PART_B_CAP_USD } from './constants';
import { hookShape } from './learning';
import {
  coldReaderSystem,
  coldReaderUser,
  promiseMatchSystem,
  promiseMatchUser,
  type VideoFormat,
} from './prompts';
import {
  ColdReaderReplySchema,
  PromiseMatchReplySchema,
  type ColdReaderReply,
  type PromiseMatchReply,
  type StoredCall,
  type StoredScriptCheck,
} from './schemas';
import { decideVerdict, locateSwipe, scriptHash, type SwipeScope } from './script-check';

export type ScriptCheckDeps = Pick<AngleStepDeps, 'meter' | 'bookFailure' | 'capUsd' | 'call'>;

function summarizePromiseMatch(match: PromiseMatchReply): string {
  const parts = [match.about.note.trim(), match.remembered.note.trim()].filter(Boolean);
  if (parts.length > 0) return parts.join(' ');
  return match.about.match === 'yes' && match.remembered.match === 'yes'
    ? 'Matches the chosen angle promise.'
    : 'Does not match the chosen angle promise.';
}

export function notRunScriptCheck(params: {
  scriptText: string;
  format: VideoFormat;
  promiseUsed: { title: string; promise: string } | null;
  reason: string;
  calls?: StoredCall[];
  costUsd?: number;
}): StoredScriptCheck {
  return {
    version: 1,
    status: 'not_run',
    notRunReason: params.reason,
    scriptHash: scriptHash(params.scriptText),
    format: params.format,
    reader: null,
    swipeAtPercent: null,
    verdict: null,
    reasons: [],
    promiseMatch: {
      ran: false,
      note: params.promiseUsed ? 'Not compared: the check could not run' : 'Not compared: no angle was chosen',
      about: null,
      remembered: null,
    },
    promiseUsed: params.promiseUsed,
    calls: params.calls ?? [],
    costUsd: params.costUsd ?? 0,
    tags: { partB: 'not_run' },
    hookShape: hookShape(params.scriptText),
  };
}

/**
 * Sprint 6 Task 3 / Sprint 8 Task 8.4 (Part B): blind cold-reader on the finished script.
 * Makes at most two calls (`story-cold-reader` and optional `story-promise-match`), enforces
 * `PART_B_CAP_USD` before each call, meters usage, and never throws.
 */
export async function runScriptCheck(params: {
  scriptText: string;
  format: VideoFormat;
  persona: string | null;
  promiseUsed: { title: string; promise: string } | null;
  priorSpentUsd?: number;
  swipeScope?: SwipeScope;
  deps: ScriptCheckDeps;
}): Promise<StoredScriptCheck> {
  const { deps } = params;
  const cap = deps.capUsd ?? PART_B_CAP_USD;
  const call: NonNullable<ScriptCheckDeps['call']> = deps.call ?? ((p) => callJson(p));
  const calls: StoredCall[] = [];
  let spent = 0;

  const countFailure = (error: unknown) => {
    for (const row of failureUsageEvents(error)) spent += Number(row.costUsd) || 0;
  };

  const record = (llm: LLMResponse, purpose: StoredCall['purpose']) => {
    const cost = Number(llm.costUsd) + (llm.priorAttempts ?? []).reduce((sum, a) => sum + Number(a.costUsd), 0);
    spent += cost;
    calls.push({
      purpose,
      model: llm.model,
      inputTokens: llm.usage.inputTokens,
      outputTokens: llm.usage.outputTokens,
      costUsd: cost,
      durationMs: llm.evidence?.durationMs ?? null,
    });
  };

  const prior = params.priorSpentUsd ?? 0;
  const withinCap = (purpose: Purpose, system: string, user: string) =>
    prior + spent + worstCaseCostUsd(purpose, system, user) <= cap;

  const failNotRun = (reason: string) =>
    notRunScriptCheck({
      scriptText: params.scriptText,
      format: params.format,
      promiseUsed: params.promiseUsed,
      reason,
      calls,
      costUsd: spent,
    });

  const readerSystem = coldReaderSystem(params.persona, params.format);
  const readerUser = coldReaderUser(params.scriptText);
  if (!withinCap('story-cold-reader', readerSystem, readerUser)) {
    return failNotRun(ANGLE_CAP_REASON);
  }

  let reader: ColdReaderReply;
  try {
    const out = await call({
      purpose: 'story-cold-reader',
      system: readerSystem,
      user: readerUser,
      schema: ColdReaderReplySchema,
      retryGuard: NO_EXTRA_CALLS,
    });
    await deps.meter(out.llm, 'story-cold-reader');
    record(out.llm, 'story-cold-reader');
    reader = out.value;
  } catch (error) {
    countFailure(error);
    await deps.bookFailure(error, 'story-cold-reader').catch(() => undefined);
    return failNotRun(describeReaderFailure(error));
  }

  const swipe = locateSwipe(params.scriptText, reader.swipe_line, params.format, params.swipeScope);
  if (swipe.kind === 'not_found') {
    return failNotRun('the reader quoted a line that is not in the script');
  }

  let matchReply: PromiseMatchReply | null = null;
  let promiseMatch: StoredScriptCheck['promiseMatch'] = {
    ran: false,
    note: 'Not compared: no angle was chosen',
    about: null,
    remembered: null,
  };

  if (params.promiseUsed) {
    const matchSys = promiseMatchSystem();
    const matchUsr = promiseMatchUser(params.promiseUsed, reader);
    if (!withinCap('story-promise-match', matchSys, matchUsr)) {
      promiseMatch = {
        ran: false,
        note: 'Not compared: the budget for this step was reached',
        about: null,
        remembered: null,
      };
    } else {
      try {
        const out = await call({
          purpose: 'story-promise-match',
          system: matchSys,
          user: matchUsr,
          schema: PromiseMatchReplySchema,
          retryGuard: NO_EXTRA_CALLS,
        });
        await deps.meter(out.llm, 'story-promise-match');
        record(out.llm, 'story-promise-match');
        matchReply = out.value;
        promiseMatch = {
          ran: true,
          note: summarizePromiseMatch(matchReply),
          about: matchReply.about,
          remembered: matchReply.remembered,
        };
      } catch (error) {
        countFailure(error);
        await deps.bookFailure(error, 'story-promise-match').catch(() => undefined);
        promiseMatch = {
          ran: false,
          note: 'Not compared: the check could not run',
          about: null,
          remembered: null,
        };
      }
    }
  }

  const verdict = decideVerdict({
    scriptText: params.scriptText,
    format: params.format,
    reader,
    match: matchReply,
    swipeScope: params.swipeScope,
  });
  if (!verdict.ok) return failNotRun(verdict.reason);

  return {
    version: 1,
    status: 'ran',
    notRunReason: null,
    scriptHash: scriptHash(params.scriptText),
    format: params.format,
    reader,
    swipeAtPercent: verdict.swipe.kind === 'found' ? verdict.swipe.percent : null,
    verdict: verdict.verdict,
    reasons: verdict.reasons,
    promiseMatch,
    promiseUsed: params.promiseUsed,
    calls,
    costUsd: spent,
    tags: { partB: 'ran' },
    hookShape: hookShape(params.scriptText),
  };
}
