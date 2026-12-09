import { z } from 'zod';
import { NonTransientStageError } from '../run-pipeline/retry-with-backoff';

export const EDITORIAL_CARD_KINDS = [
  'chapter-slate',
  'place-date-lower-third',
  'quote-highlight',
  'prompt-output',
  'timeline',
  'map-route',
  'stat-chart',
  'split-compare',
] as const;
export type EditorialCardKind = (typeof EDITORIAL_CARD_KINDS)[number];

export const CARD_COMPOSITE_MODES = ['standalone', 'over-still'] as const;
export type CardCompositeMode = (typeof CARD_COMPOSITE_MODES)[number];

export const ChapterSlateCardSchema = z.object({
  kind: z.literal('chapter-slate'),
  chapterNumber: z.union([z.number().int().positive(), z.string().trim().min(1).max(24)]).optional(),
  label: z.string().trim().min(1).max(60).optional(),
  title: z.string().trim().min(1).max(160),
  subtitle: z.string().trim().min(1).max(220).optional(),
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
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
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
});

export const PromptOutputCardSchema = z.object({
  kind: z.literal('prompt-output'),
  title: z.string().trim().min(1).max(120).optional(),
  labelA: z.string().trim().min(1).max(60),
  textA: z.string().trim().min(1).max(320),
  labelB: z.string().trim().min(1).max(60),
  textB: z.string().trim().min(1).max(320),
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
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
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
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
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
});

export const StatChartItemSchema = z.object({
  label: z.string().trim().min(1).max(48),
  value: z.number().finite().positive(),
  displayValue: z.string().trim().min(1).max(24),
  highlight: z.boolean().optional(),
});

export const StatChartCardSchema = z.object({
  kind: z.literal('stat-chart'),
  title: z.string().trim().min(1).max(120).optional(),
  subtitle: z.string().trim().min(1).max(160).optional(),
  unit: z.string().trim().min(1).max(24).optional(),
  items: z.array(StatChartItemSchema).min(2).max(5),
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
});

export const SplitCompareSideSchema = z.object({
  badge: z.string().trim().min(1).max(32),
  heading: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(240),
  tone: z.enum(['neutral', 'muted', 'accent']).optional(),
});

export const SplitCompareCardSchema = z.object({
  kind: z.literal('split-compare'),
  title: z.string().trim().min(1).max(120).optional(),
  left: SplitCompareSideSchema,
  right: SplitCompareSideSchema,
  compositeMode: z.enum(CARD_COMPOSITE_MODES).optional(),
});

export const EditorialCardSpecSchema = z.discriminatedUnion('kind', [
  ChapterSlateCardSchema,
  PlaceDateLowerThirdCardSchema,
  QuoteHighlightCardSchema,
  PromptOutputCardSchema,
  TimelineCardSchema,
  MapRouteCardSchema,
  StatChartCardSchema,
  SplitCompareCardSchema,
]);

export type ChapterSlateCard = z.infer<typeof ChapterSlateCardSchema>;
export type PlaceDateLowerThirdCard = z.infer<typeof PlaceDateLowerThirdCardSchema>;
export type QuoteHighlightCard = z.infer<typeof QuoteHighlightCardSchema>;
export type PromptOutputCard = z.infer<typeof PromptOutputCardSchema>;
export type TimelineCard = z.infer<typeof TimelineCardSchema>;
export type MapWaypoint = z.infer<typeof MapWaypointSchema>;
export type MapRouteCard = z.infer<typeof MapRouteCardSchema>;
export type StatChartItem = z.infer<typeof StatChartItemSchema>;
export type StatChartCard = z.infer<typeof StatChartCardSchema>;
export type SplitCompareSide = z.infer<typeof SplitCompareSideSchema>;
export type SplitCompareCard = z.infer<typeof SplitCompareCardSchema>;
export type EditorialCardSpec = z.infer<typeof EditorialCardSpecSchema>;

export function resolveCardCompositeMode(
  card: EditorialCardSpec,
  override?: CardCompositeMode,
): CardCompositeMode {
  if (card.kind === 'place-date-lower-third') return 'over-still';
  return override ?? card.compositeMode ?? 'standalone';
}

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

export function resolveCardPalette(override?: Partial<EditorialCardPalette> | null): EditorialCardPalette {
  if (!override) return DEFAULT_CARD_PALETTE;
  return {
    bg: override.bg ?? DEFAULT_CARD_PALETTE.bg,
    surface: override.surface ?? DEFAULT_CARD_PALETTE.surface,
    text: override.text ?? DEFAULT_CARD_PALETTE.text,
    muted: override.muted ?? DEFAULT_CARD_PALETTE.muted,
    accent: override.accent ?? DEFAULT_CARD_PALETTE.accent,
    border: override.border ?? DEFAULT_CARD_PALETTE.border,
  };
}

export type CardBox = { x: number; y: number; width: number; height: number };

export type MotionCardLayers = {
  backdropPath?: string;
  chromePath: string;
  /** Optional accent bar / rule / divider wiped independently via FFmpeg vector wipe. */
  accentPath?: string;
  /** Optional kinetic callout badge popped on highlight stage (e.g. peak highlighted metric). */
  calloutPath?: string;
  stagePaths: string[];
  width: number;
  height: number;
  mainBox: CardBox;
  compositeMode: CardCompositeMode;
  /** Card kind & format used to drive vector wipe transitions & responsive slide geometry. */
  cardKind?: EditorialCardKind;
  format?: CardFormat;
  /** `#RRGGBB` resolved background hex for solid standalone backdrop in FFmpeg. */
  paletteBg?: string;
};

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
