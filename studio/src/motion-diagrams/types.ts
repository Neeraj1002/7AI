import { z } from 'zod';
import type { EditorialCardPalette } from '../editorial-cards/types';

export const MOTION_DIAGRAM_WORKSPACE = {
  width: 1000,
  height: 562,
} as const;

export const MOTION_DIAGRAM_KINDS = [
  'chamber-and-barrier',
  'system-flow',
  'dynamic-chart',
  'corridor-motion',
  'sequenced-matrix',
] as const;
export type MotionDiagramKind = (typeof MOTION_DIAGRAM_KINDS)[number];

export const MOTION_DIAGRAM_TONES = ['light', 'dark'] as const;
export type MotionDiagramTone = (typeof MOTION_DIAGRAM_TONES)[number];

export const MOTION_DIAGRAM_SEMANTIC_TONES = [
  'substrate',
  'fluid',
  'structure',
  'ambient',
  'accent',
  'danger',
  'neutral',
] as const;
export type MotionDiagramSemanticTone = (typeof MOTION_DIAGRAM_SEMANTIC_TONES)[number];

export const MotionDiagramPhaseSchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(48),
  atFraction: z.number().finite().min(0).max(1),
  triggerPhrase: z.string().trim().min(1).max(80).optional(),
});
export type MotionDiagramPhase = z.infer<typeof MotionDiagramPhaseSchema>;

const PointXYSchema = z.tuple([
  z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
]);

export const MotionDiagramCameraBoxSchema = z.object({
  x: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  y: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  w: z.number().finite().min(260).max(MOTION_DIAGRAM_WORKSPACE.width),
  h: z.number().finite().min(146).max(MOTION_DIAGRAM_WORKSPACE.height),
});
export type MotionDiagramCameraBox = z.infer<typeof MotionDiagramCameraBoxSchema>;

export const MotionDiagramCameraFocusSchema = z.object({
  fromBox: MotionDiagramCameraBoxSchema,
  toBox: MotionDiagramCameraBoxSchema,
  startAt: z.number().finite().min(0).max(1).optional(),
  endAt: z.number().finite().min(0).max(1).optional(),
});
export type MotionDiagramCameraFocus = z.infer<typeof MotionDiagramCameraFocusSchema>;

export const DetailLoupeSpecSchema = z.object({
  anchorX: z.number().finite().min(0.05).max(0.95),
  anchorY: z.number().finite().min(0.05).max(0.95),
  cxPct: z.number().finite().min(0.16).max(0.84),
  cyPct: z.number().finite().min(0.18).max(0.78),
  radiusPx: z.number().finite().min(110).max(210).optional(),
  zoomFactor: z.number().finite().min(1.8).max(4.0).optional(),
  label: z.string().trim().min(1).max(32).optional(),
  revealAt: z.number().finite().min(0.10).max(0.70).optional(),
  accentTone: z.enum(['accent', 'danger', 'fluid']).optional(),
});
export type DetailLoupeSpec = z.infer<typeof DetailLoupeSpecSchema>;

const BaseDiagramFields = {
  title: z.string().trim().min(1).max(64).optional(),
  subtitle: z.string().trim().min(1).max(96).optional(),
  tone: z.enum(MOTION_DIAGRAM_TONES).optional(),
  phases: z.array(MotionDiagramPhaseSchema).max(5).optional(),
  cameraFocus: MotionDiagramCameraFocusSchema.optional(),
};

// ---------------------------------------------------------------------------
// 1. chamber-and-barrier
// ---------------------------------------------------------------------------

export const ChamberZoneSchema = z
  .object({
    id: z.string().trim().min(1).max(32),
    label: z.string().trim().min(1).max(40).optional(),
    rect: z
      .object({
        x: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
        y: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
        w: z.number().finite().positive().max(MOTION_DIAGRAM_WORKSPACE.width),
        h: z.number().finite().positive().max(MOTION_DIAGRAM_WORKSPACE.height),
      })
      .optional(),
    polygon: z.array(PointXYSchema).min(3).max(12).optional(),
    shape: z.enum(['rect', 'polygon', 'iso-block']).optional(),
    highlightSweep: z.boolean().optional(),
    stampBadge: z.string().trim().min(1).max(28).optional(),
    tone: z.enum(MOTION_DIAGRAM_SEMANTIC_TONES),
  })
  .refine((v) => Boolean(v.rect || v.polygon), {
    message: 'chamber-and-barrier zone requires either rect or polygon',
  });
export type ChamberZone = z.infer<typeof ChamberZoneSchema>;

export const ChamberLevelSchema = z.object({
  id: z.string().trim().min(1).max(32),
  x: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  width: z.number().finite().positive().max(MOTION_DIAGRAM_WORKSPACE.width),
  yBase: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  fillFromFraction: z.number().finite().min(0).max(1),
  fillToFraction: z.number().finite().min(0).max(1),
  maxHeight: z.number().finite().positive().max(MOTION_DIAGRAM_WORKSPACE.height),
  startAt: z.number().finite().min(0).max(1).optional(),
  endAt: z.number().finite().min(0).max(1).optional(),
  wave: z.boolean().optional(),
  threshold: z
    .object({
      yFraction: z.number().finite().min(0).max(1),
      label: z.string().trim().min(1).max(32),
      tone: z.enum(['accent', 'danger']).optional(),
    })
    .optional(),
  tone: z.enum(MOTION_DIAGRAM_SEMANTIC_TONES),
});
export type ChamberLevel = z.infer<typeof ChamberLevelSchema>;

export const ChamberBarrierSchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(36).optional(),
  x: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  y: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  width: z.number().finite().positive().max(MOTION_DIAGRAM_WORKSPACE.width),
  height: z.number().finite().positive().max(MOTION_DIAGRAM_WORKSPACE.height),
  motion: z.enum(['fixed', 'slide-y', 'slide-x', 'rotate']),
  fromValue: z.number().finite().min(0).max(1),
  toValue: z.number().finite().min(0).max(1),
  startAt: z.number().finite().min(0).max(1),
  endAt: z.number().finite().min(0).max(1),
  slattedCount: z.number().int().min(1).max(12).optional(),
  maxDegrees: z.number().finite().min(1).max(90).optional(),
  tone: z.enum(MOTION_DIAGRAM_SEMANTIC_TONES),
});
export type ChamberBarrier = z.infer<typeof ChamberBarrierSchema>;

export const ChamberFlowSchema = z.object({
  id: z.string().trim().min(1).max(32).optional(),
  points: z.array(PointXYSchema).min(2).max(8),
  particleStyle: z.enum(['droplet', 'pulse', 'arrow', 'packet']),
  direction: z.enum(['forward', 'reverse', 'bidirectional']),
  activeFrom: z.number().finite().min(0).max(1),
  activeTo: z.number().finite().min(0).max(1),
  sketchReveal: z.boolean().optional(),
  tone: z.enum(MOTION_DIAGRAM_SEMANTIC_TONES),
});
export type ChamberFlow = z.infer<typeof ChamberFlowSchema>;

export const ChamberRotorSchema = z.object({
  id: z.string().trim().min(1).max(32).optional(),
  cx: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  cy: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  radius: z.number().finite().positive().max(240),
  bladeCount: z.number().int().min(2).max(8),
  activeFrom: z.number().finite().min(0).max(1),
  activeTo: z.number().finite().min(0).max(1),
  label: z.string().trim().min(1).max(32).optional(),
});
export type ChamberRotor = z.infer<typeof ChamberRotorSchema>;

export const ChamberCalloutSchema = z.object({
  text: z.string().trim().min(1).max(36),
  x: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  y: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  targetX: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width).optional(),
  targetY: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height).optional(),
  highlightBand: z.boolean().optional(),
  stampAt: z.number().finite().min(0).max(1).optional(),
  tone: z.enum(MOTION_DIAGRAM_SEMANTIC_TONES).optional(),
});
export type ChamberCallout = z.infer<typeof ChamberCalloutSchema>;

export const ChamberDimensionSchema = z.object({
  id: z.string().trim().min(1).max(32).optional(),
  x1: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  y1: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  x2: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.width),
  y2: z.number().finite().min(0).max(MOTION_DIAGRAM_WORKSPACE.height),
  label: z.string().trim().min(1).max(24),
  offsetPx: z.number().finite().min(-45).max(45).optional(),
  revealAt: z.number().finite().min(0).max(1).optional(),
  tone: z.enum(['accent', 'danger', 'neutral']).optional(),
});
export type ChamberDimension = z.infer<typeof ChamberDimensionSchema>;

export const ChamberAndBarrierDiagramSchema = z.object({
  kind: z.literal('chamber-and-barrier'),
  ...BaseDiagramFields,
  zones: z.array(ChamberZoneSchema).min(1).max(6),
  levels: z.array(ChamberLevelSchema).max(4).optional(),
  barriers: z.array(ChamberBarrierSchema).max(4).optional(),
  flows: z.array(ChamberFlowSchema).max(4).optional(),
  rotors: z.array(ChamberRotorSchema).max(2).optional(),
  callouts: z.array(ChamberCalloutSchema).max(6).optional(),
  dimensions: z.array(ChamberDimensionSchema).max(3).optional(),
});
export type ChamberAndBarrierDiagram = z.infer<typeof ChamberAndBarrierDiagramSchema>;

// ---------------------------------------------------------------------------
// 2. system-flow
// ---------------------------------------------------------------------------

export const SystemFlowNodeSchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(36),
  sublabel: z.string().trim().min(1).max(44).optional(),
  shape: z.enum(['rect', 'tank', 'hub', 'cloud', 'endpoint', 'iso-block']),
  slotIndex: z.number().int().min(0).max(7).optional(),
  position: PointXYSchema.optional(),
  stateFrom: z.enum(['normal', 'active', 'strained', 'blocked']).optional(),
  stateTo: z.enum(['normal', 'active', 'strained', 'blocked']).optional(),
  switchAt: z.number().finite().min(0).max(1).optional(),
});
export type SystemFlowNode = z.infer<typeof SystemFlowNodeSchema>;

export const SystemFlowEdgeSchema = z.object({
  from: z.string().trim().min(1).max(32),
  to: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(28).optional(),
  curved: z.boolean().optional(),
  bidirectional: z.boolean().optional(),
  flowActiveFrom: z.number().finite().min(0).max(1),
  flowActiveTo: z.number().finite().min(0).max(1),
  congestedAt: z.number().finite().min(0).max(1).optional(),
  tone: z.enum(['accent', 'fluid', 'danger', 'neutral']).optional(),
});
export type SystemFlowEdge = z.infer<typeof SystemFlowEdgeSchema>;

export const SystemFlowDiagramBaseSchema = z.object({
  kind: z.literal('system-flow'),
  ...BaseDiagramFields,
  layout: z.enum(['horizontal', 'vertical', 'cycle', 'hub']),
  nodes: z.array(SystemFlowNodeSchema).min(2).max(8),
  edges: z.array(SystemFlowEdgeSchema).min(1).max(10),
});
export type SystemFlowDiagram = z.infer<typeof SystemFlowDiagramBaseSchema>;

// ---------------------------------------------------------------------------
// 3. dynamic-chart
// ---------------------------------------------------------------------------

export const DynamicChartSegmentSchema = z.object({
  label: z.string().trim().min(1).max(28),
  fromValue: z.number().finite().nonnegative(),
  toValue: z.number().finite().nonnegative(),
  tone: z.enum(MOTION_DIAGRAM_SEMANTIC_TONES),
  revealAt: z.number().finite().min(0).max(1),
});
export type DynamicChartSegment = z.infer<typeof DynamicChartSegmentSchema>;

export const DynamicChartColumnSchema = z.object({
  label: z.string().trim().min(1).max(32),
  segments: z.array(DynamicChartSegmentSchema).min(1).max(4),
});
export type DynamicChartColumn = z.infer<typeof DynamicChartColumnSchema>;

export const DynamicChartSeriesSchema = z.object({
  label: z.string().trim().min(1).max(32),
  tone: z.enum(['accent', 'fluid', 'danger', 'neutral']),
  points: z
    .array(
      z.object({
        xLabel: z.string().trim().min(1).max(18),
        yValue: z.number().finite(),
      }),
    )
    .min(3)
    .max(10),
});
export type DynamicChartSeries = z.infer<typeof DynamicChartSeriesSchema>;

export const DynamicChartCounterSchema = z.object({
  label: z.string().trim().min(1).max(36),
  sublabel: z.string().trim().min(1).max(48).optional(),
  fromValue: z.number().finite(),
  toValue: z.number().finite(),
  prefix: z.string().trim().max(8).optional(),
  suffix: z.string().trim().max(12).optional(),
  gaugeMax: z.number().finite().positive().optional(),
  visual: z.enum(['ring', 'basin', 'bar']),
  tone: z.enum(['accent', 'fluid', 'danger', 'neutral']),
});
export type DynamicChartCounter = z.infer<typeof DynamicChartCounterSchema>;

export const DynamicChartDiagramBaseSchema = z.object({
  kind: z.literal('dynamic-chart'),
  ...BaseDiagramFields,
  mode: z.enum(['stacked-threshold', 'animated-curve', 'counter-gauge']),
  threshold: z
    .object({
      value: z.number().finite(),
      label: z.string().trim().min(1).max(36),
      tone: z.enum(['accent', 'danger']).optional(),
    })
    .optional(),
  columns: z.array(DynamicChartColumnSchema).min(1).max(4).optional(),
  xAxisLabel: z.string().trim().min(1).max(36).optional(),
  yAxisLabel: z.string().trim().min(1).max(36).optional(),
  series: z.array(DynamicChartSeriesSchema).min(1).max(3).optional(),
  counters: z.array(DynamicChartCounterSchema).min(1).max(3).optional(),
});
export type DynamicChartDiagram = z.infer<typeof DynamicChartDiagramBaseSchema>;

// ---------------------------------------------------------------------------
// 4. corridor-motion
// ---------------------------------------------------------------------------

export const CorridorLaneSchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(36).optional(),
  orientation: z.enum(['horizontal', 'vertical']),
  centerFraction: z.number().finite().min(0.15).max(0.85),
  widthFraction: z.number().finite().min(0.12).max(0.6),
  startEdgeLabel: z.string().trim().min(1).max(28).optional(),
  endEdgeLabel: z.string().trim().min(1).max(28).optional(),
});
export type CorridorLane = z.infer<typeof CorridorLaneSchema>;

export const CorridorBodySchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(28).optional(),
  laneId: z.string().trim().min(1).max(32),
  glyph: z.enum(['vessel', 'vehicle', 'packet', 'orb']),
  direction: z.enum(['forward', 'reverse']),
  startProgress: z.number().finite().min(0).max(1),
  endProgress: z.number().finite().min(0).max(1),
  stopsAtBlocker: z.boolean().optional(),
  tone: z.enum(['accent', 'fluid', 'danger', 'neutral', 'structure']),
});
export type CorridorBody = z.infer<typeof CorridorBodySchema>;

export const CorridorBlockerSchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(32).optional(),
  kind: z.enum(['swing-arm-pair', 'sliding-gate', 'lock-chamber', 'valve']),
  laneId: z.string().trim().min(1).max(32).optional(),
  positionProgress: z.number().finite().min(0.1).max(0.9),
  keyframes: z
    .array(
      z.object({
        at: z.number().finite().min(0).max(1),
        closed: z.number().finite().min(0).max(1),
        stateLabel: z.string().trim().min(1).max(24).optional(),
      }),
    )
    .min(1)
    .max(5),
});
export type CorridorBlocker = z.infer<typeof CorridorBlockerSchema>;

export const CorridorStepSchema = z.object({
  marker: z.string().trim().min(1).max(16),
  label: z.string().trim().min(1).max(48),
  activeFrom: z.number().finite().min(0).max(1),
  activeTo: z.number().finite().min(0).max(1),
});
export type CorridorStep = z.infer<typeof CorridorStepSchema>;

export const CorridorMotionDiagramBaseSchema = z.object({
  kind: z.literal('corridor-motion'),
  ...BaseDiagramFields,
  lanes: z.array(CorridorLaneSchema).min(1).max(3),
  bodies: z.array(CorridorBodySchema).min(1).max(8),
  blockers: z.array(CorridorBlockerSchema).max(4).optional(),
  steps: z.array(CorridorStepSchema).max(4).optional(),
});
export type CorridorMotionDiagram = z.infer<typeof CorridorMotionDiagramBaseSchema>;

// ---------------------------------------------------------------------------
// 5. sequenced-matrix
// ---------------------------------------------------------------------------

export const SequencedMatrixColumnSchema = z.object({
  id: z.string().trim().min(1).max(32),
  label: z.string().trim().min(1).max(28),
  badge: z.string().trim().min(1).max(20).optional(),
  tone: z.enum(['accent', 'fluid', 'danger', 'neutral']).optional(),
});
export type SequencedMatrixColumn = z.infer<typeof SequencedMatrixColumnSchema>;

export const SequencedMatrixCellSchema = z.object({
  status: z.enum(['pass', 'fail', 'neutral', 'warn']).optional(),
  text: z.string().trim().min(1).max(56).optional(),
});
export type SequencedMatrixCell = z.infer<typeof SequencedMatrixCellSchema>;

export const SequencedMatrixRowSchema = z.object({
  label: z.string().trim().min(1).max(40),
  cells: z.array(SequencedMatrixCellSchema).min(1).max(3),
  revealAt: z.number().finite().min(0).max(1),
  highlight: z.boolean().optional(),
});
export type SequencedMatrixRow = z.infer<typeof SequencedMatrixRowSchema>;

export const SequencedMatrixDiagramBaseSchema = z.object({
  kind: z.literal('sequenced-matrix'),
  ...BaseDiagramFields,
  variant: z.enum(['tradeoff-rows', 'comparison-table', 'phased-checklist']),
  columns: z.array(SequencedMatrixColumnSchema).min(1).max(3),
  rows: z.array(SequencedMatrixRowSchema).min(2).max(6),
});
export type SequencedMatrixDiagram = z.infer<typeof SequencedMatrixDiagramBaseSchema>;

// ---------------------------------------------------------------------------
// Discriminated union + mode/reference refinements
// ---------------------------------------------------------------------------

const MotionDiagramUnionSchema = z.discriminatedUnion('kind', [
  ChamberAndBarrierDiagramSchema,
  SystemFlowDiagramBaseSchema,
  DynamicChartDiagramBaseSchema,
  CorridorMotionDiagramBaseSchema,
  SequencedMatrixDiagramBaseSchema,
]);

export const MotionDiagramSpecSchema = MotionDiagramUnionSchema.superRefine((diagram, ctx) => {
  if (diagram.kind === 'system-flow') {
    const nodeIds = new Set(diagram.nodes.map((n) => n.id));
    diagram.edges.forEach((edge, idx) => {
      if (!nodeIds.has(edge.from)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['edges', idx, 'from'],
          message: `system-flow edge references unknown source node "${edge.from}"`,
        });
      }
      if (!nodeIds.has(edge.to)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['edges', idx, 'to'],
          message: `system-flow edge references unknown target node "${edge.to}"`,
        });
      }
    });
  } else if (diagram.kind === 'dynamic-chart') {
    if (diagram.mode === 'stacked-threshold' && (!diagram.columns || diagram.columns.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['columns'],
        message: 'dynamic-chart mode "stacked-threshold" requires 1-4 columns',
      });
    }
    if (diagram.mode === 'animated-curve' && (!diagram.series || diagram.series.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['series'],
        message: 'dynamic-chart mode "animated-curve" requires 1-3 series',
      });
    }
    if (diagram.mode === 'counter-gauge' && (!diagram.counters || diagram.counters.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['counters'],
        message: 'dynamic-chart mode "counter-gauge" requires 1-3 counters',
      });
    }
  } else if (diagram.kind === 'corridor-motion') {
    const laneIds = new Set(diagram.lanes.map((l) => l.id));
    diagram.bodies.forEach((body, idx) => {
      if (!laneIds.has(body.laneId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bodies', idx, 'laneId'],
          message: `corridor-motion body references unknown laneId "${body.laneId}"`,
        });
      }
    });
    diagram.blockers?.forEach((blocker, idx) => {
      if (blocker.laneId && !laneIds.has(blocker.laneId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['blockers', idx, 'laneId'],
          message: `corridor-motion blocker references unknown laneId "${blocker.laneId}"`,
        });
      }
    });
  } else if (diagram.kind === 'sequenced-matrix') {
    const expectedCols = diagram.columns.length;
    diagram.rows.forEach((row, idx) => {
      if (row.cells.length !== expectedCols) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rows', idx, 'cells'],
          message: `sequenced-matrix row ${idx} has ${row.cells.length} cells, expected ${expectedCols}`,
        });
      }
    });
  }
});

export type MotionDiagramSpec = z.infer<typeof MotionDiagramSpecSchema>;

export const MOTION_DIAGRAM_DARK_PALETTE: EditorialCardPalette = {
  bg: '#111827',
  surface: '#1E293B',
  text: '#E2E8F0',
  muted: '#94A3B8',
  accent: '#38BDF8',
  border: '#334155',
};

export type ResolvedMotionDiagramTheme = {
  tone: MotionDiagramTone;
  palette: EditorialCardPalette;
  semantic: Record<MotionDiagramSemanticTone, string>;
};

export function resolveMotionDiagramTheme(
  tone: MotionDiagramTone | undefined,
  lightPalette?: EditorialCardPalette,
): ResolvedMotionDiagramTheme {
  const resolvedTone: MotionDiagramTone = tone === 'dark' ? 'dark' : 'light';
  const baseLight: EditorialCardPalette = lightPalette ?? {
    bg: '#F6F2E9',
    surface: '#ECE5D6',
    text: '#1E293B',
    muted: '#475569',
    accent: '#1D4ED8',
    border: '#C7BFA9',
  };
  const palette = resolvedTone === 'dark' ? MOTION_DIAGRAM_DARK_PALETTE : baseLight;

  const semantic: Record<MotionDiagramSemanticTone, string> =
    resolvedTone === 'dark'
      ? {
          substrate: '#475569',
          fluid: '#0EA5E9',
          structure: '#CBD5E1',
          ambient: '#334155',
          accent: palette.accent,
          danger: '#F87171',
          neutral: '#94A3B8',
        }
      : {
          substrate: '#B8A992',
          fluid: '#0284C7',
          structure: '#334155',
          ambient: '#E5DEC9',
          accent: palette.accent,
          danger: '#DC2626',
          neutral: '#64748B',
        };

  return {
    tone: resolvedTone,
    palette,
    semantic,
  };
}
