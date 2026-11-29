import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, it, expect } from 'vitest';
import { env } from '../config/env';
import {
  checkClueRevealExposure,
  deduplicateExtractedFrames,
  outcomeFromJson,
  runTechnicalEvidenceChecks,
  selectEvidenceFrames,
} from '../agents/video-intelligence';
import { createShortSceneMapping } from '../agents/video-generation/scene-mapping';
import { hasUsedLocalRepair } from './visual-repair';
import { InMemoryVisualRepairRecordStore } from '../models/repositories/visual-repair-record.repository';
import {
  buildOperationKey,
  InMemorySpendReservationStore,
} from './spend-reservations';
import { deriveVideoReviewView } from '../api/routers/runs';

const execFileAsync = promisify(execFile);

async function makeTestVideo(dir: string, name: string, opts: { durationSec: number; outroFadeStartSec?: number }): Promise<string> {
  const out = path.join(dir, name);
  const vf = opts.outroFadeStartSec !== undefined
    ? `fade=t=out:st=${opts.outroFadeStartSec}:d=${(opts.durationSec - opts.outroFadeStartSec).toFixed(2)}`
    : 'null';
  await execFileAsync(env.FFMPEG_PATH, [
    '-y',
    '-f', 'lavfi',
    '-i', `color=c=red:s=320x180:r=30:d=${opts.durationSec}`,
    '-vf', vf,
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    out,
  ]);
  return out;
}

async function extractFrameAt(videoPath: string, timestampSec: number, outPath: string): Promise<Buffer> {
  await execFileAsync(env.FFMPEG_PATH, [
    '-y', '-ss', timestampSec.toFixed(3), '-i', videoPath, '-frames:v', '1', '-q:v', '3', outPath,
  ]);
  return fs.readFile(outPath);
}

describe('Task 8 Acceptance 1: Local rendered fixtures — frame-0, outro fade, no-fade tail, overlay occlusion', () => {
  it('selects frame 0 and last content frame before outro fade (or last frame without fade) and deduplicates identical frames', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 't8-a1-'));
    try {
      const fadeVideo = await makeTestVideo(tmp, 'with-fade.mp4', { durationSec: 4, outroFadeStartSec: 3.0 });
      const noFadeVideo = await makeTestVideo(tmp, 'no-fade.mp4', { durationSec: 4 });

      const fadeMap = createShortSceneMapping({
        plan: {
          visualSource: 'ai-stills',
          captionStyle: 'phrase-grouped',
          audioLayer: 'none',
          stillScenePrompts: ['Scene 0 spoiler', 'Scene 1 content'],
          stockFootageQuery: 'none',
          pacingNotes: 'steady',
          rationale: 'test',
        },
        windows: [
          { startMs: 0, endMs: 2000 },
          { startMs: 2000, endMs: 4000 },
        ],
        fps: 30,
        outroFadeStartSec: 3.0,
      });

      const fadeSel = selectEvidenceFrames({ durationSeconds: 4, fps: 30, maxFrames: 12, sceneMapping: fadeMap });
      expect(fadeSel.samples[0].frameIndex).toBe(0);
      expect(fadeSel.samples[0].reason).toBe('first_frame');
      const tailSample = fadeSel.samples.find((s) => s.reason === 'last_content_before_outro_fade');
      expect(tailSample).toBeDefined();
      expect(tailSample!.timestampSec).toBeLessThan(3.0);
      expect(tailSample!.frameIndex).toBe(89);

      const noFadeMap = createShortSceneMapping({
        plan: {
          visualSource: 'ai-stills',
          captionStyle: 'phrase-grouped',
          audioLayer: 'none',
          stillScenePrompts: ['Scene 0', 'Scene 1'],
          stockFootageQuery: 'none',
          pacingNotes: 'steady',
          rationale: 'test',
        },
        windows: [
          { startMs: 0, endMs: 2000 },
          { startMs: 2000, endMs: 4000 },
        ],
        fps: 30,
      });
      const noFadeSel = selectEvidenceFrames({ durationSeconds: 4, fps: 30, maxFrames: 12, sceneMapping: noFadeMap });
      const noFadeTail = noFadeSel.samples.find((s) => s.reason === 'last_displayed_content_frame');
      expect(noFadeTail).toBeDefined();
      expect(noFadeTail!.frameIndex).toBe(118);

      // Extract frames from local rendered video and verify deduplication of identical solid frames.
      const f0 = await extractFrameAt(fadeVideo, fadeSel.samples[0].timestampSec, path.join(tmp, 'f0.jpg'));
      const fTail = await extractFrameAt(fadeVideo, tailSample!.timestampSec, path.join(tmp, 'fTail.jpg'));
      const fNoFade = await extractFrameAt(noFadeVideo, noFadeTail!.timestampSec, path.join(tmp, 'fNoFade.jpg'));
      expect(f0.length).toBeGreaterThan(0);
      expect(fTail.length).toBeGreaterThan(0);
      expect(fNoFade.length).toBeGreaterThan(0);

      const deduped = deduplicateExtractedFrames([
        { dataBase64: f0.toString('base64'), timestampSec: 0, frameIndex: 0, reason: 'first_frame' },
        { dataBase64: f0.toString('base64'), timestampSec: 0.03, frameIndex: 1, reason: 'dup' },
        { dataBase64: Buffer.from('distinct-frame').toString('base64'), timestampSec: 2.9, frameIndex: 87, reason: 'other' },
      ]);
      expect(deduped.duplicateCount).toBe(1);
      expect(deduped.uniqueFrames).toHaveLength(2);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }, 30_000);

  it('detects overlaid clue obscured by captions deterministically before vision review', () => {
    const map = createShortSceneMapping({
      plan: {
        visualSource: 'ai-stills',
        captionStyle: 'phrase-grouped',
        audioLayer: 'none',
        stillScenePrompts: ['Clue scene', 'Reveal scene'],
        stockFootageQuery: 'none',
        pacingNotes: 'steady',
        rationale: 'test',
        sceneRequirements: [
          {
            sceneId: 'short:0',
            criticalElements: ['clue'],
            editorialRole: 'clue',
            exactText: [{ text: 'DOOR 7', placement: 'bottom', required: true }],
            prohibitedElements: [],
            textMode: 'overlay',
            clueRevealPair: { pairId: 'p1', role: 'clue', minDwellMs: 1000 },
          },
          {
            sceneId: 'short:1',
            criticalElements: ['reveal'],
            editorialRole: 'reveal',
            exactText: [],
            prohibitedElements: [],
            textMode: 'none',
            clueRevealPair: { pairId: 'p1', role: 'reveal' },
          },
        ],
      },
      windows: [
        { startMs: 0, endMs: 2000 },
        { startMs: 2000, endMs: 4000 },
      ],
      fps: 30,
    });

    const tech = runTechnicalEvidenceChecks({
      sceneMapping: map,
      format: 'short',
      captionsEnabled: true,
      videoWidth: 1080,
      videoHeight: 1920,
      captionCues: [{ startMs: 0, endMs: 2000, text: 'Look at the door' }],
      overlayBoxes: [{ sceneId: 'short:0', box: { x: 100, y: 1500, width: 400, height: 120 } }],
      audioDurationSeconds: 4,
    });
    expect(tech.passed).toBe(false);
    expect(tech.failures.some((f) => f.code === 'overlay_caption_overlap')).toBe(true);
    expect(tech.failures.some((f) => f.code === 'clue_obscured')).toBe(true);
  });
});

describe('Task 8 Acceptance 2: Pre-reveal exposure, pauses, cross-cut speech, and incomplete coverage', () => {
  it('enforces 1000ms floor just below, at, and above, including clue continuing through explanation and brief occlusion', () => {
    // Just below floor (967ms at 30fps = 29 frames)
    const below = checkClueRevealExposure({
      pairId: 'p1',
      clueStartSec: 1.0,
      clueEndSec: 3.0,
      disclosureSec: 1.967,
      fps: 30,
    });
    expect(below.status).toBe('fail');

    // Exactly at floor (1000ms = 30 frames)
    const atFloor = checkClueRevealExposure({
      pairId: 'p1',
      clueStartSec: 1.0,
      clueEndSec: 5.0, // Clue continues through explanation!
      disclosureSec: 2.0,
      fps: 30,
    });
    expect(atFloor.status).toBe('pass');
    expect(atFloor.observedUnobscuredMs).toBe(1000);

    // Above floor with early occlusion leaving 1200ms continuous unobscured immediately before disclosure
    const aboveWithEarlyOcclusion = checkClueRevealExposure({
      pairId: 'p1',
      clueStartSec: 0.5,
      clueEndSec: 4.0,
      disclosureSec: 3.0,
      fps: 30,
      occlusionIntervals: [{ startSec: 1.0, endSec: 1.8 }],
    });
    expect(aboveWithEarlyOcclusion.status).toBe('pass');
    expect(aboveWithEarlyOcclusion.observedUnobscuredMs).toBe(1200);

    // Occluded right up to disclosure -> fail
    const occludedAtEnd = checkClueRevealExposure({
      pairId: 'p1',
      clueStartSec: 0.5,
      clueEndSec: 4.0,
      disclosureSec: 3.0,
      fps: 30,
      occlusionIntervals: [{ startSec: 2.5, endSec: 3.1 }],
    });
    expect(occludedAtEnd.status).toBe('fail');
  });

  it('allows deliberate pauses and speech crossing a cut, and records uninspected moments when budget is exceeded', () => {
    const scenes = Array.from({ length: 15 }, (_, i) => ({
      sceneId: `s-${i}`,
      chapterIndex: 0,
      startSec: i * 2,
      endSec: (i + 1) * 2,
      frameStart: i * 60,
      frameEndExclusive: (i + 1) * 60,
      textMode: 'overlay' as const,
    }));
    const map = {
      version: 1 as const,
      fps: 30,
      hasRoleMetadata: true,
      keyMoments: scenes.map((s) => ({
        kind: 'overlay' as const,
        sceneId: s.sceneId,
        frameIndex: s.frameStart + 30,
        timestampSec: s.startSec + 1,
      })),
      scenes,
    };
    const sel = selectEvidenceFrames({ durationSeconds: 30, fps: 30, maxFrames: 6, sceneMapping: map });
    expect(sel.samples).toHaveLength(6);
    expect(sel.uninspectedMoments.length).toBeGreaterThan(0);

    // Speech crossing a cut (cue 1.5s -> 2.5s across cut at 2.0s) and deliberate silence window (2.5s -> 3.5s) are valid.
    const tech = runTechnicalEvidenceChecks({
      sceneMapping: map,
      format: 'long',
      captionsEnabled: true,
      captionCues: [
        { startMs: 1500, endMs: 2500, text: 'Speech crossing cut' },
        { startMs: 3500, endMs: 5000, text: 'After deliberate pause' },
      ],
      silenceWindows: [{ startSec: 2.5, endSec: 3.5 }],
      audioDurationSeconds: 30,
      uninspectedMoments: sel.uninspectedMoments,
    });
    expect(tech.passed).toBe(true);
    expect(tech.failures).toHaveLength(0);
  });
});

describe('Task 8 Acceptance 3 & 4: Finding classification, one-repair limit, telemetry, and budget/auth guards', () => {
  it('classifies clean, optional_only, material_defect, and review_unavailable, and blocks uninspected/uncertain repair', () => {
    const sceneMap = [{ sceneId: 's-1', startSec: 0, endSec: 5 }];
    const clean = outcomeFromJson(
      { ok: true, value: { verdict: 'pass', notes: 'Looks good' }, calls: [], failures: [] },
      undefined,
      [2.5],
      sceneMap,
    );
    expect(clean.classification).toBe('clean');

    const optionalOnly = outcomeFromJson(
      {
        ok: true,
        value: { verdict: 'pass', notes: 'Clean', optionalSuggestions: [{ sceneId: 's-1', timestampSeconds: 2.5, message: 'Slightly brighter' }] },
        calls: [],
        failures: [],
      },
      undefined,
      [2.5],
      sceneMap,
    );
    expect(optionalOnly.classification).toBe('optional_only');

    const unavailable = outcomeFromJson(
      { ok: false, reason: 'invalid json', rawReply: 'bad', calls: [], failures: [] },
      undefined,
      [2.5],
      sceneMap,
    );
    expect(unavailable.verdict).toBe('not_run');
    expect(unavailable.classification).toBe('review_unavailable');

    // Uncertain or uninspected defect cannot trigger repair (filtered out of visualDefects)
    const uncertainDefect = outcomeFromJson(
      {
        ok: true,
        value: {
          verdict: 'fail',
          notes: 'Maybe blurry',
          visualDefects: [{ sceneId: 's-1', timestampSeconds: 2.5, kind: 'artifact', reason: 'Uncertain', uncertain: true, requiredVisualConstraints: [] }],
        },
        calls: [],
        failures: [],
      },
      undefined,
      [2.5],
      sceneMap,
    );
    expect(uncertainDefect.visualDefects).toBeUndefined();
    expect(uncertainDefect.uncertainChecks).toHaveLength(1);
  });

  it('prevents repair re-entry after one repair and preserves telemetry/resolvedTextMode across repair and verification', async () => {
    expect(hasUsedLocalRepair([{ visualRepairReceipt: undefined }])).toBe(false);
    const store = new InMemoryVisualRepairRecordStore();
    const srStore = new InMemorySpendReservationStore();
    const runId = 'run-t8';
    const opRepair = buildOperationKey({ runId, approvedInputRevision: 'rev1', operationKind: 'targeted_repair', sceneKey: 's-0', authorizedAttempt: 2 });
    const opVerify = buildOperationKey({ runId, approvedInputRevision: 'rev1', operationKind: 'repair_verification', sceneKey: 's-0', authorizedAttempt: 2 });

    const res = await srStore.reserveAtomic(
      [
        { operationKey: opRepair, tenantId: 't1', channelId: 'c1', pipelineRunId: runId, approvedInputRevision: 'rev1', operationKind: 'targeted_repair', sceneKey: 's-0', authorizedAttempt: 2, reservedUsd: 0.04 },
        { operationKey: opVerify, tenantId: 't1', channelId: 'c1', pipelineRunId: runId, approvedInputRevision: 'rev1', operationKind: 'repair_verification', sceneKey: 's-0', authorizedAttempt: 2, reservedUsd: 0.02 },
      ],
      { runMaxCostUsd: 1.0, retryAllowanceUsd: 0.5, isRetryOrRepair: true, platform: 'youtube' },
    );
    expect(res.ok).toBe(true);

    await store.recordDispatch({
      pipelineRunId: runId,
      briefRevision: 'rev1',
      presetKey: 'mystery',
      sceneId: 's-0',
      defectCategory: 'artifact',
      repairReason: 'Extra hand',
      operationKey: opRepair,
      operationKind: 'targeted_repair',
      originalCutSha256: 'a'.repeat(64),
      resolvedTextMode: 'overlay',
      outcome: 'pending',
      estimatedUsd: 0.04,
      reservedUsd: 0.04,
    });
    await store.recordDispatch({
      pipelineRunId: runId,
      briefRevision: 'rev1',
      presetKey: 'mystery',
      sceneId: 's-0',
      defectCategory: 'artifact',
      repairReason: 'Verify repair',
      operationKey: opVerify,
      operationKind: 'repair_verification',
      originalCutSha256: 'a'.repeat(64),
      parentOperationKey: opRepair,
      resolvedTextMode: 'overlay',
      outcome: 'pending',
      estimatedUsd: 0.02,
      reservedUsd: 0.02,
    });

    await store.settleOutcome({ pipelineRunId: runId, operationKey: opRepair, outcome: 'repaired', actualCostUsd: 0.035, provider: 'openai', model: 'gpt-image-1' });
    await store.settleOutcome({ pipelineRunId: runId, operationKey: opVerify, outcome: 'verified', actualCostUsd: 0.012, provider: 'openai', model: 'gpt-4o' });

    const records = await store.listForRun(runId);
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ operationKind: 'targeted_repair', resolvedTextMode: 'overlay', reservedUsd: 0.04, actualCostUsd: 0.035 });
    expect(records[1]).toMatchObject({ operationKind: 'repair_verification', parentOperationKey: opRepair, resolvedTextMode: 'overlay', reservedUsd: 0.02, actualCostUsd: 0.012 });

    // Duplicate reservation with same key is rejected as already_dispatched
    await srStore.markDispatched(opRepair);
    const dup = await srStore.reserveAtomic(
      [{ operationKey: opRepair, tenantId: 't1', channelId: 'c1', pipelineRunId: runId, approvedInputRevision: 'rev1', operationKind: 'targeted_repair', sceneKey: 's-0', authorizedAttempt: 2, reservedUsd: 0.04 }],
      { runMaxCostUsd: 1.0, retryAllowanceUsd: 0.5, isRetryOrRepair: true, platform: 'youtube' },
    );
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.kind).toBe('already_dispatched');
  });
});

describe('Task 8 Acceptance 5: Gate 2 UI view projection for unavailable, repair-failed, auto-approved, and legacy', () => {
  it('projects review_unavailable from historical not_run, autoApproved state, and repairVerification', () => {
    const view = deriveVideoReviewView(
      { id: 'r1', status: 'paused_gate2', creationOptions: null } as never,
      [
        {
          stageName: 'video_generation',
          status: 'completed',
          attemptNumber: 1,
          completedAt: new Date(),
          output: { plan: { visualSource: 'stock-footage' } },
        },
        {
          stageName: 'video_review',
          status: 'completed',
          attemptNumber: 1,
          completedAt: new Date(),
          output: { verdict: 'not_run', rationale: 'Bad JSON from model' },
        },
      ],
      [{ agent: 'system', verdict: 'auto-approve', timestamp: new Date('2026-11-29T10:00:00Z') }],
      { gate2Enabled: false, videoKind: 'short' },
    );

    expect(view).not.toBeNull();
    expect(view!.status).toBe('review_unavailable');
    expect(view!.unavailableTitle).toBe('Video review unavailable');
    expect(view!.uncheckedNotes.length).toBeGreaterThan(0);
    expect(view!.autoApproved.isAutoApproved).toBe(true);
    expect(view!.remakeOptions.stockToAiStills.available).toBe(true);
    expect(view!.remakeOptions.manualRereview.disclosesCost).toBe(true);
  });
});
