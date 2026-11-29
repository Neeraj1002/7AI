import { expect, it } from 'vitest';
import { cleanGate1Notification, presentScriptReview, formatScriptReview } from './presentation';
import { reviewResultFromReply } from './review-result';
import facts from '../../content-evidence/fixtures/sr-pre-gate.json';

it('surfaces uncertain dispatch without exposing provider diagnostics', () => {
  const result = reviewResultFromReply('g', 'script', null, false);
  expect(formatScriptReview({ ...result, dispatchUncertain: true })).toContain('Its outcome is unknown');
  expect(formatScriptReview({ ...result, unavailableReason: 'internal provider diagnostic' })).not.toContain('internal provider');
});

it('strips legacy internal diagnostics while preserving recorded factual detail', () => {
  const view = presentScriptReview({ score: 6, factualConcerns: ['SR-1: The opening says 1901. The brief gives 1910. [H1]'],
    notes: 'Reviewer correction: score capped at 6', styleGuideViolations: [] });
  expect(view.attention[0].explanation).toBe('The opening says 1901. The brief gives 1910.');
  expect(formatScriptReview({ score: 8 })).toContain('Earlier review has limited detail.');
  expect(formatScriptReview({ score: 8 })).not.toContain('Ready for approval');
});

it('cleans stored Gate 1 notifications and preserves gate detection, sources and repeat notices', () => {
  const old = 'Gate 1 — Channel\n\nBrief: b\nScript:\ns\n\nReview score: 6/10\nReview notes: Reviewer correction: score-cap 6\nFactual concerns:\n- SR-1: The year differs. [H2]\n\nSources cited in brief:\n- https://example.test\nPossible repeat topic: previous run\nReply approve';
  const cleaned = cleanGate1Notification(old);
  expect(cleaned).toMatch(/^Gate 1\b/);
  expect(cleaned).toContain('Check one detail before approving');
  expect(cleaned).toContain('The year differs.');
  expect(cleaned).toContain('https://example.test'); expect(cleaned).toContain('Possible repeat topic');
  expect(cleaned).not.toMatch(/SR-|H2|Review score|correction|score-cap/);
  expect(cleanGate1Notification('Gate 2 — video')).toBe('Gate 2 — video');
});

it('separates optional suggestions and leaves an omission unquoted', () => {
  const result = reviewResultFromReply('g', 'script', { findings: [
    { severity: 'attention', title: 'Missing required step', explanation: 'The requested final step is absent.', location: 'Final paragraph', briefDetail: 'Explain how to save.' },
    { severity: 'optional', title: 'A repeated phrase', explanation: 'You could cut the repeated phrase.' },
  ] }, true);
  const view = presentScriptReview(result);
  expect(view.attention[0]).not.toHaveProperty('quote'); expect(view.optional).toHaveLength(1);
  expect(formatScriptReview(result)).toContain('Optional suggestions');
});

it.each(facts.recordedCases)('preserves recorded factual regression $caseId without running retired heuristics or making a call', fixture => {
  const view = presentScriptReview({ factualConcerns: [`${fixture.ruleIds[0]}: ${fixture.recordedIssue}`] });
  expect(view.attention[0].explanation).toBe(fixture.recordedIssue);
  expect(view.outcome).toBe('legacy');
});
