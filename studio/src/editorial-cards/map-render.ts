import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { validateMapWaypoints } from './layout';
import {
  DEFAULT_CARD_PALETTE,
  type EditorialCardPalette,
  type MapRouteCard,
  type MapWaypoint,
} from './types';

// Bundled simplified landmass polygons (lon, lat) for offline deterministic map-route cards (G7).
export const LANDMASS_POLYGONS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  // North America
  [[-168, 65], [-140, 70], [-95, 72], [-55, 52], [-75, 35], [-82, 25], [-98, 18], [-115, 30], [-125, 48]],
  // South America
  [[-80, 10], [-60, 10], [-35, -6], [-42, -23], [-68, -54], [-75, -45], [-81, -5]],
  // Europe
  [[-10, 36], [-9, 43], [2, 51], [10, 58], [28, 70], [42, 66], [40, 45], [26, 38], [12, 42]],
  // Africa
  [[-17, 15], [-6, 36], [32, 31], [43, 12], [51, 12], [40, -10], [28, -33], [18, -34], [12, -6], [-8, 5]],
  // Asia
  [[40, 42], [42, 66], [105, 74], [170, 66], [142, 45], [122, 30], [105, 10], [78, 8], [60, 24]],
  // Australia
  [[114, -22], [130, -12], [142, -11], [153, -28], [146, -38], [130, -32], [115, -34]],
];

export function projectEquirectangular(
  lat: number,
  lon: number,
  box: { x: number; y: number; width: number; height: number },
): { px: number; py: number } {
  const px = box.x + ((lon + 180) / 360) * box.width;
  const py = box.y + ((90 - lat) / 180) * box.height;
  return { px, py };
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export function drawMapRouteCanvas(
  ctx: SKRSContext2D,
  card: MapRouteCard,
  width: number,
  height: number,
  palette: EditorialCardPalette = DEFAULT_CARD_PALETTE,
  fontFamily = 'Montserrat ExtraBold',
  maxVisibleStops?: number,
  transparentBg = false,
  layerMode: 'full' | 'chrome' | 'stage' = 'full',
): Array<{ label: string; px: number; py: number }> {
  validateMapWaypoints(card.waypoints);

  const safeMarginX = Math.round(width * 0.08);
  const safeTop = Math.round(height * 0.14);
  const safeBottom = Math.round(height * 0.16);
  const mapBox = {
    x: safeMarginX,
    y: safeTop,
    width: width - safeMarginX * 2,
    height: height - safeTop - safeBottom,
  };
  const isLong = width > height;

  if (layerMode !== 'stage') {
    if (!transparentBg) {
      ctx.fillStyle = palette.bg;
      ctx.fillRect(0, 0, width, height);
    }

    // Subtle coordinate graticule
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    for (let lon = -120; lon <= 120; lon += 60) {
      const { px } = projectEquirectangular(0, lon, mapBox);
      ctx.beginPath();
      ctx.moveTo(px, mapBox.y);
      ctx.lineTo(px, mapBox.y + mapBox.height);
      ctx.stroke();
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      const { py } = projectEquirectangular(lat, 0, mapBox);
      ctx.beginPath();
      ctx.moveTo(mapBox.x, py);
      ctx.lineTo(mapBox.x + mapBox.width, py);
      ctx.stroke();
    }

    // Offline vector landmass polygons (translucent in over-still so underlying visual stays visible)
    ctx.fillStyle = transparentBg ? hexWithAlpha(palette.surface, 0.68) : palette.surface;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    for (const poly of LANDMASS_POLYGONS) {
      ctx.beginPath();
      poly.forEach(([lon, lat], idx) => {
        const { px, py } = projectEquirectangular(lat, lon, mapBox);
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    if (card.title) {
      ctx.fillStyle = palette.text;
      ctx.font = `bold ${isLong ? 48 : 38}px "${fontFamily}"`;
      ctx.fillText(card.title, safeMarginX, safeTop - 28, mapBox.width);
    }

    if (layerMode === 'chrome') {
      return [];
    }
  }

  const allPoints = card.waypoints.map((wp) => ({
    label: wp.label,
    ...projectEquirectangular(wp.lat, wp.lon, mapBox),
  }));

  if (layerMode === 'stage') {
    const idx = Math.max(0, Math.min(allPoints.length - 1, (maxVisibleStops ?? 1) - 1));
    if ((card.connectRoute ?? true) && idx > 0) {
      const prev = allPoints[idx - 1];
      const curr = allPoints[idx];
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 4;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(prev.px, prev.py);
      ctx.lineTo(curr.px, curr.py);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const p = allPoints[idx];
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(p.px, p.py, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.bg;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = palette.text;
    ctx.font = `bold ${isLong ? 44 : 34}px "${fontFamily}"`;
    const labelX = Math.min(mapBox.x + mapBox.width - 180, p.px + 14);
    const labelY = Math.max(mapBox.y + 28, p.py - 10);
    ctx.fillText(`${idx + 1}. ${p.label}`, labelX, labelY);
    return [p];
  }

  const visibleCount = maxVisibleStops !== undefined ? Math.min(card.waypoints.length, maxVisibleStops) : card.waypoints.length;
  const points = allPoints.slice(0, visibleCount);

  if ((card.connectRoute ?? true) && points.length > 1) {
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 4;
    ctx.setLineDash([10, 6]);
    ctx.beginPath();
    points.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.px, p.py);
      else ctx.lineTo(p.px, p.py);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  points.forEach((p, idx) => {
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(p.px, p.py, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.bg;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = palette.text;
    ctx.font = `bold ${isLong ? 44 : 34}px "${fontFamily}"`;
    const labelX = Math.min(mapBox.x + mapBox.width - 180, p.px + 14);
    const labelY = Math.max(mapBox.y + 28, p.py - 10);
    ctx.fillText(`${idx + 1}. ${p.label}`, labelX, labelY);
  });

  return points;
}

export async function renderMapRouteCard(params: {
  title?: string;
  waypoints: MapWaypoint[];
  width: number;
  height: number;
  outputPath: string;
  connectRoute?: boolean;
  palette?: EditorialCardPalette;
}): Promise<{ outputPath: string; points: Array<{ label: string; px: number; py: number }> }> {
  const { registerEditorialFonts, PRIMARY_CARD_FONT_FAMILY } = await import('./render');
  registerEditorialFonts();
  const canvas = createCanvas(params.width, params.height);
  const ctx = canvas.getContext('2d');
  const points = drawMapRouteCanvas(
    ctx,
    {
      kind: 'map-route',
      ...(params.title ? { title: params.title } : {}),
      waypoints: params.waypoints,
      connectRoute: params.connectRoute,
    },
    params.width,
    params.height,
    params.palette ?? DEFAULT_CARD_PALETTE,
    PRIMARY_CARD_FONT_FAMILY,
  );
  await fs.mkdir(path.dirname(params.outputPath), { recursive: true });
  await fs.writeFile(params.outputPath, canvas.toBuffer('image/png'));
  return { outputPath: params.outputPath, points };
}
