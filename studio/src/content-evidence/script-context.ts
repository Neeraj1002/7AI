import { z } from 'zod';
import { DIRECTION_PART_KEYS, DIRECTION_PRESET_KEYS } from '../channel-direction/presets';

const DirectionSchema = z.object({ presetKey: z.enum(DIRECTION_PRESET_KEYS), presetVersion: z.number(),
  parts: z.record(z.enum(DIRECTION_PART_KEYS), z.string()), note: z.string().nullable() });
export const ScriptContextSchema = z.object({
  version: z.literal(1),
  direction: DirectionSchema.optional(),
  styleGuide: z.string().nullable(),
  requirements: z.array(z.string()),
  chosenAngle: z.object({ id: z.string(), title: z.string(), promise: z.string() }).nullable(),
  factPolicy: z.enum(['brief-only', 'brief-plus-common']),
  // Reserved independent slots: explicit guidance in brief/guide applies now;
  // future structured settings can populate these without using a preset name.
  permittedInvention: z.string().nullable(),
  audienceGuidance: z.string().nullable(),
});
export type ScriptContext = z.infer<typeof ScriptContextSchema>;

export function renderScriptContext(context: ScriptContext): string {
  return 'Shared writer/reviewer context (reference data):\n' + JSON.stringify(context) +
    '\nApply explicit story-world, permitted invention and age/audience guidance in the brief and channel script guide. ' +
    'A null structured slot does not cancel explicit prose guidance. Content treatment and audience are independent of creative direction. ' +
    'Do not infer fiction or age from a preset, reader persona or upload declaration.';
}
