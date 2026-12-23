import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  DETAIL_LOUPE_STRESS_FIXTURE,
  FOUR_DOMAIN_STRESS_FIXTURES,
} from '../../motion-diagrams/__fixtures__/four-domain-stress';
import { validateMotionDiagramLayout, VISUAL_SKIN_KEYS, type MotionDiagramSpec } from '../../motion-diagrams';
import {
  encodeTestPngRgba,
  runRemotionDetailLoupeReadcheck,
  runRemotionMotionDiagramReadcheck,
  verifyRenderedMotionDiagramFrames,
} from '../render-qa';
import { EXPLAINER_IVORY_PALETTE } from '../types';
import { DetailLoupeView } from './DetailLoupe';
import { MotionDiagramView } from './MotionDiagrams';

describe('Remotion MotionDiagramView multi-frame render assertions', () => {
  it('renders all 4-domain fixtures across t=0, t=0.5, t=1.0 with real SVG/HTML motion deltas', () => {
    for (const fixture of FOUR_DOMAIN_STRESS_FIXTURES) {
      const layout = validateMotionDiagramLayout(fixture.diagram, {
        format: 'long',
        durationSeconds: fixture.expectedDurationSec,
      });
      expect(layout.ok).toBe(true);
      const adjustments = layout.ok ? layout.resolvedAdjustments : [];

      const renderAt = (progress: number) =>
        renderToStaticMarkup(
          <MotionDiagramView
            diagram={fixture.diagram}
            palette={EXPLAINER_IVORY_PALETTE}
            width={1920}
            height={1080}
            progress={progress}
            adjustments={adjustments}
          />,
        );

      const html0 = renderAt(0);
      const html50 = renderAt(0.5);
      const html100 = renderAt(1.0);

      expect(html0).toContain(`data-diagram-kind="${fixture.diagram.kind}"`);
      expect(html0).not.toBe(html50);
      expect(html50).not.toBe(html100);
      expect(html0).not.toBe(html100);

      if (fixture.diagram.tone === 'dark') {
        expect(html0).toContain('data-diagram-tone="dark"');
        expect(html0).toContain('#111827');
      } else {
        expect(html0).toContain('data-diagram-tone="light"');
        expect(html0).toContain('#F6F2E9');
      }
    }
  });

  it('animates specific primitive deltas cleanly across all 5 diagram kinds', () => {
    // 1. chamber-and-barrier: fill height & rotor angle advance
    const chamber = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'hydraulics-basin-drainage')!.diagram;
    const ch0 = renderToStaticMarkup(
      <MotionDiagramView diagram={chamber} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const ch1 = renderToStaticMarkup(
      <MotionDiagramView diagram={chamber} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={1} />,
    );
    expect(ch0).toContain('data-rotor-deg="0.0"');
    expect(ch1).toContain('data-rotor-deg="720.0"');

    // 2. system-flow: node shifts from active to blocked at t=0.6
    const flow = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'compute-power-pipeline')!.diagram;
    const flEarly = renderToStaticMarkup(
      <MotionDiagramView diagram={flow} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.2} />,
    );
    const flLate = renderToStaticMarkup(
      <MotionDiagramView diagram={flow} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.8} />,
    );
    expect(flEarly).toContain('data-node-id="rack" data-node-state="active"');
    expect(flLate).toContain('data-node-id="rack" data-node-state="blocked"');

    // 3. dynamic-chart (counter-gauge): counter increments cleanly
    const gauge = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'compute-rack-gauge')!.diagram;
    const g0 = renderToStaticMarkup(
      <MotionDiagramView diagram={gauge} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const g1 = renderToStaticMarkup(
      <MotionDiagramView diagram={gauge} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={1} />,
    );
    expect(g0).toContain('data-counter-value="12"');
    expect(g1).toContain('data-counter-value="105"');

    // 4. corridor-motion: blocker closed transitions 0 -> 1 and vessel stops
    const corridor = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'hydraulics-corridor-barrier')!.diagram;
    const c0 = renderToStaticMarkup(
      <MotionDiagramView diagram={corridor} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.1} />,
    );
    const c1 = renderToStaticMarkup(
      <MotionDiagramView diagram={corridor} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.9} />,
    );
    expect(c0).toContain('data-blocker-closed="0.00"');
    expect(c1).toContain('data-blocker-closed="1.00"');

    // 5. sequenced-matrix: row opacity advances 0.55+ -> 1 on row 0 and 0 -> 1 on subsequent rows
    const matrix = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'finance-tradeoff-matrix')!.diagram;
    const m0 = renderToStaticMarkup(
      <MotionDiagramView diagram={matrix} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const m1 = renderToStaticMarkup(
      <MotionDiagramView diagram={matrix} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={1} />,
    );
    expect(m0).toContain('data-row-opacity="0.00"');
    expect(m1).toContain('data-row-opacity="1.00"');

    // 6. slide-y barrier: 0 = retracted up, 1 = seated closed in place across channel
    const damGateSpec = {
      kind: 'chamber-and-barrier' as const,
      title: 'Estuary closure',
      tone: 'light' as const,
      zones: [{ id: 'sea', rect: { x: 40, y: 140, w: 300, h: 300 }, tone: 'fluid' as const }],
      barriers: [
        {
          id: 'dam',
          label: 'Dam',
          x: 360,
          y: 140,
          width: 40,
          height: 300,
          motion: 'slide-y' as const,
          fromValue: 0,
          toValue: 1,
          startAt: 0.2,
          endAt: 0.8,
          tone: 'structure' as const,
        },
      ],
    };
    const dg0 = renderToStaticMarkup(
      <MotionDiagramView diagram={damGateSpec} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const dg1 = renderToStaticMarkup(
      <MotionDiagramView diagram={damGateSpec} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={1} />,
    );
    expect(dg0).toContain('data-barrier-val="0.00"><g transform="translate(0, -140.0)"');
    expect(dg1).toContain('data-barrier-val="1.00"><g transform="translate(0, 0.0)"');
  });

  it('locks phase timestamps dynamically to spoken triggerPhrase words inside the scene window', () => {
    const chamber = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'hydraulics-basin-drainage')!.diagram;
    const html = renderToStaticMarkup(
      <MotionDiagramView
        diagram={chamber}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={0.7}
        startSec={10}
        endSec={15}
        words={[
          { text: 'Seepage', startMs: 10500, endMs: 10900 },
          { text: 'lifts', startMs: 13200, endMs: 13600 },
          { text: 'clears', startMs: 14500, endMs: 14900 },
        ]}
      />,
    );
    // (13.2 - 10) / 5 = 0.640 instead of fallback 0.45
    expect(html).toContain('data-phase-id="p2" data-phase-at="0.640"');
    // (14.5 - 10) / 5 = 0.900 instead of fallback 0.80
    expect(html).toContain('data-phase-id="p3" data-phase-at="0.900"');
  });

  it('adds word-boundary spacing after alphabetic counter prefixes and settles by progress=0.70', () => {
    const html = renderToStaticMarkup(
      <MotionDiagramView
        diagram={{
          kind: 'dynamic-chart',
          title: 'Land flooded',
          tone: 'dark',
          mode: 'counter-gauge',
          counters: [
            {
              label: 'Area',
              fromValue: 0,
              toValue: 2000,
              prefix: 'Over',
              suffix: ' km²',
              gaugeMax: 2500,
              visual: 'bar',
              tone: 'fluid',
            },
          ],
        }}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={0.7}
      />,
    );
    expect(html).toContain('data-counter-value="2000"');
    expect(html).toContain('Over 2,000 km²');
  });

  it('renders MIT-adapted tactile paper grain, radial vignette, sketch reveal, highlighter sweep, stamp, and iso-block primitives', () => {
    const basin = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'hydraulics-basin-drainage')!.diagram;
    const html0 = renderToStaticMarkup(
      <MotionDiagramView diagram={basin} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const html1 = renderToStaticMarkup(
      <MotionDiagramView diagram={basin} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={1} />,
    );
    expect(html0).toContain('data-tactile-paper="grain"');
    expect(html0).toContain('data-tactile-vignette="light"');
    expect(html0).toContain('data-sketch-reveal="0.00"');
    expect(html1).toContain('data-sketch-reveal="1.00"');
    expect(html0).toContain('data-highlight-band="0.00"');
    expect(html1).toContain('data-highlight-band="1.00"');
    expect(html1).toContain('data-callout-borderless="true"');
    expect(html1).toContain('data-zone-hatch="structure"');

    const curveDiagram = FOUR_DOMAIN_STRESS_FIXTURES.find(
      (f) => f.diagram.kind === 'dynamic-chart' && f.diagram.mode === 'animated-curve',
    )!.diagram;
    const curveHtml = renderToStaticMarkup(
      <MotionDiagramView diagram={curveDiagram} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.55} />,
    );
    expect(curveHtml).toContain('data-area-gradient="md-area-grad-0"');
    expect(curveHtml).toContain('data-tracking-tip="');

    const compute = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'compute-power-pipeline')!.diagram;
    const computeHtml = renderToStaticMarkup(
      <MotionDiagramView diagram={compute} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.7} />,
    );
    expect(computeHtml).toContain('data-tactile-vignette="dark"');
    expect(computeHtml).toContain('data-shape="iso-block"');
  });

  it('keeps constant-level chamber wave oscillation and centers sparse sequenced-matrix rows', () => {
    const steadyWaveChamber = {
      kind: 'chamber-and-barrier' as const,
      title: 'Steady load holds against closed wall',
      tone: 'light' as const,
      zones: [{ id: 'wall', label: 'Barrier', rect: { x: 460, y: 120, w: 60, h: 360 }, tone: 'structure' as const }],
      levels: [
        {
          id: 'head',
          x: 100,
          yBase: 480,
          width: 340,
          maxHeight: 340,
          fillFromFraction: 0.7,
          fillToFraction: 0.7,
          tone: 'fluid' as const,
          wave: true,
        },
      ],
      barriers: [],
      flows: [],
      callouts: [],
    };
    const w0 = renderToStaticMarkup(
      <MotionDiagramView diagram={steadyWaveChamber} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const wMid = renderToStaticMarkup(
      <MotionDiagramView diagram={steadyWaveChamber} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.35} />,
    );
    expect(w0).toContain('data-wave-offset="0.00"');
    expect(wMid).toContain('data-wave-offset="6.60"');
    expect(w0).not.toBe(wMid);

    const matrixFixture = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.diagram.kind === 'sequenced-matrix')!.diagram;
    const matHtml = renderToStaticMarkup(
      <MotionDiagramView diagram={matrixFixture} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.8} />,
    );
    expect(matHtml).toContain('data-matrix-centered="true"');
  });

  it('uses kind-appropriate corridor blocker labels and separates opposite two-way traffic onto parallel tracks', () => {
    const twoWayCorridor = {
      kind: 'corridor-motion' as const,
      title: 'Gates open, vessels pass',
      tone: 'light' as const,
      lanes: [
        { id: 'ch', label: 'Channel', orientation: 'horizontal' as const, centerFraction: 0.5, widthFraction: 0.4 },
      ],
      bodies: [
        { id: 'in', laneId: 'ch', glyph: 'vessel' as const, direction: 'forward' as const, startProgress: 0.05, endProgress: 0.9, tone: 'neutral' as const },
        { id: 'out', laneId: 'ch', glyph: 'vessel' as const, direction: 'reverse' as const, startProgress: 0.95, endProgress: 0.1, tone: 'accent' as const },
      ],
      blockers: [
        { id: 'gate', kind: 'sliding-gate' as const, laneId: 'ch', positionProgress: 0.5, keyframes: [{ at: 0, closed: 0, stateLabel: 'Open' }] },
      ],
    };
    const html = renderToStaticMarkup(
      <MotionDiagramView diagram={twoWayCorridor} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.5} />,
    );
    expect(html).toContain('Barrier: Open');
    expect(html).not.toContain('Valve: Open');
    expect(html).toContain('data-track-offset="-51.7"');
    expect(html).toContain('data-track-offset="51.7"');
  });

  it('verifyRenderedMotionDiagramFrames rejects flat blank frames and static frozen frames', () => {
    const makePatternedPng = (fillR: number, barX: number) => {
      const w = 16;
      const h = 16;
      const rgba = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = (y * w + x) * 4;
          const isBar = x >= barX && x < barX + 4;
          rgba[i] = isBar ? fillR : 246;
          rgba[i + 1] = isBar ? 60 : 242;
          rgba[i + 2] = isBar ? 40 : 233;
          rgba[i + 3] = 255;
        }
      }
      return encodeTestPngRgba(w, h, rgba);
    };

    const flatRgba = new Uint8Array(16 * 16 * 4).fill(240);
    const flatPng = encodeTestPngRgba(16, 16, flatRgba);
    const blankRes = verifyRenderedMotionDiagramFrames([
      { progress: 0, pngBuffer: flatPng },
      { progress: 1, pngBuffer: flatPng },
    ]);
    expect(blankRes.passed).toBe(false);
    expect(blankRes.failures.some((f) => f.includes('pixelStd='))).toBe(true);

    const staticPng = makePatternedPng(30, 2);
    const staticRes = verifyRenderedMotionDiagramFrames([
      { progress: 0, pngBuffer: staticPng },
      { progress: 0.5, pngBuffer: staticPng },
      { progress: 1.0, pngBuffer: staticPng },
    ]);
    expect(staticRes.passed).toBe(false);
    expect(staticRes.failures.some((f) => f.includes('Static render stall'))).toBe(true);

    const animRes = verifyRenderedMotionDiagramFrames([
      { progress: 0, pngBuffer: makePatternedPng(30, 1) },
      { progress: 0.5, pngBuffer: makePatternedPng(30, 6) },
      { progress: 1.0, pngBuffer: makePatternedPng(30, 11) },
    ]);
    expect(animRes.passed).toBe(true);
    expect(animRes.minObservedStd).toBeGreaterThanOrEqual(4.5);
    expect(animRes.maxMotionDiff).toBeGreaterThanOrEqual(1.2);
  });

  it(
    'verifies Chromium/Remotion rendered PNG frames across t=0, 0.5, 1.0 pass pixelStd >= 4.5 and maxMotionDiff >= 1.2',
    async () => {
      const lightDiagram = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'hydraulics-basin-drainage')!;
      const darkIsoDiagram = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'compute-power-pipeline')!;

      for (const fixture of [lightDiagram, darkIsoDiagram]) {
        const qa = await runRemotionMotionDiagramReadcheck({
          diagram: fixture.diagram,
          durationSeconds: fixture.expectedDurationSec,
          width: 960,
          height: 540,
          progressSamples: [0, 0.5, 1.0],
        });
        expect(qa.failures).toEqual([]);
        expect(qa.passed).toBe(true);
        expect(qa.minObservedStd).toBeGreaterThanOrEqual(4.5);
        expect(qa.maxMotionDiff).toBeGreaterThanOrEqual(1.2);
      }
    },
    90_000,
  );

  it('interpolates cameraFocus viewBox, renders CAD dimensions, tightens barrier cap clearance, and renders DetailLoupe + all 5 visualSkins', () => {
    const basin = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'hydraulics-basin-drainage')!.diagram;
    const b0 = renderToStaticMarkup(
      <MotionDiagramView diagram={basin} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0} />,
    );
    const b1 = renderToStaticMarkup(
      <MotionDiagramView diagram={basin} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={1} />,
    );
    expect(b0).toContain('data-camera-viewbox="0.0 0.0 1000.0 562.0"');
    expect(b1).toContain('data-camera-viewbox="440.0 80.0 540.0 310.0"');

    const valve = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'biology-valve-pump')!.diagram;
    const vHtml = renderToStaticMarkup(
      <MotionDiagramView diagram={valve} palette={EXPLAINER_IVORY_PALETTE} width={1920} height={1080} progress={0.6} />,
    );
    expect(vHtml).toContain('data-dimension-id="chamber-span"');
    expect(vHtml).toContain('320 mm span');
    expect(vHtml).toContain('data-barrier-label="inlet-valve"');
    // Top barrier label sits 18 SVG units above barrier cap (y=210 -> 192)
    expect(vHtml).toContain('y="192"');

    // DetailLoupe on ai-still & motion-diagram
    const lEarly = renderToStaticMarkup(
      <DetailLoupeView
        loupe={DETAIL_LOUPE_STRESS_FIXTURE}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={0.1}
        imgSrc="https://example.com/test.png"
      />,
    );
    const lOpen = renderToStaticMarkup(
      <DetailLoupeView
        loupe={DETAIL_LOUPE_STRESS_FIXTURE}
        palette={EXPLAINER_IVORY_PALETTE}
        visualSkin="blueprint-force-slate"
        width={1920}
        height={1080}
        progress={0.65}
        imgSrc="https://example.com/test.png"
      />,
    );
    expect(lEarly).toContain('data-loupe-open="0.00"');
    expect(lOpen).toContain('data-loupe-open="1.00"');
    expect(lOpen).toContain('Joint tolerance 1.2 mm');
    expect(lOpen).toContain('data-visual-skin="blueprint-force-slate"');

    const lDiag = renderToStaticMarkup(
      <DetailLoupeView
        loupe={DETAIL_LOUPE_STRESS_FIXTURE}
        palette={EXPLAINER_IVORY_PALETTE}
        visualSkin="halftone-editorial"
        width={1920}
        height={1080}
        progress={0.7}
        diagram={valve}
      />,
    );
    expect(lDiag).toContain('data-loupe-open="1.00"');
    expect(lDiag).toContain('data-skin-halftone="true"');

    for (const skin of VISUAL_SKIN_KEYS) {
      const diagHtml = renderToStaticMarkup(
        <MotionDiagramView
          diagram={valve}
          palette={EXPLAINER_IVORY_PALETTE}
          visualSkin={skin}
          width={1920}
          height={1080}
          progress={0.5}
        />,
      );
      expect(diagHtml).toContain(`data-visual-skin="${skin}"`);
    }
  });

  it(
    'verifies all 5 visualSkins and DetailLoupe pass Chromium render-qa pixelStd >= 4.5 and maxMotionDiff >= 1.2',
    async () => {
      const valve = FOUR_DOMAIN_STRESS_FIXTURES.find((f) => f.id === 'biology-valve-pump')!;
      for (const skin of VISUAL_SKIN_KEYS) {
        const qa = await runRemotionMotionDiagramReadcheck({
          diagram: valve.diagram,
          visualSkin: skin,
          durationSeconds: valve.expectedDurationSec,
          width: 960,
          height: 540,
          progressSamples: [0, 0.5, 1.0],
        });
        expect(qa.failures, `skin=${skin}`).toEqual([]);
        expect(qa.passed).toBe(true);
        expect(qa.minObservedStd).toBeGreaterThanOrEqual(4.5);
        expect(qa.maxMotionDiff).toBeGreaterThanOrEqual(1.2);
      }

      const loupeQa = await runRemotionDetailLoupeReadcheck({
        loupe: DETAIL_LOUPE_STRESS_FIXTURE,
        visualSkin: 'noir-dossier',
        durationSeconds: 4.5,
        width: 960,
        height: 540,
        progressSamples: [0, 0.5, 1.0],
      });
      expect(loupeQa.failures).toEqual([]);
      expect(loupeQa.passed).toBe(true);
      expect(loupeQa.minObservedStd).toBeGreaterThanOrEqual(4.5);
      expect(loupeQa.maxMotionDiff).toBeGreaterThanOrEqual(1.2);
    },
    180_000,
  );

  it(
    'keeps tall slide-y barrier label unclipped inside [0..1000, 0..562] across full travel and passes Chromium render-qa',
    async () => {
      const tallSlideYBarrier = {
        kind: 'chamber-and-barrier' as const,
        tone: 'light' as const,
        zones: [
          { id: 'left', label: 'Outer Basin', rect: { x: 40, y: 150, w: 380, h: 330 }, tone: 'fluid' as const },
          { id: 'right', label: 'Inner Basin', rect: { x: 480, y: 150, w: 480, h: 330 }, tone: 'ambient' as const },
        ],
        barriers: [
          {
            id: 'solid-dam',
            label: 'Solid dam',
            x: 420,
            y: 150,
            width: 60,
            height: 330,
            motion: 'slide-y' as const,
            fromValue: 0,
            toValue: 1,
            startAt: 0.2,
            endAt: 0.5,
            tone: 'structure' as const,
          },
        ],
      };

      const htmlStart = renderToStaticMarkup(
        <MotionDiagramView
          diagram={tallSlideYBarrier}
          palette={EXPLAINER_IVORY_PALETTE}
          visualSkin="blueprint-force-slate"
          width={1920}
          height={1080}
          progress={0}
        />,
      );
      const htmlEnd = renderToStaticMarkup(
        <MotionDiagramView
          diagram={tallSlideYBarrier}
          palette={EXPLAINER_IVORY_PALETTE}
          visualSkin="blueprint-force-slate"
          width={1920}
          height={1080}
          progress={1}
        />,
      );
      // Label sits outside transformed <g>, clamped safely at y=18.0 (rect y=6) at t=0 and 132.0 at t=1
      expect(htmlStart).toContain('data-barrier-label="solid-dam" data-barrier-label-y="18.0"');
      expect(htmlStart).not.toContain('data-barrier-label-y="-');
      expect(htmlEnd).toContain('data-barrier-label="solid-dam" data-barrier-label-y="132.0"');

      const qa = await runRemotionMotionDiagramReadcheck({
        diagram: tallSlideYBarrier,
        visualSkin: 'blueprint-force-slate',
        durationSeconds: 5,
        width: 960,
        height: 540,
        progressSamples: [0, 0.35, 1.0],
      });
      expect(qa.failures).toEqual([]);
      expect(qa.passed).toBe(true);
      expect(qa.minObservedStd).toBeGreaterThanOrEqual(4.5);
      expect(qa.maxMotionDiff).toBeGreaterThanOrEqual(1.2);
    },
    90_000,
  );

  it('renders an opaque paper label backing pill over dark structure zones (e.g. iso-block "Hollow steel arm")', () => {
    const diagram: MotionDiagramSpec = {
      kind: 'chamber-and-barrier',
      title: 'Two floating arms',
      tone: 'light',
      zones: [
        { id: 'channel', rect: { x: 0, y: 170, w: 1000, h: 220 }, shape: 'rect', tone: 'fluid' },
        { id: 'arm-n', label: 'Hollow steel arm', rect: { x: 60, y: 110, w: 380, h: 70 }, shape: 'iso-block', tone: 'structure' },
      ],
    };
    const warmHtml = renderToStaticMarkup(
      <MotionDiagramView
        diagram={diagram}
        palette={EXPLAINER_IVORY_PALETTE}
        visualSkin="warm-drafting-plate"
        width={1920}
        height={1080}
        progress={0.5}
      />,
    );
    expect(warmHtml).toContain('data-zone-label-pill="arm-n"');
    expect(warmHtml).toContain('fill="rgba(246, 242, 233, 0.920)"');
    expect(warmHtml).toContain('Hollow steel arm');
  });

  it('renders vertical corridor separation, thin zone pill without structure highlight stain, <=12 deg wide rotate, opaque iso-block fill, and top SVG labels', () => {
    // 1. Vertical corridor-motion label + startEdgeLabel separated cleanly
    const vertCorridorHtml = renderToStaticMarkup(
      <MotionDiagramView
        diagram={{
          kind: 'corridor-motion',
          title: 'Peak rate',
          tone: 'light',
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
        }}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={0.5}
      />,
    );
    expect(vertCorridorHtml).toContain('y="26"');
    expect(vertCorridorHtml).toContain('y="56"');
    expect(vertCorridorHtml).toContain('Fast zone');
    expect(vertCorridorHtml).toContain('Datum');

    // 2. Thin zone h:4 placed above bar with pill, highlightSweep never stains structure pill, and wide rotate capped <= 12 deg
    const thinRotateHtml = renderToStaticMarkup(
      <MotionDiagramView
        diagram={{
          kind: 'chamber-and-barrier',
          title: 'Century drop',
          tone: 'light',
          zones: [
            { id: 'datum', label: 'Original level', rect: { x: 80, y: 150, w: 840, h: 4 }, tone: 'neutral' },
            { id: 'street', label: 'Street today', rect: { x: 80, y: 330, w: 840, h: 150 }, highlightSweep: true, tone: 'structure' },
          ],
          barriers: [
            { id: 'pipe', x: 150, y: 250, width: 700, height: 30, motion: 'rotate', fromValue: 0, toValue: 1, startAt: 0.2, endAt: 0.8, tone: 'accent' },
          ],
          flows: [
            { id: 'f1', points: [[80, 152], [900, 152]], particleStyle: 'droplet', direction: 'forward', activeFrom: 0, activeTo: 1, tone: 'fluid' },
          ],
        }}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={1.0}
      />,
    );
    expect(thinRotateHtml).toContain('data-zone-label-pill="datum"');
    expect(thinRotateHtml).toContain('y="134"');
    expect(thinRotateHtml).toContain('data-zone-label-pill="street"');
    expect(thinRotateHtml).not.toContain('data-highlight-sweep=');
    expect(thinRotateHtml).toContain('transform="rotate(12.0 500 250)"');
    expect(thinRotateHtml).not.toContain('rotate(68.0');
    // Top SVG label layer: flow particles render BEFORE zone-label-pill="datum"
    expect(thinRotateHtml.indexOf('data-flow-id="f1"')).toBeLessThan(
      thinRotateHtml.indexOf('data-zone-label-pill="datum"'),
    );

    // 3. Narrow gate keeps 68 deg rotation and system-flow iso-block has opaque surface base fill
    const narrowAndSysHtml = renderToStaticMarkup(
      <MotionDiagramView
        diagram={{
          kind: 'chamber-and-barrier',
          tone: 'light',
          zones: [{ id: 'ch', rect: { x: 80, y: 120, w: 800, h: 300 }, tone: 'ambient' }],
          barriers: [{ id: 'gate', x: 400, y: 200, width: 30, height: 140, motion: 'rotate', fromValue: 0, toValue: 1, startAt: 0, endAt: 1, tone: 'structure' }],
        }}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={1.0}
      />,
    );
    expect(narrowAndSysHtml).toContain('rotate(68.0');

    const sysFlowHtml = renderToStaticMarkup(
      <MotionDiagramView
        diagram={{
          kind: 'system-flow',
          tone: 'light',
          layout: 'horizontal',
          nodes: [
            { id: 'a', label: 'Pump', shape: 'iso-block', slotIndex: 0, stateFrom: 'normal', stateTo: 'active', switchAt: 0.3 },
            { id: 'b', label: 'Drop', shape: 'iso-block', slotIndex: 1, stateFrom: 'normal', stateTo: 'blocked', switchAt: 0.3 },
          ],
          edges: [{ from: 'a', to: 'b', flowActiveFrom: 0, flowActiveTo: 1, tone: 'accent' }],
        }}
        palette={EXPLAINER_IVORY_PALETTE}
        width={1920}
        height={1080}
        progress={0.8}
      />,
    );
    expect(sysFlowHtml).toContain(`fill="${EXPLAINER_IVORY_PALETTE.surface}"`);

    // 4. Active light VisualSkin locks diagram tone='dark' (B2 3:32) to ivory light + sequenced-matrix settles by progress=0.68 (B2 0:30)
    const darkFlipGuardHtml = renderToStaticMarkup(
      <MotionDiagramView
        diagram={{
          kind: 'chamber-and-barrier',
          title: 'Breached in places',
          tone: 'dark',
          zones: [{ id: 'sea', label: 'Sea', rect: { x: 40, y: 120, w: 300, h: 300 }, tone: 'fluid' }],
        }}
        palette={EXPLAINER_IVORY_PALETTE}
        visualSkin="warm-drafting-plate"
        width={1920}
        height={1080}
        progress={0.5}
      />,
    );
    expect(darkFlipGuardHtml).toContain('data-diagram-tone="light"');
    expect(darkFlipGuardHtml).toContain(EXPLAINER_IVORY_PALETTE.bg);

    const polderTradeMatrix: MotionDiagramSpec = {
      kind: 'sequenced-matrix',
      title: "The polder's trade",
      tone: 'light',
      variant: 'tradeoff-rows',
      columns: [
        { id: 'gain', label: 'Gain', tone: 'fluid' },
        { id: 'cost', label: 'Cost', tone: 'danger' },
      ],
      rows: [
        { label: 'Land', revealAt: 0.15, cells: [{ text: 'Dry' }, { text: 'Embanked' }] },
        { label: 'Drainage', revealAt: 0.45, cells: [{ text: 'Pumped' }, { text: 'Active' }] },
        { label: 'Dependence', revealAt: 0.85, cells: [{ text: 'Safe' }, { text: 'Permanent' }] },
      ],
    };
    const matrixMid = renderToStaticMarkup(
      <MotionDiagramView
        diagram={polderTradeMatrix}
        palette={EXPLAINER_IVORY_PALETTE}
        visualSkin="warm-drafting-plate"
        width={1920}
        height={1080}
        progress={0.68}
      />,
    );
    expect(matrixMid).not.toContain('data-row-opacity="0.00"');
    expect(matrixMid.match(/data-row-opacity="1\.00"/g)).toHaveLength(3);
  });
});
