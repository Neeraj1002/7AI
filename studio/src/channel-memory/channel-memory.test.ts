import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProductionBible } from '../types/production-bible';
import { alignRetentionCurveToBible } from '../agents/performance-analytics/attribution';
import {
  ChannelMemoryVersionConflictError,
  InMemoryChannelMemoryRepository,
} from '../models/repositories/channel-memory.repository';
import {
  analyzeEpisodeRetention,
  computeCompositeEpisodeScore,
  emptyChannelMemory,
  formatChannelMemoryBlock,
  JsonChannelMemoryStore,
  PostgresChannelMemoryStore,
  toChannelMemorySnapshot,
  updateChannelMemory,
} from './index';

const tmpDirs: string[] = [];
afterEach(async () => {
  while (tmpDirs.length > 0) {
    await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function makeBible(runId: string): ProductionBible {
  return {
    version: 1,
    runId,
    targetSeconds: 120,
    channelProfile: {
      offeredFormatKeys: ['chaptered-explainer'],
      direction: { preset: 'explainer' },
      visual: { defaultSource: 'hybrid' },
      audio: { defaultVoice: 'cedar', defaultMoodTag: 'calm' },
    },
    storyArchitecture: {
      hookParadox: 'A 10-meter drop forces a city to pump outflow uphill.',
      centralQuestion: 'Why does extraction collapse subsurface clay?',
      chapters: [
        {
          chapterIndex: 0,
          title: 'Hook Paradox',
          causalRole: 'Open paradox',
          turn: 'Water leaves pores',
          mechanismVisualAnchor: 'Cross section',
          factIds: [],
          targetSeconds: 40,
        },
        {
          chapterIndex: 1,
          title: 'Static Middle',
          causalRole: 'Explain layers',
          turn: 'Slope shifts',
          mechanismVisualAnchor: 'Canal profile',
          factIds: [],
          targetSeconds: 40,
        },
        {
          chapterIndex: 2,
          title: 'Engineering Fix',
          causalRole: 'Resolve',
          turn: 'Deep tunnel bypasses clay',
          mechanismVisualAnchor: 'Bedrock tunnel',
          factIds: [],
          targetSeconds: 40,
        },
      ],
      verifiedAnchors: [],
      consistencyRules: [],
      channelMemoryApplied: [],
    },
    visualPlan: {
      continuityBible: {},
      audioDirection: {},
      beats: [
        {
          beatId: '0:0',
          chapterIndex: 0,
          clauseText: 'A ten-meter drop forces pumps.',
          spokenAnchor: 'A ten-meter drop',
          visualStrategy: 'generative-video',
          estimatedDurationSec: 10,
        },
        {
          beatId: '0:1',
          chapterIndex: 0,
          clauseText: 'Water drains below.',
          spokenAnchor: 'Water drains below.',
          visualStrategy: 'editorial-card',
          estimatedDurationSec: 30,
        },
        {
          beatId: '1:0',
          chapterIndex: 1,
          clauseText: 'Clay layers compress slowly.',
          spokenAnchor: 'Clay layers compress',
          visualStrategy: 'ai-still',
          estimatedDurationSec: 20,
        },
        {
          beatId: '1:1',
          chapterIndex: 1,
          clauseText: 'Over time slopes shift.',
          spokenAnchor: 'Over time slopes',
          visualStrategy: 'ai-still',
          estimatedDurationSec: 20,
        },
        {
          beatId: '2:0',
          chapterIndex: 2,
          clauseText: 'Deep tunnels carry outflow.',
          spokenAnchor: 'Deep tunnels carry',
          visualStrategy: 'ai-still',
          estimatedDurationSec: 40,
        },
      ],
    },
    renderedAssets: {
      narrationSegments: [
        { chapterIndex: 0, title: 'Hook Paradox', startSec: 0, endSec: 40 },
        { chapterIndex: 1, title: 'Static Middle', startSec: 40, endSec: 80 },
        { chapterIndex: 2, title: 'Engineering Fix', startSec: 80, endSec: 120 },
      ],
      wordTimestamps: [],
      shotAssets: [
        { beatId: '0:0', strategy: 'generative-video', durationSec: 10, costUsd: 0, cached: true },
        { beatId: '0:1', strategy: 'editorial-card', durationSec: 30, costUsd: 0, cached: true },
        { beatId: '1:0', strategy: 'ai-still', durationSec: 20, costUsd: 0, cached: true },
        { beatId: '1:1', strategy: 'ai-still', durationSec: 20, costUsd: 0, cached: true },
        { beatId: '2:0', strategy: 'ai-still', durationSec: 40, costUsd: 0, cached: true },
      ],
      musicTracks: [],
      sfxCues: [],
    },
  };
}

describe('Retention alignment & ChannelMemory (P3-T2 / ADR-004)', () => {
  it('maps YouTube retentionCurve onto chapters, flags steep drops and >15s static stretches', () => {
    const bible = makeBible('ep-1');
    const curve = [
      { elapsedVideoTimeRatio: 0.0, audienceWatchRatio: 1.0 },
      { elapsedVideoTimeRatio: 0.25, audienceWatchRatio: 0.78 }, // 30s
      { elapsedVideoTimeRatio: 0.33, audienceWatchRatio: 0.74 }, // 39.6s
      { elapsedVideoTimeRatio: 0.65, audienceWatchRatio: 0.45 }, // 78.0s (strictly inside Ch1 40..80, steepest -0.29 drop!)
      { elapsedVideoTimeRatio: 1.0, audienceWatchRatio: 0.40 },
    ];

    const alignment = alignRetentionCurveToBible(curve, bible);
    expect(alignment.hookRetention30s).toBeCloseTo(0.78, 2);
    expect(alignment.flaggedChapters.map((c) => c.title)).toContain('Static Middle');
    expect(alignment.staticStretches.length).toBeGreaterThanOrEqual(2);
    expect(alignment.steepestDrop?.chapterIndex).toBe(1);
    expect(alignment.steepestDrop?.visualStrategy).toBe('ai-still');
  });

  it('optimizes composite retention+APV+accuracy rather than clickbait views alone', () => {
    const bible = makeBible('clickbait-run');
    const lowRetHighViews = analyzeEpisodeRetention(bible, {
      views: 10_000_000,
      retentionPct: 22,
      retentionCurve: [
        { elapsedVideoTimeRatio: 0.0, audienceWatchRatio: 1.0 },
        { elapsedVideoTimeRatio: 0.25, audienceWatchRatio: 0.32 },
        { elapsedVideoTimeRatio: 1.0, audienceWatchRatio: 0.12 },
      ],
    });

    expect(lowRetHighViews.hookOutcome).toBe('weak');
    expect(lowRetHighViews.candidateHookLessons).toHaveLength(0);
    expect(lowRetHighViews.candidateHazardLessons.length).toBeGreaterThan(0);
    expect(lowRetHighViews.compositeScore!).toBeLessThan(0.35);

    const highQuality = computeCompositeEpisodeScore({
      retention30s: 0.8,
      apvPct: 72,
      accuracyPassed: true,
    });
    const inaccurate = computeCompositeEpisodeScore({
      retention30s: 0.8,
      apvPct: 72,
      accuracyPassed: false,
    });
    expect(highQuality!).toBeGreaterThan(inaccurate!);
  });

  it('falls back gracefully when retentionCurve is null (scorecard & critic telemetry)', () => {
    const bible = makeBible('no-yt-run');
    const pm = analyzeEpisodeRetention(
      bible,
      { views: 0, retentionCurve: null },
      {
        scorecard: {
          runId: 'no-yt-run',
          briefId: 'B1',
          evaluatedAt: '2026-12-15T00:00:00.000Z',
          hook: 'PASS',
          visuals: 'FAIL',
          pacing: 'PASS',
          audio: 'PASS',
          integrity: 'PASS',
          allPassed: false,
          source: 'founder_blind_watch',
        },
      },
    );

    expect(pm.source).toBe('scorecard_fallback');
    expect(pm.compositeScore).toBeCloseTo(0.8, 2);
    expect(pm.candidateHookLessons.length).toBe(1);
    expect(pm.candidateHazardLessons.some((l) => l.category === 'visual_mix')).toBe(true);
  });

  it('keeps single-episode rules tentative and promotes after >=2 corroborating episodes or founder confirmation', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cm-json-'));
    tmpDirs.push(dir);
    const store = new JsonChannelMemoryStore(path.join(dir, 'channel-memory.json'));

    const pm1 = analyzeEpisodeRetention(makeBible('run-1'), {
      retentionPct: 68,
      retentionCurve: [
        { elapsedVideoTimeRatio: 0, audienceWatchRatio: 1 },
        { elapsedVideoTimeRatio: 0.25, audienceWatchRatio: 0.78 },
        { elapsedVideoTimeRatio: 1, audienceWatchRatio: 0.58 },
      ],
    });
    const after1 = await updateChannelMemory(store, 'ch-explainer', pm1);
    expect(after1.provenHookPatterns[0].status).toBe('tentative');
    expect(after1.provenHookPatterns[0].corroboratingCount).toBe(1);
    // Snapshot excludes tentative rules from active provenHookPatterns
    expect(toChannelMemorySnapshot(after1).provenHookPatterns).toHaveLength(0);

    // Same runId again must NOT double-count as corroboration
    const afterDup = await updateChannelMemory(store, 'ch-explainer', pm1);
    expect(afterDup.provenHookPatterns[0].status).toBe('tentative');
    expect(afterDup.provenHookPatterns[0].corroboratingCount).toBe(1);

    // Second distinct episode promotes rule to 'active'
    const pm2 = analyzeEpisodeRetention(makeBible('run-2'), {
      retentionPct: 71,
      retentionCurve: [
        { elapsedVideoTimeRatio: 0, audienceWatchRatio: 1 },
        { elapsedVideoTimeRatio: 0.25, audienceWatchRatio: 0.81 },
        { elapsedVideoTimeRatio: 1, audienceWatchRatio: 0.62 },
      ],
    });
    const after2 = await updateChannelMemory(store, 'ch-explainer', pm2);
    expect(after2.provenHookPatterns[0].status).toBe('active');
    expect(after2.provenHookPatterns[0].corroboratingCount).toBe(2);
    expect(after2.provenHookPatterns[0].runIds).toEqual(['run-1', 'run-2']);
    expect(toChannelMemorySnapshot(after2).provenHookPatterns).toHaveLength(1);

    const xml = formatChannelMemoryBlock(after2);
    expect(xml).toContain('<channel-memory>');
    expect(xml).toContain('Active proven hook patterns');
    expect(xml).toContain('</channel-memory>');

    // Explicit founder confirmation promotes even a single-episode scorecard rule to 'active'
    const afterFounder = await updateChannelMemory(
      store,
      'ch-confirmed',
      {
        runId: 'blind-b1',
        briefId: 'B1',
        evaluatedAt: '2026-12-15T01:00:00.000Z',
        hook: 'PASS',
        visuals: 'PASS',
        pacing: 'PASS',
        audio: 'PASS',
        integrity: 'PASS',
        allPassed: true,
        source: 'founder_blind_watch',
      },
      { founderConfirmed: true },
    );
    expect(afterFounder.provenHookPatterns[0].status).toBe('active');
    expect(afterFounder.provenHookPatterns[0].founderConfirmed).toBe(true);
  });

  it('persists identically through PostgresChannelMemoryStore with optimistic version locking', async () => {
    const repo = new InMemoryChannelMemoryRepository();
    const pgStoreA = new PostgresChannelMemoryStore({ repo, tenantId: 'tenant-1' });
    const pgStoreB = new PostgresChannelMemoryStore({ repo, tenantId: 'tenant-1' });

    const seed = emptyChannelMemory('ch-pg', '2026-12-15T00:00:00.000Z');
    await pgStoreA.save(seed);

    const loadedA = await pgStoreA.load('ch-pg');
    const loadedB = await pgStoreB.load('ch-pg');
    expect(loadedA?.channelId).toBe('ch-pg');
    expect(loadedB?.channelId).toBe('ch-pg');

    await pgStoreA.save({ ...loadedA!, updatedAt: '2026-12-15T00:01:00.000Z' });
    // Stale writer B must hit optimistic lock conflict
    await expect(
      pgStoreB.save({ ...loadedB!, updatedAt: '2026-12-15T00:02:00.000Z' }),
    ).rejects.toBeInstanceOf(ChannelMemoryVersionConflictError);
  });

  it('tracks motionDiagram percentage in visualMixPct and ChannelMemory stats', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cm-diag-'));
    tmpDirs.push(dir);
    const store = new JsonChannelMemoryStore(path.join(dir, 'channel-memory.json'));
    const bible = makeBible('diag-mix-run');
    bible.visualPlan!.beats[2].visualStrategy = 'motion-diagram';
    bible.visualPlan!.beats[3].visualStrategy = 'motion-diagram';
    bible.renderedAssets!.shotAssets[2].strategy = 'motion-diagram';
    bible.renderedAssets!.shotAssets[3].strategy = 'motion-diagram';

    const pm = analyzeEpisodeRetention(bible, { views: 100, retentionCurve: null });
    expect(pm.visualMixPct.motionDiagram).toBe(40);

    const updated = await updateChannelMemory(store, 'ch-diag', pm);
    expect(updated.visualMixStats.avgMotionDiagramPct).toBe(40);
    expect(toChannelMemorySnapshot(updated).visualMixStats?.motionDiagramPct).toBe(40);
    expect(formatChannelMemoryBlock(updated)).toContain('diagrams=40.0%');
  });

  it('aggregates recurring mechanical/flow Critic defects into a reusable visual_mix lesson', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cm-vmix-'));
    tmpDirs.push(dir);
    const store = new JsonChannelMemoryStore(path.join(dir, 'channel-memory.json'));
    const bible = makeBible('vmix-critic-run');
    bible.qaReports = {
      repairHistory: [],
      multimodalVerdicts: [
        {
          verdict: 'surgical_fix',
          overallPass: false,
          dimensionScores: {
            hookPull: 7,
            retentionPacing: 7,
            visualCraft: 6,
            informationDensity: 8,
            audioPolish: 8,
          },
          rationale: 'Multiple ai-still beats showed wrong mechanical state or reversed arrow flow.',
          defects: [
            {
              beatId: '1:0',
              chapterIndex: 1,
              timestampSec: 40,
              category: 'visual_physics_error',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Gates rendered raised instead of lowered and sealed.',
              fixGuidance: 'Show gates closed and sealed.',
            },
            {
              beatId: '1:1',
              chapterIndex: 1,
              timestampSec: 60,
              category: 'reversed_flow_direction',
              severity: 'blocking',
              repairTarget: 'still',
              detail: 'Pump discharge flow arrow points downward back into intake.',
              fixGuidance: 'Invert arrow upward.',
            },
          ],
          evaluatedAt: '2026-12-22T00:00:00.000Z',
        },
      ],
    };

    const pm = analyzeEpisodeRetention(bible, { views: 0, retentionCurve: null });
    expect(pm.source).toBe('critic_fallback');
    expect(pm.candidateHazardLessons).toHaveLength(1);
    expect(pm.candidateHazardLessons[0].category).toBe('visual_mix');
    expect(pm.candidateHazardLessons[0].text).toContain("ai-still");
    expect(pm.candidateHazardLessons[0].text).toContain("motion-diagram");

    const updated = await updateChannelMemory(store, 'ch-vmix', pm, { founderConfirmed: true });
    expect(updated.dropOffHazards[0].category).toBe('visual_mix');
    expect(updated.dropOffHazards[0].status).toBe('active');
    expect(updated.dropOffHazards[0].founderConfirmed).toBe(true);
    expect(formatChannelMemoryBlock(updated)).toContain("motion-diagram");
  });
});
