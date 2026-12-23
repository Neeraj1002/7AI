// App tests have no runner of their own; run with the server's vitest:
//   cd studio && npx vitest run --root ../app
import { test, assert } from 'vitest';
import { EMPTY_FORM, buildProfileData, profileToForm, parseServerProfileError, profileEntrySummary, formsEqual, firstErrorField, formatsNote, sectionOfField, sectionSummary, retiredSettings, clearRetiredSettings } from './profile-form';

test('blank form builds an empty profile (everything falls back to defaults)', () => {
  assert.deepEqual(buildProfileData(EMPTY_FORM), { data: {}, localErrors: {} });
});

test('fields map into the four sections; blanks are omitted', () => {
  const { data } = buildProfileData({
    ...EMPTY_FORM,
    guide: ' Dry, fast ',
    targetSeconds: '45',
    bannedOpeners: 'In 1993\n\n Did you know ',
    factPolicy: 'brief-only',
    defaultSource: 'ai-stills',
    secondsPerStill: '2.5',
    defaultVoice: 'alloy',
    hashtagsBase: '#a, #b  #c',
    editorCredit: 'no',
    selfDeclaredMadeForKids: 'no',
    categoryId: '27',
  });
  assert.deepEqual(data, {
    script: { guide: 'Dry, fast', targetSeconds: 45, bannedOpeners: ['In 1993', 'Did you know'], factPolicy: 'brief-only' },
    visual: { defaultSource: 'ai-stills', secondsPerStill: 2.5 },
    audio: { defaultVoice: 'alloy' },
    packaging: { hashtagsBase: ['#a', '#b', '#c'], editorCredit: false, selfDeclaredMadeForKids: false, categoryId: '27' },
  });
});

test('a non-number in a numeric field is a local error', () => {
  assert.strictEqual(buildProfileData({ ...EMPTY_FORM, targetSeconds: 'abc' }).localErrors.targetSeconds, 'Enter a number.');
});

test('stored data round-trips through the form', () => {
  const stored = { script: { targetSeconds: 40, bannedEndings: ['Follow for more'] }, packaging: { editorCredit: true } };
  const form = profileToForm(stored);
  assert.strictEqual(form.targetSeconds, '40');
  assert.strictEqual(form.bannedEndings, 'Follow for more');
  assert.strictEqual(form.editorCredit, 'yes');
  assert.deepEqual(buildProfileData(form).data, stored);
  assert.ok(formsEqual(form, profileToForm(stored)));
  assert.deepEqual(profileToForm(null), EMPTY_FORM);
});

test('server Zod errors land under their field; unknown paths go to general', () => {
  const r = parseServerProfileError(
    'Invalid channel profile: script.targetSeconds: Number must be less than or equal to 60; script.bannedOpeners.0: Expected string; (root): weird',
  );
  assert.strictEqual(r.fields.targetSeconds, 'Number must be less than or equal to 60');
  assert.strictEqual(r.fields.bannedOpeners, 'Expected string');
  assert.strictEqual(r.general, '(root): weird');
  assert.deepEqual(parseServerProfileError('Network request failed'), { fields: {}, general: 'Network request failed' });
});

test('summary lists only sections that hold something', () => {
  assert.strictEqual(profileEntrySummary(3, { offeredFormatKeys: ['a', 'b', 'c'] }, '2026-10-06T10:00:00Z'), 'v3 · 3 formats · saved 6 Oct');
  assert.strictEqual(profileEntrySummary(2, { offeredFormatKeys: ['a'] }, '2026-10-06T10:00:00Z'), 'v2 · 1 format · saved 6 Oct');
  assert.strictEqual(profileEntrySummary(1, { script: { guide: 'x' } }, '2026-09-28T10:00:00Z'), 'v1 · 0 formats · saved 28 Sep');
});

test('offeredFormatKeys round-trips and is written only when something is picked', () => {
  const form = profileToForm({ offeredFormatKeys: ['origin-story', 'myth-vs-fact'], script: { guide: 'x' } });
  assert.deepEqual(form.offeredFormatKeys, ['origin-story', 'myth-vs-fact']);
  assert.deepEqual(buildProfileData(form).data, { offeredFormatKeys: ['origin-story', 'myth-vs-fact'], script: { guide: 'x' } });
  assert.deepEqual(buildProfileData({ ...form, offeredFormatKeys: [] }).data, { script: { guide: 'x' } });
});

test('an older version without the field means none offered, and untouched fields survive a save', () => {
  const old = { script: { guide: 'g', targetSeconds: 40 }, audio: { defaultVoice: 'echo' } };
  const form = profileToForm(old);
  assert.deepEqual(form.offeredFormatKeys, []);
  assert.deepEqual(buildProfileData({ ...form, offeredFormatKeys: ['countdown'] }).data, { ...old, offeredFormatKeys: ['countdown'] });
});

test('formsEqual compares the format list by content and order', () => {
  assert.equal(formsEqual({ ...EMPTY_FORM, offeredFormatKeys: ['a', 'b'] }, { ...EMPTY_FORM, offeredFormatKeys: ['a', 'b'] }), true);
  assert.equal(formsEqual({ ...EMPTY_FORM, offeredFormatKeys: ['a'] }, EMPTY_FORM), false);
});

test('a server error on offeredFormatKeys lands on the formats field', () => {
  const r = parseServerProfileError('Invalid channel profile: offeredFormatKeys.1: unknown format key');
  assert.deepEqual(r, { fields: { offeredFormatKeys: 'unknown format key' }, general: null });
});

test('section summaries: "{n} set" or "uses defaults" (P4-T3 Studio Essentials + Advanced)', () => {
  assert.equal(sectionSummary(EMPTY_FORM, 'narrative'), 'uses defaults');
  assert.equal(sectionSummary({ ...EMPTY_FORM, guide: 'x' }, 'narrative'), '1 set');
  assert.equal(sectionSummary({ ...EMPTY_FORM, editorCredit: 'no', categoryId: '27' }, 'packaging'), '1 set');
  assert.equal(sectionSummary({ ...EMPTY_FORM, editorCredit: 'no', offeredFormatKeys: ['a'] }, 'advanced'), '2 set');
  assert.equal(sectionSummary({ ...EMPTY_FORM, visualSkin: 'noir-dossier', artStyle: 'stickman-ink', defaultVoice: 'a' }, 'visual'), '3 set');
});

test('error reveal: field -> section, and the first error in screen order', () => {
  assert.equal(sectionOfField('artStyle'), 'visual');
  assert.equal(sectionOfField('secondsPerStill'), 'advanced');
  assert.equal(sectionOfField('offeredFormatKeys'), 'advanced');
  assert.equal(firstErrorField({ stylePrompt: 'bad', categoryId: 'bad' }), 'categoryId');
  assert.equal(firstErrorField({ guide: 'bad', styleTwist: 'bad' }), 'guide');
  assert.equal(firstErrorField({}), null);
});

test('formats note: none, 1 to 4, and 5 or more (warn)', () => {
  assert.deepEqual(formatsNote(0), { text: 'None selected: New brief shows only Freeform for this channel.', warn: false });
  assert.equal(formatsNote(2).text, '2 selected. New brief shows these (for the chosen Type) plus Freeform.');
  assert.equal(formatsNote(4).warn, false);
  assert.deepEqual(formatsNote(5), {
    text: '5 selected. More than 4 makes the New brief picker crowded; allowed, but consider fewer.',
    warn: true,
  });
});

test('packaging.generateThumbnails defaults off when unset and round-trips when toggled', () => {
  assert.equal(profileToForm({}).generateThumbnails, '');
  assert.deepEqual(buildProfileData(EMPTY_FORM).data, {});
  const onForm = profileToForm({ packaging: { generateThumbnails: true } });
  assert.equal(onForm.generateThumbnails, 'yes');
  assert.deepEqual(buildProfileData(onForm).data, { packaging: { generateThumbnails: true } });
  assert.deepEqual(buildProfileData({ ...onForm, generateThumbnails: 'no' }).data, {
    packaging: { generateThumbnails: false },
  });
});

test('storyTests.readerPersona round-trips, summarizes cleanly, and maps server errors', () => {
  assert.equal(sectionOfField('readerPersona'), 'advanced');

  const form = profileToForm({ storyTests: { readerPersona: 'Busy commuter who skips slow intros' } });
  assert.equal(form.readerPersona, 'Busy commuter who skips slow intros');
  assert.deepEqual(buildProfileData(form).data, {
    storyTests: { readerPersona: 'Busy commuter who skips slow intros' },
  });
  assert.deepEqual(buildProfileData({ ...form, readerPersona: '   ' }).data, {});
  assert.deepEqual(parseServerProfileError('Invalid channel profile: storyTests.readerPersona: too long'), {
    fields: { readerPersona: 'too long' },
    general: null,
  });
});

test('P4-T3: artStyle / styleTwist / visualSkin round-trip and map server errors', () => {
  const form = profileToForm({ visual: { visualSkin: 'noir-dossier', artStyle: 'editorial-zine', styleTwist: ' 1970s newsroom ' } });
  assert.equal(form.artStyle, 'editorial-zine');
  assert.deepEqual(buildProfileData(form).data, {
    visual: { visualSkin: 'noir-dossier', artStyle: 'editorial-zine', styleTwist: '1970s newsroom' },
  });
  assert.deepEqual(parseServerProfileError('Invalid channel profile: visual.styleTwist: too long').fields, { styleTwist: 'too long' });
});

test('P4-T3: a save never drops a sub-key the form has no input for (visual.cardPalette)', () => {
  const loaded = { visual: { visualSkin: 'halftone-editorial', cardPalette: { accent: '#112233' } }, script: { guide: 'g' } };
  const { data } = buildProfileData({ ...profileToForm(loaded), guide: 'new' }, loaded);
  assert.deepEqual(data, { script: { guide: 'new' }, visual: { visualSkin: 'halftone-editorial', cardPalette: { accent: '#112233' } } });
  // an owned key the creator cleared stays cleared
  const cleared = buildProfileData({ ...profileToForm(loaded), visualSkin: '' }, loaded).data as { visual?: Record<string, unknown> };
  assert.deepEqual(cleared.visual, { cardPalette: { accent: '#112233' } });
});

test('P4-T3: retired Path A settings are kept on save, listed, and clearable', () => {
  const legacy = profileToForm({ script: { targetSeconds: 45 }, visual: { secondsPerStill: 4, defaultSource: 'ai-stills' }, audio: { defaultMoodTag: 'calm' } });
  assert.deepEqual(buildProfileData(legacy).data, {
    script: { targetSeconds: 45 },
    visual: { defaultSource: 'ai-stills', secondsPerStill: 4 },
    audio: { defaultMoodTag: 'calm' },
  });
  assert.deepEqual(retiredSettings(legacy).map((r) => r.key), ['targetSeconds', 'secondsPerStill', 'defaultSource', 'defaultMoodTag']);
  assert.deepEqual(retiredSettings({ ...EMPTY_FORM, defaultSource: 'hybrid' }), []);
  assert.deepEqual(buildProfileData(clearRetiredSettings(legacy)).data, {});
});

test('P4-T4: audio.ttsModelTier round-trips and blank omits it', () => {
  const form = profileToForm({ audio: { defaultVoice: 'el-george', ttsModelTier: 'flash' } });
  assert.equal(form.ttsModelTier, 'flash');
  assert.deepEqual(buildProfileData(form, {}).data.audio, { defaultVoice: 'el-george', ttsModelTier: 'flash' });
  assert.deepEqual(buildProfileData({ ...form, ttsModelTier: '' }, {}).data.audio, { defaultVoice: 'el-george' });
  assert.equal(sectionOfField('ttsModelTier'), 'visual');
});
