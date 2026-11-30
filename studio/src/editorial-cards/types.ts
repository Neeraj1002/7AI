import { z } from 'zod';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';

export const EDITORIAL_CARD_KINDS = [
  'chapter-slate',
  'place-date-lower-third',
  'quote-highlight',
  'prompt-output',
  'timeline',
  'map-route',
] as const;
export type EditorialCardKind = (typeof EDITORIAL_CARD_KINDS)[number];

export const ChapterSlateCardSchema = z.object({
  kind: z.literal('chapter-slate'),
  chapterNumber: z.union([z.number().int().positive(), z.string().trim().min(1).max(24)]).optional(),
  label: z.string().trim().min(1).max(60).optional(),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().min(1).max(220).optional(),
});

export const PlaceDateLowerThirdCardSchema = z
  .object({
    kind: z.literal('place-date-lower-third'),
    place: z.string().trim().min(1).max(100).optional(),
    date: z.string().trim().min(1).max(80).optional(),
    position: z.enum(['top', 'bottom']).optional(),
  })
  .refine((v) => Boolean(v.place || v.date), {
    message: 'place-date-lower-third requires at least place or date',
  });

export const QuoteHighlightCardSchema = z.object({
  kind: z.literal('quote-highlight'),
  quote: z.string().trim().min(1).max(420),
  attribution: z.string().trim().min(1).max(120).optional(),
  highlightSpan: z.string().trim().min(1).max(160).optional(),
});

export const PromptOutputCardSchema = z.object({
  kind: z.literal('prompt-output'),
  title: z.string().trim().min(1).max(120).optional(),
  labelA: z.string().trim().min(1).max(60),
  textA: z.string().trim().min(1).max(320),
  labelB: z.string().trim().min(1).max(60),
  textB: z.string().trim().min(1).max(320),
});

export const TimelineItemSchema = z.object({
  marker: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(110),
  highlight: z.boolean().optional(),
});

export const TimelineCardSchema = z.object({
  kind: z.literal('timeline'),
  title: z.string().trim().min(1).max(120).optional(),
  items: z.array(TimelineItemSchema).min(2).max(6),
});

export const MapWaypointSchema = z.object({
  label: z.string().trim().min(1).max(60),
  lat: z.number().finite().min(-90).max(90),
  lon: z.number().finite().min(-180).max(180),
  highlight: z.boolean().optional(),
});

export const MapRouteCardSchema = z.object({
  kind: z.literal('map-route'),
  title: z.string().trim().min(1).max(120).optional(),
  waypoints: z.array(MapWaypointSchema).min(1).max(4),
  connectRoute: z.boolean().optional(),
});

export const EditorialCardSpecSchema = z.discriminatedUnion('kind', [
  ChapterSlateCardSchema,
  PlaceDateLowerThirdCardSchema,
  QuoteHighlightCardSchema,
  PromptOutputCardSchema,
  TimelineCardSchema,
  MapRouteCardSchema,
]);

export type ChapterSlateCard = z.infer<typeof ChapterSlateCardSchema>;
export type PlaceDateLowerThirdCard = z.infer<typeof PlaceDateLowerThirdCardSchema>;
export type QuoteHighlightCard = z.infer<typeof QuoteHighlightCardSchema>;
export type PromptOutputCard = z.infer<typeof PromptOutputCardSchema>;
export type TimelineCard = z.infer<typeof TimelineCardSchema>;
export type MapWaypoint = z.infer<typeof MapWaypointSchema>;
export type MapRouteCard = z.infer<typeof MapRouteCardSchema>;
export type EditorialCardSpec = z.infer<typeof EditorialCardSpecSchema>;

export type CardFormat = 'long' | 'short';

export type EditorialCardPalette = {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
};

export const DEFAULT_CARD_PALETTE: EditorialCardPalette = {
  bg: '#0E1117',
  surface: '#171C26',
  text: '#F5F7FA',
  muted: '#A3B1C6',
  accent: '#E8B04B',
  border: '#2B3445',
};

export type CardBox = { x: number; y: number; width: number; height: number };

export type CardLayoutPlan = {
  ok: true;
  width: number;
  height: number;
  format: CardFormat;
  transparent: boolean;
  wordCount: number;
  minReadableSec: number;
  minFontPx: number;
  phone360Px: number;
  boundingBoxes: CardBox[];
};

export type CardLayoutValidationErrorResult = {
  ok: false;
  reason: string;
  wordCount: number;
  minReadableSec: number;
};

export type CardLayoutValidationResult = CardLayoutPlan | CardLayoutValidationErrorResult;

export class LayoutValidationError extends NonTransientStageError {
  readonly cardKind: EditorialCardKind;
  readonly reason: string;
  constructor(cardKind: EditorialCardKind, reason: string, context?: Record<string, unknown>) {
    super(`Editorial card (${cardKind}) layout invalid: ${reason}`, undefined, {
      recoveryKind: 'card_layout_invalid',
      cardKind,
      reason,
      ...context,
    });
    this.name = 'LayoutValidationError';
    this.cardKind = cardKind;
    this.reason = reason;
  }
}
