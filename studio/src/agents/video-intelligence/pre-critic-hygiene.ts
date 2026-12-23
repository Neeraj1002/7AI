import fs from 'node:fs';
import { EditorialCardSpecSchema, resolveCardCompositeMode } from '../../editorial-cards/types';
import { validateCardLayout } from '../../editorial-cards/layout';
import { MotionDiagramSpecSchema, validateMotionDiagramWithFallback } from '../../motion-diagrams';
import type { MultimodalCriticDefect, ProductionBible, ShotAssetManifest } from '../../types/production-bible';
import type { EvidenceSceneMapping } from './evidence';

// P4-T4 (AC5): a $0.00 layout-hygiene audit run inside the MultimodalCritic's deterministic pre-gate, i.e.
// BEFORE a 600 s MP4 is uploaded to Gemini (~$0.26 per chunked pass). The render path already applies its own
// $0 clamps (validateMotionDiagramWithFallback, invalid detail loupes dropped); this audit re-runs the same pure
// validators over what was actually routed to render and blocks the paid review when something would still
// reach the screen broken: a motion diagram that fails even its fallback (the scene builder then shows an empty
// still), an editorial card whose text cannot fit, or a still/clip beat with no file on disk. Each finding is a
// beat-addressed blocking defect, so the repair loop fixes it at $0 (card/diagram text) or re-routes the one
// beat, and only then pays for the Critic.

export type PreCriticHygieneReport = {
  passed: boolean;
  detail: string;
  defects: MultimodalCriticDefect[];
};

function sceneStartSec(beatId: string, sceneMapping?: EvidenceSceneMapping): number {
  return sceneMapping?.scenes.find((s) => s.sceneId === beatId)?.startSec ?? 0;
}

function fileExists(p: string | undefined): boolean {
  if (!p) return false;
  try {
    return fs.statSync(p).size > 0;
  } catch {
    return false;
  }
}

export function auditPreCriticLayoutHygiene(
  bible: ProductionBible,
  options: { sceneMapping?: EvidenceSceneMapping; checkFiles?: boolean } = {},
): PreCriticHygieneReport {
  const beats = bible.visualPlan?.beats ?? [];
  const shots = (bible.renderedAssets?.shotAssets ?? []) as ShotAssetManifest[];
  const shotByBeat = new Map(shots.map((s) => [s.beatId, s]));
  const defects: MultimodalCriticDefect[] = [];
  const push = (beatId: string, category: string, repairTarget: MultimodalCriticDefect['repairTarget'], detail: string) =>
    defects.push({
      beatId,
      category,
      severity: 'blocking',
      repairTarget,
      timestampSec: sceneStartSec(beatId, options.sceneMapping),
      detail,
    });

  for (const beat of beats) {
    const shot = shotByBeat.get(beat.beatId);
    if (!shot) continue; // not routed to render (no asset manifest): nothing reaches the screen
    const strategy = shot.strategy;
    const durationSeconds = Math.max(1.5, shot.durationSec ?? beat.estimatedDurationSec ?? 4);

    if (strategy === 'motion-diagram') {
      const parsed = MotionDiagramSpecSchema.safeParse(beat.motionDiagram);
      if (!parsed.success) {
        push(beat.beatId, 'layout_hygiene_motion_diagram', 'card', 'Motion diagram spec no longer parses; it would render as an empty frame.');
        continue;
      }
      const checked = validateMotionDiagramWithFallback(parsed.data, { format: 'long', durationSeconds });
      if (!checked.layout.ok) {
        push(beat.beatId, 'layout_hygiene_motion_diagram', 'card', `Motion diagram layout fails even after fallback: ${checked.layout.reason}`);
      }
      continue;
    }

    if (strategy === 'editorial-card') {
      const parsed = EditorialCardSpecSchema.safeParse(beat.cardSpec);
      if (!parsed.success) {
        push(beat.beatId, 'layout_hygiene_editorial_card', 'card', 'Editorial card spec no longer parses.');
        continue;
      }
      const layout = validateCardLayout(parsed.data, { format: 'long', durationSeconds });
      if (!layout.ok) {
        push(beat.beatId, 'layout_hygiene_editorial_card', 'card', `Editorial card layout invalid: ${layout.reason}`);
        continue;
      }
      if (options.checkFiles && resolveCardCompositeMode(parsed.data) === 'over-still' && !fileExists(shot.filePath)) {
        push(beat.beatId, 'missing_visual_asset', 'still', 'Over-still editorial card has no background still on disk.');
      }
      continue;
    }

    if (options.checkFiles && (strategy === 'ai-still' || strategy === 'generative-video' || strategy === 'stock-clip')) {
      const hasFile = fileExists(shot.filePath) || fileExists(shot.stillFallbackPath);
      if (!hasFile) {
        push(beat.beatId, 'missing_visual_asset', strategy === 'generative-video' ? 'video_clip' : 'still', `No ${strategy} file on disk for this beat; it would render as a blank frame.`);
      }
    }
  }

  return {
    passed: defects.length === 0,
    detail:
      defects.length === 0
        ? `Layout hygiene passed (${shots.length} routed beat(s) checked)`
        : `${defects.length} pre-Critic layout defect(s): ${defects
            .slice(0, 3)
            .map((d) => `${d.beatId} ${d.category}`)
            .join('; ')}${defects.length > 3 ? '; …' : ''}`,
    defects,
  };
}
