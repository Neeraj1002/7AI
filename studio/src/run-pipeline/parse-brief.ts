import { callLLM, describeJsonError, extractJsonText, resolvePurpose, type LLMResponse, type RetryGuard } from '../llm';
import { IntakeParsedSchema, type IntakeParsed } from '../types';
import { NonTransientStageError } from './retry-with-backoff';
import { llmUsageContext } from './stage-failure';
import { INTAKE_SYSTEM_PROMPT as SYSTEM_PROMPT } from '../prompts/system-prompts';
import { isVisualOnlyDirective, partitionBriefText } from '../intake/brief-sections';

// Intake parsing — BUSINESS_LOGIC.md Section 2. Owned directly by the
// Orchestrator, not a separate agent. A single LLM call: extraction only, no
// niche-matching, no auto-discovery (explicitly out of scope).
//
// Calls through studio/src/llm/ (Week 2 Task 1) rather than a provider SDK
// directly — see docs/decisions/LLM_AND_NOTIFICATION_CAPABILITY_LAYERS.md.
// callLLM already normalizes provider failures to TransientStageError/
// NonTransientStageError at the client.ts boundary, so there's no
// provider-specific error handling left to do here.

export async function parseBrief(briefText: string, retryGuard?: RetryGuard): Promise<{ output: IntakeParsed; llm: LLMResponse }> {
  const partitioned = partitionBriefText(briefText);
  const llm = await callLLM({
    purpose: 'intake-parsing',
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: briefText }],
    retryGuard,
  });
  const raw = llm.text;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extractJsonText(raw));
  } catch (error) {
    throw new NonTransientStageError(
      `Brief too vague/unparseable — model did not return valid JSON (${describeJsonError(error)})`,
      error,
      llmUsageContext(llm),
    );
  }

  if (
    typeof parsedJson === 'object' &&
    parsedJson !== null &&
    'error' in parsedJson &&
    (parsedJson as { error: unknown }).error === 'unparseable'
  ) {
    throw new NonTransientStageError('Brief too vague to extract a topic from', undefined, llmUsageContext(llm));
  }

  const result = IntakeParsedSchema.safeParse(parsedJson);
  if (!result.success) {
    throw new NonTransientStageError(`Intake output failed schema validation: ${result.error.message}`, undefined, llmUsageContext(llm));
  }

  // Merge deterministic visual/narrative separation with LLM freeform extraction.
  const mergedVisuals: string[] = [];
  const seenVisuals = new Set<string>();
  const addVisual = (v: string) => {
    const trimmed = v.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seenVisuals.has(key)) return;
    seenVisuals.add(key);
    mergedVisuals.push(trimmed);
  };
  for (const v of partitioned.visualDirectives) addVisual(v);
  for (const v of result.data.visualDirectives ?? []) addVisual(v);

  const cleanConstraints: string[] = [];
  for (const c of result.data.constraints) {
    if (isVisualOnlyDirective(c)) addVisual(c);
    else cleanConstraints.push(c);
  }

  return {
    output: {
      topic: result.data.topic,
      constraints: cleanConstraints,
      narrativeBrief: partitioned.narrativeBrief,
      ...(mergedVisuals.length > 0 && { visualDirectives: mergedVisuals }),
      exactMandates: partitioned.exactMandates,
    },
    llm,
  };
}

// Fake stand-in for parseBrief with the same contract, used only by
// scripts/dry-run.ts (via INTAKE_STAGE_STUB=1) to exercise the state machine's
// resumability mechanics and error-path plumbing without a live API key.
//
// Deliberately minimal, not a realistic extractor — kept around for fast,
// zero-cost dry runs even now that a real key is configured (see
// scripts/dry-run.ts's INTAKE_STAGE_STUB flag). A brief containing the word
// "unparseable" exercises the needs_attention failure path; everything else
// resolves after an artificial delay long enough to kill-and-resume mid-flight.
//
// Returns the same { output, llm } shape as the real parseBrief (Week 5 Task
// 5) so runIntakeStage's metering code path is identical for stub and real —
// but llm.model is 'stub' and cost/tokens are genuinely 0, not a fabricated
// nonzero estimate, since no real call happened and this stub's whole point
// is a zero-cost dry run.
export async function stubParseBrief(briefText: string, _retryGuard?: RetryGuard): Promise<{ output: IntakeParsed; llm: LLMResponse }> {
  await new Promise((resolve) => setTimeout(resolve, 8000));

  if (briefText.toLowerCase().includes('unparseable')) {
    throw new NonTransientStageError('Brief too vague to extract a topic from (stub)');
  }

  const partitioned = partitionBriefText(briefText);
  const output = IntakeParsedSchema.parse({
    topic: partitioned.narrativeBrief.slice(0, 60).trim() || 'untitled',
    constraints: partitioned.explicitConstraints,
    narrativeBrief: partitioned.narrativeBrief,
    ...(partitioned.visualDirectives.length > 0 && { visualDirectives: partitioned.visualDirectives }),
    exactMandates: partitioned.exactMandates,
  });

  const llm: LLMResponse = {
    provider: 'anthropic',
    model: 'stub',
    text: '',
    stopReason: 'stub',
    usage: { inputTokens: 0, outputTokens: 0 },
    costUsd: '0.000000',
    maxOutputTokens: resolvePurpose('intake-parsing').maxOutputTokens,
  };

  return { output, llm };
}
