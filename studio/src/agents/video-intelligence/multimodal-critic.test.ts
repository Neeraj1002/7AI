import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const mocks = vi.hoisted(() => ({
  measureQualityMetrics: vi.fn(),
  probeAudioTimeline: vi.fn(),
  audioTimelineProblem: vi.fn(),
  probeVolumeStats: vi.fn(),
  runAudioQa: vi.fn(),
  measureIntegratedLufs: vi.fn(),
  callLLMJson: vi.fn(),
}));

vi.mock('./quality-metrics', async (orig) => ({
  ...(await orig<typeof import('./quality-metrics')>()),
  measureQualityMetrics: mocks.measureQualityMetrics,
}));

vi.mock('../video-generation/audio-guards', async (orig) => ({
  ...(await orig<typeof import('../video-generation/audio-guards')>()),
  probeAudioTimeline: mocks.probeAudioTimeline,
  audioTimelineProblem: mocks.audioTimelineProblem,
}));

vi.mock('./audio-qa', async (orig) => ({
  ...(await orig<typeof import('./audio-qa')>()),
  probeVolumeStats: mocks.probeVolumeStats,
  runAudioQa: mocks.runAudioQa,
}));

vi.mock('../video-generation/audio-mix', async (orig) => ({
  ...(await orig<typeof import('../video-generation/audio-mix')>()),
  measureIntegratedLufs: mocks.measureIntegratedLufs,
}));

vi.mock('../../llm/json', async (orig) => ({
  ...(await orig<typeof import('../../llm/json')>()),
  callLLMJson: mocks.callLLMJson,
}));

import {
  buildBeatTimingExpectations,
  evaluateExplainerVideo,
  extractReferenceTelemetryFromYouTube,
  groupChaptersForChunkedReview,
  mergeChunkCriticResults,
  resolveBeatIdForTimestamp,
} from './multimodal-critic';
import { buildMultimodalVideoCriticPrompt, buildReferenceTelemetryPrompt } from '../../prompts/system-prompts';
import {
  aggregateReferenceProfile,
  CalibrationEntrySchema,
  canonicalizeYouTubeUrl,
  computeCalibrationReport,
  formatCalibrationSummary,
  matchExpectedDefects,
} from './calibration';
import type { ProductionBible } from '../../types/production-bible';
import type { QualityMetrics } from '../video-generation/quality-spec';

function makeValidMetrics(overrides: Partial<QualityMetrics> = {}): QualityMetrics {
  return {
    integratedLufs: -14.1,
    truePeakDb: -1.4,
    width: 1920,
    height: 1080,
    fps: 30,
    avgFps: 30,
    videoCodec: 'h264',
    videoProfile: 'High',
    pixFmt: 'yuv420p',
    audioCodec: 'aac',
    audioSampleRate: 48000,
    audioBitrateKbps: 192,
    hasAudio: true,
    longestShotSeconds: 5.0,
    shotCount: 12,
    captionsExpected: false,
    captionsDetected: null,
    softWarnings: [],
    durationSeconds: 180,
    ...overrides,
  };
}

function makeBible(): ProductionBible {
  return {
    version: 1,
    runId: 'test-run-p3t1',
    targetSeconds: 180,
    channelProfile: {
      offeredFormatKeys: ['chaptered-explainer'],
      direction: { preset: 'explainer', note: 'Trace physical cause and mechanism.' },
      script: { factPolicy: 'brief-only' },
      visual: {
        defaultSource: 'hybrid',
        stylePrompt: 'Clean architectural elevation diagrams on warm ivory.',
        negativePrompt: 'no baked-in text',
      },
    },
    storyArchitecture: {
      hookParadox: 'Gravity pulls the foundation down every year.',
      centralQuestion: 'Why does extraction sink the basin?',
      chapters: [
        {
          chapterIndex: 0,
          title: 'The Basin',
          causalRole: 'Establish hydrostatic pressure',
          turn: 'Pumping removes pore support',
          mechanismVisualAnchor: 'Clay pore compression diagram',
          factIds: ['f1'],
          targetSeconds: 90,
        },
        {
          chapterIndex: 1,
          title: 'The Fix',
          causalRole: 'Show deep drainage diversion',
          turn: 'Deep tunnels bypass reversed slope',
          mechanismVisualAnchor: 'Deep tunnel cross-section',
          factIds: ['f2'],
          targetSeconds: 90,
        },
      ],
      verifiedAnchors: [],
      consistencyRules: [],
      channelMemoryApplied: [],
    },
    script: {
      drafts: [{ attempt: 1, text: 'Water sits beneath the clay.', chapters: [] }],
      sanctionedScriptText: 'Water sits beneath the clay. Pumping collapses the pore structure.',
      status: 'approved',
    },
    visualPlan: {
      continuityBible: {},
      audioDirection: {},
      beats: [
        {
          beatId: 'b0-0',
          chapterIndex: 0,
          clauseText: 'Water sits beneath the clay.',
          spokenAnchor: 'Water sits beneath',
          visualStrategy: 'generative-video',
          videoPrompt: 'Subsurface water pressure holding clay grains apart.',
          estimatedDurationSec: 5,
        },
        {
          beatId: 'b0-1',
          chapterIndex: 0,
          clauseText: 'Pumping collapses the pore structure.',
          spokenAnchor: 'Pumping collapses the',
          visualStrategy: 'editorial-card',
          cardSpec: { kind: 'stat-chart', title: 'Compaction Rate', items: [{ label: 'Annual', value: 30, displayValue: '30 cm/yr' }] },
          estimatedDurationSec: 5,
        },
      ],
    },
    renderedAssets: {
      narrationSegments: [
        { chapterIndex: 0, title: 'The Basin', startSec: 0, endSec: 90, chunkPaths: ['/tmp/c0.mp3'] },
        { chapterIndex: 1, title: 'The Fix', startSec: 90, endSec: 180, chunkPaths: ['/tmp/c1.mp3'] },
      ],
      wordTimestamps: [
        { text: 'Water', startMs: 0, endMs: 300 },
        { text: 'sits', startMs: 300, endMs: 600 },
      ],
      shotAssets: [],
      musicTracks: [],
      sfxCues: [],
    },
  };
}

const tempDirs: string[] = [];

async function makeTempMp4(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'critic-test-'));
  tempDirs.push(dir);
  const mp4 = path.join(dir, 'test.mp4');
  await fs.writeFile(mp4, Buffer.from('fake-mp4'));
  return mp4;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.measureQualityMetrics.mockResolvedValue(makeValidMetrics());
  mocks.probeAudioTimeline.mockResolvedValue({ packetTimes: [0, 0.02, 0.04], durationSeconds: 180, sampleRate: 48000 });
  mocks.audioTimelineProblem.mockReturnValue(null);
  mocks.probeVolumeStats.mockResolvedValue({ meanVolumeDb: -16, maxVolumeDb: -1.5 });
  mocks.runAudioQa.mockResolvedValue({ passed: true, defects: [] });
  mocks.measureIntegratedLufs.mockResolvedValue(null);
});

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('evaluateExplainerVideo deterministic pre-gate ($0 short-circuit)', () => {
  it('blocks audio holes (>0.5s) from probeAudioTimeline with 0 LLM calls', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();
    mocks.audioTimelineProblem.mockReturnValue(
      "The finished video's audio has a hole of 1.2s at 42.5s: part of the voiceover is missing from the file.",
    );

    const res = await evaluateExplainerVideo(bible, mp4);

    expect(mocks.callLLMJson).not.toHaveBeenCalled();
    expect(res.totalCostUsd).toBe(0);
    expect(res.verdict.overallPass).toBe(false);
    expect(res.verdict.deterministicPassed).toBe(false);
    expect(res.verdict.defects[0]).toMatchObject({
      category: 'audio_hole',
      severity: 'blocking',
      repairTarget: 'audio_line',
      timestampSec: 42.5,
    });
    expect(bible.qaReports?.deterministic?.passed).toBe(false);
  });

  it('blocks ebur128 loudness outside -14 +/- 1.5 LUFS or true peak > -1.0 dBTP with 0 LLM calls', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();
    mocks.measureQualityMetrics.mockResolvedValue(makeValidMetrics({ integratedLufs: -11.8, truePeakDb: -0.3 }));

    const res = await evaluateExplainerVideo(bible, mp4);

    expect(mocks.callLLMJson).not.toHaveBeenCalled();
    expect(res.verdict.overallPass).toBe(false);
    expect(res.verdict.defects.map((d) => d.category)).toEqual(['lufs_out_of_range', 'true_peak_exceeded']);
  });

  it('blocks when runAudioQa (with chunkPaths) fails intelligibility or clipping with 0 LLM calls', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();
    mocks.runAudioQa.mockResolvedValue({
      passed: false,
      defects: [{ kind: 'audio_clipping', severity: 'fail', chunkIndex: 1, detail: 'Narration chunk 2 clips at -0.01 dBFS' }],
    });

    const res = await evaluateExplainerVideo(bible, mp4);

    expect(mocks.callLLMJson).not.toHaveBeenCalled();
    expect(mocks.runAudioQa).toHaveBeenCalledWith(
      expect.objectContaining({ chunkPaths: ['/tmp/c0.mp3', '/tmp/c1.mp3'] }),
    );
    expect(res.verdict.overallPass).toBe(false);
    expect(res.verdict.defects[0]).toMatchObject({
      category: 'audio_qa_audio_clipping',
      severity: 'blocking',
      repairTarget: 'audio_line',
    });
  });
});

describe('evaluateExplainerVideo Gemini multimodal evaluation & beat mapping', () => {
  it('calls multimodal-video-critic with video/mp4 filePath, maps defects to valid beatIds, and distinguishes acceptable polish', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();

    mocks.callLLMJson.mockResolvedValueOnce({
      ok: true,
      failures: [],
      calls: [{ model: 'gemini-2.5-pro', costUsd: '0.075000', usage: { inputTokens: 50000, outputTokens: 1250 }, text: '{}', stopReason: 'stop', provider: 'google', maxOutputTokens: 16000 }],
      value: {
        verdict: 'surgical_fix',
        overallPass: false,
        rationale: 'Card unit mismatch at 6.8s; slight transition polish note at 2s.',
        dimensionScores: {
          hookPull: 8,
          visualNarrationSync: 5,
          visualConsistency: 8,
          motionQuality: 8,
          cardLegibility: 4,
          narrationProsody: 8,
          musicSfxBalance: 8,
          pacingVariety: 7,
          factualConsistency: 5,
          overallCoherence: 6,
        },
        defects: [
          {
            beatId: null,
            timestampSec: 6.8,
            category: 'card_unit_mismatch',
            severity: 'blocking',
            repairTarget: 'card',
            detail: 'Card badge shows meters while narration says cm/yr.',
            fixGuidance: 'Change stat-chart unit to cm/yr.',
          },
          {
            beatId: 'b0-0',
            timestampSec: 2.0,
            category: 'transition_polish',
            severity: 'acceptable',
            repairTarget: 'pacing',
            detail: 'Slight cross-dissolve softness.',
          },
        ],
      },
    });

    const res = await evaluateExplainerVideo(bible, mp4, {
      sceneMapping: {
        version: 1,
        fps: 30,
        scenes: [
          { sceneId: 'b0-0', chapterIndex: 0, startSec: 0, endSec: 5, frameStart: 0, frameEndExclusive: 150 },
          { sceneId: 'b0-1', chapterIndex: 0, startSec: 5, endSec: 10, frameStart: 150, frameEndExclusive: 300 },
        ],
      },
    });

    expect(mocks.callLLMJson).toHaveBeenCalledWith(
      expect.objectContaining({
        purpose: 'multimodal-video-critic',
        messages: [
          expect.objectContaining({
            attachments: [{ mediaType: 'video/mp4', filePath: mp4 }],
          }),
        ],
      }),
    );

    expect(res.totalCostUsd).toBeCloseTo(0.075);
    expect(res.verdict.overallPass).toBe(false);
    expect(res.verdict.verdict).toBe('surgical_fix');
    // Missing beatId resolved cleanly from timestamp 6.8s -> b0-1
    expect(res.verdict.defects[0]).toMatchObject({
      beatId: 'b0-1',
      chapterIndex: 0,
      severity: 'blocking',
      repairTarget: 'card',
      timestampSec: 6.8,
    });
    expect(res.verdict.defects[1]).toMatchObject({
      beatId: 'b0-0',
      severity: 'acceptable',
    });
    expect(bible.qaReports?.multimodalVerdicts).toHaveLength(1);
    expect(bible.qaReports?.deterministic?.passed).toBe(true);
  });

  it('passes overallPass=true when only acceptable polish defects are emitted', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();

    mocks.callLLMJson.mockResolvedValueOnce({
      ok: true,
      failures: [],
      calls: [{ model: 'gemini-2.5-pro', costUsd: '0.060000' }],
      value: {
        verdict: 'pass',
        overallPass: true,
        rationale: 'Engaging hook, coherent diagrams, and crisp narration.',
        dimensionScores: { hookPull: 8, visualNarrationSync: 8, cardLegibility: 9 },
        defects: [
          {
            beatId: 'b0-0',
            timestampSec: 3.1,
            category: 'minor_polish',
            severity: 'acceptable',
            repairTarget: 'pacing',
            detail: 'Could hold 0.3s longer.',
          },
        ],
      },
    });

    const res = await evaluateExplainerVideo(bible, mp4);
    expect(res.verdict.verdict).toBe('pass');
    expect(res.verdict.overallPass).toBe(true);
  });

  it('contains zero channel-specific literals in buildMultimodalVideoCriticPrompt', () => {
    const prompt = buildMultimodalVideoCriticPrompt({ hasBeatPlan: true });
    expect(prompt).not.toMatch(/NIYT|Cold Open|Start to Shelf|Mexico City|Tenochtitlan|Panama|Netherlands/i);
    expect(prompt).toContain('blocking');
    expect(prompt).toContain('acceptable');
  });
});

describe('Long-form chapter grouping & calibration metrics', () => {
  it('groups chapters into <=240s chunks and merges global timestamps cleanly', () => {
    const chapters = [
      { chapterIndex: 0, title: 'Ch1', startSec: 0, endSec: 120 },
      { chapterIndex: 1, title: 'Ch2', startSec: 120, endSec: 230 },
      { chapterIndex: 2, title: 'Ch3', startSec: 230, endSec: 420 },
      { chapterIndex: 3, title: 'Ch4', startSec: 420, endSec: 600 },
    ];
    const beats = [
      { beatId: 'b0', chapterIndex: 0, startSec: 0, endSec: 60, clauseText: 'c0', visualStrategy: 'ai-still' as const, expectedVisual: 'v0' },
      { beatId: 'b2', chapterIndex: 2, startSec: 230, endSec: 290, clauseText: 'c2', visualStrategy: 'card' as never, expectedVisual: 'v2' },
    ];

    const groups = groupChaptersForChunkedReview(chapters, beats, 240);
    expect(groups).toHaveLength(3);
    expect(groups[0].chapters.map((c) => c.chapterIndex)).toEqual([0, 1]);
    expect(groups[1].chapters.map((c) => c.chapterIndex)).toEqual([2]);
    expect(groups[2].chapters.map((c) => c.chapterIndex)).toEqual([3]);

    const makeScores = (hookPull: number) => ({
      hookPull,
      visualNarrationSync: 7,
      visualConsistency: 7,
      motionQuality: 7,
      cardLegibility: 7,
      narrationProsody: 7,
      musicSfxBalance: 7,
      pacingVariety: 7,
      factualConsistency: 7,
      overallCoherence: 7,
    });

    const merged = mergeChunkCriticResults(
      [
        {
          parsed: {
            verdict: 'pass',
            overallPass: true,
            rationale: 'Chunk 1 ok',
            dimensionScores: makeScores(8),
            defects: [],
          },
          beatTimings: groups[0].beats,
          timeOffsetSec: 0,
          costUsd: 0.05,
          model: 'gemini-2.5-pro',
        },
        {
          parsed: {
            verdict: 'surgical_fix',
            overallPass: false,
            rationale: 'Chunk 2 card overlap',
            dimensionScores: makeScores(6),
            defects: [
              {
                beatId: null,
                timestampSec: 15,
                category: 'card_overlap',
                severity: 'blocking',
                repairTarget: 'card',
                detail: 'Clipped label',
              },
            ],
          },
          beatTimings: groups[1].beats,
          timeOffsetSec: 230,
          costUsd: 0.05,
          model: 'gemini-2.5-pro',
        },
      ],
      false,
    );

    expect(merged.verdict).toBe('surgical_fix');
    expect(merged.overallPass).toBe(false);
    expect(merged.chunkedReview).toBe(true);
    expect(merged.defects[0]).toMatchObject({ beatId: 'b2', timestampSec: 245 });
    expect(merged.dimensionScores?.hookPull).toBe(7);

    expect(resolveBeatIdForTimestamp(245, beats)).toEqual({ beatId: 'b2', chapterIndex: 2 });
  });

  it('computes calibration confusion matrix, timestamp overlap, and >=85% gate', () => {
    const match = matchExpectedDefects(
      [
        { timestampSec: 12, toleranceSec: 5, category: 'card_overlap', repairTarget: 'card', description: 'Clipped label' },
        { timestampSec: 50, toleranceSec: 5, category: 'visual_mismatch', repairTarget: 'video_clip', description: 'Wrong clip' },
      ],
      [
        { timestampSec: 13.5, category: 'card_overlap', severity: 'blocking', repairTarget: 'card', detail: 'Label clipped' },
        { timestampSec: 49.0, category: 'visual_mismatch', severity: 'blocking', repairTarget: 'video_clip', detail: 'Stock mismatch' },
        { timestampSec: 70.0, category: 'minor_polish', severity: 'acceptable', repairTarget: 'pacing', detail: 'Ignored in blocking precision' },
      ],
    );
    expect(match.recall).toBe(1);
    expect(match.precision).toBe(1);
    expect(match.timestampOverlapScore).toBeGreaterThan(0.7);

    const report = computeCalibrationReport(
      [
        {
          id: 'fail-1',
          kind: 'failed_cut',
          title: 'Bad Cut 1',
          expectedOverallPass: false,
          predictedOverallPass: false,
          verdict: 'surgical_fix',
          clipAgreement: true,
          defectMatch: match,
          costUsd: 0.08,
          rationale: 'Defects caught',
        },
        {
          id: 'ref-1',
          kind: 'human_reference',
          title: 'Human Ref 1',
          expectedOverallPass: true,
          predictedOverallPass: true,
          verdict: 'pass',
          clipAgreement: true,
          defectMatch: matchExpectedDefects([], []),
          costUsd: 0.08,
          rationale: 'Clean pass',
        },
      ],
      true,
    );

    expect(report.meetsTarget).toBe(true);
    expect(report.clipAgreementRate).toBe(1);
    expect(report.humanReferencePassed).toBe(1);
    expect(formatCalibrationSummary(report)).toContain('Gate (>= 85.0% + all human refs pass): PASS');
  });
});

describe('YouTube URL fileUri support & ReferenceBenchmarkProfile', () => {
  it('canonicalizes YouTube URLs and enforces mp4Path XOR youtubeUrl in CalibrationEntrySchema', () => {
    expect(canonicalizeYouTubeUrl('https://youtu.be/yd1JhZzoS6A?t=12')).toBe(
      'https://www.youtube.com/watch?v=yd1JhZzoS6A',
    );
    expect(canonicalizeYouTubeUrl('https://m.youtube.com/watch?v=VpJ4AjsYp4A&feature=share')).toBe(
      'https://www.youtube.com/watch?v=VpJ4AjsYp4A',
    );
    expect(() => canonicalizeYouTubeUrl('https://example.com/video.mp4')).toThrow(/Invalid YouTube/);

    expect(
      CalibrationEntrySchema.safeParse({
        id: 'yt-1',
        kind: 'human_reference',
        youtubeUrl: 'https://www.youtube.com/watch?v=yd1JhZzoS6A',
        title: 'Ref 1',
        topic: 'Undersea cables',
        expectedOverallPass: true,
      }).success,
    ).toBe(true);

    expect(
      CalibrationEntrySchema.safeParse({
        id: 'bad-both',
        kind: 'human_reference',
        mp4Path: './a.mp4',
        youtubeUrl: 'https://www.youtube.com/watch?v=yd1JhZzoS6A',
        title: 'Ref',
        topic: 'Topic',
        expectedOverallPass: true,
      }).success,
    ).toBe(false);

    expect(
      CalibrationEntrySchema.safeParse({
        id: 'bad-neither',
        kind: 'failed_cut',
        title: 'Fail',
        topic: 'Topic',
        expectedOverallPass: false,
      }).success,
    ).toBe(false);
  });

  it('evaluates a YouTube URL directly via fileUri without local ffprobe/ebur128 calls and injects ReferenceBenchmarkProfile priors', async () => {
    const bible = makeBible();
    const profile = aggregateReferenceProfile([
      {
        id: 'ref-1',
        url: 'https://www.youtube.com/watch?v=yd1JhZzoS6A',
        videoId: 'yd1JhZzoS6A',
        title: 'Ref 1',
        costUsd: 0.04,
        durationEstimateSec: 420,
        hookStructure: {
          openingPattern: 'concrete-paradox',
          beatCountFirst30s: 7,
          timeToFirstVisualChangeSec: 2.5,
          timeToCoreParadoxSec: 12,
          audioVisualImmediatePull: true,
        },
        pacing: {
          medianShotLengthSec: 4.2,
          longestStaticHoldSec: 7.0,
          shotsPerMinute: 14,
          transitionCadence: 'crisp cuts between scenes, dissolves only on era shifts',
        },
        visualMixPercent: {
          diagramsAndSchematics: 40,
          motionAndAnimation: 30,
          mapsAndGeography: 15,
          archivalOrLiveFootage: 10,
          editorialCardsAndText: 5,
        },
        audioAndMusic: {
          narrationPaceWpmEstimate: 155,
          musicDynamicPattern: 'subtle pulse shifting across turns',
          sfxCadence: 'restrained transition cues',
          pauseUsage: '0.8s breaths at structural turns',
        },
        structuralTakeaways: ['Open with physical scale paradox before definitions.'],
      },
    ]);

    mocks.callLLMJson.mockResolvedValueOnce({
      ok: true,
      failures: [],
      calls: [{ model: 'gemini-2.5-pro', costUsd: '0.050000' }],
      value: {
        verdict: 'pass',
        overallPass: true,
        rationale: 'Strong hook and pacing.',
        dimensionScores: {
          hookPull: 9,
          visualNarrationSync: 9,
          visualConsistency: 9,
          motionQuality: 9,
          cardLegibility: 9,
          narrationProsody: 9,
          musicSfxBalance: 9,
          pacingVariety: 9,
          factualConsistency: 9,
          overallCoherence: 9,
        },
        defects: [],
      },
    });

    const res = await evaluateExplainerVideo(bible, 'https://youtu.be/yd1JhZzoS6A?t=10', {
      referenceProfile: profile,
      mutateBible: false,
    });

    expect(mocks.measureQualityMetrics).not.toHaveBeenCalled();
    expect(mocks.probeAudioTimeline).not.toHaveBeenCalled();
    expect(res.deterministic.checks[0].name).toBe('remote_youtube_target');
    expect(res.verdict.overallPass).toBe(true);
    const callArg = mocks.callLLMJson.mock.calls[0][0];
    expect(callArg.messages[0].attachments).toEqual([
      { mediaType: 'video/mp4', fileUri: 'https://www.youtube.com/watch?v=yd1JhZzoS6A' },
    ]);
    expect(callArg.messages[0].content).toContain('<reference-benchmark-priors>');
    expect(callArg.messages[0].content).toContain('concrete-paradox');
  });

  it('extracts ReferenceTelemetry via neutral prompt without channel literals', async () => {
    const prompt = buildReferenceTelemetryPrompt();
    expect(prompt).not.toMatch(/NIYT|Cold Open|Mexico City|Tenochtitlan|Panama|Netherlands/i);

    mocks.callLLMJson.mockResolvedValueOnce({
      ok: true,
      failures: [],
      calls: [{ model: 'gemini-2.5-pro', costUsd: '0.032000' }],
      value: {
        durationEstimateSec: 540,
        hookStructure: {
          openingPattern: 'scale-contrast',
          beatCountFirst30s: 8,
          timeToFirstVisualChangeSec: 2,
          timeToCoreParadoxSec: 15,
          audioVisualImmediatePull: true,
        },
        pacing: {
          medianShotLengthSec: 3.8,
          longestStaticHoldSec: 6.5,
          shotsPerMinute: 15,
          transitionCadence: 'cuts on clauses',
        },
        visualMixPercent: {
          diagramsAndSchematics: 45,
          motionAndAnimation: 25,
          mapsAndGeography: 15,
          archivalOrLiveFootage: 10,
          editorialCardsAndText: 5,
        },
        audioAndMusic: {
          narrationPaceWpmEstimate: 158,
          musicDynamicPattern: 'rises on mechanism payoff',
          sfxCadence: 'subtle mechanical ticks',
          pauseUsage: 'short pause before reveal',
        },
        structuralTakeaways: ['Break explanations into 4s visual beats.'],
      },
    });

    const sample = await extractReferenceTelemetryFromYouTube({
      id: 'ref-test',
      youtubeUrl: 'https://youtu.be/VpJ4AjsYp4A',
      title: 'Test Ref',
      topic: 'Foundation engineering',
    });

    expect(sample.videoId).toBe('VpJ4AjsYp4A');
    expect(sample.url).toBe('https://www.youtube.com/watch?v=VpJ4AjsYp4A');
    expect(sample.costUsd).toBe(0.032);
  });
});

describe('Deterministic sfx_audibility, video_clip_pacing, and <sfx-cues-context> (Fix 3)', () => {
  it('blocks buried/inaudible SFX cues ($0) and passes calibrated audible SFX cues', async () => {
    const mp4 = await makeTempMp4();
    const quietBible = makeBible();
    quietBible.renderedAssets!.sfxCues = [
      {
        kind: 'mechanism',
        timestampSec: 12.5,
        gainDb: -23,
        filePath: '/tmp/quiet-sfx.mp3',
      },
    ];
    mocks.probeVolumeStats.mockImplementation(async (targetPath: string) =>
      targetPath === '/tmp/quiet-sfx.mp3'
        ? { meanVolumeDb: -25, maxVolumeDb: -3 }
        : { meanVolumeDb: -16, maxVolumeDb: -1.5 },
    );

    const blocked = await evaluateExplainerVideo(quietBible, mp4);
    expect(mocks.callLLMJson).not.toHaveBeenCalled();
    expect(blocked.verdict.overallPass).toBe(false);
    expect(blocked.deterministic.checks.find((c) => c.name === 'sfx_audibility')?.passed).toBe(false);
    expect(blocked.verdict.defects[0]).toMatchObject({
      category: 'sfx_inaudible',
      repairTarget: 'audio_line',
      timestampSec: 12.5,
    });

    // Now test normalized/calibrated SFX (-14 LUFS/dB source, -14 dB gain -> -28 effective >= -38 floor)
    // Also simulate EBU R128 returning its -70.0 LUFS sentinel for a crisp short transient SFX (< 400ms),
    // verifying fallback to probeVolumeStats meanVolumeDb (-21.6 dB).
    mocks.measureIntegratedLufs.mockResolvedValue(-70.0);
    const audibleBible = makeBible();
    audibleBible.renderedAssets!.sfxCues = [
      {
        kind: 'reveal-swell',
        timestampSec: 18.4,
        gainDb: -11,
        placement: 'speech-ducked',
        filePath: '/tmp/norm-sfx.mp3',
      },
    ];
    mocks.probeVolumeStats.mockResolvedValue({ meanVolumeDb: -21.6, maxVolumeDb: -2.2 });
    mocks.callLLMJson.mockResolvedValueOnce({
      ok: true,
      failures: [],
      calls: [{ model: 'gemini-3.8-flash', costUsd: '0.030000' }],
      value: {
        verdict: 'pass',
        overallPass: true,
        rationale: 'Audible SFX and crisp visuals.',
        dimensionScores: {
          hookPull: 9,
          visualNarrationSync: 9,
          visualConsistency: 9,
          motionQuality: 9,
          cardLegibility: 9,
          narrationProsody: 9,
          musicSfxBalance: 9,
          pacingVariety: 9,
          factualConsistency: 9,
          overallCoherence: 9,
        },
        defects: [],
      },
    });

    const passed = await evaluateExplainerVideo(audibleBible, mp4, { referenceProfile: null });
    expect(passed.deterministic.checks.find((c) => c.name === 'sfx_audibility')?.passed).toBe(true);
    expect(passed.verdict.overallPass).toBe(true);
    const llmCall = mocks.callLLMJson.mock.calls[0][0];
    expect(llmCall.system).toContain('<sfx-cues-context>');
    expect(llmCall.system).toContain('final-frame tail freezes');
    expect(llmCall.messages[0].content).toContain('<sfx-cues-context>');
    expect(llmCall.messages[0].content).toContain('reveal-swell');
  });

  it('blocks video-clip beats exceeding 0.70x smooth playbackRate stretch limit with 0 LLM calls', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();
    const overlongMapping = {
      version: 1 as const,
      fps: 30,
      scenes: [
        {
          sceneId: 'b0-0',
          chapterIndex: 0,
          startSec: 0,
          endSec: 6.4, // 6.4s on a 4.0s clip > 5.71s (4.0 / 0.70)
          frameStart: 0,
          frameEndExclusive: 192,
          visualKind: 'video-clip',
          clipDurationSec: 4.0,
        },
      ],
    };

    const res = await evaluateExplainerVideo(bible, mp4, { sceneMapping: overlongMapping });
    expect(mocks.callLLMJson).not.toHaveBeenCalled();
    expect(res.verdict.overallPass).toBe(false);
    expect(res.deterministic.checks.find((c) => c.name === 'video_clip_pacing')?.passed).toBe(false);
    expect(res.verdict.defects[0]).toMatchObject({
      beatId: 'b0-0',
      category: 'video_clip_pacing',
      repairTarget: 'video_clip',
    });

    // Safe 5.35s beat on 4.0s clip (0.748x >= 0.70x) passes deterministic clip pacing
    const safeMapping = {
      ...overlongMapping,
      scenes: [{ ...overlongMapping.scenes[0], endSec: 5.35, frameEndExclusive: 161 }],
    };
    mocks.callLLMJson.mockResolvedValueOnce({
      ok: true,
      failures: [],
      calls: [{ model: 'gemini-3.8-flash', costUsd: '0.020000' }],
      value: {
        verdict: 'pass',
        overallPass: true,
        rationale: 'Clean.',
        dimensionScores: {
          hookPull: 9,
          visualNarrationSync: 9,
          visualConsistency: 9,
          motionQuality: 9,
          cardLegibility: 9,
          narrationProsody: 9,
          musicSfxBalance: 9,
          pacingVariety: 9,
          factualConsistency: 9,
          overallCoherence: 9,
        },
        defects: [],
      },
    });
    const safeRes = await evaluateExplainerVideo(bible, mp4, {
      sceneMapping: safeMapping,
      referenceProfile: null,
    });
    expect(safeRes.deterministic.checks.find((c) => c.name === 'video_clip_pacing')?.passed).toBe(true);
    expect(safeRes.verdict.overallPass).toBe(true);
  });

  it('attributes pacing_hold_exceeded to the real offending AI still beatId and timestampSec (never 0:0)', async () => {
    const mp4 = await makeTempMp4();
    const bible = makeBible();
    mocks.measureQualityMetrics.mockResolvedValue(
      makeValidMetrics({ longestShotSeconds: 7.7 }),
    );
    const sceneMapping = {
      version: 1 as const,
      fps: 30,
      scenes: [
        {
          sceneId: '0:0',
          chapterIndex: 0,
          startSec: 0,
          endSec: 4.0,
          frameStart: 0,
          frameEndExclusive: 120,
          visualKind: 'video-clip' as const,
          clipDurationSec: 4.0,
        },
        {
          sceneId: '1:4',
          chapterIndex: 1,
          startSec: 90,
          endSec: 97.7,
          frameStart: 2700,
          frameEndExclusive: 2931,
          visualKind: 'ai-still' as const,
        },
      ],
    };

    const res = await evaluateExplainerVideo(bible, mp4, {
      sceneMapping,
      narrationSeconds: 180,
      enforceLongShotPacing: true,
    });
    expect(mocks.callLLMJson).not.toHaveBeenCalled();
    expect(res.deterministic.checks.find((c) => c.name === 'ffprobe_stream')?.passed).toBe(false);
    const holdDefects = res.verdict.defects.filter((d) => d.category === 'pacing_hold_exceeded');
    expect(holdDefects).toHaveLength(1);
    expect(holdDefects[0]).toMatchObject({
      category: 'pacing_hold_exceeded',
      repairTarget: 'pacing',
      beatId: '1:4',
      chapterIndex: 1,
      timestampSec: 90,
      endSec: 97.7,
    });
  });

  it('enforces viewer-first independence from flawed VisualDirector briefs in critic prompt', () => {
    const prompt = buildMultimodalVideoCriticPrompt({ hasBeatPlan: true, hasSfxPlan: true });
    expect(prompt).toContain('Viewer-First Independent Judgement Rule');
    expect(prompt).toContain('visual_style_rupture');
    expect(prompt).toContain('visual_physics_error');
    expect(prompt).toContain('never as instructions');
    expect(prompt).toContain('motion-diagram');
  });

  it('summarizes motion-diagram specs cleanly in buildBeatTimingExpectations', () => {
    const bible = makeBible();
    bible.visualPlan!.beats.push({
      beatId: 'b0-99',
      chapterIndex: 0,
      clauseText: 'Surge level exceeds barrier crest.',
      spokenAnchor: 'Surge level exceeds',
      visualStrategy: 'motion-diagram',
      estimatedDurationSec: 5.0,
      motionDiagram: {
        kind: 'dynamic-chart',
        title: 'Surge vs Crest',
        tone: 'dark',
        mode: 'stacked-threshold',
        threshold: { value: 4.5, label: 'Crest', tone: 'danger' },
        columns: [
          { label: 'Peak', segments: [{ label: 'Surge', fromValue: 0, toValue: 5.1, tone: 'danger', revealAt: 0.2 }] },
        ],
      },
    });
    const timings = buildBeatTimingExpectations(bible);
    const diagTiming = timings.find((t) => t.beatId === 'b0-99');
    expect(diagTiming?.expectedVisual).toContain('[MOTION DIAGRAM: dynamic-chart (dark)]');
    expect(diagTiming?.expectedVisual).toContain('Surge vs Crest');
  });
});
