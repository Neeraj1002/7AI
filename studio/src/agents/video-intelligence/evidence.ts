import { createHash } from 'node:crypto';
import type { ChapterTiming } from '../../long-form/chapters';
import type { KeyMoment, KeyMomentKind } from '../video-generation/scene-mapping';
import { FRAME_REVIEW_SAMPLE_FRACTIONS } from '../video-generation/quality-spec';
import { boxesOverlap, computeOverlaySafeZones, type Box } from '../video-generation/text-overlay';

export type MappedScene = {
  sceneId: string;
  chapterIndex: number;
  startSec: number;
  endSec: number;
  frameStart: number;
  frameEndExclusive: number;
  textMode?: string;
  isCritical?: boolean;
  editorialRole?: string;
  exactText?: Array<{ text: string; placement?: string; required?: boolean }>;
  clueRevealPair?: {
    pairId: string;
    role: 'clue' | 'reveal';
    minDwellMs?: number;
    disclosureOffsetMs?: number;
  };
  substituted?: boolean;
  purpose?: string;
  anchor?: string;
  plannedPrompt?: string;
  visualKind?: string;
  videoClipPath?: string;
  clipDurationSec?: number;
  editorialCard?: { kind: string; summary: string };
};

export type EvidenceSceneMapping = {
  version: 1;
  fps: number;
  outroFadeStartSec?: number | null;
  contentEndSec?: number;
  contentEndFrameExclusive?: number;
  hasRoleMetadata?: boolean;
  keyMoments?: KeyMoment[];
  scenes: MappedScene[];
};

export type SampledFrameSpec = {
  timestampSec: number;
  frameIndex: number;
  sceneId?: string;
  reason: string;
  priority: number;
};

export type UninspectedMoment = {
  sceneId: string;
  kind: string;
  timestampSec: number;
  frameIndex: number;
  reason: string;
};

export type EvidenceSelectionResult = {
  samples: SampledFrameSpec[];
  uninspectedMoments: UninspectedMoment[];
  limits: string[];
};

export type ClueExposureInput = {
  pairId: string;
  clueStartSec: number;
  clueEndSec: number;
  disclosureSec: number;
  minDwellMs?: number;
  fps: number;
  /** Intervals (in seconds) where captions or overlays obscure the clue region. */
  occlusionIntervals?: Array<{ startSec: number; endSec: number }>;
  /** True when occlusion state is unknown (e.g., captions enabled without geometry data). */
  occlusionUnknown?: boolean;
  /** True when clue/disclosure frames were not inspected. */
  uninspected?: boolean;
};

export type ClueExposureResult = {
  pairId: string;
  status: 'pass' | 'fail' | 'uncertain';
  requiredFloorMs: number;
  observedUnobscuredMs: number | null;
  readableStartSec: number | null;
  disclosureSec: number;
  reason: string;
};

export type TechnicalFinding = {
  code: 'missing_coverage' | 'substituted_critical_scene' | 'clue_exposure_too_short' | 'clue_obscured' | 'overlay_caption_overlap' | 'audio_caption_desync';
  severity: 'material';
  sceneId?: string;
  timestampSeconds?: number;
  frameIndex?: number;
  expected: string;
  observed: string;
  message: string;
};

export type UncertainCheck = {
  check: string;
  sceneId?: string;
  timestampSeconds?: number;
  reason: string;
};

export type TechnicalEvidenceResult = {
  passed: boolean;
  failures: TechnicalFinding[];
  uncertainChecks: UncertainCheck[];
  clueExposureResults: ClueExposureResult[];
};

export const CLUE_MIN_DWELL_FLOOR_MS = 1000;

function momentPriority(kind: KeyMomentKind): number {
  switch (kind) {
    case 'first_frame':
      return 0;
    case 'outro_fade_start':
    case 'content_end':
      return 1;
    case 'clue':
    case 'disclosure':
    case 'reveal':
      return 2;
    case 'before':
    case 'after':
    case 'change':
    case 'overlay':
    case 'hook':
      return 3;
    default:
      return 4;
  }
}

export function selectEvidenceFrames(params: {
  durationSeconds: number;
  fps?: number;
  maxFrames: number;
  sceneMapping?: EvidenceSceneMapping;
  chapterTimings?: ChapterTiming[];
}): EvidenceSelectionResult {
  const fps = params.fps ?? params.sceneMapping?.fps ?? 30;
  const maxFrames = Math.max(2, params.maxFrames);
  const totalFrames = Math.max(1, Math.round(params.durationSeconds * fps));
  const limits: string[] = [];

  if (!params.sceneMapping) {
    limits.push('No scene mapping available for this cut; structural samples used. Scene-level role and timing checks could not be verified.');
  } else if (params.sceneMapping.hasRoleMetadata === false) {
    limits.push('Legacy cut without scene role metadata; structural samples used. Clue/reveal timing and scene-specific requirements could not be verified.');
  }

  const candidates: SampledFrameSpec[] = [];
  const sceneForTime = (t: number) =>
    params.sceneMapping?.scenes.find((s) => s.startSec <= t && t < s.endSec)?.sceneId;

  // 1. Always select the first decoded frame (frame 0).
  candidates.push({
    timestampSec: 0,
    frameIndex: 0,
    sceneId: sceneForTime(0) ?? params.sceneMapping?.scenes[0]?.sceneId,
    reason: 'first_frame',
    priority: 0,
  });

  // 2. Always select the last content frame before a planned outro fade,
  // or without a fade, the last displayed content frame.
  const hasOutroFade =
    params.sceneMapping?.outroFadeStartSec !== undefined && params.sceneMapping?.outroFadeStartSec !== null;
  const contentEndSec = hasOutroFade
    ? Math.max(0, Math.min(params.durationSeconds, params.sceneMapping!.outroFadeStartSec!))
    : params.sceneMapping?.contentEndSec !== undefined
      ? Math.max(0, Math.min(params.durationSeconds, params.sceneMapping.contentEndSec))
      : params.durationSeconds;
  const lastContentFrame = Math.max(
    0,
    Math.min(totalFrames - 2, Math.floor(contentEndSec * fps) - 1),
  );
  const lastContentSec = Number(Math.min(Math.max(0, params.durationSeconds - 0.05), lastContentFrame / fps).toFixed(4));
  candidates.push({
    timestampSec: lastContentSec,
    frameIndex: lastContentFrame,
    sceneId: sceneForTime(lastContentSec) ?? params.sceneMapping?.scenes[params.sceneMapping.scenes.length - 1]?.sceneId,
    reason: hasOutroFade ? 'last_content_before_outro_fade' : 'last_displayed_content_frame',
    priority: 1,
  });

  // 3. Key moments from scene mapping (clue, disclosure, before/after, overlay).
  if (params.sceneMapping?.keyMoments?.length) {
    for (const km of params.sceneMapping.keyMoments) {
      if (km.kind === 'first_frame' || km.kind === 'content_end' || km.kind === 'outro_fade_start') continue;
      const frameIndex = Math.max(0, Math.min(totalFrames - 1, km.frameIndex));
      candidates.push({
        timestampSec: Number((frameIndex / fps).toFixed(4)),
        frameIndex,
        sceneId: km.sceneId,
        reason: km.kind,
        priority: momentPriority(km.kind),
      });
    }
  }

  // 4. Structural samples (chapter midpoints for long-form, or default fractions).
  const structuralTimestamps: Array<{ t: number; reason: string }> =
    params.chapterTimings && params.chapterTimings.length > 0
      ? params.chapterTimings.map((c, idx) => ({
          t: Math.min(Math.max(0, (c.startSec + c.endSec) / 2), Math.max(0, params.durationSeconds - 0.1)),
          reason: `chapter_${idx + 1}_midpoint`,
        }))
      : FRAME_REVIEW_SAMPLE_FRACTIONS.map((f) => ({
          t: Math.max(0, Math.min(params.durationSeconds - 0.05, params.durationSeconds * f)),
          reason: `structural_${Math.round(f * 100)}pct`,
        }));

  for (const s of structuralTimestamps) {
    const frameIndex = Math.max(0, Math.min(totalFrames - 1, Math.round(s.t * fps)));
    candidates.push({
      timestampSec: Number((frameIndex / fps).toFixed(4)),
      frameIndex,
      sceneId: sceneForTime(s.t),
      reason: s.reason,
      priority: 5,
    });
  }

  // Sort by priority first, then timestamp. Deduplicate identical frames (same frameIndex or within half-frame).
  candidates.sort((a, b) => a.priority - b.priority || a.frameIndex - b.frameIndex);

  const selected: SampledFrameSpec[] = [];
  const uninspectedMoments: UninspectedMoment[] = [];
  const seenFrames = new Set<number>();

  for (const c of candidates) {
    if (seenFrames.has(c.frameIndex)) continue;
    if (selected.length < maxFrames) {
      seenFrames.add(c.frameIndex);
      selected.push(c);
    } else if (c.priority <= 3) {
      uninspectedMoments.push({
        sceneId: c.sceneId ?? 'unknown',
        kind: c.reason,
        timestampSec: c.timestampSec,
        frameIndex: c.frameIndex,
        reason: `Exceeded bounded sample budget (${maxFrames} frames)`,
      });
    }
  }

  selected.sort((a, b) => a.frameIndex - b.frameIndex);
  return { samples: selected, uninspectedMoments, limits };
}

export function deduplicateExtractedFrames<T extends { dataBase64: string; timestampSec: number; frameIndex: number; sceneId?: string; reason: string }>(
  frames: T[],
): { uniqueFrames: T[]; duplicateCount: number } {
  const seenHashes = new Set<string>();
  const uniqueFrames: T[] = [];
  let duplicateCount = 0;

  for (const frame of frames) {
    const hash = createHash('sha256').update(frame.dataBase64).digest('hex');
    if (seenHashes.has(hash)) {
      duplicateCount += 1;
      continue;
    }
    seenHashes.add(hash);
    uniqueFrames.push(frame);
  }
  return { uniqueFrames, duplicateCount };
}

/**
 * Checks continuous unobscured pre-reveal exposure for a clue/reveal pair.
 * Measures frame-accurately immediately before the first answer disclosure event
 * (not the end of the scene), subtracting any occlusion intervals.
 */
export function checkClueRevealExposure(input: ClueExposureInput): ClueExposureResult {
  const requiredFloorMs = Math.max(CLUE_MIN_DWELL_FLOOR_MS, input.minDwellMs ?? CLUE_MIN_DWELL_FLOOR_MS);
  if (input.uninspected) {
    return {
      pairId: input.pairId,
      status: 'uncertain',
      requiredFloorMs,
      observedUnobscuredMs: null,
      readableStartSec: null,
      disclosureSec: input.disclosureSec,
      reason: 'Clue or disclosure frame was not inspected within sample budget.',
    };
  }
  if (input.occlusionUnknown) {
    return {
      pairId: input.pairId,
      status: 'uncertain',
      requiredFloorMs,
      observedUnobscuredMs: null,
      readableStartSec: null,
      disclosureSec: input.disclosureSec,
      reason: 'Cannot verify whether captions or overlays obscure the clue from map and evidence alone.',
    };
  }

  const windowStart = input.clueStartSec;
  const windowEnd = Math.min(input.clueEndSec, input.disclosureSec);
  if (windowEnd <= windowStart) {
    return {
      pairId: input.pairId,
      status: 'fail',
      requiredFloorMs,
      observedUnobscuredMs: 0,
      readableStartSec: null,
      disclosureSec: input.disclosureSec,
      reason: `Clue (${input.pairId}) has no pre-reveal display window before disclosure at ${input.disclosureSec.toFixed(2)}s.`,
    };
  }

  // Subtract occlusion intervals from [windowStart, windowEnd] and take the
  // continuous unobscured segment immediately ending at windowEnd (disclosure).
  let readableStart = windowStart;
  const occlusions = (input.occlusionIntervals ?? [])
    .map((o) => ({ startSec: Math.max(windowStart, o.startSec), endSec: Math.min(windowEnd, o.endSec) }))
    .filter((o) => o.endSec > o.startSec)
    .sort((a, b) => a.startSec - b.startSec);

  for (const occ of occlusions) {
    if (occ.endSec >= windowEnd) {
      // Occluded right up to disclosure: zero continuous pre-reveal interval immediately before disclosure.
      return {
        pairId: input.pairId,
        status: 'fail',
        requiredFloorMs,
        observedUnobscuredMs: 0,
        readableStartSec: null,
        disclosureSec: input.disclosureSec,
        reason: `Clue (${input.pairId}) is obscured at disclosure (${input.disclosureSec.toFixed(2)}s).`,
      };
    }
    if (occ.endSec > readableStart) {
      readableStart = occ.endSec;
    }
  }

  // Snap to frame boundaries for frame-accurate measurement.
  const startFrame = Math.ceil(readableStart * input.fps);
  const endFrame = Math.floor(windowEnd * input.fps);
  const unobscuredFrames = Math.max(0, endFrame - startFrame);
  const observedUnobscuredMs = Math.round((unobscuredFrames / input.fps) * 1000);

  if (observedUnobscuredMs < requiredFloorMs) {
    return {
      pairId: input.pairId,
      status: 'fail',
      requiredFloorMs,
      observedUnobscuredMs,
      readableStartSec: Number((startFrame / input.fps).toFixed(4)),
      disclosureSec: input.disclosureSec,
      reason: `Clue (${input.pairId}) unobscured pre-reveal dwell ${observedUnobscuredMs}ms is below required ${requiredFloorMs}ms before disclosure at ${input.disclosureSec.toFixed(2)}s.`,
    };
  }

  return {
    pairId: input.pairId,
    status: 'pass',
    requiredFloorMs,
    observedUnobscuredMs,
    readableStartSec: Number((startFrame / input.fps).toFixed(4)),
    disclosureSec: input.disclosureSec,
    reason: `Clue (${input.pairId}) readable for ${observedUnobscuredMs}ms immediately before disclosure.`,
  };
}

export function runTechnicalEvidenceChecks(params: {
  sceneMapping?: EvidenceSceneMapping;
  format: 'short' | 'long';
  captionsEnabled: boolean;
  captionCues?: Array<{ startMs: number; endMs: number; text: string }>;
  overlayBoxes?: Array<{ sceneId: string; box: Box }>;
  videoWidth?: number;
  videoHeight?: number;
  audioDurationSeconds?: number;
  silenceWindows?: Array<{ startSec: number; endSec: number }>;
  uninspectedMoments?: UninspectedMoment[];
}): TechnicalEvidenceResult {
  const failures: TechnicalFinding[] = [];
  const uncertainChecks: UncertainCheck[] = [];
  const clueExposureResults: ClueExposureResult[] = [];
  const mapping = params.sceneMapping;

  if (!mapping) {
    return { passed: true, failures, uncertainChecks, clueExposureResults };
  }

  // 1. Check bound assets & critical scene substitution.
  for (const scene of mapping.scenes) {
    if (scene.isCritical && scene.substituted) {
      failures.push({
        code: 'substituted_critical_scene',
        severity: 'material',
        sceneId: scene.sceneId,
        timestampSeconds: scene.startSec,
        frameIndex: scene.frameStart,
        expected: 'Intended asset for critical scene',
        observed: 'Neighbour-substituted asset',
        message: `Critical scene ${scene.sceneId} used a substituted asset.`,
      });
    }
  }

  // 2. Check overlay/caption geometry if overlay boxes & captions are provided.
  if (params.captionsEnabled && params.overlayBoxes?.length && params.videoWidth && params.videoHeight) {
    const zones = computeOverlaySafeZones({
      width: params.videoWidth,
      height: params.videoHeight,
      format: params.format,
      captionsEnabled: true,
    });
    for (const ov of params.overlayBoxes) {
      if (boxesOverlap(ov.box, zones.captionZone)) {
        const scene = mapping.scenes.find((s) => s.sceneId === ov.sceneId);
        failures.push({
          code: 'overlay_caption_overlap',
          severity: 'material',
          sceneId: ov.sceneId,
          timestampSeconds: scene?.startSec,
          frameIndex: scene?.frameStart,
          expected: 'Overlay placed inside safe zone above captions',
          observed: `Overlay box y=${ov.box.y}..${ov.box.y + ov.box.height} overlaps caption zone y=${zones.captionZone.y}..${zones.captionZone.y + zones.captionZone.height}`,
          message: `Overlay on scene ${ov.sceneId} overlaps the caption zone.`,
        });
      }
    }
  }

  // 3. Check clue/reveal pairs.
  const clueScenes = mapping.scenes.filter((s) => s.clueRevealPair?.role === 'clue');
  const revealScenes = mapping.scenes.filter((s) => s.clueRevealPair?.role === 'reveal');
  const uninspectedSet = new Set((params.uninspectedMoments ?? []).map((u) => u.sceneId));

  for (const clue of clueScenes) {
    const pair = clue.clueRevealPair!;
    const reveal = revealScenes.find((r) => r.clueRevealPair?.pairId === pair.pairId);
    if (!reveal) {
      uncertainChecks.push({
        check: 'clue_reveal_pair',
        sceneId: clue.sceneId,
        timestampSeconds: clue.startSec,
        reason: `Clue pair ${pair.pairId} has no mapped reveal scene.`,
      });
      continue;
    }
    const disclosureOffsetSec = (reveal.clueRevealPair?.disclosureOffsetMs ?? 0) / 1000;
    const disclosureSec = Math.min(reveal.endSec, reveal.startSec + disclosureOffsetSec);
    // Clue may stay on screen during explanation; pre-reveal window ends at disclosureSec.
    const clueEndSec = Math.max(clue.endSec, disclosureSec);

    const occlusionIntervals: Array<{ startSec: number; endSec: number }> = [];
    let occlusionUnknown = false;
    if (params.captionsEnabled && clue.textMode === 'overlay') {
      const ov = params.overlayBoxes?.find((b) => b.sceneId === clue.sceneId);
      if (!ov) {
        occlusionUnknown = true;
      } else if (params.videoWidth && params.videoHeight && params.captionCues?.length) {
        const zones = computeOverlaySafeZones({
          width: params.videoWidth,
          height: params.videoHeight,
          format: params.format,
          captionsEnabled: true,
        });
        if (boxesOverlap(ov.box, zones.captionZone)) {
          for (const cue of params.captionCues) {
            occlusionIntervals.push({ startSec: cue.startMs / 1000, endSec: cue.endMs / 1000 });
          }
        }
      }
    }

    const res = checkClueRevealExposure({
      pairId: pair.pairId,
      clueStartSec: clue.startSec,
      clueEndSec,
      disclosureSec,
      minDwellMs: pair.minDwellMs,
      fps: mapping.fps,
      occlusionIntervals,
      occlusionUnknown,
      uninspected: uninspectedSet.has(clue.sceneId) || uninspectedSet.has(reveal.sceneId),
    });
    clueExposureResults.push(res);

    if (res.status === 'fail') {
      failures.push({
        code: occlusionIntervals.length > 0 ? 'clue_obscured' : 'clue_exposure_too_short',
        severity: 'material',
        sceneId: clue.sceneId,
        timestampSeconds: clue.startSec,
        frameIndex: clue.frameStart,
        expected: `Unobscured clue dwell >= ${res.requiredFloorMs}ms immediately before disclosure at ${disclosureSec.toFixed(2)}s`,
        observed: res.reason,
        message: res.reason,
      });
    } else if (res.status === 'uncertain') {
      uncertainChecks.push({
        check: 'clue_reveal_exposure',
        sceneId: clue.sceneId,
        timestampSeconds: clue.startSec,
        reason: res.reason,
      });
    }
  }

  // 4. Compare audio/narration and caption timings using media data.
  // Speech may cross a cut and deliberate pauses (silenceWindows) are valid.
  if (params.captionsEnabled && params.captionCues && params.captionCues.length > 0 && params.audioDurationSeconds) {
    const lastCueEndSec = params.captionCues[params.captionCues.length - 1].endMs / 1000;
    const firstCueStartSec = params.captionCues[0].startMs / 1000;
    if (lastCueEndSec > params.audioDurationSeconds + 1.5) {
      failures.push({
        code: 'audio_caption_desync',
        severity: 'material',
        timestampSeconds: lastCueEndSec,
        expected: `Captions end within audio duration (${params.audioDurationSeconds.toFixed(2)}s)`,
        observed: `Last caption cue ends at ${lastCueEndSec.toFixed(2)}s`,
        message: `Captions extend ${(lastCueEndSec - params.audioDurationSeconds).toFixed(2)}s past audio end.`,
      });
    }
    if (firstCueStartSec < 0) {
      failures.push({
        code: 'audio_caption_desync',
        severity: 'material',
        timestampSeconds: 0,
        expected: 'Non-negative caption start timestamp',
        observed: `First caption starts at ${firstCueStartSec.toFixed(2)}s`,
        message: 'Caption timing starts before 0s.',
      });
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    uncertainChecks,
    clueExposureResults,
  };
}
