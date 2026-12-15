import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config/paths';
import { resolveMediaPurpose, type SfxPromptKind } from '../media';

export const SFX_LIBRARY_DIR = path.resolve(DATA_DIR, 'sfx-library');
export const SFX_LIBRARY_NORM_VERSION = 1;

export const LICENSE_ELEVENLABS_SFX_COMMERCIAL =
  'ElevenLabs paid tier commercial license: cleared for monetised public use; no attribution required';

export const FORBIDDEN_SFX_ADJECTIVES_RE = /\b(subtle|restrained|understated|low)\b/i;

export type CuratedSfxCategory = 'explainer' | 'kids-explainer';

export type CuratedSfxSpec = {
  id: string;
  category: CuratedSfxCategory;
  presetKeys: readonly string[];
  kind: SfxPromptKind;
  tags: readonly string[];
  durationSeconds: number;
  promptInfluence: number;
  prompt: string;
  defaultGainDb: number;
  license: string;
  deferred?: boolean;
};

export type CuratedSfxReceipt = {
  id: string;
  category: CuratedSfxCategory;
  kind: SfxPromptKind;
  tags: string[];
  specHash: string;
  prompt: string;
  promptInfluence: number;
  durationSeconds: number;
  model: string;
  seed: number | null;
  normVersion: number;
  license: string;
  measuredLufs: number | null;
  midBandMeanDb: number | null;
  truePeakDb: number | null;
  status: 'ok' | 'needs_human_audition';
  retriesUsed: number;
  creditsEstimated: number;
  createdAt: string;
};

export type CuratedSfxEntry = CuratedSfxSpec & {
  filePath: string;
  receiptPath: string;
  availableOnDisk: boolean;
  receipt?: CuratedSfxReceipt;
};

export const CURATED_SFX_SPECS: readonly CuratedSfxSpec[] = [
  // Pack A — ACTIVE (`explainer`)
  {
    id: 'exp-chapter-chime-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'chapter-slate',
    tags: ['chapter-slate', 'chime', 'marimba'],
    durationSeconds: 0.8,
    promptInfluence: 0.65,
    prompt:
      'Clean warm wooden marimba chime single note with crisp airy harmonic decay, bright mid-range presence, dry studio recording, documentary chapter transition cue, no sub-bass rumble',
    defaultGainDb: -10,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-chapter-chime-02',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'chapter-slate',
    tags: ['chapter-slate', 'chime', 'glass-bell'],
    durationSeconds: 0.8,
    promptInfluence: 0.65,
    prompt:
      'Crisp soft glass-bell harmonic ding with smooth short decay, warm mid-high clarity, dry close-mic studio recording, modern documentary section marker, no harsh metallic ring',
    defaultGainDb: -10,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-reveal-riser-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'reveal-swell',
    tags: ['reveal-swell', 'riser', 'shimmer'],
    durationSeconds: 1.3,
    promptInfluence: 0.65,
    prompt:
      'Clean bowed-glass and airy brushed-cymbal riser swell building smoothly into crisp shimmer, 400Hz to 4kHz mid-high presence, dry documentary reveal cue, no sub-bass drone',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-reveal-riser-02',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'reveal-swell',
    tags: ['reveal-swell', 'swell', 'harmonic'],
    durationSeconds: 1.4,
    promptInfluence: 0.65,
    prompt:
      'Warm ascending harmonic synth-pad and soft airy whoosh swell, clear mid-range tone peaking cleanly at the end, documentary reveal transition, dry studio mix, no deep bass rumble',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-card-tick-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'card-tick',
    tags: ['card-tick', 'editorial-card', 'click'],
    durationSeconds: 0.5,
    promptInfluence: 0.7,
    prompt:
      'Crisp dry mechanical drafting pencil tap and soft fine paper flick, clean high-frequency editorial UI click, close-mic studio recording, no reverb',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-card-tick-02',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'card-tick',
    tags: ['card-tick', 'editorial-card', 'toggle'],
    durationSeconds: 0.5,
    promptInfluence: 0.7,
    prompt:
      'Clean tactile analog toggle click on wood desk, crisp mid-high transient, minimalist infographic card pop sound, dry close-mic recording',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-map-ping-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'card-tick',
    tags: ['map-ping', 'map-route', 'map', 'route', 'card-tick'],
    durationSeconds: 0.6,
    promptInfluence: 0.65,
    prompt:
      'Clean crystalline radar map pin ping, focused mid-high tonal blip with tidy short tail, dry documentary cartography cue, no harsh beep',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-chart-pop-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'card-tick',
    tags: ['chart-pop', 'stat-chart', 'chart', 'stat', 'timeline', 'card-tick'],
    durationSeconds: 0.5,
    promptInfluence: 0.65,
    prompt:
      'Clean crisp hollow wood-block pop for animated data bar appearance, bright friendly mid-range transient, dry close-mic UI Foley',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-paper-slide-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'ambient-transition',
    tags: ['paper-slide', 'ambient-transition', 'split-compare'],
    durationSeconds: 0.7,
    promptInfluence: 0.65,
    prompt:
      'Crisp architectural blueprint sheet sliding swiftly across smooth drafting table, clean dry mid-high paper texture, close-mic studio Foley',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-air-whoosh-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'ambient-transition',
    tags: ['air-whoosh', 'ambient-transition', 'whoosh'],
    durationSeconds: 0.8,
    promptInfluence: 0.65,
    prompt:
      'Clean smooth band-passed air wipe transition whoosh, crisp mid-frequency breeze sweeping left to right, modern explainer motion cue, no heavy bass boom',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-earth-settle-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'earth', 'stone', 'soil', 'ground', 'clay', 'rock', 'gravel', 'sand', 'sink', 'subsidence'],
    durationSeconds: 1.1,
    promptInfluence: 0.6,
    prompt:
      'Clear close-mic shifting dry gravel, sand grains, and muted stone settling shift with crisp mid-frequency grit texture, realistic documentary geology Foley',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-water-flow-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'water', 'drain', 'tunnel', 'flow', 'pipe', 'canal', 'flood', 'surge'],
    durationSeconds: 1.2,
    promptInfluence: 0.6,
    prompt:
      'Clean close-mic rushing pressurized water surge through a smooth concrete pipe, bright mid-range splash texture, dry documentary engineering Foley',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-water-drip-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'water', 'aquifer', 'pore', 'leak', 'drip', 'drop'],
    durationSeconds: 0.7,
    promptInfluence: 0.65,
    prompt:
      'Crisp single resonant water drop and compact bubble pop inside hollow stone cavity, clear mid-high detail, dry close-mic Foley',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-mechanical-latch-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'valve', 'gate', 'steel', 'machine', 'lock', 'latch', 'pump', 'barrier'],
    durationSeconds: 0.7,
    promptInfluence: 0.65,
    prompt:
      'Crisp solid steel mechanical valve click and precise damped latch engage, clean industrial Foley with mid-range body, dry close-mic recording',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },
  {
    id: 'exp-electric-pulse-01',
    category: 'explainer',
    presetKeys: ['explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'power', 'grid', 'circuit', 'cable', 'electric', 'relay', 'voltage'],
    durationSeconds: 1.2,
    promptInfluence: 0.6,
    prompt:
      'Clean brief electrical relay click followed by tidy rising mid-frequency power-on hum, crisp technology explainer sound cue, no harsh static',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
  },

  // Pack B — DEFERRED (`kids-explainer`, blocked until post-P4-T1 moratorium lift)
  {
    id: 'kids-chapter-chime-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'chapter-slate',
    tags: ['chapter-slate', 'xylophone'],
    durationSeconds: 0.8,
    promptInfluence: 0.65,
    prompt:
      'Cheerful warm wooden xylophone ascending two-note chime, bright clean playful kids-show section transition, dry close-mic studio recording',
    defaultGainDb: -10,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-chapter-chime-02',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'chapter-slate',
    tags: ['chapter-slate', 'glockenspiel'],
    durationSeconds: 0.8,
    promptInfluence: 0.65,
    prompt:
      'Gentle bright glockenspiel arpeggio sparkle, friendly curious kids educational video marker, clean dry mix, no harsh treble',
    defaultGainDb: -10,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-reveal-riser-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'reveal-swell',
    tags: ['reveal-swell', 'kalimba', 'whistle'],
    durationSeconds: 1.1,
    promptInfluence: 0.65,
    prompt:
      'Playful upward soft slide-whistle and sparkling kalimba shimmer, lighthearted aha-moment discovery sound for kids explainer, clean dry studio audio',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-card-tick-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'card-tick',
    tags: ['card-tick', 'pop', 'bubble'],
    durationSeconds: 0.45,
    promptInfluence: 0.7,
    prompt:
      'Cheerful crisp hollow mouth-pop bubble UI sound, friendly kids animation card entrance, clean dry close-mic recording',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-sparkle-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'reveal-swell',
    tags: ['sparkle', 'magic', 'celesta'],
    durationSeconds: 0.8,
    promptInfluence: 0.65,
    prompt:
      'Warm delicate magical fairy chime twinkle on celesta, joyful kids science discovery accent, crisp airy mid-high presence, dry mix',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-boing-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'card-tick',
    tags: ['boing', 'motion', 'bounce'],
    durationSeconds: 0.6,
    promptInfluence: 0.65,
    prompt:
      'Friendly soft rubbery spring boing, gentle comedic kids animation bounce without harshness, clean dry close-mic Foley',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-page-turn-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'ambient-transition',
    tags: ['paper-slide', 'page-turn'],
    durationSeconds: 0.6,
    promptInfluence: 0.65,
    prompt:
      'Crisp friendly storybook hardcover page turning smoothly, warm close-mic studio Foley for kids visual storytelling',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-magic-whoosh-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'ambient-transition',
    tags: ['air-whoosh', 'whoosh'],
    durationSeconds: 0.7,
    promptInfluence: 0.65,
    prompt:
      'Light playful swish whoosh with tiny soft bell shimmer tail, friendly kids transition sound, bright mid-band clarity',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-question-ding-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'card-tick',
    tags: ['question', 'clue', 'ding'],
    durationSeconds: 0.6,
    promptInfluence: 0.65,
    prompt:
      'Friendly bouncy marimba double-tap question cue, curious kids quiz prompt tone, crisp dry studio recording',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-happy-tada-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'reveal-swell',
    tags: ['synthesis', 'payoff', 'tada'],
    durationSeconds: 1.0,
    promptInfluence: 0.65,
    prompt:
      'Short cheerful acoustic ukulele chord strum and bright glockenspiel sparkle, gentle celebratory kids explainer wrap-up cue, dry mix',
    defaultGainDb: -11,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-splash-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'water', 'nature', 'splash'],
    durationSeconds: 0.9,
    promptInfluence: 0.6,
    prompt:
      'Bright playful shallow water splash and happy bubbling plop, friendly kids nature explainer Foley, close-mic dry audio',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
  {
    id: 'kids-nature-rustle-01',
    category: 'kids-explainer',
    presetKeys: ['kids-explainer'],
    kind: 'mechanism',
    tags: ['mechanism', 'forest', 'animal', 'rustle'],
    durationSeconds: 0.9,
    promptInfluence: 0.6,
    prompt:
      'Crisp gentle leafy bush rustle with light cheerful twig snap, friendly kids outdoor discovery Foley, dry close-mic recording',
    defaultGainDb: -12,
    license: LICENSE_ELEVENLABS_SFX_COMMERCIAL,
    deferred: true,
  },
];

export function computeSfxSpecHash(
  spec: CuratedSfxSpec,
  model = resolveMediaPurpose('sfx').model,
  normVersion = SFX_LIBRARY_NORM_VERSION,
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        id: spec.id,
        category: spec.category,
        kind: spec.kind,
        prompt: spec.prompt,
        promptInfluence: Number(spec.promptInfluence.toFixed(2)),
        durationSeconds: Number(spec.durationSeconds.toFixed(2)),
        model,
        normVersion,
      }),
    )
    .digest('hex');
}

export function validateSfxSpecPromptHygiene(specs: readonly CuratedSfxSpec[] = CURATED_SFX_SPECS): string[] {
  const violations: string[] = [];
  for (const spec of specs) {
    const m = spec.prompt.match(FORBIDDEN_SFX_ADJECTIVES_RE);
    if (m) {
      violations.push(`${spec.id}: forbidden muffled adjective '${m[0]}' in prompt`);
    }
    if (!Number.isFinite(spec.durationSeconds) || spec.durationSeconds <= 0) {
      violations.push(`${spec.id}: durationSeconds must be positive`);
    }
  }
  return violations;
}

function deterministicIndex(seed: string, length: number): number {
  if (length <= 1) return 0;
  return crypto.createHash('sha256').update(seed).digest().readUInt32BE(0) % length;
}

function tokenizeTagValues(values: ReadonlyArray<string>): Set<string> {
  const tokens = new Set<string>();
  for (const val of values) {
    const trimmed = val.trim().toLowerCase();
    if (!trimmed) continue;
    tokens.add(trimmed);
    for (const part of trimmed.split(/[^a-z0-9]+/)) {
      if (part.length >= 2) tokens.add(part);
    }
  }
  return tokens;
}

function readReceiptSync(receiptPath: string): CuratedSfxReceipt | undefined {
  if (!fs.existsSync(receiptPath)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as CuratedSfxReceipt;
    if (!raw || typeof raw !== 'object' || typeof raw.specHash !== 'string') return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

export function loadCuratedSfxEntries(options?: {
  libraryDir?: string;
  includeUnavailable?: boolean;
  specs?: readonly CuratedSfxSpec[];
}): CuratedSfxEntry[] {
  const libraryDir = options?.libraryDir ?? SFX_LIBRARY_DIR;
  const specs = options?.specs ?? CURATED_SFX_SPECS;
  const entries: CuratedSfxEntry[] = [];

  for (const spec of specs) {
    const filePath = path.join(libraryDir, spec.category, `${spec.id}.mp3`);
    const receiptPath = path.join(libraryDir, spec.category, `${spec.id}.json`);
    let availableOnDisk: boolean;
    try {
      availableOnDisk = fs.statSync(filePath).size > 0;
    } catch {
      availableOnDisk = false;
    }
    if (!availableOnDisk && !options?.includeUnavailable) continue;

    const receipt = availableOnDisk ? readReceiptSync(receiptPath) : undefined;
    const measuredDuration =
      receipt?.durationSeconds && Number.isFinite(receipt.durationSeconds) && receipt.durationSeconds > 0
        ? receipt.durationSeconds
        : spec.durationSeconds;

    entries.push({
      ...spec,
      durationSeconds: measuredDuration,
      filePath,
      receiptPath,
      availableOnDisk,
      ...(receipt ? { receipt } : {}),
    });
  }

  return entries;
}

export type PickSfxOptions = {
  presetKey?: string | null;
  kind: SfxPromptKind;
  tags?: readonly string[];
  sfxHint?: string;
  seed?: string;
  excludeIds?: readonly string[];
  libraryDir?: string;
  entries?: readonly CuratedSfxEntry[];
};

const HINT_STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'onto',
  'over',
  'under',
  'near',
  'cue',
  'sound',
  'sfx',
]);

export function pickSfxFromLibrary(options: PickSfxOptions): CuratedSfxEntry | null {
  const sourceEntries = (
    options.entries ?? loadCuratedSfxEntries({ libraryDir: options.libraryDir })
  ).filter((e) => e.availableOnDisk);

  if (sourceEntries.length === 0) return null;

  const presetKey = options.presetKey?.trim() || undefined;
  let presetPool: CuratedSfxEntry[];
  if (presetKey) {
    const matched = sourceEntries.filter((e) => e.presetKeys.includes(presetKey));
    const untagged = sourceEntries.filter((e) => e.presetKeys.length === 0);
    presetPool = matched.length > 0 ? matched : untagged;
  } else {
    const untagged = sourceEntries.filter((e) => e.presetKeys.length === 0);
    presetPool = untagged.length > 0 ? untagged : sourceEntries.filter((e) => !e.deferred);
  }

  if (presetPool.length === 0) return null;

  const hintText = options.sfxHint?.trim();
  if (hintText) {
    const hintTokens = [...tokenizeTagValues([hintText])].filter(
      (tok) => tok.length >= 3 && !HINT_STOP_WORDS.has(tok),
    );
    const kindPool = presetPool.filter((e) => e.kind === options.kind);
    const searchPool = kindPool.length > 0 ? kindPool : presetPool;

    let bestScore = 0;
    const scored = searchPool.map((entry) => {
      const entryTokens = tokenizeTagValues([entry.id, entry.kind, ...entry.tags]);
      let score = 0;
      for (const tok of hintTokens) {
        if (entryTokens.has(tok)) score += 1;
      }
      if (score > bestScore) bestScore = score;
      return { entry, score };
    });

    if (bestScore === 0) {
      // Bespoke hint does not match any curated library entry — allow caller to fall back to live generateSfx.
      return null;
    }

    const bestMatches = scored.filter((s) => s.score === bestScore).map((s) => s.entry);
    const excluded = options.excludeIds?.length ? new Set(options.excludeIds) : null;
    const nonRepeating = excluded ? bestMatches.filter((e) => !excluded.has(e.id)) : bestMatches;
    const pool = nonRepeating.length > 0 ? nonRepeating : bestMatches;
    const idx = options.seed
      ? deterministicIndex(`${presetKey ?? 'default'}:${options.kind}:${hintText}:${options.seed}`, pool.length)
      : 0;
    return pool[idx] ?? null;
  }

  const kindMatches = presetPool.filter((e) => e.kind === options.kind);
  if (kindMatches.length === 0) return null;

  let candidates = kindMatches;
  if (options.tags && options.tags.length > 0) {
    const requestedTokens = tokenizeTagValues(options.tags);
    let bestScore = 0;
    const scored = kindMatches.map((entry) => {
      const entryTokens = tokenizeTagValues([entry.id, ...entry.tags]);
      let score = 0;
      for (const tok of requestedTokens) {
        if (entryTokens.has(tok)) score += 1;
      }
      if (score > bestScore) bestScore = score;
      return { entry, score };
    });
    if (bestScore > 0) {
      candidates = scored.filter((s) => s.score === bestScore).map((s) => s.entry);
    }
  }

  const excluded = options.excludeIds?.length ? new Set(options.excludeIds) : null;
  const nonRepeating = excluded ? candidates.filter((e) => !excluded.has(e.id)) : candidates;
  const pool = nonRepeating.length > 0 ? nonRepeating : candidates;

  const idx = options.seed
    ? deterministicIndex(`${presetKey ?? 'default'}:${options.kind}:${options.seed}`, pool.length)
    : 0;
  return pool[idx] ?? null;
}
