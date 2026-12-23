// Path B P4-T3: pure logic behind the Path-B-only channel settings (Studio Essentials). The screens only render it.
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../studio/src/api/router';
import type { AutonomyMode } from '../../studio/src/channel-profile/schema';

export type { AutonomyMode };
type Outputs = inferRouterOutputs<AppRouter>;
export type Privacy = Outputs['channels']['get']['defaultPrivacyStatus'];
export type YoutubeCategories = Outputs['channels']['youtubeCategories'];

/** The Path B narrative style every channel is created with. Legacy presets stay readable on the server until P4-T5. */
export const PATH_B_PRESET = 'explainer';
/** The Path B visual source; the Visual Director picks the mix per beat. */
export const PATH_B_VISUAL_SOURCE = 'hybrid';

// ---------------------------------------------------------------------------------------------------------------------
// Autonomy: one selector instead of the Gate 1 / Gate 2 switches.

export type AutonomyChoice = 'single_gate' | 'two_gate' | 'autonomous_private';

export const AUTONOMY_CHOICES: readonly { value: AutonomyChoice; label: string; note: string }[] = [
  {
    value: 'single_gate',
    label: 'Single-Gate (Recommended)',
    note: 'Studio picks the angle and passes the script itself when research has no gaps and the critic finds nothing blocking. You approve the finished video.',
  },
  {
    value: 'two_gate',
    label: 'Two-Gate',
    note: 'You approve the script, then the finished video.',
  },
  {
    value: 'autonomous_private',
    label: 'Auto-Private',
    note: 'Same script rules as Single-Gate. Videos that pass review upload as Private for you to check; nothing is ever made public on its own.',
  },
];

export type GateState = {
  autonomyMode: AutonomyMode | null | undefined;
  gate1Enabled: boolean;
  gate2Enabled: boolean;
  privacy: Privacy;
};

/**
 * The choice the saved settings amount to, or 'legacy' for a gate combination the selector does not offer (e.g. Gate 1
 * switched off on an older channel). 'legacy' is shown as-is and is never rewritten unless the creator picks a mode.
 */
export function autonomyChoiceOf(s: GateState): AutonomyChoice | 'legacy' {
  const mode = s.autonomyMode ?? 'two_gate';
  if (!s.gate1Enabled) return 'legacy';
  if (mode === 'autonomous_private') return !s.gate2Enabled && s.privacy === 'private' ? 'autonomous_private' : 'legacy';
  if (!s.gate2Enabled) return 'legacy';
  return mode;
}

export type AutonomyPatch = {
  autonomyMode: AutonomyChoice;
  channel: { gate1Enabled: boolean; gate2Enabled: boolean; defaultPrivacyStatus?: 'private' };
};

/**
 * What picking a choice writes. Gate 1 always stays on: a calibrated mode passes it only through the server's own
 * safety checks (no research gaps, no blocking finding). Auto-Private is the server's Private-only rule (Gate 2 off is
 * only allowed with Private visibility), so it sets both together.
 */
export function autonomyPatch(choice: AutonomyChoice): AutonomyPatch {
  if (choice === 'autonomous_private') {
    return { autonomyMode: choice, channel: { gate1Enabled: true, gate2Enabled: false, defaultPrivacyStatus: 'private' } };
  }
  return { autonomyMode: choice, channel: { gate1Enabled: true, gate2Enabled: true } };
}

/** Visibility options the server will accept under the chosen autonomy (Auto-Private locks it to Private). */
export function visibilityLocked(choice: AutonomyChoice | 'legacy', gate2Enabled: boolean): boolean {
  return choice === 'autonomous_private' || !gate2Enabled;
}

export const LEGACY_AUTONOMY_NOTE =
  'This channel uses an older gate setup (one approval switched off). It keeps working as before until you pick a mode.';

// ---------------------------------------------------------------------------------------------------------------------
// YouTube category: human names, numeric ids stored.

export type CategoryOption = { value: string; label: string };

export function categoryOptions(list: YoutubeCategories | undefined, saved: string): CategoryOption[] {
  const base = (list?.categories ?? []).map((c) => ({ value: c.id, label: c.label }));
  const defaultLabel = base.find((c) => c.value === list?.defaultId)?.label;
  const options: CategoryOption[] = [{ value: '', label: defaultLabel ? `Default (${defaultLabel})` : 'Default' }, ...base];
  if (saved && !base.some((c) => c.value === saved)) options.push({ value: saved, label: `Custom id ${saved}` });
  return options;
}

export function categoryLabel(list: YoutubeCategories | undefined, saved: string): string {
  return categoryOptions(list, saved).find((o) => o.value === saved)?.label ?? (saved ? `Custom id ${saved}` : 'Default');
}

// ---------------------------------------------------------------------------------------------------------------------
// Narrative style & Tone guide.

export type SavedDirection = { preset: string; note: string } | null;

/** A saved non-Explainer preset (history, story-first, neutral, puzzle-reveal) is legacy: shown, then moved to Explainer on save. */
export function legacyPresetOf(saved: SavedDirection): string | null {
  return saved && saved.preset !== PATH_B_PRESET ? saved.preset : null;
}

/** Appends a legacy direction note to the Tone & Audience Guide, once, so neither value is lost. */
export function mergeNoteIntoGuide(guide: string, note: string): string {
  const n = note.trim();
  const g = guide.trim();
  if (!n) return guide;
  if (g.includes(n)) return guide;
  return g ? `${g}\n\n${n}` : n;
}

/**
 * Path B defaults applied to every saved profile: the Explainer narrative style (keeping the saved note unless the
 * creator merged it into the guide) and the hybrid visual source when none is stored. Every other key is untouched.
 */
export function withStudioDefaults(
  data: Record<string, unknown>,
  opts: { directionNote: string | null },
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  const note = opts.directionNote?.trim();
  out.direction = note ? { preset: PATH_B_PRESET, note } : { preset: PATH_B_PRESET };
  const visual = { ...((out.visual as Record<string, unknown> | undefined) ?? {}) };
  if (!visual.defaultSource) visual.defaultSource = PATH_B_VISUAL_SOURCE;
  out.visual = visual;
  return out;
}
