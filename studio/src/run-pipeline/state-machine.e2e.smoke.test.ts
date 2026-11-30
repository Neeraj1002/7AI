import fs from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';

const { tmpDir, tmpVideoPath, tmpCoverPath } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('node:path') as typeof import('node:path');
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), '7ai-sm-e2e-'));
  const videoPath = nodePath.join(dir, 'short.mp4');
  const coverPath = nodePath.join(dir, 'cover.jpg');
  nodeFs.writeFileSync(videoPath, Buffer.from('00000018ftypmp42', 'utf8'));
  nodeFs.writeFileSync(coverPath, Buffer.from('ffd8ffe0', 'hex'));
  return { tmpDir: dir, tmpVideoPath: videoPath, tmpCoverPath: coverPath };
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const store = vi.hoisted(() => {
  const run = {
    id: 'run-sm-e2e-1',
    tenantId: 't1',
    channelId: 'c1',
    status: 'pending' as string,
    currentStage: 'intake' as string | null,
    briefText: 'How mechanical clocks keep time.',
    intakeParsed: null as unknown,
    creationOptions: { videoKind: 'short', targetSeconds: 30, visualSource: 'ai-stills', voice: 'alloy', audioLayer: 'none' } as Record<string, unknown>,
    lastError: null as string | null,
    profileVersionId: null as string | null,
    scriptAngle: null as unknown,
    endReason: null as string | null,
    finishedAt: null as Date | null,
  };
  const stages: Array<{ id: string; stageName: string; attemptNumber: number; status: string; input: unknown; output: unknown }> = [];
  const reviewLogs: Array<Record<string, unknown>> = [];
  let publishingReceipt: Record<string, unknown> | null = null;
  return { run, stages, reviewLogs, get publishingReceipt() { return publishingReceipt; }, set publishingReceipt(v: Record<string, unknown> | null) { publishingReceipt = v; } };
});

vi.mock('../models/prisma-client', () => ({
  prisma: {
    $transaction: async (fn: (tx: object) => unknown) =>
      fn({
        $queryRaw: async () => [],
        $queryRawUnsafe: async () => [],
        usageEvent: { findFirst: async () => null },
        pipelineStage: {
          findUnique: async ({ where }: { where: { id: string } }) =>
            store.stages.find((s) => s.id === where.id) ?? null,
          update: async () => ({}),
        },
      }),
    pipelineRun: { findMany: async () => [] },
    pipelineStage: { findFirst: async () => null, findMany: async () => [], updateMany: async () => ({ count: 1 }) },
    notification: { findFirst: async () => null, create: async () => ({ id: 'notif-1' }) },
    user: {
      findMany: async () => [{ id: 'u1', email: 'owner@example.com', role: 'owner', tenantId: 't1' }],
      findUnique: async () => ({ id: 'u1', email: 'owner@example.com', role: 'owner', tenantId: 't1', notificationSettings: {} }),
    },
  },
}));
vi.mock('../models/repositories/pipeline-run.repository', async (orig) => ({
  ...(await orig<object>()),
  findPipelineRunById: vi.fn(async () => ({ ...store.run })),
  updatePipelineRun: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
    Object.assign(store.run, patch);
    return { ...store.run };
  }),
}));
vi.mock('../models/repositories/channel.repository', async (orig) => ({
  ...(await orig<object>()),
  findChannelById: vi.fn(async () => ({
    id: 'c1',
    tenantId: 't1',
    name: 'Test Channel',
    platform: 'youtube',
    isActive: true,
    gate1Enabled: true,
    gate2Enabled: true,
    approvalGateConfig: { gate1Enabled: true, gate2Enabled: true },
    defaultVoice: 'alloy',
    styleGuide: null,
    brandAssets: { captionsEnabled: false },
    activeProfileVersionId: null,
  })),
}));
vi.mock('../models/repositories/channel-profile.repository', async (orig) => ({
  ...(await orig<object>()),
  findProfileVersionById: vi.fn(async () => null),
}));
vi.mock('../models/repositories/pipeline-stage.repository', async (orig) => ({
  ...(await orig<object>()),
  findLatestAttempt: vi.fn(async (_id: string, name: string) => {
    const matches = store.stages.filter((s) => s.stageName === name);
    return matches[matches.length - 1] ?? null;
  }),
  findLatestCompletedAttempt: vi.fn(async (_id: string, name: string) => {
    const matches = store.stages.filter((s) => s.stageName === name && s.status === 'completed');
    return matches[matches.length - 1] ?? null;
  }),
  listStagesForRun: vi.fn(async () => [...store.stages]),
  createStageAttempt: vi.fn(async (params: { pipelineRunId: string; stageName: string; attemptNumber: number; input?: unknown }) => {
    const row = { id: `st-${params.stageName}-${params.attemptNumber}`, stageName: params.stageName, attemptNumber: params.attemptNumber, status: 'running', input: params.input ?? null, output: null };
    store.stages.push(row);
    return row;
  }),
  completeStage: vi.fn(async (id: string, output: unknown) => {
    const row = store.stages.find((s) => s.id === id);
    if (row) {
      row.status = 'completed';
      row.output = output;
    }
    return row;
  }),
  failStage: vi.fn(async (id: string) => {
    const row = store.stages.find((s) => s.id === id);
    if (row) row.status = 'failed';
    return row;
  }),
  recordStageProgress: vi.fn(async () => ({})),
}));
vi.mock('../models/repositories/usage-event.repository', async (orig) => ({
  ...(await orig<object>()),
  insertUsageEvent: vi.fn(async () => ({})),
  sumUsageCostForRun: vi.fn(async () => 0),
}));
vi.mock('../models/repositories/review-log.repository', async (orig) => ({
  ...(await orig<object>()),
  insertReviewLog: vi.fn(async (row: Record<string, unknown>) => {
    const saved = { id: `rl-${store.reviewLogs.length + 1}`, ...row };
    store.reviewLogs.push(saved);
    return saved;
  }),
  listReviewLogsForRun: vi.fn(async () => [...store.reviewLogs]),
}));
vi.mock('../models/repositories/publishing-recovery.repository', async (orig) => ({
  ...(await orig<object>()),
  readPublishingReceipt: vi.fn(async () => store.publishingReceipt),
  claimPublishing: vi.fn(async () => {
    store.publishingReceipt = {
      version: 1,
      revision: 1,
      phase: 'prepared',
      followups: { finalArtifact: 'pending', thumbnail: 'pending', captions: 'pending' },
    };
    return {
      kind: 'acquired',
      token: 'tok-1',
      receipt: store.publishingReceipt,
    };
  }),
  mutatePublishingReceipt: vi.fn(async () => store.publishingReceipt ?? {}),
  renewPublishing: vi.fn(async () => undefined),
  savePublishingSession: vi.fn(async () => undefined),
  observePublishingSuccess: vi.fn(async (_runId: string, _identity: unknown, youtubeVideoId: string) => {
    store.publishingReceipt = {
      ...(store.publishingReceipt ?? {}),
      phase: 'uploaded',
      youtubeVideoId,
    };
  }),
  markFollowup: vi.fn(async () => undefined),
  completePublishingReceipt: vi.fn(async () => undefined),
  releasePublishing: vi.fn(async () => undefined),
}));
vi.mock('./preflight-gate', () => ({
  preflightGate: vi.fn(async () => null),
  preflightProviders: vi.fn(() => []),
}));
vi.mock('./budget-gate', async (orig) => ({
  ...(await orig<object>()),
  checkBudget: vi.fn(async () => ({ ok: true })),
}));
vi.mock('./parse-brief', () => ({
  parseBrief: vi.fn(async () => ({
    output: { topic: 'Mechanical Clocks', constraints: [] },
    llm: { provider: 'anthropic', model: 'stub', text: '{}', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, costUsd: '0', maxOutputTokens: 100 },
  })),
  stubParseBrief: vi.fn(),
}));
vi.mock('../agents/script-generation', async (orig) => ({
  ...(await orig<object>()),
  generateScript: vi.fn(async () => {
    const llm = { provider: 'anthropic', model: 'stub', text: '{}', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, costUsd: '0', maxOutputTokens: 100 };
    return {
      output: { scriptText: 'Gears turn the hands steadily.', captions: 'Gears turn the hands steadily.', hashtags: ['clocks'] },
      llm,
      calls: [llm],
    };
  }),
}));
vi.mock('../agents/script-review', async (orig) => ({
  ...(await orig<object>()),
  reviewScript: vi.fn(async () => {
    const llm = { provider: 'anthropic', model: 'stub', text: '{}', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, costUsd: '0', maxOutputTokens: 100 };
    return {
      output: { findings: [], promise: { status: 'fulfilled', promisedOutcome: 'Explain gears', explanation: 'Clear' } },
      llm,
      calls: [llm],
    };
  }),
}));
vi.mock('../notifications', async (orig) => ({
  ...(await orig<object>()),
  resolveNotificationRecipients: vi.fn(async () => [{ id: 'u1', email: 'owner@example.com', role: 'owner', tenantId: 't1' }]),
  composeNotificationChannel: vi.fn(async () => ({
    requestApproval: vi.fn(async () => ({ reply: 'approve', userId: 'u1', refreshGate: false })),
    sendNotification: vi.fn(async () => undefined),
  })),
}));
vi.mock('../agents/video-intelligence', async (orig) => ({
  ...(await orig<object>()),
  reviewVideo: vi.fn(async () => ({
    verdict: 'pass',
    classification: 'approved',
    rationale: 'Clean',
    multimodalRan: false,
    llm: { provider: 'anthropic', model: 'stub', text: '{}', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, costUsd: '0', maxOutputTokens: 100 },
  })),
}));
vi.mock('../agents/publishing', async (orig) => ({
  ...(await orig<object>()),
  generatePublishingMetadata: vi.fn(async () => ({
    metadata: { title: 'Mechanical Clocks', description: 'How gears keep time.', tags: ['clocks'] },
    llm: { provider: 'anthropic', model: 'stub', text: '{}', stopReason: 'end_turn', usage: { inputTokens: 1, outputTokens: 1 }, costUsd: '0', maxOutputTokens: 100 },
  })),
  uploadVideoWithSession: vi.fn(async () => ({ youtubeVideoId: 'yt-e2e-1', url: 'https://youtu.be/yt-e2e-1' })),
  extractCoverFrame: vi.fn(async () => tmpCoverPath),
  setThumbnail: vi.fn(async () => undefined),
  uploadCaptions: vi.fn(async () => ({ captionId: 'cap-1' })),
}));

import {
  runIntakeStage,
  runScriptGenerationStage,
  runScriptReviewStage,
  runGate1Stage,
  runVideoReviewStage,
  runGate2Stage,
  runPublishingStage,
} from './state-machine';

describe('Sprint 7 Task 6: state-machine E2E stage transitions with stub providers', () => {
  it('drives intake -> script -> review -> gate1 -> video_review -> gate2 -> publishing cleanly', async () => {
    const r1 = await runIntakeStage(store.run.id);
    expect(r1.currentStage).toBe('script_generation');

    const r2 = await runScriptGenerationStage(store.run.id);
    expect(r2.currentStage).toBe('script_review');

    const r3 = await runScriptReviewStage(store.run.id);
    expect(r3.currentStage).toBe('gate1');

    const r4 = await runGate1Stage(store.run.id);
    expect(r4.currentStage).toBe('video_generation');

    // Simulate completed video_generation output for video_review -> gate2 -> publishing
    store.stages.push({
      id: 'st-vg-1',
      stageName: 'video_generation',
      attemptNumber: 1,
      status: 'completed',
      input: null,
      output: { videoPath: tmpVideoPath, durationSeconds: 12, aspectRatio: '9:16', plan: { visualSource: 'ai-stills' } },
    });
    store.run.currentStage = 'video_review';

    const r5 = await runVideoReviewStage(store.run.id);
    expect(r5.currentStage).toBe('gate2');

    const r6 = await runGate2Stage(store.run.id);
    expect(r6.currentStage).toBe('publishing');

    const r7 = await runPublishingStage(store.run.id);
    expect(r7.currentStage).toBe('analytics');
  });
});
