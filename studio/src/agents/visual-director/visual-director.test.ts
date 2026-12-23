import os from 'os';
import fs from 'fs/promises';
import path from 'path';
import { describe, expect, it, vi } from 'vitest';
import type { callLLM, LLMResponse } from '../../llm';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import type { ProductionBible } from '../../types/production-bible';
import {
  buildStubVisualPlan,
  halveVisualBatchOnCutoff,
  MAX_WORDS_PER_VISUAL_BATCH,
  planVisualsForBible,
  splitChapterTextForVisualBatch,
  splitIntoSemanticClauses,
} from './index';
import { LLMCutOffError } from '../../llm';
import { buildStoryArchitectSystemPrompt, buildVisualDirectorSystemPrompt } from '../../prompts/system-prompts';

function makeApprovedBible(overrides?: Partial<ProductionBible>): ProductionBible {
  return {
    version: 1,
    runId: 'vd-test-run',
    targetSeconds: 180,
    budgetUsd: 2.5,
    channelProfile: {
      offeredFormatKeys: ['chaptered-explainer'],
      direction: { preset: 'explainer', note: 'Trace real physical mechanisms.' },
      visual: {
        defaultSource: 'hybrid',
        stylePrompt: 'Architectural field-diagram illustrations on warm ivory and slate backgrounds.',
        negativePrompt: 'no text in generated images, logos',
      },
      audio: { defaultVoice: 'cedar', defaultMoodTag: 'calm' },
    },
    storyArchitecture: {
      hookParadox: 'A basin sinks faster than the pipes meant to drain it.',
      centralQuestion: 'Why does pumping groundwater deform the surface below?',
      chapters: [
        {
          chapterIndex: 0,
          title: 'The Sinking Paradox',
          causalRole: 'Establish physical stake',
          turn: 'Clay pores collapse permanently',
          mechanismVisualAnchor: 'Porous clay cross-section compressing as water drains',
          factIds: [],
          targetSeconds: 90,
        },
        {
          chapterIndex: 1,
          title: 'Slope Reversal',
          causalRole: 'Consequence on drainage',
          turn: 'Gravity canal reverses flow',
          mechanismVisualAnchor: 'Cross-section of tilted drainage canal',
          factIds: [],
          targetSeconds: 90,
        },
      ],
      verifiedAnchors: [],
      consistencyRules: [],
      channelMemoryApplied: [],
    },
    script: {
      status: 'approved',
      sanctionedScriptText:
        'Every year, the ground beneath the district drops several centimeters. Water leaves the microscopic clay pores; the soil skeleton collapses permanently. Decades later, the main drainage canal actually slopes uphill.',
      sanctionedChapters: [
        {
          title: 'The Sinking Paradox',
          text: 'Every year, the ground beneath the district drops several centimeters. Water leaves the microscopic clay pores; the soil skeleton collapses permanently.',
        },
        {
          title: 'Slope Reversal',
          text: 'Decades later, the main drainage canal actually slopes uphill. Pumps must lift wastewater over the rim instead of letting gravity carry it out.',
        },
      ],
      drafts: [],
    },
    ...overrides,
  };
}

describe('VisualDirector clause alignment, ContinuityBible & budget rules', () => {
  it('enforces approved script precondition', async () => {
    const unapproved = makeApprovedBible({
      script: { status: 'rejected', rejectionReason: 'unverified rate', drafts: [] },
    });
    await expect(planVisualsForBible({ bible: unapproved, stub: true })).rejects.toBeInstanceOf(
      NonTransientStageError,
    );
  });

  it('splits narration on semantic clauses and sentences rather than fixed word-count slices', () => {
    const clauses = splitIntoSemanticClauses(
      'Water leaves the microscopic clay pores; the soil skeleton collapses permanently. Pumps then lift every liter uphill.',
    );
    expect(clauses).toEqual([
      'Water leaves the microscopic clay pores;',
      'the soil skeleton collapses permanently.',
      'Pumps then lift every liter uphill.',
    ]);

    const longClauses = splitIntoSemanticClauses(
      'Beneath the surface lies a saturated layer of compressible clay, approximately 100 meters thick, sitting above a productive deep sand aquifer.',
    );
    expect(longClauses.length).toBeGreaterThanOrEqual(2);
    expect(longClauses.every((c) => c.split(/\s+/).length <= 16)).toBe(true);

    const res = buildStubVisualPlan({ bible: makeApprovedBible(), maxGenerativeVideoSeconds: 8 });
    expect(res.visualPlan.beats.length).toBeGreaterThanOrEqual(4);
    expect(res.generativeVideoSecondsPlanned).toBeLessThanOrEqual(8);
    // Beat durations vary by clause length & role rather than fixed 5s intervals
    const durations = new Set(res.visualPlan.beats.map((b) => b.estimatedDurationSec));
    expect(durations.size).toBeGreaterThan(1);
    // Every beat carries an explicit spokenAnchor copied from clauseText
    for (const beat of res.visualPlan.beats) {
      expect(beat.clauseText.startsWith(beat.spokenAnchor)).toBe(true);
    }
  });

  it('propagates rolling ContinuityBible across chapters, deduplicates cards, and enforces video seconds cap', async () => {
    const bible = makeApprovedBible();
    const seenUserMessages: string[] = [];

    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      const userMsg = req.messages[0]?.content ?? '';
      seenUserMessages.push(userMsg);
      const isCh0 = userMsg.includes('Chapter 1 of 2');

      const payload = isCh0
        ? {
            continuityBible: {
              paletteTokens: ['warm-ivory #F6F2E9', 'slate #1E293B'],
              eraSetting: 'modern-aquifer-system',
              scaleRules: ['Basin cross-section West left, East right'],
              recurringEntities: [
                {
                  id: 'basin_clay_strata',
                  label: 'Basin Clay Cross-Section',
                  visualDescriptor: 'Layered ivory-and-slate clay strata with vertical well shaft',
                  orientationRule: 'Left-to-right cross-section elevation',
                  era: 'modern-aquifer-system',
                },
              ],
            },
            audioLayer: 'calm',
            beats: [
              {
                clauseText: 'Every year, the ground beneath the district drops several centimeters.',
                spokenAnchor: 'Every year, the ground beneath',
                estimatedDurationSec: 3.1,
                pacingIntent: 'hook-fast',
                visualStrategy: 'generative-video',
                cameraIntent: 'push-in', // should normalize to 'none' for generative-video
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: ['basin_clay_strata'],
                cardSpec: null,
                videoPrompt: 'Slow cross-section time-lapse of clay layer subsiding downward',
                videoMode: 'image-to-video',
                videoDurationSec: 5,
                initialStateStillPrompt: 'Unlabeled cross-section of saturated basin clay before drawdown, no arrows or labels',
                visualInvariant: 'Overburden layer settles gradually downward while bedrock stays fixed; upward swelling is invalid.',
                stillPrompt: 'Cross-section of subsiding basin strata',
                stockQuery: null,
              },
              {
                clauseText: 'Water leaves the microscopic clay pores; the soil skeleton collapses permanently.',
                spokenAnchor: 'Water leaves the microscopic clay',
                estimatedDurationSec: 6.2,
                pacingIntent: 'explanatory-hold',
                visualStrategy: 'editorial-card',
                cameraIntent: 'static-diagram',
                transitionOut: 'dip-to-black',
                focalBox: null,
                continuityRefs: ['basin_clay_strata'],
                cardSpec: {
                  kind: 'stat-chart',
                  title: 'Annual Surface Drop',
                  unit: 'cm/yr',
                  items: [
                    { label: '1900', value: 5, displayValue: '5 cm/yr' },
                    { label: '2020', value: 40, displayValue: '40 cm/yr', highlight: true },
                  ],
                },
                videoPrompt: null,
                videoMode: null,
                videoDurationSec: null,
                stillPrompt: 'Diagram of clay pore compaction',
                stockQuery: null,
              },
            ],
          }
        : {
            continuityBible: {
              paletteTokens: ['warm-ivory #F6F2E9'],
              eraSetting: 'modern-drainage-network',
              scaleRules: ['West-to-East canal profile'],
              recurringEntities: [
                {
                  id: 'grand_canal_profile',
                  label: 'Grand Drainage Canal',
                  visualDescriptor: 'Slate-lined open drainage channel sloping right',
                  orientationRule: 'Left-to-right flow profile',
                  era: 'modern-drainage-network',
                },
              ],
            },
            beats: [
              {
                clauseText: 'Decades later, the main drainage canal actually slopes uphill.',
                spokenAnchor: 'Decades later, the main drainage',
                estimatedDurationSec: 4.5,
                pacingIntent: 'reveal-hold',
                visualStrategy: 'generative-video', // exceeds 6s cap (5 + 4 > 6) -> downgrades to ai-still!
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: { x0: 0.2, y0: 0.3, x1: 0.8, y1: 0.7 },
                continuityRefs: ['basin_clay_strata', 'grand_canal_profile'],
                cardSpec: null,
                videoPrompt: 'Tilting drainage canal water pooling backward',
                videoMode: 'image-to-video',
                videoDurationSec: 4,
                stillPrompt: 'Side elevation of drainage canal sloping uphill',
                stockQuery: null,
              },
              {
                clauseText: 'Pumps must lift wastewater over the rim instead of letting gravity carry it out.',
                spokenAnchor: 'Pumps must lift wastewater over',
                estimatedDurationSec: 5.5,
                pacingIntent: 'standard',
                visualStrategy: 'editorial-card',
                cameraIntent: 'static-diagram',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: ['grand_canal_profile'],
                // Exact duplicate of Ch0 stat-chart -> deduplicated to ai-still!
                cardSpec: {
                  kind: 'stat-chart',
                  title: 'Annual Surface Drop',
                  unit: 'cm/yr',
                  items: [
                    { label: '1900', value: 5, displayValue: '5 cm/yr' },
                    { label: '2020', value: 40, displayValue: '40 cm/yr', highlight: true },
                  ],
                },
                videoPrompt: null,
                videoMode: null,
                videoDurationSec: null,
                stillPrompt: 'Pumping station lifting water over basin rim',
                stockQuery: null,
              },
            ],
          };

      return {
        text: JSON.stringify(payload),
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        usage: { inputTokens: 100, outputTokens: 200 },
        stopReason: 'stop',
        costUsd: '0.010000',
      } as unknown as LLMResponse;
    });

    const result = await planVisualsForBible(
      { bible, maxGenerativeVideoSeconds: 6 },
      mockComplete as unknown as typeof callLLM,
    );

    expect(mockComplete).toHaveBeenCalledTimes(2);
    // Chapter 2 prompt received the ContinuityBible from Chapter 1
    expect(seenUserMessages[1]).toContain('basin_clay_strata');
    expect(seenUserMessages[1]).toContain('Annual Surface Drop');

    // Rolling ContinuityBible retained BOTH entities across chapters
    expect(result.continuityBible.recurringEntities.map((e) => e.id)).toEqual([
      'basin_clay_strata',
      'grand_canal_profile',
    ]);
    expect(result.generativeVideoSecondsPlanned).toBe(4); // locked to 4s on veo-lite (3.1s beat <= 7s)
    expect(result.visualPlan.beats[0].visualStrategy).toBe('generative-video');
    expect(result.visualPlan.beats[0].videoDurationSec).toBe(4);
    expect(result.visualPlan.beats[0].cameraIntent).toBe('none');
    expect(result.visualPlan.beats[0].initialStateStillPrompt).toContain('saturated basin clay before drawdown');
    expect(result.visualPlan.beats[0].visualInvariant).toContain('bedrock stays fixed');
    // Omitted on beat 2 -> backwards compatible undefined
    expect(result.visualPlan.beats[2].initialStateStillPrompt).toBeUndefined();
    expect(result.visualPlan.beats[2].visualInvariant).toBeUndefined();
    // Chapter 1 beat 0 exceeded remaining 1s video budget -> downgraded to ai-still
    expect(result.visualPlan.beats[2].visualStrategy).toBe('ai-still');
    expect(result.visualPlan.beats[2].cameraIntent).toBe('push-in');
    // Duplicate stat-chart on beat 3 downgraded to ai-still
    expect(result.visualPlan.beats[3].visualStrategy).toBe('ai-still');
    expect(result.visualPlan.beats[3].cardSpec).toBeUndefined();
    expect(result.costUsd).toBe(0.02);
  });

  it('injects read-only <channel-memory> XML block and preserves beat sfxHint', async () => {
    const bible = makeApprovedBible({
      channelMemory: {
        version: 1,
        provenHookPatterns: ['Quantified paradox hook holds 30s retention.'],
        dropOffHazards: ['Avoid >15s static stretches.'],
        scorecardHistory: [],
        postMortems: [],
      },
    });
    const seenMsgs: string[] = [];
    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      seenMsgs.push(req.messages[0]?.content ?? '');
      return {
        text: JSON.stringify({
          continuityBible: {
            paletteTokens: ['ivory'],
            eraSetting: 'modern',
            scaleRules: ['left-to-right'],
            recurringEntities: [],
          },
          audioLayer: 'calm',
          beats: [
            {
              clauseText: 'Water drains below.',
              spokenAnchor: 'Water drains below.',
              estimatedDurationSec: 4.0,
              pacingIntent: 'standard',
              visualStrategy: 'generative-video',
              cameraIntent: 'none',
              transitionOut: 'cut',
              focalBox: null,
              continuityRefs: [],
              cardSpec: null,
              videoPrompt: 'Clean water level lowering slowly',
              videoMode: 'text-to-video',
              videoDurationSec: 4,
              stillPrompt: 'Cross section of water table',
              stockQuery: null,
              sfxHint: 'heavy stone valve closing with rushing water',
            },
          ],
        }),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 10, outputTokens: 10 },
        stopReason: 'stop',
        costUsd: '0.005000',
      } as unknown as LLMResponse;
    });

    const res = await planVisualsForBible({ bible }, mockComplete as unknown as typeof callLLM);
    expect(seenMsgs[0]).toContain('<channel-memory>');
    expect(seenMsgs[0]).toContain('Quantified paradox hook holds 30s retention.');
    expect(seenMsgs[0]).toContain('</channel-memory>');
    expect(res.visualPlan.beats[0].sfxHint).toBe('heavy stone valve closing with rushing water');
  });

  it('P4-T2: injects the cross-episode <series-visual-lexicon> block from ChannelMemory and omits it when empty', async () => {
    const reply = {
      text: JSON.stringify({
        continuityBible: { paletteTokens: ['ivory'], eraSetting: 'modern', scaleRules: [], recurringEntities: [] },
        audioLayer: 'calm',
        beats: [
          {
            clauseText: 'Water drains below.',
            spokenAnchor: 'Water drains below.',
            estimatedDurationSec: 4.0,
            pacingIntent: 'standard',
            visualStrategy: 'ai-still',
            cameraIntent: 'none',
            transitionOut: 'cut',
            focalBox: null,
            continuityRefs: [],
            cardSpec: null,
            videoPrompt: null,
            videoMode: null,
            videoDurationSec: null,
            stillPrompt: 'Cross section of water table',
            stockQuery: null,
            sfxHint: null,
          },
        ],
      }),
      model: 'claude-sonnet-test',
      usage: { inputTokens: 10, outputTokens: 10 },
      stopReason: 'stop',
      costUsd: '0.001000',
    } as unknown as LLMResponse;

    const withLexicon = makeApprovedBible({
      channelMemory: {
        version: 1,
        provenHookPatterns: [],
        dropOffHazards: [],
        scorecardHistory: [],
        postMortems: [],
        seriesVisualLexicon: [
          {
            kind: 'system_diagram',
            label: 'Aquifer pumping cross-section',
            descriptor: 'system-flow diagram (light tone), elements: Aquifer, Clay layer, Pump',
            episodeCount: 2,
          },
          { kind: 'color_semantic', label: 'groundwater blue', descriptor: 'Palette token carried through the episode: groundwater blue', episodeCount: 1 },
        ],
      },
    });
    const seenWith: string[] = [];
    await planVisualsForBible(
      { bible: withLexicon },
      (async (req: { messages: Array<{ content: string }> }) => {
        seenWith.push(req.messages[0]?.content ?? '');
        return reply;
      }) as unknown as typeof callLLM,
    );
    expect(seenWith[0]).toContain('<series-visual-lexicon>');
    expect(seenWith[0]).toContain('[recurring system diagram, 2 ep] Aquifer pumping cross-section');
    expect(seenWith[0]).toContain('[colour meaning, 1 ep] groundwater blue');
    // Most-reused motif is listed first.
    expect(seenWith[0].indexOf('Aquifer pumping')).toBeLessThan(seenWith[0].indexOf('groundwater blue'));

    const seenWithout: string[] = [];
    await planVisualsForBible(
      { bible: makeApprovedBible({}) },
      (async (req: { messages: Array<{ content: string }> }) => {
        seenWithout.push(req.messages[0]?.content ?? '');
        return reply;
      }) as unknown as typeof callLLM,
    );
    expect(seenWithout[0]).not.toContain('<series-visual-lexicon>');
  });

  it('locks veo-lite clips to 4s by default and caps 180s bible budget around 8-9s (5%)', async () => {
    const bible = makeApprovedBible({ targetSeconds: 180 });
    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      const isCh0 = (req.messages[0]?.content ?? '').includes('Chapter 1 of 2');
      const payload = {
        continuityBible: {
          paletteTokens: ['warm-ivory #F6F2E9'],
          eraSetting: 'modern',
          scaleRules: ['left-to-right'],
          recurringEntities: [],
        },
        ...(isCh0 && { audioLayer: 'calm' }),
        beats: isCh0
          ? [
              {
                clauseText: 'Groundwater drains steadily from the valley floor.',
                spokenAnchor: 'Groundwater drains steadily from',
                estimatedDurationSec: 5.4,
                pacingIntent: 'hook-fast',
                visualStrategy: 'generative-video',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                videoPrompt: 'Draining valley cross-section',
                videoMode: 'text-to-video',
                videoDurationSec: 6, // should lock down to 4s because beat <= 7s
                stillPrompt: 'Draining valley still',
                stockQuery: null,
              },
              {
                clauseText: 'Clay pores slowly collapse under the urban load across five decades.',
                spokenAnchor: 'Clay pores slowly collapse',
                estimatedDurationSec: 5.0,
                pacingIntent: 'standard',
                visualStrategy: 'generative-video',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                videoPrompt: 'Collapsing clay pores',
                videoMode: 'text-to-video',
                videoDurationSec: 5, // should lock down to 4s
                stillPrompt: 'Clay pores still',
                stockQuery: null,
              },
            ]
          : [
              {
                clauseText: 'Main canal reverses gradient.',
                spokenAnchor: 'Main canal reverses gradient.',
                estimatedDurationSec: 4.5,
                pacingIntent: 'reveal-hold',
                visualStrategy: 'generative-video',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                videoPrompt: 'Canal water slowing',
                videoMode: 'text-to-video',
                videoDurationSec: 6,
                stillPrompt: 'Canal still',
                stockQuery: null,
              },
              {
                clauseText: 'Deep bore pump lifts outflow.',
                spokenAnchor: 'Deep bore pump lifts',
                estimatedDurationSec: 4.5,
                pacingIntent: 'standard',
                visualStrategy: 'generative-video',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                videoPrompt: 'Shaft lifting flow',
                videoMode: 'text-to-video',
                videoDurationSec: 4,
                stillPrompt: 'Shaft still',
                stockQuery: null,
              },
              {
                clauseText: 'Fifth video beat exceeds 16s cap.',
                spokenAnchor: 'Fifth video beat exceeds',
                estimatedDurationSec: 4.5,
                pacingIntent: 'standard',
                visualStrategy: 'generative-video',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                videoPrompt: 'Extra beat',
                videoMode: 'text-to-video',
                videoDurationSec: 4,
                stillPrompt: 'Extra still',
                stockQuery: null,
              },
            ],
      };
      return {
        text: JSON.stringify(payload),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 100, outputTokens: 100 },
        stopReason: 'stop',
        costUsd: '0.010000',
      } as unknown as LLMResponse;
    });

    const result = await planVisualsForBible({ bible }, mockComplete as unknown as typeof callLLM);
    expect(result.generativeVideoSecondsPlanned).toBe(8); // Math.round(180 * 0.05) = 9s -> 2 x 4s clips
    expect(result.visualPlan.beats[0].videoDurationSec).toBe(4);
    expect(result.visualPlan.beats[1].videoDurationSec).toBe(4);
    expect(result.visualPlan.beats[2].visualStrategy).toBe('ai-still');
    expect(result.visualPlan.beats[3].visualStrategy).toBe('ai-still');
    expect(result.visualPlan.beats[4].visualStrategy).toBe('ai-still');
  });

  it('enforces scale separation, physical-only accents, and stock-clip vs illustration rules in system prompt', () => {
    const prompt = buildVisualDirectorSystemPrompt({});
    expect(prompt).toContain('Scale Separation Rule');
    expect(prompt).toContain('magnifying-loupe inset');
    expect(prompt).toContain('Physical-Only Accent Rule');
    expect(prompt).toContain('Do NOT emit "stock-clip"');
    expect(prompt).toContain('FORBID translucent "ghost outlines"');
    expect(prompt).toContain('crisp dashed line');
    expect(prompt).toContain('"motion-diagram"');
    expect(prompt).toContain('"motionDiagramSpec"');
  });

  it('validates motion-diagram beats, deduplicates repeats, and downgrades invalid diagrams safely to ai-still', async () => {
    const bible = makeApprovedBible();
    const validDiagram = {
      kind: 'chamber-and-barrier',
      title: 'Basin Elevation',
      tone: 'light',
      zones: [{ id: 'z1', label: 'Basin', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
      levels: [
        {
          id: 'lv1',
          x: 120,
          width: 300,
          yBase: 420,
          fillFromFraction: 0.3,
          fillToFraction: 0.8,
          maxHeight: 240,
          tone: 'fluid',
        },
      ],
    };

    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      const isCh0 = (req.messages[0]?.content ?? '').includes('Chapter 1 of 2');
      const payload = {
        continuityBible: {
          paletteTokens: ['warm-ivory'],
          eraSetting: 'modern',
          scaleRules: ['left-to-right'],
          recurringEntities: [],
        },
        ...(isCh0 && { audioLayer: 'calm' }),
        beats: isCh0
          ? [
              {
                clauseText: 'Every year, the ground beneath the district drops several centimeters.',
                spokenAnchor: 'Every year, the ground beneath',
                estimatedDurationSec: 5.5,
                pacingIntent: 'hook-fast',
                visualStrategy: 'motion-diagram',
                cameraIntent: 'push-in',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                motionDiagramSpec: validDiagram,
                stillPrompt: 'Fallback diagram of subsiding clay basin',
              },
              {
                clauseText: 'Water leaves the microscopic clay pores; the soil skeleton collapses permanently.',
                spokenAnchor: 'Water leaves the microscopic clay',
                estimatedDurationSec: 4.5,
                pacingIntent: 'standard',
                visualStrategy: 'motion-diagram',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                motionDiagramSpec: { kind: 'dynamic-chart', mode: 'animated-curve' }, // missing series -> downgrades!
                stillPrompt: 'Fallback clay pores schematic',
              },
            ]
          : [
              {
                clauseText: 'Decades later, the main drainage canal actually slopes uphill.',
                spokenAnchor: 'Decades later, the main drainage',
                estimatedDurationSec: 5.5,
                pacingIntent: 'standard',
                visualStrategy: 'motion-diagram',
                cameraIntent: 'static-diagram',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [],
                cardSpec: null,
                motionDiagramSpec: validDiagram, // duplicate -> downgrades!
                stillPrompt: 'Fallback tilted canal schematic',
              },
            ],
      };
      return {
        text: JSON.stringify(payload),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 50, outputTokens: 50 },
        stopReason: 'stop',
        costUsd: '0.005000',
      } as unknown as LLMResponse;
    });

    const res = await planVisualsForBible({ bible }, mockComplete as unknown as typeof callLLM);
    expect(res.visualPlan.beats[0].visualStrategy).toBe('motion-diagram');
    expect(res.visualPlan.beats[0].cameraIntent).toBe('static-diagram');
    expect(res.visualPlan.beats[0].motionDiagram).toBeDefined();
    expect(res.visualPlan.beats[0].stillPrompt).toBe('Fallback diagram of subsiding clay basin');

    expect(res.visualPlan.beats[1].visualStrategy).toBe('ai-still');
    expect(res.visualPlan.beats[1].stillPrompt).toBe('Fallback clay pores schematic');

    expect(res.visualPlan.beats[2].visualStrategy).toBe('ai-still');
    expect(res.visualPlan.beats[2].stillPrompt).toBe('Fallback tilted canal schematic');
  });

  it('validates detailLoupe, drops colliding loupes cleanly, and includes P3-T5 retention hook blueprints in prompts', async () => {
    const vdPrompt = buildVisualDirectorSystemPrompt({});
    const saPrompt = buildStoryArchitectSystemPrompt();
    for (const pattern of ['Scale / Metric Paradox', 'Divergence Gap', 'Myth Redaction', 'Scale Shock', 'Chokepoint Zoom']) {
      expect(vdPrompt).toContain(pattern);
      expect(saPrompt).toContain(pattern);
    }
    expect(vdPrompt).toContain('"detailLoupe"');
    expect(vdPrompt).toContain('cameraFocus');
    expect(vdPrompt).toContain('dimensions[]');

    const stubRes = buildStubVisualPlan({
      bible: makeApprovedBible({
        script: {
          status: 'approved',
          sanctionedScriptText:
            'First beat starts fast. Second beat shows the chamber mechanism in motion. Third beat explains the structural load path. Fourth beat reveals the hairline seam tolerance.',
          sanctionedChapters: [
            {
              title: 'Seam Stress',
              text: 'First beat starts fast. Second beat shows the chamber mechanism in motion. Third beat explains the structural load path. Fourth beat reveals the hairline seam tolerance.',
            },
          ],
          drafts: [],
        },
      }),
    });
    expect(stubRes.visualPlan.beats.some((b) => Boolean(b.motionDiagram))).toBe(true);
    expect(stubRes.visualPlan.beats.some((b) => Boolean(b.detailLoupe))).toBe(true);

    const bible = makeApprovedBible();
    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      const isCh0 = (req.messages[0]?.content ?? '').includes('Chapter 1 of 2');
      return {
        text: JSON.stringify({
          continuityBible: {
            paletteTokens: ['warm-ivory'],
            eraSetting: 'modern',
            scaleRules: ['left-to-right'],
            recurringEntities: [],
          },
          ...(isCh0 && { audioLayer: 'calm' }),
          beats: isCh0
            ? [
                {
                  clauseText: 'Every year, the ground beneath the district drops several centimeters.',
                  spokenAnchor: 'Every year, the ground beneath',
                  estimatedDurationSec: 5.5,
                  pacingIntent: 'standard',
                  visualStrategy: 'motion-diagram',
                  cameraIntent: 'static-diagram',
                  transitionOut: 'cut',
                  focalBox: null,
                  continuityRefs: [],
                  cardSpec: null,
                  motionDiagramSpec: {
                    kind: 'chamber-and-barrier',
                    title: 'Basin Elevation',
                    tone: 'light',
                    zones: [{ id: 'z1', label: 'Basin', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
                    levels: [
                      {
                        id: 'lv1',
                        x: 120,
                        width: 300,
                        yBase: 420,
                        fillFromFraction: 0.3,
                        fillToFraction: 0.8,
                        maxHeight: 240,
                        tone: 'fluid',
                      },
                    ],
                  },
                  detailLoupe: {
                    anchorX: 0.28,
                    anchorY: 0.55,
                    cxPct: 0.72,
                    cyPct: 0.42,
                    radiusPx: 145,
                    zoomFactor: 2.5,
                    label: 'Seam tolerance',
                    revealAt: 0.25,
                    accentTone: 'accent',
                  },
                  stillPrompt: 'Architectural cross-section of basin floor.',
                },
                {
                  clauseText: 'Water leaves the microscopic clay pores; the soil skeleton collapses permanently.',
                  spokenAnchor: 'Water leaves the microscopic clay',
                  estimatedDurationSec: 4.5,
                  pacingIntent: 'standard',
                  visualStrategy: 'ai-still',
                  cameraIntent: 'static-diagram',
                  transitionOut: 'cut',
                  focalBox: null,
                  continuityRefs: [],
                  cardSpec: null,
                  motionDiagramSpec: null,
                  // Gated to motion-diagram only -> dropped on ai-still without failing beat!
                  detailLoupe: {
                    anchorX: 0.28,
                    anchorY: 0.55,
                    cxPct: 0.72,
                    cyPct: 0.42,
                    radiusPx: 145,
                    zoomFactor: 2.4,
                    label: 'Blind still loupe',
                  },
                  stillPrompt: 'Close view of pore structure.',
                },
              ]
            : [
                {
                  clauseText: 'Decades later, the main drainage canal actually slopes uphill.',
                  spokenAnchor: 'Decades later, the main drainage',
                  estimatedDurationSec: 5.5,
                  pacingIntent: 'standard',
                  visualStrategy: 'motion-diagram',
                  cameraIntent: 'static-diagram',
                  transitionOut: 'cut',
                  focalBox: null,
                  continuityRefs: [],
                  cardSpec: null,
                  motionDiagramSpec: {
                    kind: 'chamber-and-barrier',
                    tone: 'light',
                    zones: [{ id: 'z2', label: 'Canal', rect: { x: 40, y: 120, w: 900, h: 360 }, tone: 'ambient' }],
                  },
                  // Invalid: center sits right on top of anchor -> dropped without failing beat!
                  detailLoupe: {
                    anchorX: 0.5,
                    anchorY: 0.5,
                    cxPct: 0.51,
                    cyPct: 0.51,
                    radiusPx: 150,
                  },
                  stillPrompt: 'Tilted drainage channel.',
                },
              ],
        }),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 50, outputTokens: 50 },
        stopReason: 'stop',
        costUsd: '0.005000',
      } as unknown as LLMResponse;
    });

    const res = await planVisualsForBible({ bible }, mockComplete as unknown as typeof callLLM);
    expect(res.visualPlan.beats[0].visualStrategy).toBe('motion-diagram');
    expect(res.visualPlan.beats[0].detailLoupe?.label).toBe('Seam tolerance');
    expect(res.visualPlan.beats[1].visualStrategy).toBe('ai-still');
    expect(res.visualPlan.beats[1].detailLoupe).toBeUndefined();
    expect(res.visualPlan.beats[2].visualStrategy).toBe('motion-diagram');
    expect(res.visualPlan.beats[2].detailLoupe).toBeUndefined();
  });

  it('drops straddling cameraFocus without downgrading motion-diagram and drops off-primitive detailLoupe', async () => {
    const bible = makeApprovedBible();
    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      const isCh0 = (req.messages[0]?.content ?? '').includes('Chapter 1 of 2');
      return {
        text: JSON.stringify({
          continuityBible: {
            paletteTokens: ['warm-ivory'],
            eraSetting: 'modern',
            scaleRules: ['left-to-right'],
            recurringEntities: [],
          },
          ...(isCh0 && { audioLayer: 'calm' }),
          beats: isCh0
            ? [
                {
                  clauseText: 'A hollow arm sinks to seal the sea from the bed.',
                  spokenAnchor: 'A hollow arm sinks',
                  estimatedDurationSec: 4.5,
                  pacingIntent: 'standard',
                  visualStrategy: 'motion-diagram',
                  cameraIntent: 'static-diagram',
                  transitionOut: 'cut',
                  focalBox: null,
                  continuityRefs: [],
                  cardSpec: null,
                  motionDiagramSpec: {
                    kind: 'chamber-and-barrier',
                    title: 'Fill, sink, seal',
                    tone: 'light',
                    cameraFocus: {
                      fromBox: { x: 0, y: 0, w: 1000, h: 562 },
                      toBox: { x: 200, y: 120, w: 600, h: 340 },
                      startAt: 0.2,
                      endAt: 0.7,
                    },
                    zones: [
                      { id: 'sea', label: 'Sea', rect: { x: 0, y: 150, w: 300, h: 300 }, shape: 'rect', tone: 'fluid' },
                      { id: 'bed', label: 'Channel bed', rect: { x: 0, y: 450, w: 1000, h: 112 }, shape: 'rect', tone: 'substrate' },
                    ],
                  },
                  stillPrompt: 'Cross-section of sinking arm.',
                },
                {
                  clauseText: 'Two floating arms sit inside shore dry docks.',
                  spokenAnchor: 'Two floating arms',
                  estimatedDurationSec: 5.0,
                  pacingIntent: 'standard',
                  visualStrategy: 'motion-diagram',
                  cameraIntent: 'static-diagram',
                  transitionOut: 'cut',
                  focalBox: null,
                  continuityRefs: [],
                  cardSpec: null,
                  motionDiagramSpec: {
                    kind: 'chamber-and-barrier',
                    title: 'Two floating arms',
                    tone: 'light',
                    zones: [
                      { id: 'channel', rect: { x: 0, y: 170, w: 1000, h: 220 }, shape: 'rect', tone: 'fluid' },
                      { id: 'arm-n', label: 'Hollow steel arm', rect: { x: 60, y: 110, w: 380, h: 70 }, shape: 'iso-block', tone: 'structure' },
                    ],
                  },
                  detailLoupe: {
                    anchorX: 0.08,
                    anchorY: 0.26,
                    cxPct: 0.62,
                    cyPct: 0.45,
                    radiusPx: 150,
                    label: 'Ball-and-socket joint',
                  },
                  stillPrompt: 'Floating steel barrier arms.',
                },
              ]
            : [
                {
                  clauseText: 'Gravity drives return flow.',
                  spokenAnchor: 'Gravity drives return flow',
                  estimatedDurationSec: 4.5,
                  pacingIntent: 'standard',
                  visualStrategy: 'ai-still',
                  cameraIntent: 'static-diagram',
                  transitionOut: 'cut',
                  focalBox: null,
                  continuityRefs: [],
                  cardSpec: null,
                  motionDiagramSpec: null,
                  stillPrompt: 'Architectural cross-section.',
                },
              ],
        }),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 50, outputTokens: 50 },
        stopReason: 'stop',
        costUsd: '0.005000',
      } as unknown as LLMResponse;
    });

    const res = await planVisualsForBible({ bible }, mockComplete as unknown as typeof callLLM);
    expect(res.visualPlan.beats[0].visualStrategy).toBe('motion-diagram');
    expect((res.visualPlan.beats[0].motionDiagram as { cameraFocus?: unknown }).cameraFocus).toBeUndefined();
    expect(res.visualPlan.beats[1].visualStrategy).toBe('motion-diagram');
    expect(res.visualPlan.beats[1].detailLoupe).toBeUndefined();
  });

  it('splits chapters longer than one batch (P4-T4: > 480 words) at sentence boundaries into rolling ContinuityBible sub-batches', async () => {
    const longChapterText = Array.from(
      { length: 40 },
      (_, idx) => `Sentence ${idx + 1} explains how groundwater pumping lowers clay pore pressure across ten distinct structural layers.`,
    ).join(' ');
    const batches = splitChapterTextForVisualBatch(longChapterText);
    expect(batches.length).toBeGreaterThanOrEqual(2);
    expect(batches.join(' ')).toBe(longChapterText);

    const bible = makeApprovedBible({
      targetSeconds: 600,
      channelProfile: {
        offeredFormatKeys: ['chaptered-explainer'],
        direction: { preset: 'explainer', note: 'Trace real physical mechanisms.' },
        visual: {
          defaultSource: 'hybrid',
          stylePrompt: 'Architectural field-diagram illustrations on warm ivory and slate backgrounds.',
          negativePrompt: 'no text in generated images, logos',
        },
        audio: { defaultVoice: 'cedar' },
      },
      script: {
        status: 'approved',
        sanctionedScriptText: longChapterText,
        sanctionedChapters: [{ title: 'Deep Basin Mechanics', text: longChapterText }],
        drafts: [],
      },
    });
    const seenMsgs: string[] = [];
    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      const msg = req.messages[0]?.content ?? '';
      seenMsgs.push(msg);
      const isPart1 = msg.includes('(Part 1 of');
      return {
        text: JSON.stringify({
          continuityBible: {
            paletteTokens: ['warm-ivory'],
            eraSetting: 'modern',
            scaleRules: ['left-to-right'],
            recurringEntities: isPart1
              ? [
                  {
                    id: 'clay_strata',
                    label: 'Clay Strata',
                    visualDescriptor: 'Layered volcanic clay cross-section',
                    orientationRule: 'Left-to-right elevation',
                    era: 'modern',
                  },
                ]
              : [],
          },
          ...(isPart1 && { audioLayer: 'tense' }),
          beats: [
            {
              clauseText: isPart1 ? 'Sentence 1 explains how groundwater pumping lowers clay pore pressure.' : 'Sentence 13 explains how groundwater pumping lowers clay pore pressure.',
              spokenAnchor: isPart1 ? 'Sentence 1 explains how' : 'Sentence 13 explains how',
              estimatedDurationSec: 4.5,
              pacingIntent: isPart1 ? 'hook-fast' : 'standard',
              visualStrategy: 'ai-still',
              cameraIntent: 'push-in',
              transitionOut: 'cut',
              focalBox: null,
              continuityRefs: ['clay_strata'],
              cardSpec: null,
              motionDiagramSpec: null,
              stillPrompt: 'Architectural cross-section of clay strata.',
            },
          ],
        }),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 50, outputTokens: 50 },
        stopReason: 'stop',
        costUsd: '0.005000',
      } as unknown as LLMResponse;
    });

    const res = await planVisualsForBible({ bible }, mockComplete as unknown as typeof callLLM);
    expect(mockComplete).toHaveBeenCalledTimes(batches.length);
    expect(seenMsgs[0]).toContain('(Part 1 of');
    expect(seenMsgs[0]).toContain('Opening-hook constraint');
    expect(seenMsgs[1]).toContain('(Part 2 of');
    expect(seenMsgs[1]).toContain('Continuation of Chapter 1');
    expect(seenMsgs[1]).toContain('clay_strata');
    expect(seenMsgs[1]).not.toContain('Opening-hook constraint');
    expect(res.visualPlan.beats.map((b) => b.beatId)).toEqual(batches.map((_, idx) => `0:${idx}`));
    expect((res.visualPlan.audioDirection as { audioLayer?: string })?.audioLayer).toBe('tense');
  });

  it('persists per-chapter plan-cache entries so an interrupted Stage B run resumes without re-billing completed chapters', async () => {
    const tmpCache = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-plan-cache-'));
    try {
      const baseBible = makeApprovedBible({ targetSeconds: 180 });
      const bible = makeApprovedBible({
        targetSeconds: 180,
        channelProfile: {
          ...baseBible.channelProfile,
          audio: { defaultVoice: 'cedar' },
        },
      });
      let failCh2 = true;
      const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
        const isCh1 = (req.messages[0]?.content ?? '').includes('Chapter 1 of 2');
        if (!isCh1 && failCh2) {
          throw new Error('Transient simulated billing interruption on chapter 2');
        }
        return {
          text: JSON.stringify({
            continuityBible: {
              paletteTokens: ['warm-ivory #F6F2E9'],
              eraSetting: 'modern',
              scaleRules: ['left-to-right'],
              recurringEntities: [
                {
                  id: isCh1 ? 'clay_pores' : 'canal_slope',
                  label: isCh1 ? 'Clay Pores' : 'Canal Slope',
                  visualDescriptor: isCh1 ? 'Porous clay cross-section' : 'Reversed canal gradient',
                  orientationRule: 'Left-to-right flow',
                  era: 'modern',
                },
              ],
            },
            ...(isCh1 && { audioLayer: 'tense' }),
            beats: [
              {
                clauseText: isCh1
                  ? 'Every year, the ground beneath the district drops several centimeters.'
                  : 'Decades later, the main drainage canal actually slopes uphill.',
                spokenAnchor: isCh1 ? 'Every year, the ground' : 'Decades later, the main',
                estimatedDurationSec: 4.5,
                pacingIntent: 'standard',
                visualStrategy: 'generative-video',
                cameraIntent: 'none',
                transitionOut: 'cut',
                focalBox: null,
                continuityRefs: [isCh1 ? 'clay_pores' : 'canal_slope'],
                cardSpec: null,
                videoPrompt: isCh1 ? 'Sinking ground motion' : 'Canal flow reversing',
                videoMode: 'text-to-video',
                videoDurationSec: 4,
                stillPrompt: isCh1 ? 'Ground elevation diagram' : 'Canal slope diagram',
                stockQuery: null,
              },
            ],
          }),
          model: 'claude-sonnet-5-5',
          usage: { inputTokens: 100, outputTokens: 100 },
          stopReason: 'stop',
          costUsd: '0.025000',
        } as unknown as LLMResponse;
      });

      await expect(
        planVisualsForBible({ bible, planCacheDir: tmpCache }, mockComplete as unknown as typeof callLLM),
      ).rejects.toThrow('Transient simulated billing interruption');
      expect(mockComplete).toHaveBeenCalledTimes(2);

      failCh2 = false;
      mockComplete.mockClear();
      const resumed = await planVisualsForBible(
        { bible, planCacheDir: tmpCache },
        mockComplete as unknown as typeof callLLM,
      );
      // Chapter 1 served from cache ($0.00); only Chapter 2 billed once.
      expect(mockComplete).toHaveBeenCalledTimes(1);
      expect(mockComplete.mock.calls[0]?.[0]?.messages[0]?.content).toContain('Chapter 2 of 2');
      expect(resumed.visualPlan.beats).toHaveLength(2);
      expect(resumed.generativeVideoSecondsPlanned).toBe(8);
      expect((resumed.visualPlan.audioDirection as { audioLayer?: string })?.audioLayer).toBe('tense');
      expect(resumed.continuityBible.recurringEntities.map((e) => e.id)).toEqual(['clay_pores', 'canal_slope']);

      // Re-running identical bible hits 100% cache with 0 LLM calls.
      mockComplete.mockClear();
      const allCached = await planVisualsForBible(
        { bible, planCacheDir: tmpCache },
        mockComplete as unknown as typeof callLLM,
      );
      expect(mockComplete).toHaveBeenCalledTimes(0);
      expect(allCached.visualPlan.beats).toHaveLength(2);
      expect(allCached.costUsd).toBe(0);
    } finally {
      await fs.rm(tmpCache, { recursive: true, force: true });
    }
  });
});

describe('P4-T4 VisualDirector batch consolidation and cut-off halving', () => {
  const sentence = (i: number) =>
    `Sentence ${i} traces how the lock chamber fills from culverts beneath the floor of the basin.`;
  const textOf = (n: number) => Array.from({ length: n }, (_, i) => sentence(i + 1)).join(' ');

  it('keeps a standard 350–450-word 600 s chapter in ONE batch (was ~2–3 at 195 words)', () => {
    const chapter = textOf(26); // ~416 words
    expect(chapter.split(/\s+/).length).toBeGreaterThan(350);
    expect(chapter.split(/\s+/).length).toBeLessThan(MAX_WORDS_PER_VISUAL_BATCH);
    expect(splitChapterTextForVisualBatch(chapter)).toEqual([chapter]);
  });

  it('halves a cut-off batch at the sentence boundary nearest its middle, and refuses tiny parts', () => {
    const halves = halveVisualBatchOnCutoff(textOf(26))!;
    expect(halves).toHaveLength(2);
    expect(`${halves[0]} ${halves[1]}`).toBe(textOf(26));
    expect(Math.abs(halves[0].split(/\s+/).length - halves[1].split(/\s+/).length)).toBeLessThanOrEqual(16);
    expect(halveVisualBatchOnCutoff('Too short to split. Really.')).toBeNull();
  });

  it('retries ONLY the cut-off part as two halves and keeps beat ids sequential', async () => {
    const chapter = textOf(26);
    const bible = makeApprovedBible({
      targetSeconds: 600,
      script: {
        status: 'approved',
        sanctionedScriptText: chapter,
        sanctionedChapters: [{ title: 'Filling the Chamber', text: chapter }],
        drafts: [],
      },
    });
    const sizes: number[] = [];
    let call = 0;
    const mockComplete = vi.fn(async (req: { messages: Array<{ content: string }> }) => {
      call += 1;
      const msg = req.messages[0]?.content ?? '';
      sizes.push(msg.length);
      const reply = {
        text: JSON.stringify({
          continuityBible: { paletteTokens: ['warm-ivory'], eraSetting: 'modern', scaleRules: [], recurringEntities: [] },
          beats: [
            {
              clauseText: `Beat from call ${call}.`,
              spokenAnchor: `Beat from call ${call}`,
              estimatedDurationSec: 4,
              pacingIntent: 'standard',
              visualStrategy: 'ai-still',
              cameraIntent: 'push-in',
              transitionOut: 'cut',
              focalBox: null,
              continuityRefs: [],
              cardSpec: null,
              motionDiagramSpec: null,
              stillPrompt: 'Lock chamber cross-section.',
            },
          ],
        }),
        model: 'claude-sonnet-test',
        usage: { inputTokens: 50, outputTokens: 50 },
        stopReason: call === 1 ? 'length' : 'stop',
        costUsd: '0.005000',
      } as unknown as LLMResponse;
      if (call === 1) throw new LLMCutOffError('cut off at maxOutputTokens', {}, reply);
      return reply;
    });
    const res = await planVisualsForBible({ bible, planCacheDir: false }, mockComplete as unknown as typeof callLLM);
    expect(mockComplete).toHaveBeenCalledTimes(3); // 1 cut-off + 2 halves
    expect(sizes[1]).toBeLessThan(sizes[0]);
    expect(res.visualPlan.beats.map((b) => b.beatId)).toEqual(['0:0', '0:1']);
    // The cut-off call is still recorded for the spend ledger.
    expect(res.calls).toHaveLength(3);
  });
});

