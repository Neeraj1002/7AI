import { describe, expect, it, vi } from 'vitest';
import { buildEvidencePacket } from '../content-evidence/packet';
import type { LLMRequest, LLMResponse } from '../llm';
import { countSchemaOptionalParams } from '../llm/schema-limits.test';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { buildStorySpine, renderStorySpineBlock, StorySpineSchema } from './beat-sheet';
import {
  buildStubStorySpine,
  designStorySpine,
  StoryArchitectReplySchema,
} from './story-architect';

function fakeLlm(text: string, costUsd = '0.011000'): LLMResponse {
  return {
    text,
    provider: 'anthropic',
    model: 'claude-sonnet-5-5',
    usage: { inputTokens: 600, outputTokens: 320 },
    stopReason: 'stop',
    maxOutputTokens: 8000,
    costUsd,
  };
}

describe('StorySpine & Story Architect (B2-2 Stage 1)', () => {
  it('keeps StoryArchitectReplySchema within Anthropic optional-parameter limits', () => {
    expect(countSchemaOptionalParams(StoryArchitectReplySchema)).toBe(0);
  });

  it('preserves v1 StorySpine compatibility and renders extended anchors & consistency rules', () => {
    const spine = buildStorySpine({
      topic: 'Subsea Power Cables',
      competingHooks: [
        'A 1,400-megawatt cable runs 720 kilometers under cold sea water—yet a single anchor drag can cut it.',
        'How engineers lay 720 kilometers of armored copper on the ocean floor.',
      ],
      selectedHookIndex: 0,
      hookRationale: 'Pairs exact scale with an immediate physical failure stake.',
      beats: [
        {
          chapterTitle: 'The Floor Paradox',
          openLoop: 'Why bury heavy cables on shifting seabeds?',
          want: 'Carry 1,400 megawatts continuously across deep water.',
          obstacle: 'Fishing trawls and vessel anchors snag exposed lines.',
          turn: 'Cable-laying ships trench and armor the outer steel sheath.',
          payoff: 'Burial depth drops fault risk where seabed sediment allows.',
          pacingIntent: 'hook-fast',
          evidenceRef: 'source-1',
          mechanismAnchors: ['720 km route length', '1,400 MW transfer capacity'],
        },
      ],
      verifiedAnchors: [
        { claim: 'Route spans roughly 720 km', unitBasis: 'total corridor length', sourceRef: 'source-1' },
      ],
      consistencyRules: [
        'Keep route capacity at 1,400 MW consistently across all chapters.',
      ],
    });

    expect(StorySpineSchema.safeParse(spine).success).toBe(true);
    const block = renderStorySpineBlock(spine);
    expect(block).toContain('Hook selection rationale:');
    expect(block).toContain('chapter="The Floor Paradox"');
    expect(block).toContain('Verified mechanism and unit anchors:');
    expect(block).toContain('Cross-chapter consistency invariants:');
  });

  it('generates a validated StorySpine from EvidencePacket using story-architect purpose', async () => {
    const packet = buildEvidencePacket({
      briefText: 'Topic: High-head pumped hydro storage.\nFacts:\n- Two reservoirs sit 500 meters apart in elevation.\n- Reversible turbines pump water uphill at off-peak hours and generate up to 900 MW downhill.',
      factPolicy: 'brief-only',
      sources: ['https://example.org/hydro'],
    });

    const replyPayload = {
      competingHooks: [
        'To store grid power, engineers pump water 500 meters uphill—giving up energy on purpose so they can reclaim up to 900 megawatts later.',
        'How two mountain reservoirs act as a 900-megawatt mechanical battery.',
      ],
      selectedHookIndex: 0,
      hookRationale: 'Opens on the counterintuitive energy trade-off and concrete 500 m / 900 MW scale.',
      beats: [
        {
          chapterTitle: 'Pumping Water Uphill',
          openLoop: 'Why spend electricity lifting water just to drop it back down?',
          want: 'Hold surplus off-peak power until peak demand hits.',
          obstacle: 'Grid power vanishes instantaneously without storage.',
          turn: 'Reversible turbines spin in reverse to lift water 500 meters.',
          payoff: 'Potential energy waits behind the upper intake.',
          pacingIntent: 'hook-fast',
          evidenceRef: 'source-1',
          mechanismAnchors: ['500 meters elevation head', 'off-peak pumping'],
        },
        {
          chapterTitle: 'Reclaiming Peak Output',
          openLoop: 'How fast does stored height become grid power?',
          want: 'Deliver up to 900 megawatts on demand.',
          obstacle: 'Turbine efficiency losses mean not every watt returns.',
          turn: 'Gates open and gravity drives the same runners as generators.',
          payoff: 'Stored elevation converts back to peaking power.',
          pacingIntent: 'explanatory-hold',
          evidenceRef: 'source-1',
          mechanismAnchors: ['up to 900 MW output'],
        },
        {
          chapterTitle: 'The Physical Trade-Off',
          openLoop: 'What limits where this system works?',
          want: 'Scale storage across regions.',
          obstacle: 'Site geology requires steep 500-meter relief.',
          turn: 'Topography dictates capacity rather than battery chemistry.',
          payoff: 'Where elevation exists, gravity stores power cleanly.',
          pacingIntent: 'reveal-hold',
          evidenceRef: null,
          mechanismAnchors: ['500-meter elevation requirement'],
        },
      ],
      verifiedAnchors: [
        { claim: 'Elevation difference between reservoirs is 500 meters', unitBasis: 'vertical head', sourceRef: 'source-1' },
        { claim: 'Generation output reaches up to 900 MW', unitBasis: 'peak output (hedged: up to)', sourceRef: 'source-1' },
      ],
      consistencyRules: [
        'Keep generation hedged as "up to 900 megawatts", never guaranteed constant 900 MW.',
      ],
    };

    const complete = vi.fn(async (_req: LLMRequest) => fakeLlm(JSON.stringify(replyPayload), '0.014000'));
    const result = await designStorySpine(
      {
        topic: 'High-head pumped hydro storage',
        constraints: ['Use only brief facts'],
        briefText: packet.briefText,
        evidence: packet,
        factPolicy: 'brief-only',
        sources: ['https://example.org/hydro'],
        targetSeconds: 180,
        videoKind: 'long',
      },
      complete as never,
    );

    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0][0].purpose).toBe('story-architect');
    expect(result.storySpine.competingHooks).toHaveLength(2);
    expect(result.storySpine.selectedHookIndex).toBe(0);
    expect(result.storySpine.beats).toHaveLength(3);
    expect(result.storySpine.verifiedAnchors).toHaveLength(2);
    expect(result.storySpine.consistencyRules).toHaveLength(1);
    expect(result.costUsd).toBeCloseTo(0.014, 6);
  });

  it('retries once on invalid JSON and refuses non-brief-only long evidence', async () => {
    const badPacket = buildEvidencePacket({
      briefText: 'Topic: Bridge cables',
      factPolicy: 'brief-plus-common',
    });
    await expect(
      designStorySpine({
        topic: 'Bridge cables',
        constraints: [],
        briefText: badPacket.briefText,
        evidence: badPacket,
        factPolicy: 'brief-plus-common',
        videoKind: 'long',
      }),
    ).rejects.toThrow(NonTransientStageError);

    const validReply = JSON.stringify({
      competingHooks: ['Hook one with concrete scale.', 'Hook two with physical stake.'],
      selectedHookIndex: 1,
      hookRationale: 'Second hook hits harder.',
      beats: [
        {
          chapterTitle: 'Opening Stake',
          openLoop: 'What fails first?',
          want: 'Hold tension.',
          obstacle: 'Corrosion.',
          turn: 'Dehumidified wrap.',
          payoff: 'Life extends.',
          pacingIntent: 'hook-fast',
          evidenceRef: null,
          mechanismAnchors: ['dry air wrap'],
        },
      ],
      verifiedAnchors: [],
      consistencyRules: ['Keep steel tension units exact.'],
    });

    const complete = vi
      .fn()
      .mockResolvedValueOnce(fakeLlm('{bad json', '0.004000'))
      .mockResolvedValueOnce(fakeLlm(validReply, '0.008000'));

    const res = await designStorySpine(
      { topic: 'Bridge cables', constraints: [], briefText: 'Facts: dry air wrap stops corrosion.' },
      complete as never,
    );
    expect(complete).toHaveBeenCalledTimes(2);
    expect(res.storySpine.selectedHookIndex).toBe(1);
    expect(res.costUsd).toBeCloseTo(0.012, 6);
  });

  it('builds a deterministic zero-cost stub StorySpine', () => {
    const stub = buildStubStorySpine({
      topic: 'Tidal Barrages',
      briefText: 'Facts: Estuaries trap rising tides behind sluice gates.',
      targetSeconds: 180,
    });
    expect(stub.competingHooks.length).toBeGreaterThanOrEqual(2);
    expect(stub.beats.length).toBeGreaterThanOrEqual(3);
  });

  it('injects read-only <channel-memory> block into Story Architect user message', async () => {
    const { buildStoryArchitectUserMessage } = await import('./story-architect');
    const msg = buildStoryArchitectUserMessage({
      topic: 'Bridge Cables',
      constraints: [],
      briefText: 'Facts: steel cables hold suspension span.',
      channelMemory: {
        version: 1,
        provenHookPatterns: ['Lead with quantified paradox over immediate motion.'],
        dropOffHazards: ['Avoid static holds exceeding 15s.'],
        scorecardHistory: [],
        postMortems: [],
      },
    });
    expect(msg).toContain('<channel-memory>');
    expect(msg).toContain('Lead with quantified paradox');
    expect(msg).toContain('Avoid static holds exceeding 15s');
    expect(msg).toContain('</channel-memory>');
  });
});
