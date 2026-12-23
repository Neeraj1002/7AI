import crypto from 'node:crypto';
import type { RetentionCurvePoint } from '../types';
import type { ProductionBible } from '../types/production-bible';
import {
  alignRetentionCurveToBible,
  type ChapterTimingInput,
  type ShotTimingInput,
} from '../agents/performance-analytics/attribution';
import {
  emptyChannelMemory,
  rankSeriesMotifs,
  EpisodePostMortemSchema,
  ScorecardEntrySchema,
  type CandidateLesson,
  type ChannelMemoryData,
  type EpisodePostMortem,
  type MemoryRuleCategory,
  type ProvenMemoryRule,
  type ScorecardEntry,
  type SeriesMotifObservation,
  type SeriesVisualMotif,
} from './schema';
import type { ChannelMemorySaveOptions, ChannelMemoryStore } from './store';

export const MIN_CORROBORATING_EPISODES = 2;
const MAX_RULES_PER_LIST = 30;
const MAX_POST_MORTEMS = 50;
const MAX_SCORECARDS = 50;

export type PerformanceSnapshotInput = {
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  watchTimeMinutes?: number | string | null;
  retentionPct?: number | string | null;
  retentionCurve?: RetentionCurvePoint[] | null;
  longFormMetrics?: {
    averageViewDurationSec?: number | null;
    averageViewPercentage?: number | null;
    estimatedMinutesWatched?: number | null;
  } | null;
};

export type AnalyzeEpisodeOptions = {
  briefId?: string;
  scorecard?: ScorecardEntry;
  durationSeconds?: number;
  chapterTimings?: ChapterTimingInput[];
  shotTimings?: ShotTimingInput[];
  evaluatedAt?: string;
  staticStretchThresholdSec?: number;
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function normalizeRuleKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeRuleId(category: string, text: string): string {
  return crypto
    .createHash('sha256')
    .update(`${category}\u0000${normalizeRuleKey(text)}`)
    .digest('hex')
    .slice(0, 12);
}

function computeVisualMixPct(bible: ProductionBible): {
  visualMixPct: Record<string, number>;
  avgShotLengthSec: number | null;
} {
  const shots = bible.renderedAssets?.shotAssets ?? [];
  const beats = bible.visualPlan?.beats ?? [];
  const totalCount = shots.length > 0 ? shots.length : beats.length;
  if (totalCount === 0) {
    return { visualMixPct: {}, avgShotLengthSec: null };
  }

  const counts = {
    generativeVideo: 0,
    editorialCard: 0,
    motionDiagram: 0,
    aiStill: 0,
    stockClip: 0,
  };
  let durSum = 0;
  let durCount = 0;

  if (shots.length > 0) {
    for (const s of shots) {
      if (s.strategy === 'generative-video') counts.generativeVideo += 1;
      else if (s.strategy === 'editorial-card') counts.editorialCard += 1;
      else if (s.strategy === 'motion-diagram') counts.motionDiagram += 1;
      else if (s.strategy === 'stock-clip') counts.stockClip += 1;
      else counts.aiStill += 1;
      if (typeof s.durationSec === 'number' && s.durationSec > 0) {
        durSum += s.durationSec;
        durCount += 1;
      }
    }
  } else {
    for (const b of beats) {
      if (b.visualStrategy === 'generative-video') counts.generativeVideo += 1;
      else if (b.visualStrategy === 'editorial-card') counts.editorialCard += 1;
      else if (b.visualStrategy === 'motion-diagram') counts.motionDiagram += 1;
      else if (b.visualStrategy === 'stock-clip') counts.stockClip += 1;
      else counts.aiStill += 1;
      if (typeof b.estimatedDurationSec === 'number' && b.estimatedDurationSec > 0) {
        durSum += b.estimatedDurationSec;
        durCount += 1;
      }
    }
  }

  const pct = (n: number) => Number(((n / totalCount) * 100).toFixed(1));
  return {
    visualMixPct: {
      generativeVideo: pct(counts.generativeVideo),
      editorialCard: pct(counts.editorialCard),
      motionDiagram: pct(counts.motionDiagram),
      aiStill: pct(counts.aiStill),
      stockClip: pct(counts.stockClip),
    },
    avgShotLengthSec: durCount > 0 ? Number((durSum / durCount).toFixed(2)) : null,
  };
}

const MAX_MOTIFS_PER_EPISODE = 24;

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

// Labels of the drawn parts (nodes, zones, barriers, lanes, rows...) one level deep, read loosely so a bible written by
// an older diagram schema still contributes.
function diagramElementLabels(spec: Record<string, unknown>): string[] {
  const labels: string[] = [];
  for (const value of Object.values(spec)) {
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      const label = asString(asRecord(item)?.label);
      if (label && !labels.includes(label)) labels.push(label);
    }
  }
  return labels.slice(0, 6);
}

/**
 * Path B P4-T2: what this episode actually put on screen that a later episode of the same series could align with —
 * the Visual Director's own choices (diagrams, map framings, palette meanings, recurring entities), read back from the
 * ProductionBible. Pure data harvesting: no creative choice is made here.
 */
export function extractSeriesVisualMotifs(bible: ProductionBible): SeriesMotifObservation[] {
  const out: SeriesMotifObservation[] = [];
  const seen = new Set<string>();
  const push = (kind: SeriesMotifObservation['kind'], label: string, descriptor: string) => {
    const key = `${kind}\u0000${normalizeRuleKey(label)}`;
    if (!normalizeRuleKey(label) || seen.has(key) || out.length >= MAX_MOTIFS_PER_EPISODE) return;
    seen.add(key);
    out.push({ kind, label: clip(label, 120), descriptor: clip(descriptor || label, 320) });
  };

  const continuity = asRecord(bible.visualPlan?.continuityBible) ?? {};
  const entities = Array.isArray(continuity.recurringEntities) ? continuity.recurringEntities : [];
  for (const raw of entities) {
    const e = asRecord(raw);
    const label = asString(e?.label);
    if (!e || !label) continue;
    const parts = [asString(e.visualDescriptor), asString(e.orientationRule) && `orientation: ${asString(e.orientationRule)}`];
    push('visual_motif', label, parts.filter(Boolean).join('; '));
  }
  const palette = Array.isArray(continuity.paletteTokens) ? continuity.paletteTokens : [];
  for (const token of palette) {
    const t = asString(token);
    if (t) push('color_semantic', t, `Palette token carried through the episode: ${t}`);
  }

  for (const beat of bible.visualPlan?.beats ?? []) {
    const diagram = asRecord(beat.motionDiagram);
    const kind = asString(diagram?.kind);
    if (diagram && kind) {
      const title = asString(diagram.title);
      const elements = diagramElementLabels(diagram);
      const tone = asString(diagram.tone) ?? 'light';
      push(
        'system_diagram',
        title ?? `${kind} of ${elements.slice(0, 2).join(' / ') || beat.spokenAnchor}`,
        `${kind} diagram (${tone} tone)${elements.length > 0 ? `, elements: ${elements.join(', ')}` : ''}; anchored on "${beat.spokenAnchor}"`,
      );
    }
    const card = asRecord(beat.cardSpec);
    if (card && card.kind === 'map-route') {
      const waypoints = (Array.isArray(card.waypoints) ? card.waypoints : [])
        .map((w) => asString(asRecord(w)?.label))
        .filter((w): w is string => Boolean(w));
      const label = asString(card.title) ?? waypoints.join(' → ');
      if (label) {
        push(
          'map_projection',
          label,
          `map-route card${waypoints.length > 0 ? ` framing ${waypoints.join(' → ')}` : ''}${card.connectRoute ? ', route line drawn' : ''}`,
        );
      }
    }
  }
  return out;
}

/**
 * Computes the ADR-004 non-clickbait composite score (0..1):
 * weights 30s retention (35%) + APV (45%) + accuracy/integrity (20%).
 * Raw views / CTR are intentionally excluded so clickbait never wins.
 */
export function computeCompositeEpisodeScore(params: {
  retention30s: number | null;
  apvPct: number | null;
  accuracyPassed: boolean | null;
}): number | null {
  let weightSum = 0;
  let scoreSum = 0;

  if (params.retention30s !== null && Number.isFinite(params.retention30s)) {
    scoreSum += 0.35 * clamp01(params.retention30s);
    weightSum += 0.35;
  }
  if (params.apvPct !== null && Number.isFinite(params.apvPct)) {
    // Cap APV contribution at 100% normalized (rewatches >100% clamp to 1.0)
    scoreSum += 0.45 * clamp01(params.apvPct / 100);
    weightSum += 0.45;
  }
  if (params.accuracyPassed !== null) {
    scoreSum += 0.2 * (params.accuracyPassed ? 1 : 0);
    weightSum += 0.2;
  }

  if (weightSum === 0) return null;
  return Number((scoreSum / weightSum).toFixed(4));
}

function summarizeHookStructure(bible: ProductionBible): string {
  const hook = bible.storyArchitecture?.hookParadox?.trim();
  if (!hook) return 'Opening hook held 30s retention above threshold.';
  const hasDigit = /\d/.test(hook);
  const firstBeat = bible.visualPlan?.beats[0];
  const opensWithVideo = firstBeat?.visualStrategy === 'generative-video';
  if (hasDigit && opensWithVideo) {
    return 'Opening with quantified paradox over immediate motion visual improves 30s retention.';
  }
  if (hasDigit) {
    return 'Opening with a concrete quantified contrast keeps viewers past 30s.';
  }
  if (opensWithVideo) {
    return 'Opening directly on physical motion without a blocking title slate retains early viewers.';
  }
  return 'Leading directly with the central paradox without setup filler holds the 30s hook.';
}

/**
 * Analyzes an episode using YouTube `retentionCurve` aligned to `ProductionBible` chapters
 * and visual-strategy stretches. Falls back gracefully to founder Watch Scorecard verdicts
 * and MultimodalCritic telemetry when `retentionCurve` is `null` or empty.
 */
export function analyzeEpisodeRetention(
  bible: ProductionBible,
  snapshot: PerformanceSnapshotInput | null | undefined,
  options: AnalyzeEpisodeOptions = {},
): EpisodePostMortem {
  const evaluatedAt = options.evaluatedAt ?? new Date().toISOString();
  const { visualMixPct, avgShotLengthSec } = computeVisualMixPct(bible);
  const seriesVisualMotifs = extractSeriesVisualMotifs(bible);
  const views =
    typeof snapshot?.views === 'number' && Number.isFinite(snapshot.views)
      ? snapshot.views
      : null;

  const latestVerdict = bible.qaReports?.multimodalVerdicts?.at(-1);
  const criticFactualScore = latestVerdict?.dimensionScores?.factualConsistency;
  const criticIntegrityOk = latestVerdict
    ? latestVerdict.overallPass === true ||
      (typeof criticFactualScore === 'number' && criticFactualScore >= 7)
    : null;
  const accuracyPassed =
    options.scorecard !== undefined
      ? options.scorecard.integrity === 'PASS'
      : criticIntegrityOk;

  const curve = snapshot?.retentionCurve ?? null;
  const hasCurve = Array.isArray(curve) && curve.length > 0;

  if (hasCurve) {
    const alignment = alignRetentionCurveToBible(curve, bible, {
      durationSeconds: options.durationSeconds,
      chapterTimings: options.chapterTimings,
      shotTimings: options.shotTimings,
      staticStretchThresholdSec: options.staticStretchThresholdSec,
    });

    const ret30 = alignment.hookRetention30s;
    const rawSnapApv =
      snapshot?.longFormMetrics?.averageViewPercentage ??
      (snapshot?.retentionPct !== null && snapshot?.retentionPct !== undefined
        ? Number(snapshot.retentionPct)
        : alignment.avgRetentionEstimate !== null
          ? alignment.avgRetentionEstimate * 100
          : null);
    const apvPct =
      rawSnapApv !== null && Number.isFinite(rawSnapApv)
        ? Number(rawSnapApv.toFixed(2))
        : null;

    const compositeScore = computeCompositeEpisodeScore({
      retention30s: ret30,
      apvPct,
      accuracyPassed,
    });

    const candidateHookLessons: CandidateLesson[] = [];
    const candidateHazardLessons: CandidateLesson[] = [];
    let hookOutcome: EpisodePostMortem['hookOutcome'] = 'unknown';

    if (ret30 !== null) {
      if (ret30 >= 0.7 && accuracyPassed !== false) {
        hookOutcome = 'strong';
        candidateHookLessons.push({
          text: summarizeHookStructure(bible),
          category: 'hook',
          metricDelta: Number((ret30 - 0.65).toFixed(4)),
        });
      } else if (ret30 < 0.6) {
        hookOutcome = 'weak';
        candidateHazardLessons.push({
          text: 'Weak 30s hook retention (<60%): sharpen the concrete opening contrast and first visual beat.',
          category: 'hook',
          metricDelta: Number((ret30 - 0.65).toFixed(4)),
        });
      }
    }

    if (alignment.staticStretches.length > 0) {
      candidateHazardLessons.push({
        text: 'Avoid consecutive static ai-still stretches exceeding 15s without motion, diagrams, or cards.',
        category: 'pacing',
        metricDelta: alignment.staticStretches[0].retentionDelta,
      });
    }

    for (const ch of alignment.flaggedChapters) {
      candidateHazardLessons.push({
        text: `Steep retention drop detected in mid-episode transition (${ch.dropDelta?.toFixed(2) ?? '?'} delta); tighten causal payoff and visual variety.`,
        category: 'hazard',
        metricDelta: ch.dropDelta,
      });
    }

    if (accuracyPassed === false) {
      candidateHazardLessons.push({
        text: 'Factual or visual integrity failure flagged: enforce stricter visual-narration alignment before publish.',
        category: 'integrity',
        metricDelta: null,
      });
    }

    const summary = `YouTube retention post-mortem (${bible.runId}): composite=${compositeScore?.toFixed(2) ?? 'n/a'}, ret30s=${ret30 !== null ? `${(ret30 * 100).toFixed(1)}%` : 'n/a'}, apv=${apvPct !== null ? `${apvPct.toFixed(1)}%` : 'n/a'}, flaggedChapters=${alignment.flaggedChapters.length}, staticStretches=${alignment.staticStretches.length}`;

    return EpisodePostMortemSchema.parse({
      runId: bible.runId,
      ...(options.briefId ? { briefId: options.briefId } : {}),
      evaluatedAt,
      source: 'youtube_retention',
      compositeScore,
      retention30s: ret30,
      apvPct,
      accuracyPassed,
      views,
      hookOutcome,
      candidateHookLessons,
      candidateHazardLessons,
      flaggedChapterTitles: alignment.flaggedChapters.map((c) => c.title),
      staticStretchCount: alignment.staticStretches.length,
      visualMixPct,
      avgShotLengthSec,
      seriesVisualMotifs,
      summary,
    });
  }

  // Graceful fallback: no retentionCurve -> rely on founder Watch Scorecard and/or Critic telemetry.
  if (options.scorecard) {
    const sc = options.scorecard;
    const scoreCount = [sc.hook, sc.visuals, sc.pacing, sc.audio, sc.integrity].reduce(
      (sum, g) => sum + (g === 'PASS' ? 1 : g === 'PARTIAL' ? 0.5 : 0),
      0,
    );
    const compositeScore = Number((scoreCount / 5).toFixed(4));
    const candidateHookLessons: CandidateLesson[] = [];
    const candidateHazardLessons: CandidateLesson[] = [];

    if (sc.hook === 'PASS' && sc.integrity !== 'FAIL') {
      candidateHookLessons.push({
        text: summarizeHookStructure(bible),
        category: 'hook',
        founderConfirmed: sc.source === 'founder_blind_watch',
      });
    } else if (sc.hook === 'FAIL') {
      candidateHazardLessons.push({
        text: 'Founder scorecard failed 30s hook: remove cliché setup or opaque opening slate and sharpen paradox.',
        category: 'hook',
      });
    }
    if (sc.visuals === 'FAIL') {
      candidateHazardLessons.push({
        text: 'Founder scorecard failed visuals: eliminate static slideshow stretches and mismatched diagrams.',
        category: 'visual_mix',
      });
    }
    if (sc.pacing === 'FAIL') {
      candidateHazardLessons.push({
        text: 'Founder scorecard failed pacing: eliminate dead-air gaps and vary shot durations.',
        category: 'pacing',
      });
    }
    if (sc.audio === 'FAIL') {
      candidateHazardLessons.push({
        text: 'Founder scorecard failed audio: preserve audible SFX cues and natural chapter pause rhythm.',
        category: 'audio',
      });
    }
    if (sc.integrity === 'FAIL') {
      candidateHazardLessons.push({
        text: 'Founder scorecard failed factual/visual integrity: block truncated cards and directional mismatches.',
        category: 'integrity',
      });
    }

    const summary = `Scorecard fallback post-mortem (${bible.runId}): composite=${compositeScore.toFixed(2)}, allPassed=${sc.allPassed}`;

    return EpisodePostMortemSchema.parse({
      runId: bible.runId,
      ...(options.briefId ?? sc.briefId ? { briefId: options.briefId ?? sc.briefId } : {}),
      evaluatedAt,
      source: 'scorecard_fallback',
      compositeScore,
      retention30s: null,
      apvPct: null,
      accuracyPassed: sc.integrity === 'PASS',
      views,
      hookOutcome: sc.hook === 'PASS' ? 'strong' : sc.hook === 'FAIL' ? 'weak' : 'unknown',
      candidateHookLessons,
      candidateHazardLessons,
      flaggedChapterTitles: [],
      staticStretchCount: 0,
      visualMixPct,
      avgShotLengthSec,
      seriesVisualMotifs,
      summary,
    });
  }

  // Critic-only fallback
  const dims = latestVerdict?.dimensionScores;
  const dimVals = dims ? Object.values(dims).filter((v) => typeof v === 'number' && Number.isFinite(v)) : [];
  const compositeScore =
    dimVals.length > 0
      ? Number((dimVals.reduce((a, b) => a + b, 0) / (dimVals.length * 10)).toFixed(4))
      : null;

  const candidateHookLessons: CandidateLesson[] = [];
  const candidateHazardLessons: CandidateLesson[] = [];
  if (dims?.hookPull !== undefined && dims.hookPull >= 8 && accuracyPassed !== false) {
    candidateHookLessons.push({ text: summarizeHookStructure(bible), category: 'hook' });
  }
  const blockingDefects = latestVerdict?.defects.filter((d) => d.severity === 'blocking') ?? [];
  const strategyByBeatId = new Map<string, string>();
  for (const b of bible.visualPlan?.beats ?? []) {
    strategyByBeatId.set(b.beatId, b.visualStrategy);
  }
  for (const s of bible.renderedAssets?.shotAssets ?? []) {
    strategyByBeatId.set(s.beatId, s.strategy);
  }

  const mechanicalFlowCategories = new Set<string>([
    'visual_physics_error',
    'reversed_flow_direction',
  ]);
  const countsByStrategy = new Map<string, number>();
  for (const d of blockingDefects) {
    if (!mechanicalFlowCategories.has(d.category)) continue;
    const strategy =
      (d.beatId ? strategyByBeatId.get(d.beatId) : undefined) ??
      (d.repairTarget === 'video_clip' ? 'generative-video' : 'ai-still');
    if (strategy === 'ai-still' || strategy === 'generative-video') {
      countsByStrategy.set(strategy, (countsByStrategy.get(strategy) ?? 0) + 1);
    }
  }
  const totalMechanicalOrFlow = [...countsByStrategy.values()].reduce((sum, n) => sum + n, 0);
  const aggregatedCategories = new Set<string>();
  if (totalMechanicalOrFlow >= 2) {
    let emittedPerStrategy = false;
    for (const [strategy, count] of countsByStrategy) {
      if (count >= 2) {
        emittedPerStrategy = true;
        candidateHazardLessons.push({
          text:
            `Recurring '${strategy}' mechanical-state or directional-flow failures (${count}x) in Critic checks: route operational states (open/closed, raised/lowered, retracted/sealed) and directional flow beats to 'motion-diagram' rather than '${strategy}'.`.slice(
              0,
              280,
            ),
          category: 'visual_mix',
        });
      }
    }
    if (!emittedPerStrategy) {
      const strategies = [...countsByStrategy.keys()].sort().join('/');
      candidateHazardLessons.push({
        text:
          `Recurring '${strategies}' mechanical-state or directional-flow failures (${totalMechanicalOrFlow}x) in Critic checks: route operational states (open/closed, raised/lowered, retracted/sealed) and directional flow beats to 'motion-diagram'.`.slice(
            0,
            280,
          ),
        category: 'visual_mix',
      });
    }
    aggregatedCategories.add('visual_physics_error');
    aggregatedCategories.add('reversed_flow_direction');
  }

  const seenCats = new Set<string>();
  for (const d of blockingDefects) {
    if (aggregatedCategories.has(d.category)) continue;
    if (seenCats.has(d.category)) continue;
    seenCats.add(d.category);
    candidateHazardLessons.push({
      text: `Critic flagged blocking '${d.category}': ${d.fixGuidance ?? d.detail}`.slice(0, 280),
      category:
        d.repairTarget === 'audio_line'
          ? 'audio'
          : d.repairTarget === 'pacing'
            ? 'pacing'
            : d.repairTarget === 'card'
              ? 'integrity'
              : 'hazard',
    });
  }

  const summary = `Critic fallback post-mortem (${bible.runId}): verdict=${latestVerdict?.verdict ?? 'missing'}, composite=${compositeScore?.toFixed(2) ?? 'n/a'}, blockingDefects=${blockingDefects.length}`;

  return EpisodePostMortemSchema.parse({
    runId: bible.runId,
    ...(options.briefId ? { briefId: options.briefId } : {}),
    evaluatedAt,
    source: 'critic_fallback',
    compositeScore,
    retention30s: null,
    apvPct: null,
    accuracyPassed,
    views,
    hookOutcome:
      dims?.hookPull !== undefined
        ? dims.hookPull >= 8
          ? 'strong'
          : dims.hookPull <= 5
            ? 'weak'
            : 'unknown'
        : 'unknown',
    candidateHookLessons,
    candidateHazardLessons,
    flaggedChapterTitles: [],
    staticStretchCount: 0,
    visualMixPct,
    avgShotLengthSec,
    seriesVisualMotifs,
    summary,
  });
}

function mergeRule(
  existing: ProvenMemoryRule[],
  lesson: CandidateLesson,
  defaultCategory: MemoryRuleCategory,
  runId: string,
  timestamp: string,
  founderConfirmed: boolean,
): void {
  const category = lesson.category ?? defaultCategory;
  const key = normalizeRuleKey(lesson.text);
  const match = existing.find(
    (r) => r.category === category && normalizeRuleKey(r.text) === key,
  );
  const confirmed = Boolean(founderConfirmed || lesson.founderConfirmed);

  if (match) {
    if (!match.runIds.includes(runId)) {
      match.runIds.push(runId);
    }
    match.corroboratingCount = match.runIds.length;
    if (confirmed) match.founderConfirmed = true;
    if (lesson.metricDelta !== undefined && lesson.metricDelta !== null) {
      match.metricDelta =
        match.metricDelta === null
          ? lesson.metricDelta
          : Number(((match.metricDelta + lesson.metricDelta) / 2).toFixed(4));
    }
    match.lastVerifiedAt = timestamp;
    match.status =
      match.corroboratingCount >= MIN_CORROBORATING_EPISODES || match.founderConfirmed
        ? 'active'
        : 'tentative';
    match.confidence = Number(
      Math.min(
        0.95,
        match.founderConfirmed
          ? Math.max(0.85, 0.45 + 0.15 * match.corroboratingCount)
          : 0.35 + 0.2 * match.corroboratingCount,
      ).toFixed(2),
    );
    return;
  }

  const rule: ProvenMemoryRule = {
    id: computeRuleId(category, lesson.text),
    text: lesson.text,
    category,
    status: confirmed ? 'active' : 'tentative',
    runIds: [runId],
    corroboratingCount: 1,
    founderConfirmed: confirmed,
    metricDelta: lesson.metricDelta ?? null,
    confidence: confirmed ? 0.85 : 0.45,
    lastVerifiedAt: timestamp,
  };
  existing.push(rule);
}

export const MAX_SERIES_MOTIFS = 40;

/**
 * Path B P4-T2: folds one episode's observed motifs into the channel's cross-episode lexicon. Keyed by kind + normalized
 * label; re-analysing the same run never double-counts (episodeCount is the number of distinct runIds). The latest
 * descriptor wins so the lexicon follows how the motif is drawn now. Bounded to MAX_SERIES_MOTIFS, most-reused first.
 */
export function mergeSeriesVisualLexicon(
  existing: SeriesVisualMotif[],
  observations: SeriesMotifObservation[],
  runId: string,
  timestamp: string,
): SeriesVisualMotif[] {
  const next = existing.map((m) => ({ ...m, runIds: [...m.runIds] }));
  for (const obs of observations) {
    const key = normalizeRuleKey(obs.label);
    if (!key) continue;
    const match = next.find((m) => m.kind === obs.kind && normalizeRuleKey(m.label) === key);
    if (match) {
      if (!match.runIds.includes(runId)) match.runIds.push(runId);
      match.episodeCount = match.runIds.length;
      match.descriptor = obs.descriptor;
      match.lastSeenAt = timestamp;
      continue;
    }
    next.push({
      id: computeRuleId(`motif:${obs.kind}`, obs.label),
      kind: obs.kind,
      label: obs.label,
      descriptor: obs.descriptor,
      runIds: [runId],
      episodeCount: 1,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
    });
  }
  return rankSeriesMotifs(next).slice(0, MAX_SERIES_MOTIFS);
}

function isScorecardEntry(value: EpisodePostMortem | ScorecardEntry): value is ScorecardEntry {
  return 'hook' in value && 'visuals' in value && 'pacing' in value && 'audio' in value && 'integrity' in value;
}

function deriveLessonsFromScorecard(sc: ScorecardEntry): {
  hookLessons: CandidateLesson[];
  hazardLessons: CandidateLesson[];
} {
  const hookLessons: CandidateLesson[] = [];
  const hazardLessons: CandidateLesson[] = [];
  if (sc.hook === 'PASS' && sc.integrity !== 'FAIL') {
    hookLessons.push({
      text: 'Verified opening paradox hook passed blind watch review.',
      category: 'hook',
      founderConfirmed: sc.source === 'founder_blind_watch',
    });
  } else if (sc.hook === 'FAIL') {
    hazardLessons.push({
      text: 'Opening hook failed blind watch review; lead immediately with the concrete paradox.',
      category: 'hook',
      founderConfirmed: sc.source === 'founder_blind_watch',
    });
  }
  if (sc.visuals === 'FAIL') {
    hazardLessons.push({
      text: 'Visuals failed blind watch review; reduce static holds and improve diagram clarity.',
      category: 'visual_mix',
      founderConfirmed: sc.source === 'founder_blind_watch',
    });
  }
  if (sc.pacing === 'FAIL') {
    hazardLessons.push({
      text: 'Pacing failed blind watch review; remove dead-air stalls and vary shot length.',
      category: 'pacing',
      founderConfirmed: sc.source === 'founder_blind_watch',
    });
  }
  if (sc.audio === 'FAIL') {
    hazardLessons.push({
      text: 'Audio failed blind watch review; keep SFX crisp and avoid dead silence pauses.',
      category: 'audio',
      founderConfirmed: sc.source === 'founder_blind_watch',
    });
  }
  if (sc.integrity === 'FAIL') {
    hazardLessons.push({
      text: 'Factual/visual integrity failed blind watch review; guard units, labels, and physical direction.',
      category: 'integrity',
      founderConfirmed: sc.source === 'founder_blind_watch',
    });
  }
  return { hookLessons, hazardLessons };
}

/**
 * Updates `ChannelMemory` atomically through any `ChannelMemoryStore` (JSON or Postgres),
 * enforcing provenance tracking and requiring `>= 2` corroborating distinct episodes (or
 * explicit founder confirmation) before promoting any rule from `'tentative'` to `'active'`.
 */
export async function updateChannelMemory(
  store: ChannelMemoryStore,
  channelId: string,
  entry: EpisodePostMortem | ScorecardEntry,
  options?: {
    founderConfirmed?: boolean;
    now?: string;
    saveOptions?: ChannelMemorySaveOptions;
  },
): Promise<ChannelMemoryData> {
  const now = options?.now ?? new Date().toISOString();
  const founderConfirmed = Boolean(options?.founderConfirmed);
  const current = (await store.load(channelId)) ?? emptyChannelMemory(channelId, now);
  const next: ChannelMemoryData = structuredClone(current);
  next.updatedAt = now;

  if (isScorecardEntry(entry)) {
    const sc = ScorecardEntrySchema.parse(entry);
    const existingIdx = next.scorecardHistory.findIndex((s) => s.runId === sc.runId);
    if (existingIdx >= 0) {
      next.scorecardHistory[existingIdx] = sc;
    } else {
      next.scorecardHistory.push(sc);
    }
    if (next.scorecardHistory.length > MAX_SCORECARDS) {
      next.scorecardHistory = next.scorecardHistory.slice(-MAX_SCORECARDS);
    }
    const { hookLessons, hazardLessons } = deriveLessonsFromScorecard(sc);
    const confirmRule = founderConfirmed && sc.source === 'founder_blind_watch';
    for (const h of hookLessons) {
      mergeRule(next.provenHookPatterns, h, 'hook', sc.runId, now, confirmRule);
    }
    for (const hz of hazardLessons) {
      mergeRule(next.dropOffHazards, hz, 'hazard', sc.runId, now, confirmRule);
    }
  } else {
    const pm = EpisodePostMortemSchema.parse(entry);
    const existingPmIdx = next.postMortems.findIndex((p) => p.runId === pm.runId);
    const isNewEpisode = existingPmIdx < 0;
    if (existingPmIdx >= 0) {
      next.postMortems[existingPmIdx] = pm;
    } else {
      next.postMortems.push(pm);
    }
    if (next.postMortems.length > MAX_POST_MORTEMS) {
      next.postMortems = next.postMortems.slice(-MAX_POST_MORTEMS);
    }

    // Update running visual mix stats on new episode records only.
    if (isNewEpisode && Object.keys(pm.visualMixPct).length > 0) {
      const prevN = next.visualMixStats.episodeCount;
      const newN = prevN + 1;
      const roll = (prevAvg: number, nextVal: number) =>
        Number((((prevAvg * prevN) + nextVal) / newN).toFixed(2));
      next.visualMixStats.avgGenerativeVideoPct = roll(
        next.visualMixStats.avgGenerativeVideoPct,
        pm.visualMixPct.generativeVideo ?? 0,
      );
      next.visualMixStats.avgEditorialCardPct = roll(
        next.visualMixStats.avgEditorialCardPct,
        pm.visualMixPct.editorialCard ?? 0,
      );
      next.visualMixStats.avgMotionDiagramPct = roll(
        next.visualMixStats.avgMotionDiagramPct ?? 0,
        pm.visualMixPct.motionDiagram ?? 0,
      );
      next.visualMixStats.avgAiStillPct = roll(
        next.visualMixStats.avgAiStillPct,
        pm.visualMixPct.aiStill ?? 0,
      );
      next.visualMixStats.avgStockClipPct = roll(
        next.visualMixStats.avgStockClipPct,
        pm.visualMixPct.stockClip ?? 0,
      );
      if (pm.avgShotLengthSec !== null) {
        next.visualMixStats.avgShotLengthSec = roll(
          next.visualMixStats.avgShotLengthSec,
          pm.avgShotLengthSec,
        );
      }
      next.visualMixStats.episodeCount = newN;

      const bestSoFar = next.postMortems
        .filter((p) => p.compositeScore !== null)
        .sort((a, b) => (b.compositeScore ?? 0) - (a.compositeScore ?? 0))[0];
      if (bestSoFar && Object.keys(bestSoFar.visualMixPct).length > 0) {
        next.visualMixStats.bestRetentionMix = bestSoFar.visualMixPct;
      }
    }

    next.seriesVisualLexicon = mergeSeriesVisualLexicon(
      next.seriesVisualLexicon ?? [],
      pm.seriesVisualMotifs,
      pm.runId,
      now,
    );

    for (const h of pm.candidateHookLessons) {
      mergeRule(next.provenHookPatterns, h, 'hook', pm.runId, now, founderConfirmed);
    }
    for (const hz of pm.candidateHazardLessons) {
      mergeRule(next.dropOffHazards, hz, 'hazard', pm.runId, now, founderConfirmed);
    }
  }

  // Keep highest-confidence / most-recent rules bounded for prompt budget (<4,000 tokens).
  const trimRules = (rules: ProvenMemoryRule[]) =>
    rules
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        return b.corroboratingCount - a.corroboratingCount || b.lastVerifiedAt.localeCompare(a.lastVerifiedAt);
      })
      .slice(0, MAX_RULES_PER_LIST);

  next.provenHookPatterns = trimRules(next.provenHookPatterns);
  next.dropOffHazards = trimRules(next.dropOffHazards);

  return store.save(next, options?.saveOptions);
}
