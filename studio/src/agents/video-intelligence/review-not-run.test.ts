import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ callProviderModel: vi.fn() }));
vi.mock('../../llm/client', () => ({ callProviderModel: mocks.callProviderModel }));

import { buildSampledFrameExpectations, buildSystemPrompt, outcomeFromJson, MultimodalVerdictSchema } from './index';
import { summarizeEditorialCard } from '../video-generation/scene-mapping';
import { callLLMJson } from '../../llm/json';
import { formatGate2Message, parseGate2Reply, REPAIR_NOT_VERIFIED_BANNER, REVIEW_NOT_RUN_BANNER } from '../gate2';

const reply = (text: string) => ({ text, usage: { inputTokens: 1000, outputTokens: 50 }, stopReason: 'stop', costUsd: '0.002000' });
const review = () =>
  callLLMJson({
    purpose: 'video-intelligence-own-draft',
    system: 's',
    schema: MultimodalVerdictSchema,
    messages: [{ role: 'user', content: 'review', attachments: [{ mediaType: 'image/jpeg', dataBase64: 'AAAA' }] }],
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('video review reply handling', () => {
  it('schema-valid reply: the verdict passes through and the schema was sent', async () => {
    mocks.callProviderModel.mockResolvedValueOnce(reply('{"verdict":"pass","notes":"fine"}'));
    const outcome = outcomeFromJson(await review(), undefined, [1], undefined);
    expect(outcome).toMatchObject({ verdict: 'pass', rationale: 'fine', multimodalRan: true });
    expect(outcome.reviewFailures).toBeUndefined();
    expect(mocks.callProviderModel.mock.calls[0][0].outputSchema).toBe(MultimodalVerdictSchema);
  });

  it('bad then valid: the re-ask gives the verdict, both calls are kept, the first bad reply is recorded', async () => {
    mocks.callProviderModel
      .mockResolvedValueOnce(reply('{"verdict":"pass","notes":"a "quoted" word"}'))
      .mockResolvedValueOnce(reply('{"verdict":"fail","notes":"blurry"}'));
    const outcome = outcomeFromJson(await review(), undefined, [1], undefined);
    expect(outcome).toMatchObject({ verdict: 'fail', rationale: 'blurry' });
    expect(outcome.llmCalls).toHaveLength(2);
    expect(outcome.reviewFailures).toHaveLength(1);
  });

  it('bad twice: not_run, never pass, no throw, every raw reply kept, both calls billed', async () => {
    mocks.callProviderModel.mockResolvedValueOnce(reply('{"verdict":"pass",')).mockResolvedValueOnce(reply('I cannot tell'));
    const outcome = outcomeFromJson(await review(), undefined, [1], undefined);
    expect(outcome.verdict).toBe('not_run');
    expect(outcome.rationale).toMatch(/^Automated review did not run/);
    expect(outcome.reviewFailures?.map((f) => f.rawReply)).toEqual(['{"verdict":"pass",', 'I cannot tell']);
    expect(outcome.llmCalls).toHaveLength(2);
    expect(mocks.callProviderModel).toHaveBeenCalledTimes(2);
  });

  it('retains up to maxDefects located defects and caps excess defects', () => {
    const defect = (id: string) => ({ sceneId: id, timestampSeconds: 1, kind: 'artifact' as const, reason: 'r', requiredVisualConstraints: [] });
    const outcome = outcomeFromJson(
      { ok: true, value: { verdict: 'fail', notes: 'n', visualDefects: [defect('a'), defect('b'), defect('c'), defect('d')] }, calls: [{} as never], failures: [] },
      undefined,
      [1],
      [
        { sceneId: 'a', startSec: 0, endSec: 2 },
        { sceneId: 'b', startSec: 0, endSec: 2 },
        { sceneId: 'c', startSec: 0, endSec: 2 },
        { sceneId: 'd', startSec: 0, endSec: 2 },
      ],
      { maxDefects: 3 },
    );
    expect(outcome.visualDefects?.map((d) => d.sceneId)).toEqual(['a', 'b', 'c']);
    expect(outcome.multipleDefects).toBe(true);
  });
});

describe('Gate 2 when the review did not run', () => {
  it('first-build message carries the banner and the rerun command', () => {
    const text = formatGate2Message({ channelName: 'Ch', verdict: 'not_run', rationale: 'Automated review did not run: x' });
    expect(text).toContain(REVIEW_NOT_RUN_BANNER.toUpperCase());
    expect(text).toContain('run review again');
  });
  it('repaired message says the repair is not verified', () => {
    const text = formatGate2Message({ channelName: 'Ch', verdict: 'not_run', rationale: 'r', repaired: true });
    expect(text).toContain(REPAIR_NOT_VERIFIED_BANNER.toUpperCase());
  });
  it('a normal verdict shows no banner and no rerun command', () => {
    const text = formatGate2Message({ channelName: 'Ch', verdict: 'pass', rationale: 'r' });
    expect(text).not.toMatch(/did not run|run review again/i);
  });
  it('"run review again" is an exact command; anything else stays revision notes', () => {
    expect(parseGate2Reply(' Run review again ')).toEqual({ type: 'rereview' });
    expect(parseGate2Reply('please run review again and fix the music')).toMatchObject({ type: 'revise' });
  });
});

describe('Honest Video Review sampled frame expectations', () => {
  it('pairs each sampled frame with its spokenLine and planned editorial card / prompt', () => {
    const expectations = buildSampledFrameExpectations({
      sampleTimestamps: [2.5, 7.5],
      sceneMapping: {
        version: 1,
        fps: 30,
        scenes: [
          {
            sceneId: '0:0',
            chapterIndex: 0,
            startSec: 0,
            endSec: 5,
            frameStart: 0,
            frameEndExclusive: 150,
            plannedPrompt: 'brass factory workshop',
            editorialCard: { kind: 'timeline', summary: 'Milestones: 1998: Founded -> 2003: Peak' },
          },
          {
            sceneId: '0:1',
            chapterIndex: 0,
            startSec: 5,
            endSec: 10,
            frameStart: 150,
            frameEndExclusive: 300,
            visualKind: 'stock-clip',
            plannedPrompt: 'cargo ship ocean aerial',
            anchor: 'Across the Pacific by midnight',
          },
        ],
      },
      captionCues: [
        { startMs: 1800, endMs: 2400, text: 'In 1998' },
        { startMs: 2450, endMs: 3200, text: 'it founded.' },
      ],
    });

    expect(expectations).toEqual([
      {
        frame: 1,
        timestampSec: 2.5,
        sceneId: '0:0',
        spokenLine: 'In 1998 it founded.',
        plannedVisual: '[EDITORIAL CARD: timeline] Milestones: 1998: Founded -> 2003: Peak (scene prompt: brass factory workshop)',
      },
      {
        frame: 2,
        timestampSec: 7.5,
        sceneId: '0:1',
        spokenLine: 'Across the Pacific by midnight',
        plannedVisual: '[STOCK B-ROLL] cargo ship ocean aerial',
      },
    ]);
  });

  it('falls back to ProductionPlan card summary and instructs failing on blank/mismatched card frames', () => {
    const cardSummary = summarizeEditorialCard({
      kind: 'stat-chart',
      title: 'Revenue Jump',
      items: [{ label: '2003', value: 89, displayValue: '$89M' }],
    });
    expect(cardSummary).toEqual({ kind: 'stat-chart', summary: 'Revenue Jump: 2003=$89M' });

    const expectations = buildSampledFrameExpectations({
      sampleTimestamps: [1.5],
      sceneMapping: {
        version: 1,
        fps: 30,
        scenes: [{ sceneId: 'short:0', chapterIndex: 0, startSec: 0, endSec: 4, frameStart: 0, frameEndExclusive: 120 }],
      },
      plan: {
        visualSource: 'hybrid',
        shortScenes: [{ words: 'Revenue jumped to $89M in 2003', prompt: 'ledger book' }],
        editorialCards: [
          {
            kind: 'stat-chart',
            title: 'Revenue Jump',
            items: [{ label: '2003', value: 89, displayValue: '$89M' }],
          },
        ],
      },
    });
    expect(expectations[0]).toMatchObject({
      frame: 1,
      sceneId: 'short:0',
      spokenLine: 'Revenue jumped to $89M in 2003',
      plannedVisual: '[EDITORIAL CARD: stat-chart] Revenue Jump: 2003=$89M (scene prompt: ledger book)',
    });

    const prompt = buildSystemPrompt('hybrid', false);
    expect(prompt).toContain('failing its supplied frame expectation');
    expect(prompt).toContain('timeline/stat-chart');
  });
});
