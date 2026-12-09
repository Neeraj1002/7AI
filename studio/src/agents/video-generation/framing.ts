import type { RenderProfile } from './render-profile';
import { QUALITY_SPEC } from './quality-spec';

export const FRAMING_MOVES = [
  'hold',
  'push-in',
  'pull-out',
  'pan-right',
  'pan-left',
  'subtle-drift',
  'reveal-punch',
] as const;
export type FramingMove = (typeof FRAMING_MOVES)[number];

export type FocalBox = {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
};

export type SceneFramingHint = {
  role?: string;
  purpose?: string;
  textMode?: 'none' | 'generated' | 'overlay';
  hasExactText?: boolean;
  critical?: boolean;
  focalBox?: FocalBox;
  disclosureOffsetMs?: number;
};

const CRITICAL_ROLES = new Set(['clue', 'reveal', 'overlay', 'evidence', 'diagram']);

export function isCriticalFramingScene(hint?: SceneFramingHint | null): boolean {
  if (!hint) return false;
  if (hint.critical || hint.hasExactText) return true;
  if (hint.textMode === 'overlay') return true;
  const role = (hint.role ?? hint.purpose ?? '').toLowerCase();
  return CRITICAL_ROLES.has(role);
}

const ORDINARY_CYCLE: readonly FramingMove[] = ['push-in', 'pan-right', 'subtle-drift', 'pan-left', 'pull-out'];

export function selectFramingMove(
  sceneIndex: number,
  hint?: SceneFramingHint | null,
  prevMove?: FramingMove,
): FramingMove {
  const role = (hint?.role ?? hint?.purpose ?? '').toLowerCase();
  if (
    role === 'reveal' &&
    typeof hint?.disclosureOffsetMs === 'number' &&
    Number.isFinite(hint.disclosureOffsetMs) &&
    !hint.critical &&
    !hint.hasExactText &&
    hint.textMode !== 'overlay'
  ) {
    return 'reveal-punch';
  }
  if (isCriticalFramingScene(hint)) return 'hold';
  let move = ORDINARY_CYCLE[((sceneIndex % ORDINARY_CYCLE.length) + ORDINARY_CYCLE.length) % ORDINARY_CYCLE.length];
  if (prevMove && move === prevMove) {
    const nextIdx = (ORDINARY_CYCLE.indexOf(move) + 1) % ORDINARY_CYCLE.length;
    move = ORDINARY_CYCLE[nextIdx];
  }
  return move;
}

export function normalizeFocalBox(raw: unknown): FocalBox | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const nums = [obj.x0, obj.y0, obj.x1, obj.y1];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined;
  const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
  const x0 = clamp01(nums[0] as number);
  const y0 = clamp01(nums[1] as number);
  const x1 = clamp01(nums[2] as number);
  const y1 = clamp01(nums[3] as number);
  return {
    x0: Math.min(x0, x1),
    y0: Math.min(y0, y1),
    x1: Math.max(x0, x1),
    y1: Math.max(y0, y1),
  };
}

export function extractSceneFramingHint(raw: unknown): SceneFramingHint | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const role = typeof obj.role === 'string' ? obj.role : undefined;
  const purpose = typeof obj.purpose === 'string' ? obj.purpose : undefined;
  const textMode =
    obj.textMode === 'none' || obj.textMode === 'generated' || obj.textMode === 'overlay'
      ? obj.textMode
      : undefined;
  const hasExactText =
    typeof obj.hasExactText === 'boolean'
      ? obj.hasExactText
      : typeof obj.exactText === 'string' && obj.exactText.trim().length > 0;
  const critical = typeof obj.critical === 'boolean' ? obj.critical : undefined;
  const focalBox = normalizeFocalBox(obj.focalBox);
  const disclosureOffsetMs =
    typeof obj.disclosureOffsetMs === 'number' && Number.isFinite(obj.disclosureOffsetMs) && obj.disclosureOffsetMs >= 0
      ? obj.disclosureOffsetMs
      : undefined;
  if (!role && !purpose && !textMode && !hasExactText && !critical && !focalBox && disclosureOffsetMs === undefined) {
    return undefined;
  }
  return {
    role,
    purpose,
    textMode,
    hasExactText,
    critical,
    ...(focalBox && { focalBox }),
    ...(disclosureOffsetMs !== undefined && { disclosureOffsetMs }),
  };
}

export function buildSceneFramingHint(params: {
  sceneMeaning?: unknown;
  sceneRequirement?: {
    editorialRole?: string;
    textMode?: 'none' | 'generated' | 'overlay';
    exactText?: string | ReadonlyArray<{ text: string; required?: boolean }>;
    disclosureOffsetMs?: number;
  } | null;
  editorialCard?: { kind: string; compositeMode?: string } | null;
  forceOverlay?: boolean;
}): SceneFramingHint | undefined {
  const base = extractSceneFramingHint(params.sceneMeaning);
  const req = params.sceneRequirement;
  const role = req?.editorialRole ?? base?.role;
  const textMode = params.forceOverlay ? 'overlay' : (req?.textMode ?? base?.textMode);
  const hasExactText = Boolean(
    base?.hasExactText ||
      (typeof req?.exactText === 'string'
        ? req.exactText.trim().length > 0
        : Array.isArray(req?.exactText) && req.exactText.some((e) => e.text.trim().length > 0)),
  );
  const disclosureOffsetMs =
    typeof req?.disclosureOffsetMs === 'number' && Number.isFinite(req.disclosureOffsetMs) && req.disclosureOffsetMs >= 0
      ? req.disclosureOffsetMs
      : base?.disclosureOffsetMs;

  const card = params.editorialCard;
  const isOverStillCard =
    card !== null &&
    card !== undefined &&
    (card.kind === 'place-date-lower-third' || card.compositeMode === 'over-still');
  const critical = base?.critical || (Boolean(card) && !isOverStillCard);

  if (
    !role &&
    !base?.purpose &&
    !textMode &&
    !hasExactText &&
    !critical &&
    !base?.focalBox &&
    disclosureOffsetMs === undefined
  ) {
    return undefined;
  }

  return {
    ...(role && { role }),
    ...(base?.purpose && { purpose: base.purpose }),
    ...(textMode && { textMode }),
    ...(hasExactText && { hasExactText }),
    ...(critical && { critical }),
    ...(base?.focalBox && { focalBox: base.focalBox }),
    ...(disclosureOffsetMs !== undefined && { disclosureOffsetMs }),
  };
}

export function kenBurnsFilter(params: {
  move: FramingMove;
  frames: number;
  profile: RenderProfile;
  focalBox?: FocalBox;
  disclosureOffsetMs?: number;
}): string {
  const { move, frames, profile, focalBox, disclosureOffsetMs } = params;
  const w = profile.width;
  const h = profile.height;
  if (move === 'hold') {
    // Fast, zero-softening exact-pixel framing for clue, reveal, and overlay scenes.
    return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=${profile.fps},format=${QUALITY_SPEC.video.pixFmt}`;
  }
  // 3x rgb24 upscale before zoompan eliminates YUV420p mod-2 chroma snapping jitter and softens nothing.
  const pre = `format=rgb24,scale=${w * 3}:${h * 3}:force_original_aspect_ratio=increase:flags=bilinear,crop=${w * 3}:${h * 3}`;
  const norm = focalBox ? normalizeFocalBox(focalBox) : undefined;
  const cx = norm ? ((norm.x0 + norm.x1) / 2).toFixed(4) : null;
  const cy = norm ? ((norm.y0 + norm.y1) / 2).toFixed(4) : null;
  const targetX = cx
    ? `x='max(0,min(iw-iw/zoom,iw*${cx}-(iw/zoom/2)))'`
    : `x='iw/2-(iw/zoom/2)'`;
  const targetY = cy
    ? `y='max(0,min(ih-ih/zoom,ih*${cy}-(ih/zoom/2)))'`
    : `y='ih/2-(ih/zoom/2)'`;
  const common = `d=${frames}:s=${w}x${h}:fps=${profile.fps}`;
  const safeFrames = Math.max(1, frames);
  // Linear-cosine blended curve moves immediately on frame 1 (no frozen cosine dead-zone ramp at scene start).
  const tNorm = `(on/${safeFrames})`;
  const ease = `(0.35*${tNorm}+0.65*(0.5-0.5*cos(PI*${tNorm})))`;
  let zoompan: string;
  if (move === 'push-in') {
    zoompan = `zoompan=z='1+0.18*${ease}':${targetX}:${targetY}:${common}`;
  } else if (move === 'pull-out') {
    zoompan = `zoompan=z='1.18-0.18*${ease}':${targetX}:${targetY}:${common}`;
  } else if (move === 'pan-right') {
    zoompan = `zoompan=z='1.16':x='(iw-iw/zoom)*${ease}':${targetY}:${common}`;
  } else if (move === 'pan-left') {
    zoompan = `zoompan=z='1.16':x='(iw-iw/zoom)*(1-${ease})':${targetY}:${common}`;
  } else if (move === 'subtle-drift') {
    const driftX = `x='max(0,min(iw-iw/zoom,iw*(0.46+0.08*(on/${safeFrames}))-(iw/zoom/2)))'`;
    const driftY = `y='max(0,min(ih-ih/zoom,ih*(0.46+0.08*(on/${safeFrames}))-(ih/zoom/2)))'`;
    zoompan = `zoompan=z='1.05+0.07*(on/${safeFrames})':${driftX}:${driftY}:${common}`;
  } else {
    // reveal-punch: hold at 1.02x until disclosureOffsetSec, then 0.35s cubic ease-out push to 1.12x
    const durationSec = safeFrames / Math.max(1, profile.fps);
    const punchDurSec = Math.min(0.35, Math.max(0.1, durationSec * 0.4));
    const offsetSec = Math.max(
      0,
      Math.min(Math.max(0, durationSec - punchDurSec), (disclosureOffsetMs ?? 0) / 1000),
    );
    const startFrame = Math.round(offsetSec * profile.fps);
    const punchFrames = Math.max(1, Math.round(punchDurSec * profile.fps));
    const punchProg = `min(1,max(0,(on-${startFrame})/${punchFrames}))`;
    const cubicEase = `(1-pow(1-${punchProg},3))`;
    zoompan = `zoompan=z='1.02+0.10*${cubicEase}':${targetX}:${targetY}:${common}`;
  }
  return `${pre},${zoompan},format=${QUALITY_SPEC.video.pixFmt}`;
}
