import {
  CARD_DIMENSIONS,
  MAX_READING_WPS,
  MIN_PHONE_360_BODY_PX,
  MIN_PHONE_360_HEADING_PX,
  boxesOverlap,
  computeMainCardBox,
  countWordsInText,
  effectivePhone360Px,
  getCardSafeZones,
  wrapWordsDeterministic,
} from '../editorial-cards/layout';
import { fitFontSize } from '../remotion/math';
import type { CardBox, CardFormat } from '../editorial-cards/types';
import {
  MOTION_DIAGRAM_WORKSPACE,
  type ChamberBarrier,
  type ChamberZone,
  type DetailLoupeSpec,
  type MotionDiagramCameraBox,
  type MotionDiagramSpec,
  type SystemFlowNode,
} from './types';

type ObstacleEntry = {
  sourceId: string;
  label: string;
  box: CardBox;
  isBarrierOrRotor?: boolean;
  isStructureZone?: boolean;
};

function computeChamberBarrierSweepBoxes(
  b: ChamberBarrier,
  geometry: MotionDiagramPlateGeometry,
): CardBox[] {
  const boxes: CardBox[] = [projectLogicalRect({ x: b.x, y: b.y, w: b.width, h: b.height }, geometry)];
  const minVal = Math.min(b.fromValue, b.toValue);
  const maxVal = Math.max(b.fromValue, b.toValue);
  if (b.motion === 'slide-y') {
    const shift = Math.min(140, b.height);
    const dyMin = -((1 - minVal) * shift);
    const dyMax = -((1 - maxVal) * shift);
    const topY = Math.max(0, b.y + dyMin);
    const bottomY = b.y + dyMax + b.height;
    boxes.push(
      projectLogicalRect(
        { x: b.x, y: topY, w: b.width, h: Math.max(1, bottomY - topY) },
        geometry,
      ),
    );
  } else if (b.motion === 'slide-x') {
    const shift = Math.min(140, b.width);
    const dxMin = -((1 - minVal) * shift);
    const dxMax = -((1 - maxVal) * shift);
    const leftX = Math.max(0, b.x + dxMin);
    const rightX = b.x + dxMax + b.width;
    boxes.push(
      projectLogicalRect(
        { x: leftX, y: b.y, w: Math.max(1, rightX - leftX), h: b.height },
        geometry,
      ),
    );
  } else if (b.motion === 'rotate') {
    const maxDeg =
      b.width > b.height * 4
        ? Math.min(12, b.maxDegrees ?? 12)
        : (b.maxDegrees ?? 68);
    const px = b.x + b.width / 2;
    const py = b.y;
    const corners: Array<[number, number]> = [
      [b.x, b.y],
      [b.x + b.width, b.y],
      [b.x + b.width, b.y + b.height],
      [b.x, b.y + b.height],
    ];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const steps = 4;
    for (let si = 0; si <= steps; si += 1) {
      const val = minVal + ((maxVal - minVal) * si) / steps;
      const rad = (val * maxDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      for (const [cx, cy] of corners) {
        const dx = cx - px;
        const dy = cy - py;
        const rx = px + dx * cos - dy * sin;
        const ry = py + dx * sin + dy * cos;
        minX = Math.min(minX, rx);
        minY = Math.min(minY, ry);
        maxX = Math.max(maxX, rx);
        maxY = Math.max(maxY, ry);
      }
    }
    boxes.push(
      projectLogicalRect(
        {
          x: Math.max(0, minX),
          y: Math.max(0, minY),
          w: Math.max(1, maxX - Math.max(0, minX)),
          h: Math.max(1, maxY - Math.max(0, minY)),
        },
        geometry,
      ),
    );
  }
  return boxes;
}

function collectCorridorBlockerBoxes(
  diagram: Extract<MotionDiagramSpec, { kind: 'corridor-motion' }>,
  geometry: MotionDiagramPlateGeometry,
): Array<{ label: string; box: CardBox }> {
  const hasSteps = Boolean(diagram.steps?.length);
  const laneAreaH = hasSteps ? MOTION_DIAGRAM_WORKSPACE.height - 96 : MOTION_DIAGRAM_WORKSPACE.height;
  const out: Array<{ label: string; box: CardBox }> = [];
  for (const bl of diagram.blockers ?? []) {
    const lane = diagram.lanes.find((l) => l.id === bl.laneId) ?? diagram.lanes[0];
    if (!lane) continue;
    const isHoriz = lane.orientation === 'horizontal';
    const hasEdgeLabels = Boolean(lane.startEdgeLabel || lane.endEdgeLabel);
    const horizPad = hasEdgeLabels ? 135 : 60;
    const vertPad = hasEdgeLabels ? 72 : 45;
    const laneW = isHoriz
      ? MOTION_DIAGRAM_WORKSPACE.width - horizPad * 2
      : lane.widthFraction * MOTION_DIAGRAM_WORKSPACE.width;
    const laneH = isHoriz ? lane.widthFraction * laneAreaH : laneAreaH - vertPad * 2;
    const laneX = isHoriz
      ? horizPad
      : lane.centerFraction * MOTION_DIAGRAM_WORKSPACE.width - laneW / 2;
    const laneY = isHoriz ? lane.centerFraction * laneAreaH - laneH / 2 : vertPad;
    const bx = isHoriz ? laneX + bl.positionProgress * laneW : laneX + laneW / 2;
    const by = isHoriz ? laneY + laneH / 2 : laneY + bl.positionProgress * laneH;
    const logicalBox = isHoriz
      ? { x: Math.max(0, bx - 18), y: laneY, w: 36, h: laneH }
      : { x: laneX, y: Math.max(0, by - 18), w: laneW, h: 36 };
    out.push({
      label: `blocker "${bl.label ?? bl.id}"`,
      box: projectLogicalRect(logicalBox, geometry),
    });
  }
  return out;
}

export function clampCameraBox(box: MotionDiagramCameraBox): MotionDiagramCameraBox {
  const w = Math.max(260, Math.min(MOTION_DIAGRAM_WORKSPACE.width, box.w));
  const h = Math.max(146, Math.min(MOTION_DIAGRAM_WORKSPACE.height, box.h));
  const x = Math.max(0, Math.min(MOTION_DIAGRAM_WORKSPACE.width - w, box.x));
  const y = Math.max(0, Math.min(MOTION_DIAGRAM_WORKSPACE.height - h, box.y));
  return { x, y, w, h };
}

export type DetailLoupeLayoutResult =
  | {
      ok: true;
      circleBox: CardBox;
      labelBox?: CardBox;
      resolvedRadiusPx: number;
    }
  | {
      ok: false;
      reason: string;
    };

export function extractMotionDiagramPrimitiveBoxes(
  diagram: MotionDiagramSpec,
  geometry: MotionDiagramPlateGeometry,
  format: CardFormat,
): CardBox[] {
  const isLong = format === 'long';
  const boxes: CardBox[] = [];

  switch (diagram.kind) {
    case 'chamber-and-barrier': {
      for (const z of diagram.zones) {
        boxes.push(zonePixelBoundingBox(z, geometry));
      }
      for (const lv of diagram.levels ?? []) {
        boxes.push(
          projectLogicalRect(
            { x: lv.x, y: Math.max(0, lv.yBase - lv.maxHeight), w: lv.width, h: lv.maxHeight },
            geometry,
          ),
        );
      }
      for (const b of diagram.barriers ?? []) {
        boxes.push(...computeChamberBarrierSweepBoxes(b, geometry));
      }
      for (const r of diagram.rotors ?? []) {
        const center = projectLogicalPoint(r.cx, r.cy, geometry);
        const rPx = Math.round(r.radius * Math.min(geometry.scaleX, geometry.scaleY));
        boxes.push({
          x: center.x - rPx,
          y: center.y - rPx,
          width: rPx * 2,
          height: rPx * 2,
        });
      }
      for (const fl of diagram.flows ?? []) {
        if (fl.points.length === 0) continue;
        const xs = fl.points.map((p) => p[0]);
        const ys = fl.points.map((p) => p[1]);
        const minX = Math.max(0, Math.min(...xs) - 12);
        const minY = Math.max(0, Math.min(...ys) - 12);
        const maxX = Math.min(MOTION_DIAGRAM_WORKSPACE.width, Math.max(...xs) + 12);
        const maxY = Math.min(MOTION_DIAGRAM_WORKSPACE.height, Math.max(...ys) + 12);
        boxes.push(
          projectLogicalRect(
            { x: minX, y: minY, w: Math.max(24, maxX - minX), h: Math.max(24, maxY - minY) },
            geometry,
          ),
        );
      }
      break;
    }
    case 'system-flow': {
      const centers = resolveSystemFlowNodeCenters(diagram.layout, diagram.nodes);
      const centerMap = new Map(centers.map((c) => [c.id, c]));
      const nodeW = Math.round((isLong ? 170 : 145) * geometry.scaleX);
      for (const node of diagram.nodes) {
        const c = centerMap.get(node.id);
        if (!c) continue;
        const pt = projectLogicalPoint(c.x, c.y, geometry);
        const nodeH = Math.round((node.sublabel ? 100 : 78) * geometry.scaleY);
        boxes.push({
          x: Math.round(pt.x - nodeW / 2),
          y: Math.round(pt.y - nodeH / 2),
          width: nodeW,
          height: nodeH,
        });
      }
      for (const edge of diagram.edges) {
        const from = centerMap.get(edge.from);
        const to = centerMap.get(edge.to);
        if (!from || !to) continue;
        const p1 = projectLogicalPoint(from.x, from.y, geometry);
        const p2 = projectLogicalPoint(to.x, to.y, geometry);
        const minX = Math.min(p1.x, p2.x) - 16;
        const minY = Math.min(p1.y, p2.y) - (edge.curved ? 54 : 16);
        boxes.push({
          x: Math.round(minX),
          y: Math.round(minY),
          width: Math.max(24, Math.round(Math.abs(p2.x - p1.x) + 32)),
          height: Math.max(24, Math.round(Math.abs(p2.y - p1.y) + (edge.curved ? 70 : 32))),
        });
      }
      break;
    }
    case 'dynamic-chart': {
      const ws = geometry.workspaceBox;
      if (diagram.mode === 'stacked-threshold' && diagram.columns) {
        const cols = diagram.columns;
        const colSpan = ws.width / Math.max(1, cols.length);
        const barW = Math.max(48, Math.round(colSpan * 0.56));
        const chartH = Math.max(120, ws.height - 110);
        for (let ci = 0; ci < cols.length; ci += 1) {
          const cx = ws.x + colSpan * (ci + 0.5);
          boxes.push({
            x: Math.round(cx - barW / 2),
            y: Math.round(ws.y + 34),
            width: barW,
            height: chartH,
          });
        }
      } else if (diagram.mode === 'counter-gauge' && diagram.counters) {
        const count = Math.max(1, diagram.counters.length);
        const cellW = ws.width / count;
        for (let ci = 0; ci < count; ci += 1) {
          boxes.push({
            x: Math.round(ws.x + cellW * ci + 16),
            y: Math.round(ws.y + 24),
            width: Math.max(64, Math.round(cellW - 32)),
            height: Math.max(80, Math.round(ws.height - 48)),
          });
        }
      } else {
        boxes.push({
          x: Math.round(ws.x + 50),
          y: Math.round(ws.y + 24),
          width: Math.max(120, Math.round(ws.width - 100)),
          height: Math.max(100, Math.round(ws.height - 64)),
        });
      }
      break;
    }
    case 'corridor-motion': {
      const ws = geometry.workspaceBox;
      for (const lane of diagram.lanes) {
        if (lane.orientation === 'horizontal') {
          const cy = ws.y + lane.centerFraction * ws.height;
          const h = Math.max(36, Math.round(lane.widthFraction * ws.height));
          boxes.push({ x: ws.x, y: Math.round(cy - h / 2), width: ws.width, height: h });
        } else {
          const cx = ws.x + lane.centerFraction * ws.width;
          const w = Math.max(36, Math.round(lane.widthFraction * ws.width));
          boxes.push({ x: Math.round(cx - w / 2), y: ws.y, width: w, height: ws.height });
        }
      }
      break;
    }
    case 'sequenced-matrix': {
      boxes.push({ ...geometry.workspaceBox });
      break;
    }
    default: {
      const _exhaustive: never = diagram;
      return _exhaustive;
    }
  }
  return boxes;
}

export function validateDetailLoupeLayout(
  loupe: DetailLoupeSpec,
  options: {
    format: CardFormat;
    width?: number;
    height?: number;
    captionsEnabled?: boolean;
    hasHeaderTitle?: boolean;
    diagram?: MotionDiagramSpec;
  },
): DetailLoupeLayoutResult {
  const base = CARD_DIMENSIONS[options.format];
  const width = options.width ?? base.width;
  const height = options.height ?? base.height;
  const scale = Math.min(width / 1920, height / 1080);
  const resolvedRadiusPx = Math.round((loupe.radiusPx ?? 150) * scale);
  const cx = Math.round(loupe.cxPct * width);
  const cy = Math.round(loupe.cyPct * height);

  const circleBox: CardBox = {
    x: cx - resolvedRadiusPx,
    y: cy - resolvedRadiusPx,
    width: resolvedRadiusPx * 2,
    height: resolvedRadiusPx * 2,
  };

  if (
    circleBox.x < 12 ||
    circleBox.x + circleBox.width > width - 12 ||
    circleBox.y < 12 ||
    circleBox.y + circleBox.height > height - 12
  ) {
    return { ok: false, reason: 'detailLoupe circle extends outside viewport safe margins' };
  }

  const zones = getCardSafeZones({
    width,
    height,
    format: options.format,
    captionsEnabled: options.captionsEnabled,
  });

  const checkSafe = (box: CardBox, part: string): string | null => {
    if (boxesOverlap(box, zones.topControlBand) || boxesOverlap(box, zones.bottomControlBand)) {
      return `detailLoupe ${part} overlaps player control safe zone`;
    }
    if (zones.captionBand && boxesOverlap(box, zones.captionBand)) {
      return `detailLoupe ${part} overlaps caption safe zone`;
    }
    if (zones.hookBand && boxesOverlap(box, zones.hookBand)) {
      return `detailLoupe ${part} overlaps hook safe zone`;
    }
    return null;
  };

  const circleSafeErr = checkSafe(circleBox, 'circle');
  if (circleSafeErr) return { ok: false, reason: circleSafeErr };

  const effectiveHasHeader =
    options.hasHeaderTitle ?? Boolean(options.diagram?.title?.trim() || options.diagram?.subtitle?.trim());
  if (effectiveHasHeader && circleBox.y < (options.format === 'long' ? 140 : 110)) {
    return { ok: false, reason: 'detailLoupe circle overlaps diagram header title band' };
  }

  const anchorPxX = loupe.anchorX * width;
  const anchorPxY = loupe.anchorY * height;
  const anchorDist = Math.hypot(cx - anchorPxX, cy - anchorPxY);
  if (anchorDist < resolvedRadiusPx * 0.55) {
    return {
      ok: false,
      reason: `detailLoupe center is too close to anchor (${anchorDist.toFixed(0)}px < ${(resolvedRadiusPx * 0.55).toFixed(0)}px)`,
    };
  }

  if (options.diagram) {
    const geometry = computeMotionDiagramPlateGeometry(options.diagram, options.format, { width, height });
    const primitiveBoxes = extractMotionDiagramPrimitiveBoxes(options.diagram, geometry, options.format);
    const pad = Math.round(14 * scale);
    const hitsPrimitive = primitiveBoxes.some(
      (b) =>
        anchorPxX >= b.x - pad &&
        anchorPxX <= b.x + b.width + pad &&
        anchorPxY >= b.y - pad &&
        anchorPxY <= b.y + b.height + pad,
    );
    if (!hitsPrimitive) {
      return {
        ok: false,
        reason: 'detailLoupe anchor does not land inside any rendered motion-diagram primitive',
      };
    }
  }

  let labelBox: CardBox | undefined;
  if (loupe.label?.trim()) {
    const labelW = Math.round(Math.min(340 * scale, Math.max(100 * scale, loupe.label.trim().length * 14 * scale + 28 * scale)));
    const labelH = Math.round(36 * scale);
    labelBox = {
      x: Math.round(cx - labelW / 2),
      y: circleBox.y + circleBox.height + Math.round(10 * scale),
      width: labelW,
      height: labelH,
    };
    if (labelBox.y + labelBox.height > height - 12) {
      return { ok: false, reason: 'detailLoupe label extends below viewport safe margin' };
    }
    const labelSafeErr = checkSafe(labelBox, 'label');
    if (labelSafeErr) return { ok: false, reason: labelSafeErr };
  }

  if (options.diagram) {
    const geometry = computeMotionDiagramPlateGeometry(options.diagram, options.format, { width, height });
    const collected = collectDiagramLabelsAndObstacles(options.diagram, geometry, options.format);
    const obstructions: Array<{ label: string; box: CardBox }> = [
      ...collected.labelEntries.map((e) => ({ label: `label "${e.id}"`, box: e.box })),
      ...collected.obstacleBoxes
        .filter((o) => o.isBarrierOrRotor)
        .map((o) => ({ label: `barrier "${o.label}"`, box: o.box })),
      ...(options.diagram.kind === 'corridor-motion'
        ? collectCorridorBlockerBoxes(options.diagram, geometry)
        : []),
    ];
    for (const obs of obstructions) {
      if (boxesOverlap(circleBox, obs.box)) {
        return { ok: false, reason: `detailLoupe circle overlaps diagram ${obs.label}` };
      }
      if (labelBox && boxesOverlap(labelBox, obs.box)) {
        return { ok: false, reason: `detailLoupe label overlaps diagram ${obs.label}` };
      }
    }
  }

  return {
    ok: true,
    circleBox,
    ...(labelBox && { labelBox }),
    resolvedRadiusPx,
  };
}

export type MotionDiagramLayoutAdjustment = {
  targetId: string;
  kind: 'threshold-nudge';
  dxPx: number;
  dyPx: number;
  reason: string;
};

export type MotionDiagramPlateGeometry = {
  width: number;
  height: number;
  mainBox: CardBox;
  headerHeightPx: number;
  workspaceBox: CardBox;
  scaleX: number;
  scaleY: number;
};

export type MotionDiagramLayoutPlan = {
  ok: true;
  width: number;
  height: number;
  format: CardFormat;
  wordCount: number;
  minReadableSec: number;
  minFontPx: number;
  phone360Px: number;
  boundingBoxes: CardBox[];
  resolvedAdjustments: MotionDiagramLayoutAdjustment[];
  geometry: MotionDiagramPlateGeometry;
};

export type MotionDiagramLayoutError = {
  ok: false;
  reason: string;
  wordCount: number;
  minReadableSec: number;
};

export type MotionDiagramLayoutValidationResult = MotionDiagramLayoutPlan | MotionDiagramLayoutError;

/**
 * Deterministic plate & workspace projection shared identically by
 * `validateMotionDiagramLayout` and the Remotion `<MotionDiagramOverlay>` renderer.
 */
export function computeMotionDiagramPlateGeometry(
  diagram: Pick<MotionDiagramSpec, 'title' | 'subtitle' | 'phases'>,
  format: CardFormat,
  dims?: { width?: number; height?: number },
): MotionDiagramPlateGeometry {
  const base = CARD_DIMENSIONS[format];
  const width = dims?.width ?? base.width;
  const height = dims?.height ?? base.height;
  const mainBox = computeMainCardBox(width, height, format);

  const hasTitle = Boolean(diagram.title?.trim());
  const hasSubtitle = Boolean(diagram.subtitle?.trim());
  const hasPhases = Boolean(diagram.phases && diagram.phases.length > 0);

  const padX = format === 'long' ? 36 : 24;
  const padTop = format === 'long' ? 24 : 20;
  const padBottom = format === 'long' ? 20 : 18;
  const headerHeightPx =
    (hasTitle ? (format === 'long' ? 66 : 54) : 0) +
    (hasSubtitle ? (format === 'long' ? 38 : 32) : 0) +
    (hasPhases ? (format === 'long' ? 50 : 44) : 0) +
    (hasTitle || hasSubtitle || hasPhases ? 14 : 0);

  const workspaceBox: CardBox = {
    x: mainBox.x + padX,
    y: mainBox.y + padTop + headerHeightPx,
    width: Math.max(120, mainBox.width - padX * 2),
    height: Math.max(120, mainBox.height - padTop - padBottom - headerHeightPx),
  };

  return {
    width,
    height,
    mainBox,
    headerHeightPx,
    workspaceBox,
    scaleX: workspaceBox.width / MOTION_DIAGRAM_WORKSPACE.width,
    scaleY: workspaceBox.height / MOTION_DIAGRAM_WORKSPACE.height,
  };
}

export function projectLogicalPoint(
  x: number,
  y: number,
  geometry: MotionDiagramPlateGeometry,
): { x: number; y: number } {
  return {
    x: geometry.workspaceBox.x + x * geometry.scaleX,
    y: geometry.workspaceBox.y + y * geometry.scaleY,
  };
}

export function projectLogicalRect(
  rect: { x: number; y: number; w: number; h: number },
  geometry: MotionDiagramPlateGeometry,
): CardBox {
  return {
    x: Math.round(geometry.workspaceBox.x + rect.x * geometry.scaleX),
    y: Math.round(geometry.workspaceBox.y + rect.y * geometry.scaleY),
    width: Math.round(rect.w * geometry.scaleX),
    height: Math.round(rect.h * geometry.scaleY),
  };
}

export function countMotionDiagramWords(diagram: MotionDiagramSpec): number {
  let count = countWordsInText(diagram.title) + countWordsInText(diagram.subtitle);
  for (const p of diagram.phases ?? []) {
    count += countWordsInText(p.label);
  }

  switch (diagram.kind) {
    case 'chamber-and-barrier':
      for (const z of diagram.zones) count += countWordsInText(z.label) + countWordsInText(z.stampBadge);
      for (const lv of diagram.levels ?? []) count += countWordsInText(lv.threshold?.label);
      for (const b of diagram.barriers ?? []) count += countWordsInText(b.label);
      for (const r of diagram.rotors ?? []) count += countWordsInText(r.label);
      for (const c of diagram.callouts ?? []) count += countWordsInText(c.text);
      for (const d of diagram.dimensions ?? []) count += countWordsInText(d.label);
      return count;
    case 'system-flow':
      for (const n of diagram.nodes) {
        count += countWordsInText(n.label) + countWordsInText(n.sublabel);
      }
      for (const e of diagram.edges) count += countWordsInText(e.label);
      return count;
    case 'dynamic-chart': {
      count += countWordsInText(diagram.threshold?.label);
      count += countWordsInText(diagram.xAxisLabel) + countWordsInText(diagram.yAxisLabel);
      const seenSegLabels = new Set<string>();
      for (const col of diagram.columns ?? []) {
        count += countWordsInText(col.label);
        for (const seg of col.segments) {
          const key = seg.label.trim().toLowerCase();
          if (!seenSegLabels.has(key)) {
            seenSegLabels.add(key);
            count += countWordsInText(seg.label);
          }
        }
      }
      const seenXLabels = new Set<string>();
      for (const s of diagram.series ?? []) {
        count += countWordsInText(s.label);
        for (const pt of s.points) {
          const key = pt.xLabel.trim().toLowerCase();
          if (!seenXLabels.has(key)) {
            seenXLabels.add(key);
            count += countWordsInText(pt.xLabel);
          }
        }
      }
      for (const c of diagram.counters ?? []) {
        count += countWordsInText(c.label) + countWordsInText(c.sublabel);
      }
      return count;
    }
    case 'corridor-motion':
      for (const l of diagram.lanes) {
        count +=
          countWordsInText(l.label) +
          countWordsInText(l.startEdgeLabel) +
          countWordsInText(l.endEdgeLabel);
      }
      for (const b of diagram.bodies) count += countWordsInText(b.label);
      for (const bl of diagram.blockers ?? []) {
        count += countWordsInText(bl.label);
        for (const kf of bl.keyframes) count += countWordsInText(kf.stateLabel);
      }
      for (const st of diagram.steps ?? []) {
        count += countWordsInText(st.marker) + countWordsInText(st.label);
      }
      return count;
    case 'sequenced-matrix':
      for (const col of diagram.columns) {
        count += countWordsInText(col.label) + countWordsInText(col.badge);
      }
      for (const row of diagram.rows) {
        count += countWordsInText(row.label);
        for (const cell of row.cells) count += countWordsInText(cell.text);
      }
      return count;
    default: {
      const _exhaustive: never = diagram;
      return _exhaustive;
    }
  }
}

export function minReadableDiagramSeconds(diagram: MotionDiagramSpec): number {
  const words = countMotionDiagramWords(diagram);
  return Number(Math.max(1.5, words / MAX_READING_WPS).toFixed(2));
}

export function validateMotionDiagramDwell(
  diagram: MotionDiagramSpec,
  durationSeconds: number,
): { ok: boolean; wordCount: number; minReadableSec: number; reason?: string } {
  const wordCount = countMotionDiagramWords(diagram);
  const minReadableSec = minReadableDiagramSeconds(diagram);
  if (durationSeconds + 1e-6 < minReadableSec) {
    return {
      ok: false,
      wordCount,
      minReadableSec,
      reason: `Diagram dwell time ${durationSeconds.toFixed(2)}s is below minimum readable ${minReadableSec.toFixed(2)}s for ${wordCount} words`,
    };
  }
  return { ok: true, wordCount, minReadableSec };
}

function estimateWrappedLabelBox(params: {
  text: string;
  anchorX: number;
  anchorY: number;
  fontPx: number;
  maxCharsPerLine?: number;
  align?: 'center' | 'left' | 'right';
  padX?: number;
  padY?: number;
}): CardBox {
  const padX = params.padX ?? 10;
  const padY = params.padY ?? 6;
  const maxChars = params.maxCharsPerLine ?? 26;
  const wrapped = wrapWordsDeterministic(params.text, maxChars, 3);
  const lines = wrapped.ok ? wrapped.lines : [params.text.trim()];
  const longestLen = lines.reduce((m, l) => Math.max(m, l.length), 1);
  const textW = Math.max(32, Math.ceil(longestLen * params.fontPx * 0.48));
  const width = textW + padX * 2;
  const height = Math.ceil(lines.length * params.fontPx * 1.12) + padY * 2;
  const x =
    params.align === 'left'
      ? params.anchorX
      : params.align === 'right'
        ? params.anchorX - width
        : params.anchorX - width / 2;
  return {
    x: Math.round(x),
    y: Math.round(params.anchorY - height / 2),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function zonePixelBoundingBox(zone: ChamberZone, geometry: MotionDiagramPlateGeometry): CardBox {
  if (zone.rect) {
    return projectLogicalRect(zone.rect, geometry);
  }
  const pts = zone.polygon ?? [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [px, py] of pts) {
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  return projectLogicalRect(
    {
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY),
    },
    geometry,
  );
}

/**
 * Resolves deterministic node positions in normalized `[0..1000, 0..562]` coordinates
 * for `system-flow` diagrams, shared between layout validation and Remotion rendering.
 */
export function resolveSystemFlowNodeCenters(
  layout: 'horizontal' | 'vertical' | 'cycle' | 'hub',
  nodes: ReadonlyArray<SystemFlowNode>,
): Array<{ id: string; x: number; y: number }> {
  const count = nodes.length;
  return nodes.map((node, i) => {
    if (node.position) {
      return { id: node.id, x: node.position[0], y: node.position[1] };
    }
    const idx = node.slotIndex ?? i;
    if (layout === 'horizontal') {
      if (count <= 5) {
        const margin = 105;
        const span = MOTION_DIAGRAM_WORKSPACE.width - margin * 2;
        const x = count === 1 ? 500 : margin + (idx / Math.max(1, count - 1)) * span;
        return { id: node.id, x, y: 270 };
      }
      const cols = Math.ceil(count / 2);
      const row = Math.floor(idx / cols);
      const col = idx % cols;
      const x = 135 + (col / Math.max(1, cols - 1)) * 730;
      const y = row === 0 ? 165 : 385;
      return { id: node.id, x, y };
    }
    if (layout === 'vertical') {
      const margin = 90;
      const span = MOTION_DIAGRAM_WORKSPACE.height - margin * 2;
      const y = count === 1 ? 280 : margin + (idx / Math.max(1, count - 1)) * span;
      return { id: node.id, x: 500, y };
    }
    if (layout === 'hub') {
      if (idx === 0) return { id: node.id, x: 500, y: 281 };
      const spokeTotal = Math.max(1, count - 1);
      const angle = ((idx - 1) / spokeTotal) * Math.PI * 2 - Math.PI / 2;
      return {
        id: node.id,
        x: Math.round(500 + Math.cos(angle) * 320),
        y: Math.round(281 + Math.sin(angle) * 185),
      };
    }
    // cycle
    const angle = (idx / Math.max(1, count)) * Math.PI * 2 - Math.PI / 2;
    return {
      id: node.id,
      x: Math.round(500 + Math.cos(angle) * 310),
      y: Math.round(281 + Math.sin(angle) * 180),
    };
  });
}

type LabelBoxEntry = {
  id: string;
  box: CardBox;
  phaseKey?: string;
};

function collectDiagramLabelsAndObstacles(
  diagram: MotionDiagramSpec,
  geometry: MotionDiagramPlateGeometry,
  format: CardFormat,
): {
  labelEntries: LabelBoxEntry[];
  obstacleBoxes: ObstacleEntry[];
  minFontPx: number;
  errorReason?: string;
} {
  const isLong = format === 'long';
  const bodyBaseFontPx = isLong ? 44 : 32;
  const svgUnitScale = Math.max(0.5, Math.min(geometry.scaleX, geometry.scaleY));
  const svgLabelFontPx = (svgFontSize: number) => Math.max(14, Math.round(svgFontSize * svgUnitScale));
  const labelEntries: LabelBoxEntry[] = [];
  const obstacleBoxes: ObstacleEntry[] = [];
  let minFontPx = bodyBaseFontPx;

  if (diagram.kind === 'chamber-and-barrier') {
    for (const z of diagram.zones) {
      const zBox = zonePixelBoundingBox(z, geometry);
      if (z.tone === 'structure' || z.tone === 'substrate' || z.tone === 'danger') {
        obstacleBoxes.push({
          sourceId: `zone:${z.id}`,
          label: z.label ?? z.id,
          box: {
            x: zBox.x,
            y: zBox.y,
            width: zBox.width,
            height: z.tone === 'structure' ? zBox.height : Math.min(zBox.height, 48),
          },
          isStructureZone: z.tone === 'structure',
        });
      }
      if (z.label) {
        const lWrap = wrapWordsDeterministic(z.label, isLong ? 22 : 16, 2);
        if (!lWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `zone "${z.id}" label: ${lWrap.reason}` };
        }
        const fitted = fitFontSize({
          text: z.label,
          maxWidthPx: Math.max(120, zBox.width - 16),
          maxLines: 2,
          baseFontPx: bodyBaseFontPx,
          minFontPx: 20,
          charWidthFactor: 0.48,
        });
        minFontPx = Math.min(minFontPx, fitted);
        const isThin = Boolean(z.rect && z.rect.h < 32);
        const anchorY = isThin
          ? z.rect!.y < 36
            ? zBox.y + zBox.height + Math.round(16 * geometry.scaleY)
            : Math.max(geometry.workspaceBox.y + 18, zBox.y - Math.round(16 * geometry.scaleY))
          : zBox.y + Math.min(zBox.height / 2, 42);
        const box = estimateWrappedLabelBox({
          text: z.label,
          anchorX: zBox.x + zBox.width / 2,
          anchorY,
          fontPx: svgLabelFontPx(20),
          maxCharsPerLine: 22,
        });
        labelEntries.push({ id: `zone:${z.id}`, box });
      }
      if (z.stampBadge && z.rect) {
        const badgeW = Math.max(88, Math.round(z.stampBadge.length * 8.6 + 24));
        const fitsInsideWidth = z.rect.w >= badgeW + 24 && z.rect.h >= (z.label ? 90 : 48);
        const rawCx = fitsInsideWidth
          ? z.rect.x + z.rect.w - badgeW / 2 - 14
          : z.rect.x + z.rect.w / 2;
        const rawCy = fitsInsideWidth
          ? z.label
            ? z.rect.y + z.rect.h - 24
            : z.rect.y + 24
          : z.rect.y + z.rect.h + 22 <= MOTION_DIAGRAM_WORKSPACE.height - 20
            ? z.rect.y + z.rect.h + 22
            : Math.max(22, z.rect.y - 20);
        const clampedCx = Math.max(badgeW / 2 + 12, Math.min(MOTION_DIAGRAM_WORKSPACE.width - badgeW / 2 - 12, rawCx));
        const clampedCy = Math.max(22, Math.min(MOTION_DIAGRAM_WORKSPACE.height - 20, rawCy));
        const stampBox = projectLogicalRect(
          { x: clampedCx - badgeW / 2, y: clampedCy - 15, w: badgeW, h: 30 },
          geometry,
        );
        labelEntries.push({ id: `stamp:${z.id}`, box: stampBox });
      }
    }

    for (const b of diagram.barriers ?? []) {
      const bBox = projectLogicalRect({ x: b.x, y: b.y, w: b.width, h: b.height }, geometry);
      for (const sweepBox of computeChamberBarrierSweepBoxes(b, geometry)) {
        obstacleBoxes.push({
          sourceId: `barrier:${b.id}`,
          label: b.label ?? b.id,
          box: sweepBox,
          isBarrierOrRotor: true,
        });
      }
      if (b.label) {
        const bWrap = wrapWordsDeterministic(b.label, isLong ? 20 : 14, 2);
        if (!bWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `barrier "${b.id}" label: ${bWrap.reason}` };
        }
        const box = estimateWrappedLabelBox({
          text: b.label,
          anchorX: bBox.x + bBox.width / 2,
          anchorY: Math.max(geometry.workspaceBox.y + 30, bBox.y - 28),
          fontPx: svgLabelFontPx(16),
          maxCharsPerLine: 20,
        });
        labelEntries.push({ id: `barrier:${b.id}`, box });
      }
    }

    for (const r of diagram.rotors ?? []) {
      const center = projectLogicalPoint(r.cx, r.cy, geometry);
      const rPx = Math.round(r.radius * Math.min(geometry.scaleX, geometry.scaleY));
      obstacleBoxes.push({
        sourceId: `rotor:${r.id ?? r.label ?? 'rotor'}`,
        label: r.label ?? r.id ?? 'rotor',
        box: {
          x: center.x - rPx,
          y: center.y - rPx,
          width: rPx * 2,
          height: rPx * 2,
        },
        isBarrierOrRotor: true,
      });
      if (r.label) {
        const rWrap = wrapWordsDeterministic(r.label, isLong ? 20 : 14, 2);
        if (!rWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `rotor label: ${rWrap.reason}` };
        }
        labelEntries.push({
          id: `rotor:${r.id ?? r.label}`,
          box: estimateWrappedLabelBox({
            text: r.label,
            anchorX: center.x,
            anchorY: center.y + rPx + 32,
            fontPx: svgLabelFontPx(16),
            maxCharsPerLine: 20,
          }),
        });
      }
    }

    for (let ci = 0; ci < (diagram.callouts ?? []).length; ci += 1) {
      const c = diagram.callouts![ci];
      const cWrap = wrapWordsDeterministic(c.text, isLong ? 22 : 16, 2);
      if (!cWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `callout[${ci}]: ${cWrap.reason}` };
      }
      const pt = projectLogicalPoint(c.x, c.y, geometry);
      const rawBox = estimateWrappedLabelBox({
        text: c.text,
        anchorX: pt.x,
        anchorY: c.y >= 545 ? geometry.height - 96 : pt.y,
        fontPx: svgLabelFontPx(17),
        maxCharsPerLine: 22,
      });
      labelEntries.push({ id: `callout:${ci}`, box: rawBox });
    }

    for (let di = 0; di < (diagram.dimensions ?? []).length; di += 1) {
      const d = diagram.dimensions![di];
      const dWrap = wrapWordsDeterministic(d.label, isLong ? 24 : 16, 1);
      if (!dWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `dimensions[${di}].label: ${dWrap.reason}` };
      }
      const dx = d.x2 - d.x1;
      const dy = d.y2 - d.y1;
      const len = Math.max(1, Math.hypot(dx, dy));
      const nx = -dy / len;
      const ny = dx / len;
      const off = d.offsetPx ?? 0;
      const midPt = projectLogicalPoint((d.x1 + d.x2) / 2 + nx * off, (d.y1 + d.y2) / 2 + ny * off, geometry);
      const dBox = estimateWrappedLabelBox({
        text: d.label,
        anchorX: midPt.x,
        anchorY: midPt.y,
        fontPx: svgLabelFontPx(14),
        maxCharsPerLine: 24,
        padX: 8,
        padY: 4,
      });
      labelEntries.push({ id: `dimension:${d.id ?? di}`, box: dBox });
    }
  } else if (diagram.kind === 'system-flow') {
    const centers = resolveSystemFlowNodeCenters(diagram.layout, diagram.nodes);
    const centerMap = new Map(centers.map((c) => [c.id, c]));
    const nodeW = Math.round((isLong ? 170 : 145) * geometry.scaleX);
    for (const node of diagram.nodes) {
      const lWrap = wrapWordsDeterministic(node.label, isLong ? 20 : 14, 2);
      if (!lWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `node "${node.id}".label: ${lWrap.reason}` };
      }
      const fitted = fitFontSize({
        text: node.label,
        maxWidthPx: nodeW - 20,
        maxLines: 2,
        baseFontPx: bodyBaseFontPx,
        minFontPx: 20,
        charWidthFactor: 0.48,
      });
      minFontPx = Math.min(minFontPx, fitted);
      if (node.sublabel) {
        const sWrap = wrapWordsDeterministic(node.sublabel, isLong ? 24 : 18, 2);
        if (!sWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `node "${node.id}".sublabel: ${sWrap.reason}` };
        }
      }
      const c = centerMap.get(node.id)!;
      const pt = projectLogicalPoint(c.x, c.y, geometry);
      const nodeH = Math.round((node.sublabel ? 100 : 78) * geometry.scaleY);
      labelEntries.push({
        id: `node:${node.id}`,
        box: { x: Math.round(pt.x - nodeW / 2), y: Math.round(pt.y - nodeH / 2), width: nodeW, height: nodeH },
      });
    }
    for (let ei = 0; ei < diagram.edges.length; ei += 1) {
      const edge = diagram.edges[ei];
      if (!edge.label) continue;
      const eWrap = wrapWordsDeterministic(edge.label, isLong ? 18 : 14, 2);
      if (!eWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `edge[${ei}].label: ${eWrap.reason}` };
      }
      const from = centerMap.get(edge.from);
      const to = centerMap.get(edge.to);
      if (from && to) {
        const mid = projectLogicalPoint(
          (from.x + to.x) / 2,
          (from.y + to.y) / 2 - (edge.curved ? 54 : 46),
          geometry,
        );
        labelEntries.push({
          id: `edge:${ei}`,
          box: estimateWrappedLabelBox({
            text: edge.label,
            anchorX: mid.x,
            anchorY: mid.y,
            fontPx: bodyBaseFontPx,
            maxCharsPerLine: 18,
            padX: 6,
            padY: 4,
          }),
        });
      }
    }
  } else if (diagram.kind === 'dynamic-chart') {
    if (diagram.mode === 'stacked-threshold' && diagram.columns) {
      const cols = diagram.columns;
      const colSpan = geometry.workspaceBox.width / Math.max(1, cols.length);
      for (let ci = 0; ci < cols.length; ci += 1) {
        const col = cols[ci];
        const colWrap = wrapWordsDeterministic(col.label, isLong ? 20 : 14, 2);
        if (!colWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `columns[${ci}].label: ${colWrap.reason}` };
        }
        const cx = geometry.workspaceBox.x + colSpan * (ci + 0.5);
        labelEntries.push({
          id: `col:${ci}`,
          box: estimateWrappedLabelBox({
            text: col.label,
            anchorX: cx,
            anchorY: geometry.workspaceBox.y + geometry.workspaceBox.height - 34,
            fontPx: bodyBaseFontPx,
            maxCharsPerLine: 20,
          }),
        });
        for (let si = 0; si < col.segments.length; si += 1) {
          const seg = col.segments[si];
          const sWrap = wrapWordsDeterministic(seg.label, isLong ? 20 : 14, 2);
          if (!sWrap.ok) {
            return {
              labelEntries,
              obstacleBoxes,
              minFontPx,
              errorReason: `columns[${ci}].segments[${si}].label: ${sWrap.reason}`,
            };
          }
        }
      }
      if (diagram.threshold) {
        const tWrap = wrapWordsDeterministic(diagram.threshold.label, isLong ? 22 : 16, 2);
        if (!tWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `threshold.label: ${tWrap.reason}` };
        }
        const maxSum = Math.max(
          diagram.threshold.value * 1.15,
          ...cols.map((c) => c.segments.reduce((s, seg) => s + Math.max(seg.fromValue, seg.toValue), 0)),
          1,
        );
        const chartH = geometry.workspaceBox.height - 110;
        const tY =
          geometry.workspaceBox.y + 34 + chartH * (1 - Math.max(0, Math.min(1, diagram.threshold.value / maxSum)));
        labelEntries.push({
          id: 'chart-threshold',
          box: estimateWrappedLabelBox({
            text: diagram.threshold.label,
            anchorX: geometry.workspaceBox.x + geometry.workspaceBox.width - 14,
            anchorY: tY - 28,
            fontPx: bodyBaseFontPx,
            maxCharsPerLine: 22,
            align: 'right',
          }),
        });
      }
    } else if (diagram.mode === 'animated-curve' && diagram.series) {
      for (let si = 0; si < diagram.series.length; si += 1) {
        const s = diagram.series[si];
        const sWrap = wrapWordsDeterministic(s.label, isLong ? 20 : 14, 2);
        if (!sWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `series[${si}].label: ${sWrap.reason}` };
        }
        labelEntries.push({
          id: `series:${si}`,
          box: estimateWrappedLabelBox({
            text: s.label,
            anchorX: geometry.workspaceBox.x + 170 + si * 420,
            anchorY: geometry.workspaceBox.y + 32,
            fontPx: bodyBaseFontPx,
            maxCharsPerLine: 20,
          }),
        });
      }
      if (diagram.threshold) {
        const tWrap = wrapWordsDeterministic(diagram.threshold.label, isLong ? 22 : 16, 2);
        if (!tWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `threshold.label: ${tWrap.reason}` };
        }
      }
    } else if (diagram.mode === 'counter-gauge' && diagram.counters) {
      const count = diagram.counters.length;
      const cellW = geometry.workspaceBox.width / Math.max(1, count);
      for (let ci = 0; ci < count; ci += 1) {
        const c = diagram.counters[ci];
        const cWrap = wrapWordsDeterministic(c.label, isLong ? 20 : 14, 2);
        if (!cWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `counters[${ci}].label: ${cWrap.reason}` };
        }
        labelEntries.push({
          id: `counter:${ci}`,
          box: estimateWrappedLabelBox({
            text: c.label,
            anchorX: geometry.workspaceBox.x + cellW * (ci + 0.5),
            anchorY: geometry.workspaceBox.y + geometry.workspaceBox.height - 54,
            fontPx: bodyBaseFontPx,
            maxCharsPerLine: 20,
          }),
        });
      }
    }
  } else if (diagram.kind === 'corridor-motion') {
    const hasSteps = Boolean(diagram.steps?.length);
    const laneAreaH = hasSteps ? MOTION_DIAGRAM_WORKSPACE.height - 96 : MOTION_DIAGRAM_WORKSPACE.height;

    for (let li = 0; li < diagram.lanes.length; li += 1) {
      const lane = diagram.lanes[li];
      const isHoriz = lane.orientation === 'horizontal';
      const hasEdgeLabels = Boolean(lane.startEdgeLabel || lane.endEdgeLabel);
      const horizPad = hasEdgeLabels ? 135 : 60;
      const vertPad = hasEdgeLabels ? 72 : 45;
      const laneW = isHoriz
        ? MOTION_DIAGRAM_WORKSPACE.width - horizPad * 2
        : lane.widthFraction * MOTION_DIAGRAM_WORKSPACE.width;
      const laneH = isHoriz ? lane.widthFraction * laneAreaH : laneAreaH - vertPad * 2;
      const laneX = isHoriz
        ? horizPad
        : lane.centerFraction * MOTION_DIAGRAM_WORKSPACE.width - laneW / 2;
      const laneY = isHoriz ? lane.centerFraction * laneAreaH - laneH / 2 : vertPad;

      if (lane.label) {
        const lWrap = wrapWordsDeterministic(lane.label, isLong ? 22 : 16, 2);
        if (!lWrap.ok) {
          return { labelEntries, obstacleBoxes, minFontPx, errorReason: `lanes[${li}].label: ${lWrap.reason}` };
        }
        const laneLabelY = isHoriz
          ? Math.max(22, laneY - 16)
          : lane.startEdgeLabel
            ? Math.max(22, laneY - 46)
            : Math.max(22, laneY - 18);
        const pt = projectLogicalPoint(laneX + laneW / 2, laneLabelY, geometry);
        labelEntries.push({
          id: `lane:${lane.id}`,
          box: estimateWrappedLabelBox({
            text: lane.label,
            anchorX: pt.x,
            anchorY: pt.y,
            fontPx: svgLabelFontPx(18),
            maxCharsPerLine: 22,
          }),
        });
      }
      if (lane.startEdgeLabel) {
        const sWrap = wrapWordsDeterministic(lane.startEdgeLabel, isLong ? 18 : 14, 2);
        if (!sWrap.ok) {
          return {
            labelEntries,
            obstacleBoxes,
            minFontPx,
            errorReason: `lanes[${li}].startEdgeLabel: ${sWrap.reason}`,
          };
        }
        const pt = projectLogicalPoint(
          isHoriz ? laneX - 14 : laneX + laneW / 2,
          isHoriz ? laneY + laneH / 2 : laneY - 16,
          geometry,
        );
        labelEntries.push({
          id: `lane-start:${lane.id}`,
          box: estimateWrappedLabelBox({
            text: lane.startEdgeLabel,
            anchorX: pt.x,
            anchorY: pt.y,
            fontPx: svgLabelFontPx(15),
            maxCharsPerLine: 18,
            align: isHoriz ? 'right' : 'center',
          }),
        });
      }
      if (lane.endEdgeLabel) {
        const eWrap = wrapWordsDeterministic(lane.endEdgeLabel, isLong ? 18 : 14, 2);
        if (!eWrap.ok) {
          return {
            labelEntries,
            obstacleBoxes,
            minFontPx,
            errorReason: `lanes[${li}].endEdgeLabel: ${eWrap.reason}`,
          };
        }
        const pt = projectLogicalPoint(
          isHoriz ? laneX + laneW + 14 : laneX + laneW / 2,
          isHoriz ? laneY + laneH / 2 : laneY + laneH + 22,
          geometry,
        );
        labelEntries.push({
          id: `lane-end:${lane.id}`,
          box: estimateWrappedLabelBox({
            text: lane.endEdgeLabel,
            anchorX: pt.x,
            anchorY: pt.y,
            fontPx: svgLabelFontPx(15),
            maxCharsPerLine: 18,
            align: isHoriz ? 'left' : 'center',
          }),
        });
      }
    }

    for (let bi = 0; bi < (diagram.blockers ?? []).length; bi += 1) {
      const blocker = diagram.blockers![bi];
      if (!blocker.label) continue;
      const bWrap = wrapWordsDeterministic(blocker.label, isLong ? 20 : 14, 2);
      if (!bWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `blockers[${bi}].label: ${bWrap.reason}` };
      }
      const lane = diagram.lanes.find((l) => l.id === blocker.laneId) ?? diagram.lanes[0];
      const isHoriz = lane.orientation === 'horizontal';
      const hasEdgeLabels = Boolean(lane.startEdgeLabel || lane.endEdgeLabel);
      const horizPad = hasEdgeLabels ? 135 : 60;
      const vertPad = hasEdgeLabels ? 72 : 45;
      const laneW = isHoriz
        ? MOTION_DIAGRAM_WORKSPACE.width - horizPad * 2
        : lane.widthFraction * MOTION_DIAGRAM_WORKSPACE.width;
      const laneH = isHoriz ? lane.widthFraction * laneAreaH : laneAreaH - vertPad * 2;
      const laneX = isHoriz
        ? horizPad
        : lane.centerFraction * MOTION_DIAGRAM_WORKSPACE.width - laneW / 2;
      const laneY = isHoriz ? lane.centerFraction * laneAreaH - laneH / 2 : vertPad;
      const bx = isHoriz ? laneX + blocker.positionProgress * laneW : laneX + laneW / 2;
      const by = isHoriz ? laneY + laneH + 26 : laneY + blocker.positionProgress * laneH + 26;
      const pt = projectLogicalPoint(bx, by, geometry);
      labelEntries.push({
        id: `blocker:${blocker.id}`,
        box: estimateWrappedLabelBox({
          text: blocker.label,
          anchorX: pt.x,
          anchorY: pt.y,
          fontPx: svgLabelFontPx(16),
          maxCharsPerLine: 20,
        }),
      });
    }

    for (let si = 0; si < (diagram.steps ?? []).length; si += 1) {
      const st = diagram.steps![si];
      const mWrap = wrapWordsDeterministic(st.marker, 12, 1);
      if (!mWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `steps[${si}].marker: ${mWrap.reason}` };
      }
      const lWrap = wrapWordsDeterministic(st.label, isLong ? 22 : 16, 2);
      if (!lWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `steps[${si}].label: ${lWrap.reason}` };
      }
      const stepW = geometry.workspaceBox.width / Math.max(1, diagram.steps!.length);
      labelEntries.push({
        id: `step:${si}`,
        box: estimateWrappedLabelBox({
          text: st.label,
          anchorX: geometry.workspaceBox.x + stepW * (si + 0.5),
          anchorY: geometry.workspaceBox.y + geometry.workspaceBox.height - 34,
          fontPx: bodyBaseFontPx,
          maxCharsPerLine: 22,
        }),
      });
    }
  } else if (diagram.kind === 'sequenced-matrix') {
    const colChars = isLong ? Math.max(14, Math.floor(46 / diagram.columns.length)) : 16;

    for (let ci = 0; ci < diagram.columns.length; ci += 1) {
      const col = diagram.columns[ci];
      const colWrap = wrapWordsDeterministic(col.label, colChars, 2);
      if (!colWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `columns[${ci}].label: ${colWrap.reason}` };
      }
    }
    for (let ri = 0; ri < diagram.rows.length; ri += 1) {
      const row = diagram.rows[ri];
      const rWrap = wrapWordsDeterministic(row.label, isLong ? 24 : 16, 2);
      if (!rWrap.ok) {
        return { labelEntries, obstacleBoxes, minFontPx, errorReason: `rows[${ri}].label: ${rWrap.reason}` };
      }
      for (let ci = 0; ci < row.cells.length; ci += 1) {
        const cell = row.cells[ci];
        if (cell.text) {
          const cellWrap = wrapWordsDeterministic(cell.text, isLong ? 28 : 18, 3);
          if (!cellWrap.ok) {
            return {
              labelEntries,
              obstacleBoxes,
              minFontPx,
              errorReason: `rows[${ri}].cells[${ci}].text: ${cellWrap.reason}`,
            };
          }
        }
      }
    }
  }

  return { labelEntries, obstacleBoxes, minFontPx };
}

export function validateMotionDiagramLayout(
  diagram: MotionDiagramSpec,
  options: {
    format: CardFormat;
    width?: number;
    height?: number;
    durationSeconds?: number;
    captionsEnabled?: boolean;
  },
): MotionDiagramLayoutValidationResult {
  const wordCount = countMotionDiagramWords(diagram);
  const minReadableSec = minReadableDiagramSeconds(diagram);

  // Check A1: Reading dwell against durationSeconds
  if (options.durationSeconds !== undefined) {
    const dwell = validateMotionDiagramDwell(diagram, options.durationSeconds);
    if (!dwell.ok) {
      return { ok: false, reason: dwell.reason!, wordCount, minReadableSec };
    }
  }

  const geometry = computeMotionDiagramPlateGeometry(diagram, options.format, {
    width: options.width,
    height: options.height,
  });
  const isLong = options.format === 'long';
  const zones = getCardSafeZones({
    width: geometry.width,
    height: geometry.height,
    format: options.format,
    captionsEnabled: options.captionsEnabled,
  });

  // Check A2: Title, Subtitle & Phase wrap + mobile legibility sizes
  const titleFontPx = isLong ? 56 : 44;
  const bodyBaseFontPx = isLong ? 44 : 32;

  if (diagram.title) {
    const titleWrap = wrapWordsDeterministic(diagram.title, isLong ? 44 : 22, 2);
    if (!titleWrap.ok) {
      return { ok: false, reason: `title: ${titleWrap.reason}`, wordCount, minReadableSec };
    }
  }
  if (diagram.subtitle) {
    const subWrap = wrapWordsDeterministic(diagram.subtitle, isLong ? 62 : 28, 2);
    if (!subWrap.ok) {
      return { ok: false, reason: `subtitle: ${subWrap.reason}`, wordCount, minReadableSec };
    }
  }
  if (diagram.phases?.length) {
    const perPhaseChars = isLong ? Math.max(14, Math.floor(72 / diagram.phases.length)) : 18;
    for (let i = 0; i < diagram.phases.length; i += 1) {
      const pWrap = wrapWordsDeterministic(diagram.phases[i].label, perPhaseChars, 2);
      if (!pWrap.ok) {
        return { ok: false, reason: `phases[${i}].label: ${pWrap.reason}`, wordCount, minReadableSec };
      }
    }
  }

  const boundingBoxes: CardBox[] = [geometry.mainBox];
  const resolvedAdjustments: MotionDiagramLayoutAdjustment[] = [];
  const collected = collectDiagramLabelsAndObstacles(diagram, geometry, options.format);
  if (collected.errorReason) {
    return { ok: false, reason: collected.errorReason, wordCount, minReadableSec };
  }
  const { labelEntries, obstacleBoxes, minFontPx } = collected;

  const checkSafeZoneContainment = (box: CardBox, labelName: string): string | null => {
    if (boxesOverlap(box, zones.topControlBand) || boxesOverlap(box, zones.bottomControlBand)) {
      return `${labelName} overlaps player control safe zone`;
    }
    if (zones.captionBand && boxesOverlap(box, zones.captionBand)) {
      return `${labelName} overlaps caption safe zone`;
    }
    if (zones.hookBand && boxesOverlap(box, zones.hookBand)) {
      return `${labelName} overlaps hook safe zone`;
    }
    return null;
  };

  if (diagram.kind === 'chamber-and-barrier') {
    // Check B: Datum / threshold labels vs structural obstacles with one bounded nudge
    for (const lv of diagram.levels ?? []) {
      if (!lv.threshold) continue;
      const tWrap = wrapWordsDeterministic(lv.threshold.label, isLong ? 22 : 16, 2);
      if (!tWrap.ok) {
        return {
          ok: false,
          reason: `level "${lv.id}" threshold: ${tWrap.reason}`,
          wordCount,
          minReadableSec,
        };
      }
      const lineYLogical = lv.yBase - lv.threshold.yFraction * lv.maxHeight;
      const rightAnchor = projectLogicalPoint(lv.x + lv.width, lineYLogical, geometry);
      const leftAnchor = projectLogicalPoint(lv.x, lineYLogical, geometry);

      const candidateOffsets: Array<{ anchorX: number; align: 'left' | 'right'; dyPx: number }> = [
        { anchorX: rightAnchor.x - 10, align: 'right', dyPx: -34 },
        { anchorX: rightAnchor.x - 10, align: 'right', dyPx: 36 },
        { anchorX: rightAnchor.x - 10, align: 'right', dyPx: -72 },
        { anchorX: leftAnchor.x + 10, align: 'left', dyPx: -34 },
        { anchorX: leftAnchor.x + 10, align: 'left', dyPx: 36 },
      ];

      let placedBox: CardBox | null = null;
      let chosenOffset: { dxPx: number; dyPx: number } | null = null;

      for (let oi = 0; oi < candidateOffsets.length; oi += 1) {
        const cand = candidateOffsets[oi];
        const box = estimateWrappedLabelBox({
          text: lv.threshold.label,
          anchorX: cand.anchorX,
          anchorY: rightAnchor.y + cand.dyPx,
          fontPx: bodyBaseFontPx,
          maxCharsPerLine: 22,
          align: cand.align,
        });
        const hitsObstacle = obstacleBoxes.some((obs) => boxesOverlap(box, obs.box));
        const hitsLabel = labelEntries.some((le) => boxesOverlap(box, le.box));
        const safeErr = checkSafeZoneContainment(box, `threshold "${lv.threshold.label}"`);
        const insideWorkspace =
          box.x >= geometry.workspaceBox.x &&
          box.x + box.width <= geometry.workspaceBox.x + geometry.workspaceBox.width &&
          box.y >= geometry.workspaceBox.y &&
          box.y + box.height <= geometry.workspaceBox.y + geometry.workspaceBox.height;

        if (!hitsObstacle && !hitsLabel && !safeErr && insideWorkspace) {
          placedBox = box;
          if (oi > 0) {
            chosenOffset = {
              dxPx: cand.anchorX - candidateOffsets[0].anchorX,
              dyPx: cand.dyPx - candidateOffsets[0].dyPx,
            };
          }
          break;
        }
      }

      if (!placedBox) {
        return {
          ok: false,
          reason: `Threshold label "${lv.threshold.label}" on level "${lv.id}" collides with structural obstacle and has no collision-free slot`,
          wordCount,
          minReadableSec,
        };
      }

      if (chosenOffset) {
        resolvedAdjustments.push({
          targetId: `threshold:${lv.id}`,
          kind: 'threshold-nudge',
          dxPx: Math.round(chosenOffset.dxPx),
          dyPx: Math.round(chosenOffset.dyPx),
          reason: `Nudged threshold label "${lv.threshold.label}" away from structural obstacle`,
        });
      }
      labelEntries.push({ id: `threshold:${lv.id}`, box: placedBox });
    }
  }

  // Check C: Safe-zone containment, obstacle collision sweep, & pairwise label overlap check
  for (const entry of labelEntries) {
    boundingBoxes.push(entry.box);
    const safeErr = checkSafeZoneContainment(entry.box, entry.id);
    if (safeErr) {
      return { ok: false, reason: safeErr, wordCount, minReadableSec };
    }
    for (const obs of obstacleBoxes) {
      if (obs.sourceId === entry.id) continue;
      if (obs.isBarrierOrRotor) {
        if (boxesOverlap(entry.box, obs.box)) {
          return {
            ok: false,
            reason: `Overlapping motion-diagram label "${entry.id}" and obstacle "${obs.label}"`,
            wordCount,
            minReadableSec,
          };
        }
      } else if (
        obs.isStructureZone &&
        (entry.id.startsWith('callout:') || entry.id.startsWith('dimension:'))
      ) {
        if (boxesOverlap(entry.box, obs.box)) {
          return {
            ok: false,
            reason: `Overlapping motion-diagram label "${entry.id}" and structure "${obs.label}"`,
            wordCount,
            minReadableSec,
          };
        }
      }
    }
  }

  for (let i = 0; i < labelEntries.length; i += 1) {
    for (let j = i + 1; j < labelEntries.length; j += 1) {
      const a = labelEntries[i];
      const b = labelEntries[j];
      if (a.phaseKey && b.phaseKey && a.phaseKey !== b.phaseKey) continue;
      if (boxesOverlap(a.box, b.box)) {
        return {
          ok: false,
          reason: `Overlapping motion-diagram labels: "${a.id}" and "${b.id}"`,
          wordCount,
          minReadableSec,
        };
      }
    }
  }

  // Check D: Mobile legibility (360px preview) & cameraFocus bounds
  if (diagram.cameraFocus) {
    const startAt = diagram.cameraFocus.startAt ?? 0.25;
    const endAt = diagram.cameraFocus.endAt ?? 0.85;
    if (endAt <= startAt) {
      return {
        ok: false,
        reason: `cameraFocus endAt (${endAt}) must be greater than startAt (${startAt})`,
        wordCount,
        minReadableSec,
      };
    }
    const clampedFrom = clampCameraBox(diagram.cameraFocus.fromBox);
    const clampedTo = clampCameraBox(diagram.cameraFocus.toBox);
    if (
      diagram.cameraFocus.fromBox.x + diagram.cameraFocus.fromBox.w > MOTION_DIAGRAM_WORKSPACE.width + 0.5 ||
      diagram.cameraFocus.fromBox.y + diagram.cameraFocus.fromBox.h > MOTION_DIAGRAM_WORKSPACE.height + 0.5 ||
      diagram.cameraFocus.toBox.x + diagram.cameraFocus.toBox.w > MOTION_DIAGRAM_WORKSPACE.width + 0.5 ||
      diagram.cameraFocus.toBox.y + diagram.cameraFocus.toBox.h > MOTION_DIAGRAM_WORKSPACE.height + 0.5
    ) {
      return {
        ok: false,
        reason: `cameraFocus boxes must stay within [0..${MOTION_DIAGRAM_WORKSPACE.width}, 0..${MOTION_DIAGRAM_WORKSPACE.height}]`,
        wordCount,
        minReadableSec,
      };
    }
    void clampedFrom;
    const zoomScale = Math.min(
      MOTION_DIAGRAM_WORKSPACE.width / clampedTo.w,
      MOTION_DIAGRAM_WORKSPACE.height / clampedTo.h,
    );
    const zoomedPhonePx = effectivePhone360Px(minFontPx * zoomScale, geometry.width);
    if (zoomedPhonePx < MIN_PHONE_360_BODY_PX) {
      return {
        ok: false,
        reason: `Zoomed cameraFocus phone legibility ${zoomedPhonePx.toFixed(1)}px is below minimum ${MIN_PHONE_360_BODY_PX}px`,
        wordCount,
        minReadableSec,
      };
    }
    const wsRatio = geometry.workspaceBox.width / Math.max(1, geometry.workspaceBox.height);
    const toRatio = clampedTo.w / Math.max(1, clampedTo.h);
    const visibleLogicalTo =
      wsRatio > toRatio
        ? {
            x: clampedTo.x - (clampedTo.h * wsRatio - clampedTo.w) / 2,
            y: clampedTo.y,
            w: clampedTo.h * wsRatio,
            h: clampedTo.h,
          }
        : {
            x: clampedTo.x,
            y: clampedTo.y - (clampedTo.w / wsRatio - clampedTo.h) / 2,
            w: clampedTo.w,
            h: clampedTo.w / wsRatio,
          };
    const toBoxPx = projectLogicalRect(visibleLogicalTo, geometry);
    const clipMarginX = Math.round(18 * geometry.scaleX);
    const clipMarginY = Math.round(8 * geometry.scaleY);
    for (const entry of labelEntries) {
      const padded = {
        x: entry.box.x - clipMarginX,
        y: entry.box.y - clipMarginY,
        width: entry.box.width + clipMarginX * 2,
        height: entry.box.height + clipMarginY * 2,
      };
      if (boxesOverlap(padded, toBoxPx)) {
        const clipped =
          padded.x < toBoxPx.x ||
          padded.x + padded.width > toBoxPx.x + toBoxPx.width ||
          padded.y < toBoxPx.y ||
          padded.y + padded.height > toBoxPx.y + toBoxPx.height;
        if (clipped) {
          return {
            ok: false,
            reason: `cameraFocus toBox clips label "${entry.id}" placed inside zoomed frame`,
            wordCount,
            minReadableSec,
          };
        }
      }
    }
  }

  const phone360Px = effectivePhone360Px(minFontPx, geometry.width);
  if (phone360Px < MIN_PHONE_360_BODY_PX) {
    return {
      ok: false,
      reason: `Motion-diagram label font ${minFontPx}px (${phone360Px.toFixed(1)}px at 360px preview) is below minimum ${MIN_PHONE_360_BODY_PX}px`,
      wordCount,
      minReadableSec,
    };
  }
  if (diagram.title) {
    const titlePhonePx = effectivePhone360Px(titleFontPx, geometry.width);
    if (titlePhonePx < MIN_PHONE_360_HEADING_PX) {
      return {
        ok: false,
        reason: `Motion-diagram heading font ${titleFontPx}px (${titlePhonePx.toFixed(1)}px at 360px preview) is below minimum ${MIN_PHONE_360_HEADING_PX}px`,
        wordCount,
        minReadableSec,
      };
    }
  }

  return {
    ok: true,
    width: geometry.width,
    height: geometry.height,
    format: options.format,
    wordCount,
    minReadableSec,
    minFontPx,
    phone360Px: Number(phone360Px.toFixed(2)),
    boundingBoxes,
    resolvedAdjustments,
    geometry,
  };
}

/**
 * Validates a `MotionDiagramSpec`, gracefully dropping a defective `cameraFocus`
 * zoom window when the diagram itself passes layout validation without it.
 */
export function validateMotionDiagramWithFallback(
  diagram: MotionDiagramSpec,
  options: { format: CardFormat; durationSeconds: number },
): {
  diagram: MotionDiagramSpec;
  layout: MotionDiagramLayoutValidationResult;
  droppedCameraFocusReason?: string;
} {
  const initialLayout = validateMotionDiagramLayout(diagram, options);
  if (!initialLayout.ok && diagram.cameraFocus && initialLayout.reason.includes('cameraFocus')) {
    const stripped = { ...diagram };
    delete stripped.cameraFocus;
    const retryLayout = validateMotionDiagramLayout(stripped, options);
    if (retryLayout.ok) {
      return {
        diagram: stripped,
        layout: retryLayout,
        droppedCameraFocusReason: initialLayout.reason,
      };
    }
  }
  return { diagram, layout: initialLayout };
}
