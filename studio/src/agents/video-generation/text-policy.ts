import { createHash } from 'node:crypto';
import { z } from 'zod';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';

export const TEXT_MODES = ['none', 'generated', 'overlay'] as const;
export type TextMode = (typeof TEXT_MODES)[number];

export const EDITORIAL_ROLES = [
  'none',
  'clue',
  'reveal',
  'clue_and_reveal',
  'evidence',
  'callout',
] as const;
export type EditorialRole = (typeof EDITORIAL_ROLES)[number];

export const ExactTextRequirementSchema = z.object({
  text: z.string().min(1).max(200),
  placement: z.enum(['top', 'middle', 'bottom', 'center', 'door', 'button', 'surface']).optional(),
  required: z.boolean().default(true),
  surfaceMaterial: z.string().max(120).optional(),
  // True only when the text must be physically part of the generated perspective/material
  // and cannot be represented as a deterministic 2D overlay.
  requiresInArtPerspective: z.boolean().optional(),
});
export type ExactTextRequirement = z.infer<typeof ExactTextRequirementSchema>;

export const ClueRevealPairSchema = z.object({
  pairId: z.string().min(1).max(80),
  role: z.enum(['clue', 'reveal']),
  minDwellMs: z.number().int().positive().optional(),
  // Optional intra-scene offset (ms from scene start) when a scene reveals its answer before its end.
  disclosureOffsetMs: z.number().int().nonnegative().optional(),
});
export type ClueRevealPair = z.infer<typeof ClueRevealPairSchema>;

export const SceneRequirementSchema = z.object({
  sceneId: z.string().min(1).max(80),
  criticalElements: z.array(z.string().min(1).max(200)).max(12).default([]),
  editorialRole: z.enum(EDITORIAL_ROLES).default('none'),
  exactText: z.array(ExactTextRequirementSchema).max(6).default([]),
  prohibitedElements: z.array(z.string().min(1).max(200)).max(12).default([]),
  textMode: z.enum(TEXT_MODES).default('none'),
  clueRevealPair: ClueRevealPairSchema.optional(),
});
export type SceneRequirement = z.infer<typeof SceneRequirementSchema>;

export type SceneRequirementInput = {
  sceneId: string;
  criticalElements?: string[];
  editorialRole?: EditorialRole;
  exactText?: Array<Omit<ExactTextRequirement, 'required'> & { required?: boolean }>;
  prohibitedElements?: string[];
  suggestedTextMode?: TextMode;
  clueRevealPair?: ClueRevealPair;
};

export type ChannelTextPolicyInput = {
  banGeneratedArtText?: boolean;
  banAllOnScreenText?: boolean;
  ambiguousTextRestriction?: string | null;
  presetDefaultTextMode?: TextMode;
};

export type TextPolicyConflict = {
  sceneId: string;
  reason: string;
  restriction: string;
};

export class TextPolicyConflictError extends NonTransientStageError {
  readonly conflicts: TextPolicyConflict[];
  constructor(conflicts: TextPolicyConflict[]) {
    super(
      `Text policy conflict before image generation: ${conflicts.map((c) => `${c.sceneId}: ${c.reason}`).join('; ')}`,
      undefined,
      { recoveryKind: 'policy_conflict', conflicts },
    );
    this.name = 'TextPolicyConflictError';
    this.conflicts = conflicts;
  }
}

export function isCriticalSceneRequirement(req?: Pick<SceneRequirement, 'editorialRole' | 'exactText'> | null): boolean {
  if (!req) return false;
  if (req.editorialRole && req.editorialRole !== 'none') return true;
  return (req.exactText ?? []).some((t) => t.required);
}

// Parses explicit channel-level text restrictions while keeping style, logos, watermarks,
// captions and unrelated safety rules individually scoped.
export function extractChannelTextRestrictions(params: {
  visualNegativePrompt?: string | null;
  scriptGuide?: string | null;
  safetyNegatives?: boolean;
}): ChannelTextPolicyInput {
  const combined = [params.visualNegativePrompt, params.scriptGuide].filter(Boolean).join('\n');
  const banAllOnScreenText =
    /\b(no|without|ban|forbid|never)\b[^.\n]{0,35}\b(all\s+on-?screen\s+text|on-?screen\s+text|text\s+anywhere\s+on\s+screen|any\s+text\s+on\s+screen)\b|\btext-?free\s+(only|video|channel)\b/i.test(
      combined,
    );
  const banGeneratedArtText =
    Boolean(params.safetyNegatives) ||
    /\b(no|without|ban|forbid|never)\b[^.\n]{0,35}\b(text|lettering|words)\s+(in|inside|on)\s+(generated\s+)?(art|images?|stills?|pictures?|illustrations?)\b|\bno\s+baked-?in\s+text\b/i.test(
      combined,
    );

  // An unqualified "no text" / "avoid text" / "never use text" that does not specify
  // generated-art-only vs all-on-screen is ambiguous when a scene requests text.
  const unqualified =
    !banAllOnScreenText &&
    !banGeneratedArtText &&
    /\b(no|avoid|without|never|ban|forbid)\b[^.\n]{0,20}\b(text|lettering)\b/i.test(combined);

  return {
    banAllOnScreenText,
    banGeneratedArtText,
    ambiguousTextRestriction: unqualified ? combined.trim() : null,
  };
}

export function resolveSceneTextPolicy(
  scene: SceneRequirementInput,
  channelPolicy: ChannelTextPolicyInput,
): { ok: true; requirement: SceneRequirement } | { ok: false; conflict: TextPolicyConflict } {
  const exactText = (scene.exactText ?? []).map((t) => ({
    ...t,
    required: t.required ?? true,
  }));
  const hasRequiredText = exactText.some((t) => t.required);
  const hasAnyText = exactText.length > 0;
  const editorialRole: EditorialRole = scene.editorialRole ?? 'none';

  // 1. Ambiguous restriction check before buying images when text permission could change.
  if (
    channelPolicy.ambiguousTextRestriction &&
    (hasAnyText || scene.suggestedTextMode === 'generated' || scene.suggestedTextMode === 'overlay')
  ) {
    return {
      ok: false,
      conflict: {
        sceneId: scene.sceneId,
        reason: 'Channel text restriction is ambiguous (does not distinguish generated-art lettering from deterministic overlay text)',
        restriction: channelPolicy.ambiguousTextRestriction,
      },
    };
  }

  // 2. Explicit ban on ALL on-screen text takes precedence over preset defaults and planner suggestions.
  if (channelPolicy.banAllOnScreenText) {
    if (hasRequiredText) {
      return {
        ok: false,
        conflict: {
          sceneId: scene.sceneId,
          reason: `Channel bans all on-screen text, but scene requires exact text (${exactText.filter((t) => t.required).map((t) => `"${t.text}"`).join(', ')})`,
          restriction: 'ban_all_on_screen_text',
        },
      };
    }
    return {
      ok: true,
      requirement: SceneRequirementSchema.parse({
        sceneId: scene.sceneId,
        criticalElements: scene.criticalElements ?? [],
        editorialRole,
        exactText: [],
        prohibitedElements: scene.prohibitedElements ?? [],
        textMode: 'none',
        ...(scene.clueRevealPair && { clueRevealPair: scene.clueRevealPair }),
      }),
    };
  }

  // 3. Determine whether material/perspective requires generated art vs deterministic overlay.
  const needsInArtPerspective = exactText.some(
    (t) => t.requiresInArtPerspective || t.placement === 'door' || t.placement === 'surface' || Boolean(t.surfaceMaterial),
  );

  // 4. Explicit ban on lettering in generated art (may permit overlay!).
  if (channelPolicy.banGeneratedArtText) {
    if (needsInArtPerspective && hasRequiredText) {
      return {
        ok: false,
        conflict: {
          sceneId: scene.sceneId,
          reason: `Channel bans lettering in generated art, but scene requires in-art perspective text (${exactText.map((t) => `"${t.text}"`).join(', ')})`,
          restriction: 'ban_generated_art_text',
        },
      };
    }
    const mode: TextMode = hasAnyText || scene.suggestedTextMode === 'overlay' ? 'overlay' : 'none';
    return {
      ok: true,
      requirement: SceneRequirementSchema.parse({
        sceneId: scene.sceneId,
        criticalElements: scene.criticalElements ?? [],
        editorialRole,
        exactText,
        prohibitedElements: scene.prohibitedElements ?? [],
        textMode: mode,
        ...(scene.clueRevealPair && { clueRevealPair: scene.clueRevealPair }),
      }),
    };
  }

  // 5. No channel text ban: resolve by material/perspective vs exact spelling/placement vs preset/planner.
  let resolvedMode: TextMode = channelPolicy.presetDefaultTextMode ?? 'none';
  if (hasAnyText) {
    if (needsInArtPerspective) {
      resolvedMode = 'generated';
    } else if (
      exactText.some((t) => t.placement === 'button' || t.placement === 'top' || t.placement === 'bottom' || t.placement === 'middle' || t.placement === 'center')
    ) {
      resolvedMode = 'overlay';
    } else {
      resolvedMode = scene.suggestedTextMode && scene.suggestedTextMode !== 'none' ? scene.suggestedTextMode : 'overlay';
    }
  } else if (scene.suggestedTextMode) {
    resolvedMode = scene.suggestedTextMode;
  }

  return {
    ok: true,
    requirement: SceneRequirementSchema.parse({
      sceneId: scene.sceneId,
      criticalElements: scene.criticalElements ?? [],
      editorialRole,
      exactText,
      prohibitedElements: scene.prohibitedElements ?? [],
      textMode: resolvedMode,
      ...(scene.clueRevealPair && { clueRevealPair: scene.clueRevealPair }),
    }),
  };
}

export function resolveAllScenePolicies(
  scenes: SceneRequirementInput[],
  channelPolicy: ChannelTextPolicyInput,
): SceneRequirement[] {
  const resolved: SceneRequirement[] = [];
  const conflicts: TextPolicyConflict[] = [];
  for (const scene of scenes) {
    const res = resolveSceneTextPolicy(scene, channelPolicy);
    if (res.ok) resolved.push(res.requirement);
    else conflicts.push(res.conflict);
  }
  if (conflicts.length > 0) {
    throw new TextPolicyConflictError(conflicts);
  }
  return resolved;
}

export function requirementFingerprint(req?: SceneRequirement | null): string {
  if (!req) return 'default';
  return createHash('sha256').update(JSON.stringify(req)).digest('hex').slice(0, 16);
}
