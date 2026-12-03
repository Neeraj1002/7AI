import { describe, expect, it } from 'vitest';
import { canPublishFailedVideo, isHardBlockedReviewFailure } from './failed-review';

describe('isHardBlockedReviewFailure', () => {
  it('blocks broken render codes for both Short and Long', () => {
    for (const code of ['no_audio', 'silent_audio', 'aspect_ratio', 'resolution', 'frame_rate']) {
      expect(isHardBlockedReviewFailure(code, false)).toBe(true);
      expect(isHardBlockedReviewFailure(code, true)).toBe(true);
    }
  });

  it('blocks duration only for Shorts', () => {
    expect(isHardBlockedReviewFailure('duration', false)).toBe(true);
    expect(isHardBlockedReviewFailure('duration', true)).toBe(false);
  });

  it('allows subjective/other review failures to be overridden with a warning', () => {
    expect(isHardBlockedReviewFailure('other', false)).toBe(false);
    expect(isHardBlockedReviewFailure('shot_length', true)).toBe(false);
    expect(isHardBlockedReviewFailure('loudness', false)).toBe(false);
    expect(isHardBlockedReviewFailure(undefined, false)).toBe(false);
  });
});

describe('canPublishFailedVideo', () => {
  it('returns true for needs_attention with a rendered draft and non-hard-blocked failure', () => {
    expect(
      canPublishFailedVideo({
        status: 'needs_attention',
        hasVideoDraft: true,
        videoPassed: false,
        reasonCode: 'other',
        isLong: false,
      }),
    ).toBe(true);
  });

  it('returns false when no video draft exists or review did not fail', () => {
    expect(
      canPublishFailedVideo({
        status: 'needs_attention',
        hasVideoDraft: false,
        videoPassed: false,
        reasonCode: 'other',
        isLong: false,
      }),
    ).toBe(false);
    expect(
      canPublishFailedVideo({
        status: 'needs_attention',
        hasVideoDraft: true,
        videoPassed: true,
        reasonCode: undefined,
        isLong: false,
      }),
    ).toBe(false);
  });

  it('returns false for hard-blocked technical failures', () => {
    expect(
      canPublishFailedVideo({
        status: 'needs_attention',
        hasVideoDraft: true,
        videoPassed: false,
        reasonCode: 'duration',
        isLong: false,
      }),
    ).toBe(false);
  });
});
