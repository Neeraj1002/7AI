import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { TranscriptSegment } from '../media';
import { normalizeToken } from '../agents/video-generation/captions-ass';
import { drawMapRouteCanvas } from './map-render';
import { PRIMARY_CARD_FONT_FAMILY, registerEditorialFonts } from './render';
import { DEFAULT_CARD_PALETTE, type EditorialCardPalette, type EditorialCardSpec } from './types';

export type TimedCardLayer = {
  stageIndex: number;
  pngPath: string;
  startSec: number;
  endSec: number;
};

/**
 * Pure timing resolver: aligns each progressive card reveal stage to `whisper-1`
 * word timestamps when available, falling back to even intervals within `[startSec, endSec]`
 * with a guaranteed final hold buffer.
 */
export function resolveCardLayerTimings(params: {
  items: string[];
  startSec: number;
  endSec: number;
  words?: TranscriptSegment[];
}): Array<{ stageIndex: number; startSec: number; endSec: number }> {
  const { items, startSec, endSec, words } = params;
  if (items.length === 0 || !(endSec > startSec)) return [];
  const total = endSec - startSec;
  const stageStarts: number[] = [startSec];

  const chapterWords = (words ?? []).filter(
    (w) => w.startMs / 1000 >= startSec - 0.05 && w.startMs / 1000 < endSec,
  );
  let searchFrom = 0;

  for (let i = 1; i < items.length; i += 1) {
    const tokens = items[i].split(/\s+/).map(normalizeToken).filter((t) => t.length >= 3);
    let matchedSec: number | undefined;
    if (tokens.length > 0 && chapterWords.length > 0) {
      for (let j = searchFrom; j < chapterWords.length; j += 1) {
        if (tokens.includes(normalizeToken(chapterWords[j].text))) {
          matchedSec = Math.max(stageStarts[i - 1] + 0.35, chapterWords[j].startMs / 1000);
          searchFrom = j + 1;
          break;
        }
      }
    }
    const fallbackSec = startSec + (total * i) / items.length;
    const clamped = Math.min(endSec - 0.25 * (items.length - i), matchedSec ?? fallbackSec);
    stageStarts.push(Math.max(stageStarts[i - 1] + 0.2, clamped));
  }

  return stageStarts.map((s, i) => ({
    stageIndex: i,
    startSec: Number(s.toFixed(3)),
    endSec: Number((i + 1 < stageStarts.length ? stageStarts[i + 1] : endSec).toFixed(3)),
  }));
}

function cardStageItems(card: EditorialCardSpec): { title?: string; items: string[]; isLowerThird: boolean } {
  switch (card.kind) {
    case 'timeline':
      return {
        title: card.title,
        items: card.items.map((it) => `${it.marker}: ${it.label}`),
        isLowerThird: false,
      };
    case 'quote-highlight':
      return {
        title: card.attribution,
        items: card.highlightSpan ? [card.quote, card.highlightSpan] : [card.quote],
        isLowerThird: false,
      };
    case 'prompt-output':
      return {
        title: card.title,
        items: [`${card.labelA}: ${card.textA}`, `${card.labelB}: ${card.textB}`],
        isLowerThird: false,
      };
    case 'place-date-lower-third':
      return {
        items: [card.place, card.date].filter((v): v is string => Boolean(v)),
        isLowerThird: true,
      };
    case 'map-route':
      return {
        title: card.title,
        items: card.waypoints.map((w) => w.label),
        isLowerThird: false,
      };
    case 'chapter-slate':
      return {
        title: card.title,
        items: [card.subtitle ?? card.title],
        isLowerThird: false,
      };
  }
}

export async function renderAnimatedCardLayers(params: {
  card: EditorialCardSpec;
  width: number;
  height: number;
  cacheDir: string;
  startSec: number;
  endSec: number;
  words?: TranscriptSegment[];
  palette?: EditorialCardPalette;
}): Promise<TimedCardLayer[]> {
  registerEditorialFonts();
  const { card, width, height, cacheDir } = params;
  await fs.mkdir(cacheDir, { recursive: true });
  const { title, items, isLowerThird } = cardStageItems(card);
  const timings = resolveCardLayerTimings({
    items,
    startSec: params.startSec,
    endSec: params.endSec,
    words: params.words,
  });
  const palette = params.palette ?? DEFAULT_CARD_PALETTE;
  const fg = palette.text;
  const accent = palette.accent;
  const bg = 'rgba(15, 23, 42, 0.86)';

  const layers: TimedCardLayer[] = [];
  for (const t of timings) {
    const hash = createHash('sha256')
      .update(JSON.stringify({ card, width, height, palette, stageIndex: t.stageIndex }))
      .digest('hex')
      .slice(0, 16);
    const pngPath = path.join(cacheDir, `card-${hash}-s${t.stageIndex}.png`);
    try {
      const st = await fs.stat(pngPath);
      if (st.size > 0) {
        layers.push({ ...t, pngPath });
        continue;
      }
    } catch {
      // Render below.
    }

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);

    if (card.kind === 'map-route') {
      drawMapRouteCanvas(ctx, card, width, height, palette, PRIMARY_CARD_FONT_FAMILY, t.stageIndex + 1);
    } else {
      const padX = Math.round(width * 0.08);
      const boxW = width - padX * 2;
      const boxY = isLowerThird ? Math.round(height * 0.72) : Math.round(height * 0.18);
      const boxH = isLowerThird ? Math.round(height * 0.18) : Math.round(height * 0.62);

      ctx.fillStyle = bg;
      ctx.fillRect(padX, boxY, boxW, boxH);
      ctx.fillStyle = accent;
      ctx.fillRect(padX, boxY, 8, boxH);

      let cursorY = boxY + 48;
      if (title) {
        ctx.fillStyle = accent;
        ctx.font = `bold 28px "${PRIMARY_CARD_FONT_FAMILY}"`;
        ctx.fillText(title, padX + 28, cursorY, boxW - 56);
        cursorY += 46;
      }

      const visibleCount = t.stageIndex + 1;
      for (let k = 0; k < visibleCount; k += 1) {
        const isCurrent = k === t.stageIndex;
        ctx.fillStyle = isCurrent ? fg : 'rgba(245, 247, 250, 0.72)';
        ctx.font = `bold 24px "${PRIMARY_CARD_FONT_FAMILY}"`;
        const prefix = card.kind === 'timeline' ? `${k + 1}. ` : '• ';
        ctx.fillText(`${prefix}${items[k]}`, padX + 28, cursorY, boxW - 56);
        cursorY += 44;
      }
    }

    await fs.writeFile(pngPath, canvas.toBuffer('image/png'));
    layers.push({ ...t, pngPath });
  }
  return layers;
}

/**
 * Builds an FFmpeg video-only filter chain overlaying staged RGBA PNG plates
 * onto `[baseLabel]` using `enable='between(t,start,end)'` (keeps audio strictly separate).
 */
export function buildTimedOverlayFilter(params: {
  baseLabel: string;
  overlayStartIndex: number;
  layers: TimedCardLayer[];
  outLabel: string;
}): string {
  if (params.layers.length === 0) return '';
  const chains: string[] = [];
  let prev = params.baseLabel;
  params.layers.forEach((layer, idx) => {
    const inputIdx = params.overlayStartIndex + idx;
    const next = idx === params.layers.length - 1 ? params.outLabel : `ov${idx}`;
    chains.push(
      `[${prev}][${inputIdx}:v]overlay=0:0:enable='between(t,${layer.startSec.toFixed(3)},${layer.endSec.toFixed(3)})'[${next}]`,
    );
    prev = next;
  });
  return chains.join(';');
}
