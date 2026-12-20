import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FOUR_DOMAIN_STRESS_FIXTURES } from '../../motion-diagrams/__fixtures__/four-domain-stress';
import { validateMotionDiagramLayout } from '../../motion-diagrams';
import {
  encodeTestPngRgba,
  runRemotionMotionDiagramReadcheck,
  verifyRenderedMotionDiagramFrames,
} from '../render-qa';
import { EXPLAINER_IVORY_PALETTE } from '../types';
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
    expect(dg0).toContain('data-barrier-val="0.00" transform="translate(0, -140.0)"');
    expect(dg1).toContain('data-barrier-val="1.00" transform="translate(0, 0.0)"');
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
});
