import { z } from 'zod';
import { PACING_INTENTS, type PacingIntent } from '../agents/video-generation/pacing';

// Sprint 7 Task 3 (P12) — Structured Story Spine / Beat Sheet + Competing Hooks
// emitted before prose generation and consumed by Task 1 variable pacing.

export const StorySpineBeatSchema = z.object({
  beatIndex: z.number().int().min(0),
  openLoop: z.string().min(1),
  want: z.string().min(1),
  obstacle: z.string().min(1),
  turn: z.string().min(1),
  payoff: z.string().min(1),
  pacingIntent: z.enum(PACING_INTENTS),
  evidenceRef: z.string().optional(),
});
export type StorySpineBeat = z.infer<typeof StorySpineBeatSchema>;

export const StorySpineSchema = z.object({
  version: z.literal(1),
  competingHooks: z.array(z.string().min(1)).min(1).max(3),
  selectedHookIndex: z.number().int().min(0).max(2),
  beats: z.array(StorySpineBeatSchema).min(1),
});
export type StorySpine = z.infer<typeof StorySpineSchema>;

export function buildStorySpine(params: {
  topic: string;
  competingHooks?: string[];
  selectedHookIndex?: number;
  beats: Array<{
    openLoop: string;
    want: string;
    obstacle: string;
    turn: string;
    payoff: string;
    pacingIntent?: PacingIntent;
    evidenceRef?: string;
  }>;
}): StorySpine {
  const hooks = (params.competingHooks?.length ? params.competingHooks : [`Why ${params.topic} happened`]).slice(0, 3);
  const selectedHookIndex = Math.min(hooks.length - 1, Math.max(0, params.selectedHookIndex ?? 0));
  return StorySpineSchema.parse({
    version: 1,
    competingHooks: hooks,
    selectedHookIndex,
    beats: params.beats.map((b, i) => ({
      beatIndex: i,
      openLoop: b.openLoop,
      want: b.want,
      obstacle: b.obstacle,
      turn: b.turn,
      payoff: b.payoff,
      pacingIntent: b.pacingIntent ?? (i === 0 ? 'hook-fast' : i === params.beats.length - 1 ? 'reveal-hold' : 'standard'),
      ...(b.evidenceRef ? { evidenceRef: b.evidenceRef } : {}),
    })),
  });
}

export function renderStorySpineBlock(spine: StorySpine): string {
  const hook = spine.competingHooks[spine.selectedHookIndex] ?? spine.competingHooks[0];
  const beatLines = spine.beats.map(
    (b) =>
      `Beat ${b.beatIndex + 1} [${b.pacingIntent}]: openLoop=${JSON.stringify(b.openLoop)}, want=${JSON.stringify(b.want)}, obstacle=${JSON.stringify(b.obstacle)}, turn=${JSON.stringify(b.turn)}, payoff=${JSON.stringify(b.payoff)}${b.evidenceRef ? `, ref=${b.evidenceRef}` : ''}`,
  );
  return `Story spine (selected opening hook: ${JSON.stringify(hook)}):\n${beatLines.join('\n')}`;
}
