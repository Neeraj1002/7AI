import { readReviewResult, type ReviewFinding } from './review-result';

export function readableReviewText(value: string): string {
  return value.split(/\r?\n/).filter(line => !/reviewer correction|score.?cap|scoreAudit|rubricSubscores|auto.retry limit|hook .*score:/i.test(line))
    .map(line => line.replace(/^\s*\[?SR-\d+\]?\s*[:—-]?\s*/i, '')
      .replace(/\[H\d+\]/gi, '').replace(/\[(?:score|cap|hint)[^\]]*\]/gi, '').trim()).filter(Boolean).join('\n');
}

export function presentScriptReview(value: unknown) {
  const result = readReviewResult(value);
  if (result) {
    const attention = result.findings.filter(f => f.severity === 'attention');
    const optional = result.findings.filter(f => f.severity === 'optional');
    return { ...result, attention, optional, legacy: false,
      notice: result.outcome === 'unavailable' && (value as { dispatchUncertain?: unknown }).dispatchUncertain === true
        ? 'The previous review may already have been sent. Its outcome is unknown. A retry uses another paid review call.' : null,
      badge: result.outcome === 'ready' ? 'Ready for approval' : result.outcome === 'needs_attention' ? 'Needs attention' : 'Review unavailable',
      headline: result.outcome === 'unavailable' ? 'Review unavailable' : attention.length
        ? `Check ${attention.length === 1 ? 'one detail' : `${attention.length} details`} before approving` : 'Ready for approval',
      summary: result.outcome === 'unavailable' ? 'Your script is saved. You can read it now or retry the review.'
        : attention.length ? 'Read the details below before approving.' : 'The review found no issues that need your attention.',
    };
  }
  const old = (value ?? {}) as { factualConcerns?: unknown; styleGuideViolations?: unknown; notes?: unknown };
  const findings: ReviewFinding[] = [old.factualConcerns, old.styleGuideViolations].flatMap(list => Array.isArray(list) ? list : [])
    .filter((v): v is string => typeof v === 'string').map(text => {
      const rule = text.match(/^\s*\[?SR-(\d+)/i)?.[1];
      const titles: Record<string, string> = { '1': 'Check a factual detail', '2': 'Check an explicit requirement', '7': 'Check an attribution', '8': 'Check a qualification', '9': 'Check support for a claim' };
      return { severity: 'attention' as const, title: titles[rule ?? ''] ?? 'Earlier review detail', explanation: readableReviewText(text) };
    }).filter(f => f.explanation.length > 0);
  const notes = typeof old.notes === 'string' ? readableReviewText(old.notes) : '';
  return { version: 0 as const, generationAttemptId: null, scriptHash: null, outcome: 'legacy' as const,
    findings, attention: findings, optional: [], legacy: true, notice: null,
    badge: 'Earlier review',
    headline: findings.length ? `Check ${findings.length === 1 ? 'one detail' : `${findings.length} details`} before approving` : 'Earlier review has limited detail.',
    summary: findings.length ? 'Feedback recorded for an earlier draft.' : (notes.length > 25 ? notes : 'Earlier review has limited detail.'),
  };
}

export function formatScriptReview(value: unknown): string {
  const view = presentScriptReview(value);
  const finding = (f: ReviewFinding) => [f.title, f.explanation, f.location && `Location: ${f.location}`,
    f.quote && `Script: “${f.quote}”`, f.briefDetail && `Brief: ${f.briefDetail}`, f.suggestedEdit && `Suggested edit: ${f.suggestedEdit}`].filter(Boolean).join('\n');
  return [view.headline, view.summary, ...(view.notice ? [view.notice] : []), ...view.attention.map(finding),
    ...(view.optional.length ? ['Optional suggestions', ...view.optional.map(finding)] : [])].join('\n\n');
}

/** Read-time migration: stored notification history never triggers a model call. */
export function cleanGate1Notification(message: string): string {
  if (!/^\s*Gate 1\b/.test(message)) return message;
  const marker = message.indexOf('Review score:');
  if (marker < 0) return message;
  const before = message.slice(0, marker).trimEnd();
  const after = message.slice(marker).split(/\r?\n/);
  const factualConcerns: string[] = [], styleGuideViolations: string[] = [], notes: string[] = [], tail: string[] = [];
  let section = 'notes';
  for (const line of after) {
    if (/^Review score:/.test(line)) continue;
    if (/^Factual concerns:/.test(line)) { section = 'facts'; continue; }
    if (/^Style guide violations:/.test(line)) { section = 'style'; continue; }
    if (/^Sources cited|^Possible repeat|^Reply /.test(line)) section = 'tail';
    if (section === 'tail') tail.push(line);
    else if (section === 'facts') factualConcerns.push(line.replace(/^-\s*/, ''));
    else if (section === 'style') styleGuideViolations.push(line.replace(/^-\s*/, ''));
    else notes.push(line.replace(/^Review notes:\s*/, ''));
  }
  const old = { factualConcerns, styleGuideViolations, notes: notes.join('\n') };
  const headline = presentScriptReview(old).headline;
  const lines = before.split(/\r?\n/);
  lines[0] += `: ${headline}`;
  return [lines.join('\n'), formatScriptReview(old), tail.join('\n')].filter(Boolean).join('\n\n');
}
