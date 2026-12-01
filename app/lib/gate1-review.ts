// Sprint 4 FE E3/E6 — pure helpers for the Gate 1 review cards and the repeat-topic banner.
// All data comes from `runs.get().scriptReview`; nothing here is fetched or invented.

import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../studio/src/api/router';
export type ScriptReview = inferRouterOutputs<AppRouter>['runs']['get']['scriptReview'];
export type ScriptReviewRetry = inferRouterOutputs<AppRouter>['runs']['get']['scriptReviewRetry'];
type LegacyExtras = { factualConcerns?: unknown; styleGuideViolations?: unknown; sources?: unknown;
  repeatTopic?: { runId?: unknown; topic?: unknown; createdAt?: unknown } | null };

export type Gate1ReviewNote = {
  id: string;
  severity: 'attention' | 'optional';
  title: string;
  explanation: string;
  location?: string;
  quote?: string;
  suggestedEdit?: string;
};

export type Gate1PatchFindingPayload = {
  title: string;
  explanation: string;
  location?: string;
  quote?: string;
  suggestedEdit?: string;
};

export function findingSelectionId(severity: 'attention' | 'optional', index: number): string {
  return `${severity}:${index}`;
}

export function extractReviewFindings(review: ScriptReview): Gate1ReviewNote[] {
  if (!review || (review as { state?: string }).state === 'in_progress') return [];
  const toNote = (
    severity: 'attention' | 'optional',
    f: NonNullable<ScriptReview>['findings'][number],
    index: number,
  ): Gate1ReviewNote => ({
    id: findingSelectionId(severity, index),
    severity,
    title: f.title,
    explanation: f.explanation,
    ...(f.location ? { location: f.location } : {}),
    ...(f.quote ? { quote: f.quote } : {}),
    ...(f.suggestedEdit ? { suggestedEdit: f.suggestedEdit } : {}),
  });
  return [
    ...(review.attention ?? []).map((f, i) => toNote('attention', f, i)),
    ...(review.optional ?? []).map((f, i) => toNote('optional', f, i)),
  ];
}

/** Recommended (attention) findings default to checked; optional suggestions default to unchecked. */
export function defaultSelectedFindingIds(review: ScriptReview): Set<string> {
  if (!review || (review as { state?: string }).state === 'in_progress') return new Set();
  return new Set((review.attention ?? []).map((_, i) => findingSelectionId('attention', i)));
}

export function toggleFindingId(current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export function selectedPatchFindings(
  review: ScriptReview,
  selectedIds: ReadonlySet<string>,
): Gate1PatchFindingPayload[] {
  return extractReviewFindings(review)
    .filter((f) => selectedIds.has(f.id))
    .map((f) => ({
      title: f.title,
      explanation: f.explanation,
      ...(f.location ? { location: f.location } : {}),
      ...(f.quote ? { quote: f.quote } : {}),
      ...(f.suggestedEdit ? { suggestedEdit: f.suggestedEdit } : {}),
    }));
}

/** Unchecked findings after an auto-patch, or all active findings when editing manually. */
export function activeReviewNotes(
  review: ScriptReview,
  appliedIds?: ReadonlySet<string>,
): Gate1ReviewNote[] {
  const all = extractReviewFindings(review);
  if (!appliedIds) return all;
  return all.filter((f) => !appliedIds.has(f.id));
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

export function gate1Lists(value: unknown) {
  const review = value as LegacyExtras | null;
  return {
    factualConcerns: strings(review?.factualConcerns),
    styleGuideViolations: strings(review?.styleGuideViolations),
    sources: strings(review?.sources),
  };
}

export function repeatTopicBanner(
  value: unknown,
  now: Date = new Date(),
): { runId: string; text: string } | null {
  const rt = (value as LegacyExtras | null)?.repeatTopic;
  if (!rt || typeof rt.runId !== 'string' || typeof rt.topic !== 'string' || !rt.topic.trim()) return null;
  const created = typeof rt.createdAt === 'string' ? new Date(rt.createdAt) : null;
  const days = created && !Number.isNaN(created.getTime()) ? Math.max(0, Math.floor((now.getTime() - created.getTime()) / 86_400_000)) : null;
  const when = days === null ? 'an earlier run' : days === 0 ? 'a run from today' : `a run from ${days} day${days === 1 ? '' : 's'} ago`;
  return { runId: rt.runId, text: `Similar to ${when}: “${rt.topic.trim()}”. Approve only if the angle is different.` };
}
