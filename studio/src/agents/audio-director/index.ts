import type { DirectionPresetKey } from '../../channel-direction/presets';
import {
  pickDistinctChapterTracks,
  pickSfxFromLibrary,
  type AudioBedTrack,
  type CuratedSfxEntry,
  type MoodTag,
} from '../../audio-bed';
import {
  resolveNarrationDirection,
  type ElevenLabsVoiceSettings,
  type MediaProvider,
  type SfxPromptKind,
  type TranscriptSegment,
} from '../../media';
import type {
  ProductionBible,
  StoryArchitecture,
  VisualPlan,
} from '../../types/production-bible';
import type { AudioSilenceWindow } from '../video-generation/audio-mix';
import type { ScriptChapter } from '../script-generation/long-form';

export type AudioArcStage = 'hook' | 'mechanism' | 'turning-point' | 'synthesis';

export type PronunciationHint = {
  term: string;
  spokenHint: string;
  reason: 'unit' | 'acronym' | 'proper-or-accented';
};

export type ChapterAudioDirection = {
  chapterIndex: number;
  title: string;
  arcStage: AudioArcStage;
  deliveryCue: string;
  voiceSettings: ElevenLabsVoiceSettings;
  gapBeforeSec: number;
  moodTag: MoodTag | 'none';
  bedTrack: AudioBedTrack | null;
  pronunciationHints: PronunciationHint[];
};

export type AudioDirectionPlan = {
  ttsProvider: MediaProvider;
  transcriptionProvider: MediaProvider;
  voice: string;
  chapters: ChapterAudioDirection[];
  summary: {
    moodSequence: Array<MoodTag | 'none'>;
    distinctBedTrackCount: number;
    pronunciationHintCount: number;
  };
};

export type SpeechGap = {
  startSec: number;
  endSec: number;
  durationSec: number;
};

export type SfxCandidateBeat = {
  beatId: string;
  chapterIndex: number;
  startSec: number;
  endSec: number;
  visualStrategy?: string;
  pacingIntent?: string;
  purpose?: string;
  spokenAnchor?: string;
  cardKind?: string;
  sfxHint?: string;
};

export type SfxCandidateChapterTransition = {
  chapterIndex: number;
  startSec: number;
  transitionIn?: 'hard-cut' | 'dip-to-black' | 'cross-dissolve';
  hasChapterSlateCard?: boolean;
};

export type ScheduledSfxCue = {
  assetId: string;
  kind: SfxPromptKind;
  timestampSec: number;
  gainDb: number;
  placement: 'speech-gap' | 'speech-ducked' | 'chapter-transition';
  reason: string;
  prompt: string;
  durationSeconds: number;
  filePath?: string;
  source?: 'library' | 'live';
};

const DEFAULT_MIN_COOLDOWN_SEC = 6;
const DEFAULT_MAX_CUES_PER_MINUTE = 4;
const MIN_SPEECH_GAP_SEC = 0.28;
const GAP_SNAP_WINDOW_SEC = 0.48;
const SPEECH_OVERLAP_DUCK_DB = -3;

const UNIT_EXPANSIONS: ReadonlyArray<{ pattern: RegExp; hint: string }> = [
  { pattern: /\bm³\/s\b|\bm3\/s\b/i, hint: 'cubic meters per second' },
  { pattern: /\bcm\/yr\b|\bcm\/year\b/i, hint: 'centimeters per year' },
  { pattern: /\bmm\/yr\b|\bmm\/year\b/i, hint: 'millimeters per year' },
  { pattern: /\bm\/s\b/i, hint: 'meters per second' },
  { pattern: /\bkm²\b|\bsq km\b/i, hint: 'square kilometers' },
  { pattern: /\bkPa\b/, hint: 'kilopascals' },
  { pattern: /\bMPa\b/, hint: 'megapascals' },
  { pattern: /\bGWh\b/, hint: 'gigawatt hours' },
  { pattern: /\bMWh\b/, hint: 'megawatt hours' },
  { pattern: /\bMW\b/, hint: 'megawatts' },
];

export function extractPronunciationHints(text: string): PronunciationHint[] {
  const hints: PronunciationHint[] = [];
  const seen = new Set<string>();

  for (const unit of UNIT_EXPANSIONS) {
    const m = text.match(unit.pattern);
    if (m && !seen.has(m[0])) {
      seen.add(m[0]);
      hints.push({ term: m[0], spokenHint: unit.hint, reason: 'unit' });
    }
  }

  // Non-ASCII / accented terms (e.g. place names or technical loanwords)
  const accentedMatches = text.match(/\b[A-Za-zÀ-ÖØ-öø-ÿ]*[À-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ-]*\b/g) ?? [];
  for (const term of accentedMatches) {
    if (seen.has(term)) continue;
    seen.add(term);
    hints.push({
      term,
      spokenHint: `Pronounce '${term}' cleanly with natural syllable stress.`,
      reason: 'proper-or-accented',
    });
  }

  // Uppercase technical acronyms (3-6 chars)
  const acronymMatches = text.match(/\b[A-Z]{3,6}\b/g) ?? [];
  for (const term of acronymMatches) {
    if (seen.has(term)) continue;
    seen.add(term);
    hints.push({
      term,
      spokenHint: `Speak '${term}' clearly as an acronym or institutional name.`,
      reason: 'acronym',
    });
  }

  return hints.slice(0, 8);
}

function classifyChapterArcStage(params: {
  chapterIndex: number;
  chapterCount: number;
  causalRole?: string;
  turn?: string;
  beatPurposes: string[];
}): AudioArcStage {
  if (params.chapterIndex === 0) return 'hook';
  const combined = `${params.causalRole ?? ''} ${params.turn ?? ''}`.toLowerCase();
  const hasRevealBeat = params.beatPurposes.some((p) => p === 'reveal' || p === 'clue');
  if (
    hasRevealBeat ||
    /\b(fail|collaps|turn|breach|revers|crisis|break|catastroph|limit|overwhelm|halt|shift)\b/.test(combined)
  ) {
    return 'turning-point';
  }
  if (params.chapterCount > 1 && params.chapterIndex === params.chapterCount - 1) {
    return 'synthesis';
  }
  return 'mechanism';
}

function voiceSettingsForArcStage(stage: AudioArcStage): ElevenLabsVoiceSettings {
  switch (stage) {
    case 'hook':
      return { stability: 0.42, similarityBoost: 0.78, style: 0.26, useSpeakerBoost: true, speed: 1.03 };
    case 'mechanism':
      return { stability: 0.58, similarityBoost: 0.80, style: 0.12, useSpeakerBoost: true, speed: 0.99 };
    case 'turning-point':
      return { stability: 0.40, similarityBoost: 0.78, style: 0.28, useSpeakerBoost: true, speed: 0.96 };
    case 'synthesis':
      return { stability: 0.55, similarityBoost: 0.80, style: 0.18, useSpeakerBoost: true, speed: 0.97 };
  }
}

function resolveChapterMood(params: {
  stage: AudioArcStage;
  chapterIndex: number;
  defaultMood: MoodTag | 'none';
  causalRole?: string;
  turn?: string;
  visualMood?: string;
}): MoodTag | 'none' {
  if (params.defaultMood === 'none') return 'none';
  const text = `${params.causalRole ?? ''} ${params.turn ?? ''}`.toLowerCase();

  if (params.stage === 'hook') {
    if (/\b(paradox|mystery|hidden|unknown|sink|puzzle|strange)\b/.test(text)) return 'mysterious';
    return params.defaultMood === 'calm' ? 'mysterious' : params.defaultMood;
  }
  if (params.stage === 'turning-point') {
    if (/\b(fix|solv|rebuild|success|recover|breakthrough)\b/.test(text)) return 'inspirational';
    return 'tense';
  }
  if (params.stage === 'synthesis') {
    if (/\b(?:fix|solv|engineer|prevent|protect|drain|barrier|lock|succeed|adapt|restor)[a-z]*\b/.test(text)) {
      return 'inspirational';
    }
    return 'calm';
  }
  if (params.chapterIndex % 2 === 1 && params.visualMood && params.visualMood !== 'none') {
    return (['upbeat', 'calm', 'mysterious', 'inspirational', 'tense'] as const).includes(
      params.visualMood as MoodTag,
    )
      ? (params.visualMood as MoodTag)
      : params.defaultMood;
  }
  return params.defaultMood;
}

/**
 * Plans per-chapter expressive voice delivery, ElevenLabs voice settings,
 * pronunciation hints, chapter-gap silences (>=0.8s so silence-dip triggers
 * fire cleanly), and mood-shifted multi-track music beds.
 */
export function planAudioDirection(params: {
  storyArchitecture?: StoryArchitecture;
  chapters: ScriptChapter[];
  visualPlan?: VisualPlan;
  presetKey?: DirectionPresetKey | string | null;
  defaultVoice?: string | null;
  defaultMoodTag?: MoodTag | 'none' | null;
  ttsProvider?: MediaProvider;
  transcriptionProvider?: MediaProvider;
  seed?: string;
}): AudioDirectionPlan {
  const ttsProvider: MediaProvider = params.ttsProvider ?? 'openai';
  const transcriptionProvider: MediaProvider = params.transcriptionProvider ?? ttsProvider;
  const voice = params.defaultVoice?.trim() || 'cedar';
  const baseMood: MoodTag | 'none' = params.defaultMoodTag ?? 'calm';
  const visualMood =
    typeof (params.visualPlan?.audioDirection as { audioLayer?: unknown } | undefined)?.audioLayer === 'string'
      ? String((params.visualPlan?.audioDirection as { audioLayer?: string }).audioLayer)
      : undefined;

  const chapterCount = params.chapters.length;
  const preliminary = params.chapters.map((chapter, ci) => {
    const arch = params.storyArchitecture?.chapters.find((c) => c.chapterIndex === ci) ?? params.storyArchitecture?.chapters[ci];
    const chapterBeats = (params.visualPlan?.beats ?? []).filter((b) => b.chapterIndex === ci);
    const beatPurposes = chapterBeats
      .map((b) => b.purpose ?? b.pacingIntent ?? '')
      .filter(Boolean);

    const arcStage = classifyChapterArcStage({
      chapterIndex: ci,
      chapterCount,
      causalRole: arch?.causalRole,
      turn: arch?.turn,
      beatPurposes,
    });

    const baseCue =
      resolveNarrationDirection({
        presetKey: params.presetKey ?? 'explainer',
        chapterIndex: ci,
        chapterCount,
        causalRole: `${arch?.causalRole ?? ''} ${arch?.turn ?? ''}`.trim(),
        scenePurposes: beatPurposes,
      }) ?? 'Clear, grounded documentary pacing.';

    const deliveryCue = arch?.turn
      ? `${baseCue} Highlight turn: ${arch.turn}`
      : baseCue;

    const voiceSettings = voiceSettingsForArcStage(arcStage);
    const gapBeforeSec =
      ci === 0 ? 0 : arcStage === 'turning-point' ? 1.1 : 0.85;
    const moodTag = resolveChapterMood({
      stage: arcStage,
      chapterIndex: ci,
      defaultMood: baseMood,
      causalRole: arch?.causalRole,
      turn: arch?.turn,
      visualMood,
    });
    const pronunciationHints = extractPronunciationHints(chapter.text);

    return {
      chapterIndex: ci,
      title: chapter.title,
      arcStage,
      deliveryCue,
      voiceSettings,
      gapBeforeSec,
      moodTag,
      pronunciationHints,
    };
  });

  const moodSequence = preliminary.map((c) => c.moodTag);
  const pickedTracks = pickDistinctChapterTracks({
    chapterMoods: moodSequence,
    seed: params.seed,
    presetKey: params.presetKey ?? undefined,
  });

  const chapters: ChapterAudioDirection[] = preliminary.map((c, ci) => ({
    ...c,
    bedTrack: pickedTracks[ci] ?? null,
  }));

  const distinctTrackIds = new Set(
    chapters
      .map((c) => c.bedTrack?.id ?? c.bedTrack?.label)
      .filter((v): v is string => Boolean(v)),
  );

  return {
    ttsProvider,
    transcriptionProvider,
    voice,
    chapters,
    summary: {
      moodSequence,
      distinctBedTrackCount: distinctTrackIds.size,
      pronunciationHintCount: chapters.reduce((sum, c) => sum + c.pronunciationHints.length, 0),
    },
  };
}

export function applyAudioDirectionToBible(
  bible: ProductionBible,
  plan: AudioDirectionPlan,
): ProductionBible {
  if (!bible.visualPlan) return bible;
  return {
    ...bible,
    visualPlan: {
      ...bible.visualPlan,
      audioDirection: {
        ...bible.visualPlan.audioDirection,
        ttsProvider: plan.ttsProvider,
        transcriptionProvider: plan.transcriptionProvider,
        voice: plan.voice,
        moodSequence: plan.summary.moodSequence,
        distinctBedTrackCount: plan.summary.distinctBedTrackCount,
        chapters: plan.chapters.map((c) => ({
          chapterIndex: c.chapterIndex,
          title: c.title,
          arcStage: c.arcStage,
          deliveryCue: c.deliveryCue,
          voiceSettings: c.voiceSettings,
          gapBeforeSec: c.gapBeforeSec,
          moodTag: c.moodTag,
          bedTrackId: c.bedTrack?.id ?? c.bedTrack?.label ?? null,
          pronunciationHints: c.pronunciationHints,
        })),
      },
    },
  };
}

export function findSpeechGaps(
  words: ReadonlyArray<TranscriptSegment>,
  minGapSec = MIN_SPEECH_GAP_SEC,
): SpeechGap[] {
  if (words.length < 2) return [];
  const sorted = [...words]
    .filter((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.endMs >= w.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const gaps: SpeechGap[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prevEnd = sorted[i - 1].endMs / 1000;
    const nextStart = sorted[i].startMs / 1000;
    const dur = nextStart - prevEnd;
    if (dur >= minGapSec) {
      gaps.push({
        startSec: Number(prevEnd.toFixed(3)),
        endSec: Number(nextStart.toFixed(3)),
        durationSec: Number(dur.toFixed(3)),
      });
    }
  }
  return gaps;
}

function isInsideActiveSpeech(tSec: number, words: ReadonlyArray<TranscriptSegment>): boolean {
  return words.some((w) => {
    const s = w.startMs / 1000 - 0.04;
    const e = w.endMs / 1000 + 0.04;
    return tSec >= s && tSec <= e;
  });
}

function isSuppressedBySilenceWindow(
  tSec: number,
  kind: SfxPromptKind,
  windows?: AudioSilenceWindow[],
): boolean {
  if (!windows || windows.length === 0) return false;
  if (kind === 'chapter-slate') {
    return windows.some((w) => tSec >= w.startSec - 0.05 && tSec < w.endSec - 0.05);
  }
  return windows.some((w) => tSec >= w.startSec - 0.05 && tSec <= w.endSec + 0.05);
}

function sfxPromptForKind(kind: SfxPromptKind, beat?: SfxCandidateBeat): {
  assetId: string;
  prompt: string;
  baseGainDb: number;
  durationSeconds: number;
} {
  if (beat?.sfxHint?.trim()) {
    return {
      assetId: `sfx-${kind}-custom`,
      prompt: beat.sfxHint.trim(),
      baseGainDb: kind === 'chapter-slate' ? -10 : kind === 'reveal-swell' || kind === 'card-tick' ? -11 : -12,
      durationSeconds: kind === 'card-tick' ? 0.6 : kind === 'chapter-slate' ? 0.8 : 1.0,
    };
  }
  switch (kind) {
    case 'chapter-slate':
      return {
        assetId: 'sfx-chapter-slate',
        prompt: 'Clean warm wooden marimba chime with crisp harmonic decay, dry documentary chapter transition',
        baseGainDb: -10,
        durationSeconds: 0.8,
      };
    case 'reveal-swell':
      return {
        assetId: 'sfx-reveal-swell',
        prompt: 'Warm ascending harmonic swell with crisp mid-range presence, dry documentary reveal cue, no sub-bass rumble',
        baseGainDb: -11,
        durationSeconds: 1.3,
      };
    case 'mechanism':
      return {
        assetId: 'sfx-mechanism',
        prompt: `Crisp close-mic mechanical engineering Foley cue: ${(beat?.spokenAnchor ?? 'precision valve movement').slice(0, 80)}`,
        baseGainDb: -12,
        durationSeconds: 0.9,
      };
    case 'ambient-transition':
      return {
        assetId: 'sfx-ambient-transition',
        prompt: 'Clean smooth band-passed air wipe transition whoosh with crisp mid-frequency breeze, dry studio mix',
        baseGainDb: -12,
        durationSeconds: 0.8,
      };
    case 'card-tick':
    default:
      return {
        assetId: 'sfx-card-tick',
        prompt: 'Crisp dry mechanical drafting tap and fine paper flick, editorial UI click, close-mic studio recording',
        baseGainDb: -11,
        durationSeconds: 0.5,
      };
  }
}

/**
 * Schedules curated SFX cues (<= 4 cues/min, >= 6s cooldown) synced to chapter transitions,
 * editorial cards, and mechanism/reveal beats. Resolves preset-scoped library clips first ($0.00),
 * falling back to live SFX generation only when no library entry matches.
 */
export function scheduleSpeechAwareSfxCues(params: {
  words: ReadonlyArray<TranscriptSegment>;
  beats: SfxCandidateBeat[];
  chapterTransitions: SfxCandidateChapterTransition[];
  silenceWindows?: AudioSilenceWindow[];
  totalDurationSec: number;
  minCooldownSec?: number;
  maxCuesPerMinute?: number;
  presetKey?: DirectionPresetKey | string | null;
  seed?: string;
  sfxLibraryDir?: string;
  sfxLibraryEntries?: CuratedSfxEntry[];
}): ScheduledSfxCue[] {
  const minCooldown = params.minCooldownSec ?? DEFAULT_MIN_COOLDOWN_SEC;
  const maxCues = Math.max(
    1,
    Math.floor((Math.max(1, params.totalDurationSec) / 60) * (params.maxCuesPerMinute ?? DEFAULT_MAX_CUES_PER_MINUTE)),
  );
  const gaps = findSpeechGaps(params.words);

  type Candidate = {
    kind: SfxPromptKind;
    timestampSec: number;
    beat?: SfxCandidateBeat;
    reason: string;
    priority: number;
  };
  const candidates: Candidate[] = [];

  for (const ch of params.chapterTransitions) {
    if (ch.chapterIndex <= 0) continue;
    if (ch.transitionIn === 'dip-to-black' || ch.transitionIn === 'cross-dissolve' || ch.hasChapterSlateCard) {
      candidates.push({
        kind: 'chapter-slate',
        timestampSec: ch.startSec,
        reason: `chapter ${ch.chapterIndex + 1} transition`,
        priority: 3,
      });
    }
  }

  for (const beat of params.beats) {
    if (beat.visualStrategy === 'editorial-card') {
      candidates.push({
        kind: 'card-tick',
        timestampSec: beat.startSec + 0.08,
        beat,
        reason: `editorial-card ${beat.beatId}`,
        priority: 2,
      });
    } else if (beat.pacingIntent === 'reveal-hold' || beat.purpose === 'reveal') {
      candidates.push({
        kind: 'reveal-swell',
        timestampSec: beat.startSec,
        beat,
        reason: `reveal beat ${beat.beatId}`,
        priority: 2,
      });
    } else if (beat.visualStrategy === 'generative-video') {
      candidates.push({
        kind: 'mechanism',
        timestampSec: beat.startSec,
        beat,
        reason: `mechanism motion ${beat.beatId}`,
        priority: 1,
      });
    }
  }

  candidates.sort((a, b) => a.timestampSec - b.timestampSec || b.priority - a.priority);

  const accepted: ScheduledSfxCue[] = [];
  const lastIdByKind = new Map<SfxPromptKind, string>();
  let lastAcceptedSec = -Infinity;

  for (const c of candidates) {
    if (accepted.length >= maxCues) break;
    if (c.timestampSec < 0 || c.timestampSec >= params.totalDurationSec - 0.35) continue;

    let finalSec = c.timestampSec;
    let placement: ScheduledSfxCue['placement'] = c.kind === 'chapter-slate' ? 'chapter-transition' : 'speech-gap';

    if (c.kind !== 'chapter-slate') {
      const inSpeech = isInsideActiveSpeech(c.timestampSec, params.words);
      if (inSpeech) {
        const beatMin = c.beat ? c.beat.startSec : c.timestampSec - GAP_SNAP_WINDOW_SEC;
        const beatMax = c.beat ? c.beat.endSec - 0.25 : c.timestampSec + GAP_SNAP_WINDOW_SEC;
        const nearbyGap = gaps.find((g) => {
          const mid = g.startSec + Math.min(0.15, g.durationSec / 2);
          return (
            Math.abs(mid - c.timestampSec) <= GAP_SNAP_WINDOW_SEC &&
            mid >= beatMin &&
            mid <= beatMax
          );
        });
        if (nearbyGap) {
          finalSec = nearbyGap.startSec + 0.04;
          placement = 'speech-gap';
        } else {
          placement = 'speech-ducked';
        }
      } else {
        placement = 'speech-gap';
      }
    }

    if (isSuppressedBySilenceWindow(finalSec, c.kind, params.silenceWindows)) continue;
    if (finalSec - lastAcceptedSec < minCooldown) continue;

    const beatTags = [
      c.beat?.cardKind,
      c.beat?.spokenAnchor,
      c.beat?.purpose,
      c.beat?.pacingIntent,
    ].filter((v): v is string => Boolean(v && v.trim()));
    const prevId = lastIdByKind.get(c.kind);
    const libraryHit = pickSfxFromLibrary({
      presetKey: params.presetKey ?? 'explainer',
      kind: c.kind,
      tags: beatTags,
      sfxHint: c.beat?.sfxHint,
      seed: `${params.seed ?? 'audio-director'}:${c.beat?.beatId ?? c.kind}:${accepted.length}`,
      excludeIds: prevId ? [prevId] : undefined,
      libraryDir: params.sfxLibraryDir,
      entries: params.sfxLibraryEntries,
    });

    if (libraryHit) {
      const gainDb =
        placement === 'speech-ducked'
          ? libraryHit.defaultGainDb + SPEECH_OVERLAP_DUCK_DB
          : libraryHit.defaultGainDb;
      accepted.push({
        assetId: libraryHit.id,
        kind: c.kind,
        timestampSec: Number(finalSec.toFixed(3)),
        gainDb,
        placement,
        reason: c.reason,
        prompt: libraryHit.prompt,
        durationSeconds: libraryHit.durationSeconds,
        filePath: libraryHit.filePath,
        source: 'library',
      });
      lastIdByKind.set(c.kind, libraryHit.id);
    } else {
      const spec = sfxPromptForKind(c.kind, c.beat);
      const gainDb = placement === 'speech-ducked' ? spec.baseGainDb + SPEECH_OVERLAP_DUCK_DB : spec.baseGainDb;
      accepted.push({
        assetId: spec.assetId,
        kind: c.kind,
        timestampSec: Number(finalSec.toFixed(3)),
        gainDb,
        placement,
        reason: c.reason,
        prompt: spec.prompt,
        durationSeconds: spec.durationSeconds,
        source: 'live',
      });
    }
    lastAcceptedSec = finalSec;
  }

  return accepted;
}
