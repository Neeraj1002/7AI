import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import {
  InMemorySpendReservationStore,
  buildOperationKey,
  createStillDispatchHooks,
} from './spend-reservations';
import {
  planVideoProduction,
} from '../agents/video-generation/plan';
import {
  planLongVideoProduction,
} from '../agents/video-generation/plan-long';
import {
  InMemoryVisualRepairRecordStore,
} from '../models/repositories/visual-repair-record.repository';
import {
  ProductionPlanSchema,
} from '../agents/video-generation/plan';
import {
  LONG_PLANNER_CONTRACT_VERSION,
  longPlanningInputHash,
  reusableLongPlanningCheckpoint,
} from '../agents/video-generation/plan-long';
import {
  planCheckpointHash,
} from './long-plan-checkpoint';
import {
  extractChannelTextRestrictions,
  resolveSceneTextPolicy,
  resolveAllScenePolicies,
  TextPolicyConflictError,
  type SceneRequirement,
} from '../agents/video-generation/text-policy';
import {
  buildShortPlannerSystemPrompt,
  buildLongPlannerSystemPrompt,
  buildStillCheckSystemPrompt,
} from '../prompts/system-prompts';
import {
  buildScenePromptForRequirement,
} from '../agents/video-generation/scene-prompts';
import {
  checkStills,
  strongerPrompt,
} from '../agents/video-generation/still-check';
import {
  composeTextOverlay,
  verifyComposedOverlay,
  computeOverlaySafeZones,
  boxesOverlap,
} from '../agents/video-generation/text-overlay';
import {
  bindSceneAssets,
  UnresolvedCriticalSceneError,
  validateScenePlan,
} from '../agents/video-generation/scene-mapping';
import type { LLMResponse } from '../llm';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'task7-accept-'));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function makeFixturePng(filePath: string, width: number, height: number, color: string, label?: string) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  if (label) {
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 48px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, width / 2, height / 2);
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, canvas.toBuffer('image/png'));
}

const mockLlm = (text: string, costUsd = '0.002'): LLMResponse => ({
  text,
  usage: { inputTokens: 800, outputTokens: 120 },
  stopReason: 'stop',
  costUsd,
  provider: 'anthropic',
  model: 'claude-haiku-4-5',
  maxOutputTokens: 4000,
});

describe('Task 7 Acceptance 1: Spend reservations, concurrency, crash/uncertain & repair+verify', () => {
  it('races duplicate requests and two workers competing for the last allowance with zero duplicate purchases', async () => {
    const store = new InMemorySpendReservationStore({
      runSpent: () => 0.08,
      channelSpent: () => 0.50,
      poolSpent: () => 0.50,
    });
    let providerCalls = 0;

    const opKeyA = buildOperationKey({
      runId: 'run-race',
      approvedInputRevision: 'rev-1',
      operationKind: 'still_generation',
      sceneKey: '0:0',
      authorizedAttempt: 1,
    });
    const opKeyB = buildOperationKey({
      runId: 'run-race',
      approvedInputRevision: 'rev-1',
      operationKind: 'still_generation',
      sceneKey: '0:1',
      authorizedAttempt: 1,
    });

    const limits = {
      runMaxCostUsd: 0.13, // $0.08 spent + $0.04 reserved = $0.12 <= $0.13, second worker needs $0.04 -> $0.16 > $0.13
      channelCeilingUsd: 10,
      poolCeilingUsd: 10,
    };

    // Duplicate tap on the exact same operationKey: only one can reserve & dispatch.
    const [dup1, dup2] = await Promise.all([
      store.reserveAtomic([{
        operationKey: opKeyA, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-race',
        approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:0',
        authorizedAttempt: 1, reservedUsd: 0.04,
      }], limits),
      store.reserveAtomic([{
        operationKey: opKeyA, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-race',
        approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:0',
        authorizedAttempt: 1, reservedUsd: 0.04,
      }], limits),
    ]);
    expect(dup1.ok).toBe(true);
    expect(dup2.ok).toBe(true); // reused_reserved before dispatch
    await store.markDispatched(opKeyA, { provider: 'openai', model: 'gpt-image-1' });
    providerCalls += 1;

    // Worker 2 competes for the last allowance with a different scene key: blocked because opKeyA is outstanding!
    const worker2 = await store.reserveAtomic([{
      operationKey: opKeyB, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-race',
      approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:1',
      authorizedAttempt: 1, reservedUsd: 0.04,
    }], limits);
    expect(worker2.ok).toBe(false);
    if (!worker2.ok) expect(worker2.kind).toBe('budget_exceeded');

    // A restart/duplicate request on opKeyA after dispatch cannot authorize another purchase!
    const afterDispatch = await store.reserveAtomic([{
      operationKey: opKeyA, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-race',
      approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:0',
      authorizedAttempt: 1, reservedUsd: 0.04,
    }], limits);
    expect(afterDispatch.ok).toBe(false);
    if (!afterDispatch.ok) expect(afterDispatch.kind).toBe('already_dispatched');

    // Settle once, then duplicate settlement is idempotent (no double accounting).
    const s1 = await store.settle(opKeyA, { actualUsd: 0.035, usageEventId: 'ue-1' });
    const s2 = await store.settle(opKeyA, { actualUsd: 0.035, usageEventId: 'ue-1' });
    expect(s1.alreadySettled).toBe(false);
    expect(s2.alreadySettled).toBe(true);
    expect(providerCalls).toBe(1);
  });

  it('handles crash before dispatch, unknown provider outcome, and unaffordable repair+verification with zero calls', async () => {
    const store = new InMemorySpendReservationStore({ runSpent: () => 0.05 });
    const crashKey = buildOperationKey({
      runId: 'run-crash',
      approvedInputRevision: 'rev-1',
      operationKind: 'still_generation',
      sceneKey: '0:0',
      authorizedAttempt: 1,
    });

    // Crash before dispatch: reserved row exists, never dispatched -> restart reuses exact key.
    const r1 = await store.reserveAtomic([{
      operationKey: crashKey, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-crash',
      approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:0',
      authorizedAttempt: 1, reservedUsd: 0.04,
    }], { runMaxCostUsd: 0.20 });
    expect(r1.ok).toBe(true);
    const r2 = await store.reserveAtomic([{
      operationKey: crashKey, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-crash',
      approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:0',
      authorizedAttempt: 1, reservedUsd: 0.04,
    }], { runMaxCostUsd: 0.20 });
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.kind).toBe('reused_reserved');

    // Dispatch and encounter unknown provider outcome -> markUncertain retains reservation & blocks retry.
    await store.markDispatched(crashKey);
    const unc = await store.markUncertain(crashKey, 'socket hang up after request sent');
    expect(unc.status).toBe('uncertain');
    const retryAfterUncertain = await store.reserveAtomic([{
      operationKey: crashKey, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-crash',
      approvedInputRevision: 'rev-1', operationKind: 'still_generation', sceneKey: '0:0',
      authorizedAttempt: 1, reservedUsd: 0.04,
    }], { runMaxCostUsd: 0.20 });
    expect(retryAfterUncertain.ok).toBe(false);
    if (!retryAfterUncertain.ok) expect(retryAfterUncertain.kind).toBe('uncertain');

    // Unaffordable repair + verification together: $0.05 spent + $0.04 uncertain = $0.09 committed.
    // Limit $0.12 -> remaining $0.03. Repair ($0.04) + Verification ($0.01) = $0.05 -> zero calls!
    let repairProviderCalls = 0;
    const repairKey = buildOperationKey({
      runId: 'run-crash', approvedInputRevision: 'rev-1', operationKind: 'still_repair', sceneKey: '0:1', authorizedAttempt: 2,
    });
    const verifyKey = buildOperationKey({
      runId: 'run-crash', approvedInputRevision: 'rev-1', operationKind: 'repair_verification', sceneKey: '0:1', authorizedAttempt: 2,
    });
    const bundleRes = await store.reserveAtomic([
      {
        operationKey: repairKey, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-crash',
        approvedInputRevision: 'rev-1', operationKind: 'still_repair', sceneKey: '0:1', authorizedAttempt: 2, reservedUsd: 0.04,
      },
      {
        operationKey: verifyKey, tenantId: 't1', channelId: 'c1', pipelineRunId: 'run-crash',
        approvedInputRevision: 'rev-1', operationKind: 'repair_verification', sceneKey: '0:1', authorizedAttempt: 2, reservedUsd: 0.01,
      },
    ], { runMaxCostUsd: 0.12, retryAllowanceUsd: 0.12, isRetryOrRepair: true });
    expect(bundleRes.ok).toBe(false);
    if (bundleRes.ok) {
      repairProviderCalls += 1;
    }
    expect(repairProviderCalls).toBe(0);
  });
});

describe('Task 7 Acceptance 2: Approved/edited scripts, changed chapters, legacy plans & entry points', () => {
  it('invalidates incompatible plan checkpoints on script/chapter edit while preserving legacy plans', () => {
    const ch1 = [{ title: 'One', text: 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu' }];
    const ch2 = [{ title: 'One', text: 'Alpha beta gamma delta epsilon zeta eta theta iota kappa EDITED mu' }];

    const h1 = longPlanningInputHash({ chapters: ch1, topic: 'Test', targetSeconds: 120 });
    const h2 = longPlanningInputHash({ chapters: ch2, topic: 'Test', targetSeconds: 120 });
    expect(h1).not.toBe(h2);

    const cpHash1 = planCheckpointHash({ runId: 'r1', chapters: ch1, topic: 'Test' });
    const cpHash2 = planCheckpointHash({ runId: 'r1', chapters: ch2, topic: 'Test' });
    expect(cpHash1).not.toBe(cpHash2);

    const checkpoint = {
      inputHash: h1,
      contractVersion: LONG_PLANNER_CONTRACT_VERSION,
      scenes: { '0:0': { words: 'Alpha beta gamma delta epsilon zeta', prompt: 'A quiet room', purpose: 'context' as const } },
    };
    const legacyV4Checkpoint = {
      inputHash: longPlanningInputHash({ chapters: ch1, topic: 'Test', targetSeconds: 120 }, 4),
      contractVersion: 4,
      scenes: { '0:0': { words: 'Alpha beta gamma delta epsilon zeta', prompt: 'A quiet room', purpose: 'context' as const } },
    };
    expect(reusableLongPlanningCheckpoint({ chapters: ch1, topic: 'Test', targetSeconds: 120 }, checkpoint)).toBeDefined();
    expect(reusableLongPlanningCheckpoint({ chapters: ch1, topic: 'Test', targetSeconds: 120 }, legacyV4Checkpoint)).toBeDefined();
    expect(reusableLongPlanningCheckpoint({ chapters: ch2, topic: 'Test', targetSeconds: 120 }, checkpoint)).toBeUndefined();

    // Legacy plan without sceneRequirements parses cleanly without inventing critical details.
    const legacyPlan = ProductionPlanSchema.parse({
      visualSource: 'ai-stills',
      stockFootageQuery: 'historic workshop',
      stillScenePrompts: ['A quiet wooden desk'],
      longScenes: [{ chapterIndex: 0, words: 'Alpha beta gamma delta epsilon zeta', prompt: 'A quiet wooden desk' }],
      captionStyle: 'sentence-grouped',
      audioLayer: 'calm',
      pacingNotes: 'Steady',
      rationale: 'Legacy plan',
    });
    expect(legacyPlan.sceneRequirements).toBeUndefined();
    expect(() => validateScenePlan(legacyPlan, ch1)).not.toThrow();

    // Verify actual prompt entry points do not contain contradictory blanket bans.
    expect(buildShortPlannerSystemPrompt(undefined, undefined, 6)).toContain('textMode is "generated"');
    expect(buildLongPlannerSystemPrompt({})).toContain('textMode "overlay"');
    expect(buildStillCheckSystemPrompt()).toContain('missing overlay in a raw "overlay" still is expected');
  });
});

describe('Task 7 Acceptance 3: Numbered puzzle door, exact software button overlay, ordinary scene & policy bans', () => {
  it('resolves policy bans, renders & verifies local fixtures, and preserves exact clue text on unrelated repair', async () => {
    // 1. Both kinds of channel text ban + ambiguous conflict.
    const artBan = extractChannelTextRestrictions({ visualNegativePrompt: 'no lettering in generated art' });
    expect(artBan.banGeneratedArtText).toBe(true);
    expect(artBan.banAllOnScreenText).toBe(false);

    // Art ban permits overlay!
    const overlayAllowed = resolveSceneTextPolicy({
      sceneId: '0:1',
      editorialRole: 'callout',
      exactText: [{ text: 'Export CSV', placement: 'button' }],
    }, artBan);
    expect(overlayAllowed.ok).toBe(true);
    if (overlayAllowed.ok) expect(overlayAllowed.requirement.textMode).toBe('overlay');

    // All-on-screen text ban rejects essential exact text before buying images.
    const allBan = extractChannelTextRestrictions({ visualNegativePrompt: 'no on-screen text anywhere' });
    expect(() => resolveAllScenePolicies([{
      sceneId: '0:1',
      editorialRole: 'callout',
      exactText: [{ text: 'Export CSV', placement: 'button' }],
    }], allBan)).toThrow(TextPolicyConflictError);

    // Ambiguous restriction surfaces conflict before buying images.
    const ambiguous = extractChannelTextRestrictions({ visualNegativePrompt: 'no text' });
    expect(() => resolveAllScenePolicies([{
      sceneId: '0:1',
      exactText: [{ text: 'Export CSV', placement: 'button' }],
    }], ambiguous)).toThrow(TextPolicyConflictError);

    // 2. Render local fixtures: numbered puzzle door ('generated'), software button ('overlay'), ordinary ('none').
    const doorReq: SceneRequirement = {
      sceneId: '0:0',
      criticalElements: ['heavy iron door', 'brass lock'],
      editorialRole: 'clue',
      exactText: [{ text: '42', placement: 'door', required: true, surfaceMaterial: 'painted iron' }],
      prohibitedElements: ['modern keypad'],
      textMode: 'generated',
      clueRevealPair: { pairId: 'door-code', role: 'clue', minDwellMs: 1200 },
    };
    const buttonReq: SceneRequirement = {
      sceneId: '0:1',
      criticalElements: ['clean analytics dashboard'],
      editorialRole: 'callout',
      exactText: [{ text: 'Export CSV', placement: 'button', required: true }],
      prohibitedElements: [],
      textMode: 'overlay',
    };
    const ordinaryReq: SceneRequirement = {
      sceneId: '0:2',
      criticalElements: ['sunlit corridor'],
      editorialRole: 'none',
      exactText: [],
      prohibitedElements: [],
      textMode: 'none',
    };

    const doorPrompt = buildScenePromptForRequirement('A heavy iron door in a dimly lit cellar', { safetyNegatives: true }, doorReq);
    expect(doorPrompt).toContain('Exact in-art lettering required: "42" on painted iron (door)');
    expect(doorPrompt).not.toContain('no text or lettering in the image');

    const buttonPrompt = buildScenePromptForRequirement('A clean dark-mode analytics dashboard', { safetyNegatives: true }, buttonReq);
    expect(buttonPrompt).toContain('Clean text-free background');

    // Render 9:16 phone-width overlay fixture & verify it does not overlap captions!
    const rawButtonPath = path.join(tmpDir, 'raw-button.png');
    const composedButtonPath = path.join(tmpDir, 'composed-button.png');
    await makeFixturePng(rawButtonPath, 1080, 1920, '#1e293b');
    const composed = await composeTextOverlay({
      inputImagePath: rawButtonPath,
      outputImagePath: composedButtonPath,
      requirement: { ...buttonReq, exactText: [{ text: 'Export CSV', placement: 'bottom', required: true }] },
      format: 'short',
      captionsEnabled: true,
    });
    const verified = await verifyComposedOverlay({
      composedImagePath: composed.outputPath,
      expectedWidth: 1080,
      expectedHeight: 1920,
      requirement: { ...buttonReq, exactText: [{ text: 'Export CSV', placement: 'bottom', required: true }] },
      format: 'short',
      captionsEnabled: true,
      placements: composed.placements,
    });
    expect(verified.ok).toBe(true);
    const zones = computeOverlaySafeZones({ width: 1080, height: 1920, format: 'short', captionsEnabled: true });
    expect(boxesOverlap(composed.placements[0].box, zones.captionZone)).toBe(false);
    const imgCheck = await loadImage(composedButtonPath);
    expect(imgCheck.width).toBe(1080);
    expect(imgCheck.height).toBe(1920);

    // 3. Check stills: wrong clue number is material; missing overlay in raw still is expected.
    const doorImg = path.join(tmpDir, 'door.png');
    const ordinaryImg = path.join(tmpDir, 'ordinary.png');
    await makeFixturePng(doorImg, 1536, 1024, '#332211', '99'); // wrong clue number!
    await makeFixturePng(ordinaryImg, 1536, 1024, '#88aa88');

    const ask = vi.fn(async (_sys: string, content: string) => {
      if (content.includes('42')) {
        return mockLlm(JSON.stringify({
          results: [
            { image: 1, issues: [{ kind: 'text', detail: 'door shows 99 instead of required 42' }] },
            { image: 2, issues: [] },
            { image: 3, issues: [] },
          ],
        }));
      }
      return mockLlm(JSON.stringify({ results: [{ image: 1, issues: [] }] }));
    });
    const checks = await checkStills({
      topic: 'Puzzle room',
      cacheDir: tmpDir,
      stills: [
        { sceneIndex: 0, imagePath: doorImg, narration: 'The door was marked 42.', requirement: doorReq },
        { sceneIndex: 1, imagePath: rawButtonPath, narration: 'Click Export CSV.', requirement: buttonReq },
        { sceneIndex: 2, imagePath: ordinaryImg, narration: 'A sunlit hall.', requirement: ordinaryReq },
      ],
      deps: { thumbnail: async () => 'thumb', ask },
    });
    expect(checks[0].issues).toHaveLength(1);
    expect(checks[1].issues).toHaveLength(0); // missing overlay in raw still is expected
    expect(checks[2].issues).toHaveLength(0);

    // Unrelated repair on generated-text scene preserves exact text "42" and critical elements!
    const repairPrompt = strongerPrompt(doorPrompt, [{ kind: 'contradiction', detail: 'extra modern keypad on wall' }], doorReq);
    expect(repairPrompt).toContain('"42"');
    expect(repairPrompt).toContain('heavy iron door');
  });
});

describe('Task 7 Acceptance 4: Critical asset binding vs ordinary fallback', () => {
  it('blocks neighbour substitution for critical scenes (role or required text) and allows it for ordinary scenes', async () => {
    const s0 = path.join(tmpDir, 's0.png');
    const s2 = path.join(tmpDir, 's2.png');
    await makeFixturePng(s0, 100, 100, '#111111');
    await makeFixturePng(s2, 100, 100, '#333333');

    // Middle scene (index 1) has an editorialRole -> critical -> unresolved!
    await expect(bindSceneAssets({
      sceneCount: 3,
      imagePaths: [s0, s2],
      promptIndexes: [0, 2],
      sceneIds: ['0:0', '0:1', '0:2'],
      sceneRequirements: [
        { sceneId: '0:0', criticalElements: [], editorialRole: 'none', exactText: [], prohibitedElements: [], textMode: 'none' },
        { sceneId: '0:1', criticalElements: ['vault'], editorialRole: 'clue', exactText: [], prohibitedElements: [], textMode: 'none' },
        { sceneId: '0:2', criticalElements: [], editorialRole: 'none', exactText: [], prohibitedElements: [], textMode: 'none' },
      ],
    })).rejects.toThrow(UnresolvedCriticalSceneError);

    // Middle scene (index 1) has required exactText WITHOUT an editorial role -> still critical -> unresolved!
    await expect(bindSceneAssets({
      sceneCount: 3,
      imagePaths: [s0, s2],
      promptIndexes: [0, 2],
      sceneIds: ['0:0', '0:1', '0:2'],
      sceneRequirements: [
        undefined,
        { sceneId: '0:1', criticalElements: [], editorialRole: 'none', exactText: [{ text: '42', required: true }], prohibitedElements: [], textMode: 'generated' },
        undefined,
      ],
    })).rejects.toThrow(UnresolvedCriticalSceneError);

    // Noncritical middle scene -> eligible for neighbour fallback!
    const bound = await bindSceneAssets({
      sceneCount: 3,
      imagePaths: [s0, s2],
      promptIndexes: [0, 2],
      sceneIds: ['0:0', '0:1', '0:2'],
      sceneRequirements: [undefined, undefined, undefined],
    });
    expect(bound[1].substituted).toBe(true);
    expect(bound[1].sourceSceneIndex).toBe(0);
    expect(bound[1].imagePath).toBe(s0);
  });
});

describe('Task 7 Acceptance 5: Repair records across all three text modes, resumed repairs & unknown spend', () => {
  it('persists resolvedTextMode at dispatch time, handles resumed repairs and keeps unknown cost distinct from zero', async () => {
    const store = new InMemoryVisualRepairRecordStore();
    for (const mode of ['none', 'generated', 'overlay'] as const) {
      const opKey = `run-1:rev-1:targeted_repair:0:${mode}`;
      await store.recordDispatch({
        pipelineRunId: 'run-1',
        briefRevision: 'rev-1',
        presetKey: 'explainer',
        sceneId: `0:${mode}`,
        defectCategory: 'visual_mismatch',
        repairReason: `fix ${mode}`,
        operationKey: opKey,
        resolvedTextMode: mode,
        outcome: 'pending',
        actualCostUsd: null,
      });
    }

    // Resumed repair: idempotent recordDispatch preserves original resolvedTextMode; settle updates cost.
    const resumed = await store.recordDispatch({
      pipelineRunId: 'run-1',
      briefRevision: 'rev-1',
      presetKey: 'explainer',
      sceneId: '0:generated',
      defectCategory: 'visual_mismatch',
      repairReason: 'fix generated',
      operationKey: 'run-1:rev-1:targeted_repair:0:generated',
      resolvedTextMode: 'generated',
      outcome: 'pending',
      actualCostUsd: null,
    });
    expect(resumed.resolvedTextMode).toBe('generated');

    // Settle one with $0 (cached), one with real spend, and one uncertain (null).
    await store.settleOutcome({
      pipelineRunId: 'run-1',
      operationKey: 'run-1:rev-1:targeted_repair:0:none',
      outcome: 'repaired',
      actualCostUsd: 0,
      provider: 'openai',
      model: 'gpt-image-1',
    });
    await store.settleOutcome({
      pipelineRunId: 'run-1',
      operationKey: 'run-1:rev-1:targeted_repair:0:generated',
      outcome: 'repaired',
      actualCostUsd: 0.04,
      usageEventId: 'ue-gen',
      provider: 'openai',
      model: 'gpt-image-1',
    });
    await store.settleOutcome({
      pipelineRunId: 'run-1',
      operationKey: 'run-1:rev-1:targeted_repair:0:overlay',
      outcome: 'uncertain',
      actualCostUsd: null,
    });

    const list = await store.listForRun('run-1');
    expect(list.map((r) => r.resolvedTextMode)).toEqual(['none', 'generated', 'overlay']);
    expect(list[0].actualCostUsd).toBe(0);
    expect(list[1].actualCostUsd).toBe(0.04);
    expect(list[1].usageEventId).toBe('ue-gen');
    expect(list[2].actualCostUsd).toBeNull();
    expect(list[2].outcome).toBe('uncertain');
  });
});

describe('Task 7 Production-Path Wiring: hooks, policy enforcement in planners, and overlay re-composition', () => {
  it('createStillDispatchHooks reserves, marks dispatched with idempotencyKeys, settles, and marks uncertain on failure', async () => {
    const store = new InMemorySpendReservationStore({ runSpent: () => 0 });
    const hooks = createStillDispatchHooks({
      ctx: {
        store,
        tenantId: 't1',
        channelId: 'c1',
        runId: 'run-hooks',
        approvedInputRevision: 'rev-1',
        authorizedAttempt: 1,
        limits: { runMaxCostUsd: 0.2 },
        stillPriceUsd: 0.04,
      },
      operationKind: 'still_generation',
      sceneKeys: ['0:0', '0:1'],
      model: 'gpt-image-1',
    });

    expect(hooks.idempotencyKeys).toHaveLength(2);
    await hooks.onBeforeStillDispatch({ index: 0, idempotencyKey: hooks.idempotencyKeys[0] });
    expect((await store.getByOperationKey(hooks.idempotencyKeys[0]))?.status).toBe('dispatched');

    await hooks.settleStill({ index: 0, costUsd: 0.038, model: 'gpt-image-1', requestId: 'req-1' });
    const settled = await store.getByOperationKey(hooks.idempotencyKeys[0]);
    expect(settled?.status).toBe('settled');
    expect(settled?.actualUsd).toBe(0.038);

    await hooks.onBeforeStillDispatch({ index: 1, idempotencyKey: hooks.idempotencyKeys[1] });
    await hooks.markPendingUncertain(new Error('network timeout'));
    const uncertain = await store.getByOperationKey(hooks.idempotencyKeys[1]);
    expect(uncertain?.status).toBe('uncertain');
  });

  it('planVideoProduction and planLongVideoProduction reject TextPolicyConflictError before any LLM call', async () => {
    await expect(
      planVideoProduction({
        scriptText: 'Click Export CSV now.',
        topic: 'Tutorial',
        visualNegativePrompt: 'no on-screen text anywhere',
        sceneRequirements: [{ sceneId: 'short:0', exactText: [{ text: 'Export CSV', placement: 'button' }] }],
      }),
    ).rejects.toThrow(TextPolicyConflictError);

    await expect(
      planLongVideoProduction({
        chapters: [{ title: 'One', text: 'Click Export CSV to download the file.' }],
        topic: 'Tutorial',
        targetSeconds: 120,
        visualNegativePrompt: 'no on-screen text anywhere',
        sceneRequirements: [{ sceneId: '0:0', exactText: [{ text: 'Export CSV', placement: 'button' }] }],
      }),
    ).rejects.toThrow(TextPolicyConflictError);
  });

  it('re-applies and verifies overlay composition when repairing an overlay scene', async () => {
    const rawOverlayPath = path.join(tmpDir, 'raw-repair-bg.png');
    const composedOverlayPath = path.join(tmpDir, 'composed-repair.png');
    await makeFixturePng(rawOverlayPath, 1536, 1024, '#0f172a');
    const req: SceneRequirement = {
      sceneId: '0:0',
      criticalElements: ['analytics screen'],
      editorialRole: 'callout',
      exactText: [{ text: 'Export CSV', placement: 'button', required: true }],
      prohibitedElements: [],
      textMode: 'overlay',
    };
    const composed = await composeTextOverlay({
      inputImagePath: rawOverlayPath,
      outputImagePath: composedOverlayPath,
      requirement: req,
      format: 'long',
      captionsEnabled: false,
    });
    const verified = await verifyComposedOverlay({
      composedImagePath: composed.outputPath,
      expectedWidth: composed.width,
      expectedHeight: composed.height,
      requirement: req,
      format: 'long',
      captionsEnabled: false,
      placements: composed.placements,
    });
    expect(verified.ok).toBe(true);
    expect(verified.checkedLabels).toEqual(['Export CSV']);
  });
});
