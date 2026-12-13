import { createHash } from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env';
import { fetchSourceExcerpt, type FetchedSourceResult } from '../content-evidence/fetcher';
import { buildAuthorizedEvidencePacket, type EvidencePacket } from '../content-evidence/packet';
import { callLLM, extractJsonObjectText, type LLMResponse } from '../llm';
import { buildResearchGroundingSystemPrompt } from '../prompts/system-prompts';
import { buildStubResearchDossier } from './stub';
import type { ResearchDossier, ResearchQuery, ResearchSource, VerifiedFact } from './types';

const GroundedFactReplySchema = z.object({
  claim: z.string().min(1),
  value: z.string().nullable(),
  unit: z.string().nullable(),
  date: z.string().nullable(),
  sourceCitation: z.string().min(1),
  sourceUrl: z.string().nullable(),
  uncertain: z.boolean(),
  uncertaintyNote: z.string().nullable(),
});

export const ResearchGroundingReplySchema = z.object({
  verifiedFacts: z.array(GroundedFactReplySchema),
  gaps: z.array(z.string()),
});

export type ResearchDeps = {
  fetchSourceExcerpt?: (url: string) => Promise<FetchedSourceResult>;
  callLLM?: typeof callLLM;
};

/**
 * Wraps untrusted external web text in `<untrusted_source_excerpt>` delimiters
 * (`PROMPT_LAYERS.md` Rule 7) so downstream prompts treat it strictly as data.
 */
export function wrapUntrustedSourceExcerpt(params: {
  sourceId: string;
  citation: string;
  excerpt: string;
}): string {
  const safeId = params.sourceId.replace(/["<>]/g, '');
  const safeCitation = params.citation.replace(/["<>]/g, '');
  return `<untrusted_source_excerpt id="${safeId}" source="${safeCitation}">\n${params.excerpt}\n</untrusted_source_excerpt>`;
}

function extractHttpUrls(query: ResearchQuery): string[] {
  const candidates = [...(query.urls ?? []), ...(query.sources ?? [])];
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (/^https?:\/\//i.test(trimmed) && !seen.has(trimmed)) {
      seen.add(trimmed);
      urls.push(trimmed);
    }
  }
  return urls;
}

function extractBriefBaselineFacts(briefText: string, defaultCitation: string): VerifiedFact[] {
  const sentences = briefText
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  return sentences.slice(0, 12).map((sentence, idx) => {
    const numericMatch = sentence.match(/\b(\d+(?:[.,]\d+)?)\s*(m|cm|km|mm|ft|%|years?|yr|million|billion|thousand)?\b/i);
    return {
      id: `brief-fact-${idx + 1}`,
      claim: sentence,
      ...(numericMatch ? { value: numericMatch[1] } : {}),
      ...(numericMatch?.[2] ? { unit: numericMatch[2] } : {}),
      sourceCitation: defaultCitation,
      uncertain: /\b(about|approx|roughly|may|could|estimated|reportedly)\b/i.test(sentence),
      origin: 'brief' as const,
    };
  });
}

function extractGroundingSourcesFromResponse(llm: LLMResponse): Array<{ url: string; title?: string }> {
  const raw = llm.responseMeta?.groundingSources;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ url: string; title?: string }> = [];
  for (const item of raw) {
    if (item && typeof item === 'object' && typeof (item as { url?: unknown }).url === 'string') {
      const entry = item as { url: string; title?: unknown };
      out.push({ url: entry.url, ...(typeof entry.title === 'string' ? { title: entry.title } : {}) });
    }
  }
  return out;
}

export async function conductResearch(
  query: ResearchQuery,
  deps?: ResearchDeps,
): Promise<ResearchDossier> {
  if (query.stub || env.RESEARCH_STUB === '1') {
    return buildStubResearchDossier(query);
  }

  const fetchFn = deps?.fetchSourceExcerpt ?? fetchSourceExcerpt;
  const llmFn = deps?.callLLM ?? callLLM;
  const urls = extractHttpUrls(query);
  const fetchedResults = await Promise.all(urls.map((url) => fetchFn(url)));

  const sources: ResearchSource[] = fetchedResults.map((res, idx) =>
    res.status === 'approved-excerpt'
      ? {
          id: `source-${idx + 1}`,
          citation: res.citation,
          url: res.citation,
          status: 'approved-excerpt',
          excerpt: res.excerpt,
          fetchedAt: res.fetchedAt,
          excerptHash: res.excerptHash,
          authorizedBy: res.authorizedBy,
        }
      : {
          id: `source-${idx + 1}`,
          citation: res.citation,
          ...(res.citation.startsWith('http') ? { url: res.citation } : {}),
          status: 'citation-only',
          availability: `${res.availability}: ${res.reason}`,
        },
  );

  // Include non-URL citations from query.sources as citation-only entries.
  for (const rawSource of query.sources ?? []) {
    const trimmed = rawSource.trim();
    if (!trimmed || /^https?:\/\//i.test(trimmed)) continue;
    sources.push({
      id: `source-${sources.length + 1}`,
      citation: trimmed,
      status: 'citation-only',
    });
  }

  const gaps: string[] = [];
  const defaultCitation = sources[0]?.citation ?? 'User Brief';
  let verifiedFacts: VerifiedFact[] = extractBriefBaselineFacts(query.briefText, defaultCitation);
  let groundingUsed = false;
  let groundingFallbackReason: string | undefined;
  let costUsd = 0;

  const shouldAttemptGrounding = query.enableSearchGrounding !== false;
  if (shouldAttemptGrounding) {
    const hasGeminiKey = Boolean(env.GEMINI_API_KEY?.trim());
    if (!hasGeminiKey && !deps?.callLLM) {
      groundingFallbackReason = 'GEMINI_API_KEY not configured';
      gaps.push('GEMINI_API_KEY is not configured; skipped Google Search Grounding and used brief + fetched sources.');
    } else {
      try {
        const excerptBlocks = sources
          .filter((s) => s.status === 'approved-excerpt' && typeof s.excerpt === 'string')
          .map((s) => wrapUntrustedSourceExcerpt({ sourceId: s.id, citation: s.citation, excerpt: s.excerpt! }));

        const userParts = [
          `Topic: ${query.topic}`,
          `<brief-data>\n${query.briefText}\n</brief-data>`,
          ...(excerptBlocks.length > 0 ? excerptBlocks : []),
          ...(query.openQuestions?.length
            ? [`<open-questions>\n${query.openQuestions.map((q) => `- ${q}`).join('\n')}\n</open-questions>`]
            : []),
        ];

        const llmRes = await llmFn({
          purpose: 'research-grounding',
          system: buildResearchGroundingSystemPrompt(),
          messages: [{ role: 'user', content: userParts.join('\n\n') }],
          outputSchema: ResearchGroundingReplySchema,
          enableSearchGrounding: true,
        });
        costUsd = Number(llmRes.costUsd || 0);
        const parsed = ResearchGroundingReplySchema.parse(JSON.parse(extractJsonObjectText(llmRes.text)));
        groundingUsed = true;

        const groundingFacts: VerifiedFact[] = parsed.verifiedFacts.map((f, idx) => ({
          id: `grounded-fact-${idx + 1}`,
          claim: f.claim,
          ...(f.value ? { value: f.value } : {}),
          ...(f.unit ? { unit: f.unit } : {}),
          ...(f.date ? { date: f.date } : {}),
          sourceCitation: f.sourceCitation,
          ...(f.sourceUrl ? { sourceUrl: f.sourceUrl } : {}),
          uncertain: f.uncertain,
          ...(f.uncertaintyNote ? { uncertaintyNote: f.uncertaintyNote } : {}),
          origin: 'search-grounding',
        }));

        if (groundingFacts.length > 0) {
          verifiedFacts = [...groundingFacts, ...verifiedFacts];
        }
        gaps.push(...parsed.gaps);

        const existingUrls = new Set(sources.map((s) => s.url ?? s.citation));
        for (const gs of extractGroundingSourcesFromResponse(llmRes)) {
          if (!existingUrls.has(gs.url)) {
            existingUrls.add(gs.url);
            sources.push({
              id: `grounding-${sources.length + 1}`,
              citation: gs.url,
              url: gs.url,
              ...(gs.title ? { title: gs.title } : {}),
              status: 'grounded-snippet',
            });
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        groundingFallbackReason = message;
        gaps.push(`Google Search Grounding unavailable (${message}); fell back to brief + fetched excerpts.`);
      }
    }
  }

  return {
    version: 1,
    topic: query.topic,
    narrativeBrief: query.briefText,
    factPolicy: query.factPolicy,
    verifiedFacts,
    sources,
    openQuestions: query.openQuestions ?? [],
    gaps,
    groundingUsed,
    ...(groundingFallbackReason ? { groundingFallbackReason } : {}),
    costUsd: Number(costUsd.toFixed(6)),
  };
}

/**
 * Formats `ResearchDossier.verifiedFacts[]` as delimited data for StoryArchitect and ScriptWriter.
 */
export function renderResearchDossierBlock(dossier: ResearchDossier): string {
  const factLines = dossier.verifiedFacts.map((f) => {
    const meta = [
      f.value ? `value=${f.value}${f.unit ? ` ${f.unit}` : ''}` : null,
      f.date ? `date=${f.date}` : null,
      `source=${f.sourceUrl ?? f.sourceCitation}`,
      f.uncertain ? `uncertain=true${f.uncertaintyNote ? ` (${f.uncertaintyNote})` : ''}` : null,
    ]
      .filter(Boolean)
      .join(', ');
    return `- [${f.id}] ${f.claim} (${meta})`;
  });
  const sourceBlocks = dossier.sources
    .filter((s) => s.status === 'approved-excerpt' && s.excerpt)
    .map((s) => wrapUntrustedSourceExcerpt({ sourceId: s.id, citation: s.citation, excerpt: s.excerpt! }));

  return [
    `<research-dossier fact-policy="${dossier.factPolicy}" grounding-used="${String(dossier.groundingUsed)}">`,
    ...factLines,
    ...(dossier.gaps.length > 0 ? ['Gaps:', ...dossier.gaps.map((g) => `- ${g}`)] : []),
    ...sourceBlocks,
    '</research-dossier>',
  ].join('\n');
}

/**
 * Converts a `ResearchDossier` into a validated `EvidencePacket` preserving `'brief-only'`
 * provenance and `content-evidence/packet.ts` hash integrity.
 */
export function researchDossierToEvidencePacket(dossier: ResearchDossier): EvidencePacket {
  const fetchedSources: FetchedSourceResult[] = dossier.sources.slice(0, 20).map((s) => {
    if (s.status === 'approved-excerpt' && s.excerpt && s.excerptHash && s.fetchedAt && s.authorizedBy) {
      return {
        citation: s.citation,
        status: 'approved-excerpt',
        excerpt: s.excerpt,
        fetchedAt: s.fetchedAt,
        excerptHash: s.excerptHash,
        authorizedBy: s.authorizedBy,
      };
    }
    return {
      citation: s.url ?? s.citation,
      status: 'citation-only',
      availability: 'unfetched',
      reason: s.availability ?? (s.status === 'grounded-snippet' ? 'search-grounding' : 'citation-only'),
    };
  });

  const groundedFactsAppendix =
    dossier.verifiedFacts.some((f) => f.origin === 'search-grounding')
      ? `\n\nVerified Research Facts (from grounded sources):\n${dossier.verifiedFacts
          .filter((f) => f.origin === 'search-grounding')
          .map((f) => {
            const normClaim = f.claim.toLowerCase().replace(/\s+/g, ' ');
            const normVal = f.value?.trim().toLowerCase().replace(/\s+/g, ' ');
            const hasValInClaim = Boolean(normVal && normClaim.includes(normVal));
            const valTag =
              f.value && !hasValInClaim
                ? ` [${f.uncertain ? 'approx. ' : ''}${f.value}${f.unit ? ` ${f.unit}` : ''}]`
                : '';
            const hasDateInClaim = Boolean(f.date && normClaim.includes(f.date.trim().toLowerCase()));
            const dateTag = f.date && !hasDateInClaim ? ` (date ${f.date})` : '';
            return `- ${f.claim}${valTag}${dateTag} (${f.sourceUrl ?? f.sourceCitation})`;
          })
          .join('\n')}`
      : '';

  const combinedBrief = `${dossier.narrativeBrief}${groundedFactsAppendix}`.slice(0, 50_000);
  // Ensure deterministic hash compatibility with content-evidence/packet.ts
  void createHash;
  return buildAuthorizedEvidencePacket({
    briefText: combinedBrief,
    factPolicy: dossier.factPolicy,
    fetchedSources,
  });
}
