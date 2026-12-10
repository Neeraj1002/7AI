import type { AudioSilenceWindow } from './audio-mix';
import { findSfxAsset, type SfxCueKind } from '../../audio-bed/sfx-manifest';
import type { ChapterTransition } from './plan';
import type { MotionCardTimeline } from '../../editorial-cards';

export type AudioCueEvent = {
  assetId: string;
  kind: SfxCueKind;
  timestampSec: number;
  gainDb: number;
  reason: string;
};

export type CueSceneInput = {
  startSec: number;
  endSec: number;
  motionTimeline?: MotionCardTimeline;
  hasRevealEvent?: boolean;
  revealOffsetSec?: number;
};

export type CueChapterTransitionInput = {
  startSec: number;
  transitionIn?: ChapterTransition;
  hasChapterSlateCard?: boolean;
};

const DEFAULT_MIN_COOLDOWN_SEC = 6;
const DEFAULT_MAX_CUES_PER_MINUTE = 4;

function isInsideSilenceWindow(tSec: number, windows?: AudioSilenceWindow[]): boolean {
  if (!windows || windows.length === 0) return false;
  return windows.some((w) => tSec >= w.startSec - 0.05 && tSec <= w.endSec + 0.05);
}

function isSuppressedBySilenceWindow(tSec: number, kind: SfxCueKind, windows?: AudioSilenceWindow[]): boolean {
  if (!windows || windows.length === 0) return false;
  if (kind === 'chapter-slate') {
    // A chapter-opening slate lands right as the preceding chapter's silence window ends (w.endSec);
    // only suppress if a window strictly spans past tSec.
    return windows.some((w) => tSec >= w.startSec - 0.05 && tSec < w.endSec - 0.05);
  }
  return isInsideSilenceWindow(tSec, windows);
}

/**
 * Clean Audio Cue Sheet planner (Sprint 10):
 * Emits restrained tonal SFX synced strictly to rendered visual events:
 * - `chapter-slate` only at chapter transitions that actually fade/dissolve or render a chapter-slate card,
 * - `card-tick` only for scenes with rendered MotionCardTimeline, timed to card accent/callout entrance,
 * - `reveal-swell` only for scenes with an actual rendered reveal event, synced to reveal offset,
 * while enforcing cooldown spacing, density cap, and silence-window suppression.
 */
export function buildAudioCueSheet(params: {
  chapterTransitions?: CueChapterTransitionInput[];
  scenes?: CueSceneInput[];
  silenceWindows?: AudioSilenceWindow[];
  totalDurationSec: number;
  minCooldownSec?: number;
  maxCuesPerMinute?: number;
}): AudioCueEvent[] {
  const minCooldown = params.minCooldownSec ?? DEFAULT_MIN_COOLDOWN_SEC;
  const maxCues = Math.max(
    1,
    Math.ceil((Math.max(1, params.totalDurationSec) / 60) * (params.maxCuesPerMinute ?? DEFAULT_MAX_CUES_PER_MINUTE)),
  );

  const candidates: Array<{ kind: SfxCueKind; timestampSec: number; reason: string; priority: number }> = [];

  if (params.chapterTransitions) {
    for (let ci = 1; ci < params.chapterTransitions.length; ci += 1) {
      const ch = params.chapterTransitions[ci];
      const hasVisualTransition =
        ch.transitionIn === 'dip-to-black' ||
        ch.transitionIn === 'cross-dissolve' ||
        ch.hasChapterSlateCard === true;
      if (!hasVisualTransition) continue;
      candidates.push({
        kind: 'chapter-slate',
        timestampSec: ch.startSec,
        reason: `chapter ${ci + 1} ${ch.hasChapterSlateCard ? 'slate' : ch.transitionIn}`,
        priority: 3,
      });
    }
  }

  if (params.scenes) {
    for (let si = 0; si < params.scenes.length; si += 1) {
      const s = params.scenes[si];
      if (s.motionTimeline) {
        const animOffset =
          s.motionTimeline.accentWipeSec ??
          s.motionTimeline.calloutStartSec ??
          s.motionTimeline.entranceSec;
        const eventSec = s.startSec + Math.max(0, animOffset);
        if (eventSec < s.endSec - 0.15) {
          candidates.push({
            kind: 'card-tick',
            timestampSec: eventSec,
            reason: `editorial-card animation scene ${si + 1}`,
            priority: 2,
          });
        }
      } else if (s.hasRevealEvent) {
        const offsetSec = Math.max(0, s.revealOffsetSec ?? 0);
        const eventSec = Math.min(s.endSec - 0.25, s.startSec + offsetSec);
        if (eventSec >= s.startSec) {
          candidates.push({
            kind: 'reveal-swell',
            timestampSec: eventSec,
            reason: `reveal beat scene ${si + 1}`,
            priority: 1,
          });
        }
      }
    }
  }

  // Sort by timestamp ascending, higher priority wins ties.
  candidates.sort((a, b) => a.timestampSec - b.timestampSec || b.priority - a.priority);

  const accepted: AudioCueEvent[] = [];
  let lastAcceptedSec = -Infinity;

  for (const c of candidates) {
    if (accepted.length >= maxCues) break;
    if (c.timestampSec < 0 || c.timestampSec >= params.totalDurationSec - 0.3) continue;
    if (isSuppressedBySilenceWindow(c.timestampSec, c.kind, params.silenceWindows)) continue;
    if (c.timestampSec - lastAcceptedSec < minCooldown) continue;

    const asset = findSfxAsset(c.kind);
    if (!asset) continue;
    accepted.push({
      assetId: asset.id,
      kind: c.kind,
      timestampSec: Number(c.timestampSec.toFixed(3)),
      gainDb: asset.defaultGainDb,
      reason: c.reason,
    });
    lastAcceptedSec = c.timestampSec;
  }

  return accepted;
}
