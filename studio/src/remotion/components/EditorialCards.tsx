import React from 'react';
import { interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import type {
  CardCompositeMode,
  ChapterSlateCard,
  EditorialCardPalette,
  EditorialCardSpec,
  MapRouteCard,
  PlaceDateLowerThirdCard,
  PromptOutputCard,
  QuoteHighlightCard,
  SplitCompareCard,
  StatChartCard,
  TimelineCard,
} from '../../editorial-cards/types';
import { resolveCardCompositeMode } from '../../editorial-cards/types';
import {
  clamp,
  computeMapViewport,
  fitFontSize,
  layoutMapLabels,
  projectToMapViewport,
  resolveStatChartMaxValue,
  shouldShowRegionalLocator,
} from '../math';
import { buildProjectedVectorMapLayers } from '../map-geometry';
import {
  DEFAULT_VISUAL_SKIN,
  resolveStudioVisualSkin,
  type StudioVisualSkinConfig,
  type VisualSkinKey,
} from '../../motion-diagrams/skins';
import type { ExplainerWordTiming } from '../types';

const VisualSkinContext = React.createContext<StudioVisualSkinConfig>(
  resolveStudioVisualSkin(DEFAULT_VISUAL_SKIN),
);

const SANS_FONT = `'Montserrat ExtraBold', 'Montserrat', 'Segoe UI', system-ui, sans-serif`;
const MONO_FONT = `'IBM Plex Mono', 'Cascadia Mono', 'Consolas', monospace`;

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

const CardPlate: React.FC<{
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
  children: React.ReactNode;
}> = ({ palette, compositeMode, width, height, children }) => {
  const skin = React.useContext(VisualSkinContext);
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({
    frame,
    fps,
    config: { damping: 20, stiffness: 160, mass: 0.7 },
    durationInFrames: Math.round(fps * 0.45),
  });

  if (compositeMode === 'over-still') {
    const padX = Math.round(width * 0.08);
    const padY = Math.round(height * 0.085);
    const cardW = width - padX * 2;
    const cardH = height - padY * 2;
    const translateY = interpolate(enter, [0, 1], [18, 0]);
    const opacity = interpolate(enter, [0, 0.6, 1], [0, 0.92, 1]);

    return (
      <div
        data-visual-skin={skin.key}
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            width: cardW,
            height: cardH,
            borderRadius: Math.max(12, skin.plateBorderRadiusPx + 6),
            backgroundColor: hexToRgba(palette.bg, 0.92),
            border: `2px solid ${palette.border}`,
            boxShadow: skin.papercraftShadow
              ? '0 24px 58px rgba(15, 23, 42, 0.2), 0 4px 12px rgba(15, 23, 42, 0.1)'
              : '0 22px 54px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(15, 23, 42, 0.08)',
            backdropFilter: 'blur(6px)',
            padding: '38px 46px',
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            opacity,
            transform: `translateY(${translateY}px)`,
            fontFamily: SANS_FONT,
            color: palette.text,
          }}
        >
          {children}
        </div>
      </div>
    );
  }

  const inset = Math.round(Math.min(width, height) * 0.028);
  const fade = interpolate(frame, [0, Math.round(fps * 0.25)], [0.85, 1], {
    extrapolateRight: 'clamp',
  });

  return (
    <div
      data-visual-skin={skin.key}
      style={{
        position: 'absolute',
        inset: 0,
        background: skin.spotlightVignette
          ? `radial-gradient(circle at 50% 44%, ${palette.surface} 0%, ${palette.bg} 78%)`
          : `linear-gradient(145deg, ${palette.bg} 0%, ${palette.surface} 100%)`,
        fontFamily: SANS_FONT,
        color: palette.text,
        opacity: fade,
      }}
    >
      {skin.halftoneDots && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: `radial-gradient(${hexToRgba(skin.halftoneColor, 0.12)} 1.5px, transparent 1.5px)`,
            backgroundSize: '14px 14px',
            opacity: 0.45,
            pointerEvents: 'none',
          }}
        />
      )}
      {/* Architectural field-plate inner border */}
      <div
        style={{
          position: 'absolute',
          left: inset,
          top: inset,
          right: inset,
          bottom: inset,
          border: `1.5px solid ${palette.border}`,
          borderRadius: skin.plateBorderRadiusPx,
          boxShadow: skin.papercraftShadow
            ? '0 14px 36px rgba(30, 41, 59, 0.12), 0 3px 10px rgba(30, 41, 59, 0.08)'
            : undefined,
          padding: '44px 56px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        {children}
      </div>
    </div>
  );
};

const AccentRule: React.FC<{
  accent: string;
  widthPx?: number;
  delayFrames?: number;
}> = ({ accent, widthPx = 220, delayFrames = 4 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const progress = interpolate(frame - delayFrames, [0, Math.round(fps * 0.35)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return (
    <div
      style={{
        width: widthPx * progress,
        height: 5,
        borderRadius: 3,
        backgroundColor: accent,
        marginTop: 10,
        marginBottom: 18,
        flexShrink: 0,
      }}
    />
  );
};

// ---------------------------------------------------------------------------
// 1. Chapter Slate
// ---------------------------------------------------------------------------
const ChapterSlateView: React.FC<{
  card: ChapterSlateCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const badgeText = (
    card.label ??
    (card.chapterNumber !== undefined ? `CHAPTER ${card.chapterNumber}` : 'CHAPTER')
  ).toUpperCase();
  const maxW = Math.round(width * 0.72);
  const titlePx = fitFontSize({ text: card.title, maxWidthPx: maxW, maxLines: 3, baseFontPx: 76, minFontPx: 40 });
  const subPx = card.subtitle
    ? fitFontSize({ text: card.subtitle, maxWidthPx: maxW, maxLines: 3, baseFontPx: 38, minFontPx: 24 })
    : 38;

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          textAlign: 'center',
          padding: '0 40px',
        }}
      >
        <div
          style={{
            backgroundColor: palette.accent,
            color: palette.bg,
            padding: '10px 28px',
            borderRadius: 10,
            fontSize: 26,
            letterSpacing: '0.08em',
            fontWeight: 800,
            marginBottom: 28,
          }}
        >
          {badgeText}
        </div>
        <div
          style={{
            fontSize: titlePx,
            lineHeight: 1.16,
            fontWeight: 800,
            maxWidth: maxW,
            overflowWrap: 'break-word',
          }}
        >
          {card.title}
        </div>
        <AccentRule accent={palette.accent} widthPx={220} delayFrames={5} />
        {card.subtitle && (
          <div
            style={{
              fontSize: subPx,
              lineHeight: 1.28,
              color: palette.muted,
              maxWidth: maxW,
              overflowWrap: 'break-word',
            }}
          >
            {card.subtitle}
          </div>
        )}
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// 2. Place / Date Lower Third
// ---------------------------------------------------------------------------
const PlaceDateLowerThirdView: React.FC<{
  card: PlaceDateLowerThirdCard;
  palette: EditorialCardPalette;
  width: number;
  height: number;
}> = ({ card, palette, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({
    frame,
    fps,
    config: { damping: 22, stiffness: 180 },
    durationInFrames: Math.round(fps * 0.4),
  });
  const isTop = card.position === 'top';
  const boxW = Math.round(width * 0.44);
  const marginX = Math.round(width * 0.055);
  const marginY = Math.round(height * 0.075);

  const placePx = card.place
    ? fitFontSize({ text: card.place, maxWidthPx: boxW - 72, maxLines: 1, baseFontPx: 42, minFontPx: 24 })
    : 42;
  const datePx = card.date
    ? fitFontSize({ text: card.date, maxWidthPx: boxW - 72, maxLines: 1, baseFontPx: 32, minFontPx: 20 })
    : 32;

  return (
    <div
      style={{
        position: 'absolute',
        left: marginX,
        ...(isTop ? { top: marginY } : { bottom: marginY + 36 }),
        width: boxW,
        backgroundColor: hexToRgba(palette.bg, 0.94),
        border: `2px solid ${palette.border}`,
        borderRadius: 14,
        padding: '18px 26px 18px 34px',
        boxShadow: '0 14px 36px rgba(15, 23, 42, 0.16)',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        fontFamily: SANS_FONT,
        transform: `translateX(${interpolate(enter, [0, 1], [-28, 0])}px)`,
        opacity: enter,
      }}
    >
      <div
        style={{
          position: 'absolute',
          left: 12,
          top: 14,
          bottom: 14,
          width: 8,
          borderRadius: 4,
          backgroundColor: palette.accent,
        }}
      />
      {card.place && (
        <div style={{ fontSize: placePx, fontWeight: 800, color: palette.text, lineHeight: 1.15 }}>
          {card.place}
        </div>
      )}
      {card.date && (
        <div style={{ fontSize: datePx, fontWeight: 700, color: palette.accent, lineHeight: 1.2 }}>
          {card.date}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 3. Quote Highlight
// ---------------------------------------------------------------------------
const QuoteHighlightView: React.FC<{
  card: QuoteHighlightCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const innerW = Math.round(width * 0.72);
  const quoteText = `"${card.quote}"`;
  const quotePx = fitFontSize({
    text: quoteText,
    maxWidthPx: innerW,
    maxLines: 6,
    baseFontPx: 48,
    minFontPx: 26,
  });
  const attrPx = card.attribution
    ? fitFontSize({ text: `— ${card.attribution}`, maxWidthPx: innerW, maxLines: 2, baseFontPx: 34, minFontPx: 22 })
    : 34;

  const sweep = interpolate(frame, [Math.round(fps * 0.35), Math.round(fps * 0.85)], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const renderQuoteContent = () => {
    const span = card.highlightSpan?.trim();
    if (!span) return quoteText;
    const idx = quoteText.toLowerCase().indexOf(span.toLowerCase());
    if (idx < 0) return quoteText;
    const before = quoteText.slice(0, idx);
    const match = quoteText.slice(idx, idx + span.length);
    const after = quoteText.slice(idx + span.length);
    return (
      <>
        {before}
        <span
          style={{
            backgroundColor: hexToRgba(palette.accent, 0.16 * sweep),
            color: sweep > 0.4 ? palette.accent : palette.text,
            padding: '2px 8px',
            borderRadius: 6,
          }}
        >
          {match}
        </span>
        {after}
      </>
    );
  };

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div
          style={{
            width: '100%',
            backgroundColor: compositeMode === 'over-still' ? hexToRgba(palette.surface, 0.75) : palette.surface,
            borderRadius: 18,
            padding: '44px 52px 44px 62px',
            position: 'relative',
            border: `1.5px solid ${palette.border}`,
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              bottom: 0,
              width: 12,
              borderRadius: '18px 0 0 18px',
              backgroundColor: palette.accent,
            }}
          />
          <div style={{ fontSize: quotePx, lineHeight: 1.28, fontWeight: 700, overflowWrap: 'break-word' }}>
            {renderQuoteContent()}
          </div>
          {card.attribution && (
            <div style={{ fontSize: attrPx, color: palette.muted, marginTop: 26, fontWeight: 700 }}>
              — {card.attribution}
            </div>
          )}
        </div>
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// 4. Prompt / Output Two-Panel Card
// ---------------------------------------------------------------------------
const PromptOutputView: React.FC<{
  card: PromptOutputCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const availW = Math.round(width * 0.76);
  const panelW = Math.round((availW - 36) / 2);
  const titlePx = card.title
    ? fitFontSize({ text: card.title, maxWidthPx: availW, maxLines: 2, baseFontPx: 46, minFontPx: 28 })
    : 46;

  const revealB = spring({
    frame: Math.max(0, frame - Math.round(fps * 0.45)),
    fps,
    config: { damping: 20, stiffness: 160 },
    durationInFrames: Math.round(fps * 0.4),
  });

  const panels = [
    { label: card.labelA, text: card.textA, accent: false, opacity: 1 },
    { label: card.labelB, text: card.textB, accent: true, opacity: revealB },
  ];

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      {card.title && (
        <div style={{ fontSize: titlePx, fontWeight: 800, lineHeight: 1.18, marginBottom: 4 }}>
          {card.title}
        </div>
      )}
      <AccentRule accent={palette.accent} widthPx={220} />
      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 32, minHeight: 0 }}>
        {panels.map((p, idx) => {
          const bodyPx = fitFontSize({
            text: p.text,
            maxWidthPx: panelW - 56,
            maxLines: 8,
            baseFontPx: 34,
            minFontPx: 20,
          });
          return (
            <div
              key={idx}
              style={{
                backgroundColor: compositeMode === 'over-still' ? hexToRgba(palette.surface, 0.85) : palette.surface,
                border: `${p.accent ? 3 : 1.5}px solid ${p.accent ? palette.accent : palette.border}`,
                borderRadius: 16,
                padding: '28px 32px',
                display: 'flex',
                flexDirection: 'column',
                gap: 20,
                opacity: p.opacity,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  alignSelf: 'flex-start',
                  backgroundColor: p.accent ? palette.accent : palette.border,
                  color: p.accent ? palette.bg : palette.text,
                  padding: '8px 18px',
                  borderRadius: 8,
                  fontSize: 24,
                  fontWeight: 800,
                  letterSpacing: '0.05em',
                }}
              >
                {p.label.toUpperCase()}
              </div>
              <div style={{ fontSize: bodyPx, lineHeight: 1.32, color: palette.text, overflowWrap: 'break-word' }}>
                {p.text}
              </div>
            </div>
          );
        })}
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// 5. Timeline (Overflow-Safe Horizontal Field Sequence)
// ---------------------------------------------------------------------------
const TimelineView: React.FC<{
  card: TimelineCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const availW = Math.round(width * 0.78);
  const titlePx = card.title
    ? fitFontSize({ text: card.title, maxWidthPx: availW, maxLines: 2, baseFontPx: 48, minFontPx: 28 })
    : 48;

  const count = card.items.length;
  const colW = Math.floor(availW / Math.max(1, count));
  const staggerSpan = Math.min(durationInFrames * 0.55, count * fps * 0.45);
  const trackProgress = interpolate(frame, [Math.round(fps * 0.15), Math.max(2, Math.round(staggerSpan))], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      {card.title && (
        <div style={{ fontSize: titlePx, fontWeight: 800, lineHeight: 1.18, overflowWrap: 'break-word' }}>
          {card.title}
        </div>
      )}
      <AccentRule accent={palette.accent} widthPx={220} />
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          position: 'relative',
          paddingTop: 20,
        }}
      >
        <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: `repeat(${count}, 1fr)`, gap: 18 }}>
          {/* Connecting baseline track */}
          <div
            style={{
              position: 'absolute',
              left: `${50 / count}%`,
              right: `${50 / count}%`,
              top: 66,
              height: 6,
              backgroundColor: palette.border,
              borderRadius: 3,
            }}
          >
            <div
              style={{
                width: `${trackProgress * 100}%`,
                height: '100%',
                backgroundColor: palette.accent,
                borderRadius: 3,
              }}
            />
          </div>

          {card.items.map((item, idx) => {
            const delay = Math.round((idx / Math.max(1, count)) * staggerSpan);
            const nodeSpring = spring({
              frame: Math.max(0, frame - delay),
              fps,
              config: { damping: 18, stiffness: 170 },
              durationInFrames: Math.round(fps * 0.35),
            });
            const markerPx = fitFontSize({
              text: item.marker,
              maxWidthPx: colW - 24,
              maxLines: 1,
              baseFontPx: 30,
              minFontPx: 18,
            });
            const labelPx = fitFontSize({
              text: item.label,
              maxWidthPx: colW - 24,
              maxLines: 4,
              baseFontPx: 34,
              minFontPx: 20,
            });
            return (
              <div
                key={idx}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  textAlign: 'center',
                  opacity: nodeSpring,
                  transform: `translateY(${interpolate(nodeSpring, [0, 1], [14, 0])}px)`,
                }}
              >
                <div
                  style={{
                    fontSize: markerPx,
                    fontWeight: 800,
                    fontFamily: MONO_FONT,
                    color: item.highlight ? palette.accent : palette.muted,
                    height: 44,
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  {item.marker}
                </div>
                <div
                  style={{
                    width: item.highlight ? 44 : 34,
                    height: item.highlight ? 44 : 34,
                    borderRadius: '50%',
                    backgroundColor: item.highlight ? palette.accent : palette.bg,
                    border: `5px solid ${palette.accent}`,
                    marginTop: item.highlight ? 2 : 7,
                    marginBottom: item.highlight ? 22 : 27,
                    zIndex: 2,
                    boxSizing: 'border-box',
                  }}
                />
                <div
                  style={{
                    fontSize: labelPx,
                    lineHeight: 1.24,
                    fontWeight: item.highlight ? 800 : 700,
                    color: palette.text,
                    overflowWrap: 'break-word',
                    padding: '0 8px',
                  }}
                >
                  {item.label}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// 6. Map Route (Auto-Zoomed Regional Viewport + Non-Overlapping Labels)
// ---------------------------------------------------------------------------
const MapRouteView: React.FC<{
  card: MapRouteCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const inset = Math.round(Math.min(width, height) * 0.028);
  const plateW = compositeMode === 'over-still' ? Math.round(width * 0.84) - 92 : width - 2 * inset - 112;
  const plateH = compositeMode === 'over-still' ? Math.round(height * 0.83) - 76 : height - 2 * inset - 88;
  const headerH = card.title ? 88 : 16;
  const mapW = Math.max(400, plateW);
  const mapH = Math.max(260, plateH - headerH - 12);

  const bounds = React.useMemo(
    () => computeMapViewport(card.waypoints, mapW, mapH),
    [card.waypoints, mapW, mapH],
  );

  const projected = React.useMemo(
    () =>
      card.waypoints.map((wp) => ({
        ...wp,
        ...projectToMapViewport(wp.lat, wp.lon, bounds),
      })),
    [card.waypoints, bounds],
  );

  const labels = React.useMemo(
    () =>
      layoutMapLabels({
        points: projected.map((p) => ({ x: p.x, y: p.y, label: p.label })),
        viewportWidth: mapW,
        viewportHeight: mapH,
        fontSizePx: 23,
        safePadPx: 20,
      }),
    [projected, mapW, mapH],
  );

  const titlePx = card.title
    ? fitFontSize({ text: card.title, maxWidthPx: mapW - 180, maxLines: 1, baseFontPx: 44, minFontPx: 26 })
    : 44;

  // Compute graticule lines within bounds
  const lonLines: number[] = [];
  const startLon = Math.ceil(bounds.minLon / bounds.gridStepDeg) * bounds.gridStepDeg;
  for (let lon = startLon; lon <= bounds.maxLon; lon += bounds.gridStepDeg) {
    lonLines.push(Number(lon.toFixed(4)));
  }
  const latLines: number[] = [];
  const startLat = Math.ceil(bounds.minLat / bounds.gridStepDeg) * bounds.gridStepDeg;
  for (let lat = startLat; lat <= bounds.maxLat; lat += bounds.gridStepDeg) {
    latLines.push(Number(lat.toFixed(4)));
  }

  // Compute polyline length for smooth route draw animation
  const pathPoints = projected.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  let totalRouteLen = 0;
  for (let i = 1; i < projected.length; i += 1) {
    totalRouteLen += Math.hypot(projected[i].x - projected[i - 1].x, projected[i].y - projected[i - 1].y);
  }
  const routeDrawFrames = Math.max(12, Math.min(Math.round(fps * 1.4), Math.round(durationInFrames * 0.55)));
  const routeProg = interpolate(frame, [Math.round(fps * 0.2), routeDrawFrames], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const vectorLayers = React.useMemo(
    () => buildProjectedVectorMapLayers(bounds),
    [bounds],
  );
  const needsRegionalLocator = shouldShowRegionalLocator(bounds, vectorLayers);
  const overviewW = 248;
  const overviewH = 152;
  const regionalLocator = React.useMemo(() => {
    if (!needsRegionalLocator || card.waypoints.length === 0) return null;
    const overviewBounds = computeMapViewport(card.waypoints, overviewW, overviewH, {
      minLatSpanDeg: 18,
      minLonSpanDeg: 24,
    });
    const layers = buildProjectedVectorMapLayers(overviewBounds);
    const tl = projectToMapViewport(bounds.maxLat, bounds.minLon, overviewBounds);
    const br = projectToMapViewport(bounds.minLat, bounds.maxLon, overviewBounds);
    const centerPt = projectToMapViewport(bounds.centerLat, bounds.centerLon, overviewBounds);
    const topLeftBlocked =
      projected.some((p) => p.x < overviewW + 52 && p.y < overviewH + 44) ||
      labels.some((lbl) => lbl.boxX < overviewW + 44 && lbl.boxY < overviewH + 40);
    return {
      bounds: overviewBounds,
      layers,
      boxX: Math.max(2, Math.min(overviewW - 14, Math.min(tl.x, br.x))),
      boxY: Math.max(2, Math.min(overviewH - 14, Math.min(tl.y, br.y))),
      boxW: Math.max(12, Math.abs(br.x - tl.x)),
      boxH: Math.max(10, Math.abs(br.y - tl.y)),
      centerPt,
      insetX: 18,
      insetY: topLeftBlocked ? Math.max(18, mapH - overviewH - 42) : 18,
    };
  }, [needsRegionalLocator, card.waypoints, bounds, projected, labels, mapH]);
  const coordDecimals = bounds.gridStepDeg < 0.5 ? 2 : bounds.gridStepDeg < 2 ? 1 : 0;

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      {card.title && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 24,
            marginBottom: 8,
            flexShrink: 0,
          }}
        >
          <div style={{ fontSize: titlePx, fontWeight: 800, lineHeight: 1.15 }}>{card.title}</div>
          <div
            style={{
              fontFamily: MONO_FONT,
              fontSize: 18,
              color: palette.muted,
              backgroundColor: hexToRgba(palette.surface, 0.9),
              border: `1px solid ${palette.border}`,
              borderRadius: 6,
              padding: '6px 12px',
              whiteSpace: 'nowrap',
            }}
          >
            {bounds.centerLat.toFixed(2)}°N, {Math.abs(bounds.centerLon).toFixed(2)}°
            {bounds.centerLon < 0 ? 'W' : 'E'}
          </div>
        </div>
      )}
      <AccentRule accent={palette.accent} widthPx={220} delayFrames={2} />

      <div
        style={{
          flex: 1,
          position: 'relative',
          borderRadius: 14,
          overflow: 'hidden',
          border: `1.5px solid ${palette.border}`,
          backgroundColor: '#DCE8F2',
        }}
      >
        <svg
          width={mapW}
          height={mapH}
          viewBox={`0 0 ${mapW} ${mapH}`}
          preserveAspectRatio="xMidYMid slice"
          style={{ width: '100%', height: '100%', display: 'block' }}
        >
          {/* Offline Natural Earth 1:50m land polygons & coastlines */}
          {vectorLayers.landPaths.map((d, li) => (
            <path
              key={`ne-land-${li}`}
              d={d}
              fill={palette.surface}
              stroke={hexToRgba(palette.muted, 0.62)}
              strokeWidth={1.6}
              strokeLinejoin="round"
            />
          ))}

          {/* Offline Natural Earth country borders */}
          {vectorLayers.borderPaths.map((d, bi) => (
            <path
              key={`ne-border-${bi}`}
              d={d}
              fill="none"
              stroke={hexToRgba(palette.muted, 0.45)}
              strokeWidth={1.25}
              strokeDasharray="5 4"
            />
          ))}

          {/* Coordinate graticule */}
          {lonLines.map((lon) => {
            const { x } = projectToMapViewport(bounds.centerLat, lon, bounds);
            return (
              <g key={`lon-${lon}`}>
                <line
                  x1={x}
                  y1={0}
                  x2={x}
                  y2={mapH}
                  stroke={hexToRgba(palette.muted, 0.18)}
                  strokeWidth={1}
                  strokeDasharray="4 4"
                />
                {x + 6 < mapW - 60 && (
                  <text
                    x={x + 6}
                    y={mapH - 10}
                    fill={hexToRgba(palette.muted, 0.72)}
                    fontSize={14}
                    fontFamily={MONO_FONT}
                  >
                    {Math.abs(lon).toFixed(coordDecimals)}°{lon < 0 ? 'W' : 'E'}
                  </text>
                )}
              </g>
            );
          })}
          {latLines.map((lat) => {
            const { y } = projectToMapViewport(lat, bounds.centerLon, bounds);
            return (
              <g key={`lat-${lat}`}>
                <line
                  x1={0}
                  y1={y}
                  x2={mapW}
                  y2={y}
                  stroke={hexToRgba(palette.muted, 0.18)}
                  strokeWidth={1}
                  strokeDasharray="4 4"
                />
                <text
                  x={10}
                  y={Math.max(18, y - 6)}
                  fill={hexToRgba(palette.muted, 0.72)}
                  fontSize={14}
                  fontFamily={MONO_FONT}
                >
                  {Math.abs(lat).toFixed(coordDecimals)}°{lat < 0 ? 'S' : 'N'}
                </text>
              </g>
            );
          })}

          {/* Subtle field-contour rings around the waypoint cluster at inland local scale */}
          {!vectorLayers.hasCoastlineInView &&
            projected.map((p, idx) => (
              <circle
                key={`ring-${idx}`}
                cx={p.x}
                cy={p.y}
                r={54 + idx * 14}
                fill="none"
                stroke={hexToRgba(palette.muted, 0.16)}
                strokeWidth={1.2}
                strokeDasharray="6 6"
              />
            ))}

          {/* Route connecting polyline */}
          {(card.connectRoute ?? true) && projected.length > 1 && (
            <>
              <polyline
                points={pathPoints}
                fill="none"
                stroke={hexToRgba(palette.accent, 0.25)}
                strokeWidth={8}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <polyline
                points={pathPoints}
                fill="none"
                stroke={palette.accent}
                strokeWidth={4.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={totalRouteLen || 1}
                strokeDashoffset={(totalRouteLen || 1) * (1 - routeProg)}
              />
            </>
          )}

          {/* Leader lines from pins to non-overlapping labels */}
          {labels.map((lbl) => (
            <line
              key={`leader-${lbl.index}`}
              x1={lbl.anchorX}
              y1={lbl.anchorY}
              x2={lbl.leaderEndX}
              y2={lbl.leaderEndY}
              stroke={hexToRgba(palette.text, 0.45)}
              strokeWidth={1.5}
            />
          ))}

          {/* Waypoint pins */}
          {projected.map((p, idx) => {
            const pinDelay = Math.round((idx / Math.max(1, projected.length)) * routeDrawFrames * 0.75);
            const pinScale = spring({
              frame: Math.max(0, frame - pinDelay),
              fps,
              config: { damping: 16, stiffness: 200 },
              durationInFrames: Math.round(fps * 0.3),
            });
            const r = (p.highlight ? 13 : 10) * pinScale;
            return (
              <g key={`pin-${idx}`}>
                {p.highlight && (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={22 * pinScale}
                    fill={hexToRgba(palette.accent, 0.18)}
                    stroke={hexToRgba(palette.accent, 0.55)}
                    strokeWidth={2}
                  />
                )}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={r}
                  fill={p.highlight ? palette.accent : palette.text}
                  stroke={palette.bg}
                  strokeWidth={3}
                />
              </g>
            );
          })}

          {/* Non-overlapping label pills */}
          {labels.map((lbl) => {
            const wp = projected[lbl.index];
            const pillOpacity = interpolate(
              frame - Math.round((lbl.index / Math.max(1, projected.length)) * routeDrawFrames * 0.6),
              [0, 10],
              [0, 1],
              { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
            );
            return (
              <g key={`lbl-${lbl.index}`} opacity={pillOpacity}>
                <rect
                  x={lbl.boxX}
                  y={lbl.boxY}
                  width={lbl.boxW}
                  height={lbl.boxH}
                  rx={8}
                  fill={hexToRgba(palette.bg, 0.96)}
                  stroke={wp?.highlight ? palette.accent : palette.border}
                  strokeWidth={wp?.highlight ? 2.5 : 1.5}
                />
                <text
                  x={lbl.boxX + 12}
                  y={lbl.boxY + lbl.boxH / 2 + 7}
                  fill={palette.text}
                  fontSize={21}
                  fontWeight={800}
                  fontFamily={SANS_FONT}
                >
                  {lbl.text}
                </text>
              </g>
            );
          })}

          {/* Architectural Scale Bar + Compass North */}
          <g transform={`translate(${mapW - bounds.scaleBarPx - 28}, ${mapH - 44})`}>
            <rect
              x={-14}
              y={-18}
              width={bounds.scaleBarPx + 28}
              height={42}
              rx={6}
              fill={hexToRgba(palette.bg, 0.88)}
              stroke={palette.border}
              strokeWidth={1}
            />
            <line
              x1={0}
              y1={8}
              x2={bounds.scaleBarPx}
              y2={8}
              stroke={palette.text}
              strokeWidth={2.5}
            />
            <line x1={0} y1={2} x2={0} y2={14} stroke={palette.text} strokeWidth={2.5} />
            <line
              x1={bounds.scaleBarPx}
              y1={2}
              x2={bounds.scaleBarPx}
              y2={14}
              stroke={palette.text}
              strokeWidth={2.5}
            />
            <text
              x={bounds.scaleBarPx / 2}
              y={0}
              textAnchor="middle"
              fill={palette.text}
              fontSize={14}
              fontWeight={700}
              fontFamily={MONO_FONT}
            >
              {bounds.scaleBarKm} km
            </text>
          </g>

          {/* Regional Natural Earth locator inset when zoomed deeply into an inland zone */}
          {regionalLocator && (
            <g transform={`translate(${regionalLocator.insetX}, ${regionalLocator.insetY})`}>
              <defs>
                <clipPath id="ne-locator-clip">
                  <rect x={0} y={0} width={overviewW} height={overviewH} rx={8} />
                </clipPath>
              </defs>
              <rect
                x={0}
                y={0}
                width={overviewW}
                height={overviewH}
                rx={8}
                fill="#DCE8F2"
                stroke={palette.border}
                strokeWidth={1.5}
              />
              <g clipPath="url(#ne-locator-clip)">
                {regionalLocator.layers.landPaths.map((d, li) => (
                  <path
                    key={`loc-land-${li}`}
                    d={d}
                    fill={palette.surface}
                    stroke={hexToRgba(palette.muted, 0.72)}
                    strokeWidth={1.1}
                    strokeLinejoin="round"
                  />
                ))}
                {regionalLocator.layers.borderPaths.map((d, bi) => (
                  <path
                    key={`loc-border-${bi}`}
                    d={d}
                    fill="none"
                    stroke={hexToRgba(palette.muted, 0.5)}
                    strokeWidth={0.9}
                    strokeDasharray="3 2"
                  />
                ))}
                <rect
                  x={regionalLocator.boxX}
                  y={regionalLocator.boxY}
                  width={regionalLocator.boxW}
                  height={regionalLocator.boxH}
                  rx={2}
                  fill={hexToRgba(palette.accent, 0.16)}
                  stroke={palette.accent}
                  strokeWidth={2}
                />
                <circle
                  cx={regionalLocator.centerPt.x}
                  cy={regionalLocator.centerPt.y}
                  r={3.5}
                  fill={palette.accent}
                />
              </g>
              <rect
                x={0}
                y={0}
                width={overviewW}
                height={overviewH}
                rx={8}
                fill="none"
                stroke={hexToRgba(palette.muted, 0.45)}
                strokeWidth={1.2}
              />
            </g>
          )}

          {/* Compass North indicator */}
          <g transform={`translate(${mapW - 44}, 42)`}>
            <circle cx={0} cy={0} r={22} fill={hexToRgba(palette.bg, 0.88)} stroke={palette.border} strokeWidth={1.5} />
            <polygon points="0,-14 -5,4 0,0 5,4" fill={palette.accent} />
            <text x={0} y={16} textAnchor="middle" fill={palette.text} fontSize={12} fontWeight={800} fontFamily={MONO_FONT}>
              N
            </text>
          </g>
        </svg>
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// 7. Stat Chart (Overflow-Safe Title, Flex Unit Badge, Non-Colliding Readouts)
// ---------------------------------------------------------------------------
const StatChartView: React.FC<{
  card: StatChartCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const availW = compositeMode === 'over-still' ? Math.round(width * 0.84) - 92 : Math.round(width * 0.944) - 112;
  const titleMaxW = card.unit ? availW - 220 : availW;
  const titlePx = card.title
    ? fitFontSize({ text: card.title, maxWidthPx: titleMaxW, maxLines: 2, baseFontPx: 46, minFontPx: 26 })
    : 46;
  const subPx = card.subtitle
    ? fitFontSize({ text: card.subtitle, maxWidthPx: availW, maxLines: 2, baseFontPx: 28, minFontPx: 18 })
    : 28;

  const maxVal = resolveStatChartMaxValue(card);
  const labelColW = Math.round(availW * 0.34);

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      {/* Header row with non-colliding Unit badge */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 24 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          {card.title && (
            <div style={{ fontSize: titlePx, fontWeight: 800, lineHeight: 1.16, overflowWrap: 'break-word' }}>
              {card.title}
            </div>
          )}
          {card.subtitle && (
            <div
              style={{
                fontSize: subPx,
                color: palette.muted,
                marginTop: 6,
                lineHeight: 1.24,
                overflowWrap: 'break-word',
              }}
            >
              {card.subtitle}
            </div>
          )}
        </div>
        {card.unit && (
          <div
            style={{
              backgroundColor: palette.surface,
              border: `1.5px solid ${palette.border}`,
              color: palette.accent,
              fontFamily: MONO_FONT,
              fontSize: 22,
              fontWeight: 700,
              padding: '8px 18px',
              borderRadius: 8,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {card.unit}
          </div>
        )}
      </div>
      <AccentRule accent={palette.accent} widthPx={260} delayFrames={2} />

      {/* Bars */}
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-evenly',
          gap: 14,
          minHeight: 0,
        }}
      >
        {card.items.map((item, idx) => {
          const delay = idx * 2;
          const grow = spring({
            frame: Math.max(0, frame - delay),
            fps,
            config: { damping: 24, stiffness: 280, overshootClamping: true },
            durationInFrames: Math.max(4, Math.round(fps * 0.25)),
          });
          // Keep sampled early frames visibly populated (>= 30% of final bar width) while settling in ~0.25s.
          const barProgress = 0.3 + 0.7 * clamp(grow, 0, 1);
          const ratio = clamp(item.value / maxVal, 0.04, 1);
          const labelPx = fitFontSize({
            text: item.label,
            maxWidthPx: labelColW - 16,
            maxLines: 2,
            baseFontPx: 32,
            minFontPx: 18,
          });
          const valPx = fitFontSize({
            text: item.displayValue,
            maxWidthPx: 190,
            maxLines: 1,
            baseFontPx: 34,
            minFontPx: 20,
          });

          return (
            <div
              key={idx}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 24,
                minHeight: 54,
              }}
            >
              <div
                style={{
                  width: labelColW,
                  flexShrink: 0,
                  fontSize: labelPx,
                  lineHeight: 1.18,
                  fontWeight: item.highlight ? 800 : 700,
                  color: item.highlight ? palette.text : palette.muted,
                  overflowWrap: 'break-word',
                }}
              >
                {item.label}
              </div>

              <div
                style={{
                  flex: 1,
                  height: 44,
                  backgroundColor: hexToRgba(palette.text, 0.08),
                  border: `1px solid ${hexToRgba(palette.text, 0.14)}`,
                  borderRadius: 10,
                  overflow: 'hidden',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                }}
              >
                <div
                  style={{
                    width: `${Math.max(4, ratio * 100 * barProgress)}%`,
                    height: '100%',
                    borderRadius: 10,
                    backgroundColor: item.highlight ? palette.accent : hexToRgba(palette.text, 0.45),
                  }}
                />
              </div>

              <div
                style={{
                  width: 200,
                  flexShrink: 0,
                  textAlign: 'right',
                  fontSize: valPx,
                  fontWeight: 800,
                  fontVariantNumeric: 'tabular-nums',
                  color: item.highlight ? palette.accent : palette.text,
                  whiteSpace: 'nowrap',
                }}
              >
                {item.displayValue}
              </div>
            </div>
          );
        })}
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// 8. Split Compare (Overflow-Safe Side-by-Side Comparison)
// ---------------------------------------------------------------------------
const SplitCompareView: React.FC<{
  card: SplitCompareCard;
  palette: EditorialCardPalette;
  compositeMode: CardCompositeMode;
  width: number;
  height: number;
}> = ({ card, palette, compositeMode, width, height }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const availW = compositeMode === 'over-still' ? Math.round(width * 0.84) - 92 : Math.round(width * 0.944) - 112;
  const colW = Math.round((availW - 44) / 2);
  const titlePx = card.title
    ? fitFontSize({ text: card.title, maxWidthPx: availW, maxLines: 2, baseFontPx: 44, minFontPx: 26 })
    : 44;

  const leftSpring = spring({ frame, fps, config: { damping: 20, stiffness: 160 }, durationInFrames: 14 });
  const rightSpring = spring({
    frame: Math.max(0, frame - Math.round(fps * 0.25)),
    fps,
    config: { damping: 20, stiffness: 160 },
    durationInFrames: 14,
  });

  const sides = [
    { side: card.left, key: 'left' as const, anim: leftSpring },
    { side: card.right, key: 'right' as const, anim: rightSpring },
  ];
  const isSparseSplit =
    card.left.body.length <= 85 &&
    card.right.body.length <= 85 &&
    card.left.heading.length <= 42 &&
    card.right.heading.length <= 42;

  return (
    <CardPlate palette={palette} compositeMode={compositeMode} width={width} height={height}>
      {card.title && (
        <div style={{ fontSize: titlePx, fontWeight: 800, lineHeight: 1.18, overflowWrap: 'break-word' }}>
          {card.title}
        </div>
      )}
      <AccentRule accent={palette.accent} widthPx={220} delayFrames={2} />

      <div
        data-split-sparse={isSparseSplit ? 'true' : 'false'}
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: '1fr 3px 1fr',
          ...(isSparseSplit ? { gridTemplateRows: 'max-content', alignContent: 'center' } : {}),
          gap: 22,
          minHeight: 0,
        }}
      >
        {sides.map((entry, idx) => {
          const isAccent = entry.side.tone === 'accent' || (entry.key === 'right' && entry.side.tone !== 'muted');
          const headPx = fitFontSize({
            text: entry.side.heading,
            maxWidthPx: colW - 64,
            maxLines: 2,
            baseFontPx: 38,
            minFontPx: 22,
          });
          const bodyPx = fitFontSize({
            text: entry.side.body,
            maxWidthPx: colW - 64,
            maxLines: 7,
            baseFontPx: 32,
            minFontPx: 19,
          });

          const panel = (
              <div
                key={entry.key}
                style={{
                  backgroundColor: compositeMode === 'over-still' ? hexToRgba(palette.surface, 0.88) : palette.surface,
                  border: `${isAccent ? 3 : 1.5}px solid ${isAccent ? palette.accent : palette.border}`,
                  borderRadius: 16,
                  padding: isSparseSplit ? '36px 36px' : '28px 32px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: isSparseSplit ? 'center' : 'flex-start',
                  gap: isSparseSplit ? 18 : 16,
                  minHeight: isSparseSplit ? 240 : undefined,
                  opacity: entry.anim,
                  transform: `translateY(${interpolate(entry.anim, [0, 1], [14, 0])}px)`,
                  overflow: 'hidden',
                }}
              >
              <div
                style={{
                  alignSelf: 'flex-start',
                  backgroundColor: isAccent ? palette.accent : palette.border,
                  color: isAccent ? palette.bg : palette.text,
                  padding: '7px 16px',
                  borderRadius: 8,
                  fontSize: 22,
                  fontWeight: 800,
                  letterSpacing: '0.05em',
                }}
              >
                {entry.side.badge.toUpperCase()}
              </div>
              <div style={{ fontSize: headPx, fontWeight: 800, lineHeight: 1.2, overflowWrap: 'break-word' }}>
                {entry.side.heading}
              </div>
              <div
                style={{
                  fontSize: bodyPx,
                  lineHeight: 1.32,
                  color: entry.side.tone === 'muted' ? palette.muted : palette.text,
                  overflowWrap: 'break-word',
                }}
              >
                {entry.side.body}
              </div>
            </div>
          );

          if (idx === 0) {
            return (
              <React.Fragment key="left-and-divider">
                {panel}
                <div
                  style={{
                    width: 3,
                    backgroundColor: palette.accent,
                    borderRadius: 2,
                    margin: '12px 0',
                    alignSelf: isSparseSplit ? 'center' : 'stretch',
                    height: isSparseSplit ? '76%' : undefined,
                  }}
                />
              </React.Fragment>
            );
          }
          return panel;
        })}
      </div>
    </CardPlate>
  );
};

// ---------------------------------------------------------------------------
// Unified Dispatcher
// ---------------------------------------------------------------------------
export const EditorialCardOverlay: React.FC<{
  card: EditorialCardSpec;
  palette: EditorialCardPalette;
  visualSkin?: VisualSkinKey;
  compositeMode?: CardCompositeMode;
  width: number;
  height: number;
  words?: ExplainerWordTiming[];
}> = ({ card, palette, visualSkin, compositeMode, width, height }) => {
  const mode = resolveCardCompositeMode(card, compositeMode);
  const skin = resolveStudioVisualSkin(visualSkin);

  const inner = (() => {
    switch (card.kind) {
      case 'chapter-slate':
        return <ChapterSlateView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      case 'place-date-lower-third':
        return <PlaceDateLowerThirdView card={card} palette={palette} width={width} height={height} />;
      case 'quote-highlight':
        return <QuoteHighlightView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      case 'prompt-output':
        return <PromptOutputView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      case 'timeline':
        return <TimelineView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      case 'map-route':
        return <MapRouteView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      case 'stat-chart':
        return <StatChartView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      case 'split-compare':
        return <SplitCompareView card={card} palette={palette} compositeMode={mode} width={width} height={height} />;
      default: {
        const _exhaustive: never = card;
        return _exhaustive;
      }
    }
  })();

  return <VisualSkinContext.Provider value={skin}>{inner}</VisualSkinContext.Provider>;
};
