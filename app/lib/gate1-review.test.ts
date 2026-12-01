// App tests have no runner of their own; run with the server's vitest:
//   cd studio && npx vitest run --root ../app
import { test, assert } from 'vitest';
import {
  activeReviewNotes,
  defaultSelectedFindingIds,
  findingSelectionId,
  gate1Lists,
  repeatTopicBanner,
  selectedPatchFindings,
  toggleFindingId,
  type ScriptReview,
} from './gate1-review';

test('lists: empty/missing/malformed become empty arrays', () => {
  assert.deepEqual(gate1Lists(null), { factualConcerns: [], styleGuideViolations: [], sources: [] });
  assert.deepEqual(gate1Lists({ factualConcerns: 'x', styleGuideViolations: [1, ' ', 'a'], sources: ['u'] }), {
    factualConcerns: [],
    styleGuideViolations: ['a'],
    sources: ['u'],
  });
});

test('banner: days ago, topic, runId', () => {
  const now = new Date('2026-10-11T00:00:00Z');
  const b = repeatTopicBanner({ repeatTopic: { runId: 'r1', topic: '30 sec shorts', createdAt: '2026-10-08T00:00:00Z' } }, now);
  assert.strictEqual(b?.runId, 'r1');
  assert.strictEqual(b?.text, 'Similar to a run from 3 days ago: “30 sec shorts”. Approve only if the angle is different.');
});

test('banner: absent, null or malformed returns null', () => {
  assert.strictEqual(repeatTopicBanner(null), null);
  assert.strictEqual(repeatTopicBanner({ repeatTopic: null }), null);
  assert.strictEqual(repeatTopicBanner({ repeatTopic: { runId: 5, topic: 'x' } }), null);
});

const sampleReview = {
  state: 'completed',
  outcome: 'needs_attention',
  headline: 'Check details',
  summary: 'Summary',
  findings: [],
  attention: [
    {
      severity: 'attention',
      title: 'Fix opening date',
      explanation: 'Brief gives a specific date.',
      location: 'Opening',
      quote: 'Long ago',
      suggestedEdit: 'In May 1910',
    },
  ],
  optional: [
    {
      severity: 'optional',
      title: 'Tighten transition',
      explanation: 'Could be shorter.',
    },
  ],
  legacy: false,
  notice: null,
  badge: 'Needs attention',
  version: 1,
  generationAttemptId: 'g1',
  scriptHash: 'a'.repeat(64),
  reviewAttemptId: 'r1',
  factualConcerns: [],
  styleGuideViolations: [],
  sources: [],
  repeatTopic: null,
} as unknown as ScriptReview;

test('selection defaults: recommended checked, optional unchecked', () => {
  const selected = defaultSelectedFindingIds(sampleReview);
  assert.isTrue(selected.has(findingSelectionId('attention', 0)));
  assert.isFalse(selected.has(findingSelectionId('optional', 0)));

  const toggled = toggleFindingId(selected, findingSelectionId('optional', 0));
  assert.isTrue(toggled.has(findingSelectionId('optional', 0)));
  assert.isFalse(toggleFindingId(toggled, findingSelectionId('attention', 0)).has(findingSelectionId('attention', 0)));
});

test('selectedPatchFindings and activeReviewNotes extract matching payloads', () => {
  const selected = defaultSelectedFindingIds(sampleReview);
  const payload = selectedPatchFindings(sampleReview, selected);
  assert.deepEqual(payload, [
    {
      title: 'Fix opening date',
      explanation: 'Brief gives a specific date.',
      location: 'Opening',
      quote: 'Long ago',
      suggestedEdit: 'In May 1910',
    },
  ]);

  const remaining = activeReviewNotes(sampleReview, selected);
  assert.strictEqual(remaining.length, 1);
  assert.strictEqual(remaining[0].title, 'Tighten transition');
  assert.strictEqual(activeReviewNotes(sampleReview).length, 2);
});
