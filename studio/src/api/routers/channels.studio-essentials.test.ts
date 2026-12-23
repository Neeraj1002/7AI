import { describe, it, expect, vi, beforeEach } from 'vitest';
import { emptyChannelMemory, type ChannelMemoryData } from '../../channel-memory/schema';
import { toChannelMemorySummary } from '../../channel-memory/summary';

// Path B P4-T3: visualPresets, compileVisualStyle, youtubeCategories and getMemorySummary. Every dependency is mocked;
// nothing reaches Postgres or a model ($0.00).

const mocks = vi.hoisted(() => ({
  findChannelById: vi.fn(),
  findMemoryByChannelId: vi.fn(),
}));

vi.mock('../../models/repositories/channel.repository', () => ({
  findChannelById: mocks.findChannelById,
  listActiveChannelsByTenant: vi.fn(),
  updateChannel: vi.fn(),
  updateChannelBrandAssets: vi.fn(),
  updateChannelApprovalGateConfig: vi.fn(),
  archiveChannel: vi.fn(),
}));
vi.mock('../../models/repositories/channel-profile-version.repository', () => ({
  findActiveProfileForChannel: vi.fn(),
  findActiveProfileDataByChannelIds: vi.fn(),
  insertProfileVersion: vi.fn(),
  listProfileVersionsForChannel: vi.fn(),
}));
vi.mock('../../models/repositories/agent-credential.repository', () => ({
  findByChannel: vi.fn(),
  deleteForChannel: vi.fn(),
}));
vi.mock('../../models/repositories/channel-memory.repository', () => ({
  prismaChannelMemoryRepository: { findByChannelId: mocks.findMemoryByChannelId, upsert: vi.fn() },
}));

import { channelsRouter } from './channels';

const A = '33333333-3333-4333-8333-333333333333';
const caller = () => channelsRouter.createCaller({ tenantId: 't1', userId: 'u1', role: 'owner' } as never);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findChannelById.mockResolvedValue({ id: A, tenantId: 't1', brandAssets: {}, name: 'c' });
});

function memoryFixture(): ChannelMemoryData {
  const m = emptyChannelMemory(A, '2026-12-20T00:00:00.000Z');
  const rule = (id: string, status: 'active' | 'tentative', n: number) => ({
    id,
    text: `rule ${id}`,
    category: 'hook' as const,
    status,
    runIds: ['r1'],
    corroboratingCount: n,
    founderConfirmed: false,
    metricDelta: null,
    confidence: 0.7,
    lastVerifiedAt: '2026-12-20T00:00:00.000Z',
  });
  m.provenHookPatterns = [rule('h1', 'active', 2), rule('h2', 'tentative', 1), rule('h3', 'active', 3)];
  m.dropOffHazards = [{ ...rule('d1', 'active', 2), category: 'hazard' }];
  m.visualMixStats = { ...m.visualMixStats, episodeCount: 2, avgMotionDiagramPct: 41.26, avgShotLengthSec: 4.44 };
  m.seriesVisualLexicon = [
    { id: 'm1', kind: 'system_diagram', label: 'grid', descriptor: 'd', runIds: ['r1'], episodeCount: 1, firstSeenAt: 'a', lastSeenAt: '2026-12-01' },
    { id: 'm2', kind: 'map_projection', label: 'map', descriptor: 'd', runIds: ['r1', 'r2'], episodeCount: 2, firstSeenAt: 'a', lastSeenAt: '2026-11-01' },
  ];
  return m;
}

describe('channels.visualPresets / compileVisualStyle / youtubeCategories', () => {
  it('visualPresets returns skins, art styles and recipes', async () => {
    const out = await caller().visualPresets();
    expect(out.skins).toHaveLength(5);
    expect(out.artStyles.map((a) => a.key)).toContain('custom');
    expect(out.recipes.map((r) => r.key)).toContain('systems-explainer');
  });

  it('compileVisualStyle compiles Skin x Medium x twist without any model call', async () => {
    const out = await caller().compileVisualStyle({ visualSkin: 'noir-dossier', artStyle: 'editorial-zine', styleTwist: 'courtroom' });
    expect(out.stylePrompt).toContain('courtroom');
    expect(out.summary).toMatch(/^Editorial Zine on Noir Dossier/);
  });

  it('compileVisualStyle rejects an unknown medium', async () => {
    await expect(caller().compileVisualStyle({ artStyle: 'oil' as never })).rejects.toThrow();
  });

  it('youtubeCategories maps human names to numeric ids', async () => {
    const out = await caller().youtubeCategories();
    expect(out.defaultId).toBe('27');
    expect(out.categories).toContainEqual({ id: '28', label: 'Science & Technology' });
  });
});

describe('channels.getMemorySummary', () => {
  it('a fresh channel with no memory row returns the empty summary', async () => {
    mocks.findMemoryByChannelId.mockResolvedValue(null);
    const out = await caller().getMemorySummary({ channelId: A });
    expect(out).toEqual(toChannelMemorySummary(null));
    expect(out.episodeCount).toBe(0);
    expect(out.provenHookPatterns).toEqual([]);
    expect(out.visualMixStats).toBeNull();
  });

  it('a populated channel lists only active lessons, ranked, plus mix and lexicon', async () => {
    mocks.findMemoryByChannelId.mockResolvedValue({ version: 3, memoryData: memoryFixture() });
    const out = await caller().getMemorySummary({ channelId: A });
    expect(out.episodeCount).toBe(2);
    expect(out.provenHookPatterns.map((r) => r.id)).toEqual(['h3', 'h1']);
    expect(out.dropOffHazards.map((r) => r.id)).toEqual(['d1']);
    expect(out.tentativeCount).toBe(1);
    expect(out.visualMixStats?.motionDiagramPct).toBe(41.3);
    expect(out.seriesVisualLexicon.map((m) => m.id)).toEqual(['m2', 'm1']);
  });

  it('another tenant channel reads as NOT_FOUND and never touches memory', async () => {
    mocks.findChannelById.mockResolvedValue({ id: A, tenantId: 'other', brandAssets: {}, name: 'c' });
    await expect(caller().getMemorySummary({ channelId: A })).rejects.toThrow(/not found/);
    expect(mocks.findMemoryByChannelId).not.toHaveBeenCalled();
  });

  it('a corrupt memory row degrades to the empty summary', async () => {
    mocks.findMemoryByChannelId.mockResolvedValue({ version: 1, memoryData: { nope: true } });
    expect((await caller().getMemorySummary({ channelId: A })).episodeCount).toBe(0);
  });
});
