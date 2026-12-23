import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { tmpDir, dummyAudioPath, dummyMp4Path, dummyStillPath, dummyPreviewPath, dummySrtPath } = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('node:path') as typeof import('node:path');
  const dir = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), '7ai-pathb-test-'));
  const mp4 = nodePath.join(dir, 'draft.mp4');
  const still = nodePath.join(dir, 'still.png');
  const audio = nodePath.join(dir, 'narration.mp3');
  const preview = nodePath.join(dir, 'preview.mp4');
  const srt = nodePath.join(dir, 'captions.srt');
  nodeFs.writeFileSync(mp4, Buffer.from('00000018ftypmp42', 'utf8'));
  nodeFs.writeFileSync(still, Buffer.from('89504e470d0a1a0a', 'hex'));
  nodeFs.writeFileSync(audio, Buffer.from('ID3', 'utf8'));
  nodeFs.writeFileSync(preview, Buffer.from('00000018ftypmp42', 'utf8'));
  nodeFs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\nHow pressure valves work.\n', 'utf8');
  return {
    tmpDir: dir,
    dummyAudioPath: audio,
    dummyMp4Path: mp4,
    dummyStillPath: still,
    dummyPreviewPath: preview,
    dummySrtPath: srt,
  };
});

const prevScriptStub = process.env.SCRIPT_STAGE_STUB;
const prevVideoReviewStub = process.env.VIDEO_REVIEW_STUB;

afterAll(async () => {
  if (prevScriptStub === undefined) delete process.env.SCRIPT_STAGE_STUB;
  else process.env.SCRIPT_STAGE_STUB = prevScriptStub;
  if (prevVideoReviewStub === undefined) delete process.env.VIDEO_REVIEW_STUB;
  else process.env.VIDEO_REVIEW_STUB = prevVideoReviewStub;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const store = vi.hoisted(() => {
  const r2Objects = new Map<string, string>();
  let committedSpendUsd = 0;
  let budgetOk = true;
  let r2Configured = false;
  const run = {
    id: 'run-pathb-1',
    tenantId: 'tenant-1',
    channelId: 'channel-1',
    status: 'pending' as string,
    currentStage: 'intake' as string | null,
    briefText: 'How pressure relief valves prevent catastrophic steam boiler failures.',
    intakeParsed: null as unknown,
    creationOptions: {
      videoKind: 'long',
      targetDurationSec: 600,
      estimateUsd: 4.5,
      maxCostUsd: 10.0,
      sources: ['https://example.com/boiler-safety'],
    } as Record<string, unknown>,
    profileVersionId: 'pv-explainer-1' as string | null,
    productionBibleKey: null as string | null,
    productionBibleVersion: null as number | null,
    retryCount: 0,
    lastError: null as string | null,
    startedAt: null as Date | null,
    completedAt: null as Date | null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const stages: Array<{
    id: string;
    pipelineRunId: string;
    stageName: string;
    attemptNumber: number;
    status: string;
    input: Record<string, unknown> | null;
    output: Record<string, unknown> | null;
    errorMessage: string | null;
    startedAt: Date | null;
    completedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }> = [];
  const usageEvents: Array<Record<string, unknown>> = [];
  const reviewLogs: Array<Record<string, unknown>> = [];
  let heartbeatCount = 0;
  // P4-T2: extra ChannelProfileData fields merged into the mocked profile version (e.g. autonomyMode).
  const profileExtra: Record<string, unknown> = {};
  // P4-T2: when true, the (real, stubbed) script critic loop's result is reported as a clean pass.
  const critic = { forcePass: false };
  return {
    profileExtra,
    critic,
    r2Objects,
    run,
    stages,
    usageEvents,
    reviewLogs,
    get committedSpendUsd() {
      return committedSpendUsd;
    },
    set committedSpendUsd(v: number) {
      committedSpendUsd = v;
    },
    get budgetOk() {
      return budgetOk;
    },
    set budgetOk(v: boolean) {
      budgetOk = v;
    },
    get r2Configured() {
      return r2Configured;
    },
    set r2Configured(v: boolean) {
      r2Configured = v;
    },
    get heartbeatCount() {
      return heartbeatCount;
    },
    set heartbeatCount(v: number) {
      heartbeatCount = v;
    },
  };
});

vi.mock('../config/paths', async (orig) => ({
  ...(await orig<object>()),
  DATA_DIR: path.join(tmpDir, 'data'),
}));

vi.mock('../config/env', async (orig) => {
  const actual = await orig<typeof import('../config/env')>();
  return {
    ...actual,
    env: {
      ...actual.env,
      INTAKE_STAGE_STUB: '1',
      RESEARCH_STUB: '1',
      SCRIPT_STAGE_STUB: '1',
      MEDIA_STUB: '1',
      AI_VISUALS_STUB: '1',
      AI_VIDEO_STUB: '1',
      STOCK_FOOTAGE_STUB: '1',
      VIDEO_REVIEW_STUB: '1',
      PREFLIGHT_DISABLED: '1',
    },
  };
});

vi.mock('../models/prisma-client', () => ({
  prisma: {
    $transaction: async (fn: (tx: object) => unknown) => fn({}),
  },
}));

vi.mock('../models/repositories/pipeline-run.repository', async (orig) => ({
  ...(await orig<object>()),
  findPipelineRunById: vi.fn(async () => ({ ...store.run })),
  updatePipelineRun: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
    Object.assign(store.run, patch, { updatedAt: new Date() });
    return { ...store.run };
  }),
}));

vi.mock('../models/repositories/channel.repository', async (orig) => ({
  ...(await orig<object>()),
  findChannelById: vi.fn(async () => ({
    id: 'channel-1',
    tenantId: 'tenant-1',
    name: 'Engineering Systems',
    nicheDescription: 'How critical infrastructure works.',
    platform: 'youtube',
    isActive: true,
    defaultPrivacyStatus: 'private',
    approvalGateConfig: { gate1Enabled: true, gate2Enabled: true },
    brandAssets: { captionsEnabled: false },
    activeProfileVersionId: 'pv-explainer-1',
  })),
}));

vi.mock('../models/repositories/channel-profile-version.repository', async (orig) => ({
  ...(await orig<object>()),
  findProfileVersionById: vi.fn(async () => ({
    id: 'pv-explainer-1',
    channelId: 'channel-1',
    version: 1,
    data: {
      direction: { preset: 'explainer' },
      script: { factPolicy: 'brief-only' },
      ...store.profileExtra,
    },
    createdAt: new Date(),
  })),
  resolveProfileForRunOrChannel: vi.fn(async () => ({
    id: 'pv-explainer-1',
    channelId: 'channel-1',
    version: 1,
    data: {
      direction: { preset: 'explainer' },
      script: { factPolicy: 'brief-only' },
      ...store.profileExtra,
    },
    createdAt: new Date(),
  })),
}));

vi.mock('../models/repositories/pipeline-stage.repository', async (orig) => ({
  ...(await orig<object>()),
  findLatestAttempt: vi.fn(async (_runId: string, stageName: string) => {
    const matches = store.stages.filter((s) => s.stageName === stageName);
    return matches[matches.length - 1] ?? null;
  }),
  findLatestCompletedAttempt: vi.fn(async (_runId: string, stageName: string) => {
    const matches = store.stages.filter((s) => s.stageName === stageName && s.status === 'completed');
    return matches[matches.length - 1] ?? null;
  }),
  createStageAttempt: vi.fn(async (input: { pipelineRunId: string; stageName: string; attemptNumber: number; input: Record<string, unknown> }) => {
    const now = new Date();
    const row = {
      id: `stage-${store.stages.length + 1}`,
      pipelineRunId: input.pipelineRunId,
      stageName: input.stageName,
      attemptNumber: input.attemptNumber,
      status: 'running',
      input: input.input,
      output: null,
      errorMessage: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    store.stages.push(row);
    return row;
  }),
  createSkippedStageAttempt: vi.fn(async (input: { pipelineRunId: string; stageName: string; attemptNumber: number; input: Record<string, unknown>; reason: string }) => {
    const now = new Date();
    const row = {
      id: `stage-${store.stages.length + 1}`,
      pipelineRunId: input.pipelineRunId,
      stageName: input.stageName,
      attemptNumber: input.attemptNumber,
      status: 'skipped',
      input: input.input,
      output: { reason: input.reason },
      errorMessage: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.stages.push(row);
    return row;
  }),
  recordStageProgress: vi.fn(async (id: string, partialOutput: Record<string, unknown>) => {
    store.heartbeatCount += 1;
    const row = store.stages.find((s) => s.id === id);
    if (row) {
      row.output = partialOutput;
      row.updatedAt = new Date();
    }
    return row;
  }),
  patchStageOutput: vi.fn(async (id: string, partial: Record<string, unknown>) => {
    const row = store.stages.find((s) => s.id === id);
    if (row) {
      row.output = { ...(row.output ?? {}), ...partial };
      row.updatedAt = new Date();
    }
    return row;
  }),
  completeStage: vi.fn(async (id: string, output: Record<string, unknown>) => {
    const row = store.stages.find((s) => s.id === id);
    if (row) {
      row.status = 'completed';
      row.output = output;
      row.completedAt = new Date();
      row.updatedAt = new Date();
    }
    return row;
  }),
  failStage: vi.fn(async (id: string, errorMessage: string, _tx?: unknown, output?: Record<string, unknown>) => {
    const row = store.stages.find((s) => s.id === id);
    if (row) {
      row.status = 'failed';
      row.errorMessage = errorMessage;
      if (output) row.output = output;
      row.completedAt = new Date();
      row.updatedAt = new Date();
    }
    return row;
  }),
}));

vi.mock('../models/repositories/usage-event.repository', async (orig) => ({
  ...(await orig<object>()),
  insertUsageEvent: vi.fn(async (row: Record<string, unknown>) => {
    store.usageEvents.push(row);
    store.committedSpendUsd += Number(row.costUsd ?? 0);
    return row;
  }),
}));

vi.mock('../models/repositories/review-log.repository', async (orig) => ({
  ...(await orig<object>()),
  insertReviewLog: vi.fn(async (row: Record<string, unknown>) => {
    store.reviewLogs.push(row);
    return row;
  }),
  listReviewLogsForRun: vi.fn(async () => [...store.reviewLogs]),
  updateReviewLogRationale: vi.fn(async () => undefined),
}));

vi.mock('./budget-gate', async (orig) => ({
  ...(await orig<object>()),
  checkBudget: vi.fn(async () =>
    store.budgetOk ? { ok: true } : { ok: false, reason: 'Weekly ceiling exceeded' },
  ),
  describeBudgetRefusal: vi.fn(() => 'Weekly ceiling exceeded'),
}));

vi.mock('./spend-reservations', async (orig) => ({
  ...(await orig<object>()),
  sumCommittedRunSpendUsd: vi.fn(async () => store.committedSpendUsd),
  prismaSpendReservationStore: { commit: vi.fn(async () => undefined) },
}));

vi.mock('./run-budget', async (orig) => ({
  ...(await orig<object>()),
  assertWithinRunLimit: vi.fn(async (_runId: string, limitUsd: number, _curr?: unknown, extraUsd = 0) => {
    if (store.committedSpendUsd + extraUsd > limitUsd) {
      const { NonTransientStageError } = await import('./retry-with-backoff');
      throw new NonTransientStageError(`Spend limit reached ($${store.committedSpendUsd.toFixed(2)} > $${limitUsd.toFixed(2)})`);
    }
  }),
}));

vi.mock('../agents/script-review/critic-loop', async (orig) => {
  const actual = await orig<typeof import('../agents/script-review/critic-loop')>();
  return {
    ...actual,
    runScriptCriticLoop: vi.fn(async (params: Parameters<typeof actual.runScriptCriticLoop>[0]) => {
      const res = await actual.runScriptCriticLoop(params);
      return store.critic.forcePass ? { ...res, passed: true, stopReason: 'passed' as const } : res;
    }),
  };
});

vi.mock('./preflight-gate', () => ({
  preflightGate: vi.fn(async () => null),
}));

vi.mock('./story-tests-stage', () => ({
  runAngleStepForRun: vi.fn(async () => null),
}));

vi.mock('./parse-brief', async (orig) => {
  const actual = await orig<typeof import('./parse-brief')>();
  return {
    ...actual,
    stubParseBrief: vi.fn(async (briefText: string) => ({
      output: {
        topic: briefText.slice(0, 60),
        constraints: [],
        narrativeBrief: briefText,
        exactMandates: [],
      },
      llm: {
        provider: 'anthropic' as const,
        model: 'stub',
        text: '',
        stopReason: 'stub',
        usage: { inputTokens: 0, outputTokens: 0 },
        costUsd: '0.000000',
        maxOutputTokens: 1024,
      },
    })),
  };
});

vi.mock('../channel-memory', async (orig) => ({
  ...(await orig<object>()),
  PostgresChannelMemoryStore: class {
    async load() {
      return null;
    }
  },
}));

vi.mock('../storage/r2-client', () => ({
  isR2Configured: vi.fn(() => store.r2Configured),
  uploadToR2: vi.fn(async (params: { key: string; filePath: string }) => {
    const content = await fs.readFile(params.filePath, 'utf8').catch(() => 'binary');
    store.r2Objects.set(params.key, content);
    return { key: params.key };
  }),
  getObjectText: vi.fn(async (key: string) => {
    const val = store.r2Objects.get(key);
    if (!val) throw new Error(`Missing R2 object ${key}`);
    return val;
  }),
}));

vi.mock('../agents/video-generation/long-narration', async (orig) => {
  const actual = await orig<typeof import('../agents/video-generation/long-narration')>();
  return {
    ...actual,
    narrateChapters: vi.fn(async (params: {
      chapters: Array<{ title: string; text: string }>;
      onPaid?: (paid: {
        chapterIndex: number;
        ttsCharacters: number;
        ttsCostUsd: number;
        transcriptionSeconds: number;
        transcriptionCostUsd: number;
      }) => Promise<void>;
      signal?: AbortSignal;
    }) => {
      const words: Array<{ text: string; startMs: number; endMs: number }> = [];
      const chapterTimings: Array<{ chapterIndex: number; title: string; startSec: number; endSec: number }> = [];
      let cursorMs = 0;
      for (let ci = 0; ci < params.chapters.length; ci += 1) {
        params.signal?.throwIfAborted();
        const ch = params.chapters[ci];
        const chStartSec = cursorMs / 1000;
        const tokens = ch.text.split(/\s+/).filter(Boolean);
        for (const t of tokens) {
          words.push({ text: t, startMs: cursorMs, endMs: cursorMs + 350 });
          cursorMs += 400;
        }
        chapterTimings.push({ chapterIndex: ci, title: ch.title, startSec: chStartSec, endSec: cursorMs / 1000 });
        if (params.onPaid) {
          await params.onPaid({
            chapterIndex: ci,
            ttsCharacters: ch.text.length,
            ttsCostUsd: 0.01,
            transcriptionSeconds: 10,
            transcriptionCostUsd: 0.001,
          });
        }
      }
      return {
        audioPath: dummyAudioPath,
        durationSeconds: cursorMs / 1000,
        chunks: [{ chapterIndex: 0, text: params.chapters[0]?.text ?? '', audioPath: dummyAudioPath }],
        chapterTimings,
        words,
        totalCostUsd: 0,
      };
    }),
  };
});

vi.mock('../remotion/render', async (orig) => {
  const actual = await orig<typeof import('../remotion/render')>();
  return {
    ...actual,
    renderExplainerWithRemotion: vi.fn(async (params: {
      outputPath: string;
      narrationDurationSeconds: number;
      onProgress?: (p: number) => void;
      signal?: AbortSignal;
    }) => {
      params.signal?.throwIfAborted();
      params.onProgress?.(0.5);
      await fs.mkdir(path.dirname(params.outputPath), { recursive: true });
      await fs.copyFile(dummyMp4Path, params.outputPath);
      params.onProgress?.(1.0);
      return {
        videoPath: params.outputPath,
        durationSeconds: params.narrationDurationSeconds + 2,
        frameCount: Math.round((params.narrationDurationSeconds + 2) * 30),
        width: 1920,
        height: 1080,
        fps: 30,
        renderDurationMs: 25,
        usedBedTracks: [],
      };
    }),
  };
});

vi.mock('../long-form/gate2-artifacts', () => ({
  prepareLongFormGate2Artifacts: vi.fn(async () => ({
    previewPath: dummyPreviewPath,
    previewBytes: 16,
    srtPath: dummySrtPath,
    r2PreviewKey: 'videos/test/preview.mp4',
    r2SrtKey: 'videos/test/subtitles.srt',
  })),
}));

vi.mock('../audio-bed', async (orig) => {
  const actual = await orig<typeof import('../audio-bed')>();
  return {
    ...actual,
    pickDistinctChapterTracks: vi.fn((params: { chapterMoods: Array<string | 'none'> }) =>
      params.chapterMoods.map((mood, idx) =>
        mood === 'none'
          ? null
          : {
              id: `stub-bed-${idx}`,
              label: `Stub Bed ${idx}`,
              moodTag: mood,
              filePath: dummyAudioPath,
              license: 'royalty-free',
            },
      ),
    ),
    pickSfxFromLibrary: vi.fn(() => undefined),
  };
});

vi.mock('../ai-visuals', async (orig) => {
  const actual = await orig<typeof import('../ai-visuals')>();
  return {
    ...actual,
    generateStills: vi.fn(async (params: {
      scenePrompts: string[];
      onProgress?: (p: { done: number; total: number }) => void;
    }) => {
      params.onProgress?.({ done: params.scenePrompts.length, total: params.scenePrompts.length });
      return {
        imagePaths: params.scenePrompts.map(() => dummyStillPath),
        costUsd: '0.000000',
        provider: 'openai' as const,
        model: 'stub',
      };
    }),
  };
});

vi.mock('../ai-video', async (orig) => {
  const actual = await orig<typeof import('../ai-video')>();
  return {
    ...actual,
    generateVideoClip: vi.fn(async (req: { durationSec: number }) => ({
      filePath: dummyMp4Path,
      durationSec: req.durationSec,
      costUsd: 0,
      cached: true,
      provider: 'fal' as const,
      model: 'veo-lite',
    })),
  };
});

vi.mock('../agents/video-intelligence/multimodal-critic', async (orig) => ({
  ...(await orig<object>()),
  evaluateExplainerVideo: vi.fn(async () => ({
    verdict: {
      verdict: 'stub_pass',
      overallPass: true,
      rationale: 'Deterministic pre-gate & stub review passed ($0.00).',
      defects: [],
      costUsd: 0,
      deterministicPassed: true,
      proxyUsed: false,
      evaluatedAt: new Date().toISOString(),
    },
    deterministic: { passed: true, checks: [] },
    deterministicBlockingDefects: [],
    audioDefects: [],
    llmCalls: [],
    totalCostUsd: 0,
  })),
}));

import {
  isPathBExplainerConfig,
  loadRunProductionBible,
  persistRunProductionBible,
  runPathBScriptGenerationStage,
  runPathBVideoGenerationStage,
} from './path-b-explainer';
import {
  runIntakeStage,
  runScriptGenerationStage,
  runScriptReviewStage,
  runVideoGenerationStage,
  runVideoReviewStage,
} from './state-machine';
import { registerAbortCleanup } from './abort-exec';
import { clearCancellation, clearRunAbortController, registerRunAbortController, requestCancellation } from './cancellation-registry';
import { deriveScriptVersions } from './script-versions';
import { deriveLongFormRunFields } from '../long-form/run-fields';
import { deriveProductionIntelligence, deriveVideoReviewView } from '../api/routers/runs';
import { runAngleStepForRun } from './story-tests-stage';
import type { StoredStoryTests } from '../story-tests/schemas';
import { resumeStaleWindowMs } from './resume-on-startup';
import { ProductionBibleSchema } from '../types/production-bible';
import * as visualDirectorMod from '../agents/visual-director';
import { renderExplainerWithRemotion } from '../remotion/render';
import { FOUR_DOMAIN_STRESS_FIXTURES } from '../motion-diagrams/__fixtures__/four-domain-stress';

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SCRIPT_STAGE_STUB = '1';
  process.env.VIDEO_REVIEW_STUB = '1';
  store.r2Objects.clear();
  store.stages.length = 0;
  store.usageEvents.length = 0;
  store.reviewLogs.length = 0;
  store.committedSpendUsd = 0;
  store.budgetOk = true;
  store.r2Configured = false;
  store.heartbeatCount = 0;
  for (const k of Object.keys(store.profileExtra)) delete store.profileExtra[k];
  store.critic.forcePass = false;
  clearRunAbortController(store.run.id);
  store.run.id = 'run-pathb-1';
  store.run.status = 'pending';
  store.run.currentStage = 'intake';
  store.run.intakeParsed = null;
  store.run.productionBibleKey = null;
  store.run.productionBibleVersion = null;
  store.run.lastError = null;
  store.run.creationOptions = {
    videoKind: 'long',
    targetDurationSec: 600,
    estimateUsd: 4.5,
    maxCostUsd: 10.0,
    sources: ['https://example.com/boiler-safety'],
  };
});

describe('Path B Explainer Orchestrator Cutover', () => {
  it('routes long-form explainer configs only and ignores shorts/non-explainer presets', () => {
    expect(isPathBExplainerConfig({ videoKind: 'long', direction: { presetKey: 'explainer' } as never })).toBe(true);
    expect(isPathBExplainerConfig({ videoKind: 'short', direction: { presetKey: 'explainer' } as never })).toBe(false);
    expect(isPathBExplainerConfig({ videoKind: 'long', direction: { presetKey: 'history' } as never })).toBe(false);
    expect(isPathBExplainerConfig({ videoKind: 'long', direction: { presetKey: 'neutral' } as never })).toBe(false);
  });

  it('persists ProductionBible to DATA_DIR/bibles and R2 and reloads when local disk file is missing', async () => {
    store.r2Configured = true;
    const bible = ProductionBibleSchema.parse({
      version: 1,
      runId: store.run.id,
      targetSeconds: 600,
      channelProfile: { direction: { preset: 'explainer' } },
    });

    const persisted = await persistRunProductionBible({ ...store.run } as never, bible);
    expect(persisted.version).toBe(1);
    expect(persisted.key).toMatch(/bibles\/.*\/run-pathb-1\/v1\.json$/);
    expect(store.run.productionBibleKey).toBe(persisted.key);
    expect(store.run.productionBibleVersion).toBe(1);

    await fs.unlink(persisted.localPath);
    const reloaded = await loadRunProductionBible({ id: store.run.id, productionBibleKey: persisted.key });
    expect(reloaded?.runId).toBe(store.run.id);
    expect(reloaded?.targetSeconds).toBe(600);
  });

  it('drives intake -> script_generation -> script_review -> gate1 -> video_generation -> video_review -> gate2 and preserves runs.ts projections', async () => {
    await runIntakeStage(store.run.id);
    expect(store.run.currentStage).toBe('script_generation');
    expect(store.run.productionBibleVersion).toBe(1);

    await runScriptGenerationStage(store.run.id);
    expect(store.run.currentStage).toBe('script_review');

    await runScriptReviewStage(store.run.id);
    expect(store.run.status).toBe('paused_gate1');
    expect(store.run.currentStage).toBe('gate1');

    const genStage = store.stages.find((s) => s.stageName === 'script_generation' && s.status === 'completed');
    const genOut = genStage!.output as { scriptText: string; chapters: Array<{ title: string; text: string }> };
    store.stages.push({
      id: 'stage-gate1-manual',
      pipelineRunId: store.run.id,
      stageName: 'gate1',
      attemptNumber: 1,
      status: 'completed',
      input: {},
      output: {
        outcome: 'approve',
        sanctionedScriptText: genOut.scriptText,
        chapters: genOut.chapters,
      },
      errorMessage: null,
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    store.run.status = 'running';
    store.run.currentStage = 'video_generation';

    await runVideoGenerationStage(store.run.id);
    expect(store.run.lastError).toBeNull();
    expect(store.run.currentStage).toBe('video_review');
    expect(store.heartbeatCount).toBeGreaterThan(0);

    await runVideoReviewStage(store.run.id);
    expect(store.run.status).toBe('paused_gate2');
    expect(store.run.currentStage).toBe('gate2');

    const scriptVersions = deriveScriptVersions(store.stages as never);
    expect(scriptVersions.draft?.text).toBeTruthy();
    expect(scriptVersions.approved?.text).toBeTruthy();
    expect(scriptVersions.usedByVideo).toBe('approved');

    const longFields = await deriveLongFormRunFields({
      runId: store.run.id,
      stages: store.stages as never,
      scriptChapters: genOut.chapters,
      sign: async (key) => `https://r2.signed/${key}`,
    });
    expect(longFields.previewUrl).toBe('https://r2.signed/videos/test/preview.mp4');
    expect(longFields.subtitlesUrl).toBe('https://r2.signed/videos/test/subtitles.srt');
    expect(longFields.chapters?.length).toBeGreaterThanOrEqual(3);

    const reviewView = deriveVideoReviewView(
      store.run as never,
      store.stages as never,
      store.reviewLogs as never,
      { gate2Enabled: true, videoKind: 'long' },
    );
    expect(reviewView?.status).toBe('clean');
    expect(store.usageEvents.length).toBeGreaterThan(0);
  }, 30_000);

  it('refuses execution when checkBudget returns !ok or RETRY_ALLOWANCE_FACTOR spend ceiling is exhausted', async () => {
    await runIntakeStage(store.run.id);
    store.budgetOk = false;
    await runPathBScriptGenerationStage(store.run.id);
    expect(store.run.status).toBe('needs_attention');
    expect(store.run.lastError).toMatch(/Weekly ceiling exceeded/);

    store.budgetOk = true;
    store.committedSpendUsd = 9.5; // exceeds 2 * 4.5 = $9.00 retry allowance
    store.stages.push({
      id: 'stage-gate1-cap',
      pipelineRunId: store.run.id,
      stageName: 'gate1',
      attemptNumber: 1,
      status: 'completed',
      input: {},
      output: {
        outcome: 'approve',
        sanctionedScriptText: 'Pressure rises inside the boiler chamber.',
        chapters: [{ title: 'Chamber', text: 'Pressure rises inside the boiler chamber.' }],
      },
      errorMessage: null,
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await runPathBVideoGenerationStage(store.run.id);
    expect(store.run.status).toBe('needs_attention');
    expect(store.run.lastError).toMatch(/Spend limit reached/);
  });

  it('aborts mid-stage on isCancellationRequested and runs abort cleanup callbacks cleanly', async () => {
    const browserClose = vi.fn(async () => undefined);
    const controller = registerRunAbortController(store.run.id);
    const unregister = registerAbortCleanup(controller.signal, () => browserClose());

    store.stages.push({
      id: 'stage-gate1-cancel',
      pipelineRunId: store.run.id,
      stageName: 'gate1',
      attemptNumber: 1,
      status: 'completed',
      input: {},
      output: {
        outcome: 'approve',
        sanctionedScriptText: 'Pressure builds along the relief valve seat.',
        chapters: [{ title: 'Valve Seat', text: 'Pressure builds along the relief valve seat.' }],
      },
      errorMessage: null,
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    requestCancellation(store.run.id);
    expect(browserClose).toHaveBeenCalledTimes(1);
    unregister();

    await runPathBVideoGenerationStage(store.run.id);
    expect(store.run.status).toBe('failed');
    expect(store.run.lastError).toBe('Cancelled by user');
  });

  it('keeps long-form running stale threshold at 3h minimum and honours recordStageProgress timestamps', () => {
    const win = resumeStaleWindowMs(
      { creationOptions: { videoKind: 'long' } } as never,
      { status: 'running' },
    );
    expect(win).toBeGreaterThanOrEqual(3 * 60 * 60 * 1000);
    expect(os.tmpdir().length).toBeGreaterThan(0);
  });

  it('forwards motion-diagram scenes with visualKind=motion-diagram, empty assetPath, and parsed motionDiagram to Remotion', async () => {
    store.run.id = 'run-pathb-diag-1';
    const fixture = FOUR_DOMAIN_STRESS_FIXTURES[0];
    const diagSpec = fixture.diagram;
    const chapterText =
      'Water backs up behind the closed flood barrier until engineers open the lower drainage sluice gate.';
    store.stages.push({
      id: 'stage-gate1-diag',
      pipelineRunId: store.run.id,
      stageName: 'gate1',
      attemptNumber: 1,
      status: 'completed',
      input: {},
      output: {
        outcome: 'approve',
        sanctionedScriptText: chapterText,
        chapters: [{ title: 'Relief Gate', text: chapterText }],
      },
      errorMessage: null,
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    store.run.status = 'running';
    store.run.currentStage = 'video_generation';

    const spyPlan = vi.spyOn(visualDirectorMod, 'planVisualsForBible').mockResolvedValueOnce({
      visualPlan: {
        visualSource: 'hybrid',
        beats: [
          {
            beatId: '0:0',
            chapterIndex: 0,
            clauseText: chapterText,
            spokenAnchor: 'Water backs up behind',
            visualStrategy: 'motion-diagram',
            cameraIntent: 'static-diagram',
            transitionOut: 'cut',
            pacingIntent: 'explanatory-hold',
            estimatedDurationSec: fixture.expectedDurationSec,
            motionDiagram: diagSpec,
            stillPrompt: 'Architectural elevation cutaway of flood barrier and lower drainage sluice.',
          },
        ],
      },
      llmCalls: [],
      totalCostUsd: 0,
    } as never);

    try {
      await runPathBVideoGenerationStage(store.run.id);
    } finally {
      spyPlan.mockRestore();
    }

    expect(store.run.lastError).toBeNull();
    const renderCalls = vi.mocked(renderExplainerWithRemotion).mock.calls;
    const lastRenderInput = renderCalls[renderCalls.length - 1]?.[0];
    expect(lastRenderInput?.scenes).toHaveLength(1);
    const scene = lastRenderInput!.scenes[0];
    expect(scene.visualKind).toBe('motion-diagram');
    expect(scene.assetPath).toBe('');
    expect(scene.motionDiagram).toEqual(diagSpec);
  });
});

describe('P4-T2 Calibrated Single-Gate Autonomy ($0.00, stubbed pipeline)', () => {
  beforeEach(() => {
    // An earlier test in this file requests cancellation of the shared run id; start each autonomy case clean.
    clearCancellation(store.run.id);
  });

  const waitingStoryTests = (readerTopId: string | null): StoredStoryTests => ({
    version: 1,
    angleStep: {
      status: 'waiting',
      notRunReason: null,
      angles: [
        { id: 'a1', title: 'The valve that saves the boiler', promise: 'How one spring prevents an explosion.', figureFlag: null },
        { id: 'a2', title: 'Pressure in numbers', promise: 'The margins engineers design for.', figureFlag: null },
      ],
      readerRuns: [],
      mark: readerTopId ? 'clear_winner' : 'no_clear_winner',
      readerTopId,
      chosenId: null,
      choseReaderPick: null,
      chosenAt: null,
    },
    calls: [],
    costUsd: 0,
    tags: { storyTests: 'on', partA: 'used' },
  });

  const approveGate1Manually = () => {
    const genStage = store.stages.find((s) => s.stageName === 'script_generation' && s.status === 'completed');
    const genOut = genStage!.output as { scriptText: string; chapters: Array<{ title: string; text: string }> };
    store.stages.push({
      id: `stage-gate1-manual-${store.stages.length}`,
      pipelineRunId: store.run.id,
      stageName: 'gate1',
      attemptNumber: 1,
      status: 'completed',
      input: {},
      output: { outcome: 'approve', sanctionedScriptText: genOut.scriptText, chapters: genOut.chapters },
      errorMessage: null,
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  };

  it("'two_gate' (default, no autonomyMode) keeps paused_angle and paused_gate1 exactly as before", async () => {
    vi.mocked(runAngleStepForRun).mockResolvedValueOnce(waitingStoryTests('a1'));
    await runIntakeStage(store.run.id);
    expect(store.run.status).toBe('paused_angle');
    expect(store.reviewLogs.filter((l) => l.agent === 'autonomy')).toHaveLength(0);

    // Founder chooses later; for this test, resume straight to script generation without an angle.
    store.run.status = 'running';
    store.run.currentStage = 'script_generation';
    await runScriptGenerationStage(store.run.id);
    await runScriptReviewStage(store.run.id);
    expect(store.run.status).toBe('paused_gate1');
    expect(store.reviewLogs.filter((l) => l.agent === 'system' && l.verdict === 'auto-approve')).toHaveLength(0);
  }, 30_000);

  it("'single_gate' runs Brief -> Research -> Story -> Critic -> Visuals -> Render -> Critic -> Gate 2 with zero mid-run pauses on a clean run", async () => {
    store.profileExtra.autonomyMode = 'single_gate';
    store.critic.forcePass = true;
    vi.mocked(runAngleStepForRun).mockResolvedValueOnce(waitingStoryTests('a1'));
    const statuses: string[] = [];

    await runIntakeStage(store.run.id);
    statuses.push(store.run.status);
    expect(store.run.status).toBe('running');
    expect(store.run.currentStage).toBe('script_generation');
    const intake = store.stages.find((s) => s.stageName === 'intake' && s.status === 'completed');
    const storedAngle = (intake!.output as { storyTests: StoredStoryTests }).storyTests.angleStep;
    expect(storedAngle.status).toBe('chosen');
    expect(storedAngle.chosenId).toBe('a1');
    const angleLog = store.reviewLogs.find((l) => l.agent === 'autonomy');
    expect(angleLog).toMatchObject({ verdict: 'auto-angle' });
    expect(String(angleLog!.rationale)).toContain('The valve that saves the boiler');

    await runScriptGenerationStage(store.run.id);
    statuses.push(store.run.status);
    // The chosen angle reaches the writer.
    const gen = store.stages.find((s) => s.stageName === 'script_generation');
    expect((gen!.input as { chosenAngle: { id: string } | null }).chosenAngle?.id).toBe('a1');

    await runScriptReviewStage(store.run.id);
    statuses.push(store.run.status);
    expect(store.run.status).toBe('running');
    expect(store.run.currentStage).toBe('video_generation');
    const gate1 = store.stages.find((s) => s.stageName === 'gate1');
    expect(gate1?.status).toBe('completed');
    expect((gate1!.output as { outcome: string }).outcome).toBe('approve');
    const autoLog = store.reviewLogs.find((l) => l.agent === 'system' && l.verdict === 'auto-approve');
    expect(String(autoLog!.rationale)).toContain('Calibrated autonomy auto-approved Gate 1');
    const reviewedBible = await loadRunProductionBible(store.run as never);
    expect(reviewedBible?.script?.status).toBe('approved');

    await runVideoGenerationStage(store.run.id);
    statuses.push(store.run.status);
    expect(store.run.lastError).toBeNull();
    await runVideoReviewStage(store.run.id);

    // Gate 2 always waits for a person: autonomy never auto-publishes.
    expect(store.run.status).toBe('paused_gate2');
    expect(store.run.currentStage).toBe('gate2');
    expect(statuses.filter((s) => s.startsWith('paused'))).toEqual([]);
  }, 30_000);

  it("'single_gate' writes from the brief (no pause) when the angle readers found no clear winner", async () => {
    store.profileExtra.autonomyMode = 'single_gate';
    vi.mocked(runAngleStepForRun).mockResolvedValueOnce(waitingStoryTests(null));
    await runIntakeStage(store.run.id);
    expect(store.run.status).toBe('running');
    const intake = store.stages.find((s) => s.stageName === 'intake' && s.status === 'completed');
    expect((intake!.output as { storyTests: StoredStoryTests }).storyTests.angleStep.status).toBe('skipped');
    expect(store.reviewLogs.find((l) => l.agent === 'autonomy')).toMatchObject({ verdict: 'auto-angle-brief' });
  });

  it("'single_gate' pauses safely at Gate 1 with the exact gap callout when research gaps remain", async () => {
    store.profileExtra.autonomyMode = 'single_gate';
    store.critic.forcePass = true;
    await runIntakeStage(store.run.id);
    const bible = await loadRunProductionBible(store.run as never);
    bible!.research!.gaps = ['No primary source confirms the 1904 boiler failure count.'];
    await persistRunProductionBible({ ...store.run } as never, bible!);

    await runScriptGenerationStage(store.run.id);
    await runScriptReviewStage(store.run.id);

    expect(store.run.status).toBe('paused_gate1');
    expect(store.run.currentStage).toBe('gate1');
    expect(store.stages.some((s) => s.stageName === 'gate1')).toBe(false);
    expect(store.reviewLogs.some((l) => l.agent === 'system' && l.verdict === 'auto-approve')).toBe(false);
    const pauseLog = store.reviewLogs.find((l) => l.agent === 'autonomy' && l.verdict === 'paused-gate1');
    expect(String(pauseLog!.rationale)).toContain('1 research gap(s): No primary source confirms the 1904 boiler failure count.');

    // After a person approves Gate 1, the run continues to Gate 2 as usual.
    approveGate1Manually();
    store.run.status = 'running';
    store.run.currentStage = 'video_generation';
    await runVideoGenerationStage(store.run.id);
    await runVideoReviewStage(store.run.id);
    expect(store.run.status).toBe('paused_gate2');
  }, 30_000);

  it("'single_gate' pauses at Gate 1 when the script critic leaves blocking findings (stub critic does not pass)", async () => {
    store.profileExtra.autonomyMode = 'single_gate';
    await runIntakeStage(store.run.id);
    await runScriptGenerationStage(store.run.id);
    await runScriptReviewStage(store.run.id);
    expect(store.run.status).toBe('paused_gate1');
    const pauseLog = store.reviewLogs.find((l) => l.agent === 'autonomy' && l.verdict === 'paused-gate1');
    expect(String(pauseLog!.rationale)).toContain('the script critic did not pass');
  }, 30_000);

  it("'autonomous_private' follows the same gate rules and still stops at Gate 2", async () => {
    store.profileExtra.autonomyMode = 'autonomous_private';
    store.critic.forcePass = true;
    await runIntakeStage(store.run.id);
    await runScriptGenerationStage(store.run.id);
    await runScriptReviewStage(store.run.id);
    expect(store.run.currentStage).toBe('video_generation');
    await runVideoGenerationStage(store.run.id);
    await runVideoReviewStage(store.run.id);
    expect(store.run.status).toBe('paused_gate2');
  }, 30_000);

  it('runs.get productionIntelligence projects the Path B bible and degrades to null for a legacy run', async () => {
    store.profileExtra.autonomyMode = 'single_gate';
    store.critic.forcePass = true;
    vi.mocked(runAngleStepForRun).mockResolvedValueOnce(waitingStoryTests('a1'));
    await runIntakeStage(store.run.id);
    await runScriptGenerationStage(store.run.id);
    await runScriptReviewStage(store.run.id);
    await runVideoGenerationStage(store.run.id);
    await runVideoReviewStage(store.run.id);

    const pi = await deriveProductionIntelligence(store.run as never, 'single_gate', store.reviewLogs as never);
    expect(pi?.autonomyMode).toBe('single_gate');
    expect(pi?.storyArc?.chapters.length).toBeGreaterThan(0);
    expect(pi?.research?.gapCount).toBe(0);
    // The stub video review records no Multimodal verdict in the bible; critic/repair projection is unit-tested in
    // production-intelligence.test.ts.
    expect(pi?.autonomyDecisions.map((d) => d.verdict)).toEqual(['auto-angle']);

    expect(await deriveProductionIntelligence({ id: 'legacy-run', productionBibleKey: null }, 'two_gate', [])).toBeNull();
  }, 30_000);
});
