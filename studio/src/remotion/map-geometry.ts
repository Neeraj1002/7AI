import { feature, mesh } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import type { MultiLineString, MultiPolygon, Polygon, Position } from 'geojson';
import countries50m from 'world-atlas/countries-50m.json';
import { projectToMapViewport, type MapViewportBounds } from './math';

type BBox = { minLon: number; maxLon: number; minLat: number; maxLat: number };
type IndexedRing = { ring: Position[]; bbox: BBox };
type IndexedLine = { line: Position[]; bbox: BBox };

type CountriesTopology = Topology<{
  land: GeometryCollection;
  countries: GeometryCollection;
}>;

function computeRingBbox(coords: Position[]): BBox {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const pt of coords) {
    const lon = pt[0];
    const lat = pt[1];
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLon, maxLon, minLat, maxLat };
}

function bboxIntersectsViewport(bbox: BBox, bounds: MapViewportBounds): boolean {
  return (
    bbox.maxLon >= bounds.minLon &&
    bbox.minLon <= bounds.maxLon &&
    bbox.maxLat >= bounds.minLat &&
    bbox.minLat <= bounds.maxLat
  );
}

let cachedData: { landRings: IndexedRing[]; borderLines: IndexedLine[] } | null = null;

function getDecodedVectorGeometry(): { landRings: IndexedRing[]; borderLines: IndexedLine[] } {
  if (cachedData) return cachedData;
  const topology = countries50m as unknown as CountriesTopology;
  const landGeo = feature(topology, topology.objects.land);
  const borderMesh: MultiLineString = mesh(
    topology,
    topology.objects.countries,
    (a, b) => a !== b,
  );

  const landRings: IndexedRing[] = [];
  const pushPolygon = (poly: Polygon['coordinates']) => {
    const outer = poly[0];
    if (outer && outer.length >= 3) {
      landRings.push({ ring: outer, bbox: computeRingBbox(outer) });
    }
  };

  for (const feat of landGeo.features) {
    if (!feat.geometry) continue;
    if (feat.geometry.type === 'Polygon') {
      pushPolygon(feat.geometry.coordinates);
    } else if (feat.geometry.type === 'MultiPolygon') {
      for (const poly of (feat.geometry as MultiPolygon).coordinates) {
        pushPolygon(poly);
      }
    }
  }

  const borderLines: IndexedLine[] = [];
  for (const line of borderMesh.coordinates) {
    if (line.length >= 2) {
      borderLines.push({ line, bbox: computeRingBbox(line) });
    }
  }

  cachedData = { landRings, borderLines };
  return cachedData;
}

function buildSvgPathFromPositions(
  positions: Position[],
  bounds: MapViewportBounds,
  closed: boolean,
): string {
  const parts: string[] = [];
  let prevX = NaN;
  let prevY = NaN;
  const minStepPx = 0.75;

  for (let i = 0; i < positions.length; i += 1) {
    const [lon, lat] = positions[i];
    const { x, y } = projectToMapViewport(lat, lon, bounds);
    if (
      i > 0 &&
      i < positions.length - 1 &&
      Math.abs(x - prevX) < minStepPx &&
      Math.abs(y - prevY) < minStepPx
    ) {
      continue;
    }
    parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    prevX = x;
    prevY = y;
  }

  if (parts.length < (closed ? 3 : 2)) return '';
  return closed ? `${parts.join(' ')} Z` : parts.join(' ');
}

export type ProjectedVectorMapLayers = {
  landPaths: string[];
  borderPaths: string[];
  hasCoastlineInView: boolean;
};

/**
 * Projects offline Natural Earth 1:50m land polygons and internal country borders
 * through `projectToMapViewport` for the active `MapViewportBounds`.
 */
export function buildProjectedVectorMapLayers(bounds: MapViewportBounds): ProjectedVectorMapLayers {
  const { landRings, borderLines } = getDecodedVectorGeometry();
  const landPaths: string[] = [];
  let hasCoastlineInView = false;

  for (const entry of landRings) {
    if (!bboxIntersectsViewport(entry.bbox, bounds)) continue;
    const d = buildSvgPathFromPositions(entry.ring, bounds, true);
    if (!d) continue;
    landPaths.push(d);

    // Detect if any coastline vertex lies inside the visible viewport box
    if (!hasCoastlineInView) {
      for (const [lon, lat] of entry.ring) {
        if (
          lon >= bounds.minLon &&
          lon <= bounds.maxLon &&
          lat >= bounds.minLat &&
          lat <= bounds.maxLat
        ) {
          hasCoastlineInView = true;
          break;
        }
      }
    }
  }

  const borderPaths: string[] = [];
  for (const entry of borderLines) {
    if (!bboxIntersectsViewport(entry.bbox, bounds)) continue;
    const d = buildSvgPathFromPositions(entry.line, bounds, false);
    if (d) borderPaths.push(d);
  }

  return { landPaths, borderPaths, hasCoastlineInView };
}
