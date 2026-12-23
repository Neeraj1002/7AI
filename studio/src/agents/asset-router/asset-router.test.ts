import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateVideoClip } from '../../ai-video';
import { NonTransientStageError, TransientStageError } from '../../run-pipeline/retry-with-backoff';
import type { ProductionBible } from '../../types/production-bible';
import { applyAssetRouterResultToBible, resolveAssetsForVisualPlan } from './index';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeBibleWithVisualPlan(): ProductionBible {
  return {
    version: 1,
    runId: 'ar-test-run',
    targetSeconds: 60,
    budgetUsd: 2.0,
    channelProfile: {
      visual: {
        defaultSource: 'hybrid',
        stylePrompt: 'Warm ivory architectural diagram',
        negativePrompt: 'no text',
      },
    },
    script: {
      status: 'approved',
      sanctionedScriptText: 'Hook sentence. Chart sentence. Stock sentence. Mechanism sentence.',
      sanctionedChapters: [
        { title: 'Chapter 1', text: 'Hook sentence. Chart sentence. Stock sentence. Mechanism sentence.' },
      ],
      drafts: [],
    },
    visualPlan: {
      continuityBible: {
        paletteTokens: ['warm ivory'],
        eraSetting: 'modern',
        scaleRules: ['left-to-right'],
        recurringEntities: [
          {
            id: 'aquifer_profile',
            label: 'Aquifer Profile',
            visualDescriptor: 'Layered clay and sand strata',
            orientationRule: 'Left-to-right cross section',
            era: 'modern',
          },
        ],
      },
      audioDirection: { audioLayer: 'calm' },
      beats: [
        {
          beatId: '0:0',
          chapterIndex: 0,
          clauseText: 'Hook sentence.',
          spokenAnchor: 'Hook sentence.',
          visualStrategy: 'generative-video',
          cameraIntent: 'none',
          transitionOut: 'cut',
          pacingIntent: 'hook-fast',
          estimatedDurationSec: 4,
          videoMode: 'text-to-video',
          videoDurationSec: 4,
          videoModel: 'veo-lite',
          videoPrompt: 'Sinking basin surface',
          stillPrompt: 'Sinking basin diagram',
          continuityRefs: ['aquifer_profile'],
        },
        {
          beatId: '0:1',
          chapterIndex: 0,
          clauseText: 'Chart sentence.',
          spokenAnchor: 'Chart sentence.',
          visualStrategy: 'editorial-card',
          cameraIntent: 'static-diagram',
          transitionOut: 'cut',
          cardSpec: {
            kind: 'stat-chart',
            title: 'Drop Rate',
            unit: 'cm/yr',
            items: [
              { label: 'Past', value: 5, displayValue: '5' },
              { label: 'Now', value: 40, displayValue: '40', highlight: true },
            ],
          },
        },
        {
          beatId: '0:2',
          chapterIndex: 0,
          clauseText: 'Stock sentence.',
          spokenAnchor: 'Stock sentence.',
          visualStrategy: 'stock-clip',
          cameraIntent: 'static-diagram',
          transitionOut: 'cut',
          stockQuery: 'city drainage canal aerial',
          stillPrompt: 'Drainage canal diagram',
        },
        {
          beatId: '0:3',
          chapterIndex: 0,
          clauseText: 'Mechanism sentence.',
          spokenAnchor: 'Mechanism sentence.',
          visualStrategy: 'generative-video',
          cameraIntent: 'none',
          transitionOut: 'cut',
          pacingIntent: 'explanatory-hold',
          estimatedDurationSec: 4,
          videoMode: 'image-to-video',
          videoDurationSec: 4,
          videoModel: 'veo-lite',
          videoPrompt: 'Clay pores compressing downward',
          stillPrompt: 'Porous clay cross-section',
          continuityRefs: ['aquifer_profile'],
        },
      ],
    },
  };
}

// P4-T4: the keyframe-first guard checks a still's PNG signature and size, so fixtures look like real PNGs.
function fakePng(label: string): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(label),
    Buffer.alloc(4096, 0),
  ]);
}

describe('AssetRouter budget caps, SHA-256 caching, and graceful downgrades', () => {
  it('refuses to dispatch media when script is not approved', async () => {
    const bible = makeBibleWithVisualPlan();
    bible.script!.status = 'drafting';
    await expect(resolveAssetsForVisualPlan(bible, { stub: true })).rejects.toBeInstanceOf(
      NonTransientStageError,
    );
  });

  it('caps generative-video seconds, routes stock/cards/stills, and downgrades on fal.ai & Pexels failures', async () => {
    const dir = await makeTempDir('ar-test-');
    const bible = makeBibleWithVisualPlan();
    bible.channelProfile.visual!.stylePrompt = 'Photographic editorial footage and motion graphics';

    // Add a 3rd generative-video beat that exceeds maxGenerativeVideoSeconds = 8 (4 + 4 + 4 = 12 > 8)
    bible.visualPlan!.beats.push({
      beatId: '0:4',
      chapterIndex: 0,
      clauseText: 'Extra video sentence.',
      spokenAnchor: 'Extra video sentence.',
      visualStrategy: 'generative-video',
      cameraIntent: 'none',
      transitionOut: 'cut',
      pacingIntent: 'standard',
      estimatedDurationSec: 4,
      videoMode: 'text-to-video',
      videoDurationSec: 4,
      videoModel: 'veo-lite',
      videoPrompt: 'Extra motion clip',
      stillPrompt: 'Extra diagram',
    });

    const generateStillsFn = vi.fn(async (params) => {
      const paths: string[] = [];
      for (let i = 0; i < params.scenePrompts.length; i += 1) {
        const p = path.join(dir, `still-${paths.length}-${Math.random().toString(36).slice(2, 6)}.png`);
        await fs.writeFile(p, fakePng(`PNG_DATA_${i}`));
        paths.push(p);
        await params.onStillGenerated?.({ index: i, costUsd: 0.013, model: 'gpt-image-2.5-flare-2026-09-08' });
      }
      return {
        imagePaths: paths,
        promptIndexes: paths.map((_, i) => i),
        provider: 'openai' as const,
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: (paths.length * 0.013).toFixed(6),
      };
    });

    // Stock fails -> should downgrade 0:2 to ai-still
    const searchStockFootageFn = vi.fn(async () => {
      throw new NonTransientStageError('Pexels search returned no results');
    });

    // Video 0:0 succeeds, 0:3 hits moderation twice -> should re-prompt once then downgrade to ai-still!
    const videoCalls: string[] = [];
    const generateVideoClipFn = vi.fn(async (req) => {
      videoCalls.push(`${req.mode}:${req.prompt}`);
      if (req.mode === 'image-to-video') {
        throw new NonTransientStageError('Prompt rejected by moderation', undefined, {
          recoveryKind: 'content_moderation',
        });
      }
      const p = path.join(dir, 'hook.mp4');
      await fs.writeFile(p, Buffer.from('MP4_HOOK'));
      return {
        videoPath: p,
        provider: 'fal' as const,
        model: 'fal-ai/veo3.1/lite',
        modelKey: 'veo-lite' as const,
        durationSec: 4,
        audio: false,
        costUsd: '0.280000',
        cached: false,
        contentHash: 'abc123',
      };
    });

    const res = await resolveAssetsForVisualPlan(bible, {
      maxGenerativeVideoSeconds: 8,
      maxRunCostUsd: 2.0,
      videoCacheDir: path.join(dir, 'vcache'),
      stillsCacheDir: path.join(dir, 'scache'),
      generateStillsFn,
      searchStockFootageFn,
      generateVideoClipFn,
    });

    expect(res.generativeVideoSecondsUsed).toBe(4);
    expect(res.shotAssets).toHaveLength(5);
    expect(res.shotAssets[0].strategy).toBe('generative-video');
    expect(res.shotAssets[1].strategy).toBe('editorial-card');
    expect(res.shotAssets[2].strategy).toBe('ai-still');
    expect(res.shotAssets[2].downgradeReason).toContain('stock_clip_fallback');
    expect(res.shotAssets[3].strategy).toBe('ai-still');
    expect(res.shotAssets[3].downgradeReason).toContain('content_moderation');
    expect(res.shotAssets[4].strategy).toBe('ai-still');
    expect(res.shotAssets[4].downgradeReason).toBe('generative_video_seconds_cap_exceeded');
    // 0:3 was re-prompted once after moderation rejection before falling back
    expect(videoCalls.filter((c) => c.startsWith('image-to-video:'))).toHaveLength(2);

    const updatedBible = applyAssetRouterResultToBible(bible, res);
    expect(updatedBible.renderedAssets?.shotAssets).toHaveLength(5);
    expect(updatedBible.qaReports?.deterministic?.checks.some((c) => c.name === 'asset-downgrade:0:3')).toBe(true);
  });

  it('hits SHA-256 stub cache at $0 on duplicate calls and surfaces TransientStageError on hook failure', async () => {
    const dir = await makeTempDir('ar-cache-');
    const bible = makeBibleWithVisualPlan();
    // Single generative-video beat + stub stills
    bible.visualPlan!.beats = [bible.visualPlan!.beats[0]];

    const res1 = await resolveAssetsForVisualPlan(bible, {
      stub: true,
      videoCacheDir: path.join(dir, 'vcache'),
      stillsCacheDir: path.join(dir, 'scache'),
      generateVideoClipFn: (req) => generateVideoClip(req, { stub: true }),
    });
    expect(res1.shotAssets[0].strategy).toBe('generative-video');
    expect(res1.shotAssets[0].costUsd).toBe(0);

    // Non-stub hook transient error exhausts 2 attempts and raises TransientStageError
    await expect(
      resolveAssetsForVisualPlan(bible, {
        maxGenerativeVideoSeconds: 8,
        maxRunCostUsd: 2.0,
        generateVideoClipFn: async () => {
          throw new TransientStageError('fal.ai 503 temporary outage');
        },
        generateStillsFn: async () => ({
          imagePaths: [],
          provider: 'openai',
          model: 'gpt-image-2.5-flare-2026-09-08',
          costUsd: '0.000000',
        }),
      }),
    ).rejects.toBeInstanceOf(TransientStageError);
  });

  it('uses initialStateStillPrompt for image-to-video keyframes, appends visualInvariant, and swaps to distinct stillPrompt on downgrade', async () => {
    const dir = await makeTempDir('ar-t0-');
    const bible = makeBibleWithVisualPlan();
    // Single i2v beat with distinct initialStateStillPrompt, stillPrompt, and visualInvariant
    bible.visualPlan!.beats = [
      {
        beatId: '0:0',
        chapterIndex: 0,
        clauseText: 'Water recedes gradually along the embankment.',
        spokenAnchor: 'Water recedes gradually along',
        visualStrategy: 'generative-video',
        cameraIntent: 'none',
        transitionOut: 'cut',
        pacingIntent: 'explanatory-hold',
        estimatedDurationSec: 4,
        videoMode: 'image-to-video',
        videoDurationSec: 4,
        videoModel: 'veo-lite',
        videoPrompt: 'Water level drops smoothly from high-water mark to exposed banks',
        initialStateStillPrompt: 'INITIAL T0 CLEAN STILL: brim-full canal before receding, zero arrows',
        stillPrompt: 'STATIC FALLBACK DIAGRAM: cutaway showing high vs low embankment levels',
        visualInvariant: 'Embankment wall stays fixed while water lowers; rising floodwater is invalid.',
      },
    ];

    const seenStillPrompts: string[] = [];
    const generateStillsFn = vi.fn(async (params) => {
      const paths: string[] = [];
      for (let i = 0; i < params.scenePrompts.length; i += 1) {
        seenStillPrompts.push(params.scenePrompts[i]);
        const isFallback = params.scenePrompts[i].includes('STATIC FALLBACK DIAGRAM');
        const p = path.join(dir, `${isFallback ? 'fallback' : 'keyframe'}-${seenStillPrompts.length}.png`);
        await fs.writeFile(p, fakePng(isFallback ? 'FALLBACK_PNG' : 'KEYFRAME_PNG'));
        paths.push(p);
      }
      return {
        imagePaths: paths,
        promptIndexes: paths.map((_, i) => i),
        provider: 'openai' as const,
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: (paths.length * 0.013).toFixed(6),
      };
    });

    const seenVideoReqs: Array<{ prompt: string; audio?: boolean; resolution?: string }> = [];
    const okRes = await resolveAssetsForVisualPlan(bible, {
      maxGenerativeVideoSeconds: 8,
      maxRunCostUsd: 2.0,
      videoCacheDir: path.join(dir, 'vcache1'),
      stillsCacheDir: path.join(dir, 'scache1'),
      generateStillsFn,
      generateVideoClipFn: async (req) => {
        seenVideoReqs.push({ prompt: req.prompt, audio: req.audio, resolution: req.resolution });
        const p = path.join(dir, 'receding.mp4');
        await fs.writeFile(p, Buffer.from('MP4_OK'));
        return {
          videoPath: p,
          provider: 'fal' as const,
          model: 'fal-ai/veo3.1/lite',
          modelKey: 'veo-lite' as const,
          durationSec: 4,
          resolution: req.resolution ?? '720p',
          audio: false,
          costUsd: '0.120000',
          cached: false,
          contentHash: 'ok123',
        };
      },
    });

    expect(okRes.shotAssets[0].strategy).toBe('generative-video');
    expect(seenStillPrompts[0]).toContain('INITIAL T0 CLEAN STILL');
    expect(seenStillPrompts[0]).toContain('no multi-panel grids, no split screens, no diptychs');
    expect(seenStillPrompts[0]).not.toContain('STATIC FALLBACK DIAGRAM');
    expect(seenVideoReqs[0].audio).toBe(false);
    expect(seenVideoReqs[0].resolution).toBe('720p');
    expect(seenVideoReqs[0].prompt).toContain('Embankment wall stays fixed while water lowers');

    // Now force clip downgrade -> ensureFallbackStill must generate distinct stillPrompt diagram
    seenStillPrompts.length = 0;
    const downgradeRes = await resolveAssetsForVisualPlan(bible, {
      maxGenerativeVideoSeconds: 8,
      maxRunCostUsd: 2.0,
      videoCacheDir: path.join(dir, 'vcache2'),
      stillsCacheDir: path.join(dir, 'scache2'),
      failOnHookTransientError: false,
      generateStillsFn,
      generateVideoClipFn: async () => {
        throw new NonTransientStageError('Capacity exceeded', undefined, { recoveryKind: 'capacity' });
      },
    });

    expect(downgradeRes.shotAssets[0].strategy).toBe('ai-still');
    expect(seenStillPrompts).toHaveLength(2);
    expect(seenStillPrompts[0]).toContain('INITIAL T0 CLEAN STILL');
    expect(seenStillPrompts[1]).toContain('STATIC FALLBACK DIAGRAM');
    expect(seenStillPrompts[1]).toContain('no multi-panel grids, no split screens, no diptychs');
    expect(path.basename(downgradeRes.shotAssets[0].filePath!)).toMatch(/^fallback-/);
  });

  it('defaults 180s bible generative-video budget to ~9s (2 x 4s clips) when maxGenerativeVideoSeconds is unset', async () => {
    const dir = await makeTempDir('ar-budget180-');
    const bible = makeBibleWithVisualPlan();
    bible.targetSeconds = 180;
    bible.visualPlan!.beats = Array.from({ length: 5 }, (_, idx) => ({
      beatId: `0:${idx}`,
      chapterIndex: 0,
      clauseText: `Motion beat ${idx + 1}.`,
      spokenAnchor: `Motion beat ${idx + 1}.`,
      visualStrategy: 'generative-video' as const,
      cameraIntent: 'none' as const,
      transitionOut: 'cut' as const,
      pacingIntent: idx === 0 ? ('hook-fast' as const) : ('standard' as const),
      estimatedDurationSec: 4,
      videoMode: 'text-to-video' as const,
      videoDurationSec: 4,
      videoModel: 'veo-lite' as const,
      videoPrompt: `Motion ${idx + 1}`,
      stillPrompt: `Diagram ${idx + 1}`,
    }));

    const stubStillPath = path.join(dir, 'stub-still.png');
    await fs.writeFile(stubStillPath, fakePng('PNG_STUB'));

    const res = await resolveAssetsForVisualPlan(bible, {
      videoCacheDir: path.join(dir, 'vcache'),
      stillsCacheDir: path.join(dir, 'scache'),
      generateStillsFn: async (params) => ({
        imagePaths: params.scenePrompts.map(() => stubStillPath),
        promptIndexes: params.scenePrompts.map((_, i) => i),
        provider: 'openai',
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: '0.000000',
      }),
      generateVideoClipFn: async (req) => {
        const clipPath = path.join(dir, `${req.idempotencyKey ?? 'clip'}.mp4`);
        await fs.writeFile(clipPath, Buffer.from('MP4_STUB'));
        return {
          videoPath: clipPath,
          provider: 'fal',
          model: 'fal-ai/veo3.1/lite',
          modelKey: 'veo-lite',
          durationSec: req.durationSec,
          resolution: req.resolution ?? '720p',
          audio: false,
          costUsd: '0.120000',
          cached: false,
          contentHash: `hash-${req.idempotencyKey ?? 'clip'}`,
        };
      },
    });

    expect(res.generativeVideoSecondsUsed).toBe(8);
    expect(res.shotAssets.filter((s) => s.strategy === 'generative-video')).toHaveLength(2);
    expect(res.shotAssets[2].strategy).toBe('ai-still');
    expect(res.shotAssets[2].downgradeReason).toBe('generative_video_seconds_cap_exceeded');
  });

  it('downgrades stock-clip to ai-still using stillPrompt on purely illustrated styles without calling stock search', async () => {
    const dir = await makeTempDir('ar-illus-guard-');
    const bible = makeBibleWithVisualPlan();
    bible.channelProfile.visual!.stylePrompt =
      'Architectural and engineering field-diagram illustrations on warm ivory paper.';
    bible.visualPlan!.beats = [
      {
        beatId: '0:0',
        chapterIndex: 0,
        clauseText: 'A cargo vessel approaches the harbor gate.',
        spokenAnchor: 'A cargo vessel approaches',
        visualStrategy: 'stock-clip',
        cameraIntent: 'push-in',
        transitionOut: 'cut',
        stockQuery: 'cargo ship harbor',
        stillPrompt: 'Architectural field diagram of a cargo vessel entering steel floodgates on warm ivory',
      },
    ];

    const searchStockFootageFn = vi.fn();
    const generateStillsFn = vi.fn(async (_params: { scenePrompts: string[] }) => {
      const p = path.join(dir, 'illus-still.png');
      await fs.writeFile(p, fakePng('PNG_ILLUS'));
      return {
        imagePaths: [p],
        promptIndexes: [0],
        provider: 'openai' as const,
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: '0.013000',
      };
    });

    const res = await resolveAssetsForVisualPlan(bible, {
      videoCacheDir: path.join(dir, 'vcache'),
      stillsCacheDir: path.join(dir, 'scache'),
      searchStockFootageFn,
      generateStillsFn,
    });

    expect(searchStockFootageFn).not.toHaveBeenCalled();
    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(generateStillsFn.mock.calls[0][0].scenePrompts[0]).toContain(
      'Architectural field diagram of a cargo vessel entering steel floodgates',
    );
    expect(generateStillsFn.mock.calls[0][0].scenePrompts[0]).toContain(
      'never 3D CGI, never photorealistic',
    );
    expect(generateStillsFn.mock.calls[0][0].scenePrompts[0]).toContain(
      'no photorealistic 3D renders, no CGI architectural visualizations',
    );
    expect(res.shotAssets[0].strategy).toBe('ai-still');
    expect(res.shotAssets[0].downgradeReason).toBe('illustrated_style_stock_clip_guard');
  });

  it('routes valid motion-diagram beats at $0.00 and downgrades colliding/invalid diagrams to ai-still', async () => {
    const dir = await makeTempDir('ar-motion-diagram-');
    const bible = makeBibleWithVisualPlan();
    bible.visualPlan!.beats = [
      {
        beatId: '0:0',
        chapterIndex: 0,
        clauseText: 'Pressure rises across the containment wall.',
        spokenAnchor: 'Pressure rises across',
        visualStrategy: 'motion-diagram',
        cameraIntent: 'static-diagram',
        transitionOut: 'cut',
        estimatedDurationSec: 5,
        motionDiagram: {
          kind: 'chamber-and-barrier',
          title: 'Containment Pressure',
          zones: [{ id: 'z1', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
          levels: [
            {
              id: 'lv1',
              x: 120,
              width: 320,
              yBase: 420,
              fillFromFraction: 0.3,
              fillToFraction: 0.8,
              maxHeight: 240,
              tone: 'fluid',
            },
          ],
        },
        stillPrompt: 'Fallback pressure containment schematic',
      },
      {
        beatId: '0:1',
        chapterIndex: 0,
        clauseText: 'Broken diagram falls back cleanly.',
        spokenAnchor: 'Broken diagram falls',
        visualStrategy: 'motion-diagram',
        cameraIntent: 'static-diagram',
        transitionOut: 'cut',
        estimatedDurationSec: 4,
        motionDiagram: {
          kind: 'chamber-and-barrier',
          zones: [{ id: 'z1', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
          callouts: [
            { text: 'Overlap A', x: 400, y: 260 },
            { text: 'Overlap B', x: 405, y: 262 },
          ],
        },
        stillPrompt: 'Safe fallback schematic still',
      },
    ];

    const generateStillsFn = vi.fn(async (_params: { scenePrompts: string[] }) => {
      const p = path.join(dir, 'fallback.png');
      await fs.writeFile(p, Buffer.from('PNG_FALLBACK'));
      return {
        imagePaths: [p],
        promptIndexes: [0],
        provider: 'openai' as const,
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: '0.013000',
      };
    });

    const res = await resolveAssetsForVisualPlan(bible, {
      videoCacheDir: path.join(dir, 'vcache'),
      stillsCacheDir: path.join(dir, 'scache'),
      generateStillsFn,
    });

    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(res.shotAssets[0].strategy).toBe('motion-diagram');
    expect(res.shotAssets[0].costUsd).toBe(0);
    expect(res.shotAssets[0].contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(res.shotAssets[1].strategy).toBe('ai-still');
    expect(res.shotAssets[1].downgradeReason).toContain('motion_diagram_layout_invalid');
  });

  it('strips lower-third/slate/naming/built/quoted banner phrases from over-still editorial-card background prompts', async () => {
    const dir = await makeTempDir('ar-over-still-strip-');
    const bible = makeBibleWithVisualPlan();
    bible.visualPlan!.beats = [
      {
        beatId: '3:7',
        chapterIndex: 0,
        clauseText: 'They completed the deep interceptor in 1975.',
        spokenAnchor: 'completed the deep interceptor',
        visualStrategy: 'editorial-card',
        cameraIntent: 'none',
        transitionOut: 'cut',
        estimatedDurationSec: 4.5,
        cardSpec: {
          kind: 'place-date-lower-third',
          place: 'Emisor Central',
          date: 'Completed 1975',
          position: 'bottom',
        },
        stillPrompt:
          'Ivory-and-slate lower-third slate over a quiet tunnel portal elevation, naming a drainage tunnel and its completion year, built 1975 with "Emisor Central — 1975", with wide clean margins.',
      },
    ];

    const generateStillsFn = vi.fn(async (params: { scenePrompts: string[] }) => {
      const p = path.join(dir, 'over-still-clean.png');
      await fs.writeFile(p, Buffer.from('PNG_CLEAN'));
      expect(params.scenePrompts[0]).not.toMatch(/\blower[- ]third slate\b/i);
      expect(params.scenePrompts[0]).not.toMatch(/\bnaming a drainage\b/i);
      expect(params.scenePrompts[0]).not.toMatch(/\bbuilt 1975\b/i);
      expect(params.scenePrompts[0]).not.toContain('"Emisor Central — 1975"');
      expect(params.scenePrompts[0]).toContain(
        'no lower-third banners, no text labels, no captions anywhere in the illustration, keep bottom-left area clean negative space',
      );
      expect(params.scenePrompts[0]).toContain('Ivory-and-slate');
      return {
        imagePaths: [p],
        promptIndexes: [0],
        provider: 'openai' as const,
        model: 'gpt-image-2.5-flare-2026-09-08',
        costUsd: '0.013000',
      };
    });

    const res = await resolveAssetsForVisualPlan(bible, {
      videoCacheDir: path.join(dir, 'vcache'),
      stillsCacheDir: path.join(dir, 'scache'),
      generateStillsFn,
    });

    expect(generateStillsFn).toHaveBeenCalledTimes(1);
    expect(res.shotAssets[0].strategy).toBe('editorial-card');
  });
});

describe('P4-T4 still tiers, keyframe-first Veo guard, shared cache wiring', () => {
  function stillOnlyBible(): ProductionBible {
    const bible = makeBibleWithVisualPlan();
    const base = bible.visualPlan!.beats[0];
    bible.visualPlan!.beats = Array.from({ length: 8 }, (_, i) => ({
      ...base,
      beatId: `0:${i}`,
      clauseText: `Sentence ${i}.`,
      spokenAnchor: `Sentence ${i}.`,
      visualStrategy: 'ai-still' as const,
      videoMode: undefined,
      videoDurationSec: undefined,
      videoModel: undefined,
      videoPrompt: undefined,
      stillPrompt: `Still ${i}`,
      // Every beat is a continuity anchor; only 0:3, 0:5 and 0:6 are reveals.
      continuityRefs: ['aquifer_profile'],
      pacingIntent: i === 3 || i === 5 || i === 6 ? 'reveal-hold' : 'standard',
    }));
    return bible;
  }

  it('gives `medium` only to the hook and the first two reveal beats — never to routine continuity anchors', async () => {
    const dir = await makeTempDir('ar-tier-');
    const seen: string[][] = [];
    const generateStillsFn = vi.fn(async (params: { scenePrompts: string[]; perSceneQuality?: string[] }) => {
      seen.push(params.perSceneQuality ?? []);
      const imagePaths: string[] = [];
      for (let i = 0; i < params.scenePrompts.length; i += 1) {
        const p = path.join(dir, `s-${i}.png`);
        await fs.writeFile(p, fakePng(`S${i}`));
        imagePaths.push(p);
      }
      return { imagePaths, provider: 'openai' as const, model: 'm', costUsd: '0.1' };
    });
    await resolveAssetsForVisualPlan(stillOnlyBible(), { generateStillsFn: generateStillsFn as never, maxRunCostUsd: 5 });
    expect(seen[0]).toEqual(['medium', 'low', 'low', 'medium', 'low', 'medium', 'low', 'low']);
  });

  it('skips Veo and falls back to a still when an image-to-video keyframe is missing or broken', async () => {
    const dir = await makeTempDir('ar-keyframe-');
    const bible = makeBibleWithVisualPlan();
    bible.visualPlan!.beats = [bible.visualPlan!.beats[3]]; // the image-to-video beat only
    bible.visualPlan!.beats[0].beatId = '0:0';
    let stillCalls = 0;
    const generateStillsFn = vi.fn(async (params: { scenePrompts: string[] }) => {
      stillCalls += 1;
      const imagePaths: string[] = [];
      for (let i = 0; i < params.scenePrompts.length; i += 1) {
        const p = path.join(dir, `k-${stillCalls}-${i}.png`);
        // First call = the i2v keyframe: a truncated non-image write. Later call = the fallback still.
        await fs.writeFile(p, stillCalls === 1 ? Buffer.from('TRUNCATED') : fakePng('FALLBACK'));
        imagePaths.push(p);
      }
      return { imagePaths, provider: 'openai' as const, model: 'm', costUsd: '0.013' };
    });
    const generateVideoClipFn = vi.fn();
    const res = await resolveAssetsForVisualPlan(bible, {
      generateStillsFn: generateStillsFn as never,
      generateVideoClipFn: generateVideoClipFn as never,
      maxRunCostUsd: 5,
      videoCacheDir: path.join(dir, 'clips'),
    });
    expect(generateVideoClipFn).not.toHaveBeenCalled();
    expect(res.downgrades).toEqual([
      expect.objectContaining({ beatId: '0:0', to: 'ai-still', reason: 'i2v_keyframe_failed_sanity_check' }),
    ]);
    expect(res.shotAssets[0].strategy).toBe('ai-still');
    expect(res.shotAssets[0].filePath).toContain('k-2-0.png');
  });

  it('passes the opt-in shared still cache through to still generation', async () => {
    const dir = await makeTempDir('ar-shared-');
    const calls: Array<{ sharedCacheDir?: string }> = [];
    const generateStillsFn = vi.fn(async (params: { scenePrompts: string[]; sharedCacheDir?: string }) => {
      calls.push({ sharedCacheDir: params.sharedCacheDir });
      const p = path.join(dir, 'x.png');
      await fs.writeFile(p, fakePng('X'));
      return { imagePaths: params.scenePrompts.map(() => p), provider: 'openai' as const, model: 'm', costUsd: '0' };
    });
    await resolveAssetsForVisualPlan(stillOnlyBible(), {
      generateStillsFn: generateStillsFn as never,
      maxRunCostUsd: 5,
      sharedStillsCacheDir: path.join(dir, 'shared'),
    });
    expect(calls[0].sharedCacheDir).toBe(path.join(dir, 'shared'));
  });
});
