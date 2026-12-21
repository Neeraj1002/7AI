import type { DetailLoupeSpec, MotionDiagramSpec } from '../types';

export type DomainFixtureEntry = {
  id: string;
  domain: 'civil-hydraulics' | 'finance-liquidity' | 'compute-power' | 'biology-circulation';
  diagram: MotionDiagramSpec;
  expectedDurationSec: number;
};

export const DETAIL_LOUPE_STRESS_FIXTURE: DetailLoupeSpec = {
  anchorX: 0.34,
  anchorY: 0.56,
  cxPct: 0.72,
  cyPct: 0.38,
  radiusPx: 155,
  zoomFactor: 2.6,
  label: 'Joint tolerance 1.2 mm',
  revealAt: 0.22,
  accentTone: 'accent',
};

/**
 * Domain-agnostic stress-test fixtures spanning 4 unrelated verticals and all 5 primitives.
 * Zero channel brand names; verified by `motion-diagrams.test.ts` and `motion-diagrams-render.test.tsx`.
 */
export const FOUR_DOMAIN_STRESS_FIXTURES: readonly DomainFixtureEntry[] = [
  // -------------------------------------------------------------------------
  // Domain 1 — Civil Hydraulics / Containment
  // -------------------------------------------------------------------------
  {
    id: 'hydraulics-basin-drainage',
    domain: 'civil-hydraulics',
    expectedDurationSec: 6.5,
    diagram: {
      kind: 'chamber-and-barrier',
      title: 'Basin vs Exterior Head',
      tone: 'light',
      cameraFocus: {
        fromBox: { x: 0, y: 0, w: 1000, h: 562 },
        toBox: { x: 440, y: 80, w: 540, h: 310 },
        startAt: 0.25,
        endAt: 0.85,
      },
      phases: [
        { id: 'p1', label: 'Seepage', atFraction: 0.1, triggerPhrase: 'seepage' },
        { id: 'p2', label: 'Rotor lift', atFraction: 0.45, triggerPhrase: 'lifts' },
        { id: 'p3', label: 'Outflow', atFraction: 0.8, triggerPhrase: 'clears' },
      ],
      zones: [
        {
          id: 'bedrock',
          label: 'Substrate',
          rect: { x: 20, y: 420, w: 960, h: 120 },
          tone: 'substrate',
        },
        {
          id: 'inner-basin',
          label: 'Inner Basin',
          rect: { x: 40, y: 310, w: 460, h: 110 },
          tone: 'ambient',
        },
        {
          id: 'wall',
          rect: { x: 500, y: 150, w: 70, h: 270 },
          tone: 'structure',
        },
      ],
      levels: [
        {
          id: 'exterior-head',
          x: 575,
          width: 390,
          yBase: 420,
          fillFromFraction: 0.7,
          fillToFraction: 0.82,
          maxHeight: 280,
          startAt: 0.1,
          endAt: 0.9,
          wave: true,
          threshold: { yFraction: 0.88, label: 'Crest', tone: 'danger' },
          tone: 'fluid',
        },
      ],
      barriers: [
        {
          id: 'retaining-wall',
          x: 500,
          y: 150,
          width: 70,
          height: 270,
          motion: 'fixed',
          fromValue: 0,
          toValue: 0,
          startAt: 0,
          endAt: 1,
          tone: 'structure',
        },
      ],
      rotors: [
        {
          id: 'lift-wheel',
          cx: 455,
          cy: 265,
          radius: 44,
          bladeCount: 6,
          activeFrom: 0.2,
          activeTo: 0.95,
          label: 'Rotor',
        },
      ],
      flows: [
        {
          id: 'lift-stream',
          points: [
            [180, 360],
            [390, 340],
            [475, 220],
            [620, 175],
            [740, 210],
          ],
          particleStyle: 'droplet',
          direction: 'forward',
          activeFrom: 0.15,
          activeTo: 0.95,
          sketchReveal: true,
          tone: 'fluid',
        },
      ],
      callouts: [
        { text: 'Lower grade', x: 220, y: 245, targetX: 220, targetY: 315, highlightBand: true, stampAt: 0.4, tone: 'neutral' },
      ],
    },
  },
  {
    id: 'hydraulics-stacked-surge',
    domain: 'civil-hydraulics',
    expectedDurationSec: 5.5,
    diagram: {
      kind: 'dynamic-chart',
      title: 'Combined Surge Exceedance',
      tone: 'dark',
      mode: 'stacked-threshold',
      threshold: { value: 4.5, label: 'Crest 4.5 m', tone: 'danger' },
      columns: [
        {
          label: 'Normal Cycle',
          segments: [
            { label: 'Base Tide', fromValue: 0, toValue: 1.8, tone: 'fluid', revealAt: 0.1 },
            { label: 'Wind Setup', fromValue: 0, toValue: 0.8, tone: 'accent', revealAt: 0.35 },
          ],
        },
        {
          label: 'Peak Surge',
          segments: [
            { label: 'Base Tide', fromValue: 0, toValue: 2.1, tone: 'fluid', revealAt: 0.2 },
            { label: 'Storm Surge', fromValue: 0, toValue: 3.1, tone: 'danger', revealAt: 0.55 },
          ],
        },
      ],
    },
  },
  {
    id: 'hydraulics-corridor-barrier',
    domain: 'civil-hydraulics',
    expectedDurationSec: 6.5,
    diagram: {
      kind: 'corridor-motion',
      title: 'Channel Gate Closure',
      tone: 'light',
      lanes: [
        {
          id: 'main-channel',
          label: 'Main Channel',
          orientation: 'horizontal',
          centerFraction: 0.42,
          widthFraction: 0.3,
          startEdgeLabel: 'Inland',
          endEdgeLabel: 'Basin',
        },
      ],
      bodies: [
        {
          id: 'cargo-1',
          label: 'Vessel',
          laneId: 'main-channel',
          glyph: 'vessel',
          direction: 'forward',
          startProgress: 0.12,
          endProgress: 0.42,
          stopsAtBlocker: true,
          tone: 'structure',
        },
      ],
      blockers: [
        {
          id: 'arm-gate',
          label: 'Swing Arms',
          kind: 'swing-arm-pair',
          laneId: 'main-channel',
          positionProgress: 0.56,
          keyframes: [
            { at: 0.1, closed: 0.0, stateLabel: 'Open' },
            { at: 0.55, closed: 1.0, stateLabel: 'Closed' },
            { at: 0.9, closed: 1.0, stateLabel: 'Sealed' },
          ],
        },
      ],
      steps: [
        { marker: '01', label: 'Alert', activeFrom: 0, activeTo: 0.25 },
        { marker: '02', label: 'Swing', activeFrom: 0.25, activeTo: 0.55 },
        { marker: '03', label: 'Lock', activeFrom: 0.55, activeTo: 0.8 },
        { marker: '04', label: 'Hold', activeFrom: 0.8, activeTo: 1.0 },
      ],
    },
  },

  // -------------------------------------------------------------------------
  // Domain 2 — Finance / Liquidity & Compound Risk
  // -------------------------------------------------------------------------
  {
    id: 'finance-reserve-drain',
    domain: 'finance-liquidity',
    expectedDurationSec: 5.5,
    diagram: {
      kind: 'chamber-and-barrier',
      title: 'Liquidity Buffer Drawdown',
      tone: 'dark',
      zones: [
        {
          id: 'vault-shell',
          label: 'Reserve Pool',
          rect: { x: 80, y: 120, w: 380, h: 340 },
          tone: 'ambient',
        },
        {
          id: 'collar',
          rect: { x: 460, y: 240, w: 50, h: 160 },
          tone: 'structure',
        },
      ],
      levels: [
        {
          id: 'cash-buffer',
          x: 95,
          width: 350,
          yBase: 450,
          fillFromFraction: 0.86,
          fillToFraction: 0.24,
          maxHeight: 310,
          startAt: 0.15,
          endAt: 0.9,
          threshold: { yFraction: 0.35, label: 'Minimum Ratio', tone: 'danger' },
          tone: 'fluid',
        },
      ],
      flows: [
        {
          id: 'outflow',
          points: [
            [445, 315],
            [620, 315],
            [860, 315],
          ],
          particleStyle: 'packet',
          direction: 'forward',
          activeFrom: 0.1,
          activeTo: 0.95,
          tone: 'danger',
        },
      ],
      callouts: [{ text: 'Rapid redemptions', x: 730, y: 220, targetX: 700, targetY: 310, tone: 'danger' }],
    },
  },
  {
    id: 'finance-compound-curve',
    domain: 'finance-liquidity',
    expectedDurationSec: 5.5,
    diagram: {
      kind: 'dynamic-chart',
      title: 'Debt Service vs Operating Income',
      tone: 'light',
      mode: 'animated-curve',
      xAxisLabel: 'Quarter',
      yAxisLabel: 'Index',
      threshold: { value: 60, label: 'Coverage Cap', tone: 'danger' },
      series: [
        {
          label: 'Compound Burden',
          tone: 'danger',
          points: [
            { xLabel: 'Q1', yValue: 22 },
            { xLabel: 'Q2', yValue: 38 },
            { xLabel: 'Q3', yValue: 64 },
            { xLabel: 'Q4', yValue: 96 },
          ],
        },
        {
          label: 'Base Revenue',
          tone: 'fluid',
          points: [
            { xLabel: 'Q1', yValue: 50 },
            { xLabel: 'Q2', yValue: 52 },
            { xLabel: 'Q3', yValue: 54 },
            { xLabel: 'Q4', yValue: 55 },
          ],
        },
      ],
    },
  },
  {
    id: 'finance-tradeoff-matrix',
    domain: 'finance-liquidity',
    expectedDurationSec: 7.0,
    diagram: {
      kind: 'sequenced-matrix',
      title: 'Capital Allocation',
      tone: 'light',
      variant: 'tradeoff-rows',
      columns: [
        { id: 'gain', label: 'Gain', tone: 'accent' },
        { id: 'cost', label: 'Cost', tone: 'neutral' },
        { id: 'risk', label: 'Risk', tone: 'danger' },
      ],
      rows: [
        {
          label: 'Short Paper',
          revealAt: 0.15,
          cells: [
            { status: 'pass', text: 'Yield' },
            { status: 'neutral', text: 'Rollover' },
            { status: 'warn', text: 'Rate risk' },
          ],
        },
        {
          label: 'Long Debt',
          revealAt: 0.45,
          cells: [
            { status: 'pass', text: 'Fixed' },
            { status: 'warn', text: 'Lock-in' },
            { status: 'pass', text: 'Stable' },
          ],
        },
        {
          label: 'Cash Buffer',
          revealAt: 0.72,
          highlight: true,
          cells: [
            { status: 'pass', text: 'Liquid' },
            { status: 'fail', text: 'Idle drag' },
            { status: 'pass', text: 'Buffered' },
          ],
        },
      ],
    },
  },

  // -------------------------------------------------------------------------
  // Domain 3 — Compute / Power Bottleneck
  // -------------------------------------------------------------------------
  {
    id: 'compute-power-pipeline',
    domain: 'compute-power',
    expectedDurationSec: 6.5,
    diagram: {
      kind: 'system-flow',
      title: 'Power Delivery Bottleneck',
      tone: 'dark',
      layout: 'horizontal',
      nodes: [
        { id: 'grid', label: 'Grid Feed', shape: 'cloud', slotIndex: 0, stateFrom: 'active', stateTo: 'active' },
        { id: 'xfmr', label: 'Step-Down', shape: 'rect', slotIndex: 1, stateFrom: 'active', stateTo: 'strained', switchAt: 0.6 },
        { id: 'cool', label: 'Cooling Loop', shape: 'tank', slotIndex: 2, stateFrom: 'normal', stateTo: 'strained', switchAt: 0.6 },
        { id: 'rack', label: 'Compute Rack', shape: 'iso-block', slotIndex: 3, stateFrom: 'active', stateTo: 'blocked', switchAt: 0.6 },
        { id: 'exhaust', label: 'Heat Sink', shape: 'endpoint', slotIndex: 4, stateFrom: 'normal', stateTo: 'strained', switchAt: 0.6 },
      ],
      edges: [
        { from: 'grid', to: 'xfmr', flowActiveFrom: 0.05, flowActiveTo: 0.95, tone: 'accent' },
        { from: 'xfmr', to: 'cool', flowActiveFrom: 0.1, flowActiveTo: 0.95, congestedAt: 0.6, tone: 'fluid' },
        { from: 'cool', to: 'rack', flowActiveFrom: 0.15, flowActiveTo: 0.95, congestedAt: 0.6, tone: 'danger' },
        { from: 'rack', to: 'exhaust', flowActiveFrom: 0.2, flowActiveTo: 0.95, congestedAt: 0.6, tone: 'neutral' },
      ],
    },
  },
  {
    id: 'compute-rack-gauge',
    domain: 'compute-power',
    expectedDurationSec: 4.5,
    diagram: {
      kind: 'dynamic-chart',
      title: 'Rack Power Density',
      tone: 'dark',
      mode: 'counter-gauge',
      counters: [
        {
          label: 'Legacy Rack',
          sublabel: 'Air cooled',
          fromValue: 0,
          toValue: 12,
          suffix: ' kW',
          gaugeMax: 120,
          visual: 'bar',
          tone: 'neutral',
        },
        {
          label: 'Liquid Cluster',
          sublabel: 'Direct plate',
          fromValue: 12,
          toValue: 105,
          suffix: ' kW',
          gaugeMax: 120,
          visual: 'ring',
          tone: 'danger',
        },
      ],
    },
  },

  // -------------------------------------------------------------------------
  // Domain 4 — Biology / Valve Circulation
  // -------------------------------------------------------------------------
  {
    id: 'biology-valve-pump',
    domain: 'biology-circulation',
    expectedDurationSec: 6.0,
    diagram: {
      kind: 'chamber-and-barrier',
      title: 'One-Way Valve Cycle',
      tone: 'light',
      zones: [
        {
          id: 'chamber-a',
          label: 'Inlet Chamber',
          rect: { x: 80, y: 150, w: 320, h: 250 },
          tone: 'ambient',
        },
        {
          id: 'chamber-b',
          label: 'Main Chamber',
          rect: { x: 470, y: 150, w: 360, h: 250 },
          tone: 'ambient',
        },
      ],
      barriers: [
        {
          id: 'inlet-valve',
          label: 'Inlet Flap',
          x: 410,
          y: 210,
          width: 46,
          height: 120,
          motion: 'rotate',
          fromValue: 0.0,
          toValue: 1.0,
          startAt: 0.15,
          endAt: 0.5,
          tone: 'structure',
        },
        {
          id: 'outlet-valve',
          label: 'Outlet Flap',
          x: 845,
          y: 210,
          width: 46,
          height: 120,
          motion: 'rotate',
          fromValue: 1.0,
          toValue: 0.0,
          startAt: 0.5,
          endAt: 0.88,
          tone: 'accent',
        },
      ],
      flows: [
        {
          id: 'intake-pulse',
          points: [
            [140, 275],
            [390, 275],
            [560, 275],
          ],
          particleStyle: 'pulse',
          direction: 'forward',
          activeFrom: 0.05,
          activeTo: 0.48,
          tone: 'fluid',
        },
        {
          id: 'eject-pulse',
          points: [
            [620, 275],
            [830, 275],
            [950, 275],
          ],
          particleStyle: 'arrow',
          direction: 'forward',
          activeFrom: 0.52,
          activeTo: 0.95,
          tone: 'danger',
        },
      ],
      dimensions: [
        {
          id: 'chamber-span',
          x1: 80,
          y1: 140,
          x2: 400,
          y2: 140,
          label: '320 mm span',
          offsetPx: -26,
          revealAt: 0.2,
          tone: 'accent',
        },
      ],
    },
  },
  {
    id: 'biology-oxygen-corridor',
    domain: 'biology-circulation',
    expectedDurationSec: 5.0,
    diagram: {
      kind: 'corridor-motion',
      title: 'Vessel Oxygen Transit',
      tone: 'light',
      lanes: [
        {
          id: 'vessel-lumen',
          label: 'Capillary Corridor',
          orientation: 'horizontal',
          centerFraction: 0.48,
          widthFraction: 0.3,
          startEdgeLabel: 'Arterial',
          endEdgeLabel: 'Tissue',
        },
      ],
      bodies: [
        {
          id: 'orb-1',
          label: 'Carrier',
          laneId: 'vessel-lumen',
          glyph: 'orb',
          direction: 'forward',
          startProgress: 0.14,
          endProgress: 0.84,
          stopsAtBlocker: false,
          tone: 'danger',
        },
      ],
      blockers: [
        {
          id: 'valve-1',
          label: 'Valve Gate',
          kind: 'valve',
          laneId: 'vessel-lumen',
          positionProgress: 0.48,
          keyframes: [
            { at: 0.1, closed: 0.8, stateLabel: 'Closed' },
            { at: 0.45, closed: 0.0, stateLabel: 'Open' },
            { at: 0.9, closed: 0.9, stateLabel: 'Sealed' },
          ],
        },
      ],
    },
  },
];
