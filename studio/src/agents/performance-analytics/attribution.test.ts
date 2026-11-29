import { describe, it, expect } from 'vitest';
import {
  aggregatePresetAttribution,
  extractRetentionCheckpoints,
  formatAttributionCsv,
  formatAttributionMarkdown,
  readRepairTelemetry,
  type AttributionRunInput,
} from './attribution';

const linearCurve = [
  { elapsedVideoTimeRatio: 0, audienceWatchRatio: 1.0 },
  { elapsedVideoTimeRatio: 0.25, audienceWatchRatio: 0.8 },
  { elapsedVideoTimeRatio: 0.5, audienceWatchRatio: 0.6 },
  { elapsedVideoTimeRatio: 0.75, audienceWatchRatio: 0.45 },
  { elapsedVideoTimeRatio: 1.0, audienceWatchRatio: 0.3 },
];

describe('extractRetentionCheckpoints (Sprint 6 Task 9, P21)', () => {
  it('interpolates 3s, 10s, 30s, 50%, 90% for a 45s Short and 600s Long', () => {
    const shortMarks = extractRetentionCheckpoints(linearCurve, 45);
    expect(shortMarks.sec3).toBeCloseTo(0.9467, 3);
    expect(shortMarks.sec10).toBeCloseTo(0.8222, 3);
    expect(shortMarks.sec30).toBeCloseTo(0.5, 3);
    expect(shortMarks.pct50).toBe(0.6);
    expect(shortMarks.pct90).toBe(0.36);

    const longMarks = extractRetentionCheckpoints(linearCurve, 600);
    expect(longMarks.sec3).toBeCloseTo(0.996, 3);
    expect(longMarks.sec10).toBeCloseTo(0.9867, 3);
    expect(longMarks.sec30).toBeCloseTo(0.96, 3);
  });

  it('returns nulls for timestamps beyond durationSeconds and when curve is null/empty', () => {
    expect(extractRetentionCheckpoints(null, 45)).toEqual({
      sec3: null, sec10: null, sec30: null, pct50: null, pct90: null,
    });
    const veryShort = extractRetentionCheckpoints(linearCurve, 20);
    expect(veryShort.sec3).not.toBeNull();
    expect(veryShort.sec10).not.toBeNull();
    expect(veryShort.sec30).toBeNull();
  });
});

describe('readRepairTelemetry & aggregatePresetAttribution', () => {
  const makeRun = (over: Partial<AttributionRunInput> & { presetKey: string; videoKind: 'short' | 'long' }): AttributionRunInput => ({
    pipelineRunId: `run-${over.presetKey}-${over.videoKind}`,
    channelId: 'ch-1',
    creationOptions: { presetKey: over.presetKey, videoKind: over.videoKind, formatKey: 'default' },
    intakeOutput: { pipelineTags: { version: 1, presetKey: over.presetKey, presetVersion: 1, storyTests: 'on', stockFootageFix: null, build: null } },
    gate1Output: { sanctionedScriptText: 'Why did the bridge survive? It was built with lime mortar.' },
    videoGenOutput: { durationSeconds: over.videoKind === 'short' ? 45 : 600 },
    usageEvents: [],
    latestSnapshot: {
      views: 1000,
      likes: 50,
      comments: 10,
      watchTimeMinutes: '420.50',
      retentionPct: '62.50',
      retentionCurve: linearCurve,
    },
    ...over,
  });

  it('groups across presets and videoKind, reading optional Task 7/8 repair metadata safely', () => {
    const runs: AttributionRunInput[] = [
      makeRun({ presetKey: 'history', videoKind: 'long' }),
      makeRun({
        presetKey: 'puzzle-reveal',
        videoKind: 'short',
        videoGenOutput: {
          durationSeconds: 45,
          stillCheck: { regenerated: 2 },
          visualRepairReceipt: { repairedCount: 1 },
          repairRecord: [{ kind: 'local' }],
        },
        usageEvents: [
          { agent: 'still-check', costUsd: '0.025000', metadata: { part: 'still-check' } },
          { agent: 'visual-repair', costUsd: '0.040000', metadata: { part: 'visual-repair' } },
        ],
      }),
      makeRun({
        presetKey: 'explainer',
        videoKind: 'long',
        latestSnapshot: null,
      }),
      makeRun({ presetKey: 'story-first', videoKind: 'short' }),
      makeRun({ presetKey: 'neutral', videoKind: 'short' }),
    ];

    const dashboard = aggregatePresetAttribution(runs);
    expect(dashboard.groups).toHaveLength(5);
    const puzzle = dashboard.groups.find((g) => g.presetKey === 'puzzle-reveal')!;
    expect(puzzle.lowSample).toBe(true);
    expect(puzzle.totalRepairs).toBe(4);
    expect(puzzle.avgRepairCostUsd).toBeCloseTo(0.065, 4);

    const explainer = dashboard.groups.find((g) => g.presetKey === 'explainer')!;
    expect(explainer.avgViews).toBeNull();
    expect(explainer.avgRetentionPct).toBeNull();

    const csv = formatAttributionCsv(dashboard);
    expect(csv).toContain('puzzle-reveal,1,short');
    expect(csv).toContain('explainer,1,long,default,question,5,false,0,0,,,,');

    const md = formatAttributionMarkdown(dashboard);
    expect(md).toContain('| explainer | long | 1 | yes | — | — | — |');
  });

  it('readRepairTelemetry defaults to 0 when Task 7/8 fields are absent', () => {
    expect(readRepairTelemetry(null, [])).toEqual({ repairCount: 0, repairCostUsd: 0 });
  });
});
