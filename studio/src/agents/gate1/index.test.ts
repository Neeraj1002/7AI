import { reviewResultFromReply } from '../script-review/review-result';
import { describe, it, expect } from 'vitest';
import { parseGateReply, formatGateMessage } from './index';

// Week 5 Task 4 (C4) — parseGateReply is pure and DB/LLM-free, exactly the
// kind of function this first test slice targets.

describe('parseGateReply', () => {
  it('parses an exact, case-insensitive "approve"', () => {
    expect(parseGateReply('approve')).toEqual({ type: 'approve' });
    expect(parseGateReply('Approve')).toEqual({ type: 'approve' });
    expect(parseGateReply('  APPROVE  ')).toEqual({ type: 'approve' });
  });

  it('does not fuzzy-match a near-miss as approve', () => {
    // Documented deliberate behavior: "approved!" and "not approve" must NOT
    // silently pass through as an approval — they fall through to edit.
    expect(parseGateReply('approved!')).toEqual({ type: 'edit', editedScriptText: 'approved!' });
    expect(parseGateReply('not approve')).toEqual({ type: 'edit', editedScriptText: 'not approve' });
  });

  it('parses "reject <reason>" and captures the reason', () => {
    expect(parseGateReply('reject too generic')).toEqual({ type: 'reject', reason: 'too generic' });
    expect(parseGateReply('REJECT bad tone')).toEqual({ type: 'reject', reason: 'bad tone' });
  });

  it('parses a bare "reject" with an empty reason', () => {
    expect(parseGateReply('reject')).toEqual({ type: 'reject', reason: '' });
  });

  it('treats anything else as an edit, using the trimmed reply as the new script text', () => {
    expect(parseGateReply('  Here is my rewritten script.  ')).toEqual({
      type: 'edit',
      editedScriptText: 'Here is my rewritten script.',
    });
  });

  it('treats a typo\'d "aprove" as an edit, not an approval (safe-by-construction)', () => {
    expect(parseGateReply('aprove')).toEqual({ type: 'edit', editedScriptText: 'aprove' });
  });
});

describe('formatGateMessage', () => {
  const base = { channelName: 'Chan', briefText: 'the brief', scriptText: 'the script' };
  it('shows ready and optional suggestions without numeric scores', () => {
    const review = reviewResultFromReply('g', 'the script', { findings: [] }, true);
    const message = formatGateMessage({ ...base, review });
    expect(message).toContain('Ready for approval');
    expect(message).toContain('The review found no issues that need your attention.');
    expect(message).not.toMatch(/score|Optional suggestions|SR-/i);
  });
  it('keeps material evidence, suggested edit and independent source links', () => {
    const review = reviewResultFromReply('g', 'the script', { findings: [{ severity: 'attention', title: 'Check the year', explanation: 'The year differs.', quote: 'the script', briefDetail: '1910', suggestedEdit: 'Use 1910.' }] }, true);
    const message = formatGateMessage({ ...base, review, sources: ['https://example.test'] });
    expect(message).toContain('Check one detail before approving');
    expect(message).toContain('Suggested edit: Use 1910.');
    expect(message).toContain('https://example.test');
  });
  it('keeps restart and unavailable draft guidance', () => {
    const message = formatGateMessage({ ...base, review: reviewResultFromReply('g', 'the script', null, false), restarted: true });
    expect(message).toContain('Review unavailable'); expect(message).toContain('Your script is saved.');
    expect(message).toContain('Re-sending after a restart');
  });
  it('maps legacy recorded detail without internal diagnostics or a fabricated clean verdict', () => {
    const message = formatGateMessage({ ...base, reviewScore: '8', factualConcerns: ['SR-1: The year differs. [H2]'], reviewNotes: 'Reviewer correction: cap 6' });
    expect(message).toContain('The year differs.'); expect(message).not.toMatch(/SR-|H2|correction|score|cap 6/i);
    expect(formatGateMessage(base)).toContain('Earlier review has limited detail.');
  });
});

describe('parseGateReply stays user-agnostic (Sprint 4 Task 4)', () => {
  it('returns only the decision, never an approvedByUserId', () => {
    expect(parseGateReply('approve')).toEqual({ type: 'approve' });
  });
});

describe('formatGateMessage repeat-topic line (Sprint 4 Task 5, R20)', () => {
  const base = { channelName: 'Chan', briefText: 'b', scriptText: 's', reviewScore: '8', reviewNotes: 'n' };
  it('adds the non-blocking line before the Reply line, only when a repeat was found', () => {
    const msg = formatGateMessage({
      ...base,
      repeatTopic: { topic: 'the fall of the Roman Empire', createdAt: new Date('2026-10-02T10:00:00Z') },
    });
    expect(msg).toContain(
      'Possible repeat topic: this looks similar to a run from 2026-10-02 ("the fall of the Roman Empire") — not blocked, just flagged.',
    );
    expect(msg.endsWith('send edited script text.')).toBe(true);
    expect(formatGateMessage({ ...base, repeatTopic: null })).toBe(formatGateMessage(base));
  });
  it('accepts the ISO string stored on the intake stage output', () => {
    expect(
      formatGateMessage({ ...base, repeatTopic: { topic: 'x y', createdAt: '2026-10-02T10:00:00.000Z' } }),
    ).toContain('from 2026-10-02');
  });
});
