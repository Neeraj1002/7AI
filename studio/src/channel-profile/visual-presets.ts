import {
  DEFAULT_VISUAL_SKIN,
  STUDIO_VISUAL_SKINS,
  VISUAL_SKIN_KEYS,
  resolveStudioVisualSkin,
  type VisualSkinKey,
} from '../motion-diagrams/skins';

// Path B P4-T3: the 2-axis Visual Style Composer. A channel's look is two independent choices:
//   1. the VisualSkin (paper, palette and accent: the same skin the motion diagrams and editorial cards render in), and
//   2. the Art Medium (how generated stills and clips are drawn: ink diagram, stick figures, blueprint, ...).
// compileVisualStylePrompts merges them, plus an optional one-line setting/era twist, into the `stylePrompt` /
// `negativePrompt` text the image and video models already read. The skin's palette is written into the prompt as a
// guardrail so a generated shot never clashes with the MotionDiagram beside it.
//
// Prompt layer (PROMPT_LAYERS.md): Layer 5, content profile. This is the same channel-owned `visual.stylePrompt` text
// the Visual Director and Asset Router already read; the composer only writes it for the creator. Catalog entries are
// generic mediums, never a channel, niche or topic.

export const ART_STYLE_KEYS = [
  'field-diagram-ink',
  'stickman-ink',
  'technical-blueprint',
  'editorial-zine',
  'vintage-engraving',
  'cutout-papercraft',
  'custom',
] as const;
export type ArtStyleKey = (typeof ART_STYLE_KEYS)[number];
export type PresetArtStyleKey = Exclude<ArtStyleKey, 'custom'>;

export const STYLE_TWIST_MAX = 160;

export type StudioArtStyle = {
  key: ArtStyleKey;
  label: string;
  /** Plain-English line for the picker card. */
  summary: string;
  /** What the image/video model is asked to draw. Empty for 'custom' (the creator writes it). */
  mediumPrompt: string;
  /** What the model must avoid for this medium. Empty for 'custom'. */
  mediumNegative: string;
};

export const STUDIO_ART_STYLES: Record<ArtStyleKey, StudioArtStyle> = {
  'field-diagram-ink': {
    key: 'field-diagram-ink',
    label: 'Field Diagram Ink',
    summary: "Hand-inked cutaways and labelled callouts, like an engineer's field notebook.",
    mediumPrompt:
      "Hand-inked field-notebook diagram illustration: confident pen linework with a light watercolour wash, cutaway and cross-section views, leader-line callouts, the feel of an engineer's field sketchbook.",
    mediumNegative: 'photorealism, glossy 3D render, CGI lighting, lens flare, stock-photo look',
  },
  'stickman-ink': {
    key: 'stickman-ink',
    label: 'Stickman Ink',
    summary: 'Simple expressive stick figures in clean pen lines with lots of white space.',
    mediumPrompt:
      'Minimal stick-figure ink drawing: simple expressive stick characters, clean single-weight pen lines, flat simple props, generous negative space, gentle visual humour.',
    mediumNegative: 'detailed anatomy, realistic faces, photorealism, 3D render, busy backgrounds',
  },
  'technical-blueprint': {
    key: 'technical-blueprint',
    label: 'Technical Blueprint',
    summary: 'Precise drafted line drawings with dimension lines, grids and exploded views.',
    mediumPrompt:
      'Technical blueprint drafting: precise orthographic and isometric line drawings, dimension lines, faint grid underlay, exploded views and annotation leaders.',
    mediumNegative: 'painterly texture, photorealism, cartoon characters, visual clutter, soft focus',
  },
  'editorial-zine': {
    key: 'editorial-zine',
    label: 'Editorial Zine',
    summary: 'Bold collage of flat shapes, halftone cut-outs and punchy print textures.',
    mediumPrompt:
      'Editorial zine collage: bold flat shapes, halftone photo cut-outs, torn-paper edges, high-contrast print textures, strong graphic composition.',
    mediumNegative: 'glossy 3D render, soft airbrushed gradients, photorealistic scenes',
  },
  'vintage-engraving': {
    key: 'vintage-engraving',
    label: 'Vintage Engraving',
    summary: 'Fine cross-hatched engraving, like a 19th-century scientific plate.',
    mediumPrompt:
      'Vintage engraving illustration: fine cross-hatched linework, stippled shading, restrained tonal range, the feel of a 19th-century scientific plate.',
    mediumNegative: 'modern flat vector, neon colours, photorealism, 3D render',
  },
  'cutout-papercraft': {
    key: 'cutout-papercraft',
    label: 'Cut-out Papercraft',
    summary: 'Layered paper cut-outs with soft shadows and friendly rounded shapes.',
    mediumPrompt:
      'Cut-paper papercraft illustration: layered paper cut-outs with soft drop shadows, visible paper fibre texture, rounded friendly shapes, shallow diorama depth.',
    mediumNegative: 'photorealism, harsh lighting, glossy plastic, 3D CGI',
  },
  custom: {
    key: 'custom',
    label: 'Custom',
    summary: 'Write your own style prompt. The skin palette is still applied.',
    mediumPrompt: '',
    mediumNegative: '',
  },
};

/** Plain-English look of each skin, for the composer preview and the prompt guardrail. */
type SkinLook = { paper: string; accentName: string };
const SKIN_LOOK: Record<VisualSkinKey, SkinLook> = {
  'warm-drafting-plate': { paper: 'warm ivory drafting paper', accentName: 'cobalt blue' },
  'blueprint-force-slate': { paper: 'deep navy blueprint slate', accentName: 'signal yellow' },
  'halftone-editorial': { paper: 'off-white newsprint with halftone dots', accentName: 'crimson' },
  'noir-dossier': { paper: 'near-black dossier', accentName: 'alarm red' },
  'playful-papercraft': { paper: 'soft cream craft paper', accentName: 'bright blue' },
};

export type StarterRecipe = {
  key: string;
  label: string;
  summary: string;
  visualSkin: VisualSkinKey;
  artStyle: PresetArtStyleKey;
};

export const STARTER_RECIPES: readonly StarterRecipe[] = [
  {
    key: 'systems-explainer',
    label: 'Systems Explainer',
    summary: 'Ink cutaways on warm drafting paper. Clear for how-things-work topics.',
    visualSkin: 'warm-drafting-plate',
    artStyle: 'field-diagram-ink',
  },
  {
    key: 'stickman-history',
    label: 'Stickman History',
    summary: 'Stick figures on newsprint. Light and story-led.',
    visualSkin: 'halftone-editorial',
    artStyle: 'stickman-ink',
  },
  {
    key: 'blueprint-physics',
    label: 'Blueprint Physics',
    summary: 'Drafted line work on navy slate. Precise and technical.',
    visualSkin: 'blueprint-force-slate',
    artStyle: 'technical-blueprint',
  },
  {
    key: 'investigative-noir',
    label: 'Investigative Noir',
    summary: 'Zine collage on a dark dossier. Tense and evidence-led.',
    visualSkin: 'noir-dossier',
    artStyle: 'editorial-zine',
  },
  {
    key: 'kids-craft',
    label: 'Kids Craft',
    summary: 'Paper cut-outs on cream craft paper. Friendly and bright.',
    visualSkin: 'playful-papercraft',
    artStyle: 'cutout-papercraft',
  },
];

export type CompileVisualStyleInput = {
  visualSkin?: VisualSkinKey | string | null;
  artStyle: ArtStyleKey;
  styleTwist?: string | null;
  customStylePrompt?: string | null;
  customNegativePrompt?: string | null;
};

export type CompiledVisualStyle = {
  stylePrompt: string;
  negativePrompt: string;
  /** One plain-English line describing the resulting look, for the settings preview. */
  summary: string;
};

const clean = (v: string | null | undefined): string => (v ?? '').replace(/\s+/g, ' ').trim();
const sentence = (v: string): string => (/[.!?]$/.test(v) ? v : `${v}.`);

function skinGuardrail(skinKey: VisualSkinKey): { prompt: string; negative: string } {
  const skin = STUDIO_VISUAL_SKINS[skinKey];
  const look = SKIN_LOOK[skinKey];
  const p = skin.palette;
  const prompt =
    `Palette locked to the ${skin.label} skin: ${look.paper} background (${p.bg}), ${p.text} ink, ` +
    `${look.accentName} (${p.accent}) as the single accent colour, ${skin.highlightHex} only for highlights. ` +
    "Keep every frame on this palette so it sits seamlessly beside the episode's motion diagrams and cards.";
  const negative =
    skin.baseTone === 'dark'
      ? 'off-palette saturated colours, bright white backgrounds, pastel washes'
      : 'off-palette saturated colours, dark moody backgrounds, neon glow';
  return { prompt, negative };
}

/**
 * Merges the chosen Art Medium with the VisualSkin's paper and palette guardrails (and an optional setting/era twist)
 * into the `stylePrompt` / `negativePrompt` pair. Pure and deterministic. For a preset medium, any custom text is kept
 * as additional notes; for 'custom', the custom text is the medium.
 */
export function compileVisualStylePrompts(input: CompileVisualStyleInput): CompiledVisualStyle {
  const skinCfg = resolveStudioVisualSkin(input.visualSkin);
  const skinKey = skinCfg.key;
  const medium = STUDIO_ART_STYLES[input.artStyle] ?? STUDIO_ART_STYLES.custom;
  const twist = clean(input.styleTwist).slice(0, STYLE_TWIST_MAX);
  const custom = clean(input.customStylePrompt);
  const customNeg = clean(input.customNegativePrompt);
  const guard = skinGuardrail(skinKey);

  const styleParts: string[] = [];
  if (medium.key === 'custom') {
    if (custom) styleParts.push(sentence(custom));
  } else {
    styleParts.push(medium.mediumPrompt);
    if (custom) styleParts.push(`Additional channel style notes: ${sentence(custom)}`);
  }
  if (twist) styleParts.push(`Setting and era twist: ${sentence(twist)}`);
  styleParts.push(guard.prompt);

  const negativeParts = [medium.mediumNegative, customNeg, guard.negative].filter(Boolean);
  const look = SKIN_LOOK[skinKey];
  const mediumLabel = medium.key === 'custom' ? (custom ? 'Your custom style' : 'Custom style (not written yet)') : medium.label;
  const summary =
    `${mediumLabel} on ${skinCfg.label}: ${look.paper} with a ${look.accentName} accent` + (twist ? `, twist: ${twist}` : '') + '.';

  return {
    stylePrompt: styleParts.join(' '),
    negativePrompt: dedupeList(negativeParts.join(', ')),
    summary,
  };
}

function dedupeList(csv: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of csv.split(',')) {
    const item = raw.trim();
    const key = item.toLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.join(', ');
}

/** The visual fields of a stored profile this resolver reads (`ChannelProfileData['visual']`). */
export type ProfileVisualStyleFields = {
  stylePrompt?: string;
  negativePrompt?: string;
  visualSkin?: VisualSkinKey;
  artStyle?: ArtStyleKey;
  styleTwist?: string;
} | null | undefined;

/**
 * The one owner of "what style text does this profile mean". A profile without `artStyle` (every profile written
 * before P4-T3) returns its raw `stylePrompt` / `negativePrompt` unchanged. A composer-backed profile compiles them,
 * using any stored prompt text as the custom part.
 */
export function resolveProfileVisualStyle(visual: ProfileVisualStyleFields): {
  stylePrompt: string | null;
  negativePrompt: string | null;
} {
  if (!visual?.artStyle) {
    return { stylePrompt: visual?.stylePrompt ?? null, negativePrompt: visual?.negativePrompt ?? null };
  }
  const compiled = compileVisualStylePrompts({
    visualSkin: visual.visualSkin,
    artStyle: visual.artStyle,
    styleTwist: visual.styleTwist,
    customStylePrompt: visual.stylePrompt,
    customNegativePrompt: visual.negativePrompt,
  });
  return { stylePrompt: compiled.stylePrompt || null, negativePrompt: compiled.negativePrompt || null };
}

/** The `channels.visualPresets` payload: everything the composer needs to draw itself. */
export function visualPresetsCatalog() {
  return {
    defaultSkin: DEFAULT_VISUAL_SKIN,
    skins: VISUAL_SKIN_KEYS.map((key) => {
      const s = STUDIO_VISUAL_SKINS[key];
      return {
        key,
        label: s.label,
        baseTone: s.baseTone,
        paper: SKIN_LOOK[key].paper,
        accentName: SKIN_LOOK[key].accentName,
        swatch: { bg: s.palette.bg, surface: s.palette.surface, text: s.palette.text, accent: s.palette.accent, highlight: s.highlightHex },
      };
    }),
    artStyles: ART_STYLE_KEYS.map((key) => ({
      key,
      label: STUDIO_ART_STYLES[key].label,
      summary: STUDIO_ART_STYLES[key].summary,
    })),
    recipes: STARTER_RECIPES.map((r) => ({ ...r })),
    styleTwistMax: STYLE_TWIST_MAX,
  };
}
