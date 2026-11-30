import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, GlobalFonts, loadImage, type SKRSContext2D } from '@napi-rs/canvas';
import { DATA_DIR } from '../config/paths';
import {
  CARD_DIMENSIONS,
  computeLowerThirdBox,
  computeMainCardBox,
  validateCardLayout,
} from './layout';
import {
  DEFAULT_CARD_PALETTE,
  LayoutValidationError,
  type CardFormat,
  type CardLayoutPlan,
  type EditorialCardPalette,
  type EditorialCardSpec,
} from './types';
import { drawMapRouteCanvas } from './map-render';

export const EDITORIAL_FONTS_DIR = path.resolve(DATA_DIR, 'fonts');
export const PRIMARY_CARD_FONT_FILE = 'Montserrat-ExtraBold.ttf';
export const PRIMARY_CARD_FONT_FAMILY = 'Montserrat ExtraBold';
export const SERIF_CARD_FONT_FILE = path.join('thumbnails', 'PlayfairDisplay-Black.woff');
export const SERIF_CARD_FONT_FAMILY = 'PlayfairDisplay';

let editorialFontsRegistered = false;
export function registerEditorialFonts(): void {
  if (editorialFontsRegistered) return;
  const primaryPath = path.join(EDITORIAL_FONTS_DIR, PRIMARY_CARD_FONT_FILE);
  if (!GlobalFonts.registerFromPath(primaryPath, PRIMARY_CARD_FONT_FAMILY)) {
    throw new Error(
      `Editorial card font did not load: ${primaryPath} (studio/data/fonts/${PRIMARY_CARD_FONT_FILE} must ship with the app)`,
    );
  }
  const serifPath = path.join(EDITORIAL_FONTS_DIR, SERIF_CARD_FONT_FILE);
  // Optional serif display accent; primary font is required above.
  GlobalFonts.registerFromPath(serifPath, SERIF_CARD_FONT_FAMILY);
  editorialFontsRegistered = true;
}

export function cardCacheKey(params: {
  card: EditorialCardSpec;
  width: number;
  height: number;
  palette: EditorialCardPalette;
}): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([params.card, params.width, params.height, params.palette]))
    .digest('hex');
}

function wrapCanvasLines(
  ctx: SKRSContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
  fieldLabel: string,
  cardKind: EditorialCardSpec['kind'],
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (ctx.measureText(word).width > maxWidth) {
      throw new LayoutValidationError(
        cardKind,
        `${fieldLabel}: word "${word.slice(0, 24)}" exceeds pixel width ${Math.round(maxWidth)}px`,
      );
    }
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) {
        throw new LayoutValidationError(
          cardKind,
          `${fieldLabel}: wrapped text exceeds max ${maxLines} lines`,
        );
      }
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    throw new LayoutValidationError(
      cardKind,
      `${fieldLabel}: wrapped text exceeds max ${maxLines} lines`,
    );
  }
  return lines;
}

function drawRoundedRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fillCardBackdrop(
  ctx: SKRSContext2D,
  width: number,
  height: number,
  palette: EditorialCardPalette,
): void {
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, palette.bg);
  grad.addColorStop(1, palette.surface);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Subtle editorial border frame
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  const inset = Math.round(Math.min(width, height) * 0.03);
  ctx.strokeRect(inset, inset, width - inset * 2, height - inset * 2);
}

function renderChapterSlate(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'chapter-slate' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
): void {
  fillCardBackdrop(ctx, width, height, palette);
  const box = computeMainCardBox(width, height, format);
  const isLong = format === 'long';
  const titleFont = isLong ? 82 : 68;
  const subFont = isLong ? 46 : 36;
  const labelFont = isLong ? 30 : 28;

  const badgeText = (
    card.label ??
    (card.chapterNumber !== undefined ? `CHAPTER ${card.chapterNumber}` : 'CHAPTER')
  ).toUpperCase();

  ctx.textBaseline = 'top';
  ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
  const badgeW = Math.min(box.width, Math.ceil(ctx.measureText(badgeText).width) + 56);
  const badgeH = labelFont + 26;
  const badgeX = box.x + Math.round((box.width - badgeW) / 2);

  ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
  const titleLines = wrapCanvasLines(ctx, card.title, box.width - 40, 4, 'title', card.kind);
  const subLines = card.subtitle
    ? (() => {
        ctx.font = `${subFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
        return wrapCanvasLines(ctx, card.subtitle, box.width - 60, 3, 'subtitle', card.kind);
      })()
    : [];

  const totalH =
    badgeH +
    36 +
    titleLines.length * titleFont * 1.18 +
    (subLines.length > 0 ? 28 + subLines.length * subFont * 1.25 : 0);
  let y = box.y + Math.max(0, Math.round((box.height - totalH) / 2));

  // Accent pill
  ctx.fillStyle = palette.accent;
  drawRoundedRect(ctx, badgeX, y, badgeW, badgeH, 10);
  ctx.fill();
  ctx.fillStyle = palette.bg;
  ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, width / 2, y + 13);
  y += badgeH + 36;

  // Title
  ctx.fillStyle = palette.text;
  ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
  for (const line of titleLines) {
    ctx.fillText(line, width / 2, y);
    y += Math.round(titleFont * 1.18);
  }

  // Divider + subtitle
  if (subLines.length > 0) {
    y += 10;
    ctx.fillStyle = palette.accent;
    ctx.fillRect(width / 2 - 80, y, 160, 4);
    y += 22;
    ctx.fillStyle = palette.muted;
    ctx.font = `${subFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    for (const line of subLines) {
      ctx.fillText(line, width / 2, y);
      y += Math.round(subFont * 1.25);
    }
  }
  ctx.textAlign = 'left';
}

function renderPlaceDateLowerThird(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'place-date-lower-third' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
): void {
  // Transparent RGBA canvas so FFmpeg can overlay onto a scene still.
  ctx.clearRect(0, 0, width, height);
  const box = computeLowerThirdBox({ width, height, format, position: card.position });
  const isLong = format === 'long';
  const placeFont = isLong ? 50 : 38;
  const dateFont = isLong ? 44 : 30;

  ctx.save();
  ctx.globalAlpha = 0.92;
  ctx.fillStyle = palette.bg;
  drawRoundedRect(ctx, box.x, box.y, box.width, box.height, 14);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, box.x, box.y, box.width, box.height, 14);
  ctx.stroke();

  // Left accent bar
  ctx.fillStyle = palette.accent;
  drawRoundedRect(ctx, box.x + 12, box.y + 14, 10, box.height - 28, 5);
  ctx.fill();

  const textX = box.x + 38;
  const maxTextW = box.width - 56;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  if (card.place && card.date) {
    ctx.font = `${placeFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const pLines = wrapCanvasLines(ctx, card.place, maxTextW, 1, 'place', card.kind);
    ctx.font = `${dateFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const dLines = wrapCanvasLines(ctx, card.date, maxTextW, 1, 'date', card.kind);
    const totalH = placeFont + 10 + dateFont;
    const startY = box.y + Math.round((box.height - totalH) / 2);
    ctx.fillStyle = palette.text;
    ctx.font = `${placeFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.fillText(pLines[0], textX, startY);
    ctx.fillStyle = palette.accent;
    ctx.font = `${dateFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.fillText(dLines[0], textX, startY + placeFont + 10);
  } else {
    const single = card.place ?? card.date ?? '';
    const fontPx = card.place ? placeFont : dateFont;
    ctx.font = `${fontPx}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const lines = wrapCanvasLines(ctx, single, maxTextW, 1, 'label', card.kind);
    ctx.fillStyle = card.place ? palette.text : palette.accent;
    ctx.fillText(lines[0], textX, box.y + Math.round((box.height - fontPx) / 2));
  }
}

function renderQuoteHighlight(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'quote-highlight' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
): void {
  fillCardBackdrop(ctx, width, height, palette);
  const box = computeMainCardBox(width, height, format);
  const isLong = format === 'long';
  const quoteFont = isLong ? 54 : 44;
  const attrFont = isLong ? 44 : 34;

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.font = `${quoteFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
  const quoteLines = wrapCanvasLines(
    ctx,
    `"${card.quote}"`,
    box.width - 80,
    isLong ? 7 : 9,
    'quote',
    card.kind,
  );
  const attrLines = card.attribution
    ? (() => {
        ctx.font = `${attrFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
        return wrapCanvasLines(ctx, `— ${card.attribution}`, box.width - 80, 2, 'attribution', card.kind);
      })()
    : [];

  const lineH = Math.round(quoteFont * 1.24);
  const attrH = attrLines.length > 0 ? 34 + attrLines.length * Math.round(attrFont * 1.25) : 0;
  const totalH = quoteLines.length * lineH + attrH;
  const panelY = box.y + Math.max(0, Math.round((box.height - totalH) / 2)) - 32;
  const panelH = totalH + 64;

  ctx.fillStyle = palette.surface;
  drawRoundedRect(ctx, box.x, panelY, box.width, panelH, 18);
  ctx.fill();
  ctx.fillStyle = palette.accent;
  drawRoundedRect(ctx, box.x, panelY, 12, panelH, 6);
  ctx.fill();

  const highlightLower = card.highlightSpan?.toLowerCase();
  let y = panelY + 32;
  const xStart = box.x + 44;
  ctx.font = `${quoteFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;

  for (const line of quoteLines) {
    if (highlightLower && line.toLowerCase().includes(highlightLower)) {
      const idx = line.toLowerCase().indexOf(highlightLower);
      const before = line.slice(0, idx);
      const match = line.slice(idx, idx + highlightLower.length);
      const after = line.slice(idx + highlightLower.length);
      let cx = xStart;
      if (before) {
        ctx.fillStyle = palette.text;
        ctx.fillText(before, cx, y);
        cx += ctx.measureText(before).width;
      }
      ctx.fillStyle = palette.accent;
      ctx.fillText(match, cx, y);
      cx += ctx.measureText(match).width;
      if (after) {
        ctx.fillStyle = palette.text;
        ctx.fillText(after, cx, y);
      }
    } else {
      ctx.fillStyle = palette.text;
      ctx.fillText(line, xStart, y);
    }
    y += lineH;
  }

  if (attrLines.length > 0) {
    y += 28;
    ctx.fillStyle = palette.muted;
    ctx.font = `${attrFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    for (const line of attrLines) {
      ctx.fillText(line, xStart, y);
      y += Math.round(attrFont * 1.25);
    }
  }
}

function renderPromptOutput(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'prompt-output' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
): void {
  fillCardBackdrop(ctx, width, height, palette);
  const box = computeMainCardBox(width, height, format);
  const isLong = format === 'long';
  const titleFont = isLong ? 50 : 42;
  const labelFont = isLong ? 30 : 28;
  const bodyFont = isLong ? 44 : 32;

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  let topY = box.y;
  if (card.title) {
    ctx.fillStyle = palette.text;
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const titleLines = wrapCanvasLines(ctx, card.title, box.width, 2, 'title', card.kind);
    for (const line of titleLines) {
      ctx.fillText(line, box.x, topY);
      topY += Math.round(titleFont * 1.18);
    }
    topY += 16;
  }

  const gap = 28;
  const availH = box.y + box.height - topY;
  const panels = isLong
    ? [
        { x: box.x, y: topY, w: Math.floor((box.width - gap) / 2), h: availH, label: card.labelA, text: card.textA, accent: false },
        { x: box.x + Math.floor((box.width - gap) / 2) + gap, y: topY, w: Math.floor((box.width - gap) / 2), h: availH, label: card.labelB, text: card.textB, accent: true },
      ]
    : [
        { x: box.x, y: topY, w: box.width, h: Math.floor((availH - gap) / 2), label: card.labelA, text: card.textA, accent: false },
        { x: box.x, y: topY + Math.floor((availH - gap) / 2) + gap, w: box.width, h: Math.floor((availH - gap) / 2), label: card.labelB, text: card.textB, accent: true },
      ];

  for (const p of panels) {
    ctx.fillStyle = palette.surface;
    drawRoundedRect(ctx, p.x, p.y, p.w, p.h, 16);
    ctx.fill();
    ctx.strokeStyle = p.accent ? palette.accent : palette.border;
    ctx.lineWidth = p.accent ? 4 : 2;
    drawRoundedRect(ctx, p.x, p.y, p.w, p.h, 16);
    ctx.stroke();

    ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const pillW = Math.min(p.w - 48, Math.ceil(ctx.measureText(p.label.toUpperCase()).width) + 36);
    const pillH = labelFont + 18;
    ctx.fillStyle = p.accent ? palette.accent : palette.border;
    drawRoundedRect(ctx, p.x + 24, p.y + 24, pillW, pillH, 8);
    ctx.fill();
    ctx.fillStyle = p.accent ? palette.bg : palette.text;
    ctx.fillText(p.label.toUpperCase(), p.x + 42, p.y + 33);

    ctx.fillStyle = palette.text;
    ctx.font = `${bodyFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const lines = wrapCanvasLines(ctx, p.text, p.w - 48, isLong ? 9 : 6, p.label, card.kind);
    let ty = p.y + 24 + pillH + 24;
    for (const line of lines) {
      ctx.fillText(line, p.x + 24, ty);
      ty += Math.round(bodyFont * 1.24);
    }
  }
}

function renderTimeline(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'timeline' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
): void {
  fillCardBackdrop(ctx, width, height, palette);
  const box = computeMainCardBox(width, height, format);
  const isLong = format === 'long';
  const titleFont = isLong ? 52 : 44;
  const markerFont = isLong ? 34 : 30;
  const labelFont = isLong ? 44 : 34;

  ctx.textBaseline = 'top';
  let topY = box.y;
  if (card.title) {
    ctx.fillStyle = palette.text;
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.textAlign = 'left';
    const titleLines = wrapCanvasLines(ctx, card.title, box.width, 2, 'title', card.kind);
    for (const line of titleLines) {
      ctx.fillText(line, box.x, topY);
      topY += Math.round(titleFont * 1.18);
    }
    topY += 24;
  }

  const count = card.items.length;
  if (isLong) {
    const trackY = topY + Math.round((box.y + box.height - topY) * 0.34);
    const colW = Math.floor(box.width / count);
    const firstX = box.x + Math.floor(colW / 2);
    const lastX = box.x + colW * (count - 1) + Math.floor(colW / 2);

    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(firstX, trackY);
    ctx.lineTo(lastX, trackY);
    ctx.stroke();

    for (let i = 0; i < count; i += 1) {
      const item = card.items[i];
      const cx = box.x + i * colW + Math.floor(colW / 2);
      const r = item.highlight ? 26 : 20;
      ctx.fillStyle = item.highlight ? palette.accent : palette.surface;
      ctx.beginPath();
      ctx.arc(cx, trackY, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = item.highlight ? palette.text : palette.accent;
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.fillStyle = item.highlight ? palette.accent : palette.muted;
      ctx.font = `${markerFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
      const markerLines = wrapCanvasLines(ctx, item.marker, colW - 24, 1, `timeline[${i}].marker`, card.kind);
      ctx.fillText(markerLines[0], cx, trackY - 78);

      ctx.fillStyle = palette.text;
      ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
      const lines = wrapCanvasLines(ctx, item.label, colW - 24, 4, `timeline[${i}].label`, card.kind);
      let ly = trackY + 46;
      for (const line of lines) {
        ctx.fillText(line, cx, ly);
        ly += Math.round(labelFont * 1.2);
      }
    }
    ctx.textAlign = 'left';
  } else {
    const availH = box.y + box.height - topY;
    const rowH = Math.floor(availH / count);
    const trackX = box.x + 36;
    const firstY = topY + Math.floor(rowH / 2);
    const lastY = topY + rowH * (count - 1) + Math.floor(rowH / 2);

    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(trackX, firstY);
    ctx.lineTo(trackX, lastY);
    ctx.stroke();

    for (let i = 0; i < count; i += 1) {
      const item = card.items[i];
      const cy = topY + i * rowH + Math.floor(rowH / 2);
      const r = item.highlight ? 22 : 17;
      ctx.fillStyle = item.highlight ? palette.accent : palette.surface;
      ctx.beginPath();
      ctx.arc(trackX, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = item.highlight ? palette.text : palette.accent;
      ctx.lineWidth = 4;
      ctx.stroke();

      const tx = trackX + 46;
      const maxW = box.x + box.width - tx;
      ctx.textAlign = 'left';
      ctx.fillStyle = item.highlight ? palette.accent : palette.muted;
      ctx.font = `${markerFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
      const markerLines = wrapCanvasLines(ctx, item.marker, maxW, 1, `timeline[${i}].marker`, card.kind);
      ctx.fillText(markerLines[0], tx, cy - 38);

      ctx.fillStyle = palette.text;
      ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
      const lines = wrapCanvasLines(ctx, item.label, maxW, 2, `timeline[${i}].label`, card.kind);
      let ly = cy;
      for (const line of lines) {
        ctx.fillText(line, tx, ly);
        ly += Math.round(labelFont * 1.18);
      }
    }
  }
}

export type RenderedEditorialCard = {
  imagePath: string;
  width: number;
  height: number;
  sha256: string;
  cached: boolean;
  layout: CardLayoutPlan;
};

export async function renderEditorialCard(params: {
  card: EditorialCardSpec;
  format: CardFormat;
  outputDir: string;
  palette?: Partial<EditorialCardPalette>;
  durationSeconds?: number;
  captionsEnabled?: boolean;
}): Promise<RenderedEditorialCard> {
  const { width, height } = CARD_DIMENSIONS[params.format];
  const palette: EditorialCardPalette = { ...DEFAULT_CARD_PALETTE, ...params.palette };

  const validation = validateCardLayout(params.card, {
    format: params.format,
    width,
    height,
    durationSeconds: params.durationSeconds,
    captionsEnabled: params.captionsEnabled,
  });
  if (!validation.ok) {
    throw new LayoutValidationError(params.card.kind, validation.reason);
  }

  const key = cardCacheKey({ card: params.card, width, height, palette });
  await fs.mkdir(params.outputDir, { recursive: true });
  const imagePath = path.join(params.outputDir, `card-${key}.png`);

  try {
    const stat = await fs.stat(imagePath);
    if (stat.size > 0) {
      return { imagePath, width, height, sha256: key, cached: true, layout: validation };
    }
  } catch {
    // Cache miss; render deterministically below.
  }

  registerEditorialFonts();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  switch (params.card.kind) {
    case 'chapter-slate':
      renderChapterSlate(ctx, params.card, width, height, params.format, palette);
      break;
    case 'place-date-lower-third':
      renderPlaceDateLowerThird(ctx, params.card, width, height, params.format, palette);
      break;
    case 'quote-highlight':
      renderQuoteHighlight(ctx, params.card, width, height, params.format, palette);
      break;
    case 'prompt-output':
      renderPromptOutput(ctx, params.card, width, height, params.format, palette);
      break;
    case 'timeline':
      renderTimeline(ctx, params.card, width, height, params.format, palette);
      break;
    case 'map-route':
      drawMapRouteCanvas(ctx, params.card, width, height, palette, PRIMARY_CARD_FONT_FAMILY);
      break;
  }

  const png = await canvas.encode('png');
  const partial = `${imagePath}.${crypto.randomUUID()}.partial`;
  try {
    await fs.writeFile(partial, png);
    await fs.rename(partial, imagePath);
  } finally {
    await fs.unlink(partial).catch(() => undefined);
  }

  return { imagePath, width, height, sha256: key, cached: false, layout: validation };
}

/**
 * Composites a transparent RGBA overlay card (e.g. place-date-lower-third) onto a base still
 * image scaled/cropped to the target card dimensions, writing atomically to outputPath.
 */
export async function compositeCardOverlay(params: {
  baseImagePath: string;
  overlayImagePath: string;
  outputPath: string;
  width: number;
  height: number;
}): Promise<string> {
  const [baseImg, overlayImg] = await Promise.all([
    loadImage(params.baseImagePath),
    loadImage(params.overlayImagePath),
  ]);
  const canvas = createCanvas(params.width, params.height);
  const ctx = canvas.getContext('2d');
  // Cover-crop base still to target dimensions
  const scale = Math.max(params.width / baseImg.width, params.height / baseImg.height);
  const drawW = baseImg.width * scale;
  const drawH = baseImg.height * scale;
  const dx = (params.width - drawW) / 2;
  const dy = (params.height - drawH) / 2;
  ctx.drawImage(baseImg, dx, dy, drawW, drawH);
  ctx.drawImage(overlayImg, 0, 0, params.width, params.height);

  await fs.mkdir(path.dirname(params.outputPath), { recursive: true });
  const png = await canvas.encode('png');
  const partial = `${params.outputPath}.${crypto.randomUUID()}.partial`;
  try {
    await fs.writeFile(partial, png);
    await fs.rename(partial, params.outputPath);
  } finally {
    await fs.unlink(partial).catch(() => undefined);
  }
  return params.outputPath;
}
