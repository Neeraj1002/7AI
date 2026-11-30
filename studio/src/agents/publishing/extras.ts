import { env } from '../../config/env';
import { addVideoToPlaylistViaProvider, postTopLevelCommentViaProvider } from './youtube-client';

export type PublishExtrasInput = {
  playlistId?: string;
  firstCommentText?: string;
  relatedLongVideoId?: string;
  relatedLongTitle?: string;
};

export type PublishExtraStatus = 'done' | 'skipped' | 'needs_reconnect_or_manual' | 'failed';

export type PublishExtrasResult = {
  playlistAdded?: {
    status: PublishExtraStatus;
    playlistId?: string;
    detail?: string;
  };
  commentPosted?: {
    status: PublishExtraStatus;
    commentId?: string;
    founderPinHandover?: boolean;
    pinUrl?: string;
    detail?: string;
  };
  companionLinkSet?: {
    status: 'done' | 'skipped';
    url?: string;
  };
};

export function formatCompanionCrossLink(params: {
  relatedLongVideoId?: string;
  relatedLongTitle?: string;
}): string | null {
  if (!params.relatedLongVideoId) return null;
  const url = `https://youtu.be/${params.relatedLongVideoId}`;
  return params.relatedLongTitle
    ? `Full deep-dive (${params.relatedLongTitle}): ${url}`
    : `Full deep-dive: ${url}`;
}

function isInsufficientScopeError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; response?: { status?: number } })?.status ??
    (err as { response?: { status?: number } })?.response?.status;
  return status === 403 || /insufficientPermissions|insufficient authentication scopes|403/i.test(msg);
}

export type PublishExtrasDeps = {
  addToPlaylist: typeof addVideoToPlaylistViaProvider;
  postComment: typeof postTopLevelCommentViaProvider;
};

const REAL_DEPS: PublishExtrasDeps = {
  addToPlaylist: addVideoToPlaylistViaProvider,
  postComment: postTopLevelCommentViaProvider,
};

/**
 * Sprint 7 Task 5 (P11) — Fail-soft, idempotent post-upload distribution extras.
 * Never throws or invalidates `youtubeVideoId` if playlist or comment calls fail.
 */
export async function runPublishExtras(params: {
  channelId: string;
  youtubeVideoId: string;
  extras?: PublishExtrasInput;
  previousResult?: PublishExtrasResult;
  deps?: Partial<PublishExtrasDeps>;
}): Promise<PublishExtrasResult> {
  const { channelId, youtubeVideoId, extras, previousResult } = params;
  const deps: PublishExtrasDeps = { ...REAL_DEPS, ...params.deps };
  const result: PublishExtrasResult = { ...previousResult };

  if (extras?.playlistId) {
    if (previousResult?.playlistAdded?.status === 'done' && previousResult.playlistAdded.playlistId === extras.playlistId) {
      result.playlistAdded = previousResult.playlistAdded;
    } else if (env.YOUTUBE_STUB === '1' && !params.deps?.addToPlaylist) {
      result.playlistAdded = { status: 'done', playlistId: extras.playlistId, detail: 'stub' };
    } else {
      try {
        await deps.addToPlaylist({ channelId, youtubeVideoId, playlistId: extras.playlistId });
        result.playlistAdded = { status: 'done', playlistId: extras.playlistId };
      } catch (err) {
        result.playlistAdded = isInsufficientScopeError(err)
          ? {
              status: 'needs_reconnect_or_manual',
              playlistId: extras.playlistId,
              detail: 'Missing scope: https://www.googleapis.com/auth/youtube.force-ssl',
            }
          : {
              status: 'failed',
              playlistId: extras.playlistId,
              detail: err instanceof Error ? err.message : String(err),
            };
      }
    }
  } else {
    result.playlistAdded = { status: 'skipped' };
  }

  if (extras?.firstCommentText?.trim()) {
    if (previousResult?.commentPosted?.status === 'done') {
      result.commentPosted = previousResult.commentPosted;
    } else if (env.YOUTUBE_STUB === '1' && !params.deps?.postComment) {
      result.commentPosted = {
        status: 'done',
        commentId: `stub-comment-${youtubeVideoId}`,
        founderPinHandover: true,
        pinUrl: `https://studio.youtube.com/video/${youtubeVideoId}/comments`,
      };
    } else {
      try {
        const posted = await deps.postComment({
          channelId,
          youtubeVideoId,
          text: extras.firstCommentText.trim(),
        });
        result.commentPosted = {
          status: 'done',
          commentId: posted.commentId,
          founderPinHandover: true,
          pinUrl: `https://studio.youtube.com/video/${youtubeVideoId}/comments`,
        };
      } catch (err) {
        result.commentPosted = isInsufficientScopeError(err)
          ? {
              status: 'needs_reconnect_or_manual',
              detail: 'Missing scope: https://www.googleapis.com/auth/youtube.force-ssl',
            }
          : {
              status: 'failed',
              detail: err instanceof Error ? err.message : String(err),
            };
      }
    }
  } else {
    result.commentPosted = { status: 'skipped' };
  }

  if (extras?.relatedLongVideoId) {
    result.companionLinkSet = {
      status: 'done',
      url: `https://youtu.be/${extras.relatedLongVideoId}`,
    };
  } else {
    result.companionLinkSet = { status: 'skipped' };
  }

  return result;
}
