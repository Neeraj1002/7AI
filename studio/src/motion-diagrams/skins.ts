import type { EditorialCardPalette } from '../editorial-cards/types';
import {
  MOTION_DIAGRAM_DARK_PALETTE,
  resolveMotionDiagramTheme,
  type MotionDiagramSemanticTone,
  type MotionDiagramTone,
  type ResolvedMotionDiagramTheme,
} from './types';

export const VISUAL_SKIN_KEYS = [
  'warm-drafting-plate',
  'blueprint-force-slate',
  'halftone-editorial',
  'noir-dossier',
  'playful-papercraft',
] as const;

export type VisualSkinKey = (typeof VISUAL_SKIN_KEYS)[number];

export const DEFAULT_VISUAL_SKIN: VisualSkinKey = 'warm-drafting-plate';

export type StudioVisualSkinConfig = {
  key: VisualSkinKey;
  label: string;
  baseTone: MotionDiagramTone;
  palette: EditorialCardPalette;
  darkPalette: EditorialCardPalette;
  semanticLight: Record<MotionDiagramSemanticTone, string>;
  semanticDark: Record<MotionDiagramSemanticTone, string>;
  gridColor: string;
  gridOpacity: number;
  highlightHex: string;
  highlightAlpha: number;
  paperGrainOpacity: number;
  halftoneDots: boolean;
  halftoneColor: string;
  spotlightVignette: boolean;
  papercraftShadow: boolean;
  borderRadiusPx: number;
  plateBorderRadiusPx: number;
};

const WARM_DRAFTING_LIGHT: EditorialCardPalette = {
  bg: '#F6F2E9',
  surface: '#ECE5D6',
  text: '#1E293B',
  muted: '#475569',
  accent: '#1D4ED8',
  border: '#C7BFA9',
};

const WARM_SEMANTIC_LIGHT: Record<MotionDiagramSemanticTone, string> = {
  substrate: '#B8A992',
  fluid: '#0284C7',
  structure: '#334155',
  ambient: '#E5DEC9',
  accent: '#1D4ED8',
  danger: '#DC2626',
  neutral: '#64748B',
};

const WARM_SEMANTIC_DARK: Record<MotionDiagramSemanticTone, string> = {
  substrate: '#475569',
  fluid: '#0EA5E9',
  structure: '#CBD5E1',
  ambient: '#334155',
  accent: MOTION_DIAGRAM_DARK_PALETTE.accent,
  danger: '#F87171',
  neutral: '#94A3B8',
};

export const STUDIO_VISUAL_SKINS: Record<VisualSkinKey, StudioVisualSkinConfig> = {
  'warm-drafting-plate': {
    key: 'warm-drafting-plate',
    label: 'Warm Drafting Plate',
    baseTone: 'light',
    palette: WARM_DRAFTING_LIGHT,
    darkPalette: MOTION_DIAGRAM_DARK_PALETTE,
    semanticLight: WARM_SEMANTIC_LIGHT,
    semanticDark: WARM_SEMANTIC_DARK,
    gridColor: '#475569',
    gridOpacity: 0.11,
    highlightHex: '#F59E0B',
    highlightAlpha: 0.32,
    paperGrainOpacity: 0.04,
    halftoneDots: false,
    halftoneColor: '#1E293B',
    spotlightVignette: false,
    papercraftShadow: false,
    borderRadiusPx: 8,
    plateBorderRadiusPx: 10,
  },
  'blueprint-force-slate': {
    key: 'blueprint-force-slate',
    label: 'Blueprint Force Slate',
    baseTone: 'dark',
    palette: {
      bg: '#0B1633',
      surface: '#13234D',
      text: '#FAFCFF',
      muted: '#93C5FD',
      accent: '#FFD458',
      border: '#2A4380',
    },
    darkPalette: {
      bg: '#0B1633',
      surface: '#13234D',
      text: '#FAFCFF',
      muted: '#93C5FD',
      accent: '#FFD458',
      border: '#2A4380',
    },
    semanticLight: {
      substrate: '#334E88',
      fluid: '#38BDF8',
      structure: '#E2E8F0',
      ambient: '#1A3166',
      accent: '#FFD458',
      danger: '#FF917B',
      neutral: '#93C5FD',
    },
    semanticDark: {
      substrate: '#334E88',
      fluid: '#38BDF8',
      structure: '#E2E8F0',
      ambient: '#1A3166',
      accent: '#FFD458',
      danger: '#FF917B',
      neutral: '#93C5FD',
    },
    gridColor: '#38BDF8',
    gridOpacity: 0.14,
    highlightHex: '#FFD458',
    highlightAlpha: 0.28,
    paperGrainOpacity: 0.02,
    halftoneDots: false,
    halftoneColor: '#38BDF8',
    spotlightVignette: true,
    papercraftShadow: false,
    borderRadiusPx: 6,
    plateBorderRadiusPx: 8,
  },
  'halftone-editorial': {
    key: 'halftone-editorial',
    label: 'Halftone Editorial',
    baseTone: 'light',
    palette: {
      bg: '#F5F0E6',
      surface: '#EAE2D0',
      text: '#131313',
      muted: '#4B4B4B',
      accent: '#E11D48',
      border: '#131313',
    },
    darkPalette: {
      bg: '#141414',
      surface: '#222222',
      text: '#F5F0E6',
      muted: '#B5AEA0',
      accent: '#FACC15',
      border: '#444444',
    },
    semanticLight: {
      substrate: '#C5B8A0',
      fluid: '#0284C7',
      structure: '#131313',
      ambient: '#E6DEC8',
      accent: '#E11D48',
      danger: '#DC2626',
      neutral: '#525252',
    },
    semanticDark: {
      substrate: '#4A463F',
      fluid: '#38BDF8',
      structure: '#E5E0D5',
      ambient: '#292724',
      accent: '#FACC15',
      danger: '#FB7185',
      neutral: '#A3A3A3',
    },
    gridColor: '#131313',
    gridOpacity: 0.08,
    highlightHex: '#FACC15',
    highlightAlpha: 0.48,
    paperGrainOpacity: 0.045,
    halftoneDots: true,
    halftoneColor: '#131313',
    spotlightVignette: false,
    papercraftShadow: false,
    borderRadiusPx: 4,
    plateBorderRadiusPx: 6,
  },
  'noir-dossier': {
    key: 'noir-dossier',
    label: 'Noir Dossier',
    baseTone: 'dark',
    palette: {
      bg: '#090D16',
      surface: '#0F172A',
      text: '#E2E8F0',
      muted: '#94A3B8',
      accent: '#EF4444',
      border: '#334155',
    },
    darkPalette: {
      bg: '#090D16',
      surface: '#0F172A',
      text: '#E2E8F0',
      muted: '#94A3B8',
      accent: '#EF4444',
      border: '#334155',
    },
    semanticLight: {
      substrate: '#334155',
      fluid: '#38BDF8',
      structure: '#CBD5E1',
      ambient: '#162036',
      accent: '#EF4444',
      danger: '#EF4444',
      neutral: '#94A3B8',
    },
    semanticDark: {
      substrate: '#334155',
      fluid: '#38BDF8',
      structure: '#CBD5E1',
      ambient: '#162036',
      accent: '#EF4444',
      danger: '#EF4444',
      neutral: '#94A3B8',
    },
    gridColor: '#64748B',
    gridOpacity: 0.07,
    highlightHex: '#EF4444',
    highlightAlpha: 0.28,
    paperGrainOpacity: 0.02,
    halftoneDots: false,
    halftoneColor: '#94A3B8',
    spotlightVignette: true,
    papercraftShadow: false,
    borderRadiusPx: 6,
    plateBorderRadiusPx: 8,
  },
  'playful-papercraft': {
    key: 'playful-papercraft',
    label: 'Playful Papercraft',
    baseTone: 'light',
    palette: {
      bg: '#FFFBF2',
      surface: '#FEF3D6',
      text: '#1E293B',
      muted: '#64748B',
      accent: '#2563EB',
      border: '#E5D3B3',
    },
    darkPalette: {
      bg: '#1E1B2E',
      surface: '#2A2640',
      text: '#FFFBF2',
      muted: '#C4B5FD',
      accent: '#F59E0B',
      border: '#4C4470',
    },
    semanticLight: {
      substrate: '#D6B88D',
      fluid: '#10B981',
      structure: '#2563EB',
      ambient: '#FDE68A',
      accent: '#2563EB',
      danger: '#EF4444',
      neutral: '#64748B',
    },
    semanticDark: {
      substrate: '#6D5B8A',
      fluid: '#34D399',
      structure: '#60A5FA',
      ambient: '#3A325C',
      accent: '#F59E0B',
      danger: '#F87171',
      neutral: '#C4B5FD',
    },
    gridColor: '#D97706',
    gridOpacity: 0.07,
    highlightHex: '#F59E0B',
    highlightAlpha: 0.36,
    paperGrainOpacity: 0.03,
    halftoneDots: false,
    halftoneColor: '#2563EB',
    spotlightVignette: false,
    papercraftShadow: true,
    borderRadiusPx: 14,
    plateBorderRadiusPx: 16,
  },
};

export function resolveVisualSkinKey(skin?: VisualSkinKey | string | null): VisualSkinKey {
  if (skin && (VISUAL_SKIN_KEYS as readonly string[]).includes(skin)) {
    return skin as VisualSkinKey;
  }
  return DEFAULT_VISUAL_SKIN;
}

export function resolveStudioVisualSkin(skin?: VisualSkinKey | string | null): StudioVisualSkinConfig {
  return STUDIO_VISUAL_SKINS[resolveVisualSkinKey(skin)];
}

export function resolveSkinCardPalette(
  skin?: VisualSkinKey | string | null,
  override?: Partial<EditorialCardPalette> | null,
): EditorialCardPalette {
  const cfg = resolveStudioVisualSkin(skin);
  if (!override) return cfg.palette;
  return {
    bg: override.bg ?? cfg.palette.bg,
    surface: override.surface ?? cfg.palette.surface,
    text: override.text ?? cfg.palette.text,
    muted: override.muted ?? cfg.palette.muted,
    accent: override.accent ?? cfg.palette.accent,
    border: override.border ?? cfg.palette.border,
  };
}

export function resolveSkinMotionDiagramTheme(params: {
  skin?: VisualSkinKey | string | null;
  diagramTone?: MotionDiagramTone;
  paletteOverride?: Partial<EditorialCardPalette> | null;
}): {
  skin: StudioVisualSkinConfig;
  theme: ResolvedMotionDiagramTheme;
} {
  const hasExplicitSkin = Boolean(params.skin);
  const skinCfg = resolveStudioVisualSkin(params.skin);
  // When no explicit VisualSkin is passed (standalone tests), keep historical light/dark resolution
  // so standalone dark diagram fixtures render identically. When an explicit VisualSkin IS active,
  // lock diagram tone to skinCfg.baseTone so an ivory episode can never flip a random beat dark.
  if (skinCfg.key === 'warm-drafting-plate' && !hasExplicitSkin) {
    const mergedLight = params.paletteOverride
      ? resolveSkinCardPalette(skinCfg.key, params.paletteOverride)
      : undefined;
    return {
      skin: skinCfg,
      theme: resolveMotionDiagramTheme(params.diagramTone, mergedLight),
    };
  }

  const effectiveTone: MotionDiagramTone = hasExplicitSkin
    ? skinCfg.baseTone
    : skinCfg.baseTone === 'dark'
      ? 'dark'
      : params.diagramTone === 'dark'
        ? 'dark'
        : 'light';

  const basePalette = effectiveTone === 'dark' ? skinCfg.darkPalette : skinCfg.palette;
  const palette: EditorialCardPalette = params.paletteOverride
    ? {
        bg: params.paletteOverride.bg ?? basePalette.bg,
        surface: params.paletteOverride.surface ?? basePalette.surface,
        text: params.paletteOverride.text ?? basePalette.text,
        muted: params.paletteOverride.muted ?? basePalette.muted,
        accent: params.paletteOverride.accent ?? basePalette.accent,
        border: params.paletteOverride.border ?? basePalette.border,
      }
    : basePalette;

  const baseSemantic = effectiveTone === 'dark' ? skinCfg.semanticDark : skinCfg.semanticLight;
  return {
    skin: skinCfg,
    theme: {
      tone: effectiveTone,
      palette,
      semantic: {
        ...baseSemantic,
        accent: palette.accent,
      },
    },
  };
}
