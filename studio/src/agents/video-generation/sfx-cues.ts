import type { AudioSilenceWindow } from './audio-mix';
import { findSfxAsset, type SfxCueKind } from '../../audio-bed/sfx-manifest';

export type AudioCueEvent = {
  assetId: string;
  kind: SfxCueKind;
  timestampSec: number;
  gainDb: number;
  reason: string;
};

const DEFAULT_MIN_COOLDOWN_SEC = 6;
const DEFAULT_MAX_CUES_PER_MINUTE = 6;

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
 * Sprint 7 Task 2 (P27) — Deterministic Audio Cue Sheet planner.
 * Places restrained SFX cues at chapter slates, editorial card appearances,
 * and reveal beats while enforcing:
 * - minimum cooldown spacing (>= 6 s between transient SFX),
 * - per-minute density cap, and
 * - complete suppression inside pre-reveal AudioSilenceWindow intervals.
 */
export function buildAudioCueSheet(params: {
  chapterTimings?: Array<{ startSec: number; endSec: number; title?: string }>;
  scenes?: Array<{ startSec: number; endSec: number; visualKind?: string; purpose?: string; pacingIntent?: string }>;
  silenceWindows?: AudioSilenceWindow[];
  totalDurationSec: number;
  minCooldownSec?: number;
  maxCuesPerMinute?: number;
  includeRoomTone?: boolean;
}): AudioCueEvent[] {
  const minCooldown = params.minCooldownSec ?? DEFAULT_MIN_COOLDOWN_SEC;
  const maxCues = Math.max(
    1,
    Math.floor((Math.max(1, params.totalDurationSec) / 60) * (params.maxCuesPerMinute ?? DEFAULT_MAX_CUES_PER_MINUTE)),
  );

  const candidates: Array<{ kind: SfxCueKind; timestampSec: number; reason: string; priority: number }> = [];

  if (params.chapterTimings) {
    for (let ci = 1; ci < params.chapterTimings.length; ci += 1) {
      candidates.push({
        kind: 'chapter-slate',
        timestampSec: params.chapterTimings[ci].startSec,
        reason: `chapter ${ci + 1} slate`,
        priority: 3,
      });
    }
  }

  if (params.scenes) {
    for (let si = 0; si < params.scenes.length; si += 1) {
      const s = params.scenes[si];
      if (s.visualKind === 'editorial-card') {
        candidates.push({
          kind: 'card-tick',
          timestampSec: s.startSec,
          reason: `editorial-card scene ${si + 1}`,
          priority: 2,
        });
      } else if (s.pacingIntent === 'reveal-hold' || s.purpose === 'emphasis') {
        candidates.push({
          kind: 'reveal-swell',
          timestampSec: s.startSec,
          reason: `reveal beat scene ${si + 1}`,
          priority: 1,
        });
      } else if (s.purpose === 'transition') {
        candidates.push({
          kind: 'transition-whoosh',
          timestampSec: s.startSec,
          reason: `transition scene ${si + 1}`,
          priority: 0,
        });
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

  if (params.includeRoomTone !== false && params.totalDurationSec >= 3) {
    const roomTone = findSfxAsset('room-tone');
    if (roomTone) {
      const intervalSec = Math.max(2, roomTone.durationSec - 1);
      for (let t = 0; t < params.totalDurationSec - 2.2; t += intervalSec) {
        if (isInsideSilenceWindow(t, params.silenceWindows)) continue;
        accepted.push({
          assetId: roomTone.id,
          kind: 'room-tone',
          timestampSec: Number(t.toFixed(3)),
          gainDb: roomTone.defaultGainDb,
          reason: t === 0 ? 'opening room tone ambience' : 'periodic room tone ambience',
        });
      }
      accepted.sort((a, b) => a.timestampSec - b.timestampSec);
    }
  }

  return accepted;
}
