import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CURATED_MUSIC_SPECS } from './manifest';
import {
  CURATED_SFX_SPECS,
  SFX_LIBRARY_DIR,
  SFX_LIBRARY_NORM_VERSION,
  computeSfxSpecHash,
  loadCuratedSfxEntries,
  pickSfxFromLibrary,
  validateSfxSpecPromptHygiene,
  type CuratedSfxEntry,
  type CuratedSfxReceipt,
} from './sfx-library';

const FORBIDDEN_CHANNEL_LITERALS_RE =
  /\b(NIYT|COLD_OPEN|START_TO_SHELF|MARGIN_AND_MOTIVE|CURB_TO_CREEK|Mexico City|Tenochtitlan|Panama|Netherlands)\b/i;

describe('curated preset-scoped SFX library (P3-T3)', () => {
  const tempDirs: string[] = [];

  afterAll(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces prompt hygiene (0 muffled adjectives, explicit durations, 90s instrumental music, 0 channel literals)', () => {
    expect(validateSfxSpecPromptHygiene(CURATED_SFX_SPECS)).toEqual([]);

    const explainerSfx = CURATED_SFX_SPECS.filter((s) => s.category === 'explainer');
    const kidsSfx = CURATED_SFX_SPECS.filter((s) => s.category === 'kids-explainer');
    expect(explainerSfx).toHaveLength(15);
    expect(kidsSfx).toHaveLength(12);
    expect(kidsSfx.every((s) => s.deferred === true)).toBe(true);

    for (const spec of CURATED_SFX_SPECS) {
      expect(spec.durationSeconds).toBeGreaterThan(0);
      expect(spec.prompt).not.toMatch(FORBIDDEN_CHANNEL_LITERALS_RE);
      expect(spec.license.toLowerCase()).toContain('monetised public use');
    }

    const explainerMusic = CURATED_MUSIC_SPECS.filter((m) => m.category === 'explainer');
    const kidsMusic = CURATED_MUSIC_SPECS.filter((m) => m.category === 'kids-explainer');
    expect(explainerMusic).toHaveLength(8);
    expect(kidsMusic).toHaveLength(8);
    expect(kidsMusic.every((m) => m.deferred === true)).toBe(true);

    for (const music of CURATED_MUSIC_SPECS) {
      expect(music.forceInstrumental).toBe(true);
      expect(music.musicLengthMs).toBe(90_000);
      expect(music.prompt).not.toMatch(FORBIDDEN_CHANNEL_LITERALS_RE);
      expect(music.license.toLowerCase()).toContain('monetised public use');
    }
  });

  it('ships all 15 normalized explainer SFX clips and valid receipts on disk', () => {
    const entries = loadCuratedSfxEntries({ libraryDir: SFX_LIBRARY_DIR });
    const explainerEntries = entries.filter((e) => e.category === 'explainer');
    expect(explainerEntries).toHaveLength(15);
    const specById = new Map(CURATED_SFX_SPECS.map((s) => [s.id, s]));
    for (const entry of explainerEntries) {
      const spec = specById.get(entry.id)!;
      expect(entry.availableOnDisk).toBe(true);
      expect(fs.existsSync(entry.filePath)).toBe(true);
      expect(entry.receipt).toBeDefined();
      expect(entry.receipt?.specHash).toBe(
        computeSfxSpecHash(spec, entry.receipt!.model, SFX_LIBRARY_NORM_VERSION),
      );
      expect(entry.receipt?.normVersion).toBe(SFX_LIBRARY_NORM_VERSION);
    }

    // Zero kids-explainer assets generated while moratorium is active
    const kidsEntries = entries.filter((e) => e.category === 'kids-explainer');
    expect(kidsEntries).toHaveLength(0);
  });

  it('selects preset-scoped SFX by kind & tags, rotates variants, and never leaks deferred presets', () => {
    const mapHit = pickSfxFromLibrary({
      presetKey: 'explainer',
      kind: 'card-tick',
      tags: ['map-route'],
      seed: 's1',
    });
    expect(mapHit?.id).toBe('exp-map-ping-01');

    const chartHit = pickSfxFromLibrary({
      presetKey: 'explainer',
      kind: 'card-tick',
      tags: ['stat-chart'],
      seed: 's1',
    });
    expect(chartHit?.id).toBe('exp-chart-pop-01');

    const aquiferHit = pickSfxFromLibrary({
      presetKey: 'explainer',
      kind: 'mechanism',
      tags: ['aquifer pore pressure'],
      seed: 's1',
    });
    expect(aquiferHit?.id).toBe('exp-water-drip-01');

    const valveHit = pickSfxFromLibrary({
      presetKey: 'explainer',
      kind: 'mechanism',
      tags: ['steel gate valve'],
      seed: 's1',
    });
    expect(valveHit?.id).toBe('exp-mechanical-latch-01');

    // Variant rotation with excludeIds
    const chime1 = pickSfxFromLibrary({
      presetKey: 'explainer',
      kind: 'chapter-slate',
      seed: 'ch-seed',
    });
    expect(chime1).not.toBeNull();
    const chime2 = pickSfxFromLibrary({
      presetKey: 'explainer',
      kind: 'chapter-slate',
      seed: 'ch-seed',
      excludeIds: [chime1!.id],
    });
    expect(chime2).not.toBeNull();
    expect(chime2!.id).not.toBe(chime1!.id);

    // Unpopulated preset returns null (fallback to live generateSfx), never kids-explainer
    const syntheticEntries: CuratedSfxEntry[] = [
      {
        ...CURATED_SFX_SPECS.find((s) => s.id === 'kids-chapter-chime-01')!,
        filePath: '/fake/kids.mp3',
        receiptPath: '/fake/kids.json',
        availableOnDisk: true,
      },
    ];
    expect(
      pickSfxFromLibrary({
        presetKey: 'explainer',
        kind: 'chapter-slate',
        entries: syntheticEntries,
      }),
    ).toBeNull();

    // Bespoke unmatched sfxHint returns null so caller falls back to live generateSfx
    expect(
      pickSfxFromLibrary({
        presetKey: 'explainer',
        kind: 'mechanism',
        sfxHint: 'vintage steam locomotive whistle',
      }),
    ).toBeNull();
  });

  it('maintains deterministic specHash and reads receipt metadata in loadCuratedSfxEntries', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-t3-sfx-lib-'));
    tempDirs.push(tmp);
    const spec = CURATED_SFX_SPECS.find((s) => s.id === 'exp-card-tick-01')!;
    const dir = path.join(tmp, spec.category);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${spec.id}.mp3`), Buffer.from('mock-mp3-bytes'));

    const hash1 = computeSfxSpecHash(spec);
    const hash2 = computeSfxSpecHash(spec);
    const hashModified = computeSfxSpecHash({ ...spec, durationSeconds: spec.durationSeconds + 0.2 });
    expect(hash1).toBe(hash2);
    expect(hashModified).not.toBe(hash1);

    const receipt: CuratedSfxReceipt = {
      id: spec.id,
      category: spec.category,
      kind: spec.kind,
      tags: [...spec.tags],
      specHash: hash1,
      prompt: spec.prompt,
      promptInfluence: spec.promptInfluence,
      durationSeconds: 0.48,
      model: 'eleven_text_to_sound_v2',
      seed: null,
      normVersion: SFX_LIBRARY_NORM_VERSION,
      license: spec.license,
      measuredLufs: -16.1,
      midBandMeanDb: -19.2,
      truePeakDb: -2.1,
      status: 'ok',
      retriesUsed: 0,
      creditsEstimated: 20,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(dir, `${spec.id}.json`), JSON.stringify(receipt, null, 2));

    const loaded = loadCuratedSfxEntries({ libraryDir: tmp, specs: [spec] });
    expect(loaded).toHaveLength(1);
    expect(loaded[0].durationSeconds).toBe(0.48);
    expect(loaded[0].receipt?.specHash).toBe(hash1);
  });
});
