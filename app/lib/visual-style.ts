// Path B P4-T3: pure logic of the 2-axis Visual Style Composer (VisualSkin x Art Medium). The catalog (skins, mediums,
// recipes) and the prompt text are the server's (channels.visualPresets / channels.compileVisualStyle); the app keeps no
// copy of any prompt word.
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../studio/src/api/router';
import type { ProfileForm } from './profile-form';

export type VisualPresets = inferRouterOutputs<AppRouter>['channels']['visualPresets'];
export type VisualRecipe = VisualPresets['recipes'][number];
export type CompileInput = inferRouterInputs<AppRouter>['channels']['compileVisualStyle'];

export const CUSTOM_ART_STYLE = 'custom';

/**
 * preset: a catalog medium is chosen. custom: the creator writes the medium. legacy: an older profile with a raw style
 * prompt and no medium (the server uses that prompt unchanged). unset: nothing chosen, platform defaults apply.
 */
export type ComposerMode = 'preset' | 'custom' | 'legacy' | 'unset';

export function composerMode(f: Pick<ProfileForm, 'artStyle' | 'stylePrompt'>): ComposerMode {
  if (f.artStyle === CUSTOM_ART_STYLE) return 'custom';
  if (f.artStyle) return 'preset';
  if (f.stylePrompt.trim()) return 'legacy';
  return 'unset';
}

export function effectiveSkin(f: Pick<ProfileForm, 'visualSkin'>, presets: VisualPresets | undefined): string {
  return f.visualSkin || presets?.defaultSkin || '';
}

export function matchingRecipe(presets: VisualPresets | undefined, f: Pick<ProfileForm, 'visualSkin' | 'artStyle'>): VisualRecipe | null {
  if (!presets || !f.artStyle) return null;
  const skin = effectiveSkin(f, presets);
  return presets.recipes.find((r) => r.visualSkin === skin && r.artStyle === f.artStyle) ?? null;
}

/** A recipe sets both axes at once; the twist and any custom notes stay as typed. */
export function applyRecipe(f: ProfileForm, recipe: Pick<VisualRecipe, 'visualSkin' | 'artStyle'>): ProfileForm {
  return { ...f, visualSkin: recipe.visualSkin, artStyle: recipe.artStyle };
}

/** The live-preview request, or null when no medium is chosen (nothing is compiled; older prompts apply unchanged). */
export function compileInputOf(f: ProfileForm): CompileInput | null {
  if (!f.artStyle) return null;
  const input: CompileInput = { artStyle: f.artStyle as CompileInput['artStyle'] };
  if (f.visualSkin) input.visualSkin = f.visualSkin as CompileInput['visualSkin'];
  if (f.styleTwist.trim()) input.styleTwist = f.styleTwist.trim();
  if (f.stylePrompt.trim()) input.customStylePrompt = f.stylePrompt.trim();
  if (f.negativePrompt.trim()) input.customNegativePrompt = f.negativePrompt.trim();
  return input;
}

/** Labels of the style text fields, which mean different things per mode (the main prompt in Custom, extra notes otherwise). */
export function stylePromptLabels(mode: ComposerMode): { style: string; negative: string; note: string } {
  if (mode === 'custom') {
    return { style: 'Custom style prompt', negative: 'Custom negative prompt', note: 'Your words are the medium; the skin palette is added for you.' };
  }
  if (mode === 'preset') {
    return { style: 'Extra style notes', negative: 'Extra things to avoid', note: 'Added after the chosen medium.' };
  }
  return { style: 'Style prompt', negative: 'Negative prompt', note: 'Used as written.' };
}

export const LEGACY_STYLE_NOTE =
  'This channel has a hand-written style prompt and no medium yet. It keeps applying as written. Pick a recipe or medium to use the composer; your prompt is kept as extra notes (clear it under Advanced if it clashes).';
