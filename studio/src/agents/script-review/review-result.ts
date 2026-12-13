import { createHash } from 'node:crypto';
import { z } from 'zod';
import { findNormalizedLine } from '../../story-tests/script-check';

// This contract is independent of the legacy scored review. A caller must bind
// the result to the generation attempt whose text was sent to the reviewer.
const text = z.string().trim().min(1);
export const ReviewFindingSchema = z.object({
  severity: z.enum(['attention', 'optional']),
  title: text,
  explanation: text,
  quote: text.optional(),
  location: text.optional(),
  briefDetail: text.optional(),
  suggestedEdit: text.optional(),
}).strict();

const PromiseAssessmentSchema = z.object({
  status: z.enum(['fulfilled', 'abandoned', 'open', 'not_identifiable']),
  promisedOutcome: text.nullable(),
  explanation: text,
  openingQuote: text.optional(),
  deliveredAt: text.optional(),
}).strict();
export const ReviewReplySchema = z.object({ findings: z.array(ReviewFindingSchema), promise: PromiseAssessmentSchema.optional() }).strict()
  .refine(reply => reply.promise?.status !== 'abandoned' || reply.findings.some(f => f.severity === 'attention'),
    'An abandoned central promise needs a material finding');
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;

const identity = {
  version: z.literal(1),
  generationAttemptId: text,
  scriptHash: z.string().regex(/^[a-f0-9]{64}$/),
  promise: PromiseAssessmentSchema.optional(),
};
export const ReviewResultSchema = z.discriminatedUnion('outcome', [
  z.object({ ...identity, outcome: z.literal('ready'), findings: z.array(ReviewFindingSchema).refine(
    findings => findings.every(finding => finding.severity === 'optional'),
  ) }).strict().refine(result => result.promise?.status !== 'abandoned'),
  z.object({ ...identity, outcome: z.literal('needs_attention'), findings: z.array(ReviewFindingSchema).refine(
    findings => findings.some(finding => finding.severity === 'attention'),
  ) }).strict(),
  z.object({ ...identity, outcome: z.literal('unavailable'), findings: z.array(ReviewFindingSchema).length(0) }).strict(),
]);
export type ReviewResult = z.infer<typeof ReviewResultSchema>;

export function readReviewResult(value: unknown): ReviewResult | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const parsed = ReviewResultSchema.safeParse({ version: v.version, generationAttemptId: v.generationAttemptId,
    scriptHash: v.scriptHash, outcome: v.outcome, findings: v.findings, ...(v.promise !== undefined && { promise: v.promise }) });
  return parsed.success ? parsed.data : null;
}

export function scriptReviewIdentity(generationAttemptId: string, scriptText: string) {
  return {
    version: 1 as const,
    generationAttemptId: text.parse(generationAttemptId),
    scriptHash: createHash('sha256').update(scriptText, 'utf8').digest('hex'),
  };
}

/** A malformed or incomplete response is unavailable, never an empty clean review. */
export function reviewResultFromReply(
  generationAttemptId: string,
  scriptText: string,
  reply: unknown,
  complete: boolean,
): ReviewResult {
  const base = scriptReviewIdentity(generationAttemptId, scriptText);
  const parsed = ReviewReplySchema.safeParse(reply);
  if (!complete || !parsed.success) return { ...base, outcome: 'unavailable', findings: [] };

  // Normalize whitespace/punctuation matching; if a paraphrased quote still does not match,
  // drop only the ungrounded quote string and fall back to chapter-level location instead of
  // collapsing the entire review to 'unavailable'.
  const findings = parsed.data.findings.map((finding) => {
    if (!finding.quote || findNormalizedLine(scriptText, finding.quote) >= 0) {
      return finding;
    }
    const rest = { ...finding };
    delete rest.quote;
    return {
      ...rest,
      location: rest.location ?? 'chapter-level',
    };
  });

  let promise = parsed.data.promise;
  if (promise?.openingQuote && findNormalizedLine(scriptText, promise.openingQuote) < 0) {
    const restPromise = { ...promise };
    delete restPromise.openingQuote;
    promise = restPromise;
  }

  return ReviewResultSchema.parse({
    ...base,
    outcome: findings.some(finding => finding.severity === 'attention') ? 'needs_attention' : 'ready',
    findings,
    ...(promise && { promise }),
  });
}
