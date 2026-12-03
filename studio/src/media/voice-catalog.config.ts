// Sprint 5 Task 8 (R10 Part B): the voice catalog, as configuration (decision D2: a config file, no migration).
// One entry per choosable voice. `id` is what a channel profile, a run and the app store; a voice may appear more
// than once with different directions (a "documentary" variant of Ballad), so the id is not the provider's voice
// name. The speech model is not stored here: it is PR #104's voice-to-model mapping (media/registry.ts,
// resolveMediaPurpose) applied to `providerVoiceId`. media/registry.ts validates this list when it loads: ids are
// unique, an enabled entry must name a voice OpenAI offers, and a direction only goes with the newer model; a bad
// enabled entry throws at startup, so a bad edit is found on boot and never after money is spent.
//
// To add a voice: add an entry here and run `npx tsx scripts/generate-voice-previews.ts --upload --only <id>`; the
// preview keys follow the id (`voice-previews/<id>/sad.mp3` and `hopeful.mp3`), so nothing needs pasting. To retire one, set `enabled: false` (stored settings keep working).

export type VoiceGender = 'male' | 'female' | 'neutral';

export type VoiceCatalogEntry = {
  id: string;
  displayName: string;
  provider: 'openai';
  // The provider's own voice name sent with the request.
  providerVoiceId: string;
  voiceGender: VoiceGender;
  toneTags: string[];
  // Spoken-style instruction, sent only to a model that accepts one (gpt-4o-mini-tts). null = none.
  defaultDirection: string | null;
  licenceNote: string;
  enabled: boolean;
  // R2 keys of the two fixed preview sentences (one sad, one hopeful); null until generated and uploaded.
  previews: { sad: string; hopeful: string } | null;
};

const OPENAI_LICENCE =
  'OpenAI text-to-speech voice. AI-generated audio; tell listeners the voice is AI-generated where OpenAI usage policies or the platform require it.';
const DOCUMENTARY =
  'Calm documentary narrator, human pauses, heavier on loss, lifting at recovery.';

const previewKeys = (id: string) => ({ sad: `voice-previews/${id}/sad.mp3`, hopeful: `voice-previews/${id}/hopeful.mp3` });

const v = (
  id: string,
  displayName: string,
  toneTags: string[],
  voiceGender: VoiceGender,
  extra: Partial<Pick<VoiceCatalogEntry, 'providerVoiceId' | 'defaultDirection'>> = {},
): VoiceCatalogEntry => ({
  id,
  displayName,
  provider: 'openai',
  providerVoiceId: extra.providerVoiceId ?? id,
  voiceGender,
  toneTags,
  defaultDirection: extra.defaultDirection ?? null,
  licenceNote: OPENAI_LICENCE,
  enabled: true,
  // Generated and uploaded 19 Oct 2026 by scripts/generate-voice-previews.ts (keys are fixed by voice id).
  previews: previewKeys(id),
});

export const VOICE_CATALOG: VoiceCatalogEntry[] = [
  v('alloy', 'Alloy', ['neutral', 'clear'], 'neutral'),
  v('ash', 'Ash', ['warm', 'steady'], 'male'),
  v('ballad', 'Ballad', ['soft', 'reflective'], 'male'),
  v('coral', 'Coral', ['friendly', 'bright'], 'female'),
  v('echo', 'Echo', ['calm', 'male'], 'male'),
  v('fable', 'Fable', ['storyteller', 'expressive'], 'neutral'),
  v('onyx', 'Onyx', ['deep', 'authoritative'], 'male'),
  v('nova', 'Nova', ['energetic', 'female'], 'female'),
  v('sage', 'Sage', ['measured', 'wise'], 'female'),
  v('shimmer', 'Shimmer', ['light', 'gentle'], 'female'),
  v('verse', 'Verse', ['expressive', 'dramatic'], 'male'),
  v('marin', 'Marin', ['natural', 'warm'], 'female'),
  v('cedar', 'Cedar', ['grounded', 'deep'], 'male'),
  // Sprint 5 Task 8 Part A voices: the same two voices with the direction line that was sampled.
  v('ballad-documentary', 'Ballad (documentary)', ['documentary', 'soft', 'reflective'], 'male', { providerVoiceId: 'ballad', defaultDirection: DOCUMENTARY }),
  v('marin-documentary', 'Marin (documentary)', ['documentary', 'natural', 'warm'], 'female', { providerVoiceId: 'marin', defaultDirection: DOCUMENTARY }),
];

// Curated acoustic contrast pairing for secondary verbatim quote attribution.
// Male documentary narrators keep contrasting male voices by default unless speakerGender === 'female',
// avoiding accidental gender flips when male figures or documents are quoted over male imagery.
const PAIRED_QUOTE_VOICE_MAP: Record<string, string> = {
  alloy: 'cedar',
  ash: 'cedar',
  ballad: 'ash',
  'ballad-documentary': 'ash',
  coral: 'onyx',
  echo: 'cedar',
  fable: 'cedar',
  marin: 'echo',
  'marin-documentary': 'echo',
  nova: 'onyx',
  onyx: 'ash',
  sage: 'marin',
  shimmer: 'cedar',
  verse: 'ash',
  cedar: 'ash',
};

const GENDERED_QUOTE_PREFERENCES: Record<Exclude<VoiceGender, 'neutral'>, string[]> = {
  male: ['ash', 'cedar', 'echo', 'onyx', 'ballad'],
  female: ['sage', 'marin', 'coral', 'nova', 'shimmer'],
};

export function resolvePairedQuoteVoice(
  primaryVoiceId?: string,
  options?: { speakerGender?: VoiceGender },
): string {
  const enabled = VOICE_CATALOG.filter((e) => e.enabled);
  const byId = new Map(enabled.map((e) => [e.id, e]));
  const primaryProviderId = primaryVoiceId ? (byId.get(primaryVoiceId)?.providerVoiceId ?? primaryVoiceId) : undefined;
  const isDistinct = (entry: VoiceCatalogEntry | undefined): entry is VoiceCatalogEntry =>
    Boolean(entry && entry.id !== primaryVoiceId && entry.providerVoiceId !== primaryProviderId);

  const mapped = primaryVoiceId ? byId.get(PAIRED_QUOTE_VOICE_MAP[primaryVoiceId] ?? '') : undefined;

  if (options?.speakerGender && options.speakerGender !== 'neutral') {
    if (isDistinct(mapped) && mapped.voiceGender === options.speakerGender) {
      return mapped.id;
    }
    for (const id of GENDERED_QUOTE_PREFERENCES[options.speakerGender]) {
      const candidate = byId.get(id);
      if (isDistinct(candidate)) return candidate.id;
    }
  }

  if (isDistinct(mapped)) {
    return mapped.id;
  }
  const fallback = enabled.find((e) => isDistinct(e)) ?? enabled.find((e) => e.id !== primaryVoiceId);
  return fallback?.id ?? primaryVoiceId ?? 'alloy';
}

// The two fixed preview sentences: one sad, one hopeful (R10 Part B).
export const VOICE_PREVIEW_SENTENCES = {
  sad: 'The factory floors grew quiet, and nobody could say whether the company would survive.',
  hopeful: 'Slowly the shelves filled again, and the company found its way back.',
} as const;
