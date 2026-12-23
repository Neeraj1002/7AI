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
  ChannelMemoryDataSchema,
  computeCompositeEpisodeScore,
  emptyChannelMemory,
  formatChannelMemoryBlock,
  formatSeriesVisualLexiconBlock,
  JsonChannelMemoryStore,
  MAX_SERIES_MOTIFS,
  mergeSeriesVisualLexicon,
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

describe('Cross-episode seriesVisualLexicon (P4-T2)', () => {
  function withVisuals(runId: string, opts: { diagramTitle: string; mapTitle?: string; entity: string; palette: string[] }): ProductionBible {
    const base = makeBible(runId);
    return {
      ...base,
      visualPlan: {
        continuityBible: {
          paletteTokens: opts.palette,
          eraSetting: 'present-day',
          eraProgression: [],
          scaleRules: [],
          recurringEntities: [
            { id: 'e1', label: opts.entity, visualDescriptor: 'grey clay band under the city', orientationRule: 'surface at top', era: 'present-day' },
          ],
        },
        audioDirection: {},
        beats: [
          {
            beatId: `${runId}-b0`,
            chapterIndex: 0,
            clauseText: 'Water leaves the clay.',
            spokenAnchor: 'Water leaves the clay',
            visualStrategy: 'motion-diagram',
            motionDiagram: {
              kind: 'system-flow',
              title: opts.diagramTitle,
              tone: 'light',
              nodes: [{ id: 'n1', label: 'Aquifer' }, { id: 'n2', label: 'Clay layer' }],
              edges: [],
            },
          },
          {
            beatId: `${runId}-b1`,
            chapterIndex: 1,
            clauseText: 'The basin sits on an old lake.',
            spokenAnchor: 'old lake',
            visualStrategy: 'editorial-card',
            cardSpec: {
              kind: 'map-route',
              ...(opts.mapTitle ? { title: opts.mapTitle } : {}),
              waypoints: [{ label: 'Basin', lat: 19.4, lon: -99.1 }, { label: 'Outfall', lat: 20, lon: -99 }],
              connectRoute: true,
            },
          },
        ],
      },
    } as ProductionBible;
  }

  it('harvests diagrams, map framings, palette meanings and recurring entities into the post-mortem', () => {
    const pm = analyzeEpisodeRetention(
      withVisuals('ep-1', { diagramTitle: 'Aquifer pumping cross-section', mapTitle: 'Basin to outfall', entity: 'Lake-bed clay', palette: ['groundwater blue'] }),
      null,
    );
    const byKind = Object.fromEntries(pm.seriesVisualMotifs.map((m) => [m.kind, m]));
    expect(byKind.system_diagram).toMatchObject({ label: 'Aquifer pumping cross-section' });
    expect(byKind.system_diagram.descriptor).toContain('system-flow diagram (light tone), elements: Aquifer, Clay layer');
    expect(byKind.map_projection).toMatchObject({ label: 'Basin to outfall' });
    expect(byKind.map_projection.descriptor).toContain('Basin → Outfall');
    expect(byKind.color_semantic).toMatchObject({ label: 'groundwater blue' });
    expect(byKind.visual_motif).toMatchObject({ label: 'Lake-bed clay' });
    expect(byKind.visual_motif.descriptor).toContain('orientation: surface at top');
    // A bible with no visual plan contributes nothing (and old post-mortems default to []).
    const noVisuals = { ...makeBible('empty') } as ProductionBible;
    delete noVisuals.visualPlan;
    expect(analyzeEpisodeRetention(noVisuals, null).seriesVisualMotifs).toEqual([]);
  });

  it('accumulates across episodes, never double-counts a re-analysed run, and reaches the Visual Director snapshot', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cm-lexicon-'));
    tmpDirs.push(dir);
    const store = new JsonChannelMemoryStore(path.join(dir, 'channel-memory.json'));

    const ep1 = analyzeEpisodeRetention(
      withVisuals('ep-1', { diagramTitle: 'Aquifer pumping cross-section', entity: 'Lake-bed clay', palette: ['groundwater blue'] }),
      null,
    );
    await updateChannelMemory(store, 'ch-series', ep1, { now: '2026-12-01T00:00:00.000Z' });
    const dup = await updateChannelMemory(store, 'ch-series', ep1, { now: '2026-12-02T00:00:00.000Z' });
    expect(dup.seriesVisualLexicon.find((m) => m.label === 'Lake-bed clay')?.episodeCount).toBe(1);

    // Episode 5 reuses the same clay entity (case/punctuation differ) and diagram, and adds a new palette meaning.
    const ep5 = analyzeEpisodeRetention(
      withVisuals('ep-5', { diagramTitle: 'Aquifer Pumping Cross-Section', entity: 'lake bed clay', palette: ['subsidence red'] }),
      null,
    );
    const after = await updateChannelMemory(store, 'ch-series', ep5, { now: '2026-12-20T00:00:00.000Z' });
    const clay = after.seriesVisualLexicon.find((m) => m.kind === 'visual_motif')!;
    expect(clay.episodeCount).toBe(2);
    expect(clay.runIds).toEqual(['ep-1', 'ep-5']);
    expect(clay.firstSeenAt).toBe('2026-12-01T00:00:00.000Z');
    expect(clay.lastSeenAt).toBe('2026-12-20T00:00:00.000Z');
    expect(after.seriesVisualLexicon.filter((m) => m.kind === 'color_semantic').map((m) => m.label).sort()).toEqual([
      'groundwater blue',
      'subsidence red',
    ]);
    // Most-reused motifs first.
    expect(after.seriesVisualLexicon[0].episodeCount).toBe(2);

    const snapshot = toChannelMemorySnapshot(after);
    expect(snapshot.seriesVisualLexicon?.[0]).toMatchObject({ episodeCount: 2 });
    const block = formatSeriesVisualLexiconBlock(snapshot);
    expect(block).toContain('<series-visual-lexicon>');
    expect(block).toContain('[recurring entity, 2 ep]');
    expect(block).toContain('</series-visual-lexicon>');
    // The block is the Visual Director's only; the shared <channel-memory> block is unchanged.
    expect(formatChannelMemoryBlock(snapshot)).not.toContain('series-visual-lexicon');
  });

  it('is bounded, and an empty or legacy memory yields no block', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ kind: 'visual_motif' as const, label: `Entity ${i}`, descriptor: 'd' }));
    const merged = mergeSeriesVisualLexicon([], many, 'ep-x', '2026-12-23T00:00:00.000Z');
    expect(merged).toHaveLength(MAX_SERIES_MOTIFS);
    expect(formatSeriesVisualLexiconBlock(emptyChannelMemory('ch'))).toBe('');
    expect(formatSeriesVisualLexiconBlock(null)).toBe('');
    // Legacy stored memory (written before P4-T2) parses with an empty lexicon.
    const legacy = { ...emptyChannelMemory('ch') } as Record<string, unknown>;
    delete legacy.seriesVisualLexicon;
    expect(ChannelMemoryDataSchema.parse(legacy).seriesVisualLexicon).toEqual([]);
  });
});
