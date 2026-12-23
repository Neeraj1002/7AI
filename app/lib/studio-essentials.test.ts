// App tests have no runner of their own; run with the server's vitest:
//   cd studio && npx vitest run --root ../app
import { test, assert } from 'vitest';
import {
  autonomyChoiceOf,
  autonomyPatch,
  categoryLabel,
  categoryOptions,
  legacyPresetOf,
  mergeNoteIntoGuide,
  withStudioDefaults,
  type YoutubeCategories,
} from './studio-essentials';
import { EMPTY_FORM, buildProfileData, profileToForm } from './profile-form';
import { applyRecipe, compileInputOf, composerMode, matchingRecipe, stylePromptLabels, type VisualPresets } from './visual-style';
import { MEMORY_EMPTY_TEXT, memoryCardView, type ChannelMemorySummary } from './channel-memory';

const gates = (autonomyMode: 'two_gate' | 'single_gate' | 'autonomous_private' | undefined, g1: boolean, g2: boolean, privacy: 'private' | 'unlisted' | 'public' = 'unlisted') => ({
  autonomyMode,
  gate1Enabled: g1,
  gate2Enabled: g2,
  privacy,
});

test('autonomy: saved settings map onto one choice; odd legacy gate combos read as legacy', () => {
  assert.equal(autonomyChoiceOf(gates(undefined, true, true)), 'two_gate');
  assert.equal(autonomyChoiceOf(gates('single_gate', true, true)), 'single_gate');
  assert.equal(autonomyChoiceOf(gates('autonomous_private', true, false, 'private')), 'autonomous_private');
  assert.equal(autonomyChoiceOf(gates('autonomous_private', true, true)), 'legacy');
  assert.equal(autonomyChoiceOf(gates(undefined, false, true)), 'legacy');
  assert.equal(autonomyChoiceOf(gates(undefined, true, false, 'private')), 'legacy');
});

test('autonomy: picking a choice keeps Gate 1 on and honours the server Private-only rule', () => {
  assert.deepEqual(autonomyPatch('single_gate'), { autonomyMode: 'single_gate', channel: { gate1Enabled: true, gate2Enabled: true } });
  assert.deepEqual(autonomyPatch('two_gate'), { autonomyMode: 'two_gate', channel: { gate1Enabled: true, gate2Enabled: true } });
  const auto = autonomyPatch('autonomous_private');
  assert.deepEqual(auto.channel, { gate1Enabled: true, gate2Enabled: false, defaultPrivacyStatus: 'private' });
  // round trip: what the patch writes reads back as the same choice
  for (const c of ['single_gate', 'two_gate', 'autonomous_private'] as const) {
    const p = autonomyPatch(c);
    assert.equal(autonomyChoiceOf({ autonomyMode: p.autonomyMode, gate1Enabled: p.channel.gate1Enabled, gate2Enabled: p.channel.gate2Enabled, privacy: p.channel.defaultPrivacyStatus ?? 'unlisted' }), c);
  }
});

const CATS: YoutubeCategories = {
  defaultId: '27',
  categories: [
    { id: '27', label: 'Education' },
    { id: '28', label: 'Science & Technology' },
  ],
};

test('YouTube category: human names, numeric id stored, custom legacy id kept', () => {
  assert.deepEqual(categoryOptions(CATS, '').map((o) => o.label), ['Default (Education)', 'Education', 'Science & Technology']);
  assert.equal(categoryLabel(CATS, '28'), 'Science & Technology');
  assert.equal(categoryLabel(CATS, ''), 'Default (Education)');
  const legacy = categoryOptions(CATS, '19');
  assert.deepEqual(legacy[legacy.length - 1], { value: '19', label: 'Custom id 19' });
  assert.equal(categoryLabel(undefined, '19'), 'Custom id 19');
  assert.deepEqual(buildProfileData({ ...EMPTY_FORM, categoryId: '28' }).data, { packaging: { categoryId: '28' } });
});

test('narrative style: legacy presets are detected; saves default to Explainer + hybrid and keep everything else', () => {
  assert.equal(legacyPresetOf({ preset: 'history', note: '' }), 'history');
  assert.equal(legacyPresetOf({ preset: 'explainer', note: '' }), null);
  assert.equal(legacyPresetOf(null), null);
  assert.deepEqual(withStudioDefaults({ autonomyMode: 'single_gate', visual: { visualSkin: 'noir-dossier' } }, { directionNote: '' }), {
    autonomyMode: 'single_gate',
    direction: { preset: 'explainer' },
    visual: { visualSkin: 'noir-dossier', defaultSource: 'hybrid' },
  });
  // a saved note survives; a legacy visual source is not overwritten
  assert.deepEqual(withStudioDefaults({ visual: { defaultSource: 'ai-stills' } }, { directionNote: ' keep it calm ' }), {
    direction: { preset: 'explainer', note: 'keep it calm' },
    visual: { defaultSource: 'ai-stills' },
  });
});

test('tone & audience guide: a legacy direction note merges once, never lost', () => {
  assert.equal(mergeNoteIntoGuide('Dry and fast', 'no puns'), 'Dry and fast\n\nno puns');
  assert.equal(mergeNoteIntoGuide('', 'no puns'), 'no puns');
  assert.equal(mergeNoteIntoGuide('Dry, no puns', 'no puns'), 'Dry, no puns');
  assert.equal(mergeNoteIntoGuide('Dry', '  '), 'Dry');
});

const PRESETS = {
  defaultSkin: 'warm-drafting-plate',
  skins: [],
  artStyles: [],
  recipes: [{ key: 'systems-explainer', label: 'Systems Explainer', summary: 's', visualSkin: 'warm-drafting-plate', artStyle: 'field-diagram-ink' }],
  styleTwistMax: 160,
} as unknown as VisualPresets;

test('composer: modes, recipe match (default skin counts), and preview input', () => {
  assert.equal(composerMode(EMPTY_FORM), 'unset');
  assert.equal(composerMode({ ...EMPTY_FORM, stylePrompt: 'old' }), 'legacy');
  assert.equal(composerMode({ ...EMPTY_FORM, artStyle: 'custom' }), 'custom');
  assert.equal(composerMode({ ...EMPTY_FORM, artStyle: 'stickman-ink' }), 'preset');
  assert.equal(matchingRecipe(PRESETS, { visualSkin: '', artStyle: 'field-diagram-ink' })?.key, 'systems-explainer');
  assert.equal(matchingRecipe(PRESETS, { visualSkin: 'noir-dossier', artStyle: 'field-diagram-ink' }), null);
  const applied = applyRecipe({ ...EMPTY_FORM, styleTwist: 'ports' }, PRESETS.recipes[0]);
  assert.deepEqual([applied.visualSkin, applied.artStyle, applied.styleTwist], ['warm-drafting-plate', 'field-diagram-ink', 'ports']);
  assert.equal(compileInputOf(EMPTY_FORM), null);
  assert.deepEqual(compileInputOf({ ...applied, stylePrompt: ' sepia ', styleTwist: ' ports ' }), {
    artStyle: 'field-diagram-ink',
    visualSkin: 'warm-drafting-plate',
    styleTwist: 'ports',
    customStylePrompt: 'sepia',
  });
  assert.equal(stylePromptLabels('custom').style, 'Custom style prompt');
  assert.equal(stylePromptLabels('preset').style, 'Extra style notes');
  // a recipe choice round-trips through the saved profile
  assert.deepEqual(profileToForm(buildProfileData(applied).data).artStyle, 'field-diagram-ink');
});

const SUMMARY: ChannelMemorySummary = {
  episodeCount: 2,
  updatedAt: '2026-12-20',
  provenHookPatterns: [{ id: 'h', text: 'Open on the failure', category: 'hook', corroboratingCount: 2, founderConfirmed: false }],
  dropOffHazards: [{ id: 'd', text: 'Long static intro', category: 'hazard', corroboratingCount: 2, founderConfirmed: false }],
  tentativeCount: 1,
  visualMixStats: { motionDiagramPct: 41.3, editorialCardPct: 20, generativeVideoPct: 10, aiStillPct: 25, stockClipPct: 3.7, avgShotLengthSec: 4.44 },
  seriesVisualLexicon: [{ id: 'm', kind: 'map_projection', label: 'Strait map', descriptor: 'north-up, shipping lanes in accent', episodeCount: 2 }],
};

test('memory card: empty on a fresh channel, populated otherwise', () => {
  assert.deepEqual(memoryCardView(undefined), { empty: true, text: MEMORY_EMPTY_TEXT });
  assert.deepEqual(
    memoryCardView({ ...SUMMARY, episodeCount: 0, provenHookPatterns: [], dropOffHazards: [], tentativeCount: 0, visualMixStats: null, seriesVisualLexicon: [] }),
    { empty: true, text: MEMORY_EMPTY_TEXT },
  );
  const v = memoryCardView(SUMMARY);
  assert.equal(v.empty, false);
  if (v.empty) return;
  assert.equal(v.episodesLine, 'Learned from 2 episodes');
  assert.deepEqual(v.hooks, ['Open on the failure']);
  assert.deepEqual(v.hazards, ['Long static intro']);
  assert.equal(v.mixLine, 'Diagrams 41% · Cards 20% · Video 10% · Stills 25% · Stock 4% · 4.4 s per shot');
  assert.deepEqual(v.lexicon, [{ title: 'Map framing: Strait map', detail: 'north-up, shipping lanes in accent (2 episodes)' }]);
  assert.equal(v.tentativeLine, '1 more observation waiting for a second episode to confirm.');
});
