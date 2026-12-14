import { z } from 'zod';
import {
  CRITIC_REPAIR_TARGETS,
  type MultimodalCriticDefect,
  type MultimodalCriticVerdict,
} from '../../types/production-bible';

export const DEFAULT_CALIBRATION_MAX_USD = 2.0;
export const DEFAULT_TIMESTAMP_TOLERANCE_SEC = 5.0;
export const TARGET_AGREEMENT_RATE = 0.85;

export const CalibrationExpectedDefectSchema = z.object({
  timestampSec: z.number().nonnegative(),
  toleranceSec: z.number().positive().default(DEFAULT_TIMESTAMP_TOLERANCE_SEC),
  category: z.string().min(1),
  repairTarget: z.enum(CRITIC_REPAIR_TARGETS).optional(),
  description: z.string().min(1),
});
export type CalibrationExpectedDefect = z.infer<typeof CalibrationExpectedDefectSchema>;

export const CalibrationEntrySchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['failed_cut', 'human_reference']),
  mp4Path: z.string().min(1),
  title: z.string().min(1),
  topic: z.string().min(1),
  targetSeconds: z.number().positive().default(180),
  productionBiblePath: z.string().optional(),
  skipRenderSpecChecks: z.boolean().optional(),
  expectedOverallPass: z.boolean(),
  expectedDefects: z.array(CalibrationExpectedDefectSchema).default([]),
});
export type CalibrationEntry = z.infer<typeof CalibrationEntrySchema>;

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
  const usedPredIdx = new Set<number>();
  const unmatchedExpected: CalibrationExpectedDefect[] = [];
  let proximitySum = 0;

  for (const exp of expectedDefects) {
    const tol = exp.toleranceSec ?? DEFAULT_TIMESTAMP_TOLERANCE_SEC;
    let bestIdx = -1;
    let bestScore = -1;

    for (let i = 0; i < predictedBlocking.length; i += 1) {
      if (usedPredIdx.has(i)) continue;
      const pred = predictedBlocking[i];
      const predTs = pred.timestampSec ?? 0;
      const delta = Math.abs(predTs - exp.timestampSec);
      if (delta > tol) continue;

      const targetBoost = exp.repairTarget && pred.repairTarget === exp.repairTarget ? 0.25 : 0;
      const catBoost =
        pred.category.toLowerCase().includes(exp.category.toLowerCase()) ||
        exp.category.toLowerCase().includes(pred.category.toLowerCase())
          ? 0.25
          : 0;
      const proximity = Math.max(0, 1 - delta / tol);
      const score = proximity + targetBoost + catBoost;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      usedPredIdx.add(bestIdx);
      const matchedPredTs = predictedBlocking[bestIdx].timestampSec ?? 0;
      const proximity = Math.max(0, 1 - Math.abs(matchedPredTs - exp.timestampSec) / tol);
      proximitySum += proximity;
    } else {
      unmatchedExpected.push(exp);
    }
  }

  const unmatchedPredicted = predictedBlocking.filter((_, i) => !usedPredIdx.has(i));
  const matchedExpected = expectedDefects.length - unmatchedExpected.length;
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
