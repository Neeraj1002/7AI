import { describe, expect, it } from 'vitest';
import { EditorialCardSpecSchema } from '../editorial-cards/types';
import {
  EXPLAINER_IVORY_PALETTE,
  REMOTION_VIDEO_FPS,
  resolveExplainerPalette,
} from './types';
import { buildProjectedVectorMapLayers } from './map-geometry';
import {
  allocateSceneFrames,
  buildCaptionCuesForFrames,
  buildSpeechWindows,
  computeBedVolumeAtFrame,
  computeFocalFramingTransform,
  computeMapViewport,
  fitFontSize,
  layoutMapLabels,
  projectToMapViewport,
  resolveSceneSequenceFrames,
  resolveMotionDiagramPhaseTimes,
  resolveSfxCueFrames,
  resolveStatChartMaxValue,
  resolveVideoClipTiming,
  shouldCrossfadeSceneTransition,
  shouldShowRegionalLocator,
} from './math';

describe('remotion math & layout', () => {
  it('allocates exact cumulative frames without drift', () => {
    const endSecs = [2.59, 7.114, 9.871, 12.735, 20.01, 25.604, 166.7];
    const frames = allocateSceneFrames(endSecs, REMOTION_VIDEO_FPS);
    const total = frames.reduce((a, b) => a + b, 0);
    expect(total).toBe(Math.round(166.7 * REMOTION_VIDEO_FPS));
    expect(frames.every((f) => f >= 1)).toBe(true);
  });

  it('computes focal-aware framing transforms without exposing edges', () => {
    const hold = computeFocalFramingTransform({
      frame: 15,
      durationInFrames: 90,
      fps: 30,
      move: 'hold',
      focalBox: { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.3 },
    });
    expect(hold).toEqual({ scale: 1, translateXPct: 0, translateYPct: 0 });

    const pushEnd = computeFocalFramingTransform({
      frame: 89,
      durationInFrames: 90,
      fps: 30,
      move: 'push-in',
      focalBox: { x0: 0.1, y0: 0.1, x1: 0.3, y1: 0.3 },
    });
    expect(pushEnd.scale).toBeCloseTo(1.16, 2);
    const maxAllowedShiftPct = ((pushEnd.scale - 1) / 2) * 100 + 0.01;
    expect(Math.abs(pushEnd.translateXPct)).toBeLessThanOrEqual(maxAllowedShiftPct);
    expect(Math.abs(pushEnd.translateYPct)).toBeLessThanOrEqual(maxAllowedShiftPct);
    // Upper-left focal point shifts image right & down (positive translate)
    expect(pushEnd.translateXPct).toBeGreaterThan(0);
    expect(pushEnd.translateYPct).toBeGreaterThan(0);

    const panR0 = computeFocalFramingTransform({
      frame: 0,
      durationInFrames: 90,
      fps: 30,
      move: 'pan-right',
    });
    const panR1 = computeFocalFramingTransform({
      frame: 89,
      durationInFrames: 90,
      fps: 30,
      move: 'pan-right',
    });
    expect(panR0.translateXPct).toBeGreaterThan(panR1.translateXPct);

    const punchBefore = computeFocalFramingTransform({
      frame: 10,
      durationInFrames: 90,
      fps: 30,
      move: 'reveal-punch',
      disclosureOffsetMs: 1200,
    });
    const punchAfter = computeFocalFramingTransform({
      frame: 75,
      durationInFrames: 90,
      fps: 30,
      move: 'reveal-punch',
      disclosureOffsetMs: 1200,
    });
    expect(punchBefore.scale).toBeCloseTo(1.02, 2);
    expect(punchAfter.scale).toBeGreaterThan(1.1);
  });

  it('auto-zooms regional map-route viewport so local waypoints never collapse', () => {
    const waypoints = [
      { label: 'Basin Center', lat: 19.43, lon: -99.13, highlight: true },
      { label: 'East Marsh', lat: 19.48, lon: -99.0 },
      { label: 'North Outlet', lat: 19.95, lon: -99.15 },
    ];
    const bounds = computeMapViewport(waypoints, 1400, 700);
    expect(bounds.maxLat - bounds.minLat).toBeLessThan(2.0);
    expect(bounds.maxLon - bounds.minLon).toBeLessThan(4.0);
    expect(bounds.scaleBarKm).toBeGreaterThan(0);
    expect(bounds.scaleBarPx).toBeGreaterThanOrEqual(70);

    const pts = waypoints.map((w) => projectToMapViewport(w.lat, w.lon, bounds));
    const dist01 = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    const dist02 = Math.hypot(pts[2].x - pts[0].x, pts[2].y - pts[0].y);
    expect(dist01).toBeGreaterThan(60);
    expect(dist02).toBeGreaterThan(250);
  });

  it('places clustered map-route labels without pairwise overlaps or border clipping', () => {
    const waypoints = [
      { label: 'Alpha Basin Point', lat: 19.43, lon: -99.13 },
      { label: 'Beta Marsh Sector', lat: 19.45, lon: -99.02 },
      { label: 'Gamma Outflow Gate', lat: 19.9, lon: -99.15 },
      { label: 'Delta River Outlet', lat: 20.06, lon: -99.34 },
    ];
    const w = 1400;
    const h = 700;
    const bounds = computeMapViewport(waypoints, w, h);
    const pts = waypoints.map((wp) => ({
      ...projectToMapViewport(wp.lat, wp.lon, bounds),
      label: wp.label,
    }));
    const labels = layoutMapLabels({
      points: pts,
      viewportWidth: w,
      viewportHeight: h,
      fontSizePx: 23,
      safePadPx: 20,
    });

    expect(labels).toHaveLength(4);
    for (let i = 0; i < labels.length; i += 1) {
      const a = labels[i];
      expect(a.boxX).toBeGreaterThanOrEqual(20);
      expect(a.boxY).toBeGreaterThanOrEqual(20);
      expect(a.boxX + a.boxW).toBeLessThanOrEqual(w - 20);
      expect(a.boxY + a.boxH).toBeLessThanOrEqual(h - 20);

      for (let j = i + 1; j < labels.length; j += 1) {
        const b = labels[j];
        const overlaps =
          a.boxX < b.boxX + b.boxW &&
          a.boxX + a.boxW > b.boxX &&
          a.boxY < b.boxY + b.boxH &&
          a.boxY + a.boxH > b.boxY;
        expect(overlaps).toBe(false);
      }
    }
  });

  it('scales long headlines down instead of clipping mid-phrase', () => {
    const small = fitFontSize({
      text: 'Sinking rate versus cumulative century-scale subsidence drop across measured zones',
      maxWidthPx: 600,
      maxLines: 2,
      baseFontPx: 48,
      minFontPx: 20,
    });
    expect(small).toBeLessThan(48);
    expect(small).toBeGreaterThanOrEqual(20);
  });

  it('builds speech ducking windows and modulates bed volume smoothly', () => {
    const words = [
      { text: 'First', startMs: 1000, endMs: 1300 },
      { text: 'sentence', startMs: 1320, endMs: 1800 },
      { text: 'after', startMs: 5000, endMs: 5400 },
    ];
    const windows = buildSpeechWindows(words, 0.45);
    expect(windows).toHaveLength(2);

    const openVol = computeBedVolumeAtFrame({
      frame: 10, // ~0.33s (before first word at 1.0s)
      fps: 30,
      bedGainDb: -15,
      narrationDurationSec: 10,
      totalDurationSec: 10.7,
      speechWindows: windows,
    });
    const speechVol = computeBedVolumeAtFrame({
      frame: 42, // 1.4s (during first speech window)
      fps: 30,
      bedGainDb: -15,
      narrationDurationSec: 10,
      totalDurationSec: 10.7,
      speechWindows: windows,
    });
    const tailEndVol = computeBedVolumeAtFrame({
      frame: 321, // 10.7s (end of tail)
      fps: 30,
      bedGainDb: -15,
      narrationDurationSec: 10,
      totalDurationSec: 10.7,
      speechWindows: windows,
    });

    expect(openVol).toBeGreaterThan(speechVol);
    expect(tailEndVol).toBe(0);
  });

  it('converts SRT cues to frame windows and defaults to warm ivory palette', () => {
    const cues = buildCaptionCuesForFrames(
      [{ startMs: 1000, endMs: 2500, lines: ['Line one', 'Line two'] }],
      30,
    );
    expect(cues).toEqual([{ startFrame: 30, endFrame: 75, lines: ['Line one', 'Line two'] }]);

    const pal = resolveExplainerPalette(null);
    expect(pal).toEqual(EXPLAINER_IVORY_PALETTE);
    expect(pal.bg).toBe('#F6F2E9');
  });

  it('validates all 8 editorial card schema variants cleanly', () => {
    const specs = [
      { kind: 'chapter-slate', chapterNumber: 1, title: 'System Overview' },
      { kind: 'place-date-lower-third', place: 'Station Alpha', date: '1924' },
      { kind: 'quote-highlight', quote: 'Measurements confirmed the shift.', highlightSpan: 'confirmed' },
      { kind: 'prompt-output', labelA: 'Input', textA: 'Before', labelB: 'Result', textB: 'After' },
      {
        kind: 'timeline',
        items: [
          { marker: '1920', label: 'First survey' },
          { marker: '1980', label: 'Deep bore', highlight: true },
        ],
      },
      {
        kind: 'map-route',
        waypoints: [{ label: 'Station A', lat: 19.4, lon: -99.1 }],
      },
      {
        kind: 'stat-chart',
        title: 'Rate vs. Total',
        items: [
          { label: 'Annual', value: 50, displayValue: '50 cm' },
          { label: 'Total', value: 1000, displayValue: '10 m', highlight: true },
        ],
      },
      {
        kind: 'split-compare',
        left: { badge: 'Old', heading: 'Gravity', body: 'Sloped canal' },
        right: { badge: 'New', heading: 'Pumped', body: 'Deep tunnel', tone: 'accent' },
      },
    ];
    for (const s of specs) {
      expect(() => EditorialCardSpecSchema.parse(s)).not.toThrow();
    }
  });

  it('projects offline Natural Earth land and border geometry for coastal and continental regions', () => {
    const coastalBounds = computeMapViewport(
      [
        { lat: 43.2, lon: -8.4 },
        { lat: 43.6, lon: -7.6 },
      ],
      1400,
      700,
    );
    const coastal = buildProjectedVectorMapLayers(coastalBounds);
    expect(coastal.landPaths.length).toBeGreaterThan(0);
    expect(coastal.hasCoastlineInView).toBe(true);

    const regionalBounds = computeMapViewport(
      [
        { lat: 47.0, lon: 6.0 },
        { lat: 51.0, lon: 14.0 },
      ],
      1400,
      700,
    );
    const regional = buildProjectedVectorMapLayers(regionalBounds);
    expect(regional.landPaths.length).toBeGreaterThan(0);
    expect(regional.borderPaths.length).toBeGreaterThan(0);

    const overviewBounds = computeMapViewport(
      [{ lat: 40.4, lon: -3.7 }],
      248,
      152,
      { minLatSpanDeg: 18, minLonSpanDeg: 24 },
    );
    const overview = buildProjectedVectorMapLayers(overviewBounds);
    expect(overview.landPaths.length).toBeGreaterThan(0);
    expect(overview.hasCoastlineInView).toBe(true);
  });

  it('computes overlap sequence frames, video-clip playbackRate stretch, and SFX cue frame duration', () => {
    const seqFrames = resolveSceneSequenceFrames({ frameCount: 160, trailingOverlapFrames: 5 });
    expect(seqFrames).toBe(165);

    // 4.0s (or 3.87s probed) generative clip inside 5.5s seqFrames slows smoothly without looping
    const stretched = resolveVideoClipTiming({
      visualKind: 'video-clip',
      seqFrames,
      fps: 30,
      clipDurationSec: 3.87,
    });
    expect(stretched.clipFrames).toBe(116);
    expect(stretched.needsLoop).toBe(false);
    expect(stretched.playbackRate).toBeCloseTo(116 / 165, 4);
    expect(stretched.playbackRate).toBeGreaterThanOrEqual(0.7);

    // Falls back to loop only if scene exceeds clipFrames / 0.70 or if stock-clip B-roll
    const tooLong = resolveVideoClipTiming({
      visualKind: 'video-clip',
      seqFrames: 185,
      fps: 30,
      clipDurationSec: 4.0,
    });
    expect(tooLong.needsLoop).toBe(true);
    expect(tooLong.playbackRate).toBe(1);

    const stockBroll = resolveVideoClipTiming({
      visualKind: 'stock-clip',
      seqFrames: 165,
      fps: 30,
      clipDurationSec: 4.0,
    });
    expect(stockBroll.needsLoop).toBe(true);
    expect(stockBroll.playbackRate).toBe(1);

    // Honors actual SFX cue durations instead of capping at 1.5s
    expect(resolveSfxCueFrames(2.4, 30)).toBe(72);
    expect(resolveSfxCueFrames(0.5, 30)).toBe(15);
    expect(resolveSfxCueFrames(undefined, 30)).toBe(45);
  });

  it('forces regionalLocator inset on narrow coastal zooms and anchors percentage charts to 100', () => {
    // Tight sub-4-degree span even with coastline in view triggers regionalLocator
    expect(
      shouldShowRegionalLocator(
        { minLat: 8.8, maxLat: 9.6, minLon: -80.1, maxLon: -79.4 },
        { hasCoastlineInView: true, borderPaths: ['M0,0 L10,10'] },
      ),
    ).toBe(true);
    // Broad multi-degree coastal/border span does not force locator
    expect(
      shouldShowRegionalLocator(
        { minLat: 45.0, maxLat: 52.0, minLon: 4.0, maxLon: 16.0 },
        { hasCoastlineInView: true, borderPaths: ['M0,0 L10,10'] },
      ),
    ).toBe(false);

    // Percentage stat charts anchor maxVal to 100 when values <= 100
    expect(
      resolveStatChartMaxValue({
        unit: '%',
        items: [
          { value: 26, displayValue: '26%' },
          { value: 50, displayValue: '>50%' },
        ],
      }),
    ).toBe(100);
    expect(
      resolveStatChartMaxValue({
        unit: 'cm/yr',
        items: [
          { value: 12, displayValue: '12 cm/yr' },
          { value: 45, displayValue: '45 cm/yr' },
        ],
      }),
    ).toBe(45);
  });

  it('honors hard cuts and prevents editorial-card crossfade ghosting', () => {
    expect(
      shouldCrossfadeSceneTransition(
        { visualKind: 'ai-still', transitionOut: 'cut' },
        { sceneIndex: 2, visualKind: 'ai-still' },
      ),
    ).toBe(false);
    expect(
      shouldCrossfadeSceneTransition(
        { visualKind: 'editorial-card', transitionOut: 'cross-dissolve' },
        { sceneIndex: 3, visualKind: 'ai-still' },
      ),
    ).toBe(false);
    expect(
      shouldCrossfadeSceneTransition(
        { visualKind: 'ai-still', transitionOut: 'cross-dissolve' },
        { sceneIndex: 4, visualKind: 'editorial-card' },
      ),
    ).toBe(false);
    expect(
      shouldCrossfadeSceneTransition(
        { visualKind: 'ai-still', transitionOut: 'cross-dissolve' },
        { sceneIndex: 5, visualKind: 'ai-still' },
      ),
    ).toBe(true);
    expect(
      shouldCrossfadeSceneTransition(
        { visualKind: 'motion-diagram', transitionOut: 'cross-dissolve' },
        { sceneIndex: 6, visualKind: 'ai-still' },
      ),
    ).toBe(false);
    expect(
      shouldCrossfadeSceneTransition(
        { visualKind: 'ai-still', transitionOut: 'cross-dissolve' },
        { sceneIndex: 7, visualKind: 'motion-diagram' },
      ),
    ).toBe(false);

    const lockedPhases = resolveMotionDiagramPhaseTimes({
      phases: [
        { id: 'a', label: 'Start', atFraction: 0.2, triggerPhrase: 'valve opens' },
        { id: 'b', label: 'End', atFraction: 0.8, triggerPhrase: 'unmatched phrase' },
      ],
      startSec: 10,
      endSec: 20,
      words: [
        { text: 'The', startMs: 10200, endMs: 10400 },
        { text: 'valve', startMs: 13500, endMs: 13800 },
        { text: 'opens', startMs: 13850, endMs: 14200 },
      ],
    });
    expect(lockedPhases[0].resolvedAtFraction).toBeCloseTo(0.35, 3);
    expect(lockedPhases[1].resolvedAtFraction).toBeCloseTo(0.8, 3);
  });
});
