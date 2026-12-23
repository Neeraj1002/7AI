import { describe, expect, it } from 'vitest';
import {
  ART_STYLE_KEYS,
  STARTER_RECIPES,
  STUDIO_ART_STYLES,
  STYLE_TWIST_MAX,
  compileVisualStylePrompts,
  resolveProfileVisualStyle,
  visualPresetsCatalog,
} from './visual-presets';
import { ChannelProfileDataSchema } from './schema';
import { resolveChannelConfig } from './resolve';
import { STUDIO_VISUAL_SKINS, VISUAL_SKIN_KEYS } from '../motion-diagrams/skins';

describe('STUDIO_ART_STYLES catalog', () => {
  it('has the 6 mediums plus custom, each with a label and summary', () => {
    expect(ART_STYLE_KEYS).toEqual([
      'field-diagram-ink',
      'stickman-ink',
      'technical-blueprint',
      'editorial-zine',
      'vintage-engraving',
      'cutout-papercraft',
      'custom',
    ]);
    for (const key of ART_STYLE_KEYS) {
      expect(STUDIO_ART_STYLES[key].key).toBe(key);
      expect(STUDIO_ART_STYLES[key].label.length).toBeGreaterThan(0);
      expect(STUDIO_ART_STYLES[key].summary.length).toBeGreaterThan(0);
      if (key !== 'custom') expect(STUDIO_ART_STYLES[key].mediumPrompt.length).toBeGreaterThan(20);
    }
  });

  it('starter recipes point at real skins and preset mediums, with unique keys', () => {
    expect(STARTER_RECIPES.map((r) => r.label)).toEqual([
      'Systems Explainer',
      'Stickman History',
      'Blueprint Physics',
      'Investigative Noir',
      'Kids Craft',
    ]);
    expect(new Set(STARTER_RECIPES.map((r) => r.key)).size).toBe(STARTER_RECIPES.length);
    for (const r of STARTER_RECIPES) {
      expect(VISUAL_SKIN_KEYS).toContain(r.visualSkin);
      expect(ART_STYLE_KEYS).toContain(r.artStyle);
      expect(r.artStyle).not.toBe('custom');
    }
  });

  it('visualPresetsCatalog returns 5 skins with swatches, all mediums and the recipes', () => {
    const cat = visualPresetsCatalog();
    expect(cat.skins.map((s) => s.key)).toEqual([...VISUAL_SKIN_KEYS]);
    expect(cat.skins[0].swatch.bg).toBe(STUDIO_VISUAL_SKINS[VISUAL_SKIN_KEYS[0]].palette.bg);
    expect(cat.artStyles.map((a) => a.key)).toEqual([...ART_STYLE_KEYS]);
    expect(cat.recipes).toHaveLength(5);
    expect(cat.styleTwistMax).toBe(STYLE_TWIST_MAX);
  });
});

describe('compileVisualStylePrompts', () => {
  it('merges the medium with the skin palette guardrail', () => {
    const out = compileVisualStylePrompts({ visualSkin: 'blueprint-force-slate', artStyle: 'technical-blueprint' });
    const skin = STUDIO_VISUAL_SKINS['blueprint-force-slate'];
    expect(out.stylePrompt).toContain(STUDIO_ART_STYLES['technical-blueprint'].mediumPrompt);
    expect(out.stylePrompt).toContain(skin.palette.bg);
    expect(out.stylePrompt).toContain(skin.palette.accent);
    expect(out.stylePrompt).toContain('motion diagrams');
    expect(out.negativePrompt).toContain('painterly texture');
    // a dark skin forbids bright white backgrounds, a light one forbids dark moody ones
    expect(out.negativePrompt).toContain('bright white backgrounds');
    expect(compileVisualStylePrompts({ visualSkin: 'warm-drafting-plate', artStyle: 'stickman-ink' }).negativePrompt).toContain(
      'dark moody backgrounds',
    );
    expect(out.summary).toMatch(/^Technical Blueprint on Blueprint Force Slate/);
  });

  it('adds the optional twist, trimmed and capped', () => {
    const out = compileVisualStylePrompts({ visualSkin: 'noir-dossier', artStyle: 'editorial-zine', styleTwist: '  1970s   newsroom  ' });
    expect(out.stylePrompt).toContain('Setting and era twist: 1970s newsroom.');
    expect(out.summary).toContain('twist: 1970s newsroom');
    const long = compileVisualStylePrompts({ artStyle: 'stickman-ink', styleTwist: 'x'.repeat(500) });
    expect(long.stylePrompt).toContain(`twist: ${'x'.repeat(STYLE_TWIST_MAX)}.`);
    expect(long.stylePrompt).not.toContain('x'.repeat(STYLE_TWIST_MAX + 1));
  });

  it('custom mode uses the creator text as the medium and still applies the skin palette', () => {
    const out = compileVisualStylePrompts({
      visualSkin: 'playful-papercraft',
      artStyle: 'custom',
      customStylePrompt: 'chalkboard doodles',
      customNegativePrompt: 'photos',
    });
    expect(out.stylePrompt.startsWith('chalkboard doodles.')).toBe(true);
    expect(out.stylePrompt).toContain(STUDIO_VISUAL_SKINS['playful-papercraft'].palette.bg);
    expect(out.negativePrompt.startsWith('photos, ')).toBe(true);
    expect(out.summary).toMatch(/^Your custom style on Playful Papercraft/);
  });

  it('preset mode keeps custom text as additional notes and de-duplicates negatives', () => {
    const out = compileVisualStylePrompts({
      artStyle: 'vintage-engraving',
      customStylePrompt: 'sepia tint',
      customNegativePrompt: 'Photorealism, watermarks',
    });
    expect(out.stylePrompt).toContain('Additional channel style notes: sepia tint.');
    expect(out.negativePrompt.match(/photorealism/gi)).toHaveLength(1);
    expect(out.negativePrompt).toContain('watermarks');
  });

  it('unknown or missing skin falls back to the default skin', () => {
    const out = compileVisualStylePrompts({ visualSkin: 'nope', artStyle: 'cutout-papercraft' });
    expect(out.stylePrompt).toContain(STUDIO_VISUAL_SKINS['warm-drafting-plate'].palette.bg);
  });

  it('is deterministic', () => {
    const a = compileVisualStylePrompts({ visualSkin: 'halftone-editorial', artStyle: 'stickman-ink', styleTwist: 'Roman forum' });
    const b = compileVisualStylePrompts({ visualSkin: 'halftone-editorial', artStyle: 'stickman-ink', styleTwist: 'Roman forum' });
    expect(a).toEqual(b);
  });
});

describe('resolveProfileVisualStyle + schema backward compatibility', () => {
  it('a profile without artStyle keeps its raw prompts unchanged', () => {
    expect(resolveProfileVisualStyle({ stylePrompt: 'raw style', negativePrompt: 'raw neg', visualSkin: 'noir-dossier' })).toEqual({
      stylePrompt: 'raw style',
      negativePrompt: 'raw neg',
    });
    expect(resolveProfileVisualStyle(undefined)).toEqual({ stylePrompt: null, negativePrompt: null });
  });

  it('a composer-backed profile compiles at resolve time', () => {
    const cfg = resolveChannelConfig({
      profile: { visual: { visualSkin: 'warm-drafting-plate', artStyle: 'field-diagram-ink', styleTwist: 'harbour cranes' } },
    });
    expect(cfg.visualStylePrompt).toContain(STUDIO_ART_STYLES['field-diagram-ink'].mediumPrompt);
    expect(cfg.visualStylePrompt).toContain('harbour cranes');
    expect(cfg.visualNegativePrompt).toContain('photorealism');
  });

  it('historical profiles with legacy presets and Path A fields still parse', () => {
    const legacy = {
      direction: { preset: 'history', note: 'keep it calm' },
      script: { guide: 'g', targetSeconds: 45 },
      visual: { defaultSource: 'ai-stills', secondsPerStill: 4, stylePrompt: 's' },
      audio: { defaultMoodTag: 'calm' },
      packaging: { categoryId: '19' },
    };
    expect(ChannelProfileDataSchema.safeParse(legacy).success).toBe(true);
  });

  it('accepts artStyle and styleTwist, rejects unknown mediums and over-long twists', () => {
    expect(ChannelProfileDataSchema.safeParse({ visual: { artStyle: 'stickman-ink', styleTwist: 'Edo period' } }).success).toBe(true);
    expect(ChannelProfileDataSchema.safeParse({ visual: { artStyle: 'oil-painting' } }).success).toBe(false);
    expect(ChannelProfileDataSchema.safeParse({ visual: { styleTwist: 'x'.repeat(STYLE_TWIST_MAX + 1) } }).success).toBe(false);
  });
});
