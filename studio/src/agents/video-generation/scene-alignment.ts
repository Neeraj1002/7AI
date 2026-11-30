import { NonTransientStageError } from '../../run-pipeline/retry-with-backoff';
import type { TranscriptSegment } from '../../media';
import type { ChapterTiming } from './long-narration';
import { normalizeToken } from './captions-ass';
import type { SceneMeaning } from './plan';
import { computeSceneTargetDurations, type PacingIntent } from './pacing';

export type SceneAlignment = {
  sceneIndex: number;
  sceneId: string;
  chapterIndex: number;
  startSec: number;
  matchKind: 'exact' | 'aligned' | 'fallback';
  matchedTranscriptIndex?: number;
  warning?: string;
};

type Scene = { chapterIndex: number; words: string };
const normalized = (s: string) => s.split(/\s+/).map(normalizeToken).filter(Boolean);

// Match the approved chapter to its own transcription once. This disambiguates repeated
// scene prefixes by their position in the complete script, without crossing a chapter edge.
function scriptWordMatches(script: string, heard: string[]): Map<number, number> {
  const expected = script.trim().split(/\s+/).filter(Boolean).map(normalizeToken);
  const n = expected.length;
  const m = heard.length;
  const result = new Map<number, number>();
  if (!n || !m || n * m > 4_000_000) return result;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] = expected[i] === heard[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    if (expected[i] === heard[j]) { result.set(i, j); i++; j++; }
    else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) i++;
    else j++;
  }
  return result;
}

export function alignSceneStarts(params: {
  scenes: Scene[];
  chapterTimings: ChapterTiming[];
  words: TranscriptSegment[];
  chapters?: Array<{ text: string }>;
  meanings?: SceneMeaning[];
}): SceneAlignment[] {
  const { scenes, chapterTimings, words, chapters, meanings } = params;
  if (meanings && meanings.length !== scenes.length) throw new NonTransientStageError('Scene meaning count does not match scene count');
  if (chapters && chapters.length !== chapterTimings.length) throw new NonTransientStageError('Chapter script and timing counts differ');
  let previousChapter = -1;
  const slots = new Map<number, number>();
  scenes.forEach((scene, i) => {
    if (scene.chapterIndex < previousChapter || scene.chapterIndex >= chapterTimings.length) {
      throw new NonTransientStageError(`Scene ${i + 1} has an invalid chapter or order`);
    }
    const slot = slots.get(scene.chapterIndex) ?? 0;
    const meaning = meanings?.[i];
    if (meaning && (meaning.sceneId !== `${scene.chapterIndex}:${slot}` || meaning.narrationSpan.chapterIndex !== scene.chapterIndex)) {
      throw new NonTransientStageError(`Scene ${i + 1} meaning does not match its chapter slot`);
    }
    slots.set(scene.chapterIndex, slot + 1);
    previousChapter = scene.chapterIndex;
  });
  const result: SceneAlignment[] = [];
  for (let ci = 0; ci < chapterTimings.length; ci++) {
    const chapter = chapterTimings[ci];
    const indexes = scenes.map((s, i) => s.chapterIndex === ci ? i : -1).filter(i => i >= 0);
    if (!indexes.length) continue;
    if (!(chapter.endSec > chapter.startSec)) throw new NonTransientStageError(`Chapter ${ci + 1} has invalid narration timing`);
    const inChapter = words.map((w, i) => ({ ...w, index: i, token: normalizeToken(w.text) }))
      .filter(w => w.token && w.startMs / 1000 >= chapter.startSec - 0.001 && w.startMs / 1000 < chapter.endSec + 0.001);
    const heard = inChapter.map(w => w.token);
    const script = chapters?.[ci]?.text;
    const scriptTokens = script ? script.trim().split(/\s+/).filter(Boolean).map(normalizeToken) : [];
    const matched = script ? scriptWordMatches(script, heard) : new Map<number, number>();
    const candidates: Array<SceneAlignment & { heardIndex?: number }> = [];
    let previousHeard = -1;
    for (let k = 0; k < indexes.length; k++) {
      const sceneIndex = indexes[k];
      const meaning = meanings?.[sceneIndex];
      const anchor = normalized(scenes[sceneIndex].words);
      const spanStart = meaning?.narrationSpan.startWord;
      const spanEnd = meaning?.narrationSpan.endWordExclusive;
      if (meaning && (spanStart! < 0 || spanEnd! > scriptTokens.length || spanEnd! <= spanStart!)) {
        throw new NonTransientStageError(`Scene ${sceneIndex + 1} has an invalid narration span`);
      }
      let hit: number | undefined;
      let kind: SceneAlignment['matchKind'] = 'fallback';
      if (k === 0) {
        if (inChapter.length) hit = 0;
        kind = anchor.length && anchor.every((word, offset) => heard[offset] === word)
          ? 'exact' : heard[0] === anchor[0] ? 'aligned' : 'fallback';
      } else if (spanStart !== undefined && matched.size) {
        // The opening word may be absent from ASR. Search a bounded part of this
        // planned span; a later match still identifies the correct scene beat.
        for (let si = spanStart; si < Math.min(spanEnd!, spanStart + 8); si++) {
          const found = matched.get(si);
          if (found !== undefined && found > previousHeard) { hit = found; break; }
        }
        if (hit !== undefined) {
          const full = anchor.length > 0 && anchor.every((word, offset) => heard[hit! + offset] === word);
          kind = hit === matched.get(spanStart) && full ? 'exact' : 'aligned';
        }
      } else if (anchor.length) {
        for (let j = previousHeard + 1; j < heard.length; j++) {
          if (anchor.every((word, offset) => heard[j + offset] === word)) { hit = j; kind = 'exact'; break; }
        }
        if (hit === undefined && anchor.length > 1) {
          for (let j = previousHeard + 1; j < heard.length; j++) {
            if (heard[j] === anchor[0] && heard[j + 1] === anchor[1]) { hit = j; kind = 'aligned'; break; }
          }
        }
      }
      if (hit !== undefined) previousHeard = hit;
      candidates.push({ sceneIndex, sceneId: meaning?.sceneId ?? `${ci}:${k}`, chapterIndex: ci,
        startSec: hit === undefined ? NaN : inChapter[hit].startMs / 1000,
        matchKind: kind, ...(hit !== undefined && inChapter[hit] ? { matchedTranscriptIndex: inChapter[hit].index, heardIndex: hit } : {}),
        ...(kind === 'fallback' ? { warning: `Scene ${sceneIndex + 1} could not be confidently matched inside chapter ${ci + 1}; timing interpolated` } : {}) });
    }
    candidates[0].startSec = chapter.startSec;
    // Only unmatched scenes are interpolated. Tight narration may require the final
    // minimum-spacing clamp, but no scene may escape its chapter.
    for (let k = 1; k < candidates.length; k++) {
      if (Number.isFinite(candidates[k].startSec)) continue;
      let left = k - 1;
      while (!Number.isFinite(candidates[left].startSec)) left--;
      let right = k + 1;
      while (right < candidates.length && !Number.isFinite(candidates[right].startSec)) right++;
      const end = right < candidates.length ? candidates[right].startSec : chapter.endSec;
      candidates[k].startSec = candidates[left].startSec + (end - candidates[left].startSec) * (k - left) / (right - left);
    }
    const gap = Math.min(1, (chapter.endSec - chapter.startSec) / candidates.length);
    for (let k = 1; k < candidates.length; k++) candidates[k].startSec = Math.max(candidates[k].startSec, candidates[k - 1].startSec + gap);
    for (let k = candidates.length - 1; k >= 1; k--) candidates[k].startSec = Math.min(candidates[k].startSec, chapter.endSec - gap * (candidates.length - k));
    result.push(...candidates.map(({ heardIndex: _unused, ...item }) => item));
  }
  return result;
}

export type ShortSceneAlignment = {
  sceneIndex: number;
  startSec: number;
  endSec: number;
  matchKind: 'exact' | 'aligned' | 'fallback';
  matchedTranscriptIndex?: number;
  warning?: string;
};

/**
 * Sprint 7 Task 1 (R2) — Semantic scene alignment for Shorts.
 * Anchors each Short scene's spoken cue (`words`) to word-level ASR timestamps,
 * interpolating unmatched scenes using variable beat-driven pacing (`pacing.ts`)
 * and enforcing minimum dwell floors without drifting past `totalDurationSec`.
 */
export function alignShortScenes(params: {
  scenes: Array<{
    words: string;
    pacingIntent?: PacingIntent;
    minReadableSeconds?: number;
    isCritical?: boolean;
  }>;
  totalDurationSec: number;
  words: TranscriptSegment[];
}): ShortSceneAlignment[] {
  const { scenes, totalDurationSec, words } = params;
  if (scenes.length === 0) return [];
  if (!(totalDurationSec > 0)) {
    return scenes.map((_, i) => ({ sceneIndex: i, startSec: 0, endSec: 0, matchKind: 'fallback' }));
  }

  const heardTokens = words
    .map((w, i) => ({ ...w, index: i, token: normalizeToken(w.text) }))
    .filter((w) => w.token && w.startMs / 1000 < totalDurationSec + 0.001);
  const heard = heardTokens.map((w) => w.token);

  const targetDurations = computeSceneTargetDurations({
    scenes: scenes.map((s) => ({
      pacingIntent: s.pacingIntent,
      wordCount: s.words.trim().split(/\s+/).filter(Boolean).length || 8,
      minReadableSeconds: s.minReadableSeconds,
      isCritical: s.isCritical,
    })),
    totalDurationSec,
    videoKind: 'short',
  });

  const starts: Array<{ startSec: number; matchKind: ShortSceneAlignment['matchKind']; matchedTranscriptIndex?: number; warning?: string }> = [];
  let previousHeard = -1;

  for (let i = 0; i < scenes.length; i += 1) {
    if (i === 0) {
      const anchor = normalized(scenes[0].words);
      const exact = anchor.length > 0 && anchor.every((w, off) => heard[off] === w);
      const aligned = heard.length > 0 && anchor.length > 0 && heard[0] === anchor[0];
      if (heardTokens.length > 0) previousHeard = 0;
      starts.push({
        startSec: 0,
        matchKind: exact ? 'exact' : aligned ? 'aligned' : 'fallback',
        ...(heardTokens[0] ? { matchedTranscriptIndex: heardTokens[0].index } : {}),
      });
      continue;
    }

    const anchor = normalized(scenes[i].words);
    let hit: number | undefined;
    let kind: ShortSceneAlignment['matchKind'] = 'fallback';

    if (anchor.length > 0 && heard.length > 0) {
      for (let j = previousHeard + 1; j < heard.length; j += 1) {
        if (anchor.every((w, off) => heard[j + off] === w)) {
          hit = j;
          kind = 'exact';
          break;
        }
      }
      if (hit === undefined && anchor.length > 1) {
        for (let j = previousHeard + 1; j < heard.length; j += 1) {
          if (heard[j] === anchor[0] && heard[j + 1] === anchor[1]) {
            hit = j;
            kind = 'aligned';
            break;
          }
        }
      }
      if (hit === undefined && anchor.length >= 1) {
        for (let j = previousHeard + 1; j < heard.length; j += 1) {
          if (heard[j] === anchor[0]) {
            hit = j;
            kind = 'aligned';
            break;
          }
        }
      }
    }

    if (hit !== undefined) {
      previousHeard = hit;
      starts.push({
        startSec: Math.min(totalDurationSec, Math.max(0, heardTokens[hit].startMs / 1000)),
        matchKind: kind,
        matchedTranscriptIndex: heardTokens[hit].index,
      });
    } else {
      starts.push({
        startSec: NaN,
        matchKind: 'fallback',
        warning: `Short scene ${i + 1} could not be matched to transcript; pacing-weighted timing used`,
      });
    }
  }

  // Interpolate unmatched scenes proportionally to their target pacing durations.
  for (let k = 1; k < starts.length; k += 1) {
    if (Number.isFinite(starts[k].startSec)) continue;
    let left = k - 1;
    while (left > 0 && !Number.isFinite(starts[left].startSec)) left -= 1;
    let right = k + 1;
    while (right < starts.length && !Number.isFinite(starts[right].startSec)) right += 1;
    const spanStart = starts[left].startSec;
    const spanEnd = right < starts.length ? starts[right].startSec : totalDurationSec;
    const weightTotal = targetDurations.slice(left, right).reduce((a, b) => a + b, 0);
    const weightBefore = targetDurations.slice(left, k).reduce((a, b) => a + b, 0);
    const frac = weightTotal > 0 ? weightBefore / weightTotal : (k - left) / (right - left);
    starts[k].startSec = spanStart + (spanEnd - spanStart) * frac;
  }

  // Enforce monotonic minimum dwell per scene without overflowing totalDurationSec.
  const minGap = Math.min(0.6, totalDurationSec / Math.max(1, scenes.length * 2));
  for (let k = 1; k < starts.length; k += 1) {
    const floor = Math.max(minGap, Math.min(targetDurations[k - 1] * 0.5, 1.1));
    starts[k].startSec = Math.max(starts[k].startSec, starts[k - 1].startSec + Math.min(floor, totalDurationSec / scenes.length));
  }
  for (let k = starts.length - 1; k >= 1; k -= 1) {
    starts[k].startSec = Math.min(starts[k].startSec, totalDurationSec - minGap * (starts.length - k));
  }

  return starts.map((s, i) => ({
    sceneIndex: i,
    startSec: s.startSec,
    endSec: i + 1 < starts.length ? starts[i + 1].startSec : totalDurationSec,
    matchKind: s.matchKind,
    ...(s.matchedTranscriptIndex !== undefined ? { matchedTranscriptIndex: s.matchedTranscriptIndex } : {}),
    ...(s.warning ? { warning: s.warning } : {}),
  }));
}
