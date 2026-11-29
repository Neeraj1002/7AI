import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { SceneRequirement } from './text-policy';

export type Box = { x: number; y: number; width: number; height: number };

export type SafeZones = {
  width: number;
  height: number;
  topControlZone: Box;
  captionZone: Box;
  bottomControlZone: Box;
  usableBox: Box;
};

export function boxesOverlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

// Computes safe zones in the requested aspect ratio, reserving space for captions and player controls.
// At phone width (9:16, e.g. 1080x1920), bottom 28% is reserved for captions/player controls and top 12%
// for player chrome. At 16:9, bottom 16% and top 8% are reserved.
export function computeOverlaySafeZones(params: {
  width: number;
  height: number;
  format: 'short' | 'long';
  captionsEnabled: boolean;
}): SafeZones {
  const { width, height, format, captionsEnabled } = params;
  const topH = Math.round(height * (format === 'short' ? 0.12 : 0.08));
  const bottomCtrlH = Math.round(height * (format === 'short' ? 0.12 : 0.08));
  const captionH = captionsEnabled
    ? Math.round(height * (format === 'short' ? 0.28 : 0.16))
    : bottomCtrlH;
  const sidePad = Math.round(width * (format === 'short' ? 0.07 : 0.05));
  const rightPad = format === 'short' ? Math.round(width * 0.14) : sidePad;

  const usableTop = topH + Math.round(height * 0.02);
  const usableBottom = height - Math.max(captionH, bottomCtrlH) - Math.round(height * 0.02);

  return {
    width,
    height,
    topControlZone: { x: 0, y: 0, width, height: topH },
    captionZone: { x: 0, y: height - captionH, width, height: captionH },
    bottomControlZone: { x: 0, y: height - bottomCtrlH, width, height: bottomCtrlH },
    usableBox: {
      x: sidePad,
      y: usableTop,
      width: Math.max(40, width - sidePad - rightPad),
      height: Math.max(40, usableBottom - usableTop),
    },
  };
}

export function placeOverlayBox(params: {
  zones: SafeZones;
  placement?: string;
  boxWidth: number;
  boxHeight: number;
}): { box: Box; clampedAboveCaptions: boolean } {
  const { usableBox, captionZone } = params.zones;
  const w = Math.min(params.boxWidth, usableBox.width);
  const h = Math.min(params.boxHeight, usableBox.height);
  const x = usableBox.x + Math.round((usableBox.width - w) / 2);

  let y: number;
  switch (params.placement) {
    case 'top':
      y = usableBox.y;
      break;
    case 'bottom':
      y = usableBox.y + usableBox.height - h;
      break;
    case 'middle':
    case 'center':
    case 'button':
    default:
      y = usableBox.y + Math.round((usableBox.height - h) / 2);
      break;
  }

  // Clamp strictly inside usableBox so it never overlaps captions or top/bottom controls.
  const clampedY = Math.max(usableBox.y, Math.min(y, usableBox.y + usableBox.height - h));
  const box: Box = { x, y: clampedY, width: w, height: h };
  const clampedAboveCaptions = params.placement === 'bottom' && !boxesOverlap(box, captionZone);
  return { box, clampedAboveCaptions };
}

export type ComposedOverlayPlacement = {
  text: string;
  placement: string;
  box: Box;
  clampedAboveCaptions: boolean;
};

export type ComposeOverlayResult = {
  outputPath: string;
  width: number;
  height: number;
  placements: ComposedOverlayPlacement[];
};

export async function composeTextOverlay(params: {
  inputImagePath: string;
  outputImagePath: string;
  requirement: SceneRequirement;
  format: 'short' | 'long';
  captionsEnabled: boolean;
}): Promise<ComposeOverlayResult> {
  const img = await loadImage(params.inputImagePath);
  const width = img.width;
  const height = img.height;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  const zones = computeOverlaySafeZones({
    width,
    height,
    format: params.format,
    captionsEnabled: params.captionsEnabled,
  });

  const placements: ComposedOverlayPlacement[] = [];
  const items = params.requirement.exactText ?? [];
  const fontSize = Math.max(24, Math.round(Math.min(width, height) * 0.042));
  ctx.font = `bold ${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const metrics = ctx.measureText(item.text);
    const padX = Math.round(fontSize * 0.9);
    const padY = Math.round(fontSize * 0.55);
    const boxWidth = Math.min(zones.usableBox.width, Math.ceil(metrics.width) + padX * 2);
    const boxHeight = fontSize + padY * 2;
    const placementName = item.placement ?? 'center';
    const { box, clampedAboveCaptions } = placeOverlayBox({
      zones,
      placement: placementName,
      boxWidth,
      boxHeight,
    });
    // Offset stacked overlays if multiple exactText items exist on the same scene.
    const yOffset = i * (boxHeight + 12);
    const finalBox: Box = {
      ...box,
      y: Math.min(box.y + yOffset, zones.usableBox.y + zones.usableBox.height - box.height),
    };

    const isButton = item.placement === 'button';
    const radius = isButton ? Math.round(finalBox.height * 0.25) : Math.round(finalBox.height * 0.16);

    ctx.save();
    ctx.fillStyle = isButton ? 'rgba(18, 92, 214, 0.94)' : 'rgba(14, 18, 28, 0.88)';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.08));
    ctx.beginPath();
    ctx.roundRect(finalBox.x, finalBox.y, finalBox.width, finalBox.height, radius);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(item.text, finalBox.x + finalBox.width / 2, finalBox.y + finalBox.height / 2, finalBox.width - padX);
    ctx.restore();

    placements.push({
      text: item.text,
      placement: placementName,
      box: finalBox,
      clampedAboveCaptions,
    });
  }

  await fs.mkdir(path.dirname(params.outputImagePath), { recursive: true });
  await fs.writeFile(params.outputImagePath, canvas.toBuffer('image/png'));

  return { outputPath: params.outputImagePath, width, height, placements };
}

export type OverlayVerificationResult = {
  ok: boolean;
  reason?: string;
  checkedLabels: string[];
};

export async function verifyComposedOverlay(params: {
  composedImagePath: string;
  expectedWidth: number;
  expectedHeight: number;
  requirement: SceneRequirement;
  format: 'short' | 'long';
  captionsEnabled: boolean;
  placements: ComposedOverlayPlacement[];
}): Promise<OverlayVerificationResult> {
  let buf: Buffer;
  try {
    buf = await fs.readFile(params.composedImagePath);
  } catch {
    return { ok: false, reason: 'Composed overlay image is missing', checkedLabels: [] };
  }
  if (!buf.length) {
    return { ok: false, reason: 'Composed overlay image is empty', checkedLabels: [] };
  }
  const img = await loadImage(buf);
  if (img.width !== params.expectedWidth || img.height !== params.expectedHeight) {
    return {
      ok: false,
      reason: `Composed overlay dimensions ${img.width}x${img.height} do not match expected ${params.expectedWidth}x${params.expectedHeight}`,
      checkedLabels: [],
    };
  }

  const zones = computeOverlaySafeZones({
    width: params.expectedWidth,
    height: params.expectedHeight,
    format: params.format,
    captionsEnabled: params.captionsEnabled,
  });

  const requiredLabels = (params.requirement.exactText ?? []).filter((t) => t.required).map((t) => t.text);
  const checkedLabels: string[] = [];
  for (const label of requiredLabels) {
    const p = params.placements.find((pl) => pl.text === label);
    if (!p) {
      return { ok: false, reason: `Required overlay label "${label}" was not composed`, checkedLabels };
    }
    if (params.captionsEnabled && boxesOverlap(p.box, zones.captionZone)) {
      return { ok: false, reason: `Overlay label "${label}" overlaps caption safe zone`, checkedLabels };
    }
    if (boxesOverlap(p.box, zones.topControlZone) || boxesOverlap(p.box, zones.bottomControlZone)) {
      return { ok: false, reason: `Overlay label "${label}" overlaps player control safe zone`, checkedLabels };
    }
    checkedLabels.push(label);
  }

  return { ok: true, checkedLabels };
}
