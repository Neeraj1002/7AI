import { z } from 'zod';
import { AUTHORIZED_EXCERPT_PRODUCER } from '../content-evidence/fetcher';
import type { FactPolicy } from '../content-evidence/packet';

export const VerifiedFactSchema = z.object({
  id: z.string().min(1),
  claim: z.string().min(1),
  value: z.string().optional(),
  unit: z.string().optional(),
  date: z.string().optional(),
  sourceCitation: z.string().min(1),
  sourceUrl: z.string().optional(),
  uncertain: z.boolean().default(false),
  uncertaintyNote: z.string().optional(),
  origin: z.enum(['brief', 'fetched-excerpt', 'search-grounding']).default('brief'),
});
export type VerifiedFact = z.infer<typeof VerifiedFactSchema>;

export const ResearchSourceSchema = z.object({
  id: z.string().min(1),
  citation: z.string().min(1),
  url: z.string().optional(),
  title: z.string().optional(),
  status: z.enum(['citation-only', 'approved-excerpt', 'grounded-snippet']),
  excerpt: z.string().optional(),
  fetchedAt: z.string().optional(),
  excerptHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  availability: z.string().optional(),
  authorizedBy: z.literal(AUTHORIZED_EXCERPT_PRODUCER).optional(),
});
export type ResearchSource = z.infer<typeof ResearchSourceSchema>;

export const ResearchDossierSchema = z.object({
  version: z.literal(1),
  topic: z.string().min(1),
  narrativeBrief: z.string().min(1),
  factPolicy: z.enum(['brief-only', 'brief-plus-common']),
  verifiedFacts: z.array(VerifiedFactSchema),
  sources: z.array(ResearchSourceSchema),
  openQuestions: z.array(z.string()).default([]),
  gaps: z.array(z.string()).default([]),
  groundingUsed: z.boolean().default(false),
  groundingFallbackReason: z.string().optional(),
  costUsd: z.number().nonnegative().default(0),
});
export type ResearchDossier = z.infer<typeof ResearchDossierSchema>;

export type ResearchQuery = {
  topic: string;
  briefText: string;
  factPolicy: FactPolicy;
  urls?: string[];
  sources?: string[];
  openQuestions?: string[];
  enableSearchGrounding?: boolean;
  stub?: boolean;
};
