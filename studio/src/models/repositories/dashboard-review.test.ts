import { expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn());
vi.mock('../prisma-client', () => ({ prisma: { $queryRaw: query } }));
import { getQualityDashboard } from './dashboard.repository';

it('keeps historical numeric scores and excludes new unscored outcomes from the distribution', async () => {
  query.mockResolvedValueOnce([{ score: '8', count: 2n }, { score: 'ready', count: 5n },
    { score: 'needs_attention', count: 3n }, { score: 'unavailable', count: 1n }])
    .mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
  const result = await getQualityDashboard('tenant');
  expect(result.scriptReviewScoreDistribution).toEqual([{ score: 8, count: 2 }]);
  expect(query.mock.calls[0][0].strings.join('')).toContain("rl.verdict ~");
});
