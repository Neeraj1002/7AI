export const HARD_BLOCKED_REVIEW_CODES = [
  'no_audio',
  'silent_audio',
  'aspect_ratio',
  'resolution',
  'frame_rate',
] as const;

export function isHardBlockedReviewFailure(
  reasonCode: string | null | undefined,
  isLong: boolean,
): boolean {
  if (!reasonCode) return false;
  if ((HARD_BLOCKED_REVIEW_CODES as readonly string[]).includes(reasonCode)) return true;
  if (!isLong && reasonCode === 'duration') return true;
  return false;
}

export function canPublishFailedVideo(params: {
  status: string;
  hasVideoDraft: boolean;
  videoPassed: boolean | undefined;
  reasonCode: string | null | undefined;
  isLong: boolean;
}): boolean {
  return (
    params.status === 'needs_attention' &&
    params.hasVideoDraft &&
    params.videoPassed === false &&
    !isHardBlockedReviewFailure(params.reasonCode, params.isLong)
  );
}
