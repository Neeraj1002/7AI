import { describe, expect, it } from 'vitest';
import { ProductionBibleSchema } from '../types/production-bible';
import { buildProductionIntelligence } from './production-intelligence';

const bible = ProductionBibleSchema.parse({
  version: 1,
  runId: 'run-pi-1',
  targetSeconds: 180,
  channelProfile: { direction: { preset: 'explainer' } },
  channelMemory: {
    version: 1,
    provenHookPatterns: ['Quantified paradox opening'],
    dropOffHazards: ['Static stretches over 15s', 'Opaque title slate'],
    scorecardHistory: [],
    postMortems: [],
    seriesVisualLexicon: [{ kind: 'map_projection', label: 'Delta basin', descriptor: 'map-route card', episodeCount: 2 }],
  },
  research: {
    version: 1,
    topic: 'Pumping stations',
    narrativeBrief: 'How pumping stations keep a basin dry.',
    factPolicy: 'brief-only',
    verifiedFacts: [
      { id: 'f1', claim: 'Pumps lift 100 m3/s', sourceCitation: 'Ref A' },
      { id: 'f2', claim: 'Built 1932', sourceCitation: 'Ref B' },
      { id: 'f3', claim: 'Disputed cost', sourceCitation: 'Ref C', uncertain: true },
    ],
    sources: [
      { id: 's1', citation: 'Ref A', status: 'approved-excerpt' },
      { id: 's2', citation: 'Ref B', status: 'citation-only' },
    ],
    gaps: ['Cost figure unverified', 'Second gap', 'Third gap', 'Fourth gap'],
    groundingUsed: true,
  },
  storyArchitecture: {
    hookParadox: 'A country that should be underwater stays dry.',
    centralQuestion: 'How?',
    chapters: [
      { chapterIndex: 0, title: 'The basin', causalRole: 'setup', turn: 'Land sinks', mechanismVisualAnchor: 'cross-section', targetSeconds: 60 },
      { chapterIndex: 1, title: 'The pumps', causalRole: 'mechanism', turn: 'Pumps lift water', mechanismVisualAnchor: 'pump', targetSeconds: 60 },
    ],
    channelMemoryApplied: ['Quantified paradox opening'],
  },
  qaReports: {
    multimodalVerdicts: [
      { verdict: 'surgical_fix', rationale: 'two defects', dimensionScores: { hookPull: 6 }, defects: [{ category: 'x', detail: 'd' }] },
      {
        verdict: 'pass',
        overallPass: true,
        rationale: 'clean',
        dimensionScores: { hookPull: 8, visualStorytelling: 9 },
        defects: [{ category: 'minor', detail: 'ok', severity: 'acceptable' }],
      },
    ],
    repairHistory: [
      { round: 1, beatId: 'b1', action: 'regenerate still', costUsd: 0.01 },
      { round: 1, beatIds: ['b2', 'b1'], action: 'rewrite card', costUsd: 0.002 },
      { round: 2, beatId: 'b3', action: 'escalate', escalated: true },
    ],
  },
});

describe('buildProductionIntelligence', () => {
  it('returns null without a bible (legacy runs omit the card)', () => {
    expect(buildProductionIntelligence({ bible: null, autonomyMode: 'two_gate', reviewLogs: [] })).toBeNull();
  });

  it('projects story arc, research, latest critic scorecard, self-healing and memory', () => {
    const pi = buildProductionIntelligence({
      bible,
      autonomyMode: 'single_gate',
      reviewLogs: [
        { agent: 'script-review', verdict: 'ready', rationale: 'fine' },
        { agent: 'autonomy', verdict: 'auto-angle', rationale: 'picked X', timestamp: new Date('2026-12-23T10:00:00Z') },
      ],
    })!;
    expect(pi.autonomyMode).toBe('single_gate');
    expect(pi.autonomyDecisions).toEqual([{ verdict: 'auto-angle', rationale: 'picked X', at: '2026-12-23T10:00:00.000Z' }]);
    expect(pi.storyArc).toEqual({
      hook: 'A country that should be underwater stays dry.',
      centralQuestion: 'How?',
      chapters: [
        { title: 'The basin', turn: 'Land sinks' },
        { title: 'The pumps', turn: 'Pumps lift water' },
      ],
    });
    expect(pi.research).toEqual({
      verifiedFactCount: 2,
      uncertainFactCount: 1,
      sourceCount: 2,
      groundedSourceCount: 1,
      gapCount: 4,
      gaps: ['Cost figure unverified', 'Second gap', 'Third gap'],
      groundingUsed: true,
    });
    expect(pi.critic).toEqual({
      verdict: 'pass',
      overallPass: true,
      scores: [
        { key: 'hookPull', score: 8 },
        { key: 'visualStorytelling', score: 9 },
      ],
      blockingDefects: 0,
      reviewRounds: 2,
    });
    expect(pi.repairs).toEqual({ actions: 3, rounds: 2, healedShots: 2, escalated: 1, costUsd: 0.012 });
    expect(pi.memory).toEqual({
      applied: ['Quantified paradox opening'],
      activeHookPatterns: 1,
      activeHazards: 2,
      seriesMotifs: 1,
    });
  });

  it('leaves sections null while the bible has not reached them', () => {
    const early = ProductionBibleSchema.parse({ version: 1, runId: 'r', targetSeconds: 180, channelProfile: {} });
    const pi = buildProductionIntelligence({ bible: early, autonomyMode: 'two_gate', reviewLogs: [] })!;
    expect(pi).toMatchObject({ storyArc: null, research: null, critic: null, repairs: null, memory: null, autonomyDecisions: [] });
  });
});
