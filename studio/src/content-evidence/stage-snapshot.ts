import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';
import type { FetchedSourceResult } from './fetcher';
import { assertEvidenceRef, buildAuthorizedEvidencePacket, buildEvidencePacket, validateEvidenceArguments, validateEvidencePacket,
  type EvidencePacket, type FactPolicy } from './packet';

export type EvidenceSelection = {
  evidence?: EvidencePacket;
  briefText?: string;
  factPolicy?: FactPolicy;
  sources?: string[];
  provenance: 'packet-v1' | 'legacy-generation-input' | 'legacy-input-incomplete';
};
const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const policy = (value: unknown): FactPolicy | undefined =>
  value === 'brief-only' || value === 'brief-plus-common' ? value : undefined;
const citations = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every(v => typeof v === 'string') ? value : undefined;

export type ChosenAngleSnapshot = { id: string; title: string; promise: string };

/** Read the choice belonging to a draft. Only pre-snapshot drafts may use a
 * pinned intake choice as a compatibility fallback. An explicit null means no
 * angle was selected for that draft, even if intake changes later. */
export function reviewAngleSnapshot(generationInput: unknown, pinnedLegacyAngle: ChosenAngleSnapshot | null): ChosenAngleSnapshot | null {
  const input = object(generationInput);
  if (!input || !Object.hasOwn(input, 'chosenAngle')) return pinnedLegacyAngle;
  if (input.chosenAngle === null) return null;
  const angle = object(input.chosenAngle);
  if (!angle || typeof angle.id !== 'string' || typeof angle.title !== 'string' || typeof angle.promise !== 'string') {
    throw new NonTransientStageError('Stored generation angle is invalid');
  }
  return { id: angle.id, title: angle.title, promise: angle.promise };
}

export function generationEvidenceSnapshot(params: {
  previousInput?: unknown;
  previousOutput?: unknown;
  briefText: string;
  factPolicy: FactPolicy;
  sources?: string[];
  fetchedSources?: FetchedSourceResult[];
  videoKind?: 'short' | 'long';
}): EvidenceSelection {
  const previous = object(params.previousInput);
  if (previous) {
    if (previous.evidence !== undefined) {
      const evidence = validateEvidencePacket(previous.evidence);
      if ((previous.factPolicy !== undefined && !policy(previous.factPolicy))
        || (previous.sources !== undefined && !citations(previous.sources))) {
        throw new NonTransientStageError('Stored legacy evidence inputs have invalid types');
      }
      validateEvidenceArguments(evidence, { briefText: typeof previous.briefText === 'string' ? previous.briefText : undefined,
        factPolicy: policy(previous.factPolicy), sources: citations(previous.sources) });
      const output = object(params.previousOutput);
      if (output?.evidenceRef !== undefined) assertEvidenceRef(evidence, output.evidenceRef);
      return { evidence, briefText: evidence.briefText, factPolicy: evidence.factPolicy,
        sources: evidence.sources.map(s => s.citation), provenance: 'packet-v1' };
    }
    // A pre-v1 attempt cannot gain fictitious provenance on a retry. Use only
    // what that generation attempt actually stored, never today's channel defaults.
    const briefText = typeof previous.briefText === 'string' ? previous.briefText : undefined;
    const factPolicy = policy(previous.factPolicy);
    const sources = citations(previous.sources);
    return { briefText, factPolicy, sources,
      provenance: briefText && factPolicy && sources
        ? 'legacy-generation-input' : 'legacy-input-incomplete' };
  }
  const effectivePolicy = params.videoKind === 'long' ? 'brief-only' : params.factPolicy;
  const evidence = params.fetchedSources?.length
    ? buildAuthorizedEvidencePacket({
        briefText: params.briefText,
        factPolicy: effectivePolicy,
        fetchedSources: params.fetchedSources,
      })
    : buildEvidencePacket({
        briefText: params.briefText,
        factPolicy: effectivePolicy,
        sources: params.sources,
      });
  return { evidence, briefText: evidence.briefText, factPolicy: evidence.factPolicy,
    sources: evidence.sources.map(s => s.citation), provenance: 'packet-v1' };
}

export function reviewEvidenceSnapshot(generationInput: unknown, generationOutput: unknown): EvidenceSelection {
  const input = object(generationInput);
  const output = object(generationOutput);
  if (!input) {
    if (output?.evidenceRef !== undefined) throw new NonTransientStageError('Generation has an evidence reference but no stored packet');
    return { provenance: 'legacy-input-incomplete' };
  }
  if (input.evidence !== undefined) {
    const evidence = validateEvidencePacket(input.evidence);
    if ((input.factPolicy !== undefined && !policy(input.factPolicy))
      || (input.sources !== undefined && !citations(input.sources))) {
      throw new NonTransientStageError('Stored legacy evidence inputs have invalid types');
    }
    validateEvidenceArguments(evidence, { briefText: typeof input.briefText === 'string' ? input.briefText : undefined,
      factPolicy: policy(input.factPolicy), sources: citations(input.sources) });
    if (output?.evidenceRef !== undefined) assertEvidenceRef(evidence, output.evidenceRef);
    return { evidence, briefText: evidence.briefText, factPolicy: evidence.factPolicy,
      sources: evidence.sources.map(s => s.citation), provenance: 'packet-v1' };
  }
  if (output?.evidenceRef !== undefined) throw new NonTransientStageError('Generation has an evidence reference but no stored packet');
  const briefText = typeof input.briefText === 'string' ? input.briefText : undefined;
  const factPolicy = policy(input.factPolicy);
  const sources = citations(input.sources);
  return { briefText, factPolicy, sources,
    provenance: briefText && factPolicy && sources
      ? 'legacy-generation-input' : 'legacy-input-incomplete' };
}
