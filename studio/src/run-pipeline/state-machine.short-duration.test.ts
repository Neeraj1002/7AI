import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  reviewVideo: vi.fn(),
  findPipelineRunById: vi.fn(),
  updatePipelineRun: vi.fn(),
  findChannelById: vi.fn(),
  findLatestAttempt: vi.fn(),
  createStageAttempt: vi.fn(),
  completeStage: vi.fn(),
  insertReviewLog: vi.fn(),
  insertUsageEvent: vi.fn(),
  sumUsageCostForRun: vi.fn(),
  checkBudget: vi.fn(),
  synthesizeSegmentedNarration: vi.fn(),
  transcribe: vi.fn(),
  probeMediaSeconds: vi.fn(),
  generateStills: vi.fn(),
}));

vi.mock('../agents/video-intelligence', async (orig) => ({ ...(await orig<object>()), reviewVideo: mocks.reviewVideo }));
vi.mock('../models/prisma-client', () => ({
  prisma: { $transaction: async (fn: (tx: object) => unknown) => fn({}) },
}));
vi.mock('../models/repositories/pipeline-run.repository', async (orig) => ({
  ...(await orig<object>()),
  findPipelineRunById: mocks.findPipelineRunById,
  updatePipelineRun: mocks.updatePipelineRun,
}));
vi.mock('../models/repositories/channel.repository', async (orig) => ({
  ...(await orig<object>()),
  findChannelById: mocks.findChannelById,
}));
vi.mock('../models/repositories/pipeline-stage.repository', async (orig) => ({
  ...(await orig<object>()),
  findLatestAttempt: mocks.findLatestAttempt,
  createStageAttempt: mocks.createStageAttempt,
  completeStage: mocks.completeStage,
}));
vi.mock('../models/repositories/review-log.repository', async (orig) => ({
  ...(await orig<object>()),
  insertReviewLog: mocks.insertReviewLog,
}));
vi.mock('../models/repositories/usage-event.repository', async (orig) => ({
  ...(await orig<object>()),
  insertUsageEvent: mocks.insertUsageEvent,
  sumUsageCostForRun: mocks.sumUsageCostForRun,
}));
vi.mock('./budget-gate', async (orig) => ({ ...(await orig<object>()), checkBudget: mocks.checkBudget }));
vi.mock('../agents/video-generation/long-narration', async (orig) => ({
  ...(await orig<object>()),
  synthesizeSegmentedNarration: mocks.synthesizeSegmentedNarration,
}));
vi.mock('../media', async (orig) => ({
  ...(await orig<object>()),
  transcribe: mocks.transcribe,
}));
vi.mock('../agents/video-generation/duration-guards', async (orig) => ({
  ...(await orig<object>()),
  probeMediaSeconds: mocks.probeMediaSeconds,
}));
vi.mock('../ai-visuals', async (orig) => ({
  ...(await orig<object>()),
  generateStills: mocks.generateStills,
}));

import { runVideoReviewStage } from './state-machine';
import { generateVideo, ShortDurationExceededError } from '../agents/video-generation';
import { END_TAIL_SECONDS } from '../agents/video-generation/quality-spec';

const RUN_ID = 'run-short-duration';

describe('Short duration guard and Gate 1 bounce', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findPipelineRunById.mockResolvedValue({
      id: RUN_ID,
      tenantId: 't1',
      channelId: 'c1',
      status: 'running',
      currentStage: 'video_review',
      intakeParsed: { topic: 'History' },
      creationOptions: null,
    });
    mocks.findChannelById.mockResolvedValue({
      id: 'c1',
      tenantId: 't1',
      name: 'Margin & Motive',
      platform: 'youtube',
      approvalGateConfig: { gate1Enabled: true, gate2Enabled: true },
      brandAssets: { captionsEnabled: false },
    });
    mocks.createStageAttempt.mockResolvedValue({ id: 'vr-1', attemptNumber: 1 });
    mocks.updatePipelineRun.mockImplementation(async (_id: string, patch: object) => ({ id: RUN_ID, ...patch }));
    mocks.checkBudget.mockResolvedValue({ ok: true });
    mocks.sumUsageCostForRun.mockResolvedValue(0.17);
  });

  it('runVideoReviewStage bounces a Short duration failure straight to paused_gate1 instead of retrying video_generation', async () => {
    mocks.findLatestAttempt.mockImplementation(async (_id: string, name: string) => {
      if (name === 'video_generation') {
        return {
          id: 'vg-1',
          status: 'completed',
          attemptNumber: 1,
          output: { videoPath: '/v.mp4', plan: { visualSource: 'ai-stills' } },
        };
      }
      if (name === 'gate1') {
        return { id: 'g1', status: 'completed', output: { sanctionedScriptText: 'A long script...' } };
      }
      return null;
    });
    mocks.reviewVideo.mockResolvedValue({
      verdict: 'fail',
      rationale: 'Duration 66.9s exceeds the 60s Shorts limit',
      reasonCode: 'duration',
      usage: { provider: 'ffprobe', model: 'deterministic', inputTokens: 0, outputTokens: 0, costUsd: '0.000000' },
    });

    const out = await runVideoReviewStage(RUN_ID);
    expect(out.status).toBe('paused_gate1');
    expect(out.currentStage).toBe('gate1');
    expect(out.lastError).toContain('66.9s');
    expect(mocks.updatePipelineRun).toHaveBeenCalledWith(
      RUN_ID,
      expect.objectContaining({ status: 'paused_gate1', currentStage: 'gate1' }),
      expect.anything(),
    );
  });

  it('generateVideo throws ShortDurationExceededError before calling generateStills when narration exceeds 60s', async () => {
    mocks.synthesizeSegmentedNarration.mockResolvedValue({
      audioPath: '/tmp/narration.mp3',
      characterCount: 600,
      costUsd: '0.009000',
      usedQuoteVoice: false,
      segments: [],
      primaryVoice: 'alloy',
      quoteVoice: null,
    });
    mocks.transcribe.mockResolvedValue({
      audioDurationSeconds: 66.2,
      costUsd: '0.006000',
      segments: [],
    });
    mocks.probeMediaSeconds.mockResolvedValue(66.2);

    const onTrim = vi.fn().mockResolvedValue(null);

    await expect(
      generateVideo({
        pipelineRunId: RUN_ID,
        attemptNumber: 1,
        scriptText: 'Original script over sixty seconds.',
        brandAssets: { captionsEnabled: false } as never,
        plan: {
          visualSource: 'ai-stills',
          captionStyle: 'bold',
          stillScenePrompts: ['Scene 1', 'Scene 2'],
        } as never,
        onShortDurationExceeded: onTrim,
      }),
    ).rejects.toThrow(ShortDurationExceededError);

    expect(onTrim).toHaveBeenCalledTimes(1);
    expect(onTrim.mock.calls[0][0].measuredSeconds).toBeCloseTo(66.2 + END_TAIL_SECONDS, 1);
    expect(mocks.generateStills).not.toHaveBeenCalled();
  });

  it('generateVideo re-runs TTS after 1-shot auto-trim and proceeds to generateStills when trimmed script fits <= 60s', async () => {
    mocks.synthesizeSegmentedNarration
      .mockResolvedValueOnce({
        audioPath: '/tmp/narration-1.mp3',
        characterCount: 600,
        costUsd: '0.009000',
        usedQuoteVoice: false,
        segments: [],
        primaryVoice: 'alloy',
        quoteVoice: null,
      })
      .mockResolvedValueOnce({
        audioPath: '/tmp/narration-2.mp3',
        characterCount: 450,
        costUsd: '0.007000',
        usedQuoteVoice: false,
        segments: [],
        primaryVoice: 'alloy',
        quoteVoice: null,
      });
    mocks.transcribe
      .mockResolvedValueOnce({ audioDurationSeconds: 66.2, costUsd: '0.006000', segments: [] })
      .mockResolvedValueOnce({ audioDurationSeconds: 52.0, costUsd: '0.005000', segments: [] });
    mocks.probeMediaSeconds.mockResolvedValueOnce(66.2).mockResolvedValueOnce(52.0);
    // Stop cleanly right at generateStills so we prove it was reached only after trimming <= 60s without running ffmpeg.
    mocks.generateStills.mockRejectedValue(new Error('reached-generateStills-sentinel'));

    const onTrim = vi.fn().mockResolvedValue({ trimmedScriptText: 'Trimmed shorter script.' });

    await expect(
      generateVideo({
        pipelineRunId: RUN_ID,
        attemptNumber: 1,
        scriptText: 'Original script over sixty seconds.',
        brandAssets: { captionsEnabled: false } as never,
        plan: {
          visualSource: 'ai-stills',
          captionStyle: 'bold',
          stillScenePrompts: ['Scene 1', 'Scene 2'],
        } as never,
        onShortDurationExceeded: onTrim,
      }),
    ).rejects.toThrow('reached-generateStills-sentinel');

    expect(onTrim).toHaveBeenCalledTimes(1);
    expect(mocks.synthesizeSegmentedNarration).toHaveBeenCalledTimes(2);
    expect(mocks.synthesizeSegmentedNarration.mock.calls[1][0].text).toBe('Trimmed shorter script.');
    expect(mocks.generateStills).toHaveBeenCalledTimes(1);
  });
});
