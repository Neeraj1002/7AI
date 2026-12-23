import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProductionBible } from '../../types/production-bible';
import { auditPreCriticLayoutHygiene } from './pre-critic-hygiene';

function bibleWith(beats: Array<Record<string, unknown>>, shots: Array<Record<string, unknown>>): ProductionBible {
  return {
    visualPlan: { beats },
    renderedAssets: { shotAssets: shots },
  } as unknown as ProductionBible;
}

describe('auditPreCriticLayoutHygiene (P4-T4 AC5)', () => {
  it('passes a valid card and an on-disk still', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hygiene-'));
    const still = path.join(dir, 'a.png');
    fs.writeFileSync(still, Buffer.alloc(64, 1));
    const report = auditPreCriticLayoutHygiene(
      bibleWith(
        [
          { beatId: '0:0', cardSpec: { kind: 'chapter-slate', title: 'How a packet finds its way' } },
          { beatId: '0:1' },
        ],
        [
          { beatId: '0:0', strategy: 'editorial-card', durationSec: 4 },
          { beatId: '0:1', strategy: 'ai-still', filePath: still, durationSec: 4 },
        ],
      ),
      { checkFiles: true },
    );
    expect(report.passed).toBe(true);
    expect(report.defects).toHaveLength(0);
  });

  it('blocks an unparseable card and a still beat with no file, addressed by beat', () => {
    const report = auditPreCriticLayoutHygiene(
      bibleWith(
        [{ beatId: '1:0', cardSpec: { kind: 'chapter-slate' } }, { beatId: '1:1' }],
        [
          { beatId: '1:0', strategy: 'editorial-card', durationSec: 4 },
          { beatId: '1:1', strategy: 'generative-video', filePath: 'Z:/missing.mp4', durationSec: 4 },
        ],
      ),
      {
        checkFiles: true,
        sceneMapping: {
          version: 1,
          fps: 30,
          scenes: [
            { sceneId: '1:1', chapterIndex: 1, startSec: 12, endSec: 16, frameStart: 360, frameEndExclusive: 480 },
          ],
        },
      },
    );
    expect(report.passed).toBe(false);
    expect(report.defects.map((d) => [d.beatId, d.category, d.repairTarget])).toEqual([
      ['1:0', 'layout_hygiene_editorial_card', 'card'],
      ['1:1', 'missing_visual_asset', 'video_clip'],
    ]);
    expect(report.defects[1].timestampSec).toBe(12);
  });

  it('skips file checks when checkFiles is off and ignores beats with no routed asset', () => {
    const report = auditPreCriticLayoutHygiene(
      bibleWith([{ beatId: '2:0' }, { beatId: '2:1' }], [{ beatId: '2:0', strategy: 'ai-still' }]),
    );
    expect(report.passed).toBe(true);
  });
});
