import { QUALITY_SPEC } from '../agents/video-generation/quality-spec';
import {
  LayoutValidationError,
  type CardBox,
  type CardFormat,
  type CardLayoutValidationResult,
  type EditorialCardSpec,
  type MapWaypoint,
} from './types';

export const CARD_DIMENSIONS: Record<CardFormat, { width: number; height: number }> = {
  long: { width: 1920, height: 1080 },
  short: { width: 1080, height: 1920 },
};

// Minimum readable font height when scaled down to a 360px-wide phone preview.
export const MIN_PHONE_360_BODY_PX = 8.0;
export const MIN_PHONE_360_HEADING_PX = 10.0;
export const MAX_READING_WPS = 3.5;

export function effectivePhone360Px(fontPx: number, frameWidth: number): number {
  return (fontPx * 360) / frameWidth;
}

export function boxesOverlap(a: CardBox, b: CardBox): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function countWordsInText(text: string | undefined): number {
  if (!text) return 0;
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function countCardWords(card: EditorialCardSpec): number {
  switch (card.kind) {
    case 'chapter-slate':
      return (
        countWordsInText(card.label) +
        countWordsInText(card.title) +
        countWordsInText(card.subtitle)
      );
    case 'place-date-lower-third':
      return countWordsInText(card.place) + countWordsInText(card.date);
    case 'quote-highlight':
      return countWordsInText(card.quote) + countWordsInText(card.attribution);
    case 'prompt-output':
      return (
        countWordsInText(card.title) +
        countWordsInText(card.labelA) +
        countWordsInText(card.textA) +
        countWordsInText(card.labelB) +
        countWordsInText(card.textB)
      );
    case 'timeline':
      return (
        countWordsInText(card.title) +
        card.items.reduce(
          (sum, item) => sum + countWordsInText(item.marker) + countWordsInText(item.label),
          0,
        )
      );
    case 'map-route':
      return (
        countWordsInText(card.title) +
        card.waypoints.reduce((sum, wp) => sum + countWordsInText(wp.label), 0)
      );
    case 'stat-chart':
      return (
        countWordsInText(card.title) +
        countWordsInText(card.subtitle) +
        countWordsInText(card.unit) +
        card.items.reduce(
          (sum, item) => sum + countWordsInText(item.label) + countWordsInText(item.displayValue),
          0,
        )
      );
    case 'split-compare':
      return (
        countWordsInText(card.title) +
        countWordsInText(card.left.badge) +
        countWordsInText(card.left.heading) +
        countWordsInText(card.left.body) +
        countWordsInText(card.right.badge) +
        countWordsInText(card.right.heading) +
        countWordsInText(card.right.body)
      );
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

export function validateMapWaypoints(waypoints: MapWaypoint[]): void {
  if (!Array.isArray(waypoints) || waypoints.length < 1 || waypoints.length > 4) {
    throw new LayoutValidationError('map-route', `map-route requires 1 to 4 waypoints (received ${waypoints?.length ?? 0})`);
  }
  for (let i = 0; i < waypoints.length; i += 1) {
    const wp = waypoints[i];
    if (!wp.label || !wp.label.trim()) {
      throw new LayoutValidationError('map-route', `Waypoint ${i + 1} is missing a stop label`);
    }
    if (!Number.isFinite(wp.lat) || wp.lat < -90 || wp.lat > 90) {
      throw new LayoutValidationError('map-route', `Waypoint "${wp.label}" has out-of-range latitude: ${wp.lat}`);
    }
    if (!Number.isFinite(wp.lon) || wp.lon < -180 || wp.lon > 180) {
      throw new LayoutValidationError('map-route', `Waypoint "${wp.label}" has out-of-range longitude: ${wp.lon}`);
    }
  }
}

export function minReadableSeconds(card: EditorialCardSpec): number {
  const words = countCardWords(card);
  if (card.kind === 'place-date-lower-third') {
    return Number((1.4 + words / 4.0).toFixed(2));
  }
  return Number((1.2 + words / MAX_READING_WPS).toFixed(2));
}

export function validateCardDwell(
  card: EditorialCardSpec,
  durationSeconds: number,
): { ok: boolean; wordCount: number; minReadableSec: number; reason?: string } {
  const wordCount = countCardWords(card);
  const minReadableSec = minReadableSeconds(card);
  if (durationSeconds + 1e-6 < minReadableSec) {
    return {
      ok: false,
      wordCount,
      minReadableSec,
      reason: `Dwell time ${durationSeconds.toFixed(2)}s is below minimum readable ${minReadableSec.toFixed(2)}s for ${wordCount} words`,
    };
  }
  return { ok: true, wordCount, minReadableSec };
}

/**
 * Attempts to trim optional prose / extra items from an editorialCard so its
 * reading-rate dwell fits within `durationSeconds` without altering metric values.
 * Returns the compacted card, or `null` if even minimal trimming still exceeds `durationSeconds`.
 */
export function compactCardForDwell(
  card: EditorialCardSpec,
  durationSeconds: number,
): EditorialCardSpec | null {
  if (validateCardDwell(card, durationSeconds).ok) return card;
  const budgetWords = Math.max(0, Math.floor((durationSeconds - 1.2) * MAX_READING_WPS));
  if (budgetWords < 2) return null;

  const trimWords = (text: string, max: number): string =>
    text.trim().split(/\s+/).filter(Boolean).slice(0, max).join(' ');

  let candidate: EditorialCardSpec = card;
  if (card.kind === 'stat-chart') {
    const candidates: EditorialCardSpec[] = [
      // Preserve all items first by dropping optional subtitle/unit, then trimming title/labels
      {
        kind: 'stat-chart',
        ...(card.title && { title: card.title }),
        ...(card.compositeMode && { compositeMode: card.compositeMode }),
        items: card.items,
      },
      {
        kind: 'stat-chart',
        ...(card.title && { title: trimWords(card.title, 3) }),
        ...(card.compositeMode && { compositeMode: card.compositeMode }),
        items: card.items.map((it) => ({ ...it, label: trimWords(it.label, 2) })),
      },
      {
        kind: 'stat-chart',
        ...(card.compositeMode && { compositeMode: card.compositeMode }),
        items: card.items.map((it) => ({ ...it, label: trimWords(it.label, 2) })),
      },
      {
        kind: 'stat-chart',
        ...(card.compositeMode && { compositeMode: card.compositeMode }),
        items: card.items.map((it) => ({ ...it, label: trimWords(it.label, 1) })),
      },
      ...(card.items.length > 3
        ? [
            {
              kind: 'stat-chart' as const,
              ...(card.compositeMode && { compositeMode: card.compositeMode }),
              items: card.items.slice(0, 3).map((it) => ({ ...it, label: trimWords(it.label, 2) })),
            },
          ]
        : []),
      ...(card.items.length > 2
        ? [
            {
              kind: 'stat-chart' as const,
              ...(card.compositeMode && { compositeMode: card.compositeMode }),
              items: card.items.slice(0, 2).map((it) => ({ ...it, label: trimWords(it.label, 1) })),
            },
          ]
        : []),
    ];
    const match = candidates.find((c) => validateCardDwell(c, durationSeconds).ok);
    candidate = match ?? candidates[candidates.length - 1];
  } else if (card.kind === 'timeline') {
    const items = card.items.slice(0, Math.min(card.items.length, 3)).map((it) => ({
      ...it,
      label: trimWords(it.label, 3),
    }));
    const trimmed: EditorialCardSpec = {
      kind: 'timeline',
      ...(card.title && { title: trimWords(card.title, 3) }),
      ...(card.compositeMode && { compositeMode: card.compositeMode }),
      items,
    };
    candidate = validateCardDwell(trimmed, durationSeconds).ok
      ? trimmed
      : { ...trimmed, items: items.slice(0, 2) };
  } else if (card.kind === 'quote-highlight') {
    candidate = {
      kind: 'quote-highlight',
      quote: card.quote,
      ...(card.highlightSpan && { highlightSpan: card.highlightSpan }),
      ...(card.compositeMode && { compositeMode: card.compositeMode }),
    };
  } else if (card.kind === 'chapter-slate') {
    candidate = {
      kind: 'chapter-slate',
      title: trimWords(card.title, Math.max(2, budgetWords - 1)),
      ...(card.chapterNumber !== undefined && { chapterNumber: card.chapterNumber }),
      ...(card.compositeMode && { compositeMode: card.compositeMode }),
    };
  } else if (card.kind === 'split-compare') {
    candidate = {
      kind: 'split-compare',
      left: { ...card.left, body: trimWords(card.left.body, 3) },
      right: { ...card.right, body: trimWords(card.right.body, 3) },
      ...(card.compositeMode && { compositeMode: card.compositeMode }),
    };
  } else if (card.kind === 'map-route') {
    candidate = {
      kind: 'map-route',
      waypoints: card.waypoints.slice(0, Math.min(card.waypoints.length, 3)),
      ...(card.connectRoute !== undefined && { connectRoute: card.connectRoute }),
      ...(card.compositeMode && { compositeMode: card.compositeMode }),
    };
  }

  return validateCardDwell(candidate, durationSeconds).ok ? candidate : null;
}

export function wrapWordsDeterministic(
  text: string,
  maxCharsPerLine: number,
  maxLines: number,
): { ok: true; lines: string[] } | { ok: false; reason: string } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { ok: true, lines: [] };
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxCharsPerLine) {
      return {
        ok: false,
        reason: `Word "${word.slice(0, 24)}..." (${word.length} chars) exceeds line budget (${maxCharsPerLine} chars)`,
      };
    }
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxCharsPerLine) {
      current = next;
    } else {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) {
        return {
          ok: false,
          reason: `Text overflows max ${maxLines} lines at ${maxCharsPerLine} chars/line`,
        };
      }
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    return {
      ok: false,
      reason: `Text overflows max ${maxLines} lines at ${maxCharsPerLine} chars/line`,
    };
  }
  return { ok: true, lines };
}

export type CardSafeZones = {
  captionBand?: CardBox;
  hookBand?: CardBox;
  topControlBand: CardBox;
  bottomControlBand: CardBox;
};

export function getCardSafeZones(params: {
  width: number;
  height: number;
  format: CardFormat;
  captionsEnabled?: boolean;
}): CardSafeZones {
  const { width, height, format, captionsEnabled = true } = params;
  if (format === 'short') {
    const topCtrlH = Math.round(height * 0.12);
    const bottomCtrlH = Math.round(height * 0.12);
    // Hook sits at HOOK_MARGIN_TOP_PX (330) .. ~540 in 1080x1920.
    const hookTop = Math.round(height * (320 / 1920));
    const hookH = Math.round(height * (230 / 1920));
    const capTop = Math.round(height * QUALITY_SPEC.captions.bandTopFraction);
    const capBottom = Math.round(height * QUALITY_SPEC.captions.bandBottomFraction);
    return {
      topControlBand: { x: 0, y: 0, width, height: topCtrlH },
      bottomControlBand: { x: 0, y: height - bottomCtrlH, width, height: bottomCtrlH },
      hookBand: { x: 0, y: hookTop, width, height: hookH },
      ...(captionsEnabled && {
        captionBand: { x: 0, y: capTop, width, height: capBottom - capTop },
      }),
    };
  }

  return {
    topControlBand: { x: 0, y: 0, width, height: Math.round(height * 0.06) },
    bottomControlBand: { x: 0, y: Math.round(height * 0.90), width, height: Math.round(height * 0.10) },
  };
}

export function computeLowerThirdBox(params: {
  width: number;
  height: number;
  format: CardFormat;
  position?: 'top' | 'bottom';
}): CardBox {
  const { width, height, format, position = 'bottom' } = params;
  if (format === 'short') {
    const boxW = Math.round(width * 0.82);
    const boxH = Math.round(height * 0.085); // ~163px at 1920
    const x = Math.round(width * 0.07);
    // Bottom sits strictly below 70% caption band (1344) and above 88% bottom controls (1689).
    // Top sits strictly below 12% top controls (230) and above 16.6% hook (320) -> or below hook (560..723).
    // Placing 'top' just below the hook band (y = 0.30 * height = 576) gives generous room without touching hook or captions.
    const y = position === 'top' ? Math.round(height * 0.30) : Math.round(height * 0.74);
    return { x, y, width: boxW, height: boxH };
  }
  const boxW = Math.round(width * 0.52);
  const boxH = Math.round(height * 0.15);
  const x = Math.round(width * 0.05);
  const y = position === 'top' ? Math.round(height * 0.09) : Math.round(height * 0.73);
  return { x, y, width: boxW, height: boxH };
}

export function computeMainCardBox(width: number, height: number, format: CardFormat): CardBox {
  if (format === 'short') {
    const x = Math.round(width * 0.07);
    const y = Math.round(height * 0.14);
    return {
      x,
      y,
      width: Math.round(width * 0.86),
      height: Math.round(height * 0.72),
    };
  }
  const x = Math.round(width * 0.07);
  const y = Math.round(height * 0.09);
  return {
    x,
    y,
    width: Math.round(width * 0.86),
    height: Math.round(height * 0.80),
  };
}

export function validateCardLayout(
  card: EditorialCardSpec,
  options: {
    format: CardFormat;
    width?: number;
    height?: number;
    durationSeconds?: number;
    captionsEnabled?: boolean;
  },
): CardLayoutValidationResult {
  const dims = CARD_DIMENSIONS[options.format];
  const width = options.width ?? dims.width;
  const height = options.height ?? dims.height;
  const wordCount = countCardWords(card);
  const minReadableSec = minReadableSeconds(card);

  if (options.durationSeconds !== undefined) {
    const dwell = validateCardDwell(card, options.durationSeconds);
    if (!dwell.ok) {
      return { ok: false, reason: dwell.reason!, wordCount, minReadableSec };
    }
  }

  const isLong = options.format === 'long';
  let minFontPx: number;
  let minRequiredPhonePx = MIN_PHONE_360_BODY_PX;
  const boundingBoxes: CardBox[] = [];

  if (card.kind === 'place-date-lower-third') {
    const box = computeLowerThirdBox({
      width,
      height,
      format: options.format,
      position: card.position,
    });
    boundingBoxes.push(box);

    const zones = getCardSafeZones({
      width,
      height,
      format: options.format,
      captionsEnabled: options.captionsEnabled,
    });
    if (zones.captionBand && boxesOverlap(box, zones.captionBand)) {
      return { ok: false, reason: 'Lower-third overlaps Shorts caption band', wordCount, minReadableSec };
    }
    if (zones.hookBand && boxesOverlap(box, zones.hookBand)) {
      return { ok: false, reason: 'Lower-third overlaps Shorts hook area', wordCount, minReadableSec };
    }
    if (boxesOverlap(box, zones.topControlBand) || boxesOverlap(box, zones.bottomControlBand)) {
      return { ok: false, reason: 'Lower-third overlaps player control safe zone', wordCount, minReadableSec };
    }

    const placeFont = isLong ? 50 : 38;
    const dateFont = isLong ? 44 : 30;
    minFontPx = card.date ? dateFont : placeFont;

    const placeWrap = card.place
      ? wrapWordsDeterministic(card.place, isLong ? 34 : 26, 1)
      : { ok: true as const, lines: [] };
    if (!placeWrap.ok) return { ok: false, reason: `place: ${placeWrap.reason}`, wordCount, minReadableSec };

    const dateWrap = card.date
      ? wrapWordsDeterministic(card.date, isLong ? 38 : 30, 1)
      : { ok: true as const, lines: [] };
    if (!dateWrap.ok) return { ok: false, reason: `date: ${dateWrap.reason}`, wordCount, minReadableSec };
  } else {
    const mainBox = computeMainCardBox(width, height, options.format);
    boundingBoxes.push(mainBox);

    if (card.kind === 'chapter-slate') {
      const titleFont = isLong ? 82 : 68;
      const subFont = isLong ? 46 : 36;
      minRequiredPhonePx = MIN_PHONE_360_HEADING_PX;
      minFontPx = card.subtitle ? subFont : titleFont;

      const titleWrap = wrapWordsDeterministic(card.title, isLong ? 26 : 18, 3);
      if (!titleWrap.ok) return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
      if (card.subtitle) {
        const subWrap = wrapWordsDeterministic(card.subtitle, isLong ? 46 : 30, 2);
        if (!subWrap.ok) return { ok: false, reason: `subtitle: ${subWrap.reason}`, wordCount, minReadableSec };
      }
    } else if (card.kind === 'quote-highlight') {
      const quoteFont = isLong ? 54 : 44;
      const attrFont = isLong ? 44 : 34;
      minFontPx = card.attribution ? attrFont : quoteFont;

      const quoteWrap = wrapWordsDeterministic(card.quote, isLong ? 38 : 24, isLong ? 6 : 8);
      if (!quoteWrap.ok) return { ok: false, reason: `quote: ${quoteWrap.reason}`, wordCount, minReadableSec };
      if (card.attribution) {
        const attrWrap = wrapWordsDeterministic(card.attribution, isLong ? 44 : 28, 2);
        if (!attrWrap.ok) return { ok: false, reason: `attribution: ${attrWrap.reason}`, wordCount, minReadableSec };
      }
    } else if (card.kind === 'prompt-output') {
      const bodyFont = isLong ? 44 : 32;
      minFontPx = bodyFont;
      if (card.title) {
        const titleWrap = wrapWordsDeterministic(card.title, isLong ? 34 : 22, 2);
        if (!titleWrap.ok) return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
      }
      const maxChars = isLong ? 24 : 28;
      const maxLines = isLong ? 8 : 5;
      const wrapA = wrapWordsDeterministic(card.textA, maxChars, maxLines);
      if (!wrapA.ok) return { ok: false, reason: `textA: ${wrapA.reason}`, wordCount, minReadableSec };
      const wrapB = wrapWordsDeterministic(card.textB, maxChars, maxLines);
      if (!wrapB.ok) return { ok: false, reason: `textB: ${wrapB.reason}`, wordCount, minReadableSec };
    } else if (card.kind === 'timeline') {
      const labelFont = isLong ? 44 : 34;
      minFontPx = labelFont;
      if (card.title) {
        const titleWrap = wrapWordsDeterministic(card.title, isLong ? 34 : 22, 2);
        if (!titleWrap.ok) return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
      }
      const maxChars = isLong ? Math.max(12, Math.floor(54 / card.items.length)) : 24;
      const maxMarkerChars = isLong ? Math.max(8, Math.floor(42 / card.items.length)) : 14;
      const maxLines = isLong ? 4 : 2;
      for (let i = 0; i < card.items.length; i += 1) {
        const item = card.items[i];
        const mWrap = wrapWordsDeterministic(item.marker, maxMarkerChars, 1);
        if (!mWrap.ok) return { ok: false, reason: `timeline[${i}].marker: ${mWrap.reason}`, wordCount, minReadableSec };
        const lWrap = wrapWordsDeterministic(item.label, maxChars, maxLines);
        if (!lWrap.ok) return { ok: false, reason: `timeline[${i}].label: ${lWrap.reason}`, wordCount, minReadableSec };
      }
    } else if (card.kind === 'map-route') {
      minFontPx = isLong ? 44 : 34;
      try {
        validateMapWaypoints(card.waypoints);
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : String(err), wordCount, minReadableSec };
      }
      if (card.title) {
        const titleWrap = wrapWordsDeterministic(card.title, isLong ? 34 : 22, 2);
        if (!titleWrap.ok) return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
      }
      for (let i = 0; i < card.waypoints.length; i += 1) {
        const wpWrap = wrapWordsDeterministic(card.waypoints[i].label, isLong ? 28 : 20, 2);
        if (!wpWrap.ok) return { ok: false, reason: `waypoints[${i}].label: ${wpWrap.reason}`, wordCount, minReadableSec };
      }
    } else if (card.kind === 'stat-chart') {
      minFontPx = isLong ? 44 : 32;
      if (!Array.isArray(card.items) || card.items.length < 2 || card.items.length > 5) {
        return { ok: false, reason: 'stat-chart requires 2 to 5 items', wordCount, minReadableSec };
      }
      if (card.title) {
        const titleWrap = wrapWordsDeterministic(card.title, isLong ? 34 : 22, 2);
        if (!titleWrap.ok) return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
      }
      if (card.subtitle) {
        const subWrap = wrapWordsDeterministic(card.subtitle, isLong ? 48 : 30, 2);
        if (!subWrap.ok) return { ok: false, reason: `subtitle: ${subWrap.reason}`, wordCount, minReadableSec };
      }
      for (let i = 0; i < card.items.length; i += 1) {
        const item = card.items[i];
        if (!Number.isFinite(item.value) || item.value <= 0) {
          return {
            ok: false,
            reason: `stat-chart item[${i}] "${item.label}" must have a finite positive value (got ${item.value})`,
            wordCount,
            minReadableSec,
          };
        }
        const labelWrap = wrapWordsDeterministic(item.label, isLong ? 26 : 18, 2);
        if (!labelWrap.ok) return { ok: false, reason: `items[${i}].label: ${labelWrap.reason}`, wordCount, minReadableSec };
        const valWrap = wrapWordsDeterministic(item.displayValue, isLong ? 12 : 10, 1);
        if (!valWrap.ok) return { ok: false, reason: `items[${i}].displayValue: ${valWrap.reason}`, wordCount, minReadableSec };
      }
    } else if (card.kind === 'split-compare') {
      minFontPx = isLong ? 44 : 32;
      if (card.title) {
        const titleWrap = wrapWordsDeterministic(card.title, isLong ? 34 : 22, 2);
        if (!titleWrap.ok) return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
      }
      const maxChars = isLong ? 26 : 28;
      const maxLines = isLong ? 7 : 5;
      for (const [sideKey, side] of [['left', card.left], ['right', card.right]] as const) {
        const bWrap = wrapWordsDeterministic(side.badge, isLong ? 18 : 16, 1);
        if (!bWrap.ok) return { ok: false, reason: `${sideKey}.badge: ${bWrap.reason}`, wordCount, minReadableSec };
        const hWrap = wrapWordsDeterministic(side.heading, isLong ? 24 : 22, 2);
        if (!hWrap.ok) return { ok: false, reason: `${sideKey}.heading: ${hWrap.reason}`, wordCount, minReadableSec };
        const bodyWrap = wrapWordsDeterministic(side.body, maxChars, maxLines);
        if (!bodyWrap.ok) return { ok: false, reason: `${sideKey}.body: ${bodyWrap.reason}`, wordCount, minReadableSec };
      }
    } else {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }

  const phone360Px = effectivePhone360Px(minFontPx, width);
  if (card.kind === 'chapter-slate' && card.subtitle) {
    // Subtitle is secondary text; title is heading.
    if (phone360Px < MIN_PHONE_360_BODY_PX) {
      return {
        ok: false,
        reason: `Font size ${minFontPx}px (${phone360Px.toFixed(1)}px at 360px preview) is below minimum ${MIN_PHONE_360_BODY_PX}px`,
        wordCount,
        minReadableSec,
      };
    }
  } else if (phone360Px < minRequiredPhonePx) {
    return {
      ok: false,
      reason: `Font size ${minFontPx}px (${phone360Px.toFixed(1)}px at 360px preview) is below minimum ${minRequiredPhonePx}px`,
      wordCount,
      minReadableSec,
    };
  }

  return {
    ok: true,
    width,
    height,
    format: options.format,
    transparent: card.kind === 'place-date-lower-third',
    wordCount,
    minReadableSec,
    minFontPx,
    phone360Px: Number(phone360Px.toFixed(2)),
    boundingBoxes,
  };
}
