import { CARD_DIMENSIONS, MAX_READING_WPS } from './layout';
import type { CardFormat } from './types';

/**
 * Single source of truth for LLM-facing editorialCard schemas and layout bounds.
 * Keep strictly aligned with `EditorialCardSpecSchema` in `types.ts` and
 * `validateCardLayout` in `layout.ts` — verified by unit tests.
 */
export function buildEditorialCardPromptSpec(format: CardFormat): string {
  const isLong = format === 'long';
  const dims = CARD_DIMENSIONS[format];
  const titleChars = isLong ? 34 : 22;
  const displayValChars = isLong ? 12 : 10;
  const timelineMarkerChars = isLong ? 12 : 14;
  const splitChars = isLong ? 26 : 28;
  const splitLines = isLong ? 7 : 5;
  const promptTextChars = isLong ? 24 : 28;
  const promptTextLines = isLong ? 8 : 5;
  const quoteChars = isLong ? 38 : 24;
  const quoteLines = isLong ? 6 : 8;

  return [
    `Exact editorialCard schemas for ${format} (${dims.width}x${dims.height}; reading budget <= ${MAX_READING_WPS} words/sec${isLong ? '' : '; FOR SHORTS keep each card ultra-compact: <= 10 words total, <= 3 items, short 1-2 word labels, omit optional subtitle/unit so it fits a 2.5-4s scene'}; match exact field names):`,
    `- "chapter-slate": {"kind": "chapter-slate", "title": string (required, <=${isLong ? 26 : 18}x3 lines), "chapterNumber"?: number|string, "label"?: string, "subtitle"?: string, "compositeMode"?: "standalone"|"over-still"}`,
    `- "place-date-lower-third": {"kind": "place-date-lower-third", "place"?: string (1 line <=${isLong ? 34 : 26} chars), "date"?: string (1 line <=${isLong ? 38 : 30} chars), "position"?: "top"|"bottom"} — requires at least "place" or "date"; NO "compositeMode" field.`,
    `- "quote-highlight": {"kind": "quote-highlight", "quote": string (required, <=${quoteChars} chars/line x ${quoteLines} lines), "attribution"?: string, "highlightSpan"?: string (exact substring of quote), "compositeMode"?: "standalone"|"over-still"}`,
    `- "prompt-output": {"kind": "prompt-output", "title"?: string (<=${titleChars}x2), "labelA": string (required), "textA": string (required, <=${promptTextChars}x${promptTextLines}), "labelB": string (required), "textB": string (required, <=${promptTextChars}x${promptTextLines}), "compositeMode"?: "standalone"|"over-still"}`,
    `- "timeline": {"kind": "timeline", "title"?: string (<=${titleChars}x2), "items": [{"marker": string (1 line <=${timelineMarkerChars} chars), "label": string (<=${isLong ? 12 : 24} chars/line), "highlight"?: boolean}] (required, 2-6 items), "compositeMode"?: "standalone"|"over-still"}`,
    `- "map-route": {"kind": "map-route", "title"?: string (<=${titleChars}x2), "waypoints": [{"label": string (<=${isLong ? 28 : 20}x2), "lat": number (-90..90), "lon": number (-180..180), "highlight"?: boolean}] (required, 1-4 items), "connectRoute"?: boolean, "compositeMode"?: "standalone"|"over-still"}`,
    `- "stat-chart": {"kind": "stat-chart", "title"?: string (<=${titleChars}x2), "subtitle"?: string, "unit"?: string, "items": [{"label": string (<=${isLong ? 26 : 18}x2), "value": number (REQUIRED strictly > 0), "displayValue": string (required single line <=${displayValChars} chars), "highlight"?: boolean}] (required, 2-5 items), "compositeMode"?: "standalone"|"over-still"}`,
    `- "split-compare": {"kind": "split-compare", "title"?: string (<=${titleChars}x2), "left": {"badge": string (<=1 line), "heading": string (<=${isLong ? 24 : 22}x2), "body": string (<=${splitChars}x${splitLines}), "tone"?: "neutral"|"muted"|"accent"} (all 3 required), "right": same object shape (required), "compositeMode"?: "standalone"|"over-still"}`,
  ].join('\n');
}
