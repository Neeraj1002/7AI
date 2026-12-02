import { describe, it, expect, vi, afterAll } from 'vitest';

// Sprint 5 Task 8 (R3): replay of E2 with the real long-form render (stub narration and stub pictures, real
// FFmpeg). One scene was longer than the shot limit and the whole video, pictures included, was made again.
// Now the limit is checked on the plan before any picture, and the repair makes no picture it already has.
vi.hoisted(() => {
  process.env.MEDIA_STUB = '1';
  process.env.AI_VISUALS_STUB = '1';
  process.env.STOCK_FOOTAGE_STUB = '1';
});

// The stub pictures do not report paid calls or keep a cache. The real client keeps a per-run cache keyed by the
// final prompt text (ai-visuals/cache.ts stillCacheKey) and calls the provider only for a prompt it has not
// seen. This stand-in applies that same rule on top of the stub pictures, so "picture calls" below means
// "prompts the run's cache had not seen".
const seenPrompts = vi.hoisted(() => new Map<string, Set<string>>());
const callsLog = vi.hoisted(() => ({ fresh: 0 }));
vi.mock('../../ai-visuals', async () => {
  const stub = await import('../../ai-visuals/stub');
  return {
    generateStills: async (params: { scenePrompts: string[]; cacheDir?: string; onStillGenerated?: (info: { index: number; costUsd: number; model: string }) => Promise<void> | void } & Record<string, unknown>) => {
      const seen = seenPrompts.get(params.cacheDir ?? '') ?? new Set<string>();
      seenPrompts.set(params.cacheDir ?? '', seen);
      const result = await stub.stubGenerateStills(params as never);
      for (const [i, prompt] of params.scenePrompts.entries()) {
        if (seen.has(prompt)) continue;
        seen.add(prompt);
        callsLog.fresh += 1;
        await params.onStillGenerated?.({ index: i, costUsd: 0.0053, model: 'gpt-image-2.5-flare-2026-09-08' });
      }
      return result;
    },
  };
});

import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR } from '../../config/paths';
import { removeRunWorkFiles } from '../../ai-visuals/cache';
import { qualityProfileFor } from './quality-spec';
import { generateLongVideo } from './long-form';
import type { ProductionPlan } from './plan';

const runIds: string[] = [];
afterAll(async () => {
  for (const id of runIds) {
    await removeRunWorkFiles(id);
    await fs.rm(path.join(DATA_DIR, 'videos', id), { recursive: true, force: true });
  }
});

const words = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const chapters = [
  { title: 'One', text: words('brick', 45).join(' ') }, // about 29 s at the stub pace
  { title: 'Two', text: words('stone', 15).join(' ') }, // about 10 s
];
const MAX_SHOT = qualityProfileFor('long', 5).maxShotSeconds; // 7.5

function plan(starts: number[], extra: Partial<ProductionPlan> = {}): ProductionPlan {
  const first = starts.map((w, k) => ({ chapterIndex: 0, words: words('brick', 45).slice(w, w + 3).join(' '), prompt: `brick scene ${k}` }));
  const second = [0, 7].map((w, k) => ({ chapterIndex: 1, words: words('stone', 15).slice(w, w + 3).join(' '), prompt: `stone scene ${k}` }));
  const longScenes = [...first, ...second];
  return {
    visualSource: 'ai-stills', stockFootageQuery: 'x', captionStyle: 'sentence-grouped', audioLayer: 'none', pacingNotes: 'p', rationale: 'r',
    stillScenePrompts: longScenes.map((s) => s.prompt), longScenes, ...extra,
  };
}

async function render(runId: string, p: ProductionPlan, attemptNumber: number, maxShotSeconds?: number) {
  let stills = 0;
  let narration = 0;
  const result = await generateLongVideo({
    pipelineRunId: runId, attemptNumber, chapters, plan: p, voice: 'coral',
    ...(maxShotSeconds && { maxShotSeconds }),
    onStillPaid: async () => { stills += 1; },
    onNarrationPaid: async () => { narration += 1; },
  });
  return { result, stills, narration };
}

describe('long video: shot limit on the plan, and the repair makes no picture it already has', () => {
  it('one scene over the limit is retimed before any picture; attempt 2 of the replay makes zero picture calls', async () => {
    const runId = randomUUID();
    runIds.push(runId);
    // Chapter 1: scenes open at words 0, 25, 30 and 38, so the first one holds for about 16 s.
    const p = plan([0, 25, 30, 38]);
    const first = await render(runId, p, 1, MAX_SHOT);
    const shot = first.result.usage.metadata.shotPlan!;
    expect(shot.longestBefore).toBeGreaterThan(MAX_SHOT);
    expect(shot.longestAfter).toBeLessThanOrEqual(MAX_SHOT);
    expect(shot.addedScenes).toBe(0);
    expect(first.result.output.plan!.longScenes).toHaveLength(6);
    expect(first.stills).toBe(6);

    // The review of attempt 1 found nothing wrong with the pictures; a timing repair reuses the plan.
    const second = await render(runId, first.result.output.plan!, 2, MAX_SHOT);
    expect(second.stills).toBe(0);
    expect(second.narration).toBe(0);
    expect(second.result.output.durationSeconds).toBeCloseTo(first.result.output.durationSeconds, 1);
    console.log(`[replay] picture calls per attempt: before this change 6 then 6 (new plan); after: ${first.stills} then ${second.stills}`);
  }, 300_000);

  it('a chapter with too few scenes gets exactly the missing scenes, and only those are new pictures', async () => {
    const runId = randomUUID();
    runIds.push(runId);
    // Chapter 1 has three scenes for about 29 s, which cannot meet the limit; it needs four.
    const p = plan([0, 15, 30]);
    const without = await render(runId, p, 1); // what happened before: no check, three long scenes
    expect(without.stills).toBe(5);
    const withCheck = await render(runId, p, 2, MAX_SHOT);
    expect(withCheck.result.usage.metadata.shotPlan!.addedScenes).toBe(1);
    expect(withCheck.result.output.plan!.longScenes).toHaveLength(6);
    expect(withCheck.result.usage.metadata.shotPlan!.longestAfter).toBeLessThanOrEqual(MAX_SHOT);
    expect(withCheck.stills).toBe(1);
    console.log(`[replay] one scene added: ${withCheck.stills} new picture call, the other ${6 - withCheck.stills} came from the run's cache`);
  }, 300_000);

  it('2-defect Long-form targeted_repair dispatches image generation only for the 2 failed scenes (callsLog.fresh === 2)', async () => {
    const { buildEvidencePacket, factualBaseline } = await import('../../content-evidence/packet');
    const { prepareVisualRepair, inspectImage } = await import('../../run-pipeline/visual-repair');
    const { executeVisualRepair } = await import('../../run-pipeline/visual-repair-render');
    const { generateStills } = await import('../../ai-visuals');
    const { stillsCacheDir } = await import('../../ai-visuals/cache');
    const { STILL_SIZE_LANDSCAPE } = await import('../../ai-visuals/sizes');

    const { chapterSceneSlots } = await import('./plan-long');
    const runId = randomUUID();
    runIds.push(runId);
    const ch0Slots = chapterSceneSlots(chapters[0].text, 4);
    const ch1Slots = chapterSceneSlots(chapters[1].text, 2);
    const longScenes = [
      ...ch0Slots.map((s, k) => ({ chapterIndex: 0, words: s.anchor, prompt: `brick scene ${k}` })),
      ...ch1Slots.map((s, k) => ({ chapterIndex: 1, words: s.anchor, prompt: `stone scene ${k}` })),
    ];
    const p: ProductionPlan = {
      visualSource: 'ai-stills',
      stockFootageQuery: 'x',
      captionStyle: 'sentence-grouped',
      audioLayer: 'none',
      pacingNotes: 'p',
      rationale: 'r',
      stillScenePrompts: longScenes.map((s) => s.prompt),
      longScenes,
      sceneMeanings: {
        version: 1,
        scenes: [
          ...ch0Slots.map((s, k) => ({ sceneId: `0:${k}`, narrationSpan: { chapterIndex: 0, startWord: s.startWord, endWordExclusive: s.endWordExclusive }, purpose: 'illustration' as const })),
          ...ch1Slots.map((s, k) => ({ sceneId: `1:${k}`, narrationSpan: { chapterIndex: 1, startWord: s.startWord, endWordExclusive: s.endWordExclusive }, purpose: 'illustration' as const })),
        ],
      },
    };
    const first = await render(runId, p, 1, MAX_SHOT);
    expect(first.stills).toBe(6);

    callsLog.fresh = 0;
    const mappingJson = JSON.parse(await fs.readFile(first.result.artifacts.sceneMappingPath!, 'utf8')) as {
      scenes: Array<{ sceneId: string; startSec: number; endSec: number }>;
    };
    const s1 = mappingJson.scenes.find((s) => s.sceneId === '0:1')!;
    const s2 = mappingJson.scenes.find((s) => s.sceneId === '0:2')!;
    const fact = factualBaseline(buildEvidencePacket({ briefText: 'Approved brick and stone.', factPolicy: 'brief-only' }), 'Approved script');
    const prepared = await prepareVisualRepair({
      runId,
      baselineAttempt: 1,
      repairAttempt: 2,
      videoKind: 'long',
      previousInput: { factualBaseline: fact, resolvedVoice: 'coral' },
      currentInput: { factualBaseline: fact, resolvedVoice: 'coral' },
      previousOutput: {
        ...first.result.output,
        fps: 30,
        width: 1920,
        height: 1080,
      },
      defects: [
        { sceneId: '0:1', timestampSeconds: Number(((s1.startSec + s1.endSec) / 2).toFixed(2)), kind: 'continuity', reason: 'brick scene 1 defect', requiredVisualConstraints: ['fix brick 1'] },
        { sceneId: '0:2', timestampSeconds: Number(((s2.startSec + s2.endSec) / 2).toFixed(2)), kind: 'artifact', reason: 'brick scene 2 defect', requiredVisualConstraints: ['fix brick 2'] },
      ],
    });

    const repaired = await executeVisualRepair({
      prepared,
      baselineOutput: first.result.output,
      sceneStyle: {},
      replacement: async (styledPrompt) => {
        const stills = await generateStills({
          scenePrompts: [styledPrompt],
          size: STILL_SIZE_LANDSCAPE,
          cacheDir: stillsCacheDir(runId),
          validateCachedStill: async (file) => inspectImage(file, { width: 1536, height: 1024 }).then(() => true).catch(() => false),
        });
        return {
          path: stills.imagePaths[0],
          provider: stills.provider,
          model: stills.model,
          costUsd: Number(stills.costUsd),
          cached: stills.cachedCount === 1,
        };
      },
    });

    expect(callsLog.fresh).toBe(2);
    expect(repaired.usage.metadata.aiVisualsStillCount).toBe(2);
    const stat = await fs.stat(repaired.output.videoPath);
    expect(stat.size).toBeGreaterThan(1000);
  }, 300_000);
});
