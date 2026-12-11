import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';

vi.hoisted(() => {
  process.env.MEDIA_STUB = '1';
  process.env.AI_VISUALS_STUB = '1';
  process.env.STOCK_FOOTAGE_STUB = '1';
});

const callsLog = vi.hoisted(() => ({ fresh: 0, sizes: [] as string[], prompts: [] as string[], cacheDirs: [] as Array<string | undefined> }));
vi.mock('../../ai-visuals', async () => {
  const stub = await import('../../ai-visuals/stub');
  return {
    generateStills: async (params: { scenePrompts: string[]; size?: string; cacheDir?: string; onStillGenerated?: (info: { index: number; costUsd: number; model: string }) => Promise<void> | void } & Record<string, unknown>) => {
      const result = await stub.stubGenerateStills(params as never);
      callsLog.prompts.push(...params.scenePrompts);
      callsLog.cacheDirs.push(params.cacheDir);
      for (const [i] of params.scenePrompts.entries()) {
        callsLog.fresh += 1;
        if (params.size) callsLog.sizes.push(params.size);
        await params.onStillGenerated?.({ index: i, costUsd: 0.0053, model: 'gpt-image-2.5-flare-2026-09-08' });
      }
      return result;
    },
  };
});

import * as media from '../../media';
import * as stockFootage from '../../stock-footage';
import { resolvePairedQuoteVoice } from '../../media/voice-catalog.config';
import { DATA_DIR } from '../../config/paths';
import { distributeStillWindows, generateVideo } from './index';
import type { TranscriptSegment } from '../../media';

// Sprint 2 Task 2 (E1/E2) — distributeStillWindows is the pure, DB/I/O-free
// function that decides how long each AI-generated still stays on screen,
// synced to caption-cue boundaries. Same unit-test rigor as
// computeChannelBudgetCeilings (Week 5 Task 4) and resolveVoice (Sprint 2
// Task 1) — both prior "pure function extracted specifically for testability"
// precedents this follows.

function cue(startMs: number, endMs: number): TranscriptSegment {
  return { text: 'cue', startMs, endMs };
}

describe('distributeStillWindows', () => {
  it('gives a lone still the entire duration when there is exactly one caption cue', () => {
    const windows = distributeStillWindows({ captionCues: [cue(0, 3000)], stillCount: 1, totalDurationMs: 3000 });
    expect(windows).toEqual([{ startMs: 0, endMs: 3000 }]);
  });

  it('splits cues evenly across stills when the counts divide cleanly', () => {
    const cues = [cue(0, 1000), cue(1000, 2000), cue(2000, 3000), cue(3000, 4000)];
    const windows = distributeStillWindows({ captionCues: cues, stillCount: 2, totalDurationMs: 4000 });
    expect(windows).toEqual([
      { startMs: 0, endMs: 2000 },
      { startMs: 2000, endMs: 4000 },
    ]);
  });

  it('caps the effective still count at the number of cues when there are more stills than cues', () => {
    const cues = [cue(0, 1000), cue(1000, 2000)];
    const windows = distributeStillWindows({ captionCues: cues, stillCount: 5, totalDurationMs: 2000 });
    // Never more windows than real cues to distribute — an over-generous
    // still count doesn't get sub-cue timing it has no real basis for.
    expect(windows.length).toBeLessThanOrEqual(2);
    expect(windows.length).toBeGreaterThan(0);
  });

  it('the first window always starts at 0 and the last always ends at the real audio duration, even if ASR timestamps are imprecise', () => {
    const cues = [cue(120, 900), cue(900, 1800), cue(1800, 2600)];
    const windows = distributeStillWindows({ captionCues: cues, stillCount: 3, totalDurationMs: 2800 });
    expect(windows[0].startMs).toBe(0);
    expect(windows[windows.length - 1].endMs).toBe(2800);
  });

  it('falls back to equal-duration time slices when there are no caption cues at all', () => {
    const windows = distributeStillWindows({ captionCues: [], stillCount: 4, totalDurationMs: 8000 });
    expect(windows).toEqual([
      { startMs: 0, endMs: 2000 },
      { startMs: 2000, endMs: 4000 },
      { startMs: 4000, endMs: 6000 },
      { startMs: 6000, endMs: 8000 },
    ]);
  });

  it('never produces zero windows, even for a pathological stillCount of 0', () => {
    const windows = distributeStillWindows({ captionCues: [cue(0, 1000)], stillCount: 0, totalDurationMs: 1000 });
    expect(windows.length).toBeGreaterThan(0);
  });
});

describe('distributeStillWindows — time-aware boundaries (Sprint 4 Task 8, R6)', () => {
  it('does not let a slow stretch of speech hold one still far past the equal-time slice', () => {
    // 10 cues: 8 quick ones (1s each) then 2 very slow ones (6s each) = 20s total.
    const quick = Array.from({ length: 8 }, (_, i) => cue(i * 1000, (i + 1) * 1000));
    const slow = [cue(8000, 14000), cue(14000, 20000)];
    const windows = distributeStillWindows({ captionCues: [...quick, ...slow], stillCount: 4, totalDurationMs: 20000 });
    expect(windows).toHaveLength(4);
    // An equal-cue-count split would hand the two slow cues to one still (12s);
    // time-aware boundaries keep every still near the 5s slice.
    const lengths = windows.map((w) => (w.endMs - w.startMs) / 1000);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(8);
    // Still contiguous coverage of the whole audio.
    expect(windows[0].startMs).toBe(0);
    expect(windows[3].endMs).toBe(20000);
  });

  it('every window keeps at least one whole cue and windows never overlap or reorder', () => {
    const cues = Array.from({ length: 12 }, (_, i) => cue(i * 700, (i + 1) * 700));
    const windows = distributeStillWindows({ captionCues: cues, stillCount: 12, totalDurationMs: 8400 });
    expect(windows).toHaveLength(12);
    windows.forEach((w, i) => {
      expect(w.endMs).toBeGreaterThan(w.startMs);
      if (i > 0) expect(w.startMs).toBeGreaterThanOrEqual(windows[i - 1].endMs);
    });
  });
});

describe('distributeStillWindows — contiguous coverage (Sprint 4 Task 8)', () => {
  it('windows tile [0, total] with no gaps, so pauses between cues never shorten the stills video', () => {
    // Word-flash-like cues with a 150ms pause after each word.
    const cues = Array.from({ length: 20 }, (_, i) => cue(i * 650, i * 650 + 500));
    const total = 20 * 650;
    const windows = distributeStillWindows({ captionCues: cues, stillCount: 6, totalDurationMs: total });
    expect(windows[0].startMs).toBe(0);
    expect(windows[windows.length - 1].endMs).toBe(total);
    windows.forEach((w, i) => {
      if (i > 0) expect(w.startMs).toBe(windows[i - 1].endMs);
    });
    const sum = windows.reduce((acc, w) => acc + (w.endMs - w.startMs), 0);
    expect(sum).toBe(total);
  });
});

describe('Shorts multi-voice quote narration (R2)', () => {
  const runIds: string[] = [];
  afterAll(async () => {
    for (const id of runIds) {
      await fs.rm(path.join(DATA_DIR, 'videos', id), { recursive: true, force: true });
    }
  });

  it('synthesizes verbatim quote spans in the paired secondary voice and produces a valid muxed MP4', async () => {
    const runId = `shorts-quote-voice-${Date.now()}`;
    runIds.push(runId);
    const spy = vi.spyOn(media, 'synthesizeSpeech');
    const primaryVoice = 'marin';
    const expectedQuoteVoice = resolvePairedQuoteVoice(primaryVoice);
    expect(expectedQuoteVoice).not.toBe(primaryVoice);

    const result = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      voice: primaryVoice,
      scriptText: 'At the station, the guard later wrote: "I wanted to return it to its rightful home in Italy." Nobody questioned the note.',
      brandAssets: { captionsEnabled: true } as never,
      plan: {
        visualSource: 'ai-stills',
        stockFootageQuery: 'railway station',
        stillScenePrompts: [
          'A quiet station platform at dawn',
          'A folded handwritten letter on a wooden desk',
          'A lantern beside an empty corridor',
        ],
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        pacingNotes: 'steady',
        rationale: 'quote test',
      },
    });

    const calledVoices = spy.mock.calls.map(([, cfg]) => cfg?.voice);
    expect(calledVoices.length).toBeGreaterThanOrEqual(2);
    expect(calledVoices).toContain(primaryVoice);
    expect(calledVoices).toContain(expectedQuoteVoice);
    expect(result.output.voice).toBe(primaryVoice);
    expect(result.output.quoteVoice).toBe(expectedQuoteVoice);
    expect(result.output.usedQuoteVoice).toBe(true);
    expect(result.usage.metadata.ttsVoice).toBe(primaryVoice);
    expect(result.usage.metadata.quoteVoice).toBe(expectedQuoteVoice);
    expect(result.usage.metadata.usedQuoteVoice).toBe(true);
    const stat = await fs.stat(result.output.videoPath);
    expect(stat.size).toBeGreaterThan(1000);
    expect(result.output.aspectRatio).toBe('9:16');
    spy.mockRestore();
  }, 120_000);

  it('falls back to single-voice synthesis when the Short has no verbatim quote span', async () => {
    const runId = `shorts-single-voice-${Date.now()}`;
    runIds.push(runId);
    const spy = vi.spyOn(media, 'synthesizeSpeech');

    const result = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      voice: 'coral',
      scriptText: 'The old stone bridge still carries every cart that crosses the river today.',
      brandAssets: { captionsEnabled: false } as never,
      plan: {
        visualSource: 'ai-stills',
        stockFootageQuery: 'stone bridge',
        stillScenePrompts: ['A stone bridge over calm water', 'A wooden cart crossing at sunrise'],
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        pacingNotes: 'steady',
        rationale: 'single voice test',
      },
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[1]?.voice).toBe('coral');
    expect(result.output.voice).toBe('coral');
    expect(result.output.quoteVoice).toBeUndefined();
    expect(result.output.usedQuoteVoice).toBe(false);
    expect(result.usage.metadata.usedQuoteVoice).toBe(false);
    spy.mockRestore();
  }, 120_000);

  it('1-defect Shorts targeted_repair dispatches image generation only for the 1 failed scene at STILL_SIZE_PORTRAIT (callsLog.fresh === 1)', async () => {
    const { buildEvidencePacket, factualBaseline } = await import('../../content-evidence/packet');
    const { prepareVisualRepair, inspectImage } = await import('../../run-pipeline/visual-repair');
    const { executeVisualRepair } = await import('../../run-pipeline/visual-repair-render');
    const { generateStills } = await import('../../ai-visuals');
    const { stillsCacheDir, removeRunWorkFiles } = await import('../../ai-visuals/cache');
    const { STILL_SIZE_PORTRAIT } = await import('../../ai-visuals/sizes');

    const runId = `shorts-repair-${Date.now()}`;
    runIds.push(runId);
    callsLog.fresh = 0;
    callsLog.sizes = [];

    const first = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      voice: 'coral',
      scriptText: 'The old stone bridge still carries every cart that crosses the river today.',
      brandAssets: { captionsEnabled: false } as never,
      plan: {
        visualSource: 'ai-stills',
        stockFootageQuery: 'stone bridge',
        stillScenePrompts: ['A stone bridge over calm water', 'A wooden cart crossing at sunrise'],
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        pacingNotes: 'steady',
        rationale: 'shorts repair test',
      },
    });
    expect(callsLog.fresh).toBe(2);

    callsLog.fresh = 0;
    callsLog.sizes = [];
    const mappingJson = JSON.parse(await fs.readFile(first.artifacts.sceneMappingPath!, 'utf8')) as {
      scenes: Array<{ sceneId: string; startSec: number; endSec: number }>;
    };
    const targetScene = mappingJson.scenes[1];
    const fact = factualBaseline(buildEvidencePacket({ briefText: 'Stone bridge brief.', factPolicy: 'brief-only' }), 'Approved script');
    const prepared = await prepareVisualRepair({
      runId,
      baselineAttempt: 1,
      repairAttempt: 2,
      videoKind: 'short',
      previousInput: { factualBaseline: fact, resolvedVoice: 'coral' },
      currentInput: { factualBaseline: fact, resolvedVoice: 'coral' },
      previousOutput: first.output,
      defects: [
        { sceneId: targetScene.sceneId, timestampSeconds: Number(((targetScene.startSec + targetScene.endSec) / 2).toFixed(2)), kind: 'artifact', reason: 'cart wheel artifact', requiredVisualConstraints: ['clean wheel'] },
      ],
    });

    const repaired = await executeVisualRepair({
      prepared,
      baselineOutput: first.output,
      sceneStyle: {},
      replacement: async (styledPrompt) => {
        const stills = await generateStills({
          scenePrompts: [styledPrompt],
          size: STILL_SIZE_PORTRAIT,
          cacheDir: stillsCacheDir(runId),
          validateCachedStill: async (file) => inspectImage(file, { width: 1024, height: 1536 }).then(() => true).catch(() => false),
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

    expect(callsLog.fresh).toBe(1);
    expect(callsLog.sizes).toEqual([STILL_SIZE_PORTRAIT]);
    expect(repaired.usage.metadata.aiVisualsStillCount).toBe(1);
    const stat = await fs.stat(repaired.output.videoPath);
    expect(stat.size).toBeGreaterThan(1000);
    await removeRunWorkFiles(runId);
    await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
  }, 120_000);

  it('hybrid Short falls back to stillScenePrompts[i] rather than shortScenes[i].words when shortScenes[i].prompt is omitted', async () => {
    const { removeRunWorkFiles } = await import('../../ai-visuals/cache');
    const runId = `shorts-hybrid-prompt-fallback-${Date.now()}`;
    runIds.push(runId);
    callsLog.fresh = 0;
    callsLog.prompts = [];

    const result = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      voice: 'coral',
      scriptText: 'The old stone bridge still carries every cart that crosses the river today.',
      brandAssets: { captionsEnabled: false } as never,
      plan: {
        visualSource: 'hybrid',
        stockFootageQuery: 'stone bridge',
        stillScenePrompts: [
          'Detailed visual description of an ancient stone bridge at dawn',
          'Detailed visual description of a wooden cart crossing the river',
        ],
        shortScenes: [
          { words: 'The old stone bridge', visualKind: 'ai-still' },
          { words: 'still carries every cart', visualKind: 'ai-still' },
        ],
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        pacingNotes: 'steady',
        rationale: 'hybrid prompt fallback test',
      },
    });

    expect(callsLog.fresh).toBe(2);
    expect(callsLog.prompts.some((p) => p.includes('Detailed visual description of an ancient stone bridge at dawn'))).toBe(true);
    expect(callsLog.prompts.some((p) => p.includes('Detailed visual description of a wooden cart crossing the river'))).toBe(true);
    expect(callsLog.prompts.some((p) => p.startsWith('The old stone bridge'))).toBe(false);
    expect(callsLog.prompts.some((p) => p.startsWith('still carries every cart'))).toBe(false);
    expect((await fs.stat(result.output.videoPath)).size).toBeGreaterThan(1000);
    await removeRunWorkFiles(runId);
    await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
  }, 120_000);

  it('hybrid Short allows non-critical stock-clip B-roll with concise stockQuery (no fallback to ai-still or narration leak)', async () => {
    const { removeRunWorkFiles } = await import('../../ai-visuals/cache');
    const runId = `shorts-hybrid-stock-${Date.now()}`;
    runIds.push(runId);
    callsLog.fresh = 0;
    const stockSpy = vi.spyOn(stockFootage, 'searchStockFootage');

    const result = await generateVideo({
      pipelineRunId: runId,
      attemptNumber: 1,
      voice: 'coral',
      scriptText: 'Spoken narration words open the clip. Later the harbor dock glows under winter lamps. One crane shifts cargo.',
      brandAssets: { captionsEnabled: false } as never,
      plan: {
        visualSource: 'hybrid',
        stockFootageQuery: 'winter harbor crane',
        shortScenes: [
          { words: 'Spoken narration words', visualKind: 'stock-clip', stockQuery: 'harbor cranes sunrise' },
          { words: 'Later the harbor dock', visualKind: 'stock-clip', prompt: 'Wide composition of wet cobblestone dock winter lamps' },
          { words: 'One crane shifts cargo', visualKind: 'ai-still', prompt: 'Brass harbor logbook open on an oak desk' },
        ],
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        pacingNotes: 'steady',
        rationale: 'hybrid stock b-roll test',
      },
    });

    expect(stockSpy).toHaveBeenCalledTimes(2);
    expect(stockSpy.mock.calls[0][0].query).toBe('harbor cranes sunrise');
    expect(stockSpy.mock.calls[1][0].query).toBe('wet cobblestone dock winter');
    expect(stockSpy.mock.calls.every((c) => !c[0].query.includes('Later the harbor'))).toBe(true);
    expect(callsLog.fresh).toBe(1);
    expect(result.usage.metadata.stockFootageSourceId).toBeTruthy();
    expect((await fs.stat(result.output.videoPath)).size).toBeGreaterThan(1000);
    await removeRunWorkFiles(runId);
    await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
  }, 120_000);

  it('Short-form passes stillsCacheDir and reuses cached TTS + ASR on retry with $0 narration spend', async () => {
    const { stillsCacheDir, removeRunWorkFiles } = await import('../../ai-visuals/cache');
    const { emptyVideoSpend } = await import('./spend');
    const runId = `shorts-retry-cache-${Date.now()}`;
    runIds.push(runId);
    callsLog.cacheDirs = [];
    const transcribeSpy = vi.spyOn(media, 'transcribe');

    const baseArgs = {
      pipelineRunId: runId,
      voice: 'coral',
      scriptText: 'A short factual story about an iron bridge.',
      brandAssets: { captionsEnabled: false } as never,
      plan: {
        visualSource: 'ai-stills' as const,
        stockFootageQuery: 'iron bridge',
        stillScenePrompts: ['Wide view of an iron arch bridge at dawn'],
        captionStyle: 'phrase-grouped' as const,
        audioLayer: 'none' as const,
        pacingNotes: 'steady',
        rationale: 'retry cache test',
      },
    };

    const stubFlags = { media: true, stockFootage: true, aiVisuals: true };
    await generateVideo({ ...baseArgs, attemptNumber: 1, spend: emptyVideoSpend(stubFlags) });
    expect(callsLog.cacheDirs).toContain(stillsCacheDir(runId));
    expect(transcribeSpy).toHaveBeenCalledTimes(1);

    const retrySpend = emptyVideoSpend(stubFlags);
    await generateVideo({ ...baseArgs, attemptNumber: 2, spend: retrySpend });
    expect(callsLog.cacheDirs.every((d) => d === stillsCacheDir(runId))).toBe(true);
    expect(transcribeSpy).toHaveBeenCalledTimes(1);
    expect(retrySpend.ttsCostUsd).toBe(0);
    expect(retrySpend.transcriptionCostUsd).toBe(0);

    await removeRunWorkFiles(runId);
    await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
  }, 120_000);
});
