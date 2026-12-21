export * from './types';
export * from './skins';
export * from './layout';
export * from './schema-prompt';

import type { MotionDiagramSpec } from './types';

export function summarizeMotionDiagram(diagram: MotionDiagramSpec): {
  kind: MotionDiagramSpec['kind'];
  tone: 'light' | 'dark';
  summary: string;
} {
  const tone = diagram.tone === 'dark' ? 'dark' : 'light';
  const titlePart = diagram.title ? `"${diagram.title}" ` : '';
  const phasePart =
    diagram.phases && diagram.phases.length > 0
      ? ` phases=[${diagram.phases.map((p) => `${p.label}@${p.atFraction.toFixed(2)}`).join(', ')}]`
      : '';

  switch (diagram.kind) {
    case 'chamber-and-barrier': {
      const flowDirs = (diagram.flows ?? []).map((f) => f.direction).join(',');
      const barrierMotions = (diagram.barriers ?? []).map((b) => `${b.motion}:${b.fromValue}->${b.toValue}`).join(',');
      return {
        kind: diagram.kind,
        tone,
        summary: `${titlePart}zones=${diagram.zones.length} levels=${diagram.levels?.length ?? 0} barriers=[${barrierMotions}] flows=[${flowDirs}]${phasePart}`.trim(),
      };
    }
    case 'system-flow':
      return {
        kind: diagram.kind,
        tone,
        summary: `${titlePart}layout=${diagram.layout} nodes=${diagram.nodes.length} (${diagram.nodes.map((n) => n.label).join(' -> ')}) edges=${diagram.edges.length}${phasePart}`.trim(),
      };
    case 'dynamic-chart':
      return {
        kind: diagram.kind,
        tone,
        summary: `${titlePart}mode=${diagram.mode}${diagram.threshold ? ` threshold=${diagram.threshold.value} (${diagram.threshold.label})` : ''}${phasePart}`.trim(),
      };
    case 'corridor-motion':
      return {
        kind: diagram.kind,
        tone,
        summary: `${titlePart}lanes=${diagram.lanes.length} bodies=${diagram.bodies.length} blockers=${diagram.blockers?.length ?? 0} steps=${diagram.steps?.length ?? 0}${phasePart}`.trim(),
      };
    case 'sequenced-matrix':
      return {
        kind: diagram.kind,
        tone,
        summary: `${titlePart}variant=${diagram.variant} cols=${diagram.columns.length} rows=${diagram.rows.length}${phasePart}`.trim(),
      };
    default: {
      const _exhaustive: never = diagram;
      return _exhaustive;
    }
  }
}
