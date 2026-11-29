import type { RenderProfile } from './render-profile';
import { QUALITY_SPEC } from './quality-spec';

export type FramingMove = 'hold' | 'push-in' | 'pull-out' | 'pan-right' | 'pan-left';

export type SceneFramingHint = {
  role?: string;
  purpose?: string;
  textMode?: 'none' | 'generated' | 'overlay';
  hasExactText?: boolean;
  critical?: boolean;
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
  if (!role && !purpose && !textMode && !hasExactText && !critical) return undefined;
  return { role, purpose, textMode, hasExactText, critical };
}

export function kenBurnsFilter(params: {
  move: FramingMove;
  frames: number;
  profile: RenderProfile;
}): string {
  const { move, frames, profile } = params;
  const w = profile.width;
  const h = profile.height;
  if (move === 'hold') {
    // Fast, zero-softening exact-pixel framing for clue, reveal, and overlay scenes.
    return `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=${profile.fps},format=${QUALITY_SPEC.video.pixFmt}`;
  }
  // 2x the output: real headroom for the zoom without softening.
  const pre = `scale=${w * 2}:${h * 2}:force_original_aspect_ratio=increase,crop=${w * 2}:${h * 2}`;
  const centreX = `x='iw/2-(iw/zoom/2)'`;
  const centreY = `y='ih/2-(ih/zoom/2)'`;
  const common = `d=${frames}:s=${w}x${h}:fps=${profile.fps}`;
  const ease = `(0.5-0.5*cos(PI*on/${frames}))`;
  let zoompan: string;
  if (move === 'push-in') {
    zoompan = `zoompan=z='1+0.15*${ease}':${centreX}:${centreY}:${common}`;
  } else if (move === 'pull-out') {
    zoompan = `zoompan=z='1.15-0.15*${ease}':${centreX}:${centreY}:${common}`;
  } else if (move === 'pan-right') {
    zoompan = `zoompan=z='1.12':x='(iw-iw/zoom)*${ease}':${centreY}:${common}`;
  } else {
    zoompan = `zoompan=z='1.12':x='(iw-iw/zoom)*(1-${ease})':${centreY}:${common}`;
  }
  return `${pre},${zoompan},format=${QUALITY_SPEC.video.pixFmt}`;
}
