import React from 'react';
import { Img, useCurrentFrame, useVideoConfig } from 'remotion';
import type { EditorialCardPalette } from '../../editorial-cards/types';
import {
  computeMotionDiagramPlateGeometry,
  type MotionDiagramLayoutAdjustment,
} from '../../motion-diagrams/layout';
import {
  resolveSkinMotionDiagramTheme,
  type VisualSkinKey,
} from '../../motion-diagrams/skins';
import {
  MOTION_DIAGRAM_WORKSPACE,
  type DetailLoupeSpec,
  type MotionDiagramSpec,
} from '../../motion-diagrams/types';
import { clamp, type FramingTransform } from '../math';
import { MotionDiagramSvgCanvas } from './MotionDiagrams';

const SANS_FONT = `'Montserrat ExtraBold', 'Montserrat', 'Segoe UI', system-ui, sans-serif`;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function springRevealScale(progress: number, revealAt: number): { scale: number; opacity: number } {
  if (progress < revealAt) {
    return { scale: 0, opacity: 0 };
  }
  const dt = clamp((progress - revealAt) / 0.16, 0, 1);
  const scale = dt >= 1 ? 1 : 1 - Math.exp(-6.2 * dt) * Math.cos(dt * Math.PI * 1.35);
  return {
    scale: clamp(scale, 0, 1.08),
    opacity: clamp(dt * 3.5, 0, 1),
  };
}

export type DetailLoupeViewProps = {
  loupe: DetailLoupeSpec;
  palette: EditorialCardPalette;
  visualSkin?: VisualSkinKey;
  width: number;
  height: number;
  progress: number;
  imgSrc?: string;
  imgTransform?: FramingTransform;
  diagram?: MotionDiagramSpec;
  diagramAdjustments?: MotionDiagramLayoutAdjustment[];
  useRemotionImg?: boolean;
};

export const DetailLoupeView: React.FC<DetailLoupeViewProps> = ({
  loupe,
  palette,
  visualSkin,
  width,
  height,
  progress,
  imgSrc,
  imgTransform,
  diagram,
  diagramAdjustments,
  useRemotionImg = false,
}) => {
  const { skin, theme } = resolveSkinMotionDiagramTheme({
    skin: visualSkin,
    diagramTone: diagram?.tone,
    paletteOverride: palette,
  });

  const revealAt = loupe.revealAt ?? 0.25;
  const { scale: springScale, opacity } = springRevealScale(progress, revealAt);
  const scaleFactor = Math.min(width / 1920, height / 1080);
  const r = Math.round((loupe.radiusPx ?? 150) * scaleFactor);
  const zoom = loupe.zoomFactor ?? 2.4;
  const cx = loupe.cxPct * width;
  const cy = loupe.cyPct * height;

  const anchorScreenX = imgTransform
    ? (0.5 + (loupe.anchorX - 0.5) * imgTransform.scale + imgTransform.translateXPct / 100) * width
    : loupe.anchorX * width;
  const anchorScreenY = imgTransform
    ? (0.5 + (loupe.anchorY - 0.5) * imgTransform.scale + imgTransform.translateYPct / 100) * height
    : loupe.anchorY * height;

  const ringColor =
    loupe.accentTone === 'danger'
      ? theme.semantic.danger
      : loupe.accentTone === 'fluid'
        ? theme.semantic.fluid
        : theme.palette.accent;

  const dx = anchorScreenX - cx;
  const dy = anchorScreenY - cy;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const rimX = cx + (dx / dist) * r;
  const rimY = cy + (dy / dist) * r;

  if (opacity <= 0.005 || springScale <= 0.005) {
    return (
      <div
        data-detail-loupe="true"
        data-loupe-open="0.00"
        data-visual-skin={skin.key}
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      />
    );
  }

  // Prepare zoomed vector viewBox when attached to a MotionDiagram
  const diagramSvgContent = (() => {
    if (!diagram || diagram.kind === 'sequenced-matrix') return null;
    const geom = computeMotionDiagramPlateGeometry(diagram, 'long', { width, height });
    const lx = clamp(
      (anchorScreenX - geom.workspaceBox.x) / Math.max(0.05, geom.scaleX),
      0,
      MOTION_DIAGRAM_WORKSPACE.width,
    );
    const ly = clamp(
      (anchorScreenY - geom.workspaceBox.y) / Math.max(0.05, geom.scaleY),
      0,
      MOTION_DIAGRAM_WORKSPACE.height,
    );
    const zoomW = (r * 2) / Math.max(0.05, geom.scaleX * zoom);
    const zoomH = (r * 2) / Math.max(0.05, geom.scaleY * zoom);
    const vx = clamp(lx - zoomW / 2, 0, Math.max(0, MOTION_DIAGRAM_WORKSPACE.width - zoomW));
    const vy = clamp(ly - zoomH / 2, 0, Math.max(0, MOTION_DIAGRAM_WORKSPACE.height - zoomH));
    return (
      <svg
        viewBox={`${vx.toFixed(1)} ${vy.toFixed(1)} ${zoomW.toFixed(1)} ${zoomH.toFixed(1)}`}
        preserveAspectRatio="xMidYMid slice"
        style={{ width: '100%', height: '100%', display: 'block' }}
      >
        <MotionDiagramSvgCanvas
          diagram={diagram}
          progress={progress}
          theme={theme}
          skin={skin}
          adjustments={diagramAdjustments}
          scaleX={geom.scaleX}
          scaleY={geom.scaleY}
          hideLabels
        />
      </svg>
    );
  })();

  const imgW = width * zoom;
  const imgH = height * zoom;
  const imgLeft = clamp(r - loupe.anchorX * imgW, r * 2 - imgW, 0);
  const imgTop = clamp(r - loupe.anchorY * imgH, r * 2 - imgH, 0);

  return (
    <div
      data-detail-loupe="true"
      data-loupe-open={springScale.toFixed(2)}
      data-visual-skin={skin.key}
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    >
      {/* Subtle focus dim scrim around active magnifier */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: `radial-gradient(circle at ${anchorScreenX.toFixed(1)}px ${anchorScreenY.toFixed(1)}px, transparent ${Math.round(r * 0.45)}px, rgba(9, 13, 22, ${(0.22 * opacity).toFixed(3)}) ${Math.round(width * 0.55)}px)`,
        }}
      />

      {/* Target anchor reticle + crisp hairline leader line */}
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      >
        <defs>
          <radialGradient id="detail-loupe-shadow" cx="50%" cy="50%" r="50%">
            <stop offset="68%" stopColor="#020617" stopOpacity={0.34} />
            <stop offset="100%" stopColor="#020617" stopOpacity={0} />
          </radialGradient>
        </defs>
        <circle
          cx={cx}
          cy={cy + Math.round(10 * scaleFactor)}
          r={Math.round((r + 22 * scaleFactor) * springScale)}
          fill="url(#detail-loupe-shadow)"
          opacity={opacity}
        />
        <circle
          cx={anchorScreenX}
          cy={anchorScreenY}
          r={Math.round(18 * scaleFactor)}
          fill="none"
          stroke={ringColor}
          strokeWidth={Math.max(1.5, 2 * scaleFactor)}
          strokeDasharray="4 4"
          opacity={opacity * 0.85}
        />
        <circle
          cx={anchorScreenX}
          cy={anchorScreenY}
          r={Math.round(5 * scaleFactor)}
          fill={ringColor}
          opacity={opacity}
        />
        <line
          x1={rimX}
          y1={rimY}
          x2={anchorScreenX}
          y2={anchorScreenY}
          stroke={ringColor}
          strokeWidth={Math.max(1.5, 2.2 * scaleFactor)}
          strokeDasharray="5 4"
          opacity={opacity * 0.9}
        />
      </svg>

      {/* Clipped circular zoom inset */}
      <div
        style={{
          position: 'absolute',
          left: Math.round(cx - r),
          top: Math.round(cy - r),
          width: r * 2,
          height: r * 2,
          borderRadius: '50%',
          overflow: 'hidden',
          backgroundColor: theme.palette.bg,
          border: `${Math.max(3, Math.round(4.5 * scaleFactor))}px solid ${ringColor}`,
          boxShadow: `0 ${Math.round(14 * scaleFactor)}px ${Math.round(34 * scaleFactor)}px rgba(2, 6, 23, 0.35), inset 0 0 0 2px ${hexToRgba(theme.palette.bg, 0.72)}`,
          transform: `scale(${springScale.toFixed(4)})`,
          transformOrigin: '50% 50%',
          opacity,
        }}
      >
        {diagramSvgContent ? (
          diagramSvgContent
        ) : imgSrc ? (
          useRemotionImg ? (
            <Img
              src={imgSrc}
              style={{
                position: 'absolute',
                left: Math.round(imgLeft),
                top: Math.round(imgTop),
                width: Math.round(imgW),
                height: Math.round(imgH),
                maxWidth: 'none',
                maxHeight: 'none',
                objectFit: 'cover',
              }}
            />
          ) : (
            <img
              src={imgSrc}
              alt=""
              style={{
                position: 'absolute',
                left: Math.round(imgLeft),
                top: Math.round(imgTop),
                width: Math.round(imgW),
                height: Math.round(imgH),
                maxWidth: 'none',
                maxHeight: 'none',
                objectFit: 'cover',
              }}
            />
          )
        ) : null}
      </div>

      {/* Borderless caption pill anchored below the magnifier ring */}
      {loupe.label?.trim() && (
        <div
          style={{
            position: 'absolute',
            left: Math.round(cx),
            top: Math.round(cy + r + 12 * scaleFactor),
            transform: `translateX(-50%) scale(${springScale.toFixed(4)})`,
            opacity,
            backgroundColor: hexToRgba(theme.palette.bg, 0.92),
            borderLeft: `${Math.max(3, Math.round(4 * scaleFactor))}px solid ${ringColor}`,
            borderRadius: Math.min(8, skin.borderRadiusPx),
            padding: `${Math.round(6 * scaleFactor)}px ${Math.round(14 * scaleFactor)}px`,
            fontFamily: SANS_FONT,
            fontSize: Math.round(22 * scaleFactor),
            fontWeight: 800,
            color: theme.palette.text,
            whiteSpace: 'nowrap',
            boxShadow: '0 6px 18px rgba(2, 6, 23, 0.18)',
          }}
        >
          {loupe.label.trim()}
        </div>
      )}
    </div>
  );
};

export const DetailLoupeOverlay: React.FC<Omit<DetailLoupeViewProps, 'progress'>> = (props) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const safeFrames = Math.max(1, durationInFrames - 1);
  const progress = clamp(frame / safeFrames, 0, 1);
  return <DetailLoupeView {...props} useRemotionImg progress={progress} />;
};
