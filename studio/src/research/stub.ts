import type { ResearchDossier, ResearchQuery, VerifiedFact } from './types';

function extractStubFacts(briefText: string, sourceCitation: string): VerifiedFact[] {
  const sentences = briefText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);

  if (sentences.length === 0) {
    return [
      {
        id: 'fact-1',
        claim: briefText.trim() || 'Primary brief claim.',
        sourceCitation,
        uncertain: false,
        origin: 'brief',
      },
    ];
  }

  return sentences.slice(0, 8).map((sentence, idx) => {
    const numericMatch = sentence.match(/\b(\d+(?:[.,]\d+)?)\s*(m|cm|km|mm|ft|%|years?|yr|million|billion|thousand)?\b/i);
    return {
      id: `fact-${idx + 1}`,
      claim: sentence,
      ...(numericMatch ? { value: numericMatch[1] } : {}),
      ...(numericMatch?.[2] ? { unit: numericMatch[2] } : {}),
      sourceCitation,
      uncertain: /\b(about|approx|roughly|may|could|estimated|reportedly)\b/i.test(sentence),
      origin: 'brief',
    };
  });
}

export function buildStubResearchDossier(query: ResearchQuery): ResearchDossier {
  const sourceCitations = query.sources ?? query.urls ?? [];
  const primaryCitation = sourceCitations[0] ?? 'User Brief';
  return {
    version: 1,
    topic: query.topic,
    narrativeBrief: query.briefText,
    factPolicy: query.factPolicy,
    verifiedFacts: extractStubFacts(query.briefText, primaryCitation),
    sources: sourceCitations.map((citation, i) => ({
      id: `source-${i + 1}`,
      citation,
      ...(citation.startsWith('http') ? { url: citation } : {}),
      status: 'citation-only' as const,
      availability: 'stub',
    })),
    openQuestions: query.openQuestions ?? [],
    gaps: [],
    groundingUsed: false,
    costUsd: 0,
  };
}
