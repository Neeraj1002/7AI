import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildStubResearchDossier } from '../research/stub';
import { buildStorySpine } from '../story-tests/beat-sheet';
import {
  loadProductionBible,
  ProductionBibleSchema,
  saveProductionBible,
  scriptOutputToBibleScript,
  storySpineToStoryArchitecture,
  type ProductionBible,
} from './production-bible';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('ProductionBible contract & persistence', () => {
  it('validates a full ProductionBible roundtrip and atomic save/load', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pb-test-'));
    tempDirs.push(dir);
    const filePath = path.join(dir, 'nested', 'production-bible.json');

    const spine = buildStorySpine({
      topic: 'Gravity-fed aqueducts',
      competingHooks: [
        'A stone channel crosses a valley with almost zero slope.',
        'Water flows uphill only when pressure is sealed inside a siphon.',
      ],
      selectedHookIndex: 0,
      beats: [
        {
          chapterTitle: 'The Slope Problem',
          openLoop: 'How do you move water 50 km without pumps?',
          want: 'Maintain steady flow',
          obstacle: 'Too steep erodes stone; too flat stalls',
          turn: 'Surveyors hold a constant 0.2% grade',
          payoff: 'Water arrives continuously at the reservoir',
          mechanismAnchors: ['0.2% gradient channel'],
        },
      ],
      verifiedAnchors: [{ claim: '0.2% gradient', unitBasis: 'slope', sourceRef: 'brief' }],
      consistencyRules: ['Keep siphon pressure distinct from open-channel slope.'],
    });

    const research = buildStubResearchDossier({
      topic: 'Gravity-fed aqueducts',
      briefText: 'The channel drops 2 meters per kilometer over 50 kilometers.',
      factPolicy: 'brief-only',
      sources: ['https://example.com/aqueduct'],
    });

    const bible: ProductionBible = {
      version: 1,
      runId: 'run-test-001',
      targetSeconds: 180,
      budgetUsd: 2.5,
      channelProfile: {
        offeredFormatKeys: ['chaptered-explainer'],
        direction: { preset: 'explainer', note: 'Clear mechanism focus' },
        script: { factPolicy: 'brief-only' },
      },
      research,
      storyArchitecture: storySpineToStoryArchitecture(spine, {
        centralQuestion: 'How does gravity move water 50 km without pumps?',
        targetSeconds: 180,
      }),
      script: scriptOutputToBibleScript(
        {
          scriptText: 'Chapter one narration text.',
          chapters: [{ title: 'The Slope Problem', text: 'Chapter one narration text.' }],
        },
        'approved',
      ),
      qaReports: {
        deterministic: { passed: true, checks: [{ name: 'brief-checks', passed: true }] },
        multimodalVerdicts: [{ verdict: 'stub_pass', rationale: 'Stub check passed', defects: [] }],
        repairHistory: [],
      },
      finalArtifact: {
        mp4Path: '/tmp/out.mp4',
        srtPath: '/tmp/out.srt',
        totalCostUsd: 0,
      },
    };

    const saved = await saveProductionBible(filePath, bible);
    expect(saved.version).toBe(1);

    const loaded = await loadProductionBible(filePath);
    expect(loaded).toEqual(saved);

    const files = await fs.readdir(path.dirname(filePath));
    expect(files).toEqual(['production-bible.json']);
  });

  it('rejects unsupported version numbers', () => {
    const res = ProductionBibleSchema.safeParse({
      version: 2,
      runId: 'bad-version',
      targetSeconds: 180,
      channelProfile: {},
    });
    expect(res.success).toBe(false);
  });
});
