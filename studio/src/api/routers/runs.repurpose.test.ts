import fs from 'node:fs/promises';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MVP_TENANT_ID } from '../../types';

const { tmpDir, tmpVideoPath } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('node:path') as typeof import('node:path');
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), '7ai-repurpose-route-'));
  const vPath = nodePath.join(dir, '2.mp4');
  nodeFs.writeFileSync(vPath, Buffer.from('00000018ftypmp42', 'utf8'));
  nodeFs.writeFileSync(
    nodePath.join(dir, '2.scene-mapping.json'),
    JSON.stringify({
      scenes: [
        {
          sceneId: '0:0',
          startSec: 0,
          endSec: 20,
          focalBox: { x0: 0.6, y0: 0.2, x1: 0.8, y1: 0.5 },
        },
        {
          sceneId: '0:1',
          startSec: 20,
          endSec: 40,
        },
      ],
    }),
    'utf-8',
  );
  nodeFs.writeFileSync(
    nodePath.join(dir, '2.transcript.json'),
    JSON.stringify({
      words: [
        { text: 'Clockwork', startMs: 400, endMs: 800 },
        { text: 'arrived.', startMs: 38000, endMs: 39000 },
      ],
    }),
    'utf-8',
  );
  return { tmpDir: dir, tmpVideoPath: vPath };
});

vi.mock('../../models/repositories/pipeline-run.repository', async (orig) => ({
  ...(await orig<object>()),
  findPipelineRunById: vi.fn(async (id: string) =>
    id === '11111111-1111-4111-8111-111111111111'
      ? { id, tenantId: MVP_TENANT_ID, channelId: '22222222-2222-4222-8222-222222222222' }
      : null,
  ),
}));
vi.mock('../../models/repositories/pipeline-stage.repository', async (orig) => ({
  ...(await orig<object>()),
  findLatestCompletedAttempt: vi.fn(async (_runId: string, stage: string) => {
    if (stage === 'video_generation') {
      return { attemptNumber: 2, status: 'completed', output: { videoPath: tmpVideoPath } };
    }
    if (stage === 'publishing') {
      return { attemptNumber: 1, status: 'completed', output: { youtubeVideoId: 'yt-parent-1' } };
    }
    return null;
  }),
}));

import { runsRouter } from './runs';
import { mintVideoShareToken, verifyVideoShareToken } from '../share-token';

describe('Sprint 7 Task 5: runs.repurposeToShorts disk artifact loading', () => {
  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('loads attempt scene-mapping.json and transcript.json from disk and computes non-NaN focalBox crop', async () => {
    const caller = runsRouter.createCaller({ tenantId: MVP_TENANT_ID, userId: null, role: 'owner', identityKind: 'ops-token' });
    const res = await caller.repurposeToShorts({
      runId: '11111111-1111-4111-8111-111111111111',
      maxCandidates: 3,
      renderClips: false,
    });
    expect(res.parentYoutubeVideoId).toBe('yt-parent-1');
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0].durationSec).toBe(40);
    expect(res.candidates[0].transcriptText).toBe('Clockwork arrived.');
    expect(res.candidates[0].cropXExpression).toContain('0.7000');
    expect(res.candidates[0].cropXExpression).not.toContain('NaN');
  });

  it('scopes repurposed clip share tokens strictly to expectedClipIndex', () => {
    const { token } = mintVideoShareToken({
      tenantId: MVP_TENANT_ID,
      runId: '11111111-1111-4111-8111-111111111111',
      clipIndex: 2,
      secret: 'test-secret',
    });
    expect(
      verifyVideoShareToken({
        token,
        secret: 'test-secret',
        expectedRunId: '11111111-1111-4111-8111-111111111111',
        expectedClipIndex: 2,
      }).ok,
    ).toBe(true);
    expect(
      verifyVideoShareToken({
        token,
        secret: 'test-secret',
        expectedRunId: '11111111-1111-4111-8111-111111111111',
        expectedClipIndex: 1,
      }),
    ).toEqual({ ok: false, reason: 'Share token clip mismatch' });
  });
});
