import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from '../../config/env';
import { formatCompanionCrossLink, runPublishExtras } from './extras';
import { renderRepurposedShortClip, selectShortClipsFromLong } from '../video-generation/repurpose';
import { mintVideoShareToken, verifyVideoShareToken } from '../../api/share-token';

const execFileAsync = promisify(execFile);

describe('Sprint 7 Task 5: post-publish extras, Long-to-Short clipper & signed share tokens', () => {
  const dirs: string[] = [];

  afterAll(async () => {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true }).catch(() => undefined)));
  });

  it('runs publish extras fail-soft, idempotently, and degrades cleanly on 403 insufficientPermissions', async () => {
    let playlistCalls = 0;
    let commentCalls = 0;
    const first = await runPublishExtras({
      channelId: 'ch-1',
      youtubeVideoId: 'vid-123',
      extras: {
        playlistId: 'PL-1',
        firstCommentText: 'What do you think?',
        relatedLongVideoId: 'long-999',
        relatedLongTitle: 'Full Investigation',
      },
      deps: {
        addToPlaylist: async () => { playlistCalls += 1; return { itemId: 'item-1' }; },
        postComment: async () => { commentCalls += 1; return { commentId: 'cmt-1' }; },
      },
    });

    expect(first.playlistAdded?.status).toBe('done');
    expect(first.commentPosted?.status).toBe('done');
    expect(first.commentPosted?.founderPinHandover).toBe(true);
    expect(first.commentPosted?.pinUrl).toContain('vid-123');
    expect(first.companionLinkSet?.url).toBe('https://youtu.be/long-999');
    expect(formatCompanionCrossLink({ relatedLongVideoId: 'long-999', relatedLongTitle: 'Full Investigation' })).toContain('https://youtu.be/long-999');

    // Idempotent retry skips already-completed extras
    await runPublishExtras({
      channelId: 'ch-1',
      youtubeVideoId: 'vid-123',
      extras: { playlistId: 'PL-1', firstCommentText: 'What do you think?' },
      previousResult: first,
      deps: {
        addToPlaylist: async () => { playlistCalls += 1; return { itemId: 'item-1' }; },
        postComment: async () => { commentCalls += 1; return { commentId: 'cmt-2' }; },
      },
    });
    expect(playlistCalls).toBe(1);
    expect(commentCalls).toBe(1);

    // 403 insufficientPermissions never throws and names missing scope
    const scopeFail = await runPublishExtras({
      channelId: 'ch-1',
      youtubeVideoId: 'vid-123',
      extras: { playlistId: 'PL-1', firstCommentText: 'Pinned note' },
      deps: {
        addToPlaylist: async () => { throw Object.assign(new Error('insufficientPermissions'), { status: 403 }); },
        postComment: async () => { throw Object.assign(new Error('403 insufficient authentication scopes'), { status: 403 }); },
      },
    });
    expect(scopeFail.playlistAdded?.status).toBe('needs_reconnect_or_manual');
    expect(scopeFail.playlistAdded?.detail).toContain('youtube.force-ssl');
    expect(scopeFail.commentPosted?.status).toBe('needs_reconnect_or_manual');
  });

  it('selects sentence-aligned 30-55s Long-to-Short candidates and renders 1080x1920 vertical clip', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 's7-t5-clip-'));
    dirs.push(tmp);

    const candidates = selectShortClipsFromLong({
      scenes: [
        { sceneId: '0:0', startSec: 0, endSec: 12, pacingIntent: 'hook-fast', focalBox: { x: 0.25, y: 0.1, width: 0.5, height: 0.8 } },
        { sceneId: '0:1', startSec: 12, endSec: 25, pacingIntent: 'standard' },
        { sceneId: '0:2', startSec: 25, endSec: 38, pacingIntent: 'reveal-hold' },
        { sceneId: '1:0', startSec: 38, endSec: 52, pacingIntent: 'standard' },
      ],
      words: [
        { text: 'First', startMs: 0, endMs: 500 },
        { text: 'clue.', startMs: 500, endMs: 1000 },
        { text: 'Final', startMs: 36000, endMs: 37000 },
        { text: 'reveal.', startMs: 37000, endMs: 37900 },
      ],
    });
    expect(candidates.length).toBeGreaterThanOrEqual(1);
    expect(candidates[0].durationSec).toBeGreaterThanOrEqual(30);
    expect(candidates[0].durationSec).toBeLessThanOrEqual(55);
    expect(candidates[0].cropXExpression).toContain('0.5000');

    const srcMp4 = path.join(tmp, 'long.mp4');
    const outMp4 = path.join(tmp, 'short.mp4');
    await execFileAsync(env.FFMPEG_PATH, [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=navy:s=1920x1080:r=30:d=3.0',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3.0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      srcMp4,
    ]);

    const res = await renderRepurposedShortClip({
      sourceVideoPath: srcMp4,
      outputPath: outMp4,
      candidate: { ...candidates[0], startSec: 0, endSec: 2.0, durationSec: 2.0 },
    });
    expect(res.width).toBe(1080);
    expect(res.height).toBe(1920);
    const st = await fs.stat(outMp4);
    expect(st.size).toBeGreaterThan(1000);
  }, 30_000);

  it('mints and verifies short-lived tenant-scoped video share tokens', () => {
    const secret = 'test-signing-secret-32-bytes-long!!';
    const { token } = mintVideoShareToken({ tenantId: 't-1', runId: 'run-1', secret, nowMs: 1_000_000 });

    const ok = verifyVideoShareToken({ token, secret, expectedTenantId: 't-1', expectedRunId: 'run-1', nowMs: 1_000_000 + 60_000 });
    expect(ok.ok).toBe(true);

    const wrongTenant = verifyVideoShareToken({ token, secret, expectedTenantId: 't-2', expectedRunId: 'run-1', nowMs: 1_000_000 });
    expect(wrongTenant.ok).toBe(false);

    const expired = verifyVideoShareToken({ token, secret, expectedTenantId: 't-1', expectedRunId: 'run-1', nowMs: 1_000_000 + 20 * 60_000 });
    expect(expired.ok).toBe(false);
  });
});
