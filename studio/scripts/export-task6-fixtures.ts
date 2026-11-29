import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { presentScriptReview, cleanGate1Notification } from '../src/agents/script-review/presentation';
import { reviewResultFromReply } from '../src/agents/script-review/review-result';
import { chapterBounds, chapterBoundsView } from '../src/long-form/chapter-bounds';

// Offline fixture export. No provider, credentials, network or database imports.
const chapters = ['Opening', 'The process', 'The outcome'].map((title, index) => ({ title,
  text: `${index === 0 ? 'The museum opened in 1901.' : 'This chapter follows the same process.'} ` +
    Array(5).fill('Each step has a clear purpose and preserves the conditions given in the brief.').join(' ') }));
const scriptText = chapters.map(chapter => chapter.text).join('\n\n');
const material = { severity: 'attention', title: 'The opening year differs from your brief.',
  explanation: 'The opening says 1901. Your brief gives 1910. ' + 'Keep the event and its date together so the audience can follow the sequence. '.repeat(5),
  quote: 'The museum opened in 1901.', location: 'Opening', briefDetail: 'The museum opened in 1910.', suggestedEdit: 'Change 1901 to 1910.' };
const optional = { severity: 'optional', title: 'A repeated question', explanation: 'The second paragraph repeats the opening question. You could cut its first sentence.' };
function view(reply: unknown, complete = true) {
  const result = presentScriptReview(reviewResultFromReply('generation-fixture', scriptText, reply, complete));
  return { ...result, state: 'completed', reviewAttemptId: 'review-fixture', factualConcerns: result.attention.map(f => f.explanation),
    styleGuideViolations: [], sources: ['https://example.test/unfetched-citation'], repeatTopic: null };
}
const legacy = { ...presentScriptReview({ score: 6, factualConcerns: ['SR-1: The opening year differs from the brief. [H2]'],
  notes: 'Reviewer correction: score-cap 6', storyTest: { status: 'ran', verdict: 'fail' } }), state: 'completed',
  reviewAttemptId: 'legacy-fixture', factualConcerns: ['The opening year differs from the brief.'], styleGuideViolations: [], sources: [], repeatTopic: null };
writeFileSync(resolve(__dirname, '../../app/lib/task6-review-fixtures.json'), JSON.stringify({
  reviews: { ready: view({ findings: [] }), optional: view({ findings: [optional] }), material: view({ findings: [material, optional] }),
    unavailable: view(null, false),
    uncertain: { ...view(null, false), notice: 'The previous review may already have been sent. Its outcome is unknown. A retry uses another paid review call.' },
    inProgress: { ...view(null, false), state: 'in_progress', outcome: null, headline: 'Reviewing your script', badge: 'Review in progress' },
    legacy, archivedReader: legacy, noReview: null },
  scriptText, chapters, editText: chapters.map(c => `## ${c.title}\n${c.text}`).join('\n\n'),
  chapterBounds: chapterBoundsView(chapterBounds({ targetSeconds: 120 }), 120, 300),
  legacyNotification: cleanGate1Notification('Gate 1 — Fixture\nReview score: 6/10\nReview notes: Reviewer correction: score-cap 6\nFactual concerns:\n- SR-1: The opening year differs. [H1]'),
}, null, 2) + '\n');
