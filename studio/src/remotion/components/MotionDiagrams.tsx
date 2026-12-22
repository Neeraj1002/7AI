/*
 * Domain-Agnostic Animated Motion Diagrams (Remotion 30fps React/SVG).
 * Tactile vector & sketch SVG primitives (seeded paper grain, radial vignette,
 * progressive highlighter band sweep, sketch polyline reveal, spring stamp badge,
 * and 2.5D 'iso-block' prism) adapted from MIT-licensed `doorlessai/explainer-video`
 * (`core/runtime/primitives.js` & `sketch-fx.js`; pure React/SVG, zero Canvas/Three.js).
 */
import React from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import type { EditorialCardPalette } from '../../editorial-cards/types';
import {
  clampCameraBox,
  computeMotionDiagramPlateGeometry,
  resolveSystemFlowNodeCenters,
  type MotionDiagramLayoutAdjustment,
} from '../../motion-diagrams/layout';
import {
  resolveSkinMotionDiagramTheme,
  type StudioVisualSkinConfig,
  type VisualSkinKey,
} from '../../motion-diagrams/skins';
import {
  MOTION_DIAGRAM_WORKSPACE,
  type ChamberBarrier,
  type ChamberDimension,
  type ChamberFlow,
  type ChamberLevel,
  type ChamberRotor,
  type ChamberZone,
  type CorridorBlocker,
  type CorridorMotionDiagram,
  type DynamicChartDiagram,
  type MotionDiagramPhase,
  type MotionDiagramSpec,
  type ResolvedMotionDiagramTheme,
  type SequencedMatrixDiagram,
  type SystemFlowDiagram,
} from '../../motion-diagrams/types';
import { clamp, resolveMotionDiagramPhaseTimes, smoothEase } from '../math';
import type { ExplainerWordTiming } from '../types';

const SANS_FONT = `'Montserrat ExtraBold', 'Montserrat', 'Segoe UI', system-ui, sans-serif`;
const MONO_FONT = `'IBM Plex Mono', 'Cascadia Mono', 'Consolas', monospace`;
const W = MOTION_DIAGRAM_WORKSPACE.width;
const H = MOTION_DIAGRAM_WORKSPACE.height;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function windowProgress(progress: number, startAt = 0, endAt = 1): number {
  const span = Math.max(0.001, endAt - startAt);
  return smoothEase(clamp((progress - startAt) / span, 0, 1));
}

function pointOnPolyline(points: ReadonlyArray<readonly [number, number]>, tRaw: number): { x: number; y: number; angleDeg: number } {
  const t = clamp(tRaw, 0, 1);
  if (points.length === 0) return { x: 0, y: 0, angleDeg: 0 };
  if (points.length === 1) return { x: points[0][0], y: points[0][1], angleDeg: 0 };

  let totalLen = 0;
  const segLens: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const len = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    segLens.push(len);
    totalLen += len;
  }
  if (totalLen <= 0.001) return { x: points[0][0], y: points[0][1], angleDeg: 0 };

  const targetDist = t * totalLen;
  let accum = 0;
  for (let i = 0; i < segLens.length; i += 1) {
    const seg = segLens[i];
    if (accum + seg >= targetDist || i === segLens.length - 1) {
      const localT = seg > 0.001 ? clamp((targetDist - accum) / seg, 0, 1) : 0;
      const p0 = points[i];
      const p1 = points[i + 1];
      const x = p0[0] + (p1[0] - p0[0]) * localT;
      const y = p0[1] + (p1[1] - p0[1]) * localT;
      const angleDeg = (Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) * 180) / Math.PI;
      return { x, y, angleDeg };
    }
    accum += seg;
  }
  const last = points[points.length - 1];
  return { x: last[0], y: last[1], angleDeg: 0 };
}

function interpolateBlockerClosed(blocker: CorridorBlocker, progress: number): { closed: number; stateLabel?: string } {
  const kfs = [...blocker.keyframes].sort((a, b) => a.at - b.at);
  if (kfs.length === 0) return { closed: 0 };
  if (progress <= kfs[0].at) return { closed: kfs[0].closed, stateLabel: kfs[0].stateLabel };
  if (progress >= kfs[kfs.length - 1].at) {
    const last = kfs[kfs.length - 1];
    return { closed: last.closed, stateLabel: last.stateLabel };
  }
  for (let i = 1; i < kfs.length; i += 1) {
    const prev = kfs[i - 1];
    const curr = kfs[i];
    if (progress <= curr.at) {
      const span = Math.max(0.001, curr.at - prev.at);
      const t = smoothEase((progress - prev.at) / span);
      const closed = prev.closed + (curr.closed - prev.closed) * t;
      const stateLabel = t < 0.5 ? prev.stateLabel : (curr.stateLabel ?? prev.stateLabel);
      return { closed, stateLabel };
    }
  }
  return { closed: kfs[0].closed, stateLabel: kfs[0].stateLabel };
}

function polylineTotalLength(points: ReadonlyArray<readonly [number, number]>): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return Math.max(1, total);
}

function springStampMetrics(progress: number, triggerAt: number): { scale: number; opacity: number } {
  if (progress < triggerAt) {
    return { scale: 1.28, opacity: 0 };
  }
  const dt = clamp((progress - triggerAt) / 0.16, 0, 1);
  const damped = 1 + Math.exp(-5.5 * dt) * Math.cos(dt * Math.PI * 1.4) * 0.24;
  return {
    scale: clamp(damped, 0.95, 1.28),
    opacity: clamp(dt * 3, 0, 1),
  };
}

// ---------------------------------------------------------------------------
// Tactile Vector Backdrop + Pure-SVG 2.5D Isometric Prism Helpers (MIT-adapted)
// ---------------------------------------------------------------------------

const TactilePlateBackdrop: React.FC<{
  isDark: boolean;
  skin: StudioVisualSkinConfig;
  paletteBg: string;
}> = ({ isDark, skin, paletteBg }) => {
  const vigId = isDark ? 'md-vignette-dark' : 'md-vignette-light';
  const grainId = 'md-paper-grain-light';
  const halftoneId = `md-halftone-${skin.key}`;
  return (
    <g
      pointerEvents="none"
      data-tactile-vignette={isDark ? 'dark' : 'light'}
      data-tactile-paper={isDark ? 'none' : 'grain'}
      data-skin-halftone={skin.halftoneDots ? 'true' : undefined}
      data-skin-spotlight={skin.spotlightVignette ? 'true' : undefined}
    >
      <defs>
        <radialGradient id={vigId} cx="50%" cy="46%" r="68%">
          {isDark ? (
            <>
              <stop offset="0%" stopColor={skin.spotlightVignette ? '#334155' : '#1E293B'} stopOpacity={skin.spotlightVignette ? 0.42 : 0.35} />
              <stop offset="72%" stopColor={paletteBg} stopOpacity={0.12} />
              <stop offset="100%" stopColor="#020617" stopOpacity={skin.spotlightVignette ? 0.54 : 0.42} />
            </>
          ) : (
            <>
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity={0.22} />
              <stop offset="75%" stopColor={paletteBg} stopOpacity={0} />
              <stop offset="100%" stopColor="#142030" stopOpacity={0.055} />
            </>
          )}
        </radialGradient>
        {!isDark && skin.paperGrainOpacity > 0 && (
          <filter id={grainId} x="0%" y="0%" width="100%" height="100%">
            <feTurbulence type="fractalNoise" baseFrequency="0.82" numOctaves={2} seed={42} result="noise" />
            <feColorMatrix type="saturate" values="0" in="noise" result="gray" />
          </filter>
        )}
        {skin.halftoneDots && (
          <pattern id={halftoneId} width="12" height="12" patternUnits="userSpaceOnUse">
            <circle cx="3" cy="3" r="1.6" fill={skin.halftoneColor} opacity={0.14} />
            <circle cx="9" cy="9" r="1.1" fill={skin.halftoneColor} opacity={0.1} />
          </pattern>
        )}
      </defs>
      <rect x={0} y={0} width={W} height={H} fill={`url(#${vigId})`} />
      {!isDark && skin.paperGrainOpacity > 0 && (
        <rect x={0} y={0} width={W} height={H} filter={`url(#${grainId})`} opacity={skin.paperGrainOpacity} />
      )}
      {skin.halftoneDots && (
        <>
          <rect x={0} y={0} width={W} height={74} fill={`url(#${halftoneId})`} />
          <rect x={W - 220} y={H - 130} width={220} height={130} fill={`url(#${halftoneId})`} />
        </>
      )}
    </g>
  );
};

const IsoBlockSvg: React.FC<{
  x: number;
  y: number;
  width: number;
  height: number;
  depth?: number;
  fillHex: string;
  strokeHex: string;
  fillAlpha: number;
  strokeWidth?: number;
  opaqueBgHex?: string;
}> = ({ x, y, width, height, depth = 16, fillHex, strokeHex, fillAlpha, strokeWidth = 2, opaqueBgHex }) => {
  const dx = depth;
  const dy = Math.round(depth * 0.65);
  const clampedX = clamp(x, 0, W);
  const clampedY = clamp(y, dy, H);
  const clampedW = clamp(width, 4, W - clampedX - dx);
  const clampedH = clamp(height, 4, H - clampedY);

  const topPts = `${clampedX},${clampedY} ${clampedX + dx},${clampedY - dy} ${clampedX + clampedW + dx},${clampedY - dy} ${clampedX + clampedW},${clampedY}`;
  const sidePts = `${clampedX + clampedW},${clampedY} ${clampedX + clampedW + dx},${clampedY - dy} ${clampedX + clampedW + dx},${clampedY + clampedH - dy} ${clampedX + clampedW},${clampedY + clampedH}`;

  return (
    <g data-shape="iso-block">
      {opaqueBgHex && (
        <>
          <polygon points={topPts} fill={opaqueBgHex} />
          <polygon points={sidePts} fill={opaqueBgHex} />
          <rect x={clampedX} y={clampedY} width={clampedW} height={clampedH} rx={4} fill={opaqueBgHex} />
        </>
      )}
      <polygon
        points={topPts}
        fill={hexToRgba(fillHex, clamp(fillAlpha * 0.72, 0.12, 0.9))}
        stroke={strokeHex}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      <polygon
        points={sidePts}
        fill={hexToRgba(fillHex, clamp(fillAlpha * 1.15, 0.2, 0.98))}
        stroke={strokeHex}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      <rect
        x={clampedX}
        y={clampedY}
        width={clampedW}
        height={clampedH}
        rx={4}
        fill={hexToRgba(fillHex, fillAlpha)}
        stroke={strokeHex}
        strokeWidth={strokeWidth}
      />
    </g>
  );
};

// ---------------------------------------------------------------------------
// Architectural Grid Background (opacity <= 0.14)
// ---------------------------------------------------------------------------

const ArchitecturalGrid: React.FC<{ color: string; opacity?: number }> = ({ color, opacity = 0.11 }) => {
  const cols: number[] = [];
  for (let x = 50; x < W; x += 50) cols.push(x);
  const rows: number[] = [];
  for (let y = 50; y < H; y += 50) rows.push(y);
  return (
    <g opacity={opacity}>
      {cols.map((x) => (
        <line key={`gx-${x}`} x1={x} y1={0} x2={x} y2={H} stroke={color} strokeWidth={1} />
      ))}
      {rows.map((y) => (
        <line key={`gy-${y}`} x1={0} y1={y} x2={W} y2={y} stroke={color} strokeWidth={1} />
      ))}
    </g>
  );
};

// ---------------------------------------------------------------------------
// 1. Chamber & Barrier View
// ---------------------------------------------------------------------------

const ChamberAndBarrierSvg: React.FC<{
  diagram: Extract<MotionDiagramSpec, { kind: 'chamber-and-barrier' }>;
  progress: number;
  theme: ResolvedMotionDiagramTheme;
  skin: StudioVisualSkinConfig;
  adjustments?: MotionDiagramLayoutAdjustment[];
  scaleX: number;
  scaleY: number;
  hideLabels?: boolean;
}> = ({ diagram, progress, theme, skin, adjustments, scaleX, scaleY, hideLabels = false }) => {
  const adjMap = new Map((adjustments ?? []).map((a) => [a.targetId, a]));

  const hasFlowsOrBarriers =
    (diagram.flows?.length ?? 0) > 0 ||
    (diagram.barriers?.length ?? 0) > 0 ||
    (diagram.levels?.length ?? 0) > 0;

  const renderZoneBase = (z: ChamberZone) => {
    const color = theme.semantic[z.tone];
    const fillAlpha = z.tone === 'structure' ? 0.85 : z.tone === 'substrate' ? 0.45 : 0.22;
    if (z.rect) {
      const isIso = z.shape === 'iso-block';
      const stamp = z.stampBadge ? springStampMetrics(progress, 0.62) : null;
      const hatchId =
        z.tone === 'structure' || z.tone === 'substrate' ? `md-hatch-${z.tone}` : null;
      return (
        <g key={`zone-base-${z.id}`}>
          {isIso ? (
            <IsoBlockSvg
              x={z.rect.x}
              y={z.rect.y}
              width={z.rect.w}
              height={z.rect.h}
              depth={16}
              fillHex={color}
              strokeHex={color}
              fillAlpha={fillAlpha}
            />
          ) : (
            <rect
              x={clamp(z.rect.x, 0, W)}
              y={clamp(z.rect.y, 0, H)}
              width={clamp(z.rect.w, 1, W - z.rect.x)}
              height={clamp(z.rect.h, 1, H - z.rect.y)}
              rx={6}
              fill={hexToRgba(color, fillAlpha)}
              stroke={color}
              strokeWidth={2}
            />
          )}
          {hatchId && !isIso && (
            <rect
              x={clamp(z.rect.x, 0, W)}
              y={clamp(z.rect.y, 0, H)}
              width={clamp(z.rect.w, 1, W - z.rect.x)}
              height={clamp(z.rect.h, 1, H - z.rect.y)}
              rx={6}
              fill={`url(#${hatchId})`}
              pointerEvents="none"
              data-zone-hatch={z.tone}
            />
          )}
          {!hideLabels && z.stampBadge && stamp && stamp.opacity > 0.01 && (() => {
            const badgeW = Math.max(88, Math.round(z.stampBadge.length * 8.6 + 24));
            const fitsInsideWidth = z.rect!.w >= badgeW + 24 && z.rect!.h >= (z.label ? 90 : 48);
            const rawCx = fitsInsideWidth
              ? z.rect!.x + z.rect!.w - badgeW / 2 - 14
              : z.rect!.x + z.rect!.w / 2;
            const rawCy = fitsInsideWidth
              ? z.label
                ? z.rect!.y + z.rect!.h - 24
                : z.rect!.y + 24
              : z.rect!.y + z.rect!.h + 22 <= H - 20
                ? z.rect!.y + z.rect!.h + 22
                : Math.max(22, z.rect!.y - 20);
            const stampCx = clamp(rawCx, badgeW / 2 + 12, W - badgeW / 2 - 12);
            const stampCy = clamp(rawCy, 22, H - 20);
            return (
              <g
                transform={`translate(${stampCx.toFixed(1)}, ${stampCy.toFixed(1)}) scale(${stamp.scale.toFixed(3)})`}
                opacity={stamp.opacity}
                data-stamp-badge={z.stampBadge}
                data-stamp-scale={stamp.scale.toFixed(2)}
              >
                <rect
                  x={-badgeW / 2}
                  y={-15}
                  width={badgeW}
                  height={30}
                  rx={6}
                  fill={hexToRgba(theme.palette.bg, 0.94)}
                />
                <rect
                  x={-badgeW / 2}
                  y={-15}
                  width={badgeW}
                  height={30}
                  rx={6}
                  fill={hexToRgba(theme.palette.accent, 0.16)}
                  stroke={theme.palette.accent}
                  strokeWidth={2}
                />
                <text
                  x={0}
                  y={1}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fill={theme.palette.accent}
                  fontSize={13}
                  fontWeight={800}
                  fontFamily={MONO_FONT}
                >
                  {z.stampBadge}
                </text>
              </g>
            );
          })()}
        </g>
      );
    }
    const pts = (z.polygon ?? []).map(([px, py]) => `${clamp(px, 0, W)},${clamp(py, 0, H)}`).join(' ');
    const hatchId = z.tone === 'structure' || z.tone === 'substrate' ? `md-hatch-${z.tone}` : null;
    return (
      <g key={`zone-base-${z.id}`}>
        <polygon points={pts} fill={hexToRgba(color, fillAlpha)} stroke={color} strokeWidth={2} />
        {hatchId && (
          <polygon points={pts} fill={`url(#${hatchId})`} pointerEvents="none" data-zone-hatch={z.tone} />
        )}
      </g>
    );
  };

  const renderZoneLabel = (z: ChamberZone) => {
    if (!z.rect || !z.label) return null;
    const isThin = z.rect.h < 32;
    const cx = z.rect.x + z.rect.w / 2;
    const cy = isThin
      ? z.rect.y < 36
        ? clamp(z.rect.y + z.rect.h + 16, 18, H - 18)
        : clamp(z.rect.y - 16, 18, H - 18)
      : z.rect.y + Math.min(z.rect.h / 2, 34);
    const hlT = z.highlightSweep ? windowProgress(progress, 0.18, 0.56) : 0;
    const hlW = Math.min(Math.max(40, z.rect.w - 24), z.label.length * 13 + 22);
    const zonePillW = Math.min(Math.max(40, z.rect.w - 8), z.label.length * 13 + 22);
    const needsPill = z.tone === 'structure' || isThin || hasFlowsOrBarriers;
    return (
      <g key={`zone-label-${z.id}`}>
        {needsPill && zonePillW > 0 && (
          <rect
            x={clamp(cx - zonePillW / 2, 6, W - zonePillW - 6)}
            y={cy - 14}
            width={zonePillW}
            height={28}
            rx={5}
            fill={hexToRgba(theme.palette.bg, 0.92)}
            data-zone-label-pill={z.id}
          />
        )}
        {z.highlightSweep && z.tone !== 'structure' && hlW > 0 && (
          <rect
            x={clamp(cx - hlW / 2, 6, W - hlW - 6)}
            y={cy - 13}
            width={hlW * hlT}
            height={26}
            rx={6}
            fill={hexToRgba(skin.highlightHex, skin.highlightAlpha)}
            data-highlight-sweep={hlT.toFixed(2)}
          />
        )}
        <text
          x={cx}
          y={cy}
          textAnchor="middle"
          dominantBaseline="middle"
          fill={theme.palette.text}
          fontSize={20}
          fontWeight={800}
          fontFamily={SANS_FONT}
        >
          {z.label}
        </text>
      </g>
    );
  };

  const renderLevel = (lv: ChamberLevel) => {
    const localT = windowProgress(progress, lv.startAt ?? 0, lv.endAt ?? 1);
    const frac = clamp(lv.fillFromFraction + (lv.fillToFraction - lv.fillFromFraction) * localT, 0, 1);
    const h = Math.max(2, frac * lv.maxHeight);
    const topY = clamp(lv.yBase - h, 0, H);
    const color = theme.semantic[lv.tone];
    const adj = adjMap.get(`threshold:${lv.id}`);
    const adjDx = adj ? adj.dxPx / Math.max(0.2, scaleX) : 0;
    const adjDy = adj ? adj.dyPx / Math.max(0.2, scaleY) : 0;

    const isSteadyWave = Boolean(lv.wave && Math.abs(lv.fillToFraction - lv.fillFromFraction) < 0.02);
    const waveAmp = lv.wave ? (isSteadyWave ? 7.5 : 5) : 0;
    const steadyPulse = isSteadyWave ? Math.sin(progress * Math.PI * 4) * 3 : 0;
    const waveOffset = progress * Math.PI * 6;
    const wavePoints: string[] = [];
    if (lv.wave) {
      for (let i = 0; i <= 12; i += 1) {
        const px = lv.x + (lv.width * i) / 12;
        const py = topY + steadyPulse + Math.sin(waveOffset + i * 0.9) * waveAmp;
        wavePoints.push(`${px.toFixed(1)},${clamp(py, 0, H).toFixed(1)}`);
      }
    }

    return (
      <g
        key={`level-${lv.id}`}
        data-level-id={lv.id}
        data-fill-height={h.toFixed(1)}
        data-wave-offset={lv.wave ? waveOffset.toFixed(2) : undefined}
      >
        {lv.wave ? (
          <polygon
            points={`${lv.x},${lv.yBase} ${wavePoints.join(' ')} ${lv.x + lv.width},${lv.yBase}`}
            fill={hexToRgba(color, 0.52)}
            stroke={color}
            strokeWidth={2.5}
          />
        ) : (
          <rect
            x={clamp(lv.x, 0, W)}
            y={topY}
            width={clamp(lv.width, 1, W - lv.x)}
            height={clamp(lv.yBase - topY, 0, H)}
            rx={4}
            fill={hexToRgba(color, 0.52)}
            stroke={color}
            strokeWidth={2}
          />
        )}
        {lv.threshold && (() => {
          const ty = clamp(lv.yBase - lv.threshold.yFraction * lv.maxHeight, 12, H - 12);
          const tColor = lv.threshold.tone === 'danger' ? theme.semantic.danger : theme.palette.accent;
          const labelX = clamp(lv.x + lv.width - 12 + adjDx, 80, W - 16);
          const labelY = clamp(ty - 16 + adjDy, 18, H - 18);
          return (
            <g>
              <line
                x1={lv.x}
                y1={ty}
                x2={lv.x + lv.width}
                y2={ty}
                stroke={tColor}
                strokeWidth={2.5}
                strokeDasharray="8 6"
              />
              <rect
                x={labelX - Math.min(180, lv.threshold.label.length * 11 + 22)}
                y={labelY - 14}
                width={Math.min(180, lv.threshold.label.length * 11 + 22)}
                height={28}
                rx={6}
                fill={theme.palette.bg}
                stroke={tColor}
                strokeWidth={1.5}
              />
              <text
                x={labelX - 10}
                y={labelY + 1}
                textAnchor="end"
                dominantBaseline="middle"
                fill={tColor}
                fontSize={16}
                fontWeight={800}
                fontFamily={SANS_FONT}
              >
                {lv.threshold.label}
              </text>
            </g>
          );
        })()}
      </g>
    );
  };

  const computeBarrierState = (b: ChamberBarrier) => {
    const localT = windowProgress(progress, b.startAt, b.endAt);
    const val = b.motion === 'fixed' ? b.fromValue : b.fromValue + (b.toValue - b.fromValue) * localT;
    let transform = '';
    let dxPx = 0;
    let dyPx = 0;
    if (b.motion === 'slide-y') {
      const shift = Math.min(140, b.height);
      dyPx = -((1 - val) * shift);
      transform = `translate(0, ${dyPx.toFixed(1)})`;
    } else if (b.motion === 'slide-x') {
      const shift = Math.min(140, b.width);
      dxPx = -((1 - val) * shift);
      transform = `translate(${dxPx.toFixed(1)}, 0)`;
    } else if (b.motion === 'rotate') {
      const maxDeg =
        b.width > b.height * 4
          ? Math.min(12, b.maxDegrees ?? 12)
          : (b.maxDegrees ?? 68);
      const deg = (val * maxDeg).toFixed(1);
      transform = `rotate(${deg} ${b.x + b.width / 2} ${b.y})`;
    }
    const renderedTop = clamp(b.y + dyPx, 0, H);
    const renderedBottom = clamp(b.y + dyPx + b.height, 0, H);
    const labelY =
      renderedTop < 38 && b.height <= 120 && renderedBottom <= H - 38
        ? renderedBottom + 18
        : clamp(renderedTop - 18, 18, H - 20);
    const labelBoxW = b.label ? Math.min(190, Math.max(64, b.label.length * 10.5 + 16)) : 0;
    const labelCx = b.x + dxPx + b.width / 2;
    return { val, transform, labelY, labelBoxW, labelCx };
  };

  const renderBarrierBody = (b: ChamberBarrier) => {
    const color = theme.semantic[b.tone];
    const { val, transform } = computeBarrierState(b);
    const slats = b.slattedCount && b.slattedCount > 1 ? b.slattedCount : 0;

    return (
      <g key={`barrier-${b.id}`} data-barrier-id={b.id} data-barrier-val={val.toFixed(2)}>
        <g transform={transform}>
          <rect
            x={b.x}
            y={b.y}
            width={b.width}
            height={b.height}
            rx={4}
            fill={hexToRgba(color, 0.9)}
            stroke={theme.palette.text}
            strokeWidth={2}
          />
          {slats > 0 &&
            Array.from({ length: slats - 1 }, (_, si) => {
              const sy = b.y + ((si + 1) / slats) * b.height;
              return (
                <line
                  key={si}
                  x1={b.x + 3}
                  y1={sy}
                  x2={b.x + b.width - 3}
                  y2={sy}
                  stroke={theme.palette.bg}
                  strokeWidth={1.5}
                />
              );
            })}
        </g>
      </g>
    );
  };

  const renderBarrierLabel = (b: ChamberBarrier) => {
    if (!b.label) return null;
    const { labelY, labelBoxW, labelCx } = computeBarrierState(b);
    return (
      <g key={`barrier-label-${b.id}`} data-barrier-label={b.id} data-barrier-label-y={labelY.toFixed(1)}>
        <rect
          x={clamp(labelCx - labelBoxW / 2, 6, W - labelBoxW - 6)}
          y={labelY - 12}
          width={labelBoxW}
          height={22}
          rx={4}
          fill={hexToRgba(theme.palette.bg, 0.94)}
        />
        <text
          x={clamp(labelCx, labelBoxW / 2 + 6, W - labelBoxW / 2 - 6)}
          y={labelY}
          textAnchor="middle"
          dominantBaseline="middle"
          fill={theme.palette.text}
          fontSize={16}
          fontWeight={800}
          fontFamily={SANS_FONT}
        >
          {b.label}
        </text>
      </g>
    );
  };

  const renderRotor = (r: ChamberRotor, idx: number) => {
    const active = progress >= r.activeFrom && progress <= r.activeTo;
    const spinSpan = Math.max(0.01, r.activeTo - r.activeFrom);
    const localRot = active
      ? ((progress - r.activeFrom) / spinSpan) * 360 * 2
      : progress > r.activeTo
        ? 720
        : 0;
    return (
      <g key={`rotor-${r.id ?? idx}`} data-rotor-deg={localRot.toFixed(1)}>
        <g transform={`rotate(${localRot.toFixed(1)} ${r.cx} ${r.cy})`}>
          <circle
            cx={r.cx}
            cy={r.cy}
            r={r.radius}
            fill={hexToRgba(theme.palette.surface, 0.85)}
            stroke={theme.palette.accent}
            strokeWidth={3}
          />
          {Array.from({ length: r.bladeCount }, (_, bi) => {
            const angle = (bi / r.bladeCount) * Math.PI * 2;
            return (
              <line
                key={bi}
                x1={r.cx}
                y1={r.cy}
                x2={r.cx + Math.cos(angle) * (r.radius - 4)}
                y2={r.cy + Math.sin(angle) * (r.radius - 4)}
                stroke={theme.palette.text}
                strokeWidth={3}
                strokeLinecap="round"
              />
            );
          })}
          <circle cx={r.cx} cy={r.cy} r={8} fill={theme.palette.accent} />
        </g>
        {r.label && (
          <text
            x={r.cx}
            y={r.cy + r.radius + 22}
            textAnchor="middle"
            fill={theme.palette.text}
            fontSize={16}
            fontWeight={800}
            fontFamily={SANS_FONT}
          >
            {r.label}
          </text>
        )}
      </g>
    );
  };

  const renderFlow = (f: ChamberFlow, idx: number) => {
    const color = theme.semantic[f.tone];
    const pts = f.points.map(([px, py]) => `${px},${py}`).join(' ');
    const isActive = progress >= f.activeFrom && progress <= f.activeTo;
    const span = Math.max(0.01, f.activeTo - f.activeFrom);
    const localT = clamp((progress - f.activeFrom) / span, 0, 1);

    const totalLen = f.sketchReveal ? polylineTotalLength(f.points) : 0;
    const sketchT = f.sketchReveal ? windowProgress(progress, f.activeFrom, Math.min(1, f.activeFrom + 0.35)) : 1;
    const particleOffsets = [0, 0.25, 0.5, 0.75];
    return (
      <g key={`flow-${f.id ?? idx}`} opacity={isActive ? 1 : 0.35}>
        <polyline
          points={pts}
          fill="none"
          stroke={hexToRgba(color, 0.45)}
          strokeWidth={5}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={
            f.sketchReveal
              ? `${totalLen.toFixed(1)} ${totalLen.toFixed(1)}`
              : f.particleStyle === 'pulse'
                ? '10 8'
                : undefined
          }
          strokeDashoffset={f.sketchReveal ? (totalLen * (1 - sketchT)).toFixed(1) : undefined}
          data-sketch-reveal={f.sketchReveal ? sketchT.toFixed(2) : undefined}
        />
        {isActive &&
          particleOffsets.map((off, pi) => {
            const raw = (localT * 1.8 + off) % 1;
            const posT =
              f.direction === 'reverse'
                ? 1 - raw
                : f.direction === 'bidirectional'
                  ? pi % 2 === 0
                    ? raw
                    : 1 - raw
                  : raw;
            const pt = pointOnPolyline(f.points, posT);
            if (f.particleStyle === 'arrow') {
              const rot = f.direction === 'reverse' ? pt.angleDeg + 180 : pt.angleDeg;
              return (
                <polygon
                  key={pi}
                  points="10,0 -6,-6 -3,0 -6,6"
                  fill={color}
                  transform={`translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}) rotate(${rot.toFixed(1)})`}
                />
              );
            }
            if (f.particleStyle === 'packet') {
              return (
                <rect
                  key={pi}
                  x={pt.x - 6}
                  y={pt.y - 6}
                  width={12}
                  height={12}
                  rx={3}
                  fill={color}
                />
              );
            }
            return <circle key={pi} cx={pt.x} cy={pt.y} r={f.particleStyle === 'droplet' ? 7 : 6} fill={color} />;
          })}
      </g>
    );
  };

  return (
    <>
      <defs>
        <pattern id="md-hatch-structure" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="10" stroke={theme.semantic.structure} strokeWidth="1.5" strokeOpacity="0.22" />
        </pattern>
        <pattern id="md-hatch-substrate" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <line x1="0" y1="0" x2="0" y2="12" stroke={theme.semantic.substrate} strokeWidth="1.5" strokeOpacity="0.26" />
        </pattern>
      </defs>
      {diagram.zones.map(renderZoneBase)}
      {(diagram.levels ?? []).map(renderLevel)}
      {(diagram.barriers ?? []).map(renderBarrierBody)}
      {(diagram.flows ?? []).map(renderFlow)}
      {(diagram.rotors ?? []).map(renderRotor)}
      {!hideLabels && diagram.zones.map(renderZoneLabel)}
      {!hideLabels && (diagram.barriers ?? []).map(renderBarrierLabel)}
      {!hideLabels && (diagram.callouts ?? []).map((c, idx) => {
        const cColor = c.tone ? theme.semantic[c.tone] : theme.palette.text;
        const boxW = Math.min(260, Math.max(96, c.text.length * 11 + 26));
        const boxX = clamp(c.x - boxW / 2, 12, W - boxW - 12);
        const boxY = clamp(c.y - 18, 12, H - 48);
        const stamp = c.stampAt !== undefined ? springStampMetrics(progress, c.stampAt) : null;
        const sweepStart = c.stampAt !== undefined ? Math.max(0, c.stampAt - 0.12) : 0.14;
        const hlT = c.highlightBand ? windowProgress(progress, sweepStart, Math.min(1, sweepStart + 0.36)) : 0;
        const pivotX = boxX + boxW / 2;
        const pivotY = boxY + 18;
        const stampTransform = stamp
          ? `translate(${pivotX.toFixed(1)}, ${pivotY.toFixed(1)}) scale(${stamp.scale.toFixed(3)}) translate(${(-pivotX).toFixed(1)}, ${(-pivotY).toFixed(1)})`
          : undefined;

        return (
          <g
            key={`callout-${idx}`}
            opacity={stamp ? stamp.opacity : 1}
            data-callout-stamp={stamp ? stamp.scale.toFixed(2) : undefined}
            data-callout-borderless="true"
          >
            {c.targetX !== undefined && c.targetY !== undefined && (
              <>
                <line
                  x1={pivotX}
                  y1={boxY + 28}
                  x2={c.targetX}
                  y2={c.targetY}
                  stroke={cColor}
                  strokeWidth={1.5}
                  strokeDasharray="3 3"
                  opacity={0.78}
                />
                <circle cx={c.targetX} cy={c.targetY} r={3} fill={cColor} />
              </>
            )}
            <g transform={stampTransform}>
              <rect
                x={boxX + 4}
                y={boxY + 2}
                width={boxW - 8}
                height={32}
                rx={4}
                fill={hexToRgba(theme.palette.bg, 0.84)}
              />
              <line
                x1={boxX + 6}
                y1={boxY + 7}
                x2={boxX + 6}
                y2={boxY + 29}
                stroke={cColor}
                strokeWidth={3}
                strokeLinecap="round"
              />
              {c.highlightBand && (
                <rect
                  x={boxX + 12}
                  y={boxY + 6}
                  width={(boxW - 20) * hlT}
                  height={24}
                  rx={4}
                  fill={hexToRgba(skin.highlightHex, skin.highlightAlpha)}
                  data-highlight-band={hlT.toFixed(2)}
                />
              )}
              <text
                x={boxX + boxW / 2 + 2}
                y={boxY + 19}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={cColor}
                fontSize={17}
                fontWeight={800}
                fontFamily={SANS_FONT}
              >
                {c.text}
              </text>
            </g>
          </g>
        );
      })}
      {(diagram.dimensions ?? []).map((d: ChamberDimension, idx: number) => {
        const revealAt = clamp(d.revealAt ?? 0.2, 0.05, 0.45);
        const dimT = windowProgress(progress, revealAt, Math.min(1, revealAt + 0.16));
        const dx = d.x2 - d.x1;
        const dy = d.y2 - d.y1;
        const len = Math.max(1, Math.hypot(dx, dy));
        const nx = -dy / len;
        const ny = dx / len;
        const ux = dx / len;
        const uy = dy / len;
        const off = d.offsetPx ?? 0;
        const sx1 = clamp(d.x1 + nx * off, 8, W - 8);
        const sy1 = clamp(d.y1 + ny * off, 8, H - 8);
        const sx2 = clamp(d.x2 + nx * off, 8, W - 8);
        const sy2 = clamp(d.y2 + ny * off, 8, H - 8);
        const extSign = off === 0 ? 1 : Math.sign(off);
        const ex1 = clamp(sx1 + nx * extSign * 6, 4, W - 4);
        const ey1 = clamp(sy1 + ny * extSign * 6, 4, H - 4);
        const ex2 = clamp(sx2 + nx * extSign * 6, 4, W - 4);
        const ey2 = clamp(sy2 + ny * extSign * 6, 4, H - 4);
        const midX = (sx1 + sx2) / 2;
        const midY = (sy1 + sy2) / 2;
        const dColor =
          d.tone === 'danger'
            ? theme.semantic.danger
            : d.tone === 'neutral'
              ? theme.palette.muted
              : theme.palette.accent;
        // Tick marks angled cleanly along dimension endpoints
        const tickHalf = 6;
        const tx = (nx + ux) * 0.707 * tickHalf;
        const ty = (ny + uy) * 0.707 * tickHalf;
        const labelW = Math.min(220, Math.max(54, d.label.length * 9.6 + 14));
        const labelH = 24;
        return (
          <g
            key={`dim-${d.id ?? idx}`}
            data-dimension-id={d.id ?? String(idx)}
            data-dimension-progress={dimT.toFixed(2)}
            opacity={dimT <= 0.01 ? 0 : clamp(dimT * 1.4, 0, 1)}
          >
            {Math.abs(off) >= 3 && (
              <>
                <line
                  x1={d.x1}
                  y1={d.y1}
                  x2={ex1}
                  y2={ey1}
                  stroke={dColor}
                  strokeWidth={1.5}
                  opacity={0.65}
                />
                <line
                  x1={d.x2}
                  y1={d.y2}
                  x2={ex2}
                  y2={ey2}
                  stroke={dColor}
                  strokeWidth={1.5}
                  opacity={0.65}
                />
              </>
            )}
            <line
              x1={sx1}
              y1={sy1}
              x2={sx1 + (sx2 - sx1) * dimT}
              y2={sy1 + (sy2 - sy1) * dimT}
              stroke={dColor}
              strokeWidth={1.75}
            />
            <line x1={sx1 - tx} y1={sy1 - ty} x2={sx1 + tx} y2={sy1 + ty} stroke={dColor} strokeWidth={2} />
            <line x1={sx2 - tx} y1={sy2 - ty} x2={sx2 + tx} y2={sy2 + ty} stroke={dColor} strokeWidth={2} />
            <rect
              x={clamp(midX - labelW / 2, 6, W - labelW - 6)}
              y={clamp(midY - labelH / 2, 6, H - labelH - 6)}
              width={labelW}
              height={labelH}
              rx={4}
              fill={theme.palette.bg}
            />
            <text
              x={clamp(midX, labelW / 2 + 6, W - labelW / 2 - 6)}
              y={clamp(midY + 1, labelH / 2 + 6, H - labelH / 2 - 6)}
              textAnchor="middle"
              dominantBaseline="middle"
              fill={dColor}
              fontSize={14}
              fontWeight={800}
              fontFamily={MONO_FONT}
            >
              {d.label}
            </text>
          </g>
        );
      })}
    </>
  );
};

// ---------------------------------------------------------------------------
// 2. System Flow View
// ---------------------------------------------------------------------------

const SystemFlowSvg: React.FC<{
  diagram: SystemFlowDiagram;
  progress: number;
  theme: ResolvedMotionDiagramTheme;
}> = ({ diagram, progress, theme }) => {
  const centers = resolveSystemFlowNodeCenters(diagram.layout, diagram.nodes);
  const centerMap = new Map(centers.map((c) => [c.id, c]));

  const nodeStateColor = (state: 'normal' | 'active' | 'strained' | 'blocked' | undefined) => {
    switch (state) {
      case 'active':
        return theme.palette.accent;
      case 'strained':
        return '#D97706';
      case 'blocked':
        return theme.semantic.danger;
      default:
        return theme.palette.border;
    }
  };

  return (
    <>
      {diagram.edges.map((edge, idx) => {
        const from = centerMap.get(edge.from);
        const to = centerMap.get(edge.to);
        if (!from || !to) return null;
        const isCongested = edge.congestedAt !== undefined && progress >= edge.congestedAt;
        const baseColor = isCongested
          ? theme.semantic.danger
          : edge.tone
            ? theme.semantic[edge.tone]
            : theme.palette.accent;

        const midX = (from.x + to.x) / 2;
        const midY = (from.y + to.y) / 2 - (edge.curved ? 48 : 0);
        const d = edge.curved
          ? `M ${from.x} ${from.y} Q ${midX} ${midY} ${to.x} ${to.y}`
          : `M ${from.x} ${from.y} L ${to.x} ${to.y}`;

        const active = progress >= edge.flowActiveFrom && progress <= edge.flowActiveTo;
        const span = Math.max(0.01, edge.flowActiveTo - edge.flowActiveFrom);
        const localT = clamp((progress - edge.flowActiveFrom) / span, 0, 1);

        const packetPoints: Array<[number, number]> = edge.curved
          ? [
              [from.x, from.y],
              [midX, midY],
              [to.x, to.y],
            ]
          : [
              [from.x, from.y],
              [to.x, to.y],
            ];

        return (
          <g key={`edge-${idx}`} data-edge-congested={isCongested ? 'true' : 'false'}>
            <path
              d={d}
              fill="none"
              stroke={hexToRgba(baseColor, isCongested ? 0.85 : 0.45)}
              strokeWidth={isCongested ? 6 : 4.5}
              strokeDasharray={isCongested ? '10 6' : undefined}
            />
            {active &&
              [0.15, 0.5, 0.85].map((off, pi) => {
                const raw = (localT * 1.6 + off) % 1;
                const pos = edge.bidirectional && pi % 2 === 1 ? 1 - raw : raw;
                const pt = pointOnPolyline(packetPoints, pos);
                return <circle key={pi} cx={pt.x} cy={pt.y} r={6} fill={baseColor} />;
              })}
            {edge.label && (
              <text
                x={midX}
                y={midY - 14}
                textAnchor="middle"
                fill={theme.palette.muted}
                fontSize={15}
                fontWeight={700}
                fontFamily={SANS_FONT}
              >
                {edge.label}
              </text>
            )}
          </g>
        );
      })}

      {diagram.nodes.map((node) => {
        const c = centerMap.get(node.id);
        if (!c) return null;
        const switched = node.switchAt !== undefined && progress >= node.switchAt;
        const activeState = switched ? (node.stateTo ?? node.stateFrom) : node.stateFrom;
        const borderColor = nodeStateColor(activeState);
        const w = 152;
        const h = node.sublabel ? 86 : 68;
        const rx = node.shape === 'cloud' ? 32 : node.shape === 'hub' ? 18 : 10;

        return (
          <g key={`node-${node.id}`} data-node-id={node.id} data-node-state={activeState ?? 'normal'}>
            {node.shape === 'iso-block' ? (
              <IsoBlockSvg
                x={c.x - w / 2}
                y={c.y - h / 2}
                width={w}
                height={h}
                depth={14}
                fillHex={borderColor === theme.palette.border ? theme.palette.surface : borderColor}
                strokeHex={borderColor}
                fillAlpha={activeState && activeState !== 'normal' ? 0.24 : 0.92}
                strokeWidth={activeState && activeState !== 'normal' ? 3.5 : 2}
                opaqueBgHex={theme.palette.surface}
              />
            ) : (
              <rect
                x={c.x - w / 2}
                y={c.y - h / 2}
                width={w}
                height={h}
                rx={rx}
                fill={theme.palette.surface}
                stroke={borderColor}
                strokeWidth={activeState && activeState !== 'normal' ? 3.5 : 2}
              />
            )}
            {node.shape === 'tank' && (
              <rect
                x={c.x - w / 2 + 6}
                y={c.y + h / 2 - 14}
                width={w - 12}
                height={8}
                rx={3}
                fill={hexToRgba(borderColor, 0.45)}
              />
            )}
            <text
              x={c.x}
              y={node.sublabel ? c.y - 10 : c.y + 2}
              textAnchor="middle"
              dominantBaseline="middle"
              fill={theme.palette.text}
              fontSize={17}
              fontWeight={800}
              fontFamily={SANS_FONT}
            >
              {node.label}
            </text>
            {node.sublabel && (
              <text
                x={c.x}
                y={c.y + 18}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={theme.palette.muted}
                fontSize={13}
                fontWeight={700}
                fontFamily={SANS_FONT}
              >
                {node.sublabel}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
};

// ---------------------------------------------------------------------------
// 3. Dynamic Chart View
// ---------------------------------------------------------------------------

const DynamicChartSvg: React.FC<{
  diagram: DynamicChartDiagram;
  progress: number;
  theme: ResolvedMotionDiagramTheme;
}> = ({ diagram, progress, theme }) => {
  if (diagram.mode === 'stacked-threshold' && diagram.columns) {
    const cols = diagram.columns;
    const maxColVal = Math.max(
      diagram.threshold ? diagram.threshold.value * 1.18 : 0,
      ...cols.map((c) => c.segments.reduce((s, seg) => s + Math.max(seg.fromValue, seg.toValue), 0)),
      1,
    );
    const chartLeft = 110;
    const chartRight = 910;
    const chartTop = 58;
    const chartBottom = 472;
    const chartH = chartBottom - chartTop;
    const colSpan = (chartRight - chartLeft) / cols.length;
    const barW = Math.min(170, colSpan * 0.56);

    return (
      <>
        <line x1={chartLeft} y1={chartBottom} x2={chartRight} y2={chartBottom} stroke={theme.palette.border} strokeWidth={2} />
        <line x1={chartLeft} y1={chartTop} x2={chartLeft} y2={chartBottom} stroke={theme.palette.border} strokeWidth={2} />

        {cols.map((col, ci) => {
          const cx = chartLeft + colSpan * (ci + 0.5);
          let stackY = chartBottom;
          let runningSum = 0;
          return (
            <g key={`col-${ci}`}>
              {col.segments.map((seg, si) => {
                const segT = windowProgress(progress, seg.revealAt, Math.min(1, seg.revealAt + 0.35));
                const val = seg.fromValue + (seg.toValue - seg.fromValue) * segT;
                runningSum += val;
                const segH = (val / maxColVal) * chartH;
                const y = stackY - segH;
                stackY = y;
                const color = theme.semantic[seg.tone];
                return (
                  <rect
                    key={`seg-${si}`}
                    x={cx - barW / 2}
                    y={y}
                    width={barW}
                    height={Math.max(0, segH)}
                    fill={hexToRgba(color, 0.85)}
                    stroke={theme.palette.bg}
                    strokeWidth={1.5}
                    data-seg-height={segH.toFixed(1)}
                  />
                );
              })}
              {diagram.threshold && runningSum > diagram.threshold.value && (
                <text
                  x={cx}
                  y={Math.max(24, stackY - 14)}
                  textAnchor="middle"
                  fill={theme.semantic.danger}
                  fontSize={16}
                  fontWeight={800}
                  fontFamily={MONO_FONT}
                >
                  +{Number((runningSum - diagram.threshold.value).toFixed(1))} OVER
                </text>
              )}
              <text
                x={cx}
                y={chartBottom + 32}
                textAnchor="middle"
                fill={theme.palette.text}
                fontSize={19}
                fontWeight={800}
                fontFamily={SANS_FONT}
              >
                {col.label}
              </text>
            </g>
          );
        })}

        {diagram.threshold && (() => {
          const ty = chartBottom - (diagram.threshold.value / maxColVal) * chartH;
          const tColor = diagram.threshold.tone === 'danger' ? theme.semantic.danger : theme.palette.accent;
          return (
            <g>
              <line x1={chartLeft} y1={ty} x2={chartRight} y2={ty} stroke={tColor} strokeWidth={3} strokeDasharray="10 6" />
              <rect x={chartRight - 170} y={ty - 32} width={164} height={26} rx={6} fill={theme.palette.bg} stroke={tColor} strokeWidth={1.5} />
              <text x={chartRight - 88} y={ty - 18} textAnchor="middle" dominantBaseline="middle" fill={tColor} fontSize={15} fontWeight={800} fontFamily={SANS_FONT}>
                {diagram.threshold.label}
              </text>
            </g>
          );
        })()}
      </>
    );
  }

  if (diagram.mode === 'animated-curve' && diagram.series) {
    const chartLeft = 110;
    const chartRight = 910;
    const chartTop = 76;
    const chartBottom = 466;
    const chartW = chartRight - chartLeft;
    const chartH = chartBottom - chartTop;

    const allY = diagram.series.flatMap((s) => s.points.map((p) => p.yValue));
    if (diagram.threshold) allY.push(diagram.threshold.value);
    const minY = Math.min(0, ...allY);
    const maxY = Math.max(...allY, minY + 1);
    const ySpan = Math.max(1e-3, maxY - minY);
    const drawProg = windowProgress(progress, 0.05, 0.9);

    return (
      <>
        <defs>
          {diagram.series.map((series, si) => {
            const color = theme.semantic[series.tone];
            const clipPts: Array<[number, number]> = series.points.map((pt, pi) => [
              chartLeft + (pi / Math.max(1, series.points.length - 1)) * chartW,
              chartBottom - ((pt.yValue - minY) / ySpan) * chartH,
            ]);
            const clipTip = clipPts.length >= 2 ? pointOnPolyline(clipPts, drawProg) : null;
            const clipWidth = clipTip ? Math.max(0, clipTip.x - chartLeft) : chartW * drawProg;
            return (
              <React.Fragment key={`curve-defs-${si}`}>
                <linearGradient id={`md-area-grad-${si}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                </linearGradient>
                <clipPath id={`md-area-clip-${si}`}>
                  <rect x={chartLeft} y={chartTop - 16} width={clipWidth.toFixed(1)} height={chartH + 24} />
                </clipPath>
              </React.Fragment>
            );
          })}
        </defs>
        <line x1={chartLeft} y1={chartBottom} x2={chartRight} y2={chartBottom} stroke={theme.palette.border} strokeWidth={2} />
        <line x1={chartLeft} y1={chartTop} x2={chartLeft} y2={chartBottom} stroke={theme.palette.border} strokeWidth={2} />
        {diagram.threshold && (() => {
          const ty = chartBottom - ((diagram.threshold.value - minY) / ySpan) * chartH;
          const tColor = diagram.threshold.tone === 'danger' ? theme.semantic.danger : theme.palette.accent;
          return (
            <g>
              <line x1={chartLeft} y1={ty} x2={chartRight} y2={ty} stroke={tColor} strokeWidth={2.5} strokeDasharray="8 6" />
              <text x={chartRight - 8} y={ty - 10} textAnchor="end" fill={tColor} fontSize={16} fontWeight={800} fontFamily={SANS_FONT}>
                {diagram.threshold.label}
              </text>
            </g>
          );
        })()}
        {diagram.series.map((series, si) => {
          const color = theme.semantic[series.tone];
          const pts = series.points.map((pt, pi) => {
            const px = chartLeft + (pi / Math.max(1, series.points.length - 1)) * chartW;
            const py = chartBottom - ((pt.yValue - minY) / ySpan) * chartH;
            return { px, py, xLabel: pt.xLabel };
          });
          let pathLen = 0;
          for (let i = 1; i < pts.length; i += 1) {
            pathLen += Math.hypot(pts[i].px - pts[i - 1].px, pts[i].py - pts[i - 1].py);
          }
          const dashOffset = pathLen * (1 - drawProg);
          const polyPairs: Array<[number, number]> = pts.map((p) => [p.px, p.py]);
          const areaPath =
            pts.length >= 2
              ? `M ${pts[0].px.toFixed(1)} ${pts[0].py.toFixed(1)} ` +
                pts
                  .slice(1)
                  .map((p) => `L ${p.px.toFixed(1)} ${p.py.toFixed(1)}`)
                  .join(' ') +
                ` L ${pts[pts.length - 1].px.toFixed(1)} ${chartBottom.toFixed(1)} L ${pts[0].px.toFixed(1)} ${chartBottom.toFixed(1)} Z`
              : '';
          const tipPt = polyPairs.length >= 2 ? pointOnPolyline(polyPairs, drawProg) : null;
          return (
            <g key={`series-${si}`}>
              {areaPath && (
                <path
                  d={areaPath}
                  fill={`url(#md-area-grad-${si})`}
                  clipPath={`url(#md-area-clip-${si})`}
                  data-area-gradient={`md-area-grad-${si}`}
                />
              )}
              <polyline
                points={pts.map((p) => `${p.px.toFixed(1)},${p.py.toFixed(1)}`).join(' ')}
                fill="none"
                stroke={color}
                strokeWidth={4.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={pathLen || 1}
                strokeDashoffset={dashOffset.toFixed(1)}
                data-dash-offset={dashOffset.toFixed(1)}
              />
              {tipPt && drawProg > 0.01 && (
                <g data-tracking-tip={`${tipPt.x.toFixed(1)},${tipPt.y.toFixed(1)}`}>
                  <circle cx={tipPt.x} cy={tipPt.y} r={10} fill={hexToRgba(color, 0.24)} />
                  <circle cx={tipPt.x} cy={tipPt.y} r={5} fill={color} stroke={theme.palette.bg} strokeWidth={2} />
                </g>
              )}
              {si === 0 &&
                pts.map((p, pi) => (
                  <text
                    key={`xl-${pi}`}
                    x={p.px}
                    y={chartBottom + 30}
                    textAnchor="middle"
                    fill={theme.palette.muted}
                    fontSize={16}
                    fontWeight={700}
                    fontFamily={MONO_FONT}
                  >
                    {p.xLabel}
                  </text>
                ))}
              <rect x={chartLeft + 24 + si * 240} y={24} width={16} height={16} rx={4} fill={color} />
              <text x={chartLeft + 48 + si * 240} y={37} fill={theme.palette.text} fontSize={17} fontWeight={800} fontFamily={SANS_FONT}>
                {series.label}
              </text>
            </g>
          );
        })}
      </>
    );
  }

  // counter-gauge
  const counters = diagram.counters ?? [];
  const cellW = W / Math.max(1, counters.length);
  const t = windowProgress(progress, 0.06, 0.68);
  return (
    <>
      {counters.map((c, idx) => {
        const cx = cellW * (idx + 0.5);
        const cy = 240;
        const val = c.fromValue + (c.toValue - c.fromValue) * t;
        const maxVal = c.gaugeMax ?? Math.max(Math.abs(c.toValue), 100);
        const ratio = clamp(val / maxVal, 0, 1);
        const color = theme.semantic[c.tone];
        const roundedVal = Math.round(val);
        const valText =
          Math.abs(c.toValue) >= 1000 ? roundedVal.toLocaleString('en-US') : String(roundedVal);
        const prefixText = c.prefix
          ? /[A-Za-z0-9]$/.test(c.prefix)
            ? `${c.prefix} `
            : c.prefix
          : '';
        const formatted = `${prefixText}${valText}${c.suffix ?? ''}`;
        const r = 104;
        const circ = 2 * Math.PI * r;

        return (
          <g key={`counter-${idx}`} data-counter-value={Math.round(val)}>
            {c.visual === 'ring' ? (
              <>
                <circle cx={cx} cy={cy} r={r} fill="none" stroke={theme.palette.border} strokeWidth={18} />
                <circle
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill="none"
                  stroke={color}
                  strokeWidth={18}
                  strokeDasharray={circ.toFixed(1)}
                  strokeDashoffset={(circ * (1 - ratio)).toFixed(1)}
                  transform={`rotate(-90 ${cx} ${cy})`}
                />
              </>
            ) : c.visual === 'basin' ? (
              <>
                <rect x={cx - 100} y={cy - 100} width={200} height={200} rx={16} fill={theme.palette.surface} stroke={theme.palette.border} strokeWidth={3} />
                <rect
                  x={cx - 96}
                  y={cy + 96 - 192 * ratio}
                  width={192}
                  height={192 * ratio}
                  rx={12}
                  fill={hexToRgba(color, 0.65)}
                />
              </>
            ) : (
              <>
                <rect x={cx - 135} y={cy - 22} width={270} height={44} rx={12} fill={theme.palette.surface} stroke={theme.palette.border} strokeWidth={2} />
                <rect x={cx - 135} y={cy - 22} width={270 * ratio} height={44} rx={12} fill={color} />
              </>
            )}
            <text
              x={cx}
              y={c.visual === 'bar' ? cy - 58 : cy + 8}
              textAnchor="middle"
              dominantBaseline="middle"
              fill={theme.palette.text}
              fontSize={
                c.visual !== 'bar' && formatted.length > 7
                  ? Math.max(22, Math.round(40 * (7 / formatted.length)))
                  : 40
              }
              fontWeight={800}
              fontFamily={MONO_FONT}
            >
              {formatted}
            </text>
            <text x={cx} y={420} textAnchor="middle" fill={theme.palette.text} fontSize={22} fontWeight={800} fontFamily={SANS_FONT}>
              {c.label}
            </text>
            {c.sublabel && (
              <text x={cx} y={452} textAnchor="middle" fill={theme.palette.muted} fontSize={16} fontWeight={700} fontFamily={SANS_FONT}>
                {c.sublabel}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
};

// ---------------------------------------------------------------------------
// 4. Corridor Motion View
// ---------------------------------------------------------------------------

const CorridorMotionSvg: React.FC<{
  diagram: CorridorMotionDiagram;
  progress: number;
  theme: ResolvedMotionDiagramTheme;
}> = ({ diagram, progress, theme }) => {
  const hasSteps = Boolean(diagram.steps && diagram.steps.length > 0);
  const laneAreaH = hasSteps ? H - 115 : H;

  return (
    <>
      {diagram.lanes.map((lane) => {
        const isHoriz = lane.orientation === 'horizontal';
        const hasEdgeLabels = Boolean(lane.startEdgeLabel || lane.endEdgeLabel);
        const horizPad = hasEdgeLabels ? 135 : 60;
        const vertPad = hasEdgeLabels ? 72 : 45;
        const laneW = isHoriz ? W - horizPad * 2 : lane.widthFraction * W;
        const laneH = isHoriz ? lane.widthFraction * laneAreaH : laneAreaH - vertPad * 2;
        const laneX = isHoriz ? horizPad : lane.centerFraction * W - laneW / 2;
        const laneY = isHoriz ? lane.centerFraction * laneAreaH - laneH / 2 : vertPad;

        const laneBlockers = (diagram.blockers ?? []).filter(
          (b) => (b.laneId ?? diagram.lanes[0]?.id) === lane.id,
        );
        const laneBodies = diagram.bodies.filter((b) => b.laneId === lane.id);
        const laneLabelY = isHoriz
          ? Math.max(22, laneY - 16)
          : lane.startEdgeLabel
            ? Math.max(22, laneY - 46)
            : Math.max(22, laneY - 18);

        return (
          <g key={`lane-${lane.id}`}>
            <rect
              x={laneX}
              y={laneY}
              width={laneW}
              height={laneH}
              rx={14}
              fill={hexToRgba(theme.semantic.fluid, 0.16)}
              stroke={theme.palette.border}
              strokeWidth={2.5}
            />
            {lane.label && (
              <text
                x={laneX + laneW / 2}
                y={laneLabelY}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={theme.palette.text}
                fontSize={18}
                fontWeight={800}
                fontFamily={SANS_FONT}
              >
                {lane.label}
              </text>
            )}
            {lane.startEdgeLabel && (
              <text
                x={isHoriz ? laneX - 14 : laneX + laneW / 2}
                y={isHoriz ? laneY + laneH / 2 : laneY - 16}
                textAnchor={isHoriz ? 'end' : 'middle'}
                dominantBaseline="middle"
                fill={theme.palette.muted}
                fontSize={15}
                fontWeight={700}
                fontFamily={SANS_FONT}
              >
                {lane.startEdgeLabel}
              </text>
            )}
            {lane.endEdgeLabel && (
              <text
                x={isHoriz ? laneX + laneW + 14 : laneX + laneW / 2}
                y={isHoriz ? laneY + laneH / 2 : laneY + laneH + 22}
                textAnchor={isHoriz ? 'start' : 'middle'}
                dominantBaseline="middle"
                fill={theme.palette.muted}
                fontSize={15}
                fontWeight={700}
                fontFamily={SANS_FONT}
              >
                {lane.endEdgeLabel}
              </text>
            )}

            {laneBlockers.map((bl) => {
              const { closed, stateLabel } = interpolateBlockerClosed(bl, progress);
              const bx = isHoriz ? laneX + bl.positionProgress * laneW : laneX + laneW / 2;
              const by = isHoriz ? laneY + laneH / 2 : laneY + bl.positionProgress * laneH;

              if (bl.kind === 'swing-arm-pair') {
                const armLen = (isHoriz ? laneH : laneW) * 0.46;
                const openAngle = 72 * (1 - closed);
                return (
                  <g key={`blocker-${bl.id}`} data-blocker-closed={closed.toFixed(2)}>
                    <line
                      x1={bx}
                      y1={laneY}
                      x2={bx - Math.sin((openAngle * Math.PI) / 180) * armLen}
                      y2={laneY + Math.cos((openAngle * Math.PI) / 180) * armLen}
                      stroke={closed > 0.7 ? theme.semantic.danger : theme.palette.accent}
                      strokeWidth={9}
                      strokeLinecap="round"
                    />
                    <line
                      x1={bx}
                      y1={laneY + laneH}
                      x2={bx - Math.sin((openAngle * Math.PI) / 180) * armLen}
                      y2={laneY + laneH - Math.cos((openAngle * Math.PI) / 180) * armLen}
                      stroke={closed > 0.7 ? theme.semantic.danger : theme.palette.accent}
                      strokeWidth={9}
                      strokeLinecap="round"
                    />
                    {(bl.label || stateLabel) && (
                      <text
                        x={bx}
                        y={laneY + laneH + 26}
                        textAnchor="middle"
                        fill={theme.palette.text}
                        fontSize={16}
                        fontWeight={800}
                        fontFamily={SANS_FONT}
                      >
                        {stateLabel ? `${bl.label ?? 'Gate'}: ${stateLabel}` : bl.label}
                      </text>
                    )}
                  </g>
                );
              }

              const defaultBlockerLabel =
                bl.kind === 'valve' ? 'Valve' : bl.kind === 'lock-chamber' ? 'Lock' : 'Barrier';
              // sliding-gate / lock-chamber / valve
              const gateSpan = (isHoriz ? laneH : laneW) * clamp(closed, 0.08, 1);
              return (
                <g key={`blocker-${bl.id}`} data-blocker-closed={closed.toFixed(2)}>
                  <rect
                    x={isHoriz ? bx - 10 : laneX + (laneW - gateSpan) / 2}
                    y={isHoriz ? laneY + (laneH - gateSpan) / 2 : by - 10}
                    width={isHoriz ? 20 : gateSpan}
                    height={isHoriz ? gateSpan : 20}
                    rx={4}
                    fill={closed > 0.65 ? theme.semantic.danger : theme.palette.accent}
                  />
                  {(bl.label || stateLabel) && (
                    <text
                      x={bx}
                      y={laneY + laneH + 26}
                      textAnchor="middle"
                      fill={theme.palette.text}
                      fontSize={16}
                      fontWeight={800}
                      fontFamily={SANS_FONT}
                    >
                      {stateLabel ? `${bl.label ?? defaultBlockerLabel}: ${stateLabel}` : bl.label}
                    </text>
                  )}
                </g>
              );
            })}

            {(() => {
              const hasForward = laneBodies.some((b) => b.direction === 'forward');
              const hasReverse = laneBodies.some((b) => b.direction === 'reverse');
              const splitTwoWay = hasForward && hasReverse;
              const crossSpan = isHoriz ? laneH : laneW;
              return (
                <>
                  {splitTwoWay && (
                    <line
                      x1={isHoriz ? laneX + 12 : laneX + laneW / 2}
                      y1={isHoriz ? laneY + laneH / 2 : laneY + 12}
                      x2={isHoriz ? laneX + laneW - 12 : laneX + laneW / 2}
                      y2={isHoriz ? laneY + laneH / 2 : laneY + laneH - 12}
                      stroke={theme.palette.border}
                      strokeWidth={1.5}
                      strokeDasharray="10 8"
                      opacity={0.7}
                    />
                  )}
                  {laneBodies.map((body) => {
                    const t = smoothEase(progress);
                    let pos = body.startProgress + (body.endProgress - body.startProgress) * t;
                    if (body.stopsAtBlocker && laneBlockers.length > 0) {
                      const nearest = laneBlockers[0];
                      const { closed } = interpolateBlockerClosed(nearest, progress);
                      if (closed > 0.45) {
                        pos = body.direction === 'forward'
                          ? Math.min(pos, nearest.positionProgress - 0.06)
                          : Math.max(pos, nearest.positionProgress + 0.06);
                      }
                    }
                    const trackOffset = splitTwoWay
                      ? body.direction === 'forward'
                        ? -crossSpan * 0.23
                        : crossSpan * 0.23
                      : 0;
                    const bx = isHoriz ? laneX + pos * laneW : laneX + laneW / 2 + trackOffset;
                    const by = isHoriz ? laneY + laneH / 2 + trackOffset : laneY + pos * laneH;
                    const color = theme.semantic[body.tone];
                    const dirRot = isHoriz
                      ? body.direction === 'reverse'
                        ? 180
                        : 0
                      : body.direction === 'reverse'
                        ? -90
                        : 90;
                    return (
                      <g key={`body-${body.id}`} data-body-pos={pos.toFixed(3)} data-track-offset={trackOffset.toFixed(1)}>
                        {body.glyph === 'orb' ? (
                          <circle cx={bx} cy={by} r={16} fill={color} stroke={theme.palette.bg} strokeWidth={2.5} />
                        ) : body.glyph === 'vessel' ? (
                          <polygon
                            points="-28,-12 20,-12 34,0 20,12 -28,12"
                            fill={color}
                            stroke={theme.palette.bg}
                            strokeWidth={2}
                            transform={`translate(${bx.toFixed(1)}, ${by.toFixed(1)}) rotate(${dirRot})`}
                          />
                        ) : (
                          <rect
                            x={bx - 20}
                            y={by - 12}
                            width={40}
                            height={24}
                            rx={6}
                            fill={color}
                            stroke={theme.palette.bg}
                            strokeWidth={2}
                          />
                        )}
                        {body.label && (
                          <text
                            x={bx}
                            y={by - 22}
                            textAnchor="middle"
                            fill={theme.palette.text}
                            fontSize={14}
                            fontWeight={800}
                            fontFamily={SANS_FONT}
                          >
                            {body.label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </>
              );
            })()}
          </g>
        );
      })}

      {hasSteps && (
        <g>
          {diagram.steps!.map((st, si) => {
            const stepW = (W - 120) / diagram.steps!.length;
            const sx = 60 + stepW * si;
            const sy = H - 84;
            const isActive = progress >= st.activeFrom && progress <= st.activeTo;
            return (
              <g key={`step-${si}`}>
                <rect
                  x={sx + 8}
                  y={sy}
                  width={stepW - 16}
                  height={62}
                  rx={10}
                  fill={isActive ? hexToRgba(theme.palette.accent, 0.2) : theme.palette.surface}
                  stroke={isActive ? theme.palette.accent : theme.palette.border}
                  strokeWidth={isActive ? 2.5 : 1.5}
                />
                <text x={sx + 24} y={sy + 24} fill={theme.palette.accent} fontSize={14} fontWeight={800} fontFamily={MONO_FONT}>
                  {st.marker}
                </text>
                <text x={sx + 24} y={sy + 46} fill={theme.palette.text} fontSize={16} fontWeight={800} fontFamily={SANS_FONT}>
                  {st.label}
                </text>
              </g>
            );
          })}
        </g>
      )}
    </>
  );
};

// ---------------------------------------------------------------------------
// 5. Sequenced Matrix View
// ---------------------------------------------------------------------------

const SequencedMatrixView: React.FC<{
  diagram: SequencedMatrixDiagram;
  progress: number;
  theme: ResolvedMotionDiagramTheme;
}> = ({ diagram, progress, theme }) => {
  const statusColor = (status?: 'pass' | 'fail' | 'neutral' | 'warn') => {
    switch (status) {
      case 'pass':
        return '#16A34A';
      case 'fail':
        return theme.semantic.danger;
      case 'warn':
        return '#D97706';
      default:
        return theme.palette.muted;
    }
  };

  const isSparseRows = diagram.rows.length <= 3;

  return (
    <div
      data-matrix-centered={isSparseRows ? 'true' : undefined}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        gap: isSparseRows ? 18 : 12,
        justifyContent: 'center',
        minHeight: 0,
      }}
    >
      {/* Header row */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `1.25fr repeat(${diagram.columns.length}, 1fr)`,
          gap: 14,
          alignItems: 'center',
          padding: '0 10px',
        }}
      >
        <div />
        {diagram.columns.map((col) => {
          const colTone = col.tone ? theme.semantic[col.tone] : theme.palette.accent;
          return (
            <div
              key={col.id}
              style={{
                backgroundColor: hexToRgba(colTone, 0.14),
                border: `2px solid ${colTone}`,
                borderRadius: 10,
                padding: '10px 14px',
                textAlign: 'center',
              }}
            >
              {col.badge && (
                <div style={{ fontSize: 13, fontFamily: MONO_FONT, color: colTone, fontWeight: 800 }}>
                  {col.badge.toUpperCase()}
                </div>
              )}
              <div style={{ fontSize: 22, fontWeight: 800, color: theme.palette.text }}>{col.label}</div>
            </div>
          );
        })}
      </div>

      {/* Sequential rows — compress/cap reveal timing so all rows settle before exit cut */}
      {(() => {
        const rowFadeSpan = 0.14;
        const maxRevealEnd = 0.68;
        const maxRevealStart = maxRevealEnd - rowFadeSpan;
        const rawMaxStart = diagram.rows.reduce((m, r) => Math.max(m, r.revealAt), 0);
        const scaleStart = rawMaxStart > maxRevealStart ? maxRevealStart / rawMaxStart : 1;
        return diagram.rows.map((row, ri) => {
          const scaledStart = row.revealAt * scaleStart;
          const effectiveStart = ri === 0 ? scaledStart : Math.max(0.04 * ri, scaledStart);
          const rawAnim = windowProgress(progress, effectiveStart, Math.min(maxRevealEnd, effectiveStart + rowFadeSpan));
          const rowAnim = ri === 0 ? Math.max(0.55, rawAnim) : rawAnim;
          const translateY = (1 - rowAnim) * 14;
          return (
          <div
            key={`row-${ri}`}
            data-row-opacity={rowAnim.toFixed(2)}
            style={{
              display: 'grid',
              gridTemplateColumns: `1.25fr repeat(${diagram.columns.length}, 1fr)`,
              gap: 14,
              alignItems: 'center',
              padding: isSparseRows ? '18px 20px' : '14px 16px',
              borderRadius: 12,
              backgroundColor: row.highlight ? hexToRgba(theme.palette.accent, 0.12) : theme.palette.surface,
              border: `${row.highlight ? 2.5 : 1.5}px solid ${row.highlight ? theme.palette.accent : theme.palette.border}`,
              opacity: rowAnim,
              transform: `translateY(${translateY.toFixed(1)}px)`,
            }}
          >
            <div style={{ fontSize: 24, fontWeight: 800, color: theme.palette.text }}>{row.label}</div>
            {row.cells.map((cell, ci) => {
              const sColor = statusColor(cell.status);
              return (
                <div
                  key={`cell-${ci}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 8,
                    fontSize: 20,
                    fontWeight: 700,
                    color: theme.palette.text,
                    textAlign: 'center',
                  }}
                >
                  {cell.status && (
                    <span
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: '50%',
                        backgroundColor: sColor,
                        flexShrink: 0,
                      }}
                    />
                  )}
                  {cell.text && <span>{cell.text}</span>}
                </div>
              );
            })}
          </div>
        );
        });
      })()}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Pure Stateless View + Remotion Hook Wrapper
// ---------------------------------------------------------------------------

export const MotionDiagramSvgCanvas: React.FC<{
  diagram: MotionDiagramSpec;
  progress: number;
  theme: ResolvedMotionDiagramTheme;
  skin: StudioVisualSkinConfig;
  adjustments?: MotionDiagramLayoutAdjustment[];
  scaleX: number;
  scaleY: number;
  hideLabels?: boolean;
}> = ({ diagram, progress, theme, skin, adjustments, scaleX, scaleY, hideLabels = false }) => (
  <>
    <TactilePlateBackdrop isDark={theme.tone === 'dark'} skin={skin} paletteBg={theme.palette.bg} />
    <ArchitecturalGrid color={skin.gridColor} opacity={skin.gridOpacity} />
    {diagram.kind === 'chamber-and-barrier' && (
      <ChamberAndBarrierSvg
        diagram={diagram}
        progress={progress}
        theme={theme}
        skin={skin}
        adjustments={adjustments}
        scaleX={scaleX}
        scaleY={scaleY}
        hideLabels={hideLabels}
      />
    )}
    {diagram.kind === 'system-flow' && (
      <SystemFlowSvg diagram={diagram} progress={progress} theme={theme} />
    )}
    {diagram.kind === 'dynamic-chart' && (
      <DynamicChartSvg diagram={diagram} progress={progress} theme={theme} />
    )}
    {diagram.kind === 'corridor-motion' && (
      <CorridorMotionSvg diagram={diagram} progress={progress} theme={theme} />
    )}
  </>
);

export const MotionDiagramView: React.FC<{
  diagram: MotionDiagramSpec;
  palette: EditorialCardPalette;
  visualSkin?: VisualSkinKey;
  width: number;
  height: number;
  progress: number;
  words?: ExplainerWordTiming[];
  startSec?: number;
  endSec?: number;
  adjustments?: MotionDiagramLayoutAdjustment[];
}> = ({ diagram, palette, visualSkin, width, height, progress, words, startSec, endSec, adjustments }) => {
  const { skin, theme } = resolveSkinMotionDiagramTheme({
    skin: visualSkin,
    diagramTone: diagram.tone,
    paletteOverride: palette,
  });
  const geometry = computeMotionDiagramPlateGeometry(diagram, 'long', { width, height });
  const inset = Math.round(Math.min(width, height) * 0.028);

  const resolvedPhases: Array<MotionDiagramPhase & { resolvedAtFraction: number }> = resolveMotionDiagramPhaseTimes({
    phases: diagram.phases,
    words,
    startSec,
    endSec,
  });

  let vbX = 0;
  let vbY = 0;
  let vbW = W;
  let vbH = H;
  if (diagram.cameraFocus) {
    const from = clampCameraBox(diagram.cameraFocus.fromBox);
    const to = clampCameraBox(diagram.cameraFocus.toBox);
    const camT = windowProgress(
      progress,
      diagram.cameraFocus.startAt ?? 0.25,
      diagram.cameraFocus.endAt ?? 0.85,
    );
    vbX = from.x + (to.x - from.x) * camT;
    vbY = from.y + (to.y - from.y) * camT;
    vbW = from.w + (to.w - from.w) * camT;
    vbH = from.h + (to.h - from.h) * camT;
  }
  const viewBoxStr = `${vbX.toFixed(1)} ${vbY.toFixed(1)} ${vbW.toFixed(1)} ${vbH.toFixed(1)}`;

  return (
    <div
      data-diagram-kind={diagram.kind}
      data-diagram-tone={theme.tone}
      data-visual-skin={skin.key}
      data-progress={progress.toFixed(3)}
      style={{
        position: 'absolute',
        inset: 0,
        background: `linear-gradient(145deg, ${theme.palette.bg} 0%, ${theme.palette.surface} 100%)`,
        fontFamily: SANS_FONT,
        color: theme.palette.text,
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: inset,
          top: inset,
          right: inset,
          bottom: inset,
          border: `1.5px solid ${theme.palette.border}`,
          borderRadius: skin.plateBorderRadiusPx,
          boxShadow: skin.papercraftShadow
            ? '0 14px 36px rgba(30, 41, 59, 0.12), 0 3px 10px rgba(30, 41, 59, 0.08)'
            : undefined,
          padding: '28px 42px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {(diagram.title || diagram.subtitle || resolvedPhases.length > 0) && (
          <div style={{ flexShrink: 0, marginBottom: 12 }}>
            {diagram.title && (
              <div style={{ fontSize: 44, fontWeight: 800, lineHeight: 1.15, color: theme.palette.text }}>
                {diagram.title}
              </div>
            )}
            {diagram.subtitle && (
              <div style={{ fontSize: 24, fontWeight: 600, color: theme.palette.muted, marginTop: 4 }}>
                {diagram.subtitle}
              </div>
            )}
            {resolvedPhases.length > 0 && (
              <div style={{ display: 'flex', gap: 12, marginTop: 10, flexWrap: 'wrap' }}>
                {resolvedPhases.map((ph, pi) => {
                  const isActive = progress >= ph.resolvedAtFraction;
                  return (
                    <div
                      key={ph.id}
                      data-phase-id={ph.id}
                      data-phase-at={ph.resolvedAtFraction.toFixed(3)}
                      style={{
                        padding: '4px 12px',
                        borderRadius: skin.borderRadiusPx,
                        fontSize: 16,
                        fontWeight: 800,
                        backgroundColor: isActive ? hexToRgba(theme.palette.accent, 0.18) : theme.palette.surface,
                        border: `1.5px solid ${isActive ? theme.palette.accent : theme.palette.border}`,
                        color: isActive ? theme.palette.accent : theme.palette.muted,
                      }}
                    >
                      {pi + 1}. {ph.label}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {diagram.kind === 'sequenced-matrix' ? (
          <SequencedMatrixView diagram={diagram} progress={progress} theme={theme} />
        ) : (
          <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
            <svg
              viewBox={viewBoxStr}
              data-camera-viewbox={viewBoxStr}
              preserveAspectRatio="xMidYMid meet"
              style={{ width: '100%', height: '100%', display: 'block' }}
            >
              <MotionDiagramSvgCanvas
                diagram={diagram}
                progress={progress}
                theme={theme}
                skin={skin}
                adjustments={adjustments}
                scaleX={geometry.scaleX}
                scaleY={geometry.scaleY}
              />
            </svg>
          </div>
        )}
      </div>
    </div>
  );
};

export const MotionDiagramOverlay: React.FC<{
  diagram: MotionDiagramSpec;
  palette: EditorialCardPalette;
  visualSkin?: VisualSkinKey;
  width: number;
  height: number;
  words?: ExplainerWordTiming[];
  startSec?: number;
  endSec?: number;
  adjustments?: MotionDiagramLayoutAdjustment[];
}> = (props) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const safeFrames = Math.max(1, durationInFrames - 1);
  const progress = clamp(frame / safeFrames, 0, 1);
  return <MotionDiagramView {...props} progress={progress} />;
};
