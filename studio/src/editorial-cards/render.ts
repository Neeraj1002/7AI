import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas, GlobalFonts, loadImage, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import { QUALITY_SPEC } from '../agents/video-generation/quality-spec';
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
  resolveCardCompositeMode,
  type CardBox,
  type CardCompositeMode,
  type CardFormat,
  type CardLayoutPlan,
  type EditorialCardPalette,
  type EditorialCardSpec,
  type MotionCardLayers,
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
  compositeMode?: CardCompositeMode;
  stageIndex?: number | 'chrome' | 'accent' | 'callout';
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify([
        'v2',
        params.card,
        params.width,
        params.height,
        params.palette,
        params.compositeMode ?? 'standalone',
        params.stageIndex ?? 'full',
      ]),
    )
    .digest('hex');
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

type LayerRenderPass = 'full' | 'chrome' | 'accent' | 'callout' | 'stage';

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
  compositeMode: CardCompositeMode = 'standalone',
  glassBox?: CardBox,
): void {
  if (compositeMode === 'over-still') {
    ctx.clearRect(0, 0, width, height);
    if (glassBox) {
      const pad = 16;
      const gx = Math.max(8, glassBox.x - pad);
      const gy = Math.max(8, glassBox.y - pad);
      const gw = Math.min(width - gx - 8, glassBox.width + pad * 2);
      const gh = Math.min(height - gy - 8, glassBox.height + pad * 2);
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 8;
      drawRoundedRect(ctx, gx, gy, gw, gh, 22);
      ctx.fillStyle = hexToRgba(palette.bg, 0.78);
      ctx.fill();
      ctx.restore();
      drawRoundedRect(ctx, gx, gy, gw, gh, 22);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    return;
  }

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
  options?: { compositeMode?: CardCompositeMode; layer?: LayerRenderPass },
): void {
  const compositeMode = options?.compositeMode ?? resolveCardCompositeMode(card);
  const layer = options?.layer ?? 'full';
  const box = computeMainCardBox(width, height, format);
  if (layer === 'full' || layer === 'chrome') {
    fillCardBackdrop(ctx, width, height, palette, compositeMode, box);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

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
    (subLines.length > 0 ? 28 + subLines.length * subFont * 1.25 : 22);
  let y = box.y + Math.max(0, Math.round((box.height - totalH) / 2));

  if (layer === 'full' || layer === 'chrome') {
    // Accent pill
    ctx.fillStyle = palette.accent;
    drawRoundedRect(ctx, badgeX, y, badgeW, badgeH, 10);
    ctx.fill();
    ctx.fillStyle = palette.bg;
    ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.textAlign = 'center';
    ctx.fillText(badgeText, width / 2, y + 13);
  }
  y += badgeH + 36;

  if (layer === 'full' || layer === 'chrome') {
    ctx.fillStyle = palette.text;
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.textAlign = 'center';
    for (const line of titleLines) {
      ctx.fillText(line, width / 2, y);
      y += Math.round(titleFont * 1.18);
    }
  } else {
    y += titleLines.length * Math.round(titleFont * 1.18);
  }

  // Horizontal accent rule under title (always present in accent/full for vector wipe polish)
  y += 10;
  if (layer === 'full' || layer === 'accent') {
    ctx.fillStyle = palette.accent;
    drawRoundedRect(ctx, width / 2 - 110, y, 220, 5, 2.5);
    ctx.fill();
  }
  y += 22;

  if (subLines.length > 0 && (layer === 'full' || layer === 'stage')) {
    ctx.fillStyle = palette.muted;
    ctx.font = `${subFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.textAlign = 'center';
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
  options?: { layer?: LayerRenderPass },
): void {
  // Transparent RGBA canvas so FFmpeg can overlay onto a scene still or video.
  ctx.clearRect(0, 0, width, height);
  const layer = options?.layer ?? 'full';
  const box = computeLowerThirdBox({ width, height, format, position: card.position });
  const isLong = format === 'long';
  const placeFont = isLong ? 50 : 38;
  const dateFont = isLong ? 44 : 30;

  if (layer === 'full' || layer === 'chrome') {
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.38)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = hexToRgba(palette.bg, 0.78);
    drawRoundedRect(ctx, box.x, box.y, box.width, box.height, 14);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, box.x, box.y, box.width, box.height, 14);
    ctx.stroke();
  }

  if (layer === 'full' || layer === 'accent') {
    // Left accent bar
    ctx.fillStyle = palette.accent;
    drawRoundedRect(ctx, box.x + 12, box.y + 14, 10, box.height - 28, 5);
    ctx.fill();
  }

  if (layer === 'full' || layer === 'stage') {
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
}

function renderQuoteHighlight(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'quote-highlight' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
  options?: { compositeMode?: CardCompositeMode; layer?: LayerRenderPass; stageIndex?: number },
): void {
  const compositeMode = options?.compositeMode ?? resolveCardCompositeMode(card);
  const layer = options?.layer ?? 'full';
  const box = computeMainCardBox(width, height, format);
  if (layer === 'full' || layer === 'chrome') {
    fillCardBackdrop(ctx, width, height, palette, compositeMode, box);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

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

  if (layer === 'full' || layer === 'chrome') {
    ctx.fillStyle = compositeMode === 'over-still' ? hexToRgba(palette.surface, 0.72) : palette.surface;
    drawRoundedRect(ctx, box.x, panelY, box.width, panelH, 18);
    ctx.fill();
  }
  if (layer === 'full' || layer === 'accent') {
    ctx.fillStyle = palette.accent;
    drawRoundedRect(ctx, box.x, panelY, 12, panelH, 6);
    ctx.fill();
  }
  if (layer === 'chrome' || layer === 'accent') return;

  const highlightLower = card.highlightSpan?.toLowerCase();
  let y = panelY + 32;
  const xStart = box.x + 44;
  ctx.font = `${quoteFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;

  // Stage 1 renders ONLY the highlight sweep marker + emphasized span text so FFmpeg wiperight sweeps ink over stage 0.
  const isHighlightSweepStage = layer === 'stage' && options?.stageIndex === 1;
  const colorHighlightInline = layer === 'full';

  for (const line of quoteLines) {
    if (highlightLower && line.toLowerCase().includes(highlightLower)) {
      const idx = line.toLowerCase().indexOf(highlightLower);
      const before = line.slice(0, idx);
      const match = line.slice(idx, idx + highlightLower.length);
      const after = line.slice(idx + highlightLower.length);
      const beforeW = before ? ctx.measureText(before).width : 0;
      const matchW = ctx.measureText(match).width;

      if (isHighlightSweepStage) {
        ctx.fillStyle = hexToRgba(palette.accent, 0.24);
        drawRoundedRect(ctx, xStart + beforeW - 6, y - 4, matchW + 12, quoteFont + 8, 6);
        ctx.fill();
        ctx.fillStyle = palette.accent;
        ctx.fillText(match, xStart + beforeW, y);
      } else {
        let cx = xStart;
        if (before) {
          ctx.fillStyle = palette.text;
          ctx.fillText(before, cx, y);
          cx += beforeW;
        }
        ctx.fillStyle = colorHighlightInline ? palette.accent : palette.text;
        ctx.fillText(match, cx, y);
        cx += matchW;
        if (after) {
          ctx.fillStyle = palette.text;
          ctx.fillText(after, cx, y);
        }
      }
    } else if (!isHighlightSweepStage) {
      ctx.fillStyle = palette.text;
      ctx.fillText(line, xStart, y);
    }
    y += lineH;
  }

  if (!isHighlightSweepStage && attrLines.length > 0) {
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
  options?: { compositeMode?: CardCompositeMode; layer?: LayerRenderPass; stageIndex?: number },
): void {
  const compositeMode = options?.compositeMode ?? resolveCardCompositeMode(card);
  const layer = options?.layer ?? 'full';
  const box = computeMainCardBox(width, height, format);
  if (layer === 'full' || layer === 'chrome') {
    fillCardBackdrop(ctx, width, height, palette, compositeMode, box);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  const isLong = format === 'long';
  const titleFont = isLong ? 50 : 42;
  const labelFont = isLong ? 30 : 28;
  const bodyFont = isLong ? 44 : 32;

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  let topY = box.y;
  if (card.title) {
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const titleLines = wrapCanvasLines(ctx, card.title, box.width, 2, 'title', card.kind);
    if (layer === 'full' || layer === 'chrome') {
      ctx.fillStyle = palette.text;
      for (const line of titleLines) {
        ctx.fillText(line, box.x, topY);
        topY += Math.round(titleFont * 1.18);
      }
    } else {
      topY += titleLines.length * Math.round(titleFont * 1.18);
    }
    topY += 16;
  }

  if (layer === 'chrome') return;

  const gap = 28;
  const availH = box.y + box.height - topY;
  const panels = isLong
    ? [
        { idx: 0, x: box.x, y: topY, w: Math.floor((box.width - gap) / 2), h: availH, label: card.labelA, text: card.textA, accent: false },
        { idx: 1, x: box.x + Math.floor((box.width - gap) / 2) + gap, y: topY, w: Math.floor((box.width - gap) / 2), h: availH, label: card.labelB, text: card.textB, accent: true },
      ]
    : [
        { idx: 0, x: box.x, y: topY, w: box.width, h: Math.floor((availH - gap) / 2), label: card.labelA, text: card.textA, accent: false },
        { idx: 1, x: box.x, y: topY + Math.floor((availH - gap) / 2) + gap, w: box.width, h: Math.floor((availH - gap) / 2), label: card.labelB, text: card.textB, accent: true },
      ];

  for (const p of panels) {
    if (layer === 'stage' && options?.stageIndex !== undefined && p.idx !== options.stageIndex) continue;
    ctx.fillStyle = compositeMode === 'over-still' ? hexToRgba(palette.surface, 0.72) : palette.surface;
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
  options?: { compositeMode?: CardCompositeMode; layer?: LayerRenderPass; stageIndex?: number },
): void {
  const compositeMode = options?.compositeMode ?? resolveCardCompositeMode(card);
  const layer = options?.layer ?? 'full';
  const box = computeMainCardBox(width, height, format);
  if (layer === 'full' || layer === 'chrome') {
    fillCardBackdrop(ctx, width, height, palette, compositeMode, box);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  const isLong = format === 'long';
  const titleFont = isLong ? 52 : 44;
  const markerFont = isLong ? 34 : 30;
  const labelFont = isLong ? 44 : 34;

  ctx.textBaseline = 'top';
  let topY = box.y;
  if (card.title) {
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.textAlign = 'left';
    const titleLines = wrapCanvasLines(ctx, card.title, box.width, 2, 'title', card.kind);
    if (layer === 'full' || layer === 'chrome') {
      ctx.fillStyle = palette.text;
      for (const line of titleLines) {
        ctx.fillText(line, box.x, topY);
        topY += Math.round(titleFont * 1.18);
      }
    } else {
      topY += titleLines.length * Math.round(titleFont * 1.18);
    }
    topY += 24;
  }

  const count = card.items.length;
  if (isLong) {
    const trackY = topY + Math.round((box.y + box.height - topY) * 0.34);
    const colW = Math.floor(box.width / count);
    const firstX = box.x + Math.floor(colW / 2);
    const lastX = box.x + colW * (count - 1) + Math.floor(colW / 2);

    if (layer === 'full' || layer === 'chrome') {
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(firstX, trackY);
      ctx.lineTo(lastX, trackY);
      ctx.stroke();
    }
    if (layer === 'chrome') return;

    for (let i = 0; i < count; i += 1) {
      if (layer === 'stage' && options?.stageIndex !== undefined && i !== options.stageIndex) continue;
      const item = card.items[i];
      const cx = box.x + i * colW + Math.floor(colW / 2);
      if (layer === 'stage' && i > 0) {
        const prevCx = box.x + (i - 1) * colW + Math.floor(colW / 2);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(prevCx, trackY);
        ctx.lineTo(cx, trackY);
        ctx.stroke();
      }
      const r = item.highlight ? 26 : 20;
      ctx.fillStyle = item.highlight || layer === 'stage' ? palette.accent : palette.surface;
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

    if (layer === 'full' || layer === 'chrome') {
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(trackX, firstY);
      ctx.lineTo(trackX, lastY);
      ctx.stroke();
    }
    if (layer === 'chrome') return;

    for (let i = 0; i < count; i += 1) {
      if (layer === 'stage' && options?.stageIndex !== undefined && i !== options.stageIndex) continue;
      const item = card.items[i];
      const cy = topY + i * rowH + Math.floor(rowH / 2);
      if (layer === 'stage' && i > 0) {
        const prevCy = topY + (i - 1) * rowH + Math.floor(rowH / 2);
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(trackX, prevCy);
        ctx.lineTo(trackX, cy);
        ctx.stroke();
      }
      const r = item.highlight ? 22 : 17;
      ctx.fillStyle = item.highlight || layer === 'stage' ? palette.accent : palette.surface;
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

function renderStatChart(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'stat-chart' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
  options?: { compositeMode?: CardCompositeMode; chromeOnly?: boolean; accentOnly?: boolean; calloutOnly?: boolean; stageIndex?: number },
): void {
  const box = computeMainCardBox(width, height, format);
  const compositeMode = options?.compositeMode ?? resolveCardCompositeMode(card);
  const drawChrome = !options?.accentOnly && !options?.calloutOnly && options?.stageIndex === undefined;
  const drawAccent = !options?.chromeOnly && !options?.calloutOnly && options?.stageIndex === undefined;
  const drawBars = !options?.chromeOnly && !options?.accentOnly && !options?.calloutOnly;
  const isLayerStage = options?.stageIndex !== undefined;

  if (drawChrome) {
    fillCardBackdrop(ctx, width, height, palette, compositeMode, box);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  const isLong = format === 'long';
  const titleFont = isLong ? 50 : 42;
  const subFont = isLong ? 30 : 26;
  const labelFont = isLong ? 38 : 32;
  const valFont = isLong ? 40 : 32;
  const padX = isLong ? 40 : 28;
  const innerX = box.x + padX;
  const innerW = box.width - padX * 2;
  let topY = box.y + (isLong ? 34 : 28);

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  if (card.title) {
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const titleLines = wrapCanvasLines(ctx, card.title, innerW - (card.unit ? 160 : 0), 2, 'title', card.kind);
    if (drawChrome) {
      ctx.fillStyle = palette.text;
      for (const line of titleLines) {
        ctx.fillText(line, innerX, topY);
        topY += Math.round(titleFont * 1.18);
      }
    } else {
      topY += titleLines.length * Math.round(titleFont * 1.18);
    }
  }
  if (card.unit && drawChrome) {
    const unitFont = isLong ? 24 : 22;
    ctx.font = `${unitFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const uw = Math.ceil(ctx.measureText(card.unit).width) + 28;
    const uh = unitFont + 14;
    const ux = box.x + box.width - padX - uw;
    const uy = box.y + (isLong ? 34 : 28);
    drawRoundedRect(ctx, ux, uy, uw, uh, 8);
    ctx.fillStyle = palette.surface;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    ctx.textAlign = 'center';
    ctx.fillText(card.unit, ux + uw / 2, uy + 7);
    ctx.textAlign = 'left';
  }
  if (card.subtitle) {
    ctx.font = `${subFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const subLines = wrapCanvasLines(ctx, card.subtitle, innerW, 2, 'subtitle', card.kind);
    if (drawChrome) {
      ctx.fillStyle = palette.muted;
      for (const line of subLines) {
        ctx.fillText(line, innerX, topY + 4);
        topY += Math.round(subFont * 1.2);
      }
    } else {
      topY += subLines.length * Math.round(subFont * 1.2);
    }
  }
  if (drawAccent) {
    ctx.fillStyle = palette.accent;
    const ruleY = topY + 6;
    drawRoundedRect(ctx, innerX, ruleY, Math.min(260, innerW), 4, 2);
    ctx.fill();
  }
  if (card.title || card.subtitle) {
    topY += isLong ? 24 : 20;
  } else {
    topY += 12;
  }

  // Optional floating callout pill for the highlighted/peak metric (drawn cleanly near bottom-right footer inside box)
  if (options?.calloutOnly) {
    const peakItem = card.items.find((it) => it.highlight) ?? card.items[0];
    const calloutText = `${peakItem.displayValue}  ${peakItem.label}`;
    const cFont = isLong ? 24 : 20;
    ctx.font = `${cFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const cw = Math.min(innerW - 20, Math.ceil(ctx.measureText(calloutText).width) + 44);
    const ch = cFont + 18;
    const cx = box.x + box.width - padX - cw;
    const cy = box.y + box.height - ch - 12;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.40)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = hexToRgba(palette.bg, 0.92);
    drawRoundedRect(ctx, cx, cy, cw, ch, 10);
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, cx, cy, cw, ch, 10);
    ctx.stroke();
    ctx.fillStyle = palette.accent;
    drawRoundedRect(ctx, cx + 10, cy + 8, 6, ch - 16, 3);
    ctx.fill();
    ctx.fillStyle = palette.text;
    ctx.fillText(calloutText, cx + 26, cy + 9, cw - 36);
    return;
  }
  if (options?.accentOnly) return;

  const maxShortChartBottom = Math.floor(height * QUALITY_SPEC.captions.bandTopFraction) - 24;
  const chartBottom = isLong
    ? box.y + box.height - 34
    : Math.min(box.y + box.height - 28, Math.max(topY + 140, maxShortChartBottom));
  const chartH = Math.max(140, chartBottom - topY);
  const count = card.items.length;
  const rowH = Math.min(isLong ? 140 : 112, Math.floor(chartH / count));
  const maxVal = Math.max(...card.items.map((it) => it.value), 1);

  const labelColW = isLong ? Math.round(innerW * 0.28) : innerW;
  const barAreaX = isLong ? innerX + labelColW + 24 : innerX;
  const availBarRegion = isLong ? innerW - labelColW - 24 : innerW;
  ctx.font = `${valFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
  const maxValPx = Math.max(0, ...card.items.map((it) => Math.ceil(ctx.measureText(it.displayValue).width)));
  const valReserveW = Math.min(
    Math.floor(availBarRegion * 0.45),
    Math.max(isLong ? 160 : 140, maxValPx + 24),
  );
  const barAreaW = Math.max(120, availBarRegion - valReserveW - 16);

  if (drawChrome) {
    ctx.strokeStyle = 'rgba(163, 177, 198, 0.16)';
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75, 1]) {
      const gx = Math.round(barAreaX + barAreaW * frac);
      ctx.beginPath();
      ctx.moveTo(gx, topY);
      ctx.lineTo(gx, topY + rowH * count - 12);
      ctx.stroke();
    }
    // Render static row labels & bar tracks in chromeOnly so horizontal wiperight animation grows ONLY the filled bars + readouts.
    if (options?.chromeOnly) {
      for (let i = 0; i < count; i += 1) {
        const item = card.items[i];
        const rowY = topY + i * rowH;
        ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
        ctx.fillStyle = item.highlight ? palette.text : palette.muted;
        if (isLong) {
          const labelLines = wrapCanvasLines(ctx, item.label, labelColW, 2, `items[${i}].label`, card.kind);
          const barH = Math.min(48, Math.max(28, Math.floor(rowH * 0.44)));
          const barY = rowY + Math.floor((rowH - barH) / 2);
          const labelStartY = rowY + Math.floor((rowH - labelLines.length * labelFont * 1.15) / 2);
          labelLines.forEach((line, li) => {
            ctx.fillText(line, innerX, labelStartY + li * Math.round(labelFont * 1.15));
          });
          drawRoundedRect(ctx, barAreaX, barY, barAreaW, barH, 10);
          ctx.fillStyle = 'rgba(43, 52, 69, 0.45)';
          ctx.fill();
        } else {
          const labelLines = wrapCanvasLines(ctx, item.label, innerW, 1, `items[${i}].label`, card.kind);
          ctx.fillText(labelLines[0], innerX, rowY + 6);
          const barY = rowY + labelFont + 16;
          const barH = Math.min(40, Math.max(24, Math.floor(rowH * 0.34)));
          drawRoundedRect(ctx, barAreaX, barY, barAreaW, barH, 8);
          ctx.fillStyle = 'rgba(43, 52, 69, 0.45)';
          ctx.fill();
        }
      }
      return;
    }
  }

  if (!drawBars) return;

  for (let i = 0; i < count; i += 1) {
    if (isLayerStage && i !== options.stageIndex) continue;
    const item = card.items[i];
    const rowY = topY + i * rowH;
    const ratio = Math.max(0.06, Math.min(1, item.value / maxVal));

    ctx.font = `${labelFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.fillStyle = item.highlight ? palette.text : palette.muted;

    if (isLong) {
      const labelLines = wrapCanvasLines(ctx, item.label, labelColW, 2, `items[${i}].label`, card.kind);
      const barH = Math.min(48, Math.max(28, Math.floor(rowH * 0.44)));
      const barY = rowY + Math.floor((rowH - barH) / 2);
      if (!isLayerStage) {
        const labelStartY = rowY + Math.floor((rowH - labelLines.length * labelFont * 1.15) / 2);
        labelLines.forEach((line, li) => {
          ctx.fillText(line, innerX, labelStartY + li * Math.round(labelFont * 1.15));
        });
        drawRoundedRect(ctx, barAreaX, barY, barAreaW, barH, 10);
        ctx.fillStyle = 'rgba(43, 52, 69, 0.45)';
        ctx.fill();
      }

      const fillW = Math.max(18, Math.round(barAreaW * ratio));
      drawRoundedRect(ctx, barAreaX, barY, fillW, barH, 10);
      ctx.fillStyle = item.highlight ? palette.accent : '#5B7699';
      ctx.fill();

      ctx.font = `${valFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
      wrapCanvasLines(ctx, item.displayValue, valReserveW, 1, `items[${i}].displayValue`, card.kind);
      ctx.fillStyle = item.highlight ? palette.accent : palette.text;
      const valWidth = Math.ceil(ctx.measureText(item.displayValue).width);
      const valX = Math.min(barAreaX + fillW + 16, box.x + box.width - padX - valWidth);
      ctx.fillText(item.displayValue, valX, barY + Math.floor((barH - valFont) / 2) - 2);
    } else {
      const labelLines = wrapCanvasLines(ctx, item.label, innerW, 1, `items[${i}].label`, card.kind);
      const barY = rowY + labelFont + 16;
      const barH = Math.min(40, Math.max(24, Math.floor(rowH * 0.34)));
      if (!isLayerStage) {
        ctx.fillText(labelLines[0], innerX, rowY + 6);
        drawRoundedRect(ctx, barAreaX, barY, barAreaW, barH, 8);
        ctx.fillStyle = 'rgba(43, 52, 69, 0.45)';
        ctx.fill();
      }

      const fillW = Math.max(18, Math.round(barAreaW * ratio));
      drawRoundedRect(ctx, barAreaX, barY, fillW, barH, 8);
      ctx.fillStyle = item.highlight ? palette.accent : '#5B7699';
      ctx.fill();

      ctx.font = `${valFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
      wrapCanvasLines(ctx, item.displayValue, valReserveW, 1, `items[${i}].displayValue`, card.kind);
      ctx.fillStyle = item.highlight ? palette.accent : palette.text;
      const valWidth = Math.ceil(ctx.measureText(item.displayValue).width);
      const valX = Math.min(barAreaX + fillW + 14, box.x + box.width - padX - valWidth);
      ctx.fillText(item.displayValue, valX, barY + Math.floor((barH - valFont) / 2) - 2);
    }
  }
}

function renderSplitCompare(
  ctx: SKRSContext2D,
  card: Extract<EditorialCardSpec, { kind: 'split-compare' }>,
  width: number,
  height: number,
  format: CardFormat,
  palette: EditorialCardPalette,
  options?: { compositeMode?: CardCompositeMode; chromeOnly?: boolean; accentOnly?: boolean; stageIndex?: number },
): void {
  const box = computeMainCardBox(width, height, format);
  const compositeMode = options?.compositeMode ?? resolveCardCompositeMode(card);
  const drawChrome = !options?.accentOnly && options?.stageIndex === undefined;
  const drawAccent = !options?.chromeOnly && options?.stageIndex === undefined;
  const drawPanels = !options?.chromeOnly && !options?.accentOnly;

  if (drawChrome) {
    fillCardBackdrop(ctx, width, height, palette, compositeMode, box);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  const isLong = format === 'long';
  const titleFont = isLong ? 48 : 40;
  const badgeFont = isLong ? 26 : 24;
  const headFont = isLong ? 42 : 34;
  const bodyFont = isLong ? 38 : 32;
  const pad = isLong ? 34 : 26;
  let topY = box.y + pad;

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';

  if (card.title) {
    ctx.font = `${titleFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const titleLines = wrapCanvasLines(ctx, card.title, box.width - pad * 2, 2, 'title', card.kind);
    if (drawChrome) {
      ctx.fillStyle = palette.text;
      for (const line of titleLines) {
        ctx.fillText(line, box.x + pad, topY);
        topY += Math.round(titleFont * 1.2);
      }
      topY += 18;
    } else {
      topY += titleLines.length * Math.round(titleFont * 1.2) + 18;
    }
  }

  const gap = isLong ? 34 : 28;
  const availH = box.y + box.height - pad - topY;
  const panels: Array<{ box: CardBox; side: typeof card.left; key: 'left' | 'right'; idx: number }> = isLong
    ? [
        {
          box: { x: box.x + pad, y: topY, width: Math.floor((box.width - pad * 2 - gap) / 2), height: availH },
          side: card.left,
          key: 'left',
          idx: 0,
        },
        {
          box: {
            x: box.x + pad + Math.floor((box.width - pad * 2 - gap) / 2) + gap,
            y: topY,
            width: Math.floor((box.width - pad * 2 - gap) / 2),
            height: availH,
          },
          side: card.right,
          key: 'right',
          idx: 1,
        },
      ]
    : [
        {
          box: { x: box.x + pad, y: topY, width: box.width - pad * 2, height: Math.floor((availH - gap) / 2) },
          side: card.left,
          key: 'left',
          idx: 0,
        },
        {
          box: {
            x: box.x + pad,
            y: topY + Math.floor((availH - gap) / 2) + gap,
            width: box.width - pad * 2,
            height: Math.floor((availH - gap) / 2),
          },
          side: card.right,
          key: 'right',
          idx: 1,
        },
      ];

  // Center accent divider (isolated on accent layer so FFmpeg wipes divider independently)
  if (drawAccent) {
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    if (isLong) {
      const divX = panels[0].box.x + panels[0].box.width + Math.floor(gap / 2);
      ctx.moveTo(divX, topY + 12);
      ctx.lineTo(divX, topY + availH - 12);
    } else {
      const divY = panels[0].box.y + panels[0].box.height + Math.floor(gap / 2);
      ctx.moveTo(box.x + pad + 16, divY);
      ctx.lineTo(box.x + box.width - pad - 16, divY);
    }
    ctx.stroke();
  }

  if (!drawPanels) return;

  for (const p of panels) {
    if (options?.stageIndex !== undefined && p.idx !== options.stageIndex) continue;
    const isAccent = p.side.tone === 'accent' || (p.key === 'right' && p.side.tone !== 'muted');
    drawRoundedRect(ctx, p.box.x, p.box.y, p.box.width, p.box.height, 16);
    ctx.fillStyle = compositeMode === 'over-still' ? hexToRgba(palette.surface, 0.72) : palette.surface;
    ctx.fill();
    ctx.strokeStyle = isAccent ? palette.accent : palette.border;
    ctx.lineWidth = isAccent ? 3 : 1.5;
    ctx.stroke();

    const innerPad = isLong ? 28 : 22;
    let cy = p.box.y + innerPad;
    const contentW = p.box.width - innerPad * 2;

    ctx.font = `${badgeFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    const badgeLines = wrapCanvasLines(ctx, p.side.badge.toUpperCase(), contentW, 1, `${p.key}.badge`, card.kind);
    const bw = Math.min(contentW, Math.ceil(ctx.measureText(badgeLines[0]).width) + 32);
    const bh = badgeFont + 14;
    drawRoundedRect(ctx, p.box.x + innerPad, cy, bw, bh, 8);
    ctx.fillStyle = isAccent ? palette.accent : palette.border;
    ctx.fill();
    ctx.fillStyle = isAccent ? palette.bg : palette.text;
    ctx.fillText(badgeLines[0], p.box.x + innerPad + 16, cy + 7);
    cy += bh + 18;

    ctx.font = `${headFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.fillStyle = palette.text;
    const hLines = wrapCanvasLines(ctx, p.side.heading, contentW, 2, `${p.key}.heading`, card.kind);
    for (const line of hLines) {
      ctx.fillText(line, p.box.x + innerPad, cy);
      cy += Math.round(headFont * 1.18);
    }
    cy += 12;

    ctx.font = `${bodyFont}px "${PRIMARY_CARD_FONT_FAMILY}"`;
    ctx.fillStyle = p.side.tone === 'muted' ? palette.muted : palette.text;
    const bLines = wrapCanvasLines(ctx, p.side.body, contentW, isLong ? 7 : 5, `${p.key}.body`, card.kind);
    for (const line of bLines) {
      ctx.fillText(line, p.box.x + innerPad, cy);
      cy += Math.round(bodyFont * 1.24);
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

async function writePngAtomic(canvas: Canvas, outputPath: string): Promise<void> {
  const png = await canvas.encode('png');
  const partial = `${outputPath}.${crypto.randomUUID()}.partial`;
  try {
    await fs.writeFile(partial, png);
    await fs.rename(partial, outputPath);
  } finally {
    await fs.unlink(partial).catch(() => undefined);
  }
}

async function fileExistsNonEmpty(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.size > 0;
  } catch {
    return false;
  }
}

export async function renderEditorialCard(params: {
  card: EditorialCardSpec;
  format: CardFormat;
  outputDir: string;
  palette?: Partial<EditorialCardPalette>;
  compositeMode?: CardCompositeMode;
  durationSeconds?: number;
  captionsEnabled?: boolean;
}): Promise<RenderedEditorialCard> {
  const { width, height } = CARD_DIMENSIONS[params.format];
  const palette: EditorialCardPalette = { ...DEFAULT_CARD_PALETTE, ...params.palette };
  const compositeMode = resolveCardCompositeMode(params.card, params.compositeMode);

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

  const key = cardCacheKey({ card: params.card, width, height, palette, compositeMode });
  await fs.mkdir(params.outputDir, { recursive: true });
  const imagePath = path.join(params.outputDir, `card-${key}.png`);

  if (await fileExistsNonEmpty(imagePath)) {
    return { imagePath, width, height, sha256: key, cached: true, layout: validation };
  }

  registerEditorialFonts();
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const mainBox = computeMainCardBox(width, height, params.format);

  switch (params.card.kind) {
    case 'chapter-slate':
      renderChapterSlate(ctx, params.card, width, height, params.format, palette, { compositeMode });
      break;
    case 'place-date-lower-third':
      renderPlaceDateLowerThird(ctx, params.card, width, height, params.format, palette);
      break;
    case 'quote-highlight':
      renderQuoteHighlight(ctx, params.card, width, height, params.format, palette, { compositeMode });
      break;
    case 'prompt-output':
      renderPromptOutput(ctx, params.card, width, height, params.format, palette, { compositeMode });
      break;
    case 'timeline':
      renderTimeline(ctx, params.card, width, height, params.format, palette, { compositeMode });
      break;
    case 'map-route':
      if (compositeMode === 'over-still') {
        fillCardBackdrop(ctx, width, height, palette, 'over-still', mainBox);
        drawMapRouteCanvas(ctx, params.card, width, height, palette, PRIMARY_CARD_FONT_FAMILY, undefined, true);
      } else {
        drawMapRouteCanvas(ctx, params.card, width, height, palette, PRIMARY_CARD_FONT_FAMILY);
      }
      break;
    case 'stat-chart':
      renderStatChart(ctx, params.card, width, height, params.format, palette, { compositeMode });
      break;
    case 'split-compare':
      renderSplitCompare(ctx, params.card, width, height, params.format, palette, { compositeMode });
      break;
    default: {
      const _exhaustive: never = params.card;
      throw new LayoutValidationError((_exhaustive as EditorialCardSpec).kind, 'Unsupported card kind');
    }
  }

  await writePngAtomic(canvas, imagePath);
  return { imagePath, width, height, sha256: key, cached: false, layout: validation };
}

function stageCountForMotionCard(card: EditorialCardSpec): number {
  switch (card.kind) {
    case 'stat-chart':
      return card.items.length;
    case 'split-compare':
      return 2;
    case 'timeline':
      return card.items.length;
    case 'map-route':
      return card.waypoints.length;
    case 'quote-highlight':
      return card.highlightSpan ? 2 : 1;
    case 'prompt-output':
      return 2;
    case 'chapter-slate':
      return card.subtitle ? 1 : 0;
    case 'place-date-lower-third':
      return 1;
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

function hasAccentMotionLayer(kind: EditorialCardSpec['kind']): boolean {
  return (
    kind === 'stat-chart' ||
    kind === 'split-compare' ||
    kind === 'chapter-slate' ||
    kind === 'place-date-lower-third' ||
    kind === 'quote-highlight'
  );
}

/**
 * Decomposes an editorial card into independent RGBA PNG layers (`chromePath`, optional
 * `accentPath` / `calloutPath`, and progressive `stagePaths[]`) for real 2D FFmpeg
 * vector wipes and multi-layer motion at $0 image-gen API cost.
 */
export async function renderMotionCardLayers(params: {
  card: EditorialCardSpec;
  format: CardFormat;
  compositeMode?: CardCompositeMode;
  palette?: Partial<EditorialCardPalette>;
  cacheDir: string;
  durationSeconds?: number;
  captionsEnabled?: boolean;
}): Promise<MotionCardLayers> {
  const { width, height } = CARD_DIMENSIONS[params.format];
  const palette: EditorialCardPalette = { ...DEFAULT_CARD_PALETTE, ...params.palette };
  const compositeMode = resolveCardCompositeMode(params.card, params.compositeMode);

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

  const mainBox = computeMainCardBox(width, height, params.format);
  await fs.mkdir(params.cacheDir, { recursive: true });
  registerEditorialFonts();

  const baseKey = cardCacheKey({
    card: params.card,
    width,
    height,
    palette,
    compositeMode,
    stageIndex: 'chrome',
  });
  const modeTag = compositeMode === 'over-still' ? 'over-still' : 'standalone';
  const chromePath = path.join(params.cacheDir, `card-${baseKey}-m${modeTag}-chrome.png`);
  const stageCount = stageCountForMotionCard(params.card);

  if (!(await fileExistsNonEmpty(chromePath))) {
    const chromeCanvas = createCanvas(width, height);
    const ctx = chromeCanvas.getContext('2d');
    if (params.card.kind === 'stat-chart') {
      renderStatChart(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        chromeOnly: true,
      });
    } else if (params.card.kind === 'split-compare') {
      renderSplitCompare(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        chromeOnly: true,
      });
    } else if (params.card.kind === 'chapter-slate') {
      renderChapterSlate(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        layer: 'chrome',
      });
    } else if (params.card.kind === 'place-date-lower-third') {
      renderPlaceDateLowerThird(ctx, params.card, width, height, params.format, palette, {
        layer: 'chrome',
      });
    } else if (params.card.kind === 'quote-highlight') {
      renderQuoteHighlight(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        layer: 'chrome',
      });
    } else if (params.card.kind === 'prompt-output') {
      renderPromptOutput(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        layer: 'chrome',
      });
    } else if (params.card.kind === 'timeline') {
      renderTimeline(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        layer: 'chrome',
      });
    } else if (params.card.kind === 'map-route') {
      if (compositeMode === 'over-still') {
        fillCardBackdrop(ctx, width, height, palette, 'over-still', mainBox);
        drawMapRouteCanvas(
          ctx,
          params.card,
          width,
          height,
          palette,
          PRIMARY_CARD_FONT_FAMILY,
          undefined,
          true,
          'chrome',
        );
      } else {
        drawMapRouteCanvas(
          ctx,
          params.card,
          width,
          height,
          palette,
          PRIMARY_CARD_FONT_FAMILY,
          undefined,
          false,
          'chrome',
        );
      }
    } else {
      fillCardBackdrop(ctx, width, height, palette, compositeMode, mainBox);
    }
    await writePngAtomic(chromeCanvas, chromePath);
  }

  let accentPath: string | undefined;
  if (hasAccentMotionLayer(params.card.kind)) {
    const accentKey = cardCacheKey({
      card: params.card,
      width,
      height,
      palette,
      compositeMode,
      stageIndex: 'accent',
    });
    accentPath = path.join(params.cacheDir, `card-${accentKey}-m${modeTag}-accent.png`);
    if (!(await fileExistsNonEmpty(accentPath))) {
      const accentCanvas = createCanvas(width, height);
      const ctx = accentCanvas.getContext('2d');
      ctx.clearRect(0, 0, width, height);
      if (params.card.kind === 'stat-chart') {
        renderStatChart(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          accentOnly: true,
        });
      } else if (params.card.kind === 'split-compare') {
        renderSplitCompare(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          accentOnly: true,
        });
      } else if (params.card.kind === 'chapter-slate') {
        renderChapterSlate(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          layer: 'accent',
        });
      } else if (params.card.kind === 'place-date-lower-third') {
        renderPlaceDateLowerThird(ctx, params.card, width, height, params.format, palette, {
          layer: 'accent',
        });
      } else if (params.card.kind === 'quote-highlight') {
        renderQuoteHighlight(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          layer: 'accent',
        });
      }
      await writePngAtomic(accentCanvas, accentPath);
    }
  }

  let calloutPath: string | undefined;
  if (params.card.kind === 'stat-chart' && params.card.items.length >= 2) {
    const calloutKey = cardCacheKey({
      card: params.card,
      width,
      height,
      palette,
      compositeMode,
      stageIndex: 'callout',
    });
    calloutPath = path.join(params.cacheDir, `card-${calloutKey}-m${modeTag}-callout.png`);
    if (!(await fileExistsNonEmpty(calloutPath))) {
      const calloutCanvas = createCanvas(width, height);
      const ctx = calloutCanvas.getContext('2d');
      renderStatChart(ctx, params.card, width, height, params.format, palette, {
        compositeMode,
        calloutOnly: true,
      });
      await writePngAtomic(calloutCanvas, calloutPath);
    }
  }

  const stagePaths: string[] = [];
  for (let k = 0; k < stageCount; k += 1) {
    const stageKey = cardCacheKey({
      card: params.card,
      width,
      height,
      palette,
      compositeMode,
      stageIndex: k,
    });
    const stagePath = path.join(params.cacheDir, `card-${stageKey}-m${modeTag}-s${k}.png`);
    if (!(await fileExistsNonEmpty(stagePath))) {
      const stageCanvas = createCanvas(width, height);
      const ctx = stageCanvas.getContext('2d');
      ctx.clearRect(0, 0, width, height);

      if (params.card.kind === 'stat-chart') {
        renderStatChart(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          stageIndex: k,
        });
      } else if (params.card.kind === 'split-compare') {
        renderSplitCompare(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          stageIndex: k,
        });
      } else if (params.card.kind === 'chapter-slate') {
        renderChapterSlate(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          layer: 'stage',
        });
      } else if (params.card.kind === 'place-date-lower-third') {
        renderPlaceDateLowerThird(ctx, params.card, width, height, params.format, palette, {
          layer: 'stage',
        });
      } else if (params.card.kind === 'quote-highlight') {
        renderQuoteHighlight(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          layer: 'stage',
          stageIndex: k,
        });
      } else if (params.card.kind === 'prompt-output') {
        renderPromptOutput(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          layer: 'stage',
          stageIndex: k,
        });
      } else if (params.card.kind === 'timeline') {
        renderTimeline(ctx, params.card, width, height, params.format, palette, {
          compositeMode,
          layer: 'stage',
          stageIndex: k,
        });
      } else if (params.card.kind === 'map-route') {
        drawMapRouteCanvas(
          ctx,
          params.card,
          width,
          height,
          palette,
          PRIMARY_CARD_FONT_FAMILY,
          k + 1,
          compositeMode === 'over-still',
          'stage',
        );
      }
      await writePngAtomic(stageCanvas, stagePath);
    }
    stagePaths.push(stagePath);
  }

  return {
    chromePath,
    ...(accentPath && { accentPath }),
    ...(calloutPath && { calloutPath }),
    stagePaths,
    width,
    height,
    mainBox,
    compositeMode,
    cardKind: params.card.kind,
    format: params.format,
    paletteBg: palette.bg,
  };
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
