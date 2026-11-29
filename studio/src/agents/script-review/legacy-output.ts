import { z } from 'zod';
// Read-only schema for stored numerical reviews. New reviews never produce these fields.
export const ScriptReviewOutputSchema = z.object({
  score: z.number().min(0).max(10),
  notes: z.string().min(1),
  // Sprint 2 Task 4 (G3) — deliberately separate from the bundled `score`,
  // not folded into it: a script can score fine overall while still opening
  // weak, and the first 1-2 seconds disproportionately determine whether a
  // Short survives the first swipe (MVP_PART3_CONTENT_QUALITY_AND_GROWTH_LOOP.md
  // §2). Same "extend the existing cheap-tier call" principle Week 5 Task
  // 4's C3 (factualConcerns) already established on this same call.
  hookScore: z.number().min(0).max(10),
  hookNotes: z.string().min(1),
  videoGenFit: z.object({
    fitsLengthLimit: z.boolean(),
    pacingRealistic: z.boolean(),
    visualsProducible: z.boolean(),
    flags: z.array(z.string()),
  }),
  // Week 5 Task 4 (C3, KNOWN_ISSUES_AND_BLOCKERS.md) — a plausibility check,
  // NOT a verified fact-check: studio/src/llm/client.ts has no tool use/web
  // search wired in anywhere, so the model can only flag claims that seem
  // wrong, outdated, or unverifiable based on its own training, never
  // actually look anything up. Empty array if nothing seems off. This turns
  // an unreviewed gap into at least a flagged one the founder sees at Gate 1
  // alongside the rest of the review — a real, search-grounded fact-check
  // (a distinct purpose once studio/src/llm/ supports tool use) is deferred,
  // not built here.
  factualConcerns: z.array(z.string()),
  // Sprint 4 Task 2 (R8): same shape as factualConcerns. Defaulted so stage
  // outputs stored before this field existed still parse.
  styleGuideViolations: z.array(z.string()).default([]),
  // Sprint 4 Task 10 (R1): long-form only. One short note per chapter; absent for a Short.
  chapterNotes: z
    .array(z.object({ chapterTitle: z.string(), note: z.string() }))
    .optional(),
});
export type ScriptReviewOutput = z.infer<typeof ScriptReviewOutputSchema>;
