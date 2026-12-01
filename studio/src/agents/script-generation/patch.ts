import { callLLM, type LLMResponse, type RetryGuard } from '../../llm';
import { buildScriptPatchSystemPrompt } from '../../prompts/system-prompts';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import { llmUsageContext } from '../../run-pipeline/stage-failure';

export type PatchFindingInput = {
  title: string;
  explanation: string;
  location?: string;
  quote?: string;
  suggestedEdit?: string;
};

export type PatchScriptParams = {
  script: string;
  findings: PatchFindingInput[];
  isLong: boolean;
  retryGuard?: RetryGuard;
};

export type PatchScriptResult = {
  patchedScript: string;
  llm: LLMResponse | null;
};

const MIN_PATCH_LENGTH_RATIO = 0.4;

function escapeDelimiterTag(text: string, tag: string): string {
  return text.replace(new RegExp(`</${tag}>`, 'gi'), `<\\/${tag}>`);
}

/**
 * Formats the script and selected findings as delimited Stage-Context data blocks
 * (PROMPT_LAYERS.md Rule 7) so neither can be interpreted as prompt instructions.
 */
export function buildScriptPatchUserMessage(script: string, findings: PatchFindingInput[]): string {
  const safeScript = escapeDelimiterTag(script, 'script-data');
  const structuredFindings = findings.map((finding, index) => ({
    index: index + 1,
    title: finding.title,
    ...(finding.location ? { location: finding.location } : {}),
    ...(finding.quote ? { quote: finding.quote } : {}),
    ...(finding.suggestedEdit ? { suggestedEdit: finding.suggestedEdit } : {}),
    explanation: finding.explanation,
  }));
  const safeFindings = escapeDelimiterTag(JSON.stringify(structuredFindings, null, 2), 'findings-data');
  return `<script-data>\n${safeScript}\n</script-data>\n\n<findings-data>\n${safeFindings}\n</findings-data>`;
}

/**
 * Pure Layer-2 LLM wrapper that applies only the supplied review findings to the
 * current script draft while preserving all unrelated lines and chapter structure.
 */
export async function patchScriptFromFindings(params: PatchScriptParams): Promise<PatchScriptResult> {
  const { script, findings, isLong, retryGuard } = params;
  const trimmedInput = script.trim();
  if (!trimmedInput) {
    throw new NonTransientStageError('Cannot patch an empty script.');
  }
  if (findings.length === 0) {
    return { patchedScript: script, llm: null };
  }

  const llm = await callLLM({
    purpose: 'script-patch',
    system: buildScriptPatchSystemPrompt(isLong),
    messages: [{ role: 'user', content: buildScriptPatchUserMessage(script, findings) }],
    retryGuard,
  });

  const patchedScript = llm.text.trim();
  if (!patchedScript || patchedScript.length < trimmedInput.length * MIN_PATCH_LENGTH_RATIO) {
    throw new NonTransientStageError(
      'Script patch returned an empty or truncated script.',
      undefined,
      { ...llmUsageContext(llm), rawReply: llm.text, replyLength: patchedScript.length },
    );
  }
  if (isLong && /^##\s+/m.test(trimmedInput) && !/^##\s+/m.test(patchedScript)) {
    throw new NonTransientStageError(
      'Script patch dropped chapter headings from the long-form script.',
      undefined,
      { ...llmUsageContext(llm), rawReply: llm.text, replyLength: patchedScript.length },
    );
  }

  return { patchedScript, llm };
}
