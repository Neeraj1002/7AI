import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadImage } from '@napi-rs/canvas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CARD_DIMENSIONS } from './layout';
import { renderEditorialCard, renderMotionCardLayers } from './render';
import { LayoutValidationError, type EditorialCardSpec } from './types';

describe('editorial-cards @napi-rs/canvas renderer', () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'editorial-cards-test-'));
  });

  afterAll(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const sampleCards: EditorialCardSpec[] = [
    { kind: 'chapter-slate', chapterNumber: 2, title: 'The Sealed Archive', subtitle: 'Three records that disagreed' },
    { kind: 'place-date-lower-third', place: 'Old Observatory', date: 'November 1912' },
    { kind: 'quote-highlight', quote: 'No vessel cleared the channel after dusk.', attribution: 'Harbor Master', highlightSpan: 'after dusk' },
    {
      kind: 'prompt-output',
      title: 'Prompt Comparison',
      labelA: 'Weak',
      textA: 'Show a busy workshop.',
      labelB: 'Specific',
      textB: 'Drafting table under brass lamp, inkwell open.',
    },
    {
      kind: 'timeline',
      title: 'Key Milestones',
      items: [
        { marker: 'Step 1', label: 'Intake brief' },
        { marker: 'Step 2', label: 'Verify clue', highlight: true },
        { marker: 'Step 3', label: 'Final cut' },
      ],
    },
  ];

  it('renders all 5 card types deterministically at 1920x1080 and 1080x1920 with disk caching', async () => {
    for (const format of ['long', 'short'] as const) {
      const expected = CARD_DIMENSIONS[format];
      for (const card of sampleCards) {
        const first = await renderEditorialCard({ card, format, outputDir: tmpDir });
        expect(first.cached).toBe(false);
        expect(first.width).toBe(expected.width);
        expect(first.height).toBe(expected.height);

        const buf = await fs.readFile(first.imagePath);
        expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

        const img = await loadImage(first.imagePath);
        expect(img.width).toBe(expected.width);
        expect(img.height).toBe(expected.height);

        // Second render hits deterministic disk cache
        const second = await renderEditorialCard({ card, format, outputDir: tmpDir });
        expect(second.cached).toBe(true);
        expect(second.sha256).toBe(first.sha256);
      }
    }
  }, 15_000);

  it('renders place-date-lower-third as transparent RGBA PNG', async () => {
    const res = await renderEditorialCard({
      card: { kind: 'place-date-lower-third', place: 'North Pier', date: '03:15 AM' },
      format: 'long',
      outputDir: tmpDir,
    });
    const { createCanvas } = await import('@napi-rs/canvas');
    const img = await loadImage(res.imagePath);
    const canvas = createCanvas(img.width, img.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    // Top-left corner (0, 0) must be transparent (alpha === 0)
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    expect(pixel[3]).toBe(0);
  });

  it('throws LayoutValidationError when dwell time is too short for word count', async () => {
    await expect(
      renderEditorialCard({
        card: {
          kind: 'quote-highlight',
          quote: Array.from({ length: 30 }, (_, i) => `word${i}`).join(' '),
        },
        format: 'long',
        outputDir: tmpDir,
        durationSeconds: 1.0,
      }),
    ).rejects.toThrow(LayoutValidationError);
  });

  it('renders stat-chart and split-compare deterministically and decomposes multi-stage motion layers', async () => {
    const statCard = {
      kind: 'stat-chart' as const,
      title: 'Throughput',
      unit: 'req/s',
      compositeMode: 'over-still' as const,
      items: [
        { label: 'Baseline', value: 45, displayValue: '45' },
        { label: 'Tuned', value: 110, displayValue: '110', highlight: true },
      ],
    };
    const splitCard = {
      kind: 'split-compare' as const,
      title: 'Architecture',
      left: { badge: 'Option A', heading: 'Legacy', body: 'Static single-plate render.', tone: 'muted' as const },
      right: { badge: 'Option B', heading: 'Layered', body: 'Eased multi-layer 2.5D motion.', tone: 'accent' as const },
    };

    for (const format of ['long', 'short'] as const) {
      const s1 = await renderEditorialCard({ card: statCard, format, outputDir: tmpDir });
      const s2 = await renderEditorialCard({ card: statCard, format, outputDir: tmpDir });
      expect(s1.sha256).toBe(s2.sha256);
      expect((await fs.readFile(s1.imagePath)).length).toBeGreaterThan(2000);

      const c1 = await renderEditorialCard({ card: splitCard, format, outputDir: tmpDir });
      expect((await fs.readFile(c1.imagePath)).length).toBeGreaterThan(2000);
    }

    const statLayers = await renderMotionCardLayers({
      card: statCard,
      format: 'long',
      compositeMode: 'over-still',
      cacheDir: tmpDir,
    });
    expect(statLayers.compositeMode).toBe('over-still');
    expect(statLayers.stagePaths).toHaveLength(2);
    const [chromeBuf, stage0Buf, stage1Buf] = await Promise.all([
      fs.readFile(statLayers.chromePath),
      fs.readFile(statLayers.stagePaths[0]),
      fs.readFile(statLayers.stagePaths[1]),
    ]);
    expect(chromeBuf.length).toBeGreaterThan(1000);
    expect(stage0Buf.equals(stage1Buf)).toBe(false);

    const splitLayers = await renderMotionCardLayers({
      card: splitCard,
      format: 'short',
      compositeMode: 'standalone',
      cacheDir: tmpDir,
    });
    expect(splitLayers.stagePaths).toHaveLength(2);
    const [sp0, sp1] = await Promise.all([
      fs.readFile(splitLayers.stagePaths[0]),
      fs.readFile(splitLayers.stagePaths[1]),
    ]);
    expect(sp0.equals(sp1)).toBe(false);

    const wideValueChart = {
      kind: 'stat-chart' as const,
      title: 'Revenue',
      items: [
        { label: 'Year 1', value: 500000, displayValue: '$500,000' },
        { label: 'Year 2', value: 1234567, displayValue: '$1,234,567', highlight: true },
      ],
    };
    const wideLong = await renderEditorialCard({ card: wideValueChart, format: 'long', outputDir: tmpDir });
    const wideShort = await renderEditorialCard({ card: wideValueChart, format: 'short', outputDir: tmpDir });
    expect((await fs.readFile(wideLong.imagePath)).length).toBeGreaterThan(2000);
    expect((await fs.readFile(wideShort.imagePath)).length).toBeGreaterThan(2000);
  }, 20_000);
});
