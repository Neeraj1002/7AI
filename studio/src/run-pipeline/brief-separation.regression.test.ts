import { describe, expect, it, vi } from 'vitest';

const llmMock = vi.hoisted(() => ({ callLLM: vi.fn() }));
vi.mock('../llm', async (orig) => ({ ...(await orig<typeof import('../llm')>()), callLLM: llmMock.callLLM }));

import { buildEvidencePacket, validateEvidenceArguments } from '../content-evidence/packet';
import { buildUserMessage, constraintsWithAngle } from '../agents/script-generation';
import { lintScriptOutput } from '../agents/script-generation/prose-lint';
import { numericSourceText } from '../agents/script-review/numbers';
import { checkMetadataClaims } from '../agents/publishing/metadata-claims';
import { resolvePlannerVisualCues } from '../agents/video-generation/plan';
import { directionPreset } from '../channel-direction/presets';
import { partitionBriefText, resolveBriefParts } from '../intake/brief-sections';
import { parseBrief } from './parse-brief';

const BRIEF_T1_SHORT_HYBRID = `Topic: Why airlines legally overbook seats using statistical no-show predictions.

Facts:
- 1978 deregulation sparked competitive hub-and-spoke yield management.
- Airlines routinely oversell flights by roughly 5% to 15% based on historical no-show rates.
- In 2017, bumped passenger compensation rules tightened across major carriers.

Constraint: About 120 words. Keep approximate percentages qualified. Do not accuse any living airline executive.

Visuals:
- Use a stat-chart card comparing 100 physical seats vs 112 bookings sold on a typical peak route.
- Use a split-compare card contrasting empty-seat spoilage vs bumped-passenger voucher payouts.`;

const BRIEF_T2_NARRATIVE_WITH_MANDATES = `Topic: How the 1994 Caribbean Cup rule accidentally forced a team to defend its opponents' goal.

Facts:
- Under a temporary tournament rule, a golden goal in extra time counted as 2 goals.
- Barbados needed to win by at least 2 goals on January 27, 1994, to advance ahead of Grenada.
- Trailing by 1 in the final minutes of regulation, Barbados scored an own goal to level the match and reach extra time.

Exact constraints:
The first sentence must be exactly: "In 1994, a soccer match forced both teams to defend the wrong net."
Do not speculate on private locker-room motives.

Pictures:
- Open with a place-date-lower-third card ("Saint Michael, Barbados", "January 27, 1994").
- Follow with a timeline card showing Minute 83 (own goal) -> Minute 87 (confusion) -> Minute 94 (golden goal).
SCENE PROPS: worn chalk tactic board, mud-stained leather soccer ball under floodlights.`;

const BRIEF_T3_LONG_EXPLAINER = `Topic: Why an airline sold an unlimited first-class pass in 1981 and revoked two buyer passes after a 2007 cost audit.

Facts:
- Launched in 1981 at an upfront fee of $250,000, with an optional companion pass for an extra $150,000.
- Auditor review in 2007 found two top passholders each cost the carrier roughly $1 million per year across hundreds of booked seats.
- At least two frequent passholders later had their accounts terminated for alleged speculative bookings and brokered companion seats.
- Do not speculate on private motives of executives or give financial or investment advice.

Structure & Constraints:
Chapter count: 4 chapters, around 1,600 words total. Keep qualified approximations ("roughly", "at least two") intact.

Visuals:
- Ch. 1: Use stat-chart cards comparing the $250,000 upfront pass price against ~$1,000,000+ estimated annual flight burn per top buyer.
- Ch. 2: Use a timeline card tracking 1981 launch -> 1990s corporate price hikes -> 2007 internal revenue-integrity audit -> 2012 litigation settlement.
- Ch. 3: Use a split-compare visual contrasting predictable upfront cash flow in 1981 against uncapped lifetime seat-displacement liability (` + 'Z'.repeat(650) + `).
- Ch. 4: Use a quote-highlight card featuring the 2007 audit termination criteria and final contractual ledger takeaways.`;

describe('Sprint 8 Brief Separation & Script Humanization Regressions (Brief T1/T2/T3)', () => {
  it.each([
    { name: 'Brief T1 (Short Hybrid)', brief: BRIEF_T1_SHORT_HYBRID, videoKind: 'short' as const, forbiddenInWriter: ['stat-chart card', 'split-compare card'] },
    { name: 'Brief T2 (Narrative Documentary + Mandates)', brief: BRIEF_T2_NARRATIVE_WITH_MANDATES, videoKind: 'short' as const, forbiddenInWriter: ['place-date-lower-third', 'timeline card', 'worn chalk tactic board'] },
    { name: 'Brief T3 (Long Financial Explainer)', brief: BRIEF_T3_LONG_EXPLAINER, videoKind: 'long' as const, forbiddenInWriter: ['stat-chart cards', 'timeline card', 'split-compare visual', 'quote-highlight card'] },
  ])('$name isolates visualDirectives through parseBrief -> Writer -> EvidencePacket -> numericSourceText -> Planner', async ({ brief, videoKind, forbiddenInWriter }) => {
    llmMock.callLLM.mockResolvedValueOnce({
      text: JSON.stringify({
        topic: brief.split('\n')[0].replace(/^Topic:\s*/i, ''),
        constraints: ['Editorial tone constraint only', 'Visuals: leaked visual constraint line'],
        visualDirectives: ['Extra LLM visual directive'],
      }),
      provider: 'anthropic',
      model: 'claude-haiku-4-5',
      usage: { inputTokens: 200, outputTokens: 80 },
      stopReason: 'stop',
      costUsd: '0.000500',
    });

    const { output: parsed } = await parseBrief(brief);
    const narrativeBrief = parsed.narrativeBrief ?? '';
    const visualDirectives = parsed.visualDirectives ?? [];

    // 1. Visual directives partitioned cleanly & preserved beyond 800 chars (Brief T3), while leaked visual constraints are moved out of constraints
    expect(visualDirectives.length).toBeGreaterThan(0);
    expect(parsed.constraints).toEqual(['Editorial tone constraint only']);
    for (const token of forbiddenInWriter) {
      expect(narrativeBrief).not.toContain(token);
      expect(parsed.constraints.join('\n')).not.toContain(token);
    }

    // 2. EvidencePacket builds cleanly over narrativeBrief & satisfies SHA-256 verification
    const packet = buildEvidencePacket({
      briefText: narrativeBrief,
      factPolicy: videoKind === 'long' ? 'brief-only' : 'brief-plus-common',
    });
    expect(() =>
      validateEvidenceArguments(packet, {
        briefText: narrativeBrief,
        factPolicy: videoKind === 'long' ? 'brief-only' : 'brief-plus-common',
      }),
    ).not.toThrow();

    // 3. Writer prompt contains ONLY narrativeBrief + constraints, NEVER Visuals:/Pictures:/SCENE PROPS or dummy storySpine boilerplate
    const writerUser = videoKind === 'long'
      ? buildUserMessage({
          topic: parsed.topic,
          constraints: constraintsWithAngle(parsed.constraints, null),
          briefText: narrativeBrief,
          evidence: packet,
          videoKind: 'long',
          targetSeconds: 600,
        })
      : buildUserMessage({
          topic: parsed.topic,
          constraints: constraintsWithAngle(parsed.constraints, null),
          briefText: narrativeBrief,
          evidence: packet,
          targetSeconds: 45,
        });

    for (const token of forbiddenInWriter) {
      expect(writerUser).not.toContain(token);
    }
    expect(writerUser).not.toContain('Unverified assumptions and missing context');
    expect(writerUser).not.toContain('[hook-fast]');

    // 4. numericSourceText also strips visual headings when checking legacy brief strings
    const cleanedNumText = numericSourceText(brief);
    expect(cleanedNumText).not.toContain('112 bookings');

    // 5. Planner receives full untruncated visualDirectives without 800-char clipping
    const plannerCues = resolvePlannerVisualCues({ visualDirectives });
    expect(plannerCues).toBeDefined();
    for (const token of forbiddenInWriter) {
      expect(plannerCues).toContain(token);
    }
    if (videoKind === 'long') {
      expect(plannerCues!.length).toBeGreaterThan(950);
      expect(plannerCues).toContain('final contractual ledger takeaways.');
    }
  });

  it('prevents numbers inside Visuals:/SCENE PROPS: from polluting publishing metadata claim checks', () => {
    const rawBriefWithVisualNumbers = [
      'Topic: 1981 Airline Pass Audit.',
      'Facts: Two buyers cost roughly $1 million yearly.',
      'Visuals:',
      '- Show a 1999 stock-ticker overlay and 42 red bar segments on screen.',
      'SCENE PROPS: 1965 vintage adding machine on a mahogany desk.',
    ].join('\n');

    const { narrativeBrief } = partitionBriefText(rawBriefWithVisualNumbers);
    const cleanedScript = 'In 1981, an airline pass let two frequent buyers generate roughly $1 million in annual seat costs.';

    // Metadata citing a visual-only number ("1999" or "42") is NOT grounded in narrativeBrief -> flagged by SR-1
    const badIssues = checkMetadataClaims({
      briefText: narrativeBrief,
      scriptText: cleanedScript,
      metadata: {
        title: 'The 1999 Airline Pass Secret',
        description: 'How buyers stacked 42 flights.',
        tags: ['airlines'],
      },
    });
    expect(badIssues.length).toBeGreaterThan(0);
    expect(badIssues.some((i) => i.code === 'unsupported_number' && i.figure === '1999')).toBe(true);

    // Clean metadata citing narrative facts with preserved hedge passes cleanly
    const goodIssues = checkMetadataClaims({
      briefText: narrativeBrief,
      scriptText: cleanedScript,
      metadata: {
        title: 'How Two Flyers Cost an Airline Roughly $1 Million Yearly',
        description: 'A look at the 1981 unlimited pass and why it cost roughly $1 million every year.',
        tags: ['airlines'],
      },
    });
    expect(goodIssues).toEqual([]);
  });

  it('falls back seamlessly on legacy pre-Sprint-8 intakeParsed rows lacking narrativeBrief / visualDirectives', () => {
    const resolved = resolveBriefParts({
      briefText: BRIEF_T1_SHORT_HYBRID,
      intakeParsed: { topic: 'Legacy airlines topic', constraints: ['About 120 words.'] },
    });
    expect(resolved.topic).toBe('Legacy airlines topic');
    expect(resolved.narrativeBrief).toContain('1978 deregulation');
    expect(resolved.narrativeBrief).not.toContain('stat-chart card');
    expect(resolved.visualDirectives.join('\n')).toContain('stat-chart card');
    expect(resolved.visualDirectives.join('\n')).toContain('split-compare card');
  });

  it('extracts Brief T2 exact firstSentence mandate and whitelists it in prose-lint while blocking 46ZO1S9H008 regressions', () => {
    const parsedT2 = partitionBriefText(BRIEF_T2_NARRATIVE_WITH_MANDATES);
    expect(parsedT2.exactMandates.firstSentence).toBe('In 1994, a soccer match forced both teams to defend the wrong net.');

    // Verbatim 46ZO1S9H008 leaks must be caught by deterministic prose-lint
    const leaked46ZO = [
      'Start with two figures from one company.',
      'Put those on a simple stat chart before moving forward.',
      'Note that this part is inference from the structure.',
      'Lay the dates on a timeline card across three decades.',
      'A supported change in conditions would alter the result.',
      'Nothing here is investment advice.',
    ].join(' ');

    const lintIssues = lintScriptOutput({ scriptText: leaked46ZO });
    const kinds = lintIssues.map((i) => i.kind);
    expect(kinds).toContain('imperative_opener');
    expect(kinds).toContain('visual_jargon');
    expect(kinds).toContain('meta_disclaimer');
    expect(kinds).toContain('prompt_echo');

    // Creator-mandated first sentence never triggers false positive
    const t2CleanScript = 'In 1994, a soccer match forced both teams to defend the wrong net. Barbados needed a two-goal margin to advance.';
    expect(lintScriptOutput({ scriptText: t2CleanScript }, parsedT2.exactMandates)).toEqual([]);
  });

  it('ships v2 explainer preset free of copyable rubric imperatives', () => {
    const explainer = directionPreset('explainer');
    expect(explainer.version).toBe(2);
    const joined = Object.values(explainer.parts).join('\n');
    expect(joined).not.toContain('If a supported change in conditions would alter the result');
    expect(joined).not.toContain('Say when a proposed cause or design rationale is an inference');
  });
});
