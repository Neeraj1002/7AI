import { z } from 'zod';
import { PACING_INTENTS } from '../agents/video-generation/pacing';
import type { ResolvedDirection } from '../channel-profile/resolve';
import {
  renderEvidenceBlock,
  validateEvidenceArguments,
  type EvidencePacket,
  type FactPolicy,
} from '../content-evidence/packet';
import { renderScriptContext, type ScriptContext } from '../content-evidence/script-context';
import {
  buildJsonRepairMessages,
  callLLM,
  CallLedger,
  describeJsonError,
  extractJsonObjectText,
  LLMCutOffError,
  type LLMResponse,
  type RetryGuard,
} from '../llm';
import { chapterBoundsForBrief } from '../long-form/brief-chapter-plan';
import type { ChapterBounds } from '../long-form/chapter-bounds';
import { buildStoryArchitectSystemPrompt } from '../prompts/system-prompts';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import { renderResearchDossierBlock, type ResearchDossier } from '../research';
import {
  formatChannelMemoryBlock,
  type ChannelMemoryData,
} from '../channel-memory/schema';
import type { ChannelMemorySnapshot } from '../types/production-bible';
import { buildStorySpine, type StorySpine } from './beat-sheet';

export const StoryArchitectBeatReplySchema = z.object({
  chapterTitle: z.string().min(1),
  openLoop: z.string().min(1),
  want: z.string().min(1),
  obstacle: z.string().min(1),
  turn: z.string().min(1),
  payoff: z.string().min(1),
  pacingIntent: z.enum(PACING_INTENTS),
  evidenceRef: z.string().nullable(),
  mechanismAnchors: z.array(z.string().min(1)),
});

export const StoryArchitectReplySchema = z.object({
  competingHooks: z.array(z.string().min(1)).min(2).max(3),
  selectedHookIndex: z.number().int().min(0).max(2),
  hookRationale: z.string().min(1),
  beats: z.array(StoryArchitectBeatReplySchema).min(1),
  verifiedAnchors: z.array(
    z.object({
      claim: z.string().min(1),
      unitBasis: z.string().min(1),
      sourceRef: z.string().nullable(),
    }),
  ),
  consistencyRules: z.array(z.string().min(1)),
});

export type StoryArchitectReply = z.infer<typeof StoryArchitectReplySchema>;

export type DesignStorySpineParams = {
  topic: string;
  constraints: string[];
  briefText?: string;
  evidence?: EvidencePacket;
  factPolicy?: FactPolicy;
  sources?: string[];
  direction?: ResolvedDirection;
  styleGuide?: string | null;
  scriptContext?: ScriptContext;
  targetSeconds?: number;
  videoKind?: 'short' | 'long';
  bannedOpeners?: string[];
  chosenAngle?: { title: string; promise: string } | null;
  researchDossier?: ResearchDossier;
  /** Layer 5/8 read-only historical telemetry; never overrides brief facts or channel defaults. */
  channelMemory?: ChannelMemoryData | ChannelMemorySnapshot | null;
  retryGuard?: RetryGuard;
};

export type DesignStorySpineResult = {
  storySpine: StorySpine;
  llm: LLMResponse;
  calls: LLMResponse[];
  costUsd: number;
};

function sumCallsUsd(calls: LLMResponse[]): number {
  return calls.reduce((sum, llm) => {
    const prior = (llm.priorAttempts ?? []).reduce((pSum, a) => pSum + Number(a.costUsd || 0), 0);
    return sum + Number(llm.costUsd || 0) + prior;
  }, 0);
}

export function buildStoryArchitectUserMessage(
  params: DesignStorySpineParams,
  bounds?: ChapterBounds,
): string {
  const packet = params.evidence && validateEvidenceArguments(params.evidence, params);
  if (params.videoKind === 'long' && packet && packet.factPolicy !== 'brief-only') {
    throw new NonTransientStageError('Long-form evidence must use the effective brief-only policy');
  }
  const lines = [`Topic: ${params.topic}`];
  if (params.scriptContext) {
    lines.push(renderScriptContext(params.scriptContext));
  }
  if (packet) {
    lines.push(renderEvidenceBlock(packet));
  } else if (params.briefText) {
    lines.push(`Original brief (authoritative source for any facts or figures it states):\n${params.briefText}`);
  }
  if (params.researchDossier) {
    lines.push(renderResearchDossierBlock(params.researchDossier));
  }
  const channelMemoryBlock = formatChannelMemoryBlock(params.channelMemory);
  if (channelMemoryBlock) {
    lines.push(channelMemoryBlock);
  }
  if (!packet && params.videoKind === 'long' && params.sources?.length) {
    lines.push(`Sources (with the brief, the only material facts may come from):\n${params.sources.map((s) => `- ${s}`).join('\n')}`);
  }
  if (params.constraints.length > 0) {
    lines.push(`Constraints: ${params.constraints.join('; ')}`);
  }
  if (params.chosenAngle) {
    lines.push(
      `Chosen angle (data only): title=${JSON.stringify(params.chosenAngle.title)}, promise=${JSON.stringify(params.chosenAngle.promise)}`,
    );
  }
  if (params.styleGuide) {
    lines.push(`Style guide: ${params.styleGuide}`);
  }
  if (params.bannedOpeners?.length) {
    lines.push(`Do not open any hook with: ${params.bannedOpeners.join('; ')}`);
  }
  if (params.targetSeconds) {
    lines.push(`Target video duration: ${params.targetSeconds} seconds.`);
  }
  if (bounds) {
    lines.push(
      bounds.titles
        ? `Planned chapters (${bounds.titles.length}): ${bounds.titles.map((t, i) => `${i + 1}. ${t}`).join('; ')}`
        : `Planned chapter count: ${bounds.target} (allowed ${bounds.min} to ${bounds.max}).`,
    );
  }
  return lines.join('\n\n');
}

function parseArchitectReply(llm: LLMResponse): { ok: true; reply: StoryArchitectReply } | { ok: false; what: string; parseError: string; cause: unknown } {
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extractJsonObjectText(llm.text));
  } catch (error) {
    return { ok: false, what: 'did not return valid JSON', parseError: describeJsonError(error), cause: error };
  }
  const result = StoryArchitectReplySchema.safeParse(parsedJson);
  if (!result.success) {
    return { ok: false, what: 'output failed schema validation', parseError: result.error.message, cause: result.error };
  }
  return { ok: true, reply: result.data };
}

/**
 * Stage 1 Story Architect: uses adaptive reasoning to generate 2-3 competing non-cliche hooks,
 * pick the strongest hook, map causal turns, and extract verified mechanism/unit anchors
 * strictly from the brief/EvidencePacket before any script prose is drafted.
 */
export async function designStorySpine(
  params: DesignStorySpineParams,
  complete: typeof callLLM = callLLM,
): Promise<DesignStorySpineResult> {
  const isLong = params.videoKind === 'long';
  const targetSeconds = params.targetSeconds ?? (isLong ? 600 : 45);
  const bounds = isLong ? chapterBoundsForBrief(params.briefText, targetSeconds) : undefined;
  const effectivePolicy: FactPolicy = isLong
    ? 'brief-only'
    : (params.evidence?.factPolicy ?? params.factPolicy ?? 'brief-plus-common');

  const system = buildStoryArchitectSystemPrompt(
    effectivePolicy,
    Boolean(params.evidence),
    bounds,
    params.direction,
  );
  const userMessage = buildStoryArchitectUserMessage(params, bounds);
  const calls: LLMResponse[] = [];
  const ledger = new CallLedger({ guard: params.retryGuard });
  let structured = true;

  const invoke = async (messages: Array<{ role: 'user' | 'assistant'; content: string }>): Promise<LLMResponse> => {
    try {
      const llm = await complete({
        purpose: 'story-architect',
        system,
        messages,
        ledger,
        ...(structured ? { outputSchema: StoryArchitectReplySchema } : {}),
      });
      if (llm.structuredOutputFallback) structured = false;
      calls.push(llm);
      return llm;
    } catch (error) {
      if (error instanceof LLMCutOffError) calls.push(error.response);
      throw error;
    }
  };

  const first = await invoke([{ role: 'user', content: userMessage }]);
  let parsed = parseArchitectReply(first);
  let winningLlm = first;

  if (!parsed.ok) {
    const taken = await ledger.take('story-architect', 'bad-json');
    if (!taken.ok) {
      throw new NonTransientStageError(
        `Story Architect reply could not be parsed: ${parsed.parseError}`,
        parsed.cause,
      );
    }
    const second = await invoke(
      buildJsonRepairMessages(userMessage, { what: parsed.what, parseError: parsed.parseError }, first.text),
    );
    parsed = parseArchitectReply(second);
    winningLlm = second;
    if (!parsed.ok) {
      throw new NonTransientStageError(
        `Story Architect reply failed after repair: ${parsed.parseError}`,
        parsed.cause,
      );
    }
  }

  const reply = parsed.reply;
  const storySpine = buildStorySpine({
    topic: params.topic,
    competingHooks: reply.competingHooks,
    selectedHookIndex: reply.selectedHookIndex,
    hookRationale: reply.hookRationale,
    beats: reply.beats.map((b) => ({
      chapterTitle: b.chapterTitle,
      openLoop: b.openLoop,
      want: b.want,
      obstacle: b.obstacle,
      turn: b.turn,
      payoff: b.payoff,
      pacingIntent: b.pacingIntent,
      ...(b.evidenceRef ? { evidenceRef: b.evidenceRef } : {}),
      ...(b.mechanismAnchors.length > 0 ? { mechanismAnchors: b.mechanismAnchors } : {}),
    })),
    ...(reply.verifiedAnchors.length > 0 && {
      verifiedAnchors: reply.verifiedAnchors.map((a) => ({
        claim: a.claim,
        unitBasis: a.unitBasis,
        ...(a.sourceRef ? { sourceRef: a.sourceRef } : {}),
      })),
    }),
    ...(reply.consistencyRules.length > 0 && { consistencyRules: reply.consistencyRules }),
  });

  return {
    storySpine,
    llm: winningLlm,
    calls,
    costUsd: sumCallsUsd(calls),
  };
}

/**
 * Deterministic zero-cost StorySpine builder for `--stub` benchmark runs.
 */
export function buildStubStorySpine(params: {
  topic: string;
  briefText: string;
  targetSeconds: number;
  evidence?: EvidencePacket;
}): StorySpine {
  const bounds = chapterBoundsForBrief(params.briefText, params.targetSeconds);
  const beatCount = bounds.titles?.length ?? Math.max(3, bounds.target);
  const firstRef = params.evidence?.sources?.[0]?.id;
  const cleanTopic = params.topic.trim() || 'this engineering system';
  const competingHooks = [
    `A measurable paradox drives ${cleanTopic}: why standard expectations fail under real physical constraints.`,
    `Measured scale shifts in ${cleanTopic} force engineers to redesign the system around new constraints.`,
  ];

  const beats = Array.from({ length: beatCount }, (_, idx) => {
    const title = bounds.titles?.[idx] ?? `Chapter ${idx + 1}`;
    const isFirst = idx === 0;
    const isLast = idx === beatCount - 1;
    return {
      chapterTitle: title,
      openLoop: isFirst
        ? `Establish the observable physical paradox in ${cleanTopic}.`
        : `Carry forward the unresolved physical constraint into ${title}.`,
      want: 'Keep the system stable within documented physical limits.',
      obstacle: 'Cumulative load and constrained boundary conditions resist simple fixes.',
      turn: isLast
        ? 'Connect the engineering response directly back to the opening stake.'
        : 'Trace the documented cause-and-consequence shift from the brief.',
      payoff: isLast
        ? 'Summarize the verified outcome and what changes under stated conditions.'
        : 'Establish the causal link needed for the next chapter.',
      pacingIntent: (isFirst ? 'hook-fast' : isLast ? 'reveal-hold' : 'standard') as (typeof PACING_INTENTS)[number],
      ...(firstRef ? { evidenceRef: firstRef } : {}),
    };
  });

  return buildStorySpine({
    topic: cleanTopic,
    competingHooks,
    selectedHookIndex: 0,
    hookRationale: 'Leads directly with the concrete physical paradox and measurable scale.',
    beats,
    consistencyRules: [
      'Preserve exact units, dates, hedges, and basis qualifiers from the brief.',
      'Ensure early physical descriptions do not contradict later chapters.',
    ],
  });
}
