import { CARD_DIMENSIONS, MAX_READING_WPS } from '../editorial-cards/layout';
import type { CardFormat } from '../editorial-cards/types';
import { MOTION_DIAGRAM_WORKSPACE } from './types';

/**
 * Single source of truth for LLM-facing `motionDiagramSpec` contracts and layout bounds.
 * Keep 1:1 parity with `MotionDiagramSpecSchema` in `types.ts` and
 * `validateMotionDiagramLayout` in `layout.ts`.
 */
export function buildMotionDiagramPromptSpec(format: CardFormat): string {
  const isLong = format === 'long';
  const dims = CARD_DIMENSIONS[format];

  return [
    `Exact motionDiagramSpec schemas for ${format} (${dims.width}x${dims.height}; normalized workspace [0..${MOTION_DIAGRAM_WORKSPACE.width}] x [0..${MOTION_DIAGRAM_WORKSPACE.height}]; STRICT TOTAL WORD CAP: count EVERY word across title/subtitle/phases/zones/barriers/nodes/edges/callouts/columns/rows/series/counters/steps — keep TOTAL <= 12 words on <4.5s beats and <= 16 words on >=4.5s beats so duration * ${MAX_READING_WPS} wps always passes; domain-agnostic primitives only):`,
    `Shared optional fields on all 5 kinds: "title"?: string (<=${isLong ? 64 : 40} chars), "subtitle"?: string (<=${isLong ? 96 : 56} chars), "tone"?: "light"|"dark" (default "light"), "phases"?: [{"id": string, "label": string (<=48 chars), "atFraction": number (0..1), "triggerPhrase"?: string (spoken anchor inside clauseText)}] (0-5 items), "cameraFocus"?: {"fromBox": {"x":0..1000,"y":0..562,"w":260..1000,"h":146..562}, "toBox": {"x":0..1000,"y":0..562,"w":260..1000,"h":146..562}, "startAt"?: 0..1, "endAt"?: 0..1} (use on complex SVG mechanisms to smoothly push/pan into the focal bottleneck).`,
    `- "chamber-and-barrier": Physical zones, animated volume fills, moveable walls/valves/pistons, particle flows, rotors, & callouts.`,
    `  {"kind": "chamber-and-barrier", ...shared,`,
    `   "zones": [{"id": string, "label"?: string, "rect"?: {"x":0..1000,"y":0..562,"w":1..1000,"h":1..562}, "polygon"?: [[x,y],...] (3-12 pts), "shape"?: "rect"|"polygon"|"iso-block", "highlightSweep"?: boolean, "stampBadge"?: string (<=28 chars), "tone": "substrate"|"fluid"|"structure"|"ambient"|"accent"|"danger"|"neutral"}] (1-6 items),`,
    `   "levels"?: [{"id": string, "x": number, "width": number, "yBase": number, "fillFromFraction": 0..1, "fillToFraction": 0..1, "maxHeight": number, "startAt"?: 0..1, "endAt"?: 0..1, "wave"?: boolean, "threshold"?: {"yFraction": 0..1, "label": string (<=32 chars), "tone"?: "accent"|"danger"}, "tone": semanticTone}] (0-4 items),`,
    `   "barriers"?: [{"id": string, "label"?: string, "x": number, "y": number, "width": number, "height": number, "motion": "fixed"|"slide-y"|"slide-x"|"rotate", "fromValue": 0..1, "toValue": 0..1, "startAt": 0..1, "endAt": 0..1, "slattedCount"?: 1..12, "tone": semanticTone}] (0-4 items; 0=open/retracted, 1=closed/sealed at x,y),`,
    `   "flows"?: [{"id"?: string, "points": [[x,y],...] (2-8 pts), "particleStyle": "droplet"|"pulse"|"arrow"|"packet", "direction": "forward"|"reverse"|"bidirectional", "activeFrom": 0..1, "activeTo": 0..1, "sketchReveal"?: boolean, "tone": semanticTone}] (0-4 items),`,
    `   "rotors"?: [{"id"?: string, "cx": number, "cy": number, "radius": number, "bladeCount": 2..8, "activeFrom": 0..1, "activeTo": 0..1, "label"?: string}] (0-2 items),`,
    `   "callouts"?: [{"text": string (<=36 chars), "x": 0..1000, "y": 0..520, "targetX"?: 0..1000, "targetY"?: 0..562, "highlightBand"?: boolean, "stampAt"?: 0..1, "tone"?: semanticTone}] (0-3 items; place strictly in open corners y<=130 or y>=440 well away from zone/barrier labels, or omit callout when zone/barrier labels already state the concept),`,
    `   "dimensions"?: [{"id"?: string, "x1": 0..1000, "y1": 0..562, "x2": 0..1000, "y2": 0..562, "label": string (<=24 chars), "offsetPx"?: -45..45, "revealAt"?: 0..1, "tone"?: "accent"|"danger"|"neutral"}] (0-3 CAD measurement ticks)}`,
    `- "system-flow": Animated node-link networks, pipelines, & bottleneck cascades.`,
    `  {"kind": "system-flow", ...shared, "layout": "horizontal"|"vertical"|"cycle"|"hub",`,
    `   "nodes": [{"id": string, "label": string (<=36 chars), "sublabel"?: string (<=44 chars), "shape": "rect"|"tank"|"hub"|"cloud"|"endpoint"|"iso-block", "slotIndex"?: 0..7, "position"?: [x,y], "stateFrom"?: "normal"|"active"|"strained"|"blocked", "stateTo"?: "normal"|"active"|"strained"|"blocked", "switchAt"?: 0..1}] (2-8 items),`,
    `   "edges": [{"from": nodeId, "to": nodeId, "label"?: string (<=28 chars), "curved"?: boolean, "bidirectional"?: boolean, "flowActiveFrom": 0..1, "flowActiveTo": 0..1, "congestedAt"?: 0..1, "tone"?: "accent"|"fluid"|"danger"|"neutral"}] (1-10 items)}`,
    `- "dynamic-chart": Threshold exceedances, animated curves, & live counters/gauges.`,
    `  {"kind": "dynamic-chart", ...shared, "mode": "stacked-threshold"|"animated-curve"|"counter-gauge", "threshold"?: {"value": number, "label": string (<=36 chars), "tone"?: "accent"|"danger"},`,
    `   (if mode="stacked-threshold") "columns": [{"label": string, "segments": [{"label": string, "fromValue": number>=0, "toValue": number>=0, "tone": semanticTone, "revealAt": 0..1}] (1-4)}] (1-4),`,
    `   (if mode="animated-curve") "xAxisLabel"?: string, "yAxisLabel"?: string, "series": [{"label": string, "tone": "accent"|"fluid"|"danger"|"neutral", "points": [{"xLabel": string, "yValue": number}] (3-10)}] (1-3),`,
    `   (if mode="counter-gauge") "counters": [{"label": string, "sublabel"?: string, "fromValue": number, "toValue": number, "prefix"?: string, "suffix"?: string, "gaugeMax"?: number>0, "visual": "ring"|"basin"|"bar", "tone": "accent"|"fluid"|"danger"|"neutral"}] (1-3)}`,
    `- "corridor-motion": Spatial lanes, traveling units, timed gates/locks/valves, & phase strip (ALWAYS use "corridor-motion" with blockers[{kind:"swing-arm-pair"}] — NOT "chamber-and-barrier" rotate — when two opposing arms pivot symmetrically across a channel).`,
    `  {"kind": "corridor-motion", ...shared,`,
    `   "lanes": [{"id": string, "label"?: string, "orientation": "horizontal"|"vertical", "centerFraction": 0.15..0.85, "widthFraction": 0.12..0.60, "startEdgeLabel"?: string, "endEdgeLabel"?: string}] (1-3),`,
    `   "bodies": [{"id": string, "label"?: string, "laneId": laneId, "glyph": "vessel"|"vehicle"|"packet"|"orb", "direction": "forward"|"reverse", "startProgress": 0..1, "endProgress": 0..1, "stopsAtBlocker"?: boolean, "tone": "accent"|"fluid"|"danger"|"neutral"|"structure"}] (1-8),`,
    `   "blockers"?: [{"id": string, "label"?: string, "kind": "swing-arm-pair"|"sliding-gate"|"lock-chamber"|"valve", "laneId"?: laneId, "positionProgress": 0.1..0.9, "keyframes": [{"at": 0..1, "closed": 0..1, "stateLabel"?: string}] (1-5)}] (0-4),`,
    `   "steps"?: [{"marker": string (<=16 chars), "label": string (<=48 chars), "activeFrom": 0..1, "activeTo": 0..1}] (0-4)}`,
    `- "sequenced-matrix": Phased comparison matrices, trade-offs, & step checklists (prefer 2-3 columns when comparing options/before-after states).`,
    `  {"kind": "sequenced-matrix", ...shared, "variant": "tradeoff-rows"|"comparison-table"|"phased-checklist",`,
    `   "columns": [{"id": string, "label": string (<=28 chars), "badge"?: string (<=20 chars), "tone"?: "accent"|"fluid"|"danger"|"neutral"}] (1-3),`,
    `   "rows": [{"label": string (<=40 chars), "cells": [{"status"?: "pass"|"fail"|"neutral"|"warn", "text"?: string (<=56 chars)}] (exact length = columns.length), "revealAt": 0..1, "highlight"?: boolean}] (2-6)}`,
  ].join('\n');
}
