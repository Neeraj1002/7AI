import { describe, expect, it } from 'vitest';
import {
  buildMotionDiagramPromptSpec,
  DetailLoupeSpecSchema,
  MOTION_DIAGRAM_KINDS,
  MotionDiagramSpecSchema,
  resolveMotionDiagramTheme,
  resolveSkinCardPalette,
  resolveSkinMotionDiagramTheme,
  STUDIO_VISUAL_SKINS,
  summarizeMotionDiagram,
  validateDetailLoupeLayout,
  validateMotionDiagramLayout,
  validateMotionDiagramWithFallback,
  VISUAL_SKIN_KEYS,
  type MotionDiagramSpec,
} from './index';
import { DETAIL_LOUPE_STRESS_FIXTURE, FOUR_DOMAIN_STRESS_FIXTURES } from './__fixtures__/four-domain-stress';

describe('MotionDiagram contracts, 4-domain stress suite & layout.ts geometry guards', () => {
  it('validates all 4-domain stress fixtures against Zod and layout rules with phone360Px >= 8.0', () => {
    const seenKinds = new Set<string>();
    const seenDomains = new Set<string>();

    for (const fixture of FOUR_DOMAIN_STRESS_FIXTURES) {
      seenKinds.add(fixture.diagram.kind);
      seenDomains.add(fixture.domain);

      const parsed = MotionDiagramSpecSchema.safeParse(fixture.diagram);
      expect(parsed.success, `Zod failed for ${fixture.id}`).toBe(true);

      const layout = validateMotionDiagramLayout(fixture.diagram, {
        format: 'long',
        durationSeconds: fixture.expectedDurationSec,
        captionsEnabled: false,
      });
      expect(layout.ok, `Layout failed for ${fixture.id}: ${layout.ok ? '' : layout.reason}`).toBe(true);
      if (layout.ok) {
        expect(layout.phone360Px).toBeGreaterThanOrEqual(8.0);
        expect(layout.boundingBoxes.length).toBeGreaterThanOrEqual(1);
      }

      const summary = summarizeMotionDiagram(fixture.diagram);
      expect(summary.kind).toBe(fixture.diagram.kind);
      expect(summary.summary.length).toBeGreaterThan(8);
    }

    expect(seenDomains.size).toBe(4);
    for (const kind of MOTION_DIAGRAM_KINDS) {
      expect(seenKinds.has(kind)).toBe(true);
    }
  });

  it('nudges a threshold label deterministically when one slot hits a structural barrier and rejects when trapped', () => {
    // Place an obstacle right above the threshold right-anchor so initial slot collides,
    // while the alternate slot below the threshold line is open -> succeeds with resolvedAdjustments!
    const nudgeable: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Bounded Nudge Check',
      zones: [{ id: 'bg', rect: { x: 40, y: 80, w: 920, h: 400 }, tone: 'ambient' }],
      levels: [
        {
          id: 'lv1',
          x: 120,
          width: 480,
          yBase: 430,
          fillFromFraction: 0.4,
          fillToFraction: 0.75,
          maxHeight: 260,
          threshold: { yFraction: 0.5, label: 'Target Datum', tone: 'danger' },
          tone: 'fluid',
        },
      ],
      barriers: [
        {
          id: 'upper-block',
          x: 420,
          y: 235,
          width: 190,
          height: 55,
          motion: 'fixed',
          fromValue: 0,
          toValue: 0,
          startAt: 0,
          endAt: 1,
          tone: 'structure',
        },
      ],
    };

    const nudged = validateMotionDiagramLayout(nudgeable, { format: 'long', durationSeconds: 5 });
    expect(nudged.ok).toBe(true);
    if (nudged.ok) {
      expect(nudged.resolvedAdjustments.length).toBe(1);
      expect(nudged.resolvedAdjustments[0].kind).toBe('threshold-nudge');
    }

    // Now place a massive opaque barrier covering every candidate threshold label anchor -> MUST reject!
    const trapped: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Trapped Datum Check',
      zones: [{ id: 'bg', rect: { x: 40, y: 80, w: 920, h: 400 }, tone: 'ambient' }],
      levels: [
        {
          id: 'lv1',
          x: 200,
          width: 300,
          yBase: 400,
          fillFromFraction: 0.3,
          fillToFraction: 0.8,
          maxHeight: 240,
          threshold: { yFraction: 0.5, label: 'Blocked Datum', tone: 'danger' },
          tone: 'fluid',
        },
      ],
      barriers: [
        {
          id: 'huge-wall',
          x: 150,
          y: 120,
          width: 450,
          height: 300,
          motion: 'fixed',
          fromValue: 0,
          toValue: 0,
          startAt: 0,
          endAt: 1,
          tone: 'structure',
        },
      ],
    };

    const rejected = validateMotionDiagramLayout(trapped, { format: 'long', durationSeconds: 5 });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.reason).toContain('collides with structural obstacle');
    }
  });

  it('rejects colliding callouts, oversized dwell violations, and labels inside bottomControlBand', () => {
    const collidingCallouts: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      zones: [{ id: 'z1', rect: { x: 50, y: 80, w: 900, h: 400 }, tone: 'ambient' }],
      callouts: [
        { text: 'Callout Alpha', x: 400, y: 260 },
        { text: 'Callout Beta', x: 410, y: 262 },
      ],
    };
    const colRes = validateMotionDiagramLayout(collidingCallouts, { format: 'long', durationSeconds: 5 });
    expect(colRes.ok).toBe(false);
    if (!colRes.ok) {
      expect(colRes.reason).toContain('Overlapping motion-diagram labels');
    }

    const denseShortBeat: MotionDiagramSpec = {
      kind: 'sequenced-matrix',
      title: 'Dense Matrix Exceeding Short Beat Reading Speed',
      variant: 'comparison-table',
      columns: [
        { id: 'c1', label: 'Option One' },
        { id: 'c2', label: 'Option Two' },
      ],
      rows: [
        {
          label: 'First Dimension Analysis',
          revealAt: 0.2,
          cells: [
            { text: 'Detailed technical description exceeding quick glance budget' },
            { text: 'Alternative detailed description with multiple clauses' },
          ],
        },
        {
          label: 'Second Dimension Analysis',
          revealAt: 0.6,
          cells: [
            { text: 'More prose requiring several seconds of reading' },
            { text: 'Additional dense prose cell content here' },
          ],
        },
      ],
    };
    const dwellRes = validateMotionDiagramLayout(denseShortBeat, { format: 'long', durationSeconds: 3.0 });
    expect(dwellRes.ok).toBe(false);
    if (!dwellRes.ok) {
      expect(dwellRes.reason).toContain('below minimum readable');
    }

    const bottomControlHit: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      zones: [{ id: 'z1', rect: { x: 50, y: 80, w: 900, h: 400 }, tone: 'ambient' }],
      callouts: [{ text: 'Bottom Edge Label', x: 500, y: 556 }],
    };
    const bottomRes = validateMotionDiagramLayout(bottomControlHit, { format: 'long', durationSeconds: 4 });
    expect(bottomRes.ok).toBe(false);
    if (!bottomRes.ok) {
      expect(bottomRes.reason).toContain('player control safe zone');
    }
  });

  it('rejects broken references and mismatched mode payloads in MotionDiagramSpecSchema', () => {
    const badEdge = MotionDiagramSpecSchema.safeParse({
      kind: 'system-flow',
      layout: 'horizontal',
      nodes: [
        { id: 'a', label: 'Node A', shape: 'rect' },
        { id: 'b', label: 'Node B', shape: 'rect' },
      ],
      edges: [{ from: 'a', to: 'missing', flowActiveFrom: 0, flowActiveTo: 1 }],
    });
    expect(badEdge.success).toBe(false);

    const badMatrix = MotionDiagramSpecSchema.safeParse({
      kind: 'sequenced-matrix',
      variant: 'tradeoff-rows',
      columns: [
        { id: 'c1', label: 'Col 1' },
        { id: 'c2', label: 'Col 2' },
      ],
      rows: [
        { label: 'Row 1', revealAt: 0.2, cells: [{ text: 'Only one cell' }] },
        { label: 'Row 2', revealAt: 0.6, cells: [{ text: 'A' }, { text: 'B' }] },
      ],
    });
    expect(badMatrix.success).toBe(false);

    const badChartMode = MotionDiagramSpecSchema.safeParse({
      kind: 'dynamic-chart',
      mode: 'animated-curve',
      columns: [{ label: 'Wrong field', segments: [{ label: 'S', fromValue: 0, toValue: 1, tone: 'fluid', revealAt: 0 }] }],
    });
    expect(badChartMode.success).toBe(false);
  });

  it('maintains 1:1 schema-prompt parity and dark/light tone theme tokens without channel literals', () => {
    const specText = buildMotionDiagramPromptSpec('long');
    for (const kind of MOTION_DIAGRAM_KINDS) {
      expect(specText).toContain(`"${kind}"`);
    }
    expect(specText).toContain('1000');
    expect(specText).toContain('562');
    expect(specText).not.toMatch(/mexico|tenochtitlan|netherlands|dutch|panama|polder|dike/i);

    const light = resolveMotionDiagramTheme('light');
    const dark = resolveMotionDiagramTheme('dark');
    expect(light.palette.bg).toBe('#F6F2E9');
    expect(dark.palette.bg).toBe('#111827');
    expect(dark.palette.text).toBe('#E2E8F0');
    expect(specText).toContain('cameraFocus');
    expect(specText).toContain('dimensions');
  });

  it('validates cameraFocus bounds, CAD dimensions collisions, DetailLoupe safe zones, and all 5 visual skins', () => {
    // 1. cameraFocus min size and endAt > startAt
    expect(
      MotionDiagramSpecSchema.safeParse({
        kind: 'chamber-and-barrier',
        cameraFocus: {
          fromBox: { x: 0, y: 0, w: 1000, h: 562 },
          toBox: { x: 100, y: 100, w: 120, h: 80 }, // w < 260, h < 146 -> rejected
        },
        zones: [{ id: 'z1', rect: { x: 40, y: 100, w: 800, h: 360 }, tone: 'ambient' }],
      }).success,
    ).toBe(false);

    const badWindow = validateMotionDiagramLayout(
      {
        kind: 'chamber-and-barrier',
        cameraFocus: {
          fromBox: { x: 0, y: 0, w: 1000, h: 562 },
          toBox: { x: 100, y: 80, w: 600, h: 338 },
          startAt: 0.7,
          endAt: 0.4,
        },
        zones: [{ id: 'z1', rect: { x: 40, y: 100, w: 800, h: 360 }, tone: 'ambient' }],
      },
      { format: 'long', durationSeconds: 5 },
    );
    expect(badWindow.ok).toBe(false);
    if (!badWindow.ok) {
      expect(badWindow.reason).toContain('endAt');
    }

    // 2. CAD dimensions label colliding with callout -> rejected
    const dimCollision = validateMotionDiagramLayout(
      {
        kind: 'chamber-and-barrier',
        zones: [{ id: 'z1', rect: { x: 100, y: 160, w: 600, h: 240 }, tone: 'ambient' }],
        callouts: [{ text: 'Joint seam', x: 350, y: 120 }],
        dimensions: [{ id: 'd1', x1: 150, y1: 120, x2: 550, y2: 120, label: '400 mm span' }],
      },
      { format: 'long', durationSeconds: 5 },
    );
    expect(dimCollision.ok).toBe(false);
    if (!dimCollision.ok) {
      expect(dimCollision.reason).toContain('Overlapping motion-diagram labels');
    }

    // 3. DetailLoupe layout validation
    expect(DetailLoupeSpecSchema.safeParse(DETAIL_LOUPE_STRESS_FIXTURE).success).toBe(true);
    expect(validateDetailLoupeLayout(DETAIL_LOUPE_STRESS_FIXTURE, { format: 'long' }).ok).toBe(true);
    // Reject too-close anchor
    const closeLoupe = validateDetailLoupeLayout(
      { ...DETAIL_LOUPE_STRESS_FIXTURE, anchorX: 0.71, anchorY: 0.39 },
      { format: 'long' },
    );
    expect(closeLoupe.ok).toBe(false);
    // Reject bottom control / caption overlap
    const bottomLoupe = validateDetailLoupeLayout(
      { ...DETAIL_LOUPE_STRESS_FIXTURE, cyPct: 0.78, radiusPx: 180 },
      { format: 'long', captionsEnabled: true },
    );
    expect(bottomLoupe.ok).toBe(false);

    // 4. All 5 STUDIO_VISUAL_SKINS resolve cleanly and merge cardPalette overrides
    expect(VISUAL_SKIN_KEYS).toHaveLength(5);
    for (const key of VISUAL_SKIN_KEYS) {
      expect(STUDIO_VISUAL_SKINS[key].key).toBe(key);
      const merged = resolveSkinCardPalette(key, { accent: '#123456' });
      expect(merged.accent).toBe('#123456');
      const themed = resolveSkinMotionDiagramTheme({ skin: key, diagramTone: 'light' });
      expect(themed.skin.key).toBe(key);
    }
  });

  it('rejects partial cameraFocus.toBox label straddling (2:8) and drops empty-anchor detailLoupes (2:6)', () => {
    // Regression 1: mirror B2 2:8 where toBox={x:200,y:120,w:600,h:340} straddles left "Sea" zone label
    const straddlingDiagram: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Fill, sink, seal',
      tone: 'light',
      cameraFocus: {
        fromBox: { x: 0, y: 0, w: 1000, h: 562 },
        toBox: { x: 200, y: 120, w: 600, h: 340 },
        startAt: 0.2,
        endAt: 0.7,
      },
      zones: [
        { id: 'sea', label: 'Sea', rect: { x: 0, y: 150, w: 300, h: 300 }, shape: 'rect', tone: 'fluid' },
        { id: 'bed', label: 'Channel bed', rect: { x: 0, y: 450, w: 1000, h: 112 }, shape: 'rect', tone: 'substrate' },
      ],
      barriers: [
        { id: 'arm', label: 'Hollow arm', x: 400, y: 170, width: 200, height: 270, motion: 'slide-y', fromValue: 0, toValue: 1, startAt: 0.3, endAt: 0.8, tone: 'structure' },
      ],
    };
    const strictRes = validateMotionDiagramLayout(straddlingDiagram, { format: 'long', durationSeconds: 3.5 });
    expect(strictRes.ok).toBe(false);
    if (!strictRes.ok) {
      expect(strictRes.reason).toContain('cameraFocus toBox clips label "zone:sea"');
    }

    const fallbackRes = validateMotionDiagramWithFallback(straddlingDiagram, { format: 'long', durationSeconds: 3.5 });
    expect(fallbackRes.droppedCameraFocusReason).toContain('zone:sea');
    expect(fallbackRes.layout.ok).toBe(true);
    expect(fallbackRes.diagram.cameraFocus).toBeUndefined();

    // Regression 2: mirror B2 2:6 where anchorX=0.08, anchorY=0.26 lands on blank margin outside all primitives
    const twoArmsDiagram: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Two floating arms',
      tone: 'light',
      zones: [
        { id: 'channel', rect: { x: 0, y: 170, w: 1000, h: 220 }, shape: 'rect', tone: 'fluid' },
        { id: 'arm-n', label: 'Hollow steel arm', rect: { x: 60, y: 110, w: 380, h: 70 }, shape: 'iso-block', tone: 'structure' },
        { id: 'arm-s', rect: { x: 560, y: 380, w: 380, h: 70 }, shape: 'iso-block', tone: 'structure' },
      ],
    };
    const emptyAnchorRes = validateDetailLoupeLayout(
      {
        anchorX: 0.08,
        anchorY: 0.26,
        cxPct: 0.62,
        cyPct: 0.45,
        radiusPx: 150,
        zoomFactor: 2.5,
        label: 'Ball-and-socket joint',
      },
      { format: 'long', diagram: twoArmsDiagram },
    );
    expect(emptyAnchorRes.ok).toBe(false);
    if (!emptyAnchorRes.ok) {
      expect(emptyAnchorRes.reason).toContain('does not land inside any rendered motion-diagram primitive');
    }

    const onArmAnchorRes = validateDetailLoupeLayout(
      {
        anchorX: 0.22,
        anchorY: 0.34,
        cxPct: 0.62,
        cyPct: 0.45,
        radiusPx: 150,
        zoomFactor: 2.5,
        label: 'Ball-and-socket joint',
      },
      { format: 'long', diagram: twoArmsDiagram },
    );
    expect(onArmAnchorRes.ok).toBe(true);
  });

  it('enforces barrier-vs-zone/sweep overlap, thin zone h:4 layout, vertical corridor separation, <=12° horizontal rotate, and DetailLoupe-vs-barrier collision', () => {
    // 1. Barrier vs zone overlap (mirroring 3:22 vertical Well pipe cutting through "Clay" label)
    const pipeOverZone = validateMotionDiagramLayout(
      {
        kind: 'chamber-and-barrier',
        title: 'Pumping starts it',
        zones: [
          { id: 'clay', label: 'Clay', rect: { x: 80, y: 150, w: 840, h: 190 }, tone: 'substrate' },
        ],
        barriers: [
          { id: 'well', x: 490, y: 110, width: 20, height: 380, motion: 'fixed', fromValue: 1, toValue: 1, startAt: 0, endAt: 0.2, tone: 'structure' },
        ],
      },
      { format: 'long', durationSeconds: 4.0 },
    );
    expect(pipeOverZone.ok).toBe(false);

    // 2. Slide-y barrier sweep bounds colliding with dimension / thin zone label (mirroring 2:15)
    const sweepOverDim = validateMotionDiagramLayout(
      {
        kind: 'chamber-and-barrier',
        zones: [
          { id: 'rail', label: 'Rail', rect: { x: 150, y: 250, w: 700, h: 20 }, tone: 'structure' },
        ],
        barriers: [
          { id: 'stretch-a', label: 'Stretch A', x: 150, y: 320, width: 340, height: 150, motion: 'slide-y', fromValue: 0, toValue: 0.4, startAt: 0.2, endAt: 0.7, tone: 'substrate' },
        ],
        dimensions: [
          { id: 'offset', x1: 500, y1: 300, x2: 500, y2: 360, label: 'Offset', offsetPx: 20, revealAt: 0.4, tone: 'danger' },
        ],
      },
      { format: 'long', durationSeconds: 4.5 },
    );
    expect(sweepOverDim.ok).toBe(false);

    // 3. Vertical corridor-motion lane.label + startEdgeLabel separation (mirroring 1:28)
    const vertCorridor = validateMotionDiagramLayout(
      {
        kind: 'corridor-motion',
        title: 'Peak rate',
        lanes: [
          {
            id: 'fast',
            label: 'Fast zone',
            orientation: 'vertical',
            centerFraction: 0.5,
            widthFraction: 0.3,
            startEdgeLabel: 'Datum',
            endEdgeLabel: '20-50 cm/yr',
          },
        ],
        bodies: [
          { id: 'g', label: 'Ground', laneId: 'fast', glyph: 'orb', direction: 'forward', startProgress: 0.05, endProgress: 0.45, tone: 'accent' },
        ],
      },
      { format: 'long', durationSeconds: 4.0 },
    );
    expect(vertCorridor.ok).toBe(true);

    // 4. DetailLoupe colliding with animated barrier (mirroring 1:8)
    const settleDiagram: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      zones: [
        { id: 'city', label: 'City', rect: { x: 200, y: 130, w: 600, h: 90 }, tone: 'structure' },
        { id: 'clay', label: 'Clay', rect: { x: 80, y: 220, w: 840, h: 200 }, tone: 'substrate' },
      ],
      barriers: [
        { id: 'settle', label: 'Collapse', x: 200, y: 130, width: 600, height: 90, motion: 'slide-y', fromValue: 0, toValue: 1, startAt: 0.4, endAt: 0.8, tone: 'danger' },
      ],
    };
    const collidedLoupe = validateDetailLoupeLayout(
      {
        anchorX: 0.5,
        anchorY: 0.6,
        cxPct: 0.72,
        cyPct: 0.38,
        radiusPx: 140,
        zoomFactor: 2.8,
        label: 'Structure collapses',
      },
      { format: 'long', diagram: settleDiagram },
    );
    expect(collidedLoupe.ok).toBe(false);
    if (!collidedLoupe.ok) {
      expect(collidedLoupe.reason).toContain('overlaps diagram');
    }

    // 5. Thin zone h:4 layout + optional maxDegrees schema acceptance
    const thinAndBeam: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Century drop',
      zones: [
        { id: 'datum', label: 'Original level', rect: { x: 80, y: 150, w: 840, h: 4 }, tone: 'neutral' },
        { id: 'street', label: 'Street today', rect: { x: 80, y: 330, w: 840, h: 150 }, highlightSweep: true, tone: 'structure' },
      ],
      barriers: [
        { id: 'beam', label: 'Tilting beam', x: 150, y: 250, width: 700, height: 24, motion: 'rotate', fromValue: 0, toValue: 1, startAt: 0.2, endAt: 0.8, maxDegrees: 9, tone: 'accent' },
      ],
    };
    expect(MotionDiagramSpecSchema.safeParse(thinAndBeam).success).toBe(true);
    expect(validateMotionDiagramLayout(thinAndBeam, { format: 'long', durationSeconds: 4.5 }).ok).toBe(true);

    // 6. Narrow-zone stampBadge (B2 2:24) sits cleanly below narrow zone & padded cameraFocus drops near-edge clipping (B2 3:43)
    const stampNarrow: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Shorter coast to defend',
      zones: [
        { id: 'sea', label: 'Sea', rect: { x: 40, y: 60, w: 260, h: 440 }, tone: 'fluid' },
        { id: 'dam', label: 'Dam', rect: { x: 300, y: 230, w: 50, h: 100 }, stampBadge: 'Short, strong line', tone: 'structure' },
        { id: 'basin', rect: { x: 350, y: 200, w: 600, h: 160 }, tone: 'ambient' },
      ],
    };
    expect(validateMotionDiagramLayout(stampNarrow, { format: 'long', durationSeconds: 4.5 }).ok).toBe(true);

    const seaEdgeFocus: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Surge arrives',
      cameraFocus: {
        fromBox: { x: 0, y: 0, w: 1000, h: 562 },
        toBox: { x: 260, y: 80, w: 620, h: 348 },
        startAt: 0.45,
        endAt: 0.85,
      },
      zones: [
        { id: 'sea', label: 'Sea', rect: { x: 0, y: 200, w: 440, h: 300 }, tone: 'fluid' },
        { id: 'basin', label: 'Basin', rect: { x: 560, y: 300, w: 440, h: 200 }, tone: 'neutral' },
      ],
    };
    const seaEdgeCheck = validateMotionDiagramWithFallback(seaEdgeFocus, { format: 'long', durationSeconds: 4.5 });
    expect(seaEdgeCheck.layout.ok).toBe(true);
    expect(seaEdgeCheck.droppedCameraFocusReason).toContain('cameraFocus');

    // 7. Explicit light VisualSkin locks diagram.tone='dark' (B2 3:32) to light, while dark skin stays dark
    expect(
      resolveSkinMotionDiagramTheme({ skin: 'warm-drafting-plate', diagramTone: 'dark' }).theme.tone,
    ).toBe('light');
    expect(
      resolveSkinMotionDiagramTheme({ skin: 'halftone-editorial', diagramTone: 'dark' }).theme.tone,
    ).toBe('light');
    expect(
      resolveSkinMotionDiagramTheme({ skin: 'blueprint-force-slate', diagramTone: 'light' }).theme.tone,
    ).toBe('dark');
    // Unset explicit skin preserves standalone dark diagram fixtures for unit tests
    expect(resolveSkinMotionDiagramTheme({ diagramTone: 'dark' }).theme.tone).toBe('dark');
  });
});
