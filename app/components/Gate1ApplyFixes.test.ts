// Run with the server's vitest: cd studio && npx vitest run --root ../app
import { createElement } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Gate1ReviewCards } from './Gate1ReviewCards';
import { GateActionBar } from './GateActionBar';
import { ScriptEditorModal } from './ScriptEditorModal';
import type { ScriptReview } from '../lib/gate1-review';

vi.mock('react-native', async () => {
  const rnw = await import('react-native-web');
  return {
    ...rnw,
    Modal: ({ visible, children }: any) => (visible ? children : null),
  };
});
vi.mock('@expo/vector-icons', () => ({ Feather: () => null }));
vi.mock('expo-router', () => ({ router: { push: vi.fn() } }));
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const sampleReview = {
  version: 1,
  generationAttemptId: 'gen-1',
  scriptHash: 'a'.repeat(64),
  reviewAttemptId: 'rev-1',
  state: 'completed',
  outcome: 'needs_attention',
  legacy: false,
  notice: null,
  badge: 'Needs attention',
  headline: 'Check one detail before approving',
  summary: 'Read the details below before approving.',
  attention: [
    {
      severity: 'attention',
      title: 'Plant detail earlier',
      explanation: 'Opening lacks the key setup fact.',
      location: 'Chapter 1',
      quote: 'They arrived at dawn.',
      suggestedEdit: 'They had already sent word before arriving at dawn.',
    },
  ],
  optional: [
    {
      severity: 'optional',
      title: 'Trim closing line',
      explanation: 'Optional pacing tighten.',
    },
  ],
  findings: [],
  factualConcerns: [],
  styleGuideViolations: [],
  sources: [],
  repeatTopic: null,
} as unknown as ScriptReview;

describe('Gate1ReviewCards selection & Apply selected fixes', () => {
  it('initializes Recommended findings checked and Optional suggestions unchecked', () => {
    const html = renderToStaticMarkup(
      createElement(Gate1ReviewCards, {
        review: sampleReview,
        onApplyFixes: vi.fn(),
      }),
    );

    expect(html).toContain('aria-label="Select fix: Plant detail earlier"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain('aria-label="Select fix: Trim closing line"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('Apply selected fixes (1)');
  });

  it('disables Apply selected fixes when 0 findings are selected', () => {
    const html = renderToStaticMarkup(
      createElement(Gate1ReviewCards, {
        review: sampleReview,
        selectedFindingIds: new Set<string>(),
        onToggleFinding: vi.fn(),
        onApplyFixes: vi.fn(),
      }),
    );

    expect(html).toContain('aria-label="Apply selected fixes"');
    expect(html).toContain('aria-disabled="true"');
    expect(html).not.toContain('Apply selected fixes (');
  });

  it('shows inline error banner without dropping selection when applyScriptFixes fails', () => {
    const html = renderToStaticMarkup(
      createElement(Gate1ReviewCards, {
        review: sampleReview,
        selectedFindingIds: new Set(['attention:0']),
        onToggleFinding: vi.fn(),
        onApplyFixes: vi.fn(),
        applyFixesError: 'Could not auto-apply fixes — you can still edit manually',
      }),
    );

    expect(html).toContain('Could not auto-apply fixes — you can still edit manually');
    expect(html).toContain('Apply selected fixes (1)');
  });
});

describe('ScriptEditorModal & GateActionBar patched script flow', () => {
  it('renders the collapsible Review notes drawer when reviewNotes is non-empty', () => {
    const notes = [
      {
        title: 'Trim closing line',
        suggestedEdit: 'End after the final observation.',
        explanation: 'Optional pacing tighten.',
      },
    ];

    const collapsed = renderToStaticMarkup(
      createElement(ScriptEditorModal, {
        visible: true,
        initialText: 'Draft text.',
        isLong: false,
        reviewNotes: notes,
        onClose: vi.fn(),
        onSave: vi.fn(),
      }),
    );
    expect(collapsed).toContain('Review notes (1)');
    expect(collapsed).toContain('aria-expanded="false"');
    expect(collapsed).not.toContain('Optional pacing tighten.');

    const expanded = renderToStaticMarkup(
      createElement(ScriptEditorModal, {
        visible: true,
        initialText: 'Draft text.',
        isLong: false,
        reviewNotes: notes,
        defaultNotesOpen: true,
        onClose: vi.fn(),
        onSave: vi.fn(),
      }),
    );
    expect(expanded).toContain('aria-expanded="true"');
    expect(expanded).toContain('Trim closing line');
    expect(expanded).toContain('Suggested edit: End after the final observation.');
    expect(expanded).toContain('Optional pacing tighten.');
  });

  it('omits Review notes drawer when reviewNotes is empty', () => {
    const html = renderToStaticMarkup(
      createElement(ScriptEditorModal, {
        visible: true,
        initialText: 'Draft text.',
        isLong: false,
        reviewNotes: [],
        onClose: vi.fn(),
        onSave: vi.fn(),
      }),
    );
    expect(html).not.toContain('Review notes');
  });

  it('opens ScriptEditorModal pre-filled with patchedScript and banner via GateActionBar', () => {
    const html = renderToStaticMarkup(
      createElement(GateActionBar, {
        gate: 1,
        isSubmitting: false,
        initialEditText: 'Original script.',
        patchedEditor: {
          seq: 1,
          text: 'Patched script ready to save.',
          banner: 'Patched 1 review fix — review and tap Save',
          reviewNotes: [{ title: 'Optional note', explanation: 'Left unchecked.' }],
        },
        onApprove: vi.fn(),
        onReject: vi.fn(),
        onEditOrRevise: vi.fn(),
      }),
    );

    expect(html).toContain('Patched 1 review fix — review and tap Save');
    expect(html).toContain('Patched script ready to save.');
    expect(html).toContain('Review notes (1)');
  });
});
