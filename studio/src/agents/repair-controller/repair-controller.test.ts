import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { GenerateStillsParams, GeneratedStillsResult } from '../../ai-visuals';
import type { VideoClipRequest, VideoClipResult } from '../../ai-video';
import type {
  MultimodalCriticVerdict,
  ProductionBible,
  ShotAssetManifest,
  VisualPlanBeat,
} from '../../types/production-bible';
import {
  extractSpokenTokenReplacements,
  MAX_VIDEO_REPAIR_LOOPS,
  numberTokenToSpokenEnglish,
  planVideoCornerCrop,
  VIDEO_CORNER_CROP_ESCALATED_SCALE,
  VIDEO_CORNER_CROP_SCALE,
  runSurgicalRepairLoop,
  scoreCriticVerdict,
  type RenderAndCritiqueContext,
  type RenderAndCritiqueResult,
} from './index';

function make20BeatBible(): { bible: ProductionBible; shotAssets: ShotAssetManifest[] } {
  const beats: VisualPlanBeat[] = Array.from({ length: 20 }, (_, i) => {
    const beatId = `0:${i}`;
    if (i === 3) {
      return {
        beatId,
        chapterIndex: 0,
        clauseText: 'Water pushes upward through compressed layers.',
        spokenAnchor: 'Water pushes upward',
        visualStrategy: 'generative-video',
        videoMode: 'text-to-video',
        videoDurationSec: 4,
        videoModel: 'veo-lite',
        videoPrompt: 'Cross section showing water moving upward through dark soil',
        stillPrompt: 'Static cross section of soil strata',
        estimatedDurationSec: 4.5,
      };
    }
    if (i === 12) {
      return {
        beatId,
        chapterIndex: 1,
        clauseText: 'Measured surface drop accelerated across three decades.',
        spokenAnchor: 'Measured surface drop',
        visualStrategy: 'ai-still',
        stillPrompt: 'Cross section diagram of ground settlement',
        estimatedDurationSec: 4.8,
      };
    }
    if (i === 15) {
      return {
        beatId,
        chapterIndex: 1,
        clauseText: 'Peak drop rate vs historical baseline.',
        spokenAnchor: 'Peak drop rate',
        visualStrategy: 'editorial-card',
        cardSpec: {
          kind: 'stat-chart',
          title: 'Settlement rate vs.',
          subtitle: 'Comparison of annual subsidence rates over measured intervals',
          unit: 'cm/yr',
          items: [
            { label: 'Early measured period baseline', value: 5, displayValue: '5 cm/yr' },
            { label: 'Peak local modern hot spot', value: 40, displayValue: '40 cm/yr', highlight: true },
          ],
        },
        estimatedDurationSec: 4.2,
      };
    }
    return {
      beatId,
      chapterIndex: i < 10 ? 0 : 1,
      clauseText: `Beat ${i} explains step ${i} of the physical mechanism.`,
      spokenAnchor: `Beat ${i} explains`,
      visualStrategy: 'ai-still',
      stillPrompt: `Clean diagram for beat ${i}`,
      estimatedDurationSec: 4.0,
    };
  });

  const shotAssets: ShotAssetManifest[] = beats.map((b, i) => ({
    beatId: b.beatId,
    strategy: b.visualStrategy,
    filePath: `/tmp/asset-${i}.${b.visualStrategy === 'generative-video' ? 'mp4' : 'png'}`,
    contentHash: `hash-${String(i).padStart(4, '0')}`,
    durationSec: b.estimatedDurationSec ?? 4,
    costUsd: 0,
    cached: true,
  }));

  const bible: ProductionBible = {
    version: 1,
    runId: 'repair-test-run',
    targetSeconds: 180,
    budgetUsd: 3.5,
    channelProfile: {
      offeredFormatKeys: ['chaptered-explainer'],
      direction: { preset: 'explainer' },
      visual: { defaultSource: 'hybrid', stylePrompt: 'Clean field diagram style.' },
      audio: { defaultVoice: 'cedar', defaultMoodTag: 'calm' },
    },
    script: {
      status: 'approved',
      sanctionedScriptText: 'Chapter one narration text. Chapter two narration text.',
      sanctionedChapters: [
        { title: 'Chapter 1', text: 'Chapter one narration text.' },
        { title: 'Chapter 2', text: 'Chapter two narration text.' },
      ],
      drafts: [],
    },
    visualPlan: {
      continuityBible: {},
      audioDirection: {},
      beats,
    },
    renderedAssets: {
      narrationSegments: [
        { chapterIndex: 0, title: 'Chapter 1', startSec: 0, endSec: 40 },
        { chapterIndex: 1, title: 'Chapter 2', startSec: 40, endSec: 80 },
      ],
      wordTimestamps: [],
      shotAssets,
      musicTracks: [],
      sfxCues: [],
    },
  };

  return { bible, shotAssets };
}

function makePassVerdict(score = 9): MultimodalCriticVerdict {
  return {
    verdict: 'pass',
    overallPass: true,
    rationale: 'Clean pass across all dimensions.',
    dimensionScores: {
      hookPull: score,
      visualNarrationSync: score,
      visualConsistency: score,
      motionQuality: score,
      cardLegibility: score,
      narrationProsody: score,
      musicSfxBalance: score,
      pacingVariety: score,
      factualConsistency: score,
      overallCoherence: score,
    },
    defects: [],
    costUsd: 0.03,
    deterministicPassed: true,
    evaluatedAt: new Date().toISOString(),
  };
}

describe('Surgical Self-Healing Loop (P3-T2)', () => {
  let tmpDir: string;
  let fakeStillPaths: string[] = [];

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'repair-ctrl-test-'));
    fakeStillPaths = [
      path.join(tmpDir, 'repaired-still-0.png'),
      path.join(tmpDir, 'still-0.png'),
      path.join(tmpDir, 'worse.png'),
    ];
    for (const p of fakeStillPaths) {
      await fs.writeFile(p, Buffer.from(`png-bytes-${path.basename(p)}`));
    }
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('regenerates ONLY 2 defective shots out of 20 with repairNonce while preserving 18 cached assets', async () => {
    const { bible, shotAssets } = make20BeatBible();

    const generateStillsFn = vi.fn(async (params: GenerateStillsParams): Promise<GeneratedStillsResult> => {
      const paths: string[] = [];
      for (let i = 0; i < params.scenePrompts.length; i += 1) {
        const p = path.join(tmpDir, `repaired-still-${i}.png`);
        await fs.writeFile(p, Buffer.from(`repaired-${i}`));
        paths.push(p);
      }
      return {
        imagePaths: paths,
        provider: 'openai',
        model: 'gpt-image-1',
        costUsd: '0.020000',
        promptIndexes: params.scenePrompts.map((_, i) => i),
      };
    });

    const generateVideoClipFn = vi.fn(async (req: VideoClipRequest): Promise<VideoClipResult> => {
      return {
        videoPath: '/tmp/repaired-video-3.mp4',
        provider: 'fal',
        model: 'veo-3.1-lite',
        modelKey: 'veo-lite',
        durationSec: req.durationSec,
        audio: false,
        costUsd: '0.120000',
        cached: false,
        contentHash: `new-hash-${req.repairNonce}`,
      };
    });

    const initialVerdict: MultimodalCriticVerdict = {
      verdict: 'surgical_fix',
      overallPass: false,
      rationale: 'Two localized defects found.',
      dimensionScores: { hookPull: 8, motionQuality: 4, visualNarrationSync: 5, overallCoherence: 6 },
      defects: [
        {
          beatId: '0:3',
          chapterIndex: 0,
          timestampSec: 12,
          category: 'reversed_motion',
          severity: 'blocking',
          repairTarget: 'video_clip',
          detail: 'Water moved downward instead of upward.',
          fixGuidance: 'Show buoyant fluid rising upward through pores.',
        },
        {
          beatId: '0:12',
          chapterIndex: 1,
          timestampSec: 50,
          category: 'visual_mismatch',
          severity: 'blocking',
          repairTarget: 'still',
          detail: 'Generic unrelated skyline shown.',
          fixGuidance: 'Show cutaway cross section of layered settlement.',
        },
      ],
      costUsd: 0.03,
      deterministicPassed: true,
      evaluatedAt: '2026-12-15T00:00:00.000Z',
    };

    const renderAndCritiqueFn = vi.fn(async (ctx): Promise<RenderAndCritiqueResult> => ({
      mp4Path: `/tmp/out-r${ctx.round}.mp4`,
      verdict: makePassVerdict(9),
      criticCostUsd: 0.03,
    }));

    const result = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.5,
      initialRenderResult: {
        mp4Path: '/tmp/out-r0.mp4',
        verdict: initialVerdict,
        criticCostUsd: 0.03,
      },
      assetRouterOptions: {
        generateStillsFn,
        generateVideoClipFn,
      },
    });

    expect(result.status).toBe('repaired_and_passed');
    expect(result.roundsCompleted).toBe(1);
    expect(result.touchedBeatIds.sort()).toEqual(['0:12', '0:3']);

    // Strictly 1 video clip regenerated (beat 0:3) and 1 still regenerated (beat 0:12)
    expect(generateVideoClipFn).toHaveBeenCalledTimes(1);
    expect(generateVideoClipFn.mock.calls[0][0].repairNonce).toMatch(/^r1-/);
    expect(generateVideoClipFn.mock.calls[0][0].prompt).toContain('buoyant fluid rising upward');

    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(generateStillsFn.mock.calls[0][0].scenePrompts).toHaveLength(1);
    expect(generateStillsFn.mock.calls[0][0].repairNonces?.[0]).toMatch(/^r1-/);
    expect(generateStillsFn.mock.calls[0][0].scenePrompts[0]).toContain('cutaway cross section');

    // All 18 untouched shots remain preserved verbatim at $0.00 / cached: true
    const finalShots = result.bible.renderedAssets?.shotAssets ?? [];
    expect(finalShots).toHaveLength(20);
    for (let i = 0; i < 20; i += 1) {
      if (i === 3) {
        expect(finalShots[i].filePath).toBe('/tmp/repaired-video-3.mp4');
      } else if (i === 12) {
        expect(finalShots[i].filePath).toBe(path.join(tmpDir, 'repaired-still-0.png'));
      } else {
        expect(finalShots[i].filePath).toBe(shotAssets[i].filePath);
        expect(finalShots[i].contentHash).toBe(shotAssets[i].contentHash);
        expect(finalShots[i].cached).toBe(true);
        expect(finalShots[i].costUsd).toBe(0);
      }
    }

    // Repair history logged with delta cost & before/after verdicts
    expect(result.history).toHaveLength(1);
    expect(result.history[0].beforeVerdict).toBe('surgical_fix');
    expect(result.history[0].afterVerdict).toBe('pass');
    expect(result.history[0].costUsd).toBeCloseTo(0.17, 4); // $0.12 video + $0.02 still + $0.03 critic
  });

  it('escalates immediately without spending when > 30% of beats fail', async () => {
    const { bible } = make20BeatBible();
    const generateStillsFn = vi.fn();
    const generateVideoClipFn = vi.fn();
    const renderAndCritiqueFn = vi.fn();

    // 7/20 = 35% > 30% cap
    const defects = [0, 1, 2, 4, 5, 6, 7].map((i) => ({
      beatId: `0:${i}`,
      chapterIndex: 0,
      timestampSec: i * 4,
      category: 'visual_mismatch',
      severity: 'blocking' as const,
      repairTarget: 'still' as const,
      detail: `Defect on beat ${i}`,
    }));

    const result = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.5,
      initialRenderResult: {
        mp4Path: '/tmp/out-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Too many shots failed.',
          defects,
          evaluatedAt: '2026-12-15T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });

    expect(result.status).toBe('escalated_too_many_defects');
    expect(result.totalDeltaCostUsd).toBe(0);
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(generateVideoClipFn).not.toHaveBeenCalled();
    expect(renderAndCritiqueFn).not.toHaveBeenCalled();
    expect(result.history[0].escalated).toBe(true);
  });

  it('respects MAX_VIDEO_REPAIR_LOOPS = 2 hard cap and keeps highest-scoring cut', async () => {
    const { bible } = make20BeatBible();
    const generateStillsFn = vi.fn(async (params: GenerateStillsParams): Promise<GeneratedStillsResult> => ({
      imagePaths: params.scenePrompts.map((_, i) => path.join(tmpDir, `still-${i}.png`)),
      provider: 'openai',
      model: 'gpt-image-1',
      costUsd: '0.010000',
      promptIndexes: [0],
    }));

    const failRound = (score: number, label: string): RenderAndCritiqueResult => ({
      mp4Path: `/tmp/out-${label}.mp4`,
      verdict: {
        verdict: 'surgical_fix',
        overallPass: false,
        rationale: label,
        dimensionScores: { overallCoherence: score },
        defects: [
          {
            beatId: '0:12',
            chapterIndex: 1,
            timestampSec: 50,
            category: 'visual_mismatch',
            severity: 'blocking',
            repairTarget: 'still',
            detail: 'Still mismatched',
          },
        ],
        costUsd: 0.02,
        evaluatedAt: `2026-12-15T00:00:0${label === 'r1' ? 1 : 2}.000Z`,
      },
      criticCostUsd: 0.02,
    });

    const renderAndCritiqueFn = vi
      .fn()
      .mockResolvedValueOnce(failRound(7, 'r1')) // improves from 5 -> 7 (new best)
      .mockResolvedValueOnce(failRound(7, 'r2')); // ties 7, still fails -> stops at round 2!

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRepairLoops: 5, // must be hard-capped to MAX_VIDEO_REPAIR_LOOPS (2)
      maxRunCostUsd: 2.0,
      initialRenderResult: failRound(5, 'r0'),
      assetRouterOptions: { generateStillsFn },
    });

    expect(res.roundsCompleted).toBe(MAX_VIDEO_REPAIR_LOOPS);
    expect(res.status).toBe('needs_human_review');
    expect(res.bestCut.mp4Path).toBe('/tmp/out-r1.mp4');
    expect(res.bestRound).toBe(1);
    expect(renderAndCritiqueFn).toHaveBeenCalledTimes(2);
    expect(res.history).toHaveLength(2);
  });

  it('aborts and retains best cut when repair worsens quality', async () => {
    const { bible } = make20BeatBible();
    const generateStillsFn = vi.fn(async (): Promise<GeneratedStillsResult> => ({
      imagePaths: [path.join(tmpDir, 'worse.png')],
      provider: 'openai',
      model: 'gpt-image-1',
      costUsd: '0.010000',
      promptIndexes: [0],
    }));

    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-worse.mp4',
      verdict: {
        verdict: 'surgical_fix',
        overallPass: false,
        rationale: 'Worse after repair',
        dimensionScores: { overallCoherence: 3 },
        defects: [
          {
            beatId: '0:12',
            chapterIndex: 1,
            timestampSec: 50,
            category: 'artifact',
            severity: 'blocking',
            repairTarget: 'still',
            detail: 'Bad artifacts',
          },
        ],
        costUsd: 0.02,
        evaluatedAt: '2026-12-15T00:00:02.000Z',
      },
      criticCostUsd: 0.02,
    }));

    const initialCut: RenderAndCritiqueResult = {
      mp4Path: '/tmp/out-r0-good.mp4',
      verdict: {
        verdict: 'surgical_fix',
        overallPass: false,
        rationale: 'Initial cut',
        dimensionScores: { overallCoherence: 7 },
        defects: [
          {
            beatId: '0:12',
            chapterIndex: 1,
            timestampSec: 50,
            category: 'visual_mismatch',
            severity: 'blocking',
            repairTarget: 'still',
            detail: 'Minor mismatch',
          },
        ],
        costUsd: 0.02,
        evaluatedAt: '2026-12-15T00:00:00.000Z',
      },
    };

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      initialRenderResult: initialCut,
      assetRouterOptions: { generateStillsFn },
    });

    expect(res.status).toBe('needs_human_review');
    expect(res.bestCut.mp4Path).toBe('/tmp/out-r0-good.mp4');
    expect(res.bestRound).toBe(0);
    expect(res.bestScore).toBe(scoreCriticVerdict(initialCut.verdict));
    expect(res.roundsCompleted).toBe(1);
  });

  it('repairs card, audio_line, and pacing targets with zero unnecessary media regeneration', async () => {
    const { bible } = make20BeatBible();
    const generateStillsFn = vi.fn();
    const generateVideoClipFn = vi.fn();
    const repairAudioFn = vi.fn(async () => ({
      costUsd: 0.04,
      words: [{ text: 'Updated', startMs: 0, endMs: 400 }],
      narrationAudioPath: '/tmp/repaired-narration.mp3',
    }));
    const renderAndCritiqueFn = vi.fn(async (ctx: { bible: ProductionBible; regeneratedAudioChapters: number[] }): Promise<RenderAndCritiqueResult> => {
      const card = ctx.bible.visualPlan?.beats.find((b) => b.beatId === '0:15')?.cardSpec as { title?: string } | undefined;
      expect(card?.title ?? '').not.toMatch(/vs\.$/i);
      const pacedBeat = ctx.bible.visualPlan?.beats.find((b) => b.beatId === '0:6');
      expect(pacedBeat?.cameraIntent).toBe('push-in');
      expect(ctx.regeneratedAudioChapters).toEqual([1]);
      return {
        mp4Path: '/tmp/out-r1.mp4',
        verdict: makePassVerdict(9),
        criticCostUsd: 0.02,
      };
    });

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      repairAudioFn,
      initialRenderResult: {
        mp4Path: '/tmp/out-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Card, pacing, and audio defects.',
          defects: [
            {
              beatId: '0:15',
              chapterIndex: 1,
              timestampSec: 60,
              category: 'card_truncated',
              severity: 'blocking',
              repairTarget: 'card',
              detail: 'Card title ends in dangling vs.',
            },
            {
              beatId: '0:6',
              chapterIndex: 0,
              timestampSec: 25,
              category: 'pacing_hold_exceeded',
              severity: 'blocking',
              repairTarget: 'pacing',
              detail: 'Static hold too long',
            },
            {
              chapterIndex: 1,
              timestampSec: 48,
              category: 'audio_qa_dropped_word',
              severity: 'blocking',
              repairTarget: 'audio_line',
              detail: 'Slurred phrase in chapter 2',
            },
          ],
          evaluatedAt: '2026-12-15T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(generateVideoClipFn).not.toHaveBeenCalled();
    expect(repairAudioFn).toHaveBeenCalledTimes(1);
    expect(res.bible.renderedAssets?.wordTimestamps).toEqual([{ text: 'Updated', startMs: 0, endMs: 400 }]);
    expect(res.totalDeltaCostUsd).toBeCloseTo(0.06, 4);
  });

  it('aborts cleanly before dispatch when remaining budget is below estimated repair cost', async () => {
    const { bible } = make20BeatBible();
    const generateStillsFn = vi.fn();
    const generateVideoClipFn = vi.fn();
    const renderAndCritiqueFn = vi.fn();

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 1.0,
      priorSpentUsd: 0.99,
      initialRenderResult: {
        mp4Path: '/tmp/out-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Needs clip regen',
          defects: [
            {
              beatId: '0:3',
              chapterIndex: 0,
              timestampSec: 12,
              category: 'reversed_motion',
              severity: 'blocking',
              repairTarget: 'video_clip',
              detail: 'Motion reversed',
            },
          ],
          evaluatedAt: '2026-12-15T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });

    expect(res.status).toBe('needs_human_review');
    expect(res.budgetExhausted).toBe(true);
    expect(generateVideoClipFn).not.toHaveBeenCalled();
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(renderAndCritiqueFn).not.toHaveBeenCalled();
  });

  it('resolves pacing_hold_exceeded on offending still beatId at t=90s to <= 7.2s holds with $0 media regeneration', async () => {
    const { bible, shotAssets } = make20BeatBible();
    const targetIdx = 14;
    bible.visualPlan!.beats[targetIdx] = {
      ...bible.visualPlan!.beats[targetIdx],
      beatId: '1:4',
      chapterIndex: 1,
      spokenAnchor: 'Because lock chambers needed millions of gallons of freshwater per ship transit',
      estimatedDurationSec: 7.7,
      cameraIntent: 'push-in',
    };
    shotAssets[targetIdx] = {
      ...shotAssets[targetIdx],
      beatId: '1:4',
    };

    const generateStillsFn = vi.fn();
    const generateVideoClipFn = vi.fn();
    const renderAndCritiqueFn = vi.fn(async (ctx: RenderAndCritiqueContext): Promise<RenderAndCritiqueResult> => {
      const stillBeats = (ctx.bible.visualPlan?.beats ?? []).filter((b) => b.beatId.startsWith('1:4'));
      expect(stillBeats).toHaveLength(2);
      for (const b of stillBeats) {
        expect(b.estimatedDurationSec).toBeLessThanOrEqual(7.2);
        expect(b.maxHoldSec).toBeLessThanOrEqual(7.2);
      }
      return {
        mp4Path: '/tmp/out-r1-pacing-fixed.mp4',
        verdict: {
          verdict: 'pass',
          overallPass: true,
          rationale: 'All holds <= 7.2s.',
          dimensionScores: { pacingVariety: 9, overallCoherence: 9 },
          defects: [],
          costUsd: 0.02,
          evaluatedAt: '2026-12-16T00:00:01.000Z',
        },
        criticCostUsd: 0.02,
      };
    });

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 1.0,
      priorSpentUsd: 0.2,
      initialRenderResult: {
        mp4Path: '/tmp/out-r0.mp4',
        verdict: {
          verdict: 'rewrite',
          overallPass: false,
          rationale: 'AI still shot 1:4 is 7.7s (limit 7.5s).',
          defects: [
            {
              beatId: '1:4',
              chapterIndex: 1,
              timestampSec: 90,
              endSec: 97.7,
              category: 'pacing_hold_exceeded',
              severity: 'blocking',
              repairTarget: 'pacing',
              detail: "AI still shot '1:4' is 7.7s (pacing limit: 7.5s); split or tighten still hold",
            },
          ],
          evaluatedAt: '2026-12-16T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(res.touchedBeatIds).toEqual(['1:4']);
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(generateVideoClipFn).not.toHaveBeenCalled();
    expect(res.bible.renderedAssets?.shotAssets).toHaveLength(21);
    const cloned = res.bible.renderedAssets?.shotAssets.find((s) => s.beatId === '1:4__hold2');
    expect(cloned).toMatchObject({ cached: true, costUsd: 0, filePath: shotAssets[targetIdx].filePath });
  });

  it('extracts spoken-token replacements across detail + fixGuidance split and falls back deterministically for 4+ digit numbers', () => {
    // Reproduces the exact B2 beat 0:5 split where `detail` quoted the garbled speech and `fixGuidance` gave the spoken words.
    const ch0 =
      'On February 1, 1953, dikes were breached across Zeeland, and 1,836 people died in the Netherlands.';
    const exactSplitDefects = [
      {
        beatId: '0:5',
        chapterIndex: 0,
        timestampSec: 20.75,
        category: 'narration_prosody',
        severity: 'blocking' as const,
        repairTarget: 'audio_line' as const,
        detail:
          "Severe synthetic narration stumble during the casualty clause: the narrator stutters 'In one at a in hu-hundred thirty-six' instead of clearly pronouncing 'and 1,836 people died in the Netherlands'.",
        fixGuidance:
          "Re-generate or re-record the voice line for beat 0:5 so that '1,836' is articulated cleanly as 'one thousand eight hundred thirty-six' without synthetic stutters.",
      },
    ];
    expect(extractSpokenTokenReplacements(exactSplitDefects, [ch0])).toEqual([
      { raw: '1,836', spoken: 'one thousand eight hundred thirty-six' },
    ]);

    // Deterministic fallback when Critic flags a 4+ digit number without spelling out replacement words (while ignoring unflagged calendar year context).
    const fallbackCh = 'In 1953, responders recorded 2,450 breaches along the estuary.';
    const fallbackDefects = [
      {
        beatId: '0:0',
        chapterIndex: 0,
        timestampSec: 2.0,
        category: 'audio_narration_glitch',
        severity: 'blocking' as const,
        repairTarget: 'audio_line' as const,
        detail: "Narration garbles '2,450' right after 'In 1953'.",
      },
    ];
    expect(extractSpokenTokenReplacements(fallbackDefects, [fallbackCh])).toEqual([
      { raw: '2,450', spoken: 'two thousand four hundred fifty' },
    ]);
    expect(numberTokenToSpokenEnglish('1,836')).toBe('one thousand eight hundred thirty-six');
  });

  it('sanitizes translucent ghost-outline phrasing and clears cross-dissolve when repairing compositing defects on a still', async () => {
    const { bible } = make20BeatBible();
    const targetBeat = bible.visualPlan!.beats[12];
    targetBeat.transitionOut = 'cross-dissolve';
    targetBeat.stillPrompt =
      'Plan-view diagram of moving steel gates pivoting out from concrete foundations, faint lighter ghost outlines of their docked positions beside the banks. Clean margins.';

    const seenPrompts: string[] = [];
    const generateStillsFn = vi.fn(async (params: GenerateStillsParams): Promise<GeneratedStillsResult> => {
      seenPrompts.push(...params.scenePrompts);
      const p = path.join(tmpDir, 'repaired-still-212.png');
      await fs.writeFile(p, Buffer.from('repaired-no-ghost'));
      return {
        imagePaths: [p],
        provider: 'openai',
        model: 'gpt-image-1',
        costUsd: '0.020000',
        promptIndexes: [0],
      };
    });

    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-r1-clean-still.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.03,
    }));

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 1.0,
      priorSpentUsd: 0.2,
      initialRenderResult: {
        mp4Path: '/tmp/out-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Double exposure bleed on still',
          defects: [
            {
              beatId: '0:12',
              chapterIndex: 1,
              timestampSec: 50,
              category: 'compositing_artifact',
              severity: 'blocking',
              repairTarget: 'still',
              detail: '50% opacity ghosted double exposure across beat.',
              fixGuidance: 'Eliminate static double-exposed composite and use clean hard cut.',
            },
          ],
          evaluatedAt: '2026-12-16T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(seenPrompts).toHaveLength(1);
    expect(seenPrompts[0].toLowerCase()).not.toContain('ghost outline');
    expect(seenPrompts[0]).toContain('clean crisp dashed reference lines');
    expect(res.bible.visualPlan?.beats[12].transitionOut).toBe('cut');
  });

  it('repairs motion-diagram beats via targeted VisualDirector redirection and falls back to ai-still if defect repeats', async () => {
    const { bible } = make20BeatBible();
    bible.visualPlan!.beats[15] = {
      beatId: '0:15',
      chapterIndex: 1,
      clauseText: 'Gate closes against surge.',
      spokenAnchor: 'Gate closes against',
      visualStrategy: 'motion-diagram',
      motionDiagram: {
        kind: 'chamber-and-barrier',
        zones: [{ id: 'z1', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
      },
      stillPrompt: 'Fallback gate diagram',
      estimatedDurationSec: 4.5,
    };

    const generateStillsFn = vi.fn(async (): Promise<GeneratedStillsResult> => {
      const p = path.join(tmpDir, 'diag-fallback-still.png');
      await fs.writeFile(p, Buffer.from('fallback-png'));
      return {
        imagePaths: [p],
        provider: 'openai',
        model: 'gpt-image-1',
        costUsd: '0.013000',
        promptIndexes: [0],
      };
    });

    const repairMotionDiagramFn = vi.fn(async () => ({
      ok: true as const,
      motionDiagram: {
        kind: 'chamber-and-barrier',
        title: 'Fixed Gate Direction',
        zones: [{ id: 'z1', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
      },
      costUsd: 0.005,
      summary: 're-directed chamber-and-barrier',
    }));

    let evalRound = 0;
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => {
      evalRound += 1;
      if (evalRound === 1) {
        // Defect repeats on round 1 -> round 2 must downgrade to ai-still!
        return {
          mp4Path: '/tmp/out-diag-r1.mp4',
          verdict: {
            verdict: 'surgical_fix',
            overallPass: false,
            rationale: 'Still wrong direction',
            defects: [
              {
                beatId: '0:15',
                chapterIndex: 1,
                timestampSec: 60,
                category: 'diagram_direction',
                severity: 'blocking',
                repairTarget: 'card',
                detail: 'Gate still moves wrong direction.',
                fixGuidance: 'Reverse barrier closing angle.',
              },
            ],
            evaluatedAt: '2026-12-20T00:01:00.000Z',
          },
          criticCostUsd: 0.02,
        };
      }
      return {
        mp4Path: '/tmp/out-diag-r2.mp4',
        verdict: makePassVerdict(9),
        criticCostUsd: 0.02,
      };
    });

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 1.5,
      priorSpentUsd: 0.1,
      repairMotionDiagramFn,
      initialRenderResult: {
        mp4Path: '/tmp/out-diag-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Diagram defect on beat 0:15',
          defects: [
            {
              beatId: '0:15',
              chapterIndex: 1,
              timestampSec: 60,
              category: 'diagram_direction',
              severity: 'blocking',
              repairTarget: 'card',
              detail: 'Barrier opens instead of closing.',
              fixGuidance: 'Close barrier from 0 to 1.',
            },
          ],
          evaluatedAt: '2026-12-20T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(repairMotionDiagramFn).toHaveBeenCalledTimes(1);
    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(res.bible.visualPlan?.beats[15].visualStrategy).toBe('ai-still');
  });

  it('downgrades repeat-failing generative-video beat to ai-still on Round 2 instead of repeating clip regen', async () => {
    const { bible } = make20BeatBible();
    const generateVideoClipFn = vi.fn(async (req: { durationSec?: number }) => {
      const p = path.join(tmpDir, 'veo-repeat.mp4');
      await fs.writeFile(p, Buffer.from('veo-repeat-mp4'));
      return {
        videoPath: p,
        provider: 'fal' as const,
        model: 'fal-ai/veo3.1/lite',
        modelKey: 'veo-lite' as const,
        durationSec: req.durationSec ?? 4,
        resolution: '720p' as const,
        audio: false,
        costUsd: '0.120000',
        cached: false,
        contentHash: 'veo-repeat',
      };
    });
    const generateStillsFn = vi.fn(async () => {
      const p = path.join(tmpDir, 'downgraded-still.png');
      await fs.writeFile(p, Buffer.from('downgraded-still-png'));
      return {
        imagePaths: [p],
        provider: 'openai' as const,
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: '0.013000',
        promptIndexes: [0],
      };
    });

    let evalRound = 0;
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => {
      evalRound += 1;
      if (evalRound === 1) {
        return {
          mp4Path: '/tmp/out-clip-r1.mp4',
          verdict: {
            verdict: 'surgical_fix',
            overallPass: false,
            rationale: 'Clip 0:3 still shows hallucinated overlay.',
            defects: [
              {
                beatId: '0:3',
                chapterIndex: 0,
                timestampSec: 12,
                category: 'visual_physics_error',
                severity: 'blocking',
                repairTarget: 'video_clip',
                detail: 'Veo clip still renders impossible airborne water trajectory.',
                fixGuidance: 'Replace with a clean side-elevation architectural still.',
              },
            ],
            evaluatedAt: '2026-12-20T00:01:00.000Z',
          },
          criticCostUsd: 0.02,
        };
      }
      return {
        mp4Path: '/tmp/out-clip-r2.mp4',
        verdict: makePassVerdict(9),
        criticCostUsd: 0.02,
      };
    });

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.1,
      initialRenderResult: {
        mp4Path: '/tmp/out-clip-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Clip 0:3 broken physics',
          defects: [
            {
              beatId: '0:3',
              chapterIndex: 0,
              timestampSec: 12,
              category: 'visual_physics_error',
              severity: 'blocking',
              repairTarget: 'video_clip',
              detail: 'Impossible airborne arc.',
              fixGuidance: 'Show sluice gates raised horizontally.',
            },
          ],
          evaluatedAt: '2026-12-20T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(generateVideoClipFn).toHaveBeenCalledTimes(1);
    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(res.bible.visualPlan?.beats[3].visualStrategy).toBe('ai-still');
    expect(res.bible.visualPlan?.beats[3].cameraIntent).toBe('push-in');
  });

  it('drops off-target detailLoupe on ai-still at $0.00 media cost instead of regenerating conflicting inset stills', async () => {
    const { bible } = make20BeatBible();
    bible.visualPlan!.beats[2].detailLoupe = {
      anchorX: 0.2,
      anchorY: 0.55,
      cxPct: 0.7,
      cyPct: 0.35,
      radiusPx: 150,
      zoomFactor: 2.4,
      label: 'Pivot joint',
      revealAt: 0.25,
      accentTone: 'fluid',
    };

    const generateStillsFn = vi.fn();
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-loupe-fixed.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.1,
      initialRenderResult: {
        mp4Path: '/tmp/out-loupe-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Loupe anchor misses target.',
          defects: [
            {
              beatId: '0:2',
              chapterIndex: 0,
              timestampSec: 8,
              category: 'visual_mismatch',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Circular detail loupe inset points at open water instead of the pivot.',
              fixGuidance: 'Remove or reposition the circular loupe inset.',
            },
          ],
          evaluatedAt: '2026-12-21T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(res.bible.visualPlan?.beats[2].detailLoupe).toBeUndefined();
    expect(res.history[0].action).toContain('drop detailLoupe:0:2');
  });

  it('strips detailLoupe on motion-diagram at $0.00 without invoking repairMotionDiagramFn or downgrading to ai-still', async () => {
    const { bible } = make20BeatBible();
    bible.visualPlan!.beats[2].visualStrategy = 'motion-diagram';
    bible.visualPlan!.beats[2].motionDiagram = {
      kind: 'chamber-and-barrier',
      title: 'Two floating arms',
      tone: 'light',
      zones: [
        { id: 'channel', rect: { x: 0, y: 170, w: 1000, h: 220 }, shape: 'rect', tone: 'fluid' },
        { id: 'arm-n', label: 'Hollow steel arm', rect: { x: 60, y: 110, w: 380, h: 70 }, shape: 'iso-block', tone: 'structure' },
      ],
    };
    bible.visualPlan!.beats[2].detailLoupe = {
      anchorX: 0.08,
      anchorY: 0.26,
      cxPct: 0.62,
      cyPct: 0.45,
      radiusPx: 150,
      zoomFactor: 2.5,
      label: 'Ball-and-socket joint',
    };

    const generateStillsFn = vi.fn();
    const generateVideoClipFn = vi.fn();
    const repairMotionDiagramFn = vi.fn();
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-md-loupe-fixed.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.1,
      repairMotionDiagramFn,
      initialRenderResult: {
        mp4Path: '/tmp/out-md-loupe-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Loupe inset magnifies empty margin.',
          defects: [
            {
              beatId: '0:2',
              chapterIndex: 0,
              timestampSec: 8,
              category: 'visual_mismatch',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'The circular detailLoupe inset points at an empty background square instead of the joint.',
              fixGuidance: 'Remove the circular magnifier inset.',
            },
          ],
          evaluatedAt: '2026-12-21T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(repairMotionDiagramFn).not.toHaveBeenCalled();
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(res.bible.visualPlan?.beats[2].visualStrategy).toBe('motion-diagram');
    expect(res.bible.visualPlan?.beats[2].detailLoupe).toBeUndefined();
    expect(res.history[0].action).toContain('drop detailLoupe:0:2');
  });

  it('regenerates the background still while preserving place-date-lower-third when Critic flags an era anachronism on card or still target', async () => {
    const { bible } = make20BeatBible();
    bible.visualPlan!.beats[4] = {
      beatId: '0:4',
      chapterIndex: 0,
      clauseText: 'That is the difference from 1953.',
      spokenAnchor: 'That is the difference',
      visualStrategy: 'editorial-card',
      cardSpec: {
        kind: 'place-date-lower-third',
        place: 'North Sea coast',
        date: '1953',
        position: 'bottom',
      },
      stillPrompt: 'Side-elevation of a coastal dike under storm surge on warm ivory',
      estimatedDurationSec: 3.0,
    };

    const generateStillsFn = vi.fn(async (params: GenerateStillsParams): Promise<GeneratedStillsResult> => {
      const p = path.join(tmpDir, 'repaired-1953-dike.png');
      await fs.writeFile(p, Buffer.from('repaired-1953'));
      expect(params.scenePrompts[0]).toContain('mid-20th-century');
      expect(params.scenePrompts[0]).toContain('bottom-left area clean negative space');
      expect(params.scenePrompts[0]).not.toContain('North Sea coast — 1953');
      expect(params.repairNonces?.[0]).toBeTruthy();
      return {
        imagePaths: [p],
        provider: 'openai',
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: '0.013000',
        promptIndexes: [0],
      };
    });

    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-1953-fixed.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));

    const resCardTarget = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.1,
      initialRenderResult: {
        mp4Path: '/tmp/out-1953-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Lower-third card cites 1953 over modern cranes.',
          defects: [
            {
              beatId: '0:4',
              chapterIndex: 0,
              timestampSec: 16,
              category: 'factual_contradiction',
              severity: 'blocking',
              repairTarget: 'card',
              detail: 'Lower-third card reads 1953, but background depicts modern 1990s container cranes.',
              fixGuidance: 'Replace background with a 1953-era stormy coastal dike illustration.',
            },
          ],
          evaluatedAt: '2026-12-21T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(resCardTarget.status).toBe('repaired_and_passed');
    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(resCardTarget.bible.visualPlan?.beats[4].visualStrategy).toBe('editorial-card');
    expect(resCardTarget.history[0].action).toContain('card+over_still_regen:0:4');

    const resStillTarget = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.1,
      initialRenderResult: {
        mp4Path: '/tmp/out-1953-r0b.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Background still anachronism.',
          defects: [
            {
              beatId: '0:4',
              chapterIndex: 0,
              timestampSec: 16,
              category: 'visual_physics_error',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Background still depicts modern container cranes under a 1953 lower-third.',
              fixGuidance: 'Show a 1953-era earthen dike.',
            },
          ],
          evaluatedAt: '2026-12-21T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(resStillTarget.status).toBe('repaired_and_passed');
    expect(generateStillsFn).toHaveBeenCalledTimes(2);
    expect(resStillTarget.bible.visualPlan?.beats[4].visualStrategy).toBe('editorial-card');
    expect(resStillTarget.history[0].action).toContain('regen over_still:0:4');
  });

  it('respects noAudioRepair and targetBeatIds during targeted single-pass repair', async () => {
    const { bible, dir, tmpDir } = await (async () => {
      const base = make20BeatBible();
      const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rc-targeted-'));
      const png = path.join(tmp, 'fixed.png');
      await fs.writeFile(png, Buffer.from('PNG'));
      return { bible: base.bible, dir: png, tmpDir: tmp };
    })();
    try {

    const generateStillsFn = vi.fn(async (p: { scenePrompts: string[] }) => ({
      imagePaths: p.scenePrompts.map(() => dir),
      promptIndexes: p.scenePrompts.map((_, i) => i),
      provider: 'openai' as const,
      model: 'gpt-image-2.5-flare-2026-09-08',
      costUsd: '0.010000',
    }));
    const repairAudioFn = vi.fn();
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-targeted-r1.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRepairLoops: 1,
      noAudioRepair: true,
      targetBeatIds: ['0:4'],
      maxRunCostUsd: 0.8,
      priorSpentUsd: 0,
      repairAudioFn,
      initialRenderResult: {
        mp4Path: '/tmp/out-targeted-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Audio + two visuals flagged.',
          defects: [
            {
              beatId: '0:1',
              chapterIndex: 0,
              timestampSec: 4,
              category: 'narration_mispronunciation',
              severity: 'blocking',
              repairTarget: 'audio_line',
              detail: 'Audio line mispronounced.',
            },
            {
              beatId: '0:2',
              chapterIndex: 0,
              timestampSec: 8,
              category: 'visual_physics_error',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Unselected beat still.',
            },
            {
              beatId: '0:4',
              chapterIndex: 0,
              timestampSec: 16,
              category: 'visual_physics_error',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Selected beat still.',
              fixGuidance: 'Fix 0:4 cleanly.',
            },
          ],
          evaluatedAt: '2026-12-22T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(repairAudioFn).not.toHaveBeenCalled();
    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(res.touchedBeatIds).toEqual(['0:4']);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('escalates ai-still mechanical-state or reversed-flow defects to motion-diagram instead of retrying gpt-image', async () => {
    const { bible } = make20BeatBible();
    const generateStillsFn = vi.fn();
    const repairMotionDiagramFn = vi.fn(async ({ beat }: { beat: { beatId: string; clauseText: string } }) => ({
      ok: true as const,
      costUsd: 0.015,
      summary: `Converted ${beat.beatId} to sealed barrier diagram`,
      motionDiagram: {
        variant: 'chamber-pressure' as const,
        theme: { tone: 'light' as const },
        title: 'Closed Flood Gate Seal',
        callout: 'Water sealed out',
        zones: [{ label: 'Harbor side', tone: 'water' as const, rect: { x: 40, y: 120, w: 400, h: 280 } }],
        flows: [{ points: [{ x: 420, y: 260 }, { x: 320, y: 260 }], label: 'Blocked', tone: 'water' as const }],
        barriers: [{ label: 'Lowered gate', rect: { x: 440, y: 100, w: 32, h: 320 }, tone: 'structure' as const, animation: { type: 'slide-y' as const, fromY: 40, toY: 100, startAt: 0.1, endAt: 0.4 } }],
        metrics: [],
        annotations: [],
        callouts: [],
      },
    }));

    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-escalated-r1.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRepairLoops: 1,
      maxRunCostUsd: 1.0,
      priorSpentUsd: 0,
      repairMotionDiagramFn,
      initialRenderResult: {
        mp4Path: '/tmp/out-escalated-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Mechanical gate state inverted.',
          defects: [
            {
              beatId: '0:2',
              chapterIndex: 0,
              timestampSec: 8,
              category: 'visual_physics_error',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Floodgates are drawn raised and open while surge passes underneath.',
              fixGuidance: 'Show gates lowered and sealed shut against high tide.',
            },
            {
              beatId: '0:5',
              chapterIndex: 0,
              timestampSec: 20,
              category: 'reversed_flow_direction',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Discharge flow arrow points downward instead of upward.',
              fixGuidance: 'Invert arrow direction.',
            },
          ],
          evaluatedAt: '2026-12-22T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn: vi.fn() },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(repairMotionDiagramFn).toHaveBeenCalledTimes(2);
    expect(res.bible.visualPlan?.beats[2].visualStrategy).toBe('motion-diagram');
    expect(res.bible.visualPlan?.beats[2].cameraIntent).toBe('static-diagram');
    expect(res.bible.visualPlan?.beats[5].visualStrategy).toBe('motion-diagram');
    expect(res.bible.renderedAssets?.shotAssets[2].strategy).toBe('motion-diagram');
    expect(res.bible.renderedAssets?.shotAssets[5].strategy).toBe('motion-diagram');
    expect(res.history[0].action).toContain('escalate ai-still->motion-diagram:0:2');
    expect(res.history[0].action).toContain('escalate ai-still->motion-diagram:0:5');
  });

  it('clamps chamber-and-barrier slide fromValue to toValue at $0.00 when Critic flags a hovering gap before sealing', async () => {
    const { bible } = make20BeatBible();
    bible.visualPlan!.beats[2] = {
      beatId: '0:2',
      chapterIndex: 0,
      clauseText: 'Gate stays sealed against the surge.',
      spokenAnchor: 'Gate stays sealed',
      visualStrategy: 'motion-diagram',
      cameraIntent: 'static-diagram',
      motionDiagram: {
        kind: 'chamber-and-barrier',
        variant: 'chamber-and-barrier',
        theme: { tone: 'light' },
        title: 'Surge held back',
        zones: [
          { id: 'sea', label: 'Seaward', tone: 'water', x: 40, y: 150, width: 420, height: 290 },
          { id: 'sill', label: 'Sill', tone: 'soil', x: 40, y: 440, width: 920, height: 80 },
        ],
        barriers: [
          {
            id: 'gate',
            label: 'Sealed gate',
            x: 470,
            y: 150,
            width: 60,
            height: 290,
            motion: 'slide-y',
            fromValue: 0,
            toValue: 1,
            startAt: 0,
            endAt: 0.5,
            tone: 'structure',
          },
        ],
      },
      estimatedDurationSec: 3.0,
    };
    const repairMotionDiagramFn = vi.fn();
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-clamp-r1.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));

    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRepairLoops: 1,
      maxRunCostUsd: 0.5,
      priorSpentUsd: 0,
      repairMotionDiagramFn,
      initialRenderResult: {
        mp4Path: '/tmp/out-clamp-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Gate hovers above sill.',
          defects: [
            {
              beatId: '0:2',
              chapterIndex: 0,
              timestampSec: 8,
              category: 'visual_contradiction',
              severity: 'blocking',
              repairTarget: 'video_clip',
              detail: "Barrier 'Sealed gate' hovers leaving an open gap above the sill.",
              fixGuidance: 'Seal the gate firmly against the sill.',
            },
          ],
          evaluatedAt: '2026-12-23T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn: vi.fn(), generateVideoClipFn: vi.fn() },
    });

    expect(res.status).toBe('repaired_and_passed');
    expect(repairMotionDiagramFn).not.toHaveBeenCalled();
    const diag = res.bible.visualPlan?.beats[2].motionDiagram as
      | { variant: string; barriers?: Array<{ fromValue?: number; toValue?: number }> }
      | undefined;
    expect(diag?.variant).toBe('chamber-and-barrier');
    expect(diag?.barriers?.[0].fromValue).toBe(1);
    expect(diag?.barriers?.[0].toValue).toBe(1);
    expect(res.history[0].action).toContain('clamp motion_diagram_barrier_closed:0:2 ($0.00)');
  });
});

describe('P4-T4 AC4: $0.00 corner-crop recovery for generative-video', () => {
  const cornerDefect = {
    beatId: '0:3',
    chapterIndex: 0,
    timestampSec: 12,
    category: 'hallucinated_text',
    severity: 'blocking' as const,
    repairTarget: 'video_clip' as const,
    detail: 'Garbled watermark lettering appears in the bottom-right corner of an otherwise clean clip.',
    fixGuidance: 'Remove the corner watermark.',
  };

  it('plans a 1.08x punch-in anchored opposite the flagged corner, escalates once, then yields to regen', () => {
    const { bible } = make20BeatBible();
    const beat = bible.visualPlan!.beats[3];
    const first = planVideoCornerCrop(beat, [cornerDefect]);
    expect(first).toMatchObject({ scale: VIDEO_CORNER_CROP_SCALE, anchorX: 0, anchorY: 0 });
    beat.videoCropOverride = first!;
    expect(planVideoCornerCrop(beat, [cornerDefect])?.scale).toBe(VIDEO_CORNER_CROP_ESCALATED_SCALE);
    beat.videoCropOverride = { ...first!, scale: VIDEO_CORNER_CROP_ESCALATED_SCALE };
    expect(planVideoCornerCrop(beat, [cornerDefect])).toBeNull();
  });

  it('refuses non-localized, non-text, or excluded-category defects and non-video beats', () => {
    const { bible } = make20BeatBible();
    const beat = bible.visualPlan!.beats[3];
    expect(planVideoCornerCrop(beat, [{ ...cornerDefect, detail: 'Garbled text floats in the center of the frame.' }])).toBeNull();
    expect(planVideoCornerCrop(beat, [{ ...cornerDefect, detail: 'The piston moves backwards near the left edge.', fixGuidance: undefined }])).toBeNull();
    expect(planVideoCornerCrop(beat, [{ ...cornerDefect, category: 'video_clip_pacing' }])).toBeNull();
    expect(planVideoCornerCrop(beat, [cornerDefect, { ...cornerDefect, detail: 'Watermark text on the top-left corner too.' }])).toBeNull();
    expect(planVideoCornerCrop(bible.visualPlan!.beats[2], [cornerDefect])).toBeNull();
  });

  it('repairs a corner watermark at $0 media cost without calling Veo/Kling', async () => {
    const { bible } = make20BeatBible();
    const generateVideoClipFn = vi.fn();
    const generateStillsFn = vi.fn();
    const renderAndCritiqueFn = vi.fn(async (): Promise<RenderAndCritiqueResult> => ({
      mp4Path: '/tmp/out-crop-fixed.mp4',
      verdict: makePassVerdict(9),
      criticCostUsd: 0.02,
    }));
    const res = await runSurgicalRepairLoop(bible, renderAndCritiqueFn, {
      maxRunCostUsd: 2.0,
      priorSpentUsd: 0.1,
      initialRenderResult: {
        mp4Path: '/tmp/out-crop-r0.mp4',
        verdict: {
          verdict: 'surgical_fix',
          overallPass: false,
          rationale: 'Corner watermark.',
          defects: [cornerDefect],
          evaluatedAt: '2026-12-24T00:00:00.000Z',
        },
      },
      assetRouterOptions: { generateStillsFn, generateVideoClipFn },
    });
    expect(res.status).toBe('repaired_and_passed');
    expect(generateVideoClipFn).not.toHaveBeenCalled();
    expect(generateStillsFn).not.toHaveBeenCalled();
    expect(res.bible.visualPlan?.beats[3].videoCropOverride).toMatchObject({ scale: VIDEO_CORNER_CROP_SCALE });
    expect(res.bible.visualPlan?.beats[3].visualStrategy).toBe('generative-video');
    expect(res.history[0].action).toContain('crop video_clip:0:3');
  });
});
