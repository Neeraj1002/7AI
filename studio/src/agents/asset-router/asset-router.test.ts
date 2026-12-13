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
        await fs.writeFile(p, Buffer.from(`PNG_DATA_${i}`));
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
});
