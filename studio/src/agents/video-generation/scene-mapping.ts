import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import { chapterSceneSlots } from './plan-long';
import { ProductionPlanSchema, validateEditorialPlanCards, type ProductionPlan, type VisualKind, type VisualSource } from './plan';
import type { EditorialCardSpec } from '../../editorial-cards';
import { isCriticalSceneRequirement, requirementFingerprint, type SceneRequirement } from './text-policy';
import type { TimedScene } from './long-render';

export class UnresolvedCriticalSceneError extends NonTransientStageError {
  readonly sceneId: string;
  readonly sceneIndex: number;
  readonly reason: string;
  constructor(params: { sceneId: string; sceneIndex: number; reason: string }) {
    super(
      `Unresolved critical scene ${params.sceneId} (index ${params.sceneIndex}): ${params.reason}. Completed work preserved; final render paused.`,
      undefined,
      { recoveryKind: 'unresolved_scene', sceneId: params.sceneId, sceneIndex: params.sceneIndex, reason: params.reason },
    );
    this.name = 'UnresolvedCriticalSceneError';
    this.sceneId = params.sceneId;
    this.sceneIndex = params.sceneIndex;
    this.reason = params.reason;
  }
}

export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

export function validateScenePlan(plan: ProductionPlan, chapters: Array<{ text: string }>): void {
  const parsed = ProductionPlanSchema.safeParse(plan);
  if (!parsed.success) throw new NonTransientStageError(`Invalid production plan: ${parsed.error.issues[0]?.message}`);
  validateEditorialPlanCards(plan, 'long');
  const scenes = plan.longScenes ?? [];
  if (!scenes.length) throw new NonTransientStageError('Long-form production plan has no scenes');
  let previous = -1;
  const counts = chapters.map(() => 0);
  scenes.forEach((scene, i) => {
    if (scene.chapterIndex < previous || scene.chapterIndex >= chapters.length) {
      throw new NonTransientStageError(`Scene ${i + 1} has an invalid chapter or order`);
    }
    counts[scene.chapterIndex]++;
    previous = scene.chapterIndex;
  });
  counts.forEach((count, ci) => {
    if (!count) throw new NonTransientStageError(`Chapter ${ci + 1} has no scenes`);
    if (!plan.sceneMeanings) return; // compatible legacy plans retain anchor matching
    const slots = chapterSceneSlots(chapters[ci].text, count);
    plan.sceneMeanings.scenes.filter(m => m.narrationSpan.chapterIndex === ci).forEach((m, slot) => {
      const scene = scenes.filter(s => s.chapterIndex === ci)[slot];
      if (m.narrationSpan.startWord !== slots[slot]?.startWord || m.narrationSpan.endWordExclusive !== slots[slot]?.endWordExclusive) {
        throw new NonTransientStageError(`Scene ${m.sceneId} narration span no longer matches the approved chapter`);
      }
      if (scene.words !== slots[slot].anchor) {
        throw new NonTransientStageError(`Scene ${m.sceneId} anchor no longer matches the approved chapter`);
      }
    });
  });
}

export type BoundSceneAsset = {
  sceneIndex: number;
  sceneId: string;
  imagePath: string;
  imageSha256: string;
  sourceSceneIndex: number;
  substituted: boolean;
  isCritical: boolean;
  visualKind?: VisualKind;
  stockVideoId?: string;
  stockFallbackReason?: string;
};

export async function bindSceneAssets(params: {
  sceneCount: number;
  imagePaths: string[];
  promptIndexes?: number[];
  sceneRequirements?: Array<SceneRequirement | undefined>;
  sceneIds?: string[];
  visualKinds?: VisualKind[];
  stockClips?: Array<{ sourceId: string; clipPath: string } | undefined>;
  stockFallbackReasons?: Array<string | undefined>;
}): Promise<BoundSceneAsset[]> {
  const source = new Array<number | undefined>(params.sceneCount).fill(undefined);
  const paths = new Array<string | undefined>(params.sceneCount).fill(undefined);
  const indexes = params.promptIndexes ?? params.imagePaths.map((_, i) => i);
  if (indexes.length !== params.imagePaths.length) throw new NonTransientStageError('Still prompt indexes do not match generated images');
  indexes.forEach((index, k) => {
    if (!Number.isInteger(index) || index < 0 || index >= params.sceneCount || paths[index]) {
      throw new NonTransientStageError('Still prompt indexes are duplicated or out of range');
    }
    paths[index] = params.imagePaths[k];
    source[index] = index;
  });

  // Sprint 6 Task 7: Check critical scenes BEFORE neighbour fallback.
  // Every scene with an editorial role or required exact text is critical: prohibit neighbour substitution
  // and mark unresolved before final render if its intended asset or authorized replacement is absent/invalid.
  const criticalFlags = Array.from({ length: params.sceneCount }, (_, i) =>
    isCriticalSceneRequirement(params.sceneRequirements?.[i]),
  );
  const idFor = (i: number) => params.sceneIds?.[i] ?? params.sceneRequirements?.[i]?.sceneId ?? `scene_${i}`;

  for (let i = 0; i < params.sceneCount; i += 1) {
    if (params.visualKinds?.[i] === 'stock-clip' && params.stockClips?.[i]?.clipPath && !criticalFlags[i]) {
      paths[i] = params.stockClips[i]!.clipPath;
      source[i] = i;
    }
    if (!criticalFlags[i]) continue;
    const p = paths[i];
    if (!p) {
      throw new UnresolvedCriticalSceneError({
        sceneId: idFor(i),
        sceneIndex: i,
        reason: 'intended asset is absent (neighbour substitution is prohibited for critical scenes)',
      });
    }
    try {
      const data = await fs.readFile(p);
      if (!data.length) {
        throw new UnresolvedCriticalSceneError({
          sceneId: idFor(i),
          sceneIndex: i,
          reason: 'intended asset file is empty',
        });
      }
    } catch (err) {
      if (err instanceof UnresolvedCriticalSceneError) throw err;
      throw new UnresolvedCriticalSceneError({
        sceneId: idFor(i),
        sceneIndex: i,
        reason: 'intended asset file cannot be read or is missing on disk',
      });
    }
  }

  // Ordinary (non-critical) scenes retain neighbour fallback behavior.
  for (let i = 1; i < paths.length; i++) if (!paths[i] && !criticalFlags[i]) { paths[i] = paths[i - 1]; source[i] = source[i - 1]; }
  for (let i = paths.length - 2; i >= 0; i--) if (!paths[i] && !criticalFlags[i]) { paths[i] = paths[i + 1]; source[i] = source[i + 1]; }
  if (paths.some(p => !p)) throw new NonTransientStageError('No usable generated still exists for the long-form plan');
  const hashes = new Map<string, string>();
  return Promise.all(paths.map(async (p, i) => {
    const imagePath = p!;
    let imageSha256 = hashes.get(imagePath);
    if (!imageSha256) { imageSha256 = sha256(await fs.readFile(imagePath)); hashes.set(imagePath, imageSha256); }
    return {
      sceneIndex: i,
      sceneId: idFor(i),
      imagePath,
      imageSha256,
      sourceSceneIndex: source[i]!,
      substituted: source[i] !== i,
      isCritical: criticalFlags[i],
      ...(params.visualKinds?.[i] ? { visualKind: params.visualKinds[i] } : {}),
      ...(params.stockClips?.[i]?.sourceId ? { stockVideoId: params.stockClips[i]!.sourceId } : {}),
      ...(params.stockFallbackReasons?.[i] ? { stockFallbackReason: params.stockFallbackReasons[i] } : {}),
    };
  }));
}

export type KeyMomentKind =
  | 'first_frame'
  | 'content_end'
  | 'outro_fade_start'
  | 'hook'
  | 'clue'
  | 'disclosure'
  | 'reveal'
  | 'before'
  | 'after'
  | 'overlay'
  | 'change';

export type KeyMoment = {
  kind: KeyMomentKind;
  sceneId: string;
  frameIndex: number;
  timestampSec: number;
  pairId?: string;
  label?: string;
  minDwellMs?: number;
  disclosureSec?: number;
  disclosureFrame?: number;
};

export type CutIdentity = {
  attemptNumber: number;
  videoPath: string;
  frameCount: number;
  durationSec: number;
  visualSource: VisualSource;
  videoKind: 'short' | 'long';
};

function clampFrame(frame: number, totalFrames: number): number {
  return Math.max(0, Math.min(totalFrames - 1, Math.floor(frame)));
}

function deriveSceneKeyMoments(params: {
  scenes: Array<{
    sceneId: string;
    startSec: number;
    endSec: number;
    frameStart: number;
    frameEndExclusive: number;
    textMode?: string;
    editorialRole?: string;
    exactText?: Array<{ text: string }>;
    clueRevealPair?: { pairId: string; role: 'clue' | 'reveal'; minDwellMs?: number; disclosureOffsetMs?: number };
    purpose?: string;
  }>;
  fps: number;
  outroFadeStartSec?: number | null;
}): {
  keyMoments: KeyMoment[];
  contentEndSec: number;
  contentEndFrameExclusive: number;
} {
  const totalFrames = params.scenes.reduce((acc, s) => Math.max(acc, s.frameEndExclusive), 0);
  const totalDurationSec = params.scenes[params.scenes.length - 1]?.endSec ?? 0;
  const contentEndSec =
    params.outroFadeStartSec !== undefined && params.outroFadeStartSec !== null
      ? Math.max(0, Math.min(totalDurationSec, params.outroFadeStartSec))
      : totalDurationSec;
  const contentEndFrameExclusive = Math.max(1, Math.min(totalFrames, Math.floor(contentEndSec * params.fps)));
  const lastContentFrame = clampFrame(contentEndFrameExclusive - 1, Math.max(1, totalFrames));
  const lastContentScene =
    params.scenes.find((s) => s.frameStart <= lastContentFrame && lastContentFrame < s.frameEndExclusive) ??
    params.scenes[params.scenes.length - 1];

  const moments: KeyMoment[] = [];
  if (params.scenes.length > 0) {
    moments.push({
      kind: 'first_frame',
      sceneId: params.scenes[0].sceneId,
      frameIndex: 0,
      timestampSec: 0,
      label: 'First decoded frame',
    });
    if (lastContentScene) {
      moments.push({
        kind: params.outroFadeStartSec !== undefined && params.outroFadeStartSec !== null ? 'outro_fade_start' : 'content_end',
        sceneId: lastContentScene.sceneId,
        frameIndex: lastContentFrame,
        timestampSec: Number((lastContentFrame / params.fps).toFixed(4)),
        label:
          params.outroFadeStartSec !== undefined && params.outroFadeStartSec !== null
            ? 'Last content frame before outro fade'
            : 'Last displayed content frame',
      });
    }
  }

  for (const scene of params.scenes) {
    const midFrame = clampFrame(Math.floor((scene.frameStart + scene.frameEndExclusive) / 2), Math.max(1, totalFrames));
    const midSec = Number((midFrame / params.fps).toFixed(4));
    if (scene.clueRevealPair) {
      const pair = scene.clueRevealPair;
      if (pair.role === 'clue') {
        moments.push({
          kind: 'clue',
          sceneId: scene.sceneId,
          frameIndex: scene.frameStart,
          timestampSec: Number((scene.frameStart / params.fps).toFixed(4)),
          pairId: pair.pairId,
          minDwellMs: pair.minDwellMs,
          label: `Clue (${pair.pairId})`,
        });
      } else {
        const offsetSec = (pair.disclosureOffsetMs ?? 0) / 1000;
        const disclosureSec = Math.min(scene.endSec, scene.startSec + offsetSec);
        const disclosureFrame = clampFrame(Math.round(disclosureSec * params.fps), Math.max(1, totalFrames));
        moments.push({
          kind: 'disclosure',
          sceneId: scene.sceneId,
          frameIndex: disclosureFrame,
          timestampSec: Number((disclosureFrame / params.fps).toFixed(4)),
          pairId: pair.pairId,
          disclosureSec: Number((disclosureFrame / params.fps).toFixed(4)),
          disclosureFrame,
          label: `Answer disclosure (${pair.pairId})`,
        });
      }
    } else if (scene.editorialRole === 'clue_and_reveal') {
      moments.push({
        kind: 'clue',
        sceneId: scene.sceneId,
        frameIndex: scene.frameStart,
        timestampSec: Number((scene.frameStart / params.fps).toFixed(4)),
        label: 'Clue start',
      });
      moments.push({
        kind: 'disclosure',
        sceneId: scene.sceneId,
        frameIndex: midFrame,
        timestampSec: midSec,
        disclosureSec: midSec,
        disclosureFrame: midFrame,
        label: 'Reveal disclosure',
      });
    }
    if (scene.textMode === 'overlay' || scene.textMode === 'generated' || (scene.exactText && scene.exactText.length > 0)) {
      moments.push({
        kind: 'overlay',
        sceneId: scene.sceneId,
        frameIndex: midFrame,
        timestampSec: midSec,
        label: scene.exactText?.map((t) => t.text).join(', ') || 'Required text',
      });
    }
    if (scene.purpose === 'before' || scene.purpose === 'after' || scene.purpose === 'change') {
      moments.push({
        kind: scene.purpose,
        sceneId: scene.sceneId,
        frameIndex: midFrame,
        timestampSec: midSec,
        label: `${scene.purpose} state`,
      });
    }
  }

  return { keyMoments: moments, contentEndSec, contentEndFrameExclusive };
}

export function summarizeEditorialCard(card: EditorialCardSpec): { kind: string; summary: string } {
  switch (card.kind) {
    case 'chapter-slate':
      return {
        kind: card.kind,
        summary: `Ch ${card.chapterNumber ?? ''} ${card.title}${card.subtitle ? ` (${card.subtitle})` : ''}`.trim(),
      };
    case 'place-date-lower-third':
      return {
        kind: card.kind,
        summary: [card.place, card.date].filter(Boolean).join(' — '),
      };
    case 'quote-highlight':
      return {
        kind: card.kind,
        summary: `"${card.quote}"${card.attribution ? ` — ${card.attribution}` : ''}`,
      };
    case 'stat-chart':
      return {
        kind: card.kind,
        summary: `${card.title}: ${card.items.map((x) => `${x.label}=${x.displayValue}`).join(', ')}`,
      };
    case 'timeline':
      return {
        kind: card.kind,
        summary: `${card.title}: ${card.items.map((x) => `${x.marker}: ${x.label}`).join(' -> ')}`,
      };
    case 'map-route':
      return {
        kind: card.kind,
        summary: `${card.title}: ${card.waypoints.map((w) => w.label).join(' -> ')}`,
      };
    case 'split-compare':
      return {
        kind: card.kind,
        summary: `${card.title}: ${card.left.heading} vs ${card.right.heading}`,
      };
    case 'prompt-output':
      return {
        kind: card.kind,
        summary: `${card.title ?? card.labelA}: ${card.textA} -> ${card.textB}`,
      };
  }
}

export function createSceneMapping(params: {
  plan: ProductionPlan;
  timeline: TimedScene[];
  frames: number[];
  assets: BoundSceneAsset[];
  styledPrompts: string[];
  fps: number;
  outroFadeStartSec?: number | null;
  cutIdentity?: CutIdentity;
}) {
  let frameStart = 0;
  const scenes = params.timeline.map((scene, i) => {
    const planScene = params.plan.longScenes![i];
    const asset = params.assets[i];
    const frameEndExclusive = frameStart + params.frames[i];
    const req = params.plan.sceneRequirements?.[i];
    const card = params.plan.editorialCards?.[i];
    const row = {
      sceneId: scene.sceneId,
      chapterIndex: scene.chapterIndex,
      narrationSpan: params.plan.sceneMeanings?.scenes[i]?.narrationSpan ?? null,
      purpose: params.plan.sceneMeanings?.scenes[i]?.purpose ?? 'unspecified',
      anchor: planScene.words,
      plannedPrompt: planScene.prompt,
      ...(asset.visualKind && { visualKind: asset.visualKind }),
      ...(card && { editorialCard: summarizeEditorialCard(card) }),
      promptSha256: sha256(planScene.prompt),
      styledPromptSha256: sha256(params.styledPrompts[i]),
      textMode: req?.textMode ?? 'none',
      isCritical: asset.isCritical,
      requirementSha256: requirementFingerprint(req),
      ...(req?.editorialRole && req.editorialRole !== 'none' && { editorialRole: req.editorialRole }),
      ...(req?.exactText?.length && { exactText: req.exactText }),
      ...(req?.clueRevealPair && { clueRevealPair: req.clueRevealPair }),
      startSec: scene.startSec,
      endSec: scene.endSec,
      matchKind: scene.matchKind,
      matchedTranscriptIndex: scene.matchedTranscriptIndex ?? null,
      warning: scene.warning ?? null,
      imagePath: asset.imagePath,
      imageSha256: asset.imageSha256,
      sourceSceneId: params.timeline[asset.sourceSceneIndex].sceneId,
      substituted: asset.substituted,
      frameStart,
      frameEndExclusive,
    };
    frameStart = frameEndExclusive;
    return row;
  });

  const { keyMoments, contentEndSec, contentEndFrameExclusive } = deriveSceneKeyMoments({
    scenes,
    fps: params.fps,
    outroFadeStartSec: params.outroFadeStartSec,
  });
  const hasRoleMetadata = scenes.some(
    (s) =>
      Boolean(s.editorialRole) ||
      Boolean(s.clueRevealPair) ||
      Boolean(s.exactText?.length) ||
      (s.purpose && s.purpose !== 'unspecified'),
  );

  return {
    version: 1 as const,
    fps: params.fps,
    ...(params.cutIdentity && { cutIdentity: params.cutIdentity }),
    ...(params.outroFadeStartSec !== undefined && { outroFadeStartSec: params.outroFadeStartSec }),
    contentEndSec,
    contentEndFrameExclusive,
    hasRoleMetadata,
    keyMoments,
    scenes,
  };
}

export function createShortSceneMapping(params: {
  plan: ProductionPlan;
  windows: Array<{ startMs: number; endMs: number }>;
  assets?: BoundSceneAsset[];
  styledPrompts?: string[];
  fps: number;
  outroFadeStartSec?: number | null;
  cutIdentity?: CutIdentity;
}) {
  let frameStart = 0;
  const scenes = params.windows.map((w, i) => {
    const startSec = Number((w.startMs / 1000).toFixed(4));
    const endSec = Number((w.endMs / 1000).toFixed(4));
    const frameCount = Math.max(1, Math.round(((w.endMs - w.startMs) / 1000) * params.fps));
    const frameEndExclusive = frameStart + frameCount;
    const req = params.plan.sceneRequirements?.[i];
    const asset = params.assets?.[i];
    const promptText =
      params.plan.shortScenes?.[i]?.prompt ??
      params.plan.stillScenePrompts?.[i] ??
      params.plan.stockFootageQueries?.[i] ??
      `short:${i}`;
    const card = params.plan.editorialCards?.[i];
    const row = {
      sceneId: req?.sceneId ?? asset?.sceneId ?? `short:${i}`,
      chapterIndex: 0,
      narrationSpan: null,
      purpose: params.plan.sceneMeanings?.scenes[i]?.purpose ?? 'unspecified',
      anchor: (params.plan.shortScenes?.[i]?.words ?? promptText).slice(0, 120),
      plannedPrompt: promptText,
      ...((asset?.visualKind ?? params.plan.shortScenes?.[i]?.visualKind) && {
        visualKind: asset?.visualKind ?? params.plan.shortScenes?.[i]?.visualKind,
      }),
      ...(card && { editorialCard: summarizeEditorialCard(card) }),
      promptSha256: sha256(promptText),
      styledPromptSha256: sha256(params.styledPrompts?.[i] ?? promptText),
      textMode: req?.textMode ?? 'none',
      isCritical: asset?.isCritical ?? isCriticalSceneRequirement(req),
      requirementSha256: requirementFingerprint(req),
      ...(req?.editorialRole && req.editorialRole !== 'none' && { editorialRole: req.editorialRole }),
      ...(req?.exactText?.length && { exactText: req.exactText }),
      ...(req?.clueRevealPair && { clueRevealPair: req.clueRevealPair }),
      startSec,
      endSec,
      matchKind: 'short-window',
      matchedTranscriptIndex: null,
      warning: null,
      imagePath: asset?.imagePath ?? '',
      imageSha256: asset?.imageSha256 ?? sha256(promptText),
      sourceSceneId: asset ? (params.plan.sceneRequirements?.[asset.sourceSceneIndex]?.sceneId ?? `short:${asset.sourceSceneIndex}`) : (req?.sceneId ?? `short:${i}`),
      substituted: asset?.substituted ?? false,
      frameStart,
      frameEndExclusive,
    };
    frameStart = frameEndExclusive;
    return row;
  });

  const { keyMoments, contentEndSec, contentEndFrameExclusive } = deriveSceneKeyMoments({
    scenes,
    fps: params.fps,
    outroFadeStartSec: params.outroFadeStartSec,
  });
  const hasRoleMetadata = scenes.some(
    (s) =>
      Boolean(s.editorialRole) ||
      Boolean(s.clueRevealPair) ||
      Boolean(s.exactText?.length) ||
      (s.purpose && s.purpose !== 'unspecified'),
  );

  return {
    version: 1 as const,
    fps: params.fps,
    ...(params.cutIdentity && { cutIdentity: params.cutIdentity }),
    ...(params.outroFadeStartSec !== undefined && { outroFadeStartSec: params.outroFadeStartSec }),
    contentEndSec,
    contentEndFrameExclusive,
    hasRoleMetadata,
    keyMoments,
    scenes,
  };
}
