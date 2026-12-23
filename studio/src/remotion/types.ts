import type { ChapterTransition, VisualKind } from '../agents/video-generation/plan';
import type { FocalBox, FramingMove } from '../agents/video-generation/framing';
import type { AudioSilenceWindow } from '../agents/video-generation/audio-mix';
import type { SrtCue } from '../agents/video-generation/subtitles-srt';
import type { AudioBedTrack } from '../audio-bed';
import type {
  CardCompositeMode,
  EditorialCardPalette,
  EditorialCardSpec,
} from '../editorial-cards/types';
import type { MotionDiagramLayoutAdjustment } from '../motion-diagrams/layout';
import {
  DEFAULT_VISUAL_SKIN,
  resolveSkinCardPalette,
  type VisualSkinKey,
} from '../motion-diagrams/skins';
import type { DetailLoupeSpec, MotionDiagramSpec } from '../motion-diagrams/types';

export const REMOTION_VIDEO_WIDTH = 1920;
export const REMOTION_VIDEO_HEIGHT = 1080;
export const REMOTION_VIDEO_FPS = 30;
export const REMOTION_COMPOSITION_ID = 'ExplainerVideo';

/**
 * Warm-ivory & slate palette matching the channel's architectural field-diagram aesthetic.
 * Eliminates the jarring dark #0E1117 overlay flicker from Run 1.
 */
export const EXPLAINER_IVORY_PALETTE: EditorialCardPalette = {
  bg: '#F6F2E9',
  surface: '#ECE5D6',
  text: '#1E293B',
  muted: '#475569',
  accent: '#1D4ED8',
  border: '#C7BFA9',
};

export function resolveExplainerPalette(
  override?: Partial<EditorialCardPalette> | null,
  visualSkin?: VisualSkinKey | null,
): EditorialCardPalette {
  const skinKey = visualSkin ?? DEFAULT_VISUAL_SKIN;
  if (skinKey !== DEFAULT_VISUAL_SKIN) {
    return resolveSkinCardPalette(skinKey, override);
  }
  if (!override) return EXPLAINER_IVORY_PALETTE;
  return {
    bg: override.bg ?? EXPLAINER_IVORY_PALETTE.bg,
    surface: override.surface ?? EXPLAINER_IVORY_PALETTE.surface,
    text: override.text ?? EXPLAINER_IVORY_PALETTE.text,
    muted: override.muted ?? EXPLAINER_IVORY_PALETTE.muted,
    accent: override.accent ?? EXPLAINER_IVORY_PALETTE.accent,
    border: override.border ?? EXPLAINER_IVORY_PALETTE.border,
  };
}

export type RemotionVisualKind = VisualKind | 'video-clip';

export type ExplainerWordTiming = {
  text: string;
  startMs: number;
  endMs: number;
};

export type ExplainerSceneInput = {
  sceneIndex: number;
  sceneId: string;
  chapterIndex: number;
  chapterTitle?: string;
  startSec: number;
  endSec: number;
  frameStart: number;
  frameCount: number;
  visualKind: RemotionVisualKind;
  /** Local disk path (resolved to assetUrl by the Remotion asset server during render). */
  assetPath: string;
  /** Optional explicit video clip path (stock B-roll or B2-3 generative video clip). */
  /** P4-T4 (AC4): $0 punch-in for generative/stock clips: scale (1–1.25) about the (anchorX, anchorY) origin. */
  videoCropOverride?: { scale: number; anchorX: number; anchorY: number };
  videoClipPath?: string;
  /** HTTP URL populated at render time by the ephemeral asset server. */
  assetUrl?: string;
  /** HTTP URL for videoClipPath populated at render time. */
  videoClipUrl?: string;
  /** Optional clip duration in seconds for loop/trim handling. */
  clipDurationSec?: number;
  focalBox?: FocalBox;
  move: FramingMove;
  disclosureOffsetMs?: number;
  editorialCard?: EditorialCardSpec | null;
  cardCompositeMode?: CardCompositeMode;
  motionDiagram?: MotionDiagramSpec | null;
  motionDiagramAdjustments?: MotionDiagramLayoutAdjustment[];
  detailLoupe?: DetailLoupeSpec | null;
  words?: ExplainerWordTiming[];
  isChapterStart?: boolean;
  transitionOut?: 'cut' | 'cross-dissolve' | 'dip-to-black';
  chapterTransitionIn?: ChapterTransition;
  chapterTransitionOut?: ChapterTransition;
};

export type ExplainerCaptionCue = {
  startFrame: number;
  endFrame: number;
  lines: string[];
};

export type ExplainerAudioStem = {
  url: string;
  gainDb?: number;
  startFrame?: number;
  durationInFrames?: number;
  loop?: boolean;
};

export type ExplainerDuckingWindow = {
  startSec: number;
  endSec: number;
};

export type ExplainerBedSegment = {
  url: string;
  startFrame: number;
  durationInFrames: number;
  gainDb: number;
  fadeInFrames?: number;
  fadeOutFrames?: number;
};

export type ChapterBedTrackInput = {
  chapterIndex: number;
  startSec: number;
  endSec: number;
  track: AudioBedTrack;
};

export type ExplainerSfxCue = {
  url: string;
  startFrame: number;
  gainDb: number;
  durationSeconds?: number;
};

export type ExplainerCompositionProps = {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  palette: EditorialCardPalette;
  visualSkin?: VisualSkinKey;
  scenes: ExplainerSceneInput[];
  narrationUrl?: string;
  narrationDurationSec: number;
  bedUrl?: string;
  bedGainDb?: number;
  bedSegments?: ExplainerBedSegment[];
  sfxCues?: ExplainerSfxCue[];
  silenceWindows?: AudioSilenceWindow[];
  speechWindows?: ExplainerDuckingWindow[];
  /** When true, audio is already pre-mixed externally and compositions stay silent. */
  muteCompositionAudio?: boolean;
  captions?: {
    enabled: boolean;
    cues: ExplainerCaptionCue[];
  };
  fontUrls?: {
    primary?: string;
    serif?: string;
  };
};

export type RenderExplainerWithRemotionParams = {
  outputPath: string;
  workDir: string;
  width?: number;
  height?: number;
  fps?: number;
  scenes: ExplainerSceneInput[];
  narrationAudioPath: string;
  narrationDurationSeconds: number;
  tailSeconds?: number;
  bedTracks?: AudioBedTrack[];
  chapterBedTracks?: ChapterBedTrackInput[];
  silenceWindows?: AudioSilenceWindow[];
  sfxCues?: Array<{ filePath: string; delayMs: number; gainDb: number; durationSeconds?: number }>;
  speechWords?: ExplainerWordTiming[];
  palette?: Partial<EditorialCardPalette> | null;
  visualSkin?: VisualSkinKey | null;
  captions?: {
    enabled: boolean;
    cues: SrtCue[];
  };
  concurrency?: number;
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
};

export type RenderExplainerWithRemotionResult = {
  videoPath: string;
  durationSeconds: number;
  frameCount: number;
  width: number;
  height: number;
  fps: number;
  renderDurationMs: number;
  usedBedTracks: AudioBedTrack[];
  probedClipDurationSecBySceneId?: Record<string, number>;
};
