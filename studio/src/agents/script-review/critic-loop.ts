import type { EvidencePacket } from '../../content-evidence/packet';
import { createHash } from 'node:crypto';
import type { LLMResponse, Purpose, RetryGuard } from '../../llm';
import { PART_B_CAP_USD } from '../../story-tests/constants';
import { runScriptCheck, type ScriptCheckDeps } from '../../story-tests/run-script-check';
import { findNormalizedLine, LATE_SWIPE_POLISH_PERCENT } from '../../story-tests/script-check';
import type { StoredCall, StoredScriptCheck } from '../../story-tests/schemas';
import {
  generateScript,
  type GenerateScriptParams,
  type ScriptGenerationOutput,
  type ScriptGenerationResult,
} from '../script-generation';
import { countWords, type ScriptChapter } from '../script-generation/long-form';
import {
  findBannedPhraseViolations,
  lintScriptOutput,
  type BannedPhraseViolation,
  type ProseIssue,
} from '../script-generation/prose-lint';
import { checkBrief, type BriefChecks } from './brief-checks';
import { groundReviewFindings } from './grounded-findings';
import { reviewScript, type ReviewScriptParams, type ScriptReviewResult } from './index';
import { sentenceSpans } from './numbers';
import type { ReviewFinding, ReviewResult } from './review-result';

export const MAX_SCRIPT_CRITIC_LOOPS = 2;
export const DEFAULT_CRITIC_MAX_ITERATIONS = MAX_SCRIPT_CRITIC_LOOPS;

export type CriticIssueCategory =
  | 'deterministic_brief'
  | 'deterministic_prose'
  | 'deterministic_banned'
  | 'review_attention'
  | 'review_unavailable'
  | 'cold_reader';

export type CriticBlockingIssue = {
  key: string;
  category: CriticIssueCategory;
  title: string;
  detail: string;
  quote?: string;
  location?: string;
  suggestedEdit?: string;
};

export type DeterministicScriptAudit = {
  proseIssues: ProseIssue[];
  bannedViolations: BannedPhraseViolation[];
  briefChecks: BriefChecks | null;
  blockingIssues: CriticBlockingIssue[];
  advisoryHints: string[];
};

export type CriticLoopRound = {
  round: number;
  scriptHash: string;
  wordCount: number;
  deterministicBlockingCount: number;
  reviewOutcome: ReviewResult['outcome'] | 'not_run';
  attentionFindingsCount: number;
  optionalFindingsCount: number;
  coldReaderStatus: StoredScriptCheck['status'] | 'skipped';
  coldReaderVerdict: StoredScriptCheck['verdict'] | null;
  coldReaderReasons: StoredScriptCheck['reasons'];
  blockingIssues: CriticBlockingIssue[];
  resolvedFromPreviousRound: string[];
  advisoryFindings: string[];
  fixNotesSent: string | null;
  scriptCostUsd: number;
  reviewCostUsd: number;
  coldReaderCostUsd: number;
  roundCostUsd: number;
};

export type CriticLoopStopReason = 'passed' | 'max_iterations' | 'budget_guard';

export type CriticLoopDeps = {
  generateScript?: (params: GenerateScriptParams) => Promise<ScriptGenerationResult>;
  reviewScript?: (params: ReviewScriptParams) => Promise<ScriptReviewResult>;
  runScriptCheck?: (params: Parameters<typeof runScriptCheck>[0]) => Promise<StoredScriptCheck>;
  scriptCheckCall?: ScriptCheckDeps['call'];
};

export type RunScriptCriticLoopParams = {
  writerParams: GenerateScriptParams;
  nicheDescription: string;
  readerPersona?: string | null;
  promiseUsed?: { title: string; promise: string } | null;
  maxIterations?: number;
  maxTotalUsd?: number;
  priorSpentUsd?: number;
  runColdReader?: boolean;
  initialScript?: ScriptGenerationResult;
  deps?: CriticLoopDeps;
};

export type ScriptCriticLoopResult = {
  passed: boolean;
  stopReason: CriticLoopStopReason;
  guardReason?: string;
  iterationsCompleted: number;
  maxIterations: number;
  finalScript: ScriptGenerationOutput;
  finalReview: ReviewResult | null;
  finalColdReader: StoredScriptCheck | null;
  rounds: CriticLoopRound[];
  scriptCalls: LLMResponse[];
  reviewCalls: LLMResponse[];
  coldReaderCalls: StoredCall[];
  scriptCostUsd: number;
  reviewCostUsd: number;
  coldReaderCostUsd: number;
  totalCostUsd: number;
};

function roundUsd(value: number): number {
  return Number(value.toFixed(6));
}

function sumLlmCosts(calls: LLMResponse[]): number {
  return calls.reduce((sum, llm) => {
    const prior = (llm.priorAttempts ?? []).reduce((pSum, a) => pSum + Number(a.costUsd || 0), 0);
    return sum + Number(llm.costUsd || 0) + prior;
  }, 0);
}

function findSentenceContaining(text: string, term: string): string | undefined {
  const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const match = sentenceSpans(text).find((span) => re.test(span.text));
  return match?.text.trim();
}

function normalizeIssueKey(category: CriticIssueCategory, title: string, quote?: string): string {
  const norm = `${category}:${title.trim().toLowerCase()}:${(quote ?? '').trim().toLowerCase().slice(0, 60)}`;
  return norm.replace(/\s+/g, ' ');
}

/**
 * Combines prose linting, banned opener/ending detection, and `brief-checks` / `numbers`
 * grounding into structured blocking issues and candidate hints for the LLM Critic.
 */
export function runDeterministicScriptAudit(params: {
  scriptOutput: Pick<ScriptGenerationOutput, 'scriptText' | 'chapters'>;
  briefText?: string;
  evidence?: EvidencePacket;
  factPolicy: 'brief-only' | 'brief-plus-common';
  bannedOpeners?: string[];
  bannedEndings?: string[];
  exactMandates?: GenerateScriptParams['exactMandates'];
}): DeterministicScriptAudit {
  const proseIssues = lintScriptOutput(params.scriptOutput, params.exactMandates);
  const bannedViolations = findBannedPhraseViolations(
    params.scriptOutput.scriptText,
    params.bannedOpeners,
    params.bannedEndings,
  );
  const approvedExcerpts = (params.evidence?.sources ?? [])
    .filter((s) => s.status === 'approved-excerpt' && s.excerpt)
    .map((s) => s.excerpt!);
  const groundingSourceText =
    params.briefText && approvedExcerpts.length > 0
      ? `${params.briefText}\n\n${approvedExcerpts.join('\n\n')}`
      : params.briefText;
  const briefChecks = groundingSourceText
    ? checkBrief(groundingSourceText, params.scriptOutput.scriptText)
    : null;

  const blockingIssues: CriticBlockingIssue[] = [];
  const advisoryHints: string[] = [];

  for (const exact of briefChecks?.exactViolations ?? []) {
    blockingIssues.push({
      key: normalizeIssueKey('deterministic_brief', exact),
      category: 'deterministic_brief',
      title: 'Exact brief mandate violated',
      detail: exact,
    });
  }

  if (params.factPolicy === 'brief-only') {
    for (const numErr of briefChecks?.numericViolations ?? []) {
      blockingIssues.push({
        key: normalizeIssueKey('deterministic_brief', numErr),
        category: 'deterministic_brief',
        title: 'Brief-only numeric or hedge violation',
        detail: numErr,
      });
    }
  }

  for (const prose of proseIssues) {
    blockingIssues.push({
      key: normalizeIssueKey('deterministic_prose', prose.kind, prose.excerpt),
      category: 'deterministic_prose',
      title: `Spoken prose lint (${prose.kind})`,
      detail: prose.guidance,
      quote: prose.excerpt,
      ...(prose.chapterTitle && { location: prose.chapterTitle }),
    });
  }

  for (const banned of bannedViolations) {
    blockingIssues.push({
      key: normalizeIssueKey('deterministic_banned', banned.phrase),
      category: 'deterministic_banned',
      title: banned.kind === 'banned_opener' ? 'Banned opener used' : 'Banned ending used',
      detail: banned.guidance,
      quote: banned.excerpt,
    });
  }

  for (const hint of briefChecks?.hints ?? []) {
    if (hint.kind === 'absolute') {
      const sentence = findSentenceContaining(params.scriptOutput.scriptText, hint.text);
      advisoryHints.push(
        `Unsupported absolute candidate "${hint.text}"${sentence ? ` in ${JSON.stringify(sentence)}` : ''} — verify whether the brief supports this universal quantifier.`,
      );
    } else if (hint.kind === 'hedge') {
      advisoryHints.push(
        `Possible dropped hedge in ${JSON.stringify(hint.text)}${hint.evidence ? ` (brief sentence: ${JSON.stringify(hint.evidence)})` : ''}.`,
      );
    } else if (hint.kind === 'required-term') {
      advisoryHints.push(hint.text);
    }
  }

  return {
    proseIssues,
    bannedViolations,
    briefChecks,
    blockingIssues,
    advisoryHints: advisoryHints.slice(0, 12),
  };
}

function findChapterForQuote(
  chapters: ScriptChapter[] | undefined,
  quote: string | undefined,
): string | undefined {
  if (!chapters?.length || !quote?.trim()) return undefined;
  for (let i = 0; i < chapters.length; i += 1) {
    if (findNormalizedLine(chapters[i].text, quote) >= 0) {
      return `Chapter ${i + 1}: ${chapters[i].title}`;
    }
  }
  return undefined;
}

function collectBlockingIssues(params: {
  audit: DeterministicScriptAudit;
  review: ReviewResult | null;
  coldReader: StoredScriptCheck | null;
  chapters?: ScriptChapter[];
}): { blocking: CriticBlockingIssue[]; advisory: string[] } {
  const blocking: CriticBlockingIssue[] = [...params.audit.blockingIssues];
  const advisory: string[] = [];

  if (params.review) {
    if (params.review.outcome === 'unavailable') {
      blocking.push({
        key: normalizeIssueKey('review_unavailable', 'unavailable'),
        category: 'review_unavailable',
        title: 'Fact & narrative review unavailable',
        detail: 'The reviewer reply could not be verified against exact script quotes; verify factual grounding and consistency cleanly.',
      });
    } else {
      for (const finding of params.review.findings) {
        if (finding.severity === 'attention') {
          blocking.push({
            key: normalizeIssueKey('review_attention', finding.title, finding.quote),
            category: 'review_attention',
            title: finding.title,
            detail: `${finding.explanation}${finding.briefDetail ? ` (${finding.briefDetail})` : ''}`,
            ...(finding.quote && { quote: finding.quote }),
            ...(finding.location && { location: finding.location }),
            ...(finding.suggestedEdit && { suggestedEdit: finding.suggestedEdit }),
          });
        } else {
          advisory.push(
            `${finding.title}${finding.location ? ` [${finding.location}]` : ''}: ${finding.explanation}`,
          );
        }
      }
    }
    if (
      params.review.promise?.status === 'abandoned' &&
      !blocking.some((b) => b.category === 'review_attention')
    ) {
      blocking.push({
        key: normalizeIssueKey('review_attention', 'abandoned_promise'),
        category: 'review_attention',
        title: 'Central promise abandoned',
        detail: params.review.promise.explanation,
      });
    }
  }

  if (params.coldReader?.status === 'ran' && params.coldReader.verdict === 'fail') {
    const reader = params.coldReader.reader;
    for (const reason of params.coldReader.reasons) {
      if (reason === 'first_sentence_no') {
        blocking.push({
          key: normalizeIssueKey('cold_reader', reason),
          category: 'cold_reader',
          title: 'Weak opening hook (first sentence fails to hook)',
          detail: reader?.first_sentence_keeps_me.why ?? 'First sentence did not create an immediate stake.',
          suggestedEdit: 'Open directly inside a concrete real-world stake, paradox, or scale contrast grounded in the brief.',
        });
      } else if (reason === 'swipe_early') {
        const pct = params.coldReader.swipeAtPercent ?? 0;
        const chapterLoc = findChapterForQuote(params.chapters, reader?.swipe_line);
        const isLatePolishOnly =
          pct >= LATE_SWIPE_POLISH_PERCENT &&
          reader?.first_sentence_keeps_me.keeps === 'yes' &&
          !params.coldReader.reasons.includes('cant_tell') &&
          !params.coldReader.reasons.includes('promise_mismatch');
        if (isLatePolishOnly) {
          advisory.push(
            `Late-script pacing note (${pct}% in${chapterLoc ? `, ${chapterLoc}` : ''}): Cold reader flagged ${JSON.stringify(reader?.swipe_line ?? '')} — tighten transitions here if revising.`,
          );
        } else {
          const isTrueEarly = pct < 20;
          blocking.push({
            key: normalizeIssueKey('cold_reader', reason),
            category: 'cold_reader',
            title: isTrueEarly
              ? `Early retention drop (${pct}% in)`
              : `Mid-script retention drop (${pct}% in)`,
            detail: `Cold reader swiped away at ${JSON.stringify(reader?.swipe_line ?? '')}.`,
            ...(reader?.swipe_line && { quote: reader.swipe_line }),
            ...(chapterLoc && { location: chapterLoc }),
            suggestedEdit: isTrueEarly
              ? 'Tighten the opening hook and replace slow setup with concrete physical consequence.'
              : `Tighten causal momentum${chapterLoc ? ` in ${chapterLoc}` : ''} around the quoted line and connect it directly to the physical mechanism.`,
          });
        }
      } else if (reason === 'cant_tell') {
        blocking.push({
          key: normalizeIssueKey('cold_reader', reason),
          category: 'cold_reader',
          title: 'Unclear stakes in opening',
          detail: reader?.why_care ?? 'A stranger could not tell why this matters.',
        });
      } else if (reason === 'promise_mismatch') {
        blocking.push({
          key: normalizeIssueKey('cold_reader', reason),
          category: 'cold_reader',
          title: 'Script does not match chosen hook/promise',
          detail: params.coldReader.promiseMatch.note,
        });
      }
    }
    if (reader?.weakest_sentence.quote) {
      advisory.push(
        `Cold reader weakest line (${JSON.stringify(reader.weakest_sentence.quote)}): ${reader.weakest_sentence.why}`,
      );
    }
  }

  return { blocking, advisory };
}

/**
 * Synthesizes prioritized, actionable `fixNotes` for the Writer from deterministic checks,
 * Fact & Narrative Review findings, and Cold Reader retention/hook signals.
 */
export function synthesizeCriticFixNotes(params: {
  blockingIssues: CriticBlockingIssue[];
  advisoryFindings: string[];
  lengthOutOfRange?: boolean;
}): string {
  const priorityOrder: Record<CriticIssueCategory, number> = {
    deterministic_brief: 1,
    review_attention: 2,
    cold_reader: 3,
    deterministic_banned: 4,
    deterministic_prose: 5,
    review_unavailable: 6,
  };
  const sorted = [...params.blockingIssues].sort(
    (a, b) => priorityOrder[a.category] - priorityOrder[b.category],
  );
  const lines = sorted.map((issue, idx) => {
    const loc = issue.location ? ` [${issue.location}]` : '';
    const quote = issue.quote ? ` Quote: ${JSON.stringify(issue.quote)}.` : '';
    const edit = issue.suggestedEdit ? ` Fix: ${issue.suggestedEdit}` : '';
    return `${idx + 1}. [${issue.category}] ${issue.title}${loc}: ${issue.detail}${quote}${edit}`;
  });
  if (params.lengthOutOfRange) {
    lines.push('Advisory length note: adjust word count to land inside the target length window.');
  }
  if (params.advisoryFindings.length > 0) {
    lines.push(...params.advisoryFindings.slice(0, 3).map((a) => `Advisory polish: ${a}`));
  }
  return lines.join('\n');
}

async function checkBudgetGuard(
  purpose: Purpose,
  params: {
    retryGuard?: RetryGuard;
    maxTotalUsd?: number;
    priorSpentUsd: number;
    loopSpentUsd: number;
    estimatedNextUsd: number;
  },
): Promise<string | null> {
  const totalWithPrior = params.priorSpentUsd + params.loopSpentUsd;
  if (
    params.maxTotalUsd !== undefined &&
    totalWithPrior + params.estimatedNextUsd > params.maxTotalUsd
  ) {
    return `Spend cap reached ($${totalWithPrior.toFixed(4)} + ~$${params.estimatedNextUsd.toFixed(4)} > $${params.maxTotalUsd.toFixed(2)})`;
  }
  if (params.retryGuard) {
    const reason = await params.retryGuard({
      purpose,
      reason: 'transient',
      unbookedCostUsd: params.loopSpentUsd,
    });
    if (reason) return reason;
  }
  return null;
}

/**
 * Bounded Writer <-> Autonomous Fact & Narrative Critic loop (default max 3 rounds).
 * Combines deterministic brief/prose/banned checks, adaptive-reasoning `reviewScript`,
 * and blind `runScriptCheck` retention/hook evaluation, stopping early when all blocking
 * gates pass or cleanly halting if `retryGuard` / `maxTotalUsd` is reached.
 */
export async function runScriptCriticLoop(
  params: RunScriptCriticLoopParams,
): Promise<ScriptCriticLoopResult> {
  const maxIterations = Math.max(1, Math.min(5, params.maxIterations ?? DEFAULT_CRITIC_MAX_ITERATIONS));
  const priorSpentUsd = params.priorSpentUsd ?? 0;
  const runGen = params.deps?.generateScript ?? generateScript;
  const runRev = params.deps?.reviewScript ?? reviewScript;
  const runCold = params.deps?.runScriptCheck ?? runScriptCheck;

  const isLong = params.writerParams.videoKind === 'long';
  const effectivePolicy: 'brief-only' | 'brief-plus-common' = isLong
    ? 'brief-only'
    : (params.writerParams.evidence?.factPolicy ?? params.writerParams.factPolicy ?? 'brief-plus-common');

  const scriptCalls: LLMResponse[] = [];
  const reviewCalls: LLMResponse[] = [];
  const coldReaderCalls: StoredCall[] = [];
  const rounds: CriticLoopRound[] = [];

  let scriptCostUsd = 0;
  let reviewCostUsd = 0;
  let coldReaderCostUsd = 0;

  let currentScriptResult: ScriptGenerationResult | undefined = params.initialScript;
  let finalReview: ReviewResult | null = null;
  let finalColdReader: StoredScriptCheck | null = null;
  let fixNotes: string | undefined = params.writerParams.fixNotes;
  let previousScriptHash: string | undefined;
  let previousRoundEchoed = false;
  let previousBlockingKeys = new Set<string>();
  let previousBlockingByKey = new Map<string, CriticBlockingIssue>();

  let stopReason: CriticLoopStopReason = 'max_iterations';
  let guardReason: string | undefined;
  let passed = false;

  const loopSpent = () => scriptCostUsd + reviewCostUsd + coldReaderCostUsd;

  for (let round = 1; round <= maxIterations; round += 1) {
    let roundScriptUsd = 0;
    let roundColdUsd = 0;

    // 1. Draft or rewrite script
    if (!currentScriptResult || round > 1) {
      if (round > 1) {
        const block = await checkBudgetGuard('script-generation', {
          retryGuard: params.writerParams.retryGuard,
          maxTotalUsd: params.maxTotalUsd,
          priorSpentUsd,
          loopSpentUsd: loopSpent(),
          estimatedNextUsd: 0.04,
        });
        if (block) {
          stopReason = 'budget_guard';
          guardReason = block;
          break;
        }
      }

      const prevOutput = currentScriptResult?.output;
      const genRes = await runGen({
        ...params.writerParams,
        ...(prevOutput &&
          !previousRoundEchoed && {
            priorDraft: {
              scriptText: prevOutput.scriptText,
              chapters: prevOutput.chapters,
            },
          }),
        ...(fixNotes && {
          fixNotes: previousRoundEchoed
            ? `CRITICAL: Your previous revision returned the prior draft unchanged. Rewrite the flagged sections from scratch:\n${fixNotes}`
            : fixNotes,
        }),
      });
      const candidateHash = createHash('sha256').update(genRes.output.scriptText, 'utf8').digest('hex');
      previousRoundEchoed = Boolean(round > 1 && previousScriptHash && candidateHash === previousScriptHash);
      if (previousRoundEchoed) {
        console.warn(`[critic-loop] round ${round} writer returned unchanged scriptHash=${candidateHash.slice(0, 12)}`);
      }
      currentScriptResult = genRes;
      scriptCalls.push(...genRes.calls);
      roundScriptUsd = roundUsd(sumLlmCosts(genRes.calls));
      scriptCostUsd = roundUsd(scriptCostUsd + roundScriptUsd);
    }

    const scriptOut = currentScriptResult.output;
    const scriptHash = createHash('sha256').update(scriptOut.scriptText, 'utf8').digest('hex');
    const wordCount = countWords(scriptOut.scriptText);

    // 2. Deterministic grounding + prose + banned phrase audit
    const audit = runDeterministicScriptAudit({
      scriptOutput: scriptOut,
      briefText: params.writerParams.briefText,
      evidence: params.writerParams.evidence,
      factPolicy: effectivePolicy,
      bannedOpeners: params.writerParams.bannedOpeners,
      bannedEndings: params.writerParams.bannedEndings,
      exactMandates: params.writerParams.exactMandates,
    });

    // 3. LLM Fact & Narrative Review
    const reviewGuard = await checkBudgetGuard('script-review', {
      retryGuard: params.writerParams.retryGuard,
      maxTotalUsd: params.maxTotalUsd,
      priorSpentUsd,
      loopSpentUsd: loopSpent(),
      estimatedNextUsd: 0.03,
    });
    if (reviewGuard) {
      stopReason = 'budget_guard';
      guardReason = reviewGuard;
      rounds.push({
        round,
        scriptHash,
        wordCount,
        deterministicBlockingCount: audit.blockingIssues.length,
        reviewOutcome: 'not_run',
        attentionFindingsCount: 0,
        optionalFindingsCount: 0,
        coldReaderStatus: 'skipped',
        coldReaderVerdict: null,
        coldReaderReasons: [],
        blockingIssues: audit.blockingIssues,
        resolvedFromPreviousRound: [],
        advisoryFindings: [],
        fixNotesSent: fixNotes ?? null,
        scriptCostUsd: roundScriptUsd,
        reviewCostUsd: 0,
        coldReaderCostUsd: 0,
        roundCostUsd: roundScriptUsd,
      });
      break;
    }

    const revRes = await runRev({
      generationAttemptId: `critic-round-${round}`,
      direction: params.writerParams.direction,
      retryGuard: params.writerParams.retryGuard,
      scriptText: scriptOut.scriptText,
      captions: scriptOut.captions,
      nicheDescription: params.nicheDescription,
      styleGuide: params.writerParams.styleGuide,
      briefText: params.writerParams.briefText,
      factPolicy: effectivePolicy,
      targetSeconds: params.writerParams.targetSeconds,
      bannedOpeners: params.writerParams.bannedOpeners,
      bannedEndings: params.writerParams.bannedEndings,
      videoKind: params.writerParams.videoKind,
      chapterTitles: scriptOut.chapters?.map((c) => c.title),
      lengthOutOfRange: scriptOut.lengthOutOfRange,
      ...(params.writerParams.evidence && { evidence: params.writerParams.evidence }),
      ...(params.writerParams.scriptContext && { scriptContext: params.writerParams.scriptContext }),
      ...(audit.advisoryHints.length > 0 && { deterministicHints: audit.advisoryHints }),
    });
    const rawReview = revRes.output;
    let dismissedNotes: string[] = [];
    if (params.writerParams.briefText && rawReview.outcome !== 'unavailable') {
      const grounded = groundReviewFindings(
        rawReview.findings,
        params.writerParams.briefText,
        scriptOut.scriptText,
      );
      dismissedNotes = grounded.dismissed;
      const hasAttention = grounded.findings.some((f) => f.severity === 'attention');
      finalReview = {
        ...rawReview,
        findings: grounded.findings,
        outcome: hasAttention ? 'needs_attention' : 'ready',
      } as ReviewResult;
    } else {
      finalReview = rawReview;
    }
    reviewCalls.push(...revRes.calls);
    const roundReviewUsd = roundUsd(sumLlmCosts(revRes.calls));
    reviewCostUsd = roundUsd(reviewCostUsd + roundReviewUsd);

    // 4. Cold-reader retention / hook / promise evaluation
    let coldResult: StoredScriptCheck | null = null;
    if (params.runColdReader !== false) {
      const remainingBudget =
        params.maxTotalUsd !== undefined
          ? Math.max(0, params.maxTotalUsd - (priorSpentUsd + loopSpent()))
          : PART_B_CAP_USD;
      const coldCap = Math.min(PART_B_CAP_USD, remainingBudget);
      const selectedHook = params.writerParams.storySpine
        ? params.writerParams.storySpine.competingHooks[
            params.writerParams.storySpine.selectedHookIndex
          ]
        : undefined;
      const promiseUsed =
        params.promiseUsed ??
        (selectedHook ? { title: params.writerParams.topic, promise: selectedHook } : null);

      coldResult = await runCold({
        scriptText: scriptOut.scriptText,
        format: isLong ? 'long' : 'short',
        persona: params.readerPersona ?? null,
        promiseUsed,
        priorSpentUsd: 0,
        swipeScope: isLong ? 'full-script' : 'early-only',
        deps: {
          capUsd: coldCap,
          meter: async () => undefined,
          bookFailure: async () => undefined,
          ...(params.deps?.scriptCheckCall && { call: params.deps.scriptCheckCall }),
        },
      });
      finalColdReader = coldResult;
      coldReaderCalls.push(...coldResult.calls);
      roundColdUsd = roundUsd(coldResult.costUsd);
      coldReaderCostUsd = roundUsd(coldReaderCostUsd + roundColdUsd);
    }

    // 5. Evaluate blocking gates & diff against prior round
    const { blocking, advisory } = collectBlockingIssues({
      audit,
      review: finalReview,
      coldReader: coldResult,
      chapters: scriptOut.chapters,
    });
    advisory.push(...dismissedNotes);
    const currentKeys = new Set(blocking.map((b) => b.key));
    const resolvedFromPreviousRound =
      round > 1
        ? [...previousBlockingKeys]
            .filter((k) => !currentKeys.has(k))
            .map((k) => previousBlockingByKey.get(k)?.title ?? k)
        : [];

    const attentionFindingsCount = finalReview.findings.filter(
      (f: ReviewFinding) => f.severity === 'attention',
    ).length;
    const optionalFindingsCount = finalReview.findings.filter(
      (f: ReviewFinding) => f.severity === 'optional',
    ).length;

    const roundCostUsd = roundUsd(roundScriptUsd + roundReviewUsd + roundColdUsd);
    rounds.push({
      round,
      scriptHash,
      wordCount,
      deterministicBlockingCount: audit.blockingIssues.length,
      reviewOutcome: finalReview.outcome,
      attentionFindingsCount,
      optionalFindingsCount,
      coldReaderStatus: coldResult?.status ?? 'skipped',
      coldReaderVerdict: coldResult?.verdict ?? null,
      coldReaderReasons: coldResult?.reasons ?? [],
      blockingIssues: blocking,
      resolvedFromPreviousRound,
      advisoryFindings: advisory,
      fixNotesSent: round > 1 ? (fixNotes ?? null) : null,
      scriptCostUsd: roundScriptUsd,
      reviewCostUsd: roundReviewUsd,
      coldReaderCostUsd: roundColdUsd,
      roundCostUsd,
    });

    if (blocking.length === 0) {
      passed = true;
      stopReason = 'passed';
      break;
    }

    if (round >= maxIterations) {
      passed = false;
      stopReason = 'max_iterations';
      break;
    }

    previousScriptHash = scriptHash;
    previousBlockingKeys = currentKeys;
    previousBlockingByKey = new Map(blocking.map((b) => [b.key, b]));
    fixNotes = synthesizeCriticFixNotes({
      blockingIssues: blocking,
      advisoryFindings: advisory,
      lengthOutOfRange: scriptOut.lengthOutOfRange,
    });
  }

  if (!currentScriptResult) {
    throw new Error('Script critic loop exited without producing a script');
  }

  return {
    passed,
    stopReason,
    ...(guardReason && { guardReason }),
    iterationsCompleted: rounds.length,
    maxIterations,
    finalScript: currentScriptResult.output,
    finalReview,
    finalColdReader,
    rounds,
    scriptCalls,
    reviewCalls,
    coldReaderCalls,
    scriptCostUsd: roundUsd(scriptCostUsd),
    reviewCostUsd: roundUsd(reviewCostUsd),
    coldReaderCostUsd: roundUsd(coldReaderCostUsd),
    totalCostUsd: roundUsd(loopSpent()),
  };
}
