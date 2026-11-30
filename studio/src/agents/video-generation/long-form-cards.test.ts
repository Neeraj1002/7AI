import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const generateStillsMock = vi.hoisted(() =>
  vi.fn(async (params: { scenePrompts: string[] }) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lf-cards-stills-'));
    const imagePaths = await Promise.all(
      params.scenePrompts.map(async (_, i) => {
        const p = path.join(dir, `still-${i}.png`);
        await fs.writeFile(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        return p;
      }),
    );
    return {
      imagePaths,
      promptIndexes: params.scenePrompts.map((_, i) => i),
      cachedCount: 0,
      provider: 'openai' as const,
      model: 'gpt-image-2.5-flare-2026-09-08',
      costUsd: '0.005000',
    };
  }),
);

vi.mock('../../ai-visuals', () => ({ generateStills: generateStillsMock }));
vi.mock('./long-narration', () => ({
  narrateChapters: vi.fn(async () => ({
    audioPath: '/tmp/voice.wav',
    durationSeconds: 10,
    ttsCharacters: 60,
    ttsCostUsd: 0.001,
    transcriptionSeconds: 10,
    transcriptionCostUsd: 0.001,
    words: [
      { text: 'Chapter', startSec: 0, endSec: 0.5 },
      { text: 'one', startSec: 0.5, endSec: 1.0 },
      { text: 'opening', startSec: 1.0, endSec: 2.0 },
      { text: 'Next', startSec: 5.0, endSec: 5.5 },
      { text: 'scene', startSec: 5.5, endSec: 6.0 },
      { text: 'here', startSec: 6.0, endSec: 7.0 },
    ],
    chapterTimings: [{ chapterIndex: 0, startSec: 0, endSec: 10 }],
  })),
}));
vi.mock('./long-render', async (orig) => {
  const actual = await orig<typeof import('./long-render')>();
  return {
    ...actual,
    mixLongAudio: vi.fn(async () => ({ audioPath: '/tmp/mixed.m4a', durationSeconds: 10, bedGainDb: -15, usedTracks: [] })),
    renderChapterSegments: vi.fn(async () => ['/tmp/chapter-0.mp4']),
    joinAndMux: vi.fn(async () => ({ frameCount: 300 })),
    probeSeconds: vi.fn(async () => 10),
  };
});

import { DATA_DIR } from '../../config/paths';
import { generateLongVideo } from './long-form';

describe('generateLongVideo editorial cards accounting (Sprint 6 Task 10)', () => {
  it('snapshots aiVisualsStillCount before merging $0 standalone editorial cards', async () => {
    const runId = `test-lf-cards-${Date.now()}`;
    try {
      const res = await generateLongVideo({
        pipelineRunId: runId,
        attemptNumber: 1,
        chapters: [{ title: 'One', text: 'Chapter one opening Next scene here' }],
        plan: {
          visualSource: 'ai-stills',
          stockFootageQuery: 'archive',
          stillScenePrompts: ['Card placeholder', 'Wide shot of the archive'],
          longScenes: [
            { chapterIndex: 0, words: 'Chapter one opening', prompt: 'Card placeholder' },
            { chapterIndex: 0, words: 'Next scene here', prompt: 'Wide shot of the archive' },
          ],
          editorialCards: [{ kind: 'chapter-slate', chapterNumber: 1, title: 'Opening' }, null],
          captionStyle: 'sentence-grouped',
          audioLayer: 'none',
          pacingNotes: 'test',
          rationale: 'test',
        },
      });

      expect(generateStillsMock).toHaveBeenCalledTimes(1);
      expect(generateStillsMock.mock.calls[0][0].scenePrompts).toHaveLength(1);
      expect(res.usage.metadata.aiVisualsStillCount).toBe(1);
      expect(res.artifacts.stillImagePaths).toHaveLength(2);
    } finally {
      await fs.rm(path.join(DATA_DIR, 'videos', runId), { recursive: true, force: true });
    }
  });
});
