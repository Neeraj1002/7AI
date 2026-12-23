import React from 'react';
import {
  AbsoluteFill,
  Img,
  Loop,
  OffthreadVideo,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import type { EditorialCardPalette } from '../../editorial-cards/types';
import { resolveCardCompositeMode } from '../../editorial-cards/types';
import type { VisualSkinKey } from '../../motion-diagrams/skins';
import { computeFocalFramingTransform, resolveVideoClipTiming } from '../math';
import type { ExplainerSceneInput } from '../types';
import { DetailLoupeOverlay } from './DetailLoupe';
import { EditorialCardOverlay } from './EditorialCards';
import { MotionDiagramOverlay } from './MotionDiagrams';

export const SceneLayer: React.FC<{
  scene: ExplainerSceneInput;
  palette: EditorialCardPalette;
  visualSkin?: VisualSkinKey;
  width: number;
  height: number;
  crossfadeFrames: number;
  sequenceDurationInFrames?: number;
}> = ({ scene, palette, visualSkin, width, height, crossfadeFrames, sequenceDurationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const seqFrames = Math.max(1, sequenceDurationInFrames ?? scene.frameCount);

  const card = scene.editorialCard ?? undefined;
  const diagram = scene.motionDiagram ?? undefined;
  const loupe = scene.detailLoupe ?? undefined;
  const compositeMode = card ? resolveCardCompositeMode(card, scene.cardCompositeMode) : undefined;
  const isStandaloneCard = Boolean(card && compositeMode === 'standalone') || Boolean(diagram);
  const isOverStillCard = Boolean(card && compositeMode === 'over-still');
  const isVideoClip =
    (scene.visualKind === 'stock-clip' || scene.visualKind === 'video-clip') &&
    Boolean(scene.videoClipUrl || scene.assetUrl);
  const imgSrc = !isStandaloneCard && !isVideoClip ? (scene.assetUrl ?? scene.assetPath) : undefined;
  const stillTransform =
    !isStandaloneCard && !isVideoClip
      ? computeFocalFramingTransform({
          frame,
          durationInFrames: scene.frameCount,
          fps,
          move: isOverStillCard ? 'hold' : scene.move,
          focalBox: scene.focalBox,
          disclosureOffsetMs: scene.disclosureOffsetMs,
        })
      : undefined;

  // Smooth entry fade for cross-dissolve scenes (first frame of episode starts opaque at 1.0)
  const enterOpacity =
    scene.sceneIndex === 0 || crossfadeFrames <= 0
      ? 1
      : interpolate(frame, [0, crossfadeFrames], [0, 1], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        });

  // Optional dip-to-black chapter transition envelope
  const dipFrames = Math.min(Math.round(fps * 0.22), Math.floor(scene.frameCount * 0.25));
  let dipOverlayOpacity = 0;
  if (scene.isChapterStart && scene.chapterIndex > 0 && scene.chapterTransitionIn === 'dip-to-black' && dipFrames > 1) {
    dipOverlayOpacity = Math.max(
      dipOverlayOpacity,
      interpolate(frame, [0, dipFrames], [0.85, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }),
    );
  }
  if (scene.chapterTransitionOut === 'dip-to-black' && dipFrames > 1) {
    const tailStart = Math.max(0, scene.frameCount - dipFrames);
    dipOverlayOpacity = Math.max(
      dipOverlayOpacity,
      interpolate(frame, [tailStart, scene.frameCount], [0, 0.85], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      }),
    );
  }

  const renderBaseVisual = () => {
    if (isStandaloneCard) {
      return null;
    }

    if (isVideoClip) {
      const clipSrc = scene.videoClipUrl ?? scene.assetUrl!;
      const timing = resolveVideoClipTiming({
        visualKind: scene.visualKind,
        seqFrames,
        fps,
        clipDurationSec: scene.clipDurationSec,
      });

      const videoEl = (
        <OffthreadVideo
          src={clipSrc}
          muted
          {...(timing.playbackRate !== 1 ? { playbackRate: timing.playbackRate } : {})}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            // P4-T4 (AC4): $0 corner-crop recovery; the scene's AbsoluteFill clips the overflow.
            ...(scene.videoCropOverride && scene.videoCropOverride.scale > 1
              ? {
                  transform: `scale(${Math.min(1.25, scene.videoCropOverride.scale)})`,
                  transformOrigin: `${(scene.videoCropOverride.anchorX * 100).toFixed(1)}% ${(scene.videoCropOverride.anchorY * 100).toFixed(1)}%`,
                }
              : {}),
            // Warm editorial harmonize for stock clips so transitions to ivory diagrams feel cohesive
            filter:
              scene.visualKind === 'stock-clip'
                ? 'saturate(0.86) contrast(0.96) sepia(0.08)'
                : undefined,
          }}
        />
      );

      return timing.needsLoop ? (
        <Loop durationInFrames={timing.clipFrames}>{videoEl}</Loop>
      ) : (
        videoEl
      );
    }

    const xform = stillTransform ?? { scale: 1, translateXPct: 0, translateYPct: 0 };

    return (
      <Img
        src={imgSrc ?? ''}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          transformOrigin: '50% 50%',
          transform: `translate(${xform.translateXPct}%, ${xform.translateYPct}%) scale(${xform.scale})`,
        }}
      />
    );
  };

  return (
    <AbsoluteFill style={{ opacity: enterOpacity, backgroundColor: palette.bg, overflow: 'hidden' }}>
      {renderBaseVisual()}

      {card && (
        <EditorialCardOverlay
          card={card}
          palette={palette}
          visualSkin={visualSkin}
          compositeMode={compositeMode}
          width={width}
          height={height}
          words={scene.words}
        />
      )}

      {diagram && (
        <MotionDiagramOverlay
          diagram={diagram}
          palette={palette}
          visualSkin={visualSkin}
          width={width}
          height={height}
          words={scene.words}
          startSec={scene.startSec}
          endSec={scene.endSec}
          adjustments={scene.motionDiagramAdjustments}
        />
      )}

      {loupe && (diagram || imgSrc) && (
        <DetailLoupeOverlay
          loupe={loupe}
          palette={palette}
          visualSkin={visualSkin}
          width={width}
          height={height}
          {...(imgSrc ? { imgSrc, imgTransform: stillTransform } : {})}
          {...(diagram ? { diagram, diagramAdjustments: scene.motionDiagramAdjustments } : {})}
        />
      )}

      {dipOverlayOpacity > 0.01 && (
        <AbsoluteFill
          style={{
            backgroundColor: '#111827',
            opacity: dipOverlayOpacity,
            pointerEvents: 'none',
          }}
        />
      )}
    </AbsoluteFill>
  );
};
