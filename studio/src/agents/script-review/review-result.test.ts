import { describe, expect, it } from 'vitest';
import { ReviewResultSchema, reviewResultFromReply, scriptReviewIdentity } from './review-result';

const optional = { severity: 'optional', title: 'A repeated question', explanation: 'The second paragraph repeats the opening question.' };
const attention = { severity: 'attention', title: 'The year differs', explanation: 'The opening says 1901; the brief gives 1910.', quote: '1901', briefDetail: '1910', suggestedEdit: 'Change 1901 to 1910.' };

describe('versioned script review result', () => {
  it('derives ready from a complete empty or optional-only reply', () => {
    expect(reviewResultFromReply('generation-1', 'draft', { findings: [] }, true).outcome).toBe('ready');
    expect(reviewResultFromReply('generation-1', 'draft', { findings: [optional] }, true).outcome).toBe('ready');
  });

  it('derives needs_attention from a material finding and retains its evidence', () => {
    const result = reviewResultFromReply('generation-1', 'It opened in 1901.', { findings: [optional, attention] }, true);
    expect(result.outcome).toBe('needs_attention');
    expect(result.findings[1]).toEqual(attention);
  });

  it('cannot turn truncated, missing or invalid replies into ready', () => {
    for (const [reply, complete] of [[{ findings: [] }, false], [{}, true], [{ findings: [{ ...attention, explanation: ' ' }] }, true], [{ findings: [], outcome: 'ready' }, true]] as const) {
      expect(reviewResultFromReply('generation-1', 'draft', reply, complete).outcome).toBe('unavailable');
    }
  });

  it('rejects inconsistent stored outcomes and binds results to text and attempt', () => {
    const first = scriptReviewIdentity('generation-1', 'draft');
    expect(first.scriptHash).not.toBe(scriptReviewIdentity('generation-1', 'edited draft').scriptHash);
    expect(first.generationAttemptId).not.toBe(scriptReviewIdentity('generation-2', 'draft').generationAttemptId);
    expect(ReviewResultSchema.safeParse({ ...first, outcome: 'ready', findings: [attention] }).success).toBe(false);
    expect(ReviewResultSchema.safeParse({ ...first, outcome: 'needs_attention', findings: [optional] }).success).toBe(false);
    expect(ReviewResultSchema.safeParse({ ...first, outcome: 'unavailable', findings: [attention] }).success).toBe(false);
  });
});
