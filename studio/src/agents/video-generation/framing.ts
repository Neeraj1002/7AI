import type { RenderProfile } from './render-profile';
import { QUALITY_SPEC } from './quality-spec';

export type FramingMove = 'hold' | 'push-in' | 'pull-out' | 'pan-right' | 'pan-left';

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
};

const CRITICAL_ROLES = new Set(['clue', 'reveal', 'overlay', 'evidence', 'diagram']);

export function isCriticalFramingScene(hint?: SceneFramingHint | null): boolean {
  if (!hint) return false;
  if (hint.critical || hint.hasExactText) return true;
  if (hint.textMode === 'overlay') return true;
  const role = (hint.role ?? hint.purpose ?? '').toLowerCase();
  return CRITICAL_ROLES.has(role);
}

const ORDINARY_CYCLE: readonly FramingMove[] = ['push-in', 'pan-right', 'pull-out', 'pan-left'];

export function selectFramingMove(
  sceneIndex: number,
  hint?: SceneFramingHint | null,
  prevMove?: FramingMove,
): FramingMove {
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
  if (!role && !purpose && !textMode && !hasExactText && !critical && !focalBox) return undefined;
  return { role, purpose, textMode, hasExactText, critical, ...(focalBox && { focalBox }) };
}

export function kenBurnsFilter(params: {
  move: FramingMove;
  frames: number;
  profile: RenderProfile;
  focalBox?: FocalBox;
}): string {
  const { move, frames, profile, focalBox } = params;
  const w = profile.width;
  const h = profile.height;
  if (move === 'hold') {
    // Fast, zero-softening exact-pixel framing for clue, reveal, and overlay scenes.
    return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=${profile.fps},format=${QUALITY_SPEC.video.pixFmt}`;
  }
  // 2x the output: real headroom for the zoom without softening.
  const pre = `scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2}`;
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
  const ease = `(0.5-0.5*cos(PI*on/${frames}))`;
  let zoompan: string;
  if (move === 'push-in') {
    zoompan = `zoompan=z='1+0.15*${ease}':${targetX}:${targetY}:${common}`;
  } else if (move === 'pull-out') {
    zoompan = `zoompan=z='1.15-0.15*${ease}':${targetX}:${targetY}:${common}`;
  } else if (move === 'pan-right') {
    zoompan = `zoompan=z='1.12':x='(iw-iw/zoom)*${ease}':${targetY}:${common}`;
  } else {
    zoompan = `zoompan=z='1.12':x='(iw-iw/zoom)*(1-${ease})':${targetY}:${common}`;
  }
  return `${pre},${zoompan},format=${QUALITY_SPEC.video.pixFmt}`;
}
