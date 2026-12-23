// Sprint 4 FE E5 — maps the Content profile form <-> `ChannelProfileData` (studio/src/channel-profile/schema.ts).
// The form holds strings only; a blank field is "leave blank to use the default" and is omitted from the data.
// Validation is the server's (Zod): its error is parsed back onto the matching field, nothing is re-implemented here.

import { shortDate } from './formats';

export type ProfileForm = {
  offeredFormatKeys: string[]; // formats this channel uses (New brief offers these plus Freeform); [] = none
  guide: string;
  targetSeconds: string;
  bannedOpeners: string; // one per line
  bannedEndings: string; // one per line
  factPolicy: string; // '' | 'brief-only' | 'brief-plus-common'
  readerPersona: string; // optional Story Tests cold-reader persona
  defaultSource: string; // '' | a visual source (retired from the primary UI in Path B P4-T3; kept so a save never drops it)
  visualSkin: string; // '' | a VisualSkin key (composer axis 1)
  artStyle: string; // '' | an Art Medium key, or 'custom' (composer axis 2)
  styleTwist: string; // optional one-line setting/era twist
  stylePrompt: string;
  negativePrompt: string;
  secondsPerStill: string;
  defaultVoice: string; // '' | a voice key
  ttsModelTier: string; // '' | 'flash' | 'multilingual' (P4-T4: ElevenLabs narration tier)
  defaultMoodTag: string; // '' | a mood tag
  titleGuidance: string;
  descriptionTemplate: string;
  hashtagsBase: string; // separated by spaces, commas or lines
  editorCredit: '' | 'yes' | 'no';
  generateThumbnails: '' | 'yes' | 'no';
  selfDeclaredMadeForKids: '' | 'yes' | 'no';
  categoryId: string;
  defaultLanguage: string;
};

export type ProfileFieldKey = keyof ProfileForm;

export const EMPTY_FORM: ProfileForm = {
  offeredFormatKeys: [],
  guide: '',
  targetSeconds: '',
  bannedOpeners: '',
  bannedEndings: '',
  factPolicy: '',
  readerPersona: '',
  defaultSource: '',
  visualSkin: '',
  artStyle: '',
  styleTwist: '',
  stylePrompt: '',
  negativePrompt: '',
  secondsPerStill: '',
  defaultVoice: '',
  ttsModelTier: '',
  defaultMoodTag: '',
  titleGuidance: '',
  descriptionTemplate: '',
  hashtagsBase: '',
  editorCredit: '',
  generateThumbnails: '',
  selfDeclaredMadeForKids: '',
  categoryId: '',
  defaultLanguage: '',
};

type Data = {
  offeredFormatKeys?: string[];
  script?: Record<string, unknown>;
  storyTests?: Record<string, unknown>;
  visual?: Record<string, unknown>;
  audio?: Record<string, unknown>;
  packaging?: Record<string, unknown>;
};

const lines = (v: string) => v.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
const tokens = (v: string) => v.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
const put = (obj: Record<string, unknown>, key: string, value: unknown) => {
  if (value !== undefined) obj[key] = value;
};

export type BuildResult = { data: Data; localErrors: Partial<Record<ProfileFieldKey, string>> };

// Path B P4-T3: every sub-key the form owns, per section. Anything else the server holds in a section (for example
// `visual.cardPalette`) is carried over from what was loaded, so a save never drops a field the app has no input for.
const OWNED_SUBKEYS: Record<string, Set<string>> = {};

function keepUnownedKeys(data: Data, loaded: unknown): void {
  if (!loaded || typeof loaded !== 'object') return;
  const out = data as Record<string, unknown>;
  for (const [section, owned] of Object.entries(OWNED_SUBKEYS)) {
    const prev = (loaded as Record<string, unknown>)[section];
    if (!prev || typeof prev !== 'object' || Array.isArray(prev)) continue;
    for (const [k, v] of Object.entries(prev as Record<string, unknown>)) {
      if (owned.has(k)) continue;
      const target = (out[section] ?? {}) as Record<string, unknown>;
      if (!(k in target)) target[k] = v;
      out[section] = target;
    }
  }
}

export function buildProfileData(f: ProfileForm, loaded?: unknown): BuildResult {
  const localErrors: Partial<Record<ProfileFieldKey, string>> = {};
  const num = (key: ProfileFieldKey): number | undefined => {
    const raw = (f[key] as string).trim();
    if (!raw) return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      localErrors[key] = 'Enter a number.';
      return undefined;
    }
    return n;
  };
  const text = (v: string) => (v.trim() ? v.trim() : undefined);

  const script: Record<string, unknown> = {};
  put(script, 'guide', text(f.guide));
  put(script, 'targetSeconds', num('targetSeconds'));
  put(script, 'bannedOpeners', lines(f.bannedOpeners).length ? lines(f.bannedOpeners) : undefined);
  put(script, 'bannedEndings', lines(f.bannedEndings).length ? lines(f.bannedEndings) : undefined);
  put(script, 'factPolicy', f.factPolicy || undefined);

  const storyTests: Record<string, unknown> = {};
  put(storyTests, 'readerPersona', text(f.readerPersona));

  const visual: Record<string, unknown> = {};
  put(visual, 'defaultSource', f.defaultSource || undefined);
  put(visual, 'visualSkin', f.visualSkin || undefined);
  put(visual, 'artStyle', f.artStyle || undefined);
  put(visual, 'styleTwist', text(f.styleTwist));
  put(visual, 'stylePrompt', text(f.stylePrompt));
  put(visual, 'negativePrompt', text(f.negativePrompt));
  put(visual, 'secondsPerStill', num('secondsPerStill'));

  const audio: Record<string, unknown> = {};
  put(audio, 'defaultVoice', f.defaultVoice || undefined);
  put(audio, 'ttsModelTier', f.ttsModelTier || undefined);
  put(audio, 'defaultMoodTag', f.defaultMoodTag || undefined);

  const packaging: Record<string, unknown> = {};
  put(packaging, 'titleGuidance', text(f.titleGuidance));
  put(packaging, 'descriptionTemplate', text(f.descriptionTemplate));
  put(packaging, 'hashtagsBase', tokens(f.hashtagsBase).length ? tokens(f.hashtagsBase) : undefined);
  put(packaging, 'editorCredit', f.editorCredit ? f.editorCredit === 'yes' : undefined);
  put(packaging, 'generateThumbnails', f.generateThumbnails ? f.generateThumbnails === 'yes' : undefined);
  put(packaging, 'selfDeclaredMadeForKids', f.selfDeclaredMadeForKids ? f.selfDeclaredMadeForKids === 'yes' : undefined);
  put(packaging, 'categoryId', text(f.categoryId));
  put(packaging, 'defaultLanguage', text(f.defaultLanguage));

  const data: Data = {};
  // Absent and [] both mean "none offered"; the field is only written when something is picked.
  if (f.offeredFormatKeys.length) data.offeredFormatKeys = [...f.offeredFormatKeys];
  if (Object.keys(script).length) data.script = script;
  if (Object.keys(storyTests).length) data.storyTests = storyTests;
  if (Object.keys(visual).length) data.visual = visual;
  if (Object.keys(audio).length) data.audio = audio;
  if (Object.keys(packaging).length) data.packaging = packaging;
  keepUnownedKeys(data, loaded);
  return { data, localErrors };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const numStr = (v: unknown) => (typeof v === 'number' ? String(v) : '');
const strList = (v: unknown, sep: string) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(sep) : '');
const tri = (v: unknown): '' | 'yes' | 'no' => (v === true ? 'yes' : v === false ? 'no' : '');

export function profileToForm(raw: unknown): ProfileForm {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, Record<string, unknown> | undefined>;
  const offered = (raw as { offeredFormatKeys?: unknown } | null)?.offeredFormatKeys;
  const s = d.script ?? {};
  const st = d.storyTests ?? {};
  const v = d.visual ?? {};
  const a = d.audio ?? {};
  const p = d.packaging ?? {};
  return {
    offeredFormatKeys: Array.isArray(offered) ? offered.filter((x): x is string => typeof x === 'string') : [],
    guide: str(s.guide),
    targetSeconds: numStr(s.targetSeconds),
    bannedOpeners: strList(s.bannedOpeners, '\n'),
    bannedEndings: strList(s.bannedEndings, '\n'),
    factPolicy: str(s.factPolicy),
    readerPersona: str(st.readerPersona),
    defaultSource: str(v.defaultSource),
    visualSkin: str(v.visualSkin),
    artStyle: str(v.artStyle),
    styleTwist: str(v.styleTwist),
    stylePrompt: str(v.stylePrompt),
    negativePrompt: str(v.negativePrompt),
    secondsPerStill: numStr(v.secondsPerStill),
    defaultVoice: str(a.defaultVoice),
    ttsModelTier: str(a.ttsModelTier),
    defaultMoodTag: str(a.defaultMoodTag),
    titleGuidance: str(p.titleGuidance),
    descriptionTemplate: str(p.descriptionTemplate),
    hashtagsBase: strList(p.hashtagsBase, ' '),
    editorCredit: tri(p.editorCredit),
    generateThumbnails: tri(p.generateThumbnails),
    selfDeclaredMadeForKids: tri(p.selfDeclaredMadeForKids),
    categoryId: str(p.categoryId),
    defaultLanguage: str(p.defaultLanguage),
  };
}

const PATH_TO_FIELD: Record<string, ProfileFieldKey> = {
  'script.guide': 'guide',
  'script.targetSeconds': 'targetSeconds',
  'script.bannedOpeners': 'bannedOpeners',
  'script.bannedEndings': 'bannedEndings',
  'script.factPolicy': 'factPolicy',
  'storyTests.readerPersona': 'readerPersona',
  'visual.defaultSource': 'defaultSource',
  'visual.visualSkin': 'visualSkin',
  'visual.artStyle': 'artStyle',
  'visual.styleTwist': 'styleTwist',
  'visual.stylePrompt': 'stylePrompt',
  'visual.negativePrompt': 'negativePrompt',
  'visual.secondsPerStill': 'secondsPerStill',
  'audio.defaultVoice': 'defaultVoice',
  'audio.ttsModelTier': 'ttsModelTier',
  'audio.defaultMoodTag': 'defaultMoodTag',
  'packaging.titleGuidance': 'titleGuidance',
  'packaging.descriptionTemplate': 'descriptionTemplate',
  'packaging.hashtagsBase': 'hashtagsBase',
  'packaging.editorCredit': 'editorCredit',
  'packaging.generateThumbnails': 'generateThumbnails',
  'packaging.selfDeclaredMadeForKids': 'selfDeclaredMadeForKids',
  'packaging.categoryId': 'categoryId',
  'packaging.defaultLanguage': 'defaultLanguage',
};
for (const path of Object.keys(PATH_TO_FIELD)) {
  const [section, key] = path.split('.');
  (OWNED_SUBKEYS[section] ??= new Set()).add(key);
}

// The server rejects bad data as "Invalid channel profile: script.targetSeconds: <zod message>; ...".
// Returns the per-field messages it can place, plus anything it could not (shown above the save bar).
export function parseServerProfileError(message: string): {
  fields: Partial<Record<ProfileFieldKey, string>>;
  general: string | null;
} {
  const prefix = 'Invalid channel profile: ';
  if (!message.startsWith(prefix)) return { fields: {}, general: message };
  const fields: Partial<Record<ProfileFieldKey, string>> = {};
  const unplaced: string[] = [];
  for (const part of message.slice(prefix.length).split('; ')) {
    const at = part.indexOf(': ');
    const path = at >= 0 ? part.slice(0, at) : part;
    const msg = at >= 0 ? part.slice(at + 2) : part;
    const key = path.startsWith('offeredFormatKeys')
      ? 'offeredFormatKeys'
      : PATH_TO_FIELD[path.split('.').slice(0, 2).join('.')];
    if (key && !fields[key]) fields[key] = msg;
    else if (!key) unplaced.push(part);
  }
  return { fields, general: unplaced.length ? unplaced.join('; ') : null };
}

export function formsEqual(a: ProfileForm, b: ProfileForm): boolean {
  return (Object.keys(EMPTY_FORM) as ProfileFieldKey[]).every((k) => {
    const x = a[k];
    const y = b[k];
    return Array.isArray(x) && Array.isArray(y) ? x.length === y.length && x.every((v, i) => v === y[i]) : x === y;
  });
}

// Channel settings row, board N_S4ChannelSettingsEntry: "v3 · 3 formats · saved 6 Oct".
export function profileEntrySummary(version: number, raw: unknown, createdAt: string | Date): string {
  const offered = (raw as { offeredFormatKeys?: unknown } | null)?.offeredFormatKeys;
  const k = Array.isArray(offered) ? offered.length : 0; // no field = none
  const saved = shortDate(createdAt);
  return `v${version} · ${k} ${k === 1 ? 'format' : 'formats'} · saved ${saved}`;
}

// Path B P4-T3: the Content profile screen's Studio Essentials (the other two, Identity & YouTube and Autonomy & budget,
// live on the Channel screen) plus the collapsed Advanced studio overrides drawer.
export type ProfileSection = 'narrative' | 'visual' | 'packaging' | 'advanced';

const SECTION_FIELDS: Record<ProfileSection, ProfileFieldKey[]> = {
  narrative: ['guide'],
  visual: ['visualSkin', 'artStyle', 'styleTwist', 'defaultVoice', 'ttsModelTier'],
  packaging: ['categoryId', 'defaultLanguage', 'selfDeclaredMadeForKids', 'generateThumbnails'],
  advanced: [
    'offeredFormatKeys',
    'stylePrompt',
    'negativePrompt',
    'factPolicy',
    'bannedOpeners',
    'bannedEndings',
    'readerPersona',
    'titleGuidance',
    'descriptionTemplate',
    'hashtagsBase',
    'editorCredit',
    // Retired Path A settings: never shown as inputs, only listed (with a Clear action) when a saved profile still has them.
    'targetSeconds',
    'secondsPerStill',
    'defaultSource',
    'defaultMoodTag',
  ],
};

// The folded section a field lives in.
export function sectionOfField(key: ProfileFieldKey): ProfileSection | null {
  return (Object.keys(SECTION_FIELDS) as ProfileSection[]).find((s) => SECTION_FIELDS[s].includes(key)) ?? null;
}

const isSet = (v: string | string[]) => (Array.isArray(v) ? v.length > 0 : v.trim() !== '');

// Folded summary: "2 set", or "uses defaults" when nothing in the section is set.
export function sectionSummary(f: ProfileForm, section: ProfileSection): string {
  const set = SECTION_FIELDS[section].filter((k) => isSet(f[k])).length;
  return set === 0 ? 'uses defaults' : `${set} set`;
}

// Path A settings Path B no longer reads from the primary UI. `defaultSource: 'hybrid'` is the Path B default, not retired.
export const RETIRED_FIELDS = ['targetSeconds', 'secondsPerStill', 'defaultSource', 'defaultMoodTag'] as const;
export type RetiredField = (typeof RETIRED_FIELDS)[number];
const RETIRED_LABEL: Record<RetiredField, string> = {
  targetSeconds: 'Shorts target length',
  secondsPerStill: 'Seconds per still',
  defaultSource: 'Visual source',
  defaultMoodTag: 'Fixed music mood',
};

export function retiredSettings(f: ProfileForm): { key: RetiredField; label: string; value: string }[] {
  return RETIRED_FIELDS.filter((k) => f[k].trim() !== '' && !(k === 'defaultSource' && f[k] === 'hybrid')).map((k) => ({
    key: k,
    label: RETIRED_LABEL[k],
    value: f[k],
  }));
}

export function clearRetiredSettings(f: ProfileForm): ProfileForm {
  return { ...f, targetSeconds: '', secondsPerStill: '', defaultSource: '', defaultMoodTag: '' };
}

// The note under the Formats checkbox list.
export function formatsNote(count: number): { text: string; warn: boolean } {
  if (count === 0) return { text: 'None selected: New brief shows only Freeform for this channel.', warn: false };
  if (count > 4) {
    return { text: `${count} selected. More than 4 makes the New brief picker crowded; allowed, but consider fewer.`, warn: true };
  }
  return { text: `${count} selected. New brief shows these (for the chosen Type) plus Freeform.`, warn: false };
}

// Screen order, top to bottom: where an error should be revealed first.
export const FIELD_ORDER: ProfileFieldKey[] = (Object.keys(SECTION_FIELDS) as ProfileSection[]).flatMap((s) => SECTION_FIELDS[s]);

export function firstErrorField(errors: Partial<Record<ProfileFieldKey, string>>): ProfileFieldKey | null {
  return FIELD_ORDER.find((k) => errors[k]) ?? null;
}
