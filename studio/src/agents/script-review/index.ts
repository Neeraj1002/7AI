import type { ResolvedDirection } from '../../channel-profile/resolve';
import { callLLM, CallLedger, extractJsonText, type LLMResponse, type RetryGuard } from '../../llm';
import { renderEvidenceBlock, validateEvidenceArguments, type EvidencePacket, type FactPolicy } from '../../content-evidence/packet';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import { buildReviewSystemPrompt } from '../../prompts/system-prompts';
import { renderScriptContext, type ScriptContext } from '../../content-evidence/script-context';
import { ReviewReplySchema, reviewResultFromReply, type ReviewResult } from './review-result';
export { ScriptReviewOutputSchema, type ScriptReviewOutput } from './legacy-output';
export { SHORT_REVIEW_SYSTEM_PROMPT as SYSTEM_PROMPT, LONG_REVIEW_SYSTEM_PROMPT as LONG_FORM_SYSTEM_PROMPT, buildReviewSystemPrompt } from '../../prompts/system-prompts';
export { ReviewReplySchema as ScriptReviewWireSchema } from './review-result';
// Historical analytics only; these constants no longer control production routing.
export const SCRIPT_REVIEW_AUTO_REJECT_THRESHOLD = 7;
export const MAX_SCRIPT_REVIEW_AUTO_RETRY_ATTEMPTS = 0;
export type ReviewScriptParams = {
  generationAttemptId?: string;
  direction?: ResolvedDirection;
  retryGuard?: RetryGuard;
  scriptText: string;
  captions: string;
  nicheDescription: string;
  styleGuide?: string | null;
  briefText?: string;
  factPolicy?: FactPolicy;
  targetSeconds?: number;
  bannedOpeners?: string[];
  bannedEndings?: string[];
  videoKind?: 'short' | 'long';
  chapterTitles?: string[];
  lengthOutOfRange?: boolean;
  evidence?: EvidencePacket;
  scriptContext?: ScriptContext;
  deterministicHints?: string[];
};
export type ScriptReviewResult = { output: ReviewResult; llm: LLMResponse; calls: LLMResponse[] };

export function buildUserMessage(params: ReviewScriptParams): string {
  const packet = params.evidence && validateEvidenceArguments(params.evidence, params);
  if (params.videoKind === 'long' && packet && packet.factPolicy !== 'brief-only') throw new NonTransientStageError('Long-form evidence must use the effective brief-only policy');
  const lines = [renderScriptContext(params.scriptContext ?? {
    version: 1, direction: params.direction, styleGuide: params.styleGuide ?? null,
    requirements: [], chosenAngle: null, permittedInvention: null, audienceGuidance: null,
    factPolicy: params.videoKind === 'long' ? 'brief-only' : (packet?.factPolicy ?? params.factPolicy ?? 'brief-plus-common'),
  }), `Script:\n${params.scriptText}`, `Captions:\n${params.captions}`];
  if (packet) lines.push(renderEvidenceBlock(packet));
  else if (params.briefText) lines.push(`Original brief:\n${params.briefText}`);
  if (params.chapterTitles?.length) lines.push(`Chapters, in order: ${params.chapterTitles.map((title, i) => `${i + 1}. ${title}`).join('; ')}`);
  if (params.targetSeconds) lines.push(`Target narration length: approximately ${params.targetSeconds} seconds.${params.videoKind !== 'long' ? ' (never more than 60)' : ''}`);
  if (params.bannedOpeners?.length) lines.push(`Explicit banned openings: ${params.bannedOpeners.join('; ')}`);
  if (params.bannedEndings?.length) lines.push(`Explicit banned endings: ${params.bannedEndings.join('; ')}`);
  if (params.deterministicHints?.length) {
    lines.push(
      `<deterministic-check-hints>\n${params.deterministicHints.map((h) => `- ${h}`).join('\n')}\n</deterministic-check-hints>\nConfirm each candidate hint against the brief/evidence above; report it only if genuinely unsupported or inconsistent.`,
    );
  }
  return lines.join('\n\n');
}

/** Exactly one provider request. No repair, confirmation, fallback or writer call. */
export async function reviewScript(params: ReviewScriptParams, complete: typeof callLLM = callLLM): Promise<ScriptReviewResult> {
  const user = buildUserMessage(params);
  const llm = await complete({ purpose: 'script-review', system: buildReviewSystemPrompt(params),
    messages: [{ role: 'user', content: user }], outputSchema: ReviewReplySchema,
    ledger: new CallLedger({ maxExtraCalls: 0 }),
  });
  let reply: unknown;
  try { reply = JSON.parse(extractJsonText(llm.text)); } catch { reply = undefined; }
  const output = reviewResultFromReply(params.generationAttemptId ?? 'standalone', params.scriptText, reply,
    !['length', 'max_tokens', 'content-filter', 'unknown'].includes(llm.stopReason));
  return { output, llm, calls: [llm] };
}
