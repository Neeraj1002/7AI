import { describe, expect, it } from 'vitest';
import { decideVerdict, LATE_SWIPE_POLISH_PERCENT, locateSwipe } from './script-check';

describe('script-check swipeScope', () => {
  const longScript = [
    'Opening hook sentence with concrete real-world stakes.',
    ' '.repeat(200),
    'Middle chapter continues with detailed engineering context.',
    ' '.repeat(200),
    'Late chapter drags on with repetitive filler.',
  ].join('');

  it('preserves early-only default for legacy callers when swipe is in late chapters', () => {
    const pos = locateSwipe(longScript, 'Late chapter drags on with repetitive filler.', 'long');
    expect(pos.kind).toBe('found');
    if (pos.kind === 'found') {
      expect(pos.early).toBe(false);
    }

    const verdict = decideVerdict({
      scriptText: longScript,
      format: 'long',
      reader: {
        about: 'Engineering system',
        why_care: 'Explains real failure',
        swipe_line: 'Late chapter drags on with repetitive filler.',
        remembered: 'The failure',
        first_sentence_keeps_me: { keeps: 'yes', why: 'Concrete hook' },
        weakest_sentence: { quote: 'Late chapter drags on with repetitive filler.', why: 'Repetitive' },
      },
      match: null,
    });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.verdict).toBe('pass');
    }
  });

  it('flags middle/late boredom when swipeScope is full-script', () => {
    const pos = locateSwipe(longScript, 'Late chapter drags on with repetitive filler.', 'long', 'full-script');
    expect(pos.kind).toBe('found');
    if (pos.kind === 'found') {
      expect(pos.early).toBe(true);
    }

    const verdict = decideVerdict({
      scriptText: longScript,
      format: 'long',
      swipeScope: 'full-script',
      reader: {
        about: 'Engineering system',
        why_care: 'Explains real failure',
        swipe_line: 'Late chapter drags on with repetitive filler.',
        remembered: 'The failure',
        first_sentence_keeps_me: { keeps: 'yes', why: 'Concrete hook' },
        weakest_sentence: { quote: 'Late chapter drags on with repetitive filler.', why: 'Repetitive' },
      },
      match: null,
    });
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.verdict).toBe('fail');
      expect(verdict.reasons).toContain('swipe_early');
    }
    if (pos.kind === 'found') {
      expect(pos.percent).toBeGreaterThanOrEqual(LATE_SWIPE_POLISH_PERCENT);
    }
  });
});
