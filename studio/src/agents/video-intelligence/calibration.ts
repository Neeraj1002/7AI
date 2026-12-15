import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { STUDIO_ROOT } from '../../config/paths';
import {
  CRITIC_REPAIR_TARGETS,
  type MultimodalCriticDefect,
  type MultimodalCriticVerdict,
} from '../../types/production-bible';

export const DEFAULT_CALIBRATION_MAX_USD = 2.0;
export const DEFAULT_TIMESTAMP_TOLERANCE_SEC = 5.0;
export const TARGET_AGREEMENT_RATE = 0.85;
export const DEFAULT_REFERENCE_PROFILE_PATH = path.join(
  STUDIO_ROOT,
  'data',
  'calibration',
  'reference-benchmark-profile.json',
);

export function extractYouTubeVideoId(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0] ?? '';
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  }
  if (host === 'youtube.com' || host === 'm.youtube.com') {
    if (parsed.pathname === '/watch') {
      const v = parsed.searchParams.get('v') ?? '';
      return /^[A-Za-z0-9_-]{11}$/.test(v) ? v : null;
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2 && (parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live')) {
      return /^[A-Za-z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
    }
  }
  return null;
}

export function isYouTubeUrl(target: string): boolean {
  return /^https?:\/\//i.test(target.trim()) && extractYouTubeVideoId(target) !== null;
}

export function canonicalizeYouTubeUrl(rawUrl: string): string {
  const id = extractYouTubeVideoId(rawUrl);
  if (!id) {
    throw new Error(`Invalid YouTube video URL: "${rawUrl}"`);
  }
  return `https://www.youtube.com/watch?v=${id}`;
}

export const CalibrationExpectedDefectSchema = z.object({
  timestampSec: z.number().nonnegative(),
  toleranceSec: z.number().positive().default(DEFAULT_TIMESTAMP_TOLERANCE_SEC),
  category: z.string().min(1),
  repairTarget: z.enum(CRITIC_REPAIR_TARGETS).optional(),
  description: z.string().min(1),
});
export type CalibrationExpectedDefect = z.infer<typeof CalibrationExpectedDefectSchema>;

export const CalibrationEntrySchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(['failed_cut', 'human_reference']),
    mp4Path: z.string().min(1).optional(),
    youtubeUrl: z.string().url().optional(),
    title: z.string().min(1),
    topic: z.string().min(1),
    targetSeconds: z.number().positive().default(180),
    productionBiblePath: z.string().optional(),
    skipRenderSpecChecks: z.boolean().optional(),
    expectedOverallPass: z.boolean(),
    expectedDefects: z.array(CalibrationExpectedDefectSchema).default([]),
  })
  .superRefine((val, ctx) => {
    const hasMp4 = Boolean(val.mp4Path && val.mp4Path.trim().length > 0);
    const hasYt = Boolean(val.youtubeUrl && val.youtubeUrl.trim().length > 0);
    if (hasMp4 === hasYt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Calibration entry must specify exactly one of mp4Path or youtubeUrl.',
        path: hasMp4 ? ['youtubeUrl'] : ['mp4Path'],
      });
    }
    if (val.youtubeUrl && !extractYouTubeVideoId(val.youtubeUrl)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Invalid YouTube video URL: ${val.youtubeUrl}`,
        path: ['youtubeUrl'],
      });
    }
  });
export type CalibrationEntry = z.infer<typeof CalibrationEntrySchema>;

export const ReferenceTelemetryExtractionSchema = z.object({
  durationEstimateSec: z.number().positive(),
  hookStructure: z.object({
    openingPattern: z.string().min(1),
    beatCountFirst30s: z.number().nonnegative(),
    timeToFirstVisualChangeSec: z.number().nonnegative(),
    timeToCoreParadoxSec: z.number().nonnegative(),
    audioVisualImmediatePull: z.boolean(),
  }),
  pacing: z.object({
    medianShotLengthSec: z.number().positive(),
    longestStaticHoldSec: z.number().positive(),
    shotsPerMinute: z.number().positive(),
    transitionCadence: z.string().min(1),
  }),
  visualMixPercent: z.object({
    diagramsAndSchematics: z.number().min(0).max(100),
    motionAndAnimation: z.number().min(0).max(100),
    mapsAndGeography: z.number().min(0).max(100),
    archivalOrLiveFootage: z.number().min(0).max(100),
    editorialCardsAndText: z.number().min(0).max(100),
  }),
  audioAndMusic: z.object({
    narrationPaceWpmEstimate: z.number().positive(),
    musicDynamicPattern: z.string().min(1),
    sfxCadence: z.string().min(1),
    pauseUsage: z.string().min(1),
  }),
  structuralTakeaways: z.array(z.string().min(1)).min(1),
});
export type ReferenceTelemetryExtraction = z.infer<typeof ReferenceTelemetryExtractionSchema>;

export const ReferenceTelemetrySchema = ReferenceTelemetryExtractionSchema.extend({
  id: z.string().min(1),
  url: z.string().url(),
  videoId: z.string().min(1),
  title: z.string().min(1),
  costUsd: z.number().nonnegative().default(0),
});
export type ReferenceTelemetry = z.infer<typeof ReferenceTelemetrySchema>;

export const ReferenceBenchmarkProfileSchema = z.object({
  version: z.literal(1),
  extractedAt: z.string().min(1),
  sampleCount: z.number().int().min(1),
  totalExtractionCostUsd: z.number().nonnegative(),
  references: z.array(ReferenceTelemetrySchema).min(1),
  aggregate: z.object({
    hookFirst30s: z.object({
      medianBeatCount: z.number().nonnegative(),
      medianTimeToFirstVisualChangeSec: z.number().nonnegative(),
      medianTimeToCoreParadoxSec: z.number().nonnegative(),
      dominantOpeningPatterns: z.array(z.string()),
    }),
    pacing: z.object({
      medianShotLengthSecRange: z.tuple([z.number().positive(), z.number().positive()]),
      medianShotLengthSec: z.number().positive(),
      p90LongestStaticHoldSec: z.number().positive(),
      medianShotsPerMinute: z.number().positive(),
      transitionNorms: z.array(z.string()),
    }),
    visualMixPercent: z.object({
      diagramsAndSchematics: z.number().min(0).max(100),
      motionAndAnimation: z.number().min(0).max(100),
      mapsAndGeography: z.number().min(0).max(100),
      archivalOrLiveFootage: z.number().min(0).max(100),
      editorialCardsAndText: z.number().min(0).max(100),
    }),
    audioAndNarration: z.object({
      medianNarrationWpm: z.number().positive(),
      musicAndSfxNorms: z.array(z.string()),
    }),
    qualityPriors: z.array(z.string()),
  }),
});
export type ReferenceBenchmarkProfile = z.infer<typeof ReferenceBenchmarkProfileSchema>;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Number(val.toFixed(2));
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Number(sorted[idx].toFixed(2));
}

export function aggregateReferenceProfile(samples: ReferenceTelemetry[]): ReferenceBenchmarkProfile {
  if (samples.length === 0) {
    throw new Error('Cannot aggregate ReferenceBenchmarkProfile from 0 samples.');
  }
  const shotLengths = samples.map((s) => s.pacing.medianShotLengthSec);
  const minShot = Number(Math.min(...shotLengths).toFixed(2));
  const maxShot = Number(Math.max(...shotLengths).toFixed(2));
  const avgMix = (pick: (s: ReferenceTelemetry) => number) =>
    Number((samples.reduce((acc, s) => acc + pick(s), 0) / samples.length).toFixed(1));

  const dedupStrings = (items: string[], maxItems: number) =>
    [...new Set(items.map((x) => x.trim()).filter(Boolean))].slice(0, maxItems);

  const profile: ReferenceBenchmarkProfile = {
    version: 1,
    extractedAt: new Date().toISOString(),
    sampleCount: samples.length,
    totalExtractionCostUsd: Number(samples.reduce((sum, s) => sum + s.costUsd, 0).toFixed(6)),
    references: samples,
    aggregate: {
      hookFirst30s: {
        medianBeatCount: median(samples.map((s) => s.hookStructure.beatCountFirst30s)),
        medianTimeToFirstVisualChangeSec: median(
          samples.map((s) => s.hookStructure.timeToFirstVisualChangeSec),
        ),
        medianTimeToCoreParadoxSec: median(samples.map((s) => s.hookStructure.timeToCoreParadoxSec)),
        dominantOpeningPatterns: dedupStrings(
          samples.map((s) => s.hookStructure.openingPattern),
          5,
        ),
      },
      pacing: {
        medianShotLengthSecRange: [minShot, maxShot],
        medianShotLengthSec: median(shotLengths),
        p90LongestStaticHoldSec: percentile(
          samples.map((s) => s.pacing.longestStaticHoldSec),
          0.9,
        ),
        medianShotsPerMinute: median(samples.map((s) => s.pacing.shotsPerMinute)),
        transitionNorms: dedupStrings(
          samples.map((s) => s.pacing.transitionCadence),
          5,
        ),
      },
      visualMixPercent: {
        diagramsAndSchematics: avgMix((s) => s.visualMixPercent.diagramsAndSchematics),
        motionAndAnimation: avgMix((s) => s.visualMixPercent.motionAndAnimation),
        mapsAndGeography: avgMix((s) => s.visualMixPercent.mapsAndGeography),
        archivalOrLiveFootage: avgMix((s) => s.visualMixPercent.archivalOrLiveFootage),
        editorialCardsAndText: avgMix((s) => s.visualMixPercent.editorialCardsAndText),
      },
      audioAndNarration: {
        medianNarrationWpm: median(samples.map((s) => s.audioAndMusic.narrationPaceWpmEstimate)),
        musicAndSfxNorms: dedupStrings(
          samples.flatMap((s) => [s.audioAndMusic.musicDynamicPattern, s.audioAndMusic.sfxCadence]),
          6,
        ),
      },
      qualityPriors: dedupStrings(
        samples.flatMap((s) => s.structuralTakeaways),
        12,
      ),
    },
  };

  return ReferenceBenchmarkProfileSchema.parse(profile);
}

export async function loadReferenceBenchmarkProfile(
  filePath: string = DEFAULT_REFERENCE_PROFILE_PATH,
): Promise<ReferenceBenchmarkProfile | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return ReferenceBenchmarkProfileSchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
    throw error;
  }
}

export const CalibrationManifestSchema = z.object({
  version: z.literal(1),
  entries: z.array(CalibrationEntrySchema).min(1),
});
export type CalibrationManifest = z.infer<typeof CalibrationManifestSchema>;

export type DefectMatchResult = {
  expectedTotal: number;
  predictedBlockingTotal: number;
  matchedExpected: number;
  matchedPredicted: number;
  recall: number;
  precision: number;
  timestampOverlapScore: number;
  unmatchedExpected: CalibrationExpectedDefect[];
  unmatchedPredicted: MultimodalCriticDefect[];
};

export type EntryEvaluationSummary = {
  id: string;
  kind: CalibrationEntry['kind'];
  title: string;
  expectedOverallPass: boolean;
  predictedOverallPass: boolean;
  verdict: MultimodalCriticVerdict['verdict'];
  clipAgreement: boolean;
  defectMatch: DefectMatchResult;
  costUsd: number;
  rationale: string;
};

export type CalibrationReport = {
  evaluatedAt: string;
  liveMode: boolean;
  totalEntries: number;
  totalCostUsd: number;
  clipConfusionMatrix: {
    truePass: number;
    trueFail: number;
    falsePass: number;
    falseFail: number;
  };
  clipAgreementRate: number;
  humanReferencePassed: number;
  humanReferenceTotal: number;
  defectRecall: number;
  defectPrecision: number;
  combinedAgreementRate: number;
  timestampOverlapScore: number;
  meetsTarget: boolean;
  entries: EntryEvaluationSummary[];
};

export function matchExpectedDefects(
  expectedDefects: CalibrationExpectedDefect[],
  predictedDefects: MultimodalCriticDefect[],
): DefectMatchResult {
  const predictedBlocking = predictedDefects.filter((d) => d.severity !== 'acceptable');
  const candidates: Array<{ expIdx: number; predIdx: number; score: number; proximity: number }> = [];

  for (let expIdx = 0; expIdx < expectedDefects.length; expIdx += 1) {
    const exp = expectedDefects[expIdx];
    const tol = exp.toleranceSec ?? DEFAULT_TIMESTAMP_TOLERANCE_SEC;
    for (let predIdx = 0; predIdx < predictedBlocking.length; predIdx += 1) {
      const pred = predictedBlocking[predIdx];
      const predTs = pred.timestampSec ?? 0;
      const delta = Math.abs(predTs - exp.timestampSec);
      if (delta > tol) continue;

      const targetBoost = exp.repairTarget && pred.repairTarget === exp.repairTarget ? 0.5 : 0;
      const catBoost =
        pred.category.toLowerCase().includes(exp.category.toLowerCase()) ||
        exp.category.toLowerCase().includes(pred.category.toLowerCase())
          ? 0.25
          : 0;
      const proximity = Math.max(0, 1 - delta / tol);
      candidates.push({ expIdx, predIdx, score: proximity + targetBoost + catBoost, proximity });
    }
  }

  candidates.sort((a, b) => b.score - a.score || b.proximity - a.proximity);

  const usedExpIdx = new Set<number>();
  const usedPredIdx = new Set<number>();
  let proximitySum = 0;

  for (const cand of candidates) {
    if (usedExpIdx.has(cand.expIdx) || usedPredIdx.has(cand.predIdx)) continue;
    usedExpIdx.add(cand.expIdx);
    usedPredIdx.add(cand.predIdx);
    proximitySum += cand.proximity;
  }

  const unmatchedExpected = expectedDefects.filter((_, i) => !usedExpIdx.has(i));
  const unmatchedPredicted = predictedBlocking.filter((_, i) => !usedPredIdx.has(i));
  const matchedExpected = usedExpIdx.size;
  const matchedPredicted = usedPredIdx.size;

  const recall = expectedDefects.length === 0 ? 1 : matchedExpected / expectedDefects.length;
  const precision =
    predictedBlocking.length === 0
      ? expectedDefects.length === 0
        ? 1
        : 0
      : matchedPredicted / predictedBlocking.length;
  const timestampOverlapScore =
    expectedDefects.length === 0
      ? predictedBlocking.length === 0
        ? 1
        : 0
      : proximitySum / expectedDefects.length;

  return {
    expectedTotal: expectedDefects.length,
    predictedBlockingTotal: predictedBlocking.length,
    matchedExpected,
    matchedPredicted,
    recall: Number(recall.toFixed(4)),
    precision: Number(precision.toFixed(4)),
    timestampOverlapScore: Number(timestampOverlapScore.toFixed(4)),
    unmatchedExpected,
    unmatchedPredicted,
  };
}

export function computeCalibrationReport(
  entries: EntryEvaluationSummary[],
  liveMode: boolean,
): CalibrationReport {
  let truePass = 0;
  let trueFail = 0;
  let falsePass = 0;
  let falseFail = 0;
  let humanReferencePassed = 0;
  let humanReferenceTotal = 0;
  let totalExpectedDefects = 0;
  let totalMatchedExpected = 0;
  let totalPredictedBlocking = 0;
  let totalMatchedPredicted = 0;
  let weightedOverlapSum = 0;
  let totalCostUsd = 0;

  for (const entry of entries) {
    totalCostUsd += entry.costUsd;
    if (entry.expectedOverallPass && entry.predictedOverallPass) truePass += 1;
    else if (!entry.expectedOverallPass && !entry.predictedOverallPass) trueFail += 1;
    else if (!entry.expectedOverallPass && entry.predictedOverallPass) falsePass += 1;
    else falseFail += 1;

    if (entry.kind === 'human_reference') {
      humanReferenceTotal += 1;
      if (entry.predictedOverallPass) humanReferencePassed += 1;
    }

    totalExpectedDefects += entry.defectMatch.expectedTotal;
    totalMatchedExpected += entry.defectMatch.matchedExpected;
    totalPredictedBlocking += entry.defectMatch.predictedBlockingTotal;
    totalMatchedPredicted += entry.defectMatch.matchedPredicted;
    weightedOverlapSum +=
      entry.defectMatch.timestampOverlapScore * Math.max(1, entry.defectMatch.expectedTotal);
  }

  const totalEntries = entries.length;
  const clipAgreementRate = totalEntries === 0 ? 0 : (truePass + trueFail) / totalEntries;
  const defectRecall = totalExpectedDefects === 0 ? 1 : totalMatchedExpected / totalExpectedDefects;
  const defectPrecision =
    totalPredictedBlocking === 0
      ? totalExpectedDefects === 0
        ? 1
        : 0
      : totalMatchedPredicted / totalPredictedBlocking;
  const combinedAgreementRate = (clipAgreementRate + defectRecall) / 2;
  const overlapWeightDenom = entries.reduce((s, e) => s + Math.max(1, e.defectMatch.expectedTotal), 0);
  const timestampOverlapScore = overlapWeightDenom === 0 ? 1 : weightedOverlapSum / overlapWeightDenom;

  const meetsTarget =
    clipAgreementRate >= TARGET_AGREEMENT_RATE &&
    defectRecall >= TARGET_AGREEMENT_RATE &&
    humanReferencePassed === humanReferenceTotal;

  return {
    evaluatedAt: new Date().toISOString(),
    liveMode,
    totalEntries,
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    clipConfusionMatrix: { truePass, trueFail, falsePass, falseFail },
    clipAgreementRate: Number(clipAgreementRate.toFixed(4)),
    humanReferencePassed,
    humanReferenceTotal,
    defectRecall: Number(defectRecall.toFixed(4)),
    defectPrecision: Number(defectPrecision.toFixed(4)),
    combinedAgreementRate: Number(combinedAgreementRate.toFixed(4)),
    timestampOverlapScore: Number(timestampOverlapScore.toFixed(4)),
    meetsTarget,
    entries,
  };
}

export function formatCalibrationSummary(report: CalibrationReport): string {
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
  const cm = report.clipConfusionMatrix;
  const lines = [
    `=== Multimodal Critic Calibration Report (${report.liveMode ? 'LIVE' : 'STUB'}) ===`,
    `Entries: ${report.totalEntries} | Total Cost: $${report.totalCostUsd.toFixed(4)}`,
    `Clip Confusion Matrix: TP(pass)=${cm.truePass} TN(fail)=${cm.trueFail} FP(false-pass)=${cm.falsePass} FN(false-fail)=${cm.falseFail}`,
    `Clip Agreement: ${pct(report.clipAgreementRate)} | Defect Recall: ${pct(report.defectRecall)} | Defect Precision: ${pct(report.defectPrecision)}`,
    `Timestamp Overlap Score: ${pct(report.timestampOverlapScore)} | Human Ref Pass: ${report.humanReferencePassed}/${report.humanReferenceTotal}`,
    `Gate (>= ${pct(TARGET_AGREEMENT_RATE)} + all human refs pass): ${report.meetsTarget ? 'PASS' : 'FAIL'}`,
    '',
    'Per-Clip Results:',
  ];
  for (const e of report.entries) {
    lines.push(
      `  - [${e.clipAgreement ? 'OK' : 'MISS'}] ${e.id} (${e.kind}): expectedPass=${e.expectedOverallPass} gotPass=${e.predictedOverallPass} (${e.verdict}) | matched=${e.defectMatch.matchedExpected}/${e.defectMatch.expectedTotal} blockingPred=${e.defectMatch.predictedBlockingTotal} overlap=${pct(e.defectMatch.timestampOverlapScore)} ($${e.costUsd.toFixed(4)})`,
    );
  }
  return lines.join('\n');
}
