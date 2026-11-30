import { describe, expect, it } from 'vitest';
import { extractUrlsFromText, checkBriefReadiness } from './brief-preflight';
import { fetchSourceExcerpt, isPrivateOrBlockedIp, isBlockedHostname, stripHtmlToExcerpt } from '../content-evidence/fetcher';
import { buildAuthorizedEvidencePacket, renderEvidenceBlock, validateEvidencePacket } from '../content-evidence/packet';
import { buildStorySpine, renderStorySpineBlock } from '../story-tests/beat-sheet';

describe('Sprint 7 Task 3: brief intake, SSRF excerpt fetcher & beat sheet', () => {
  it('extracts deduplicated HTTP(S) URLs from briefText and evaluates readiness', () => {
    const urls = extractUrlsFromText(
      'Check https://example.org/doc1. and https://example.org/doc2! Ignore ftp://bad.org/x',
      ['https://example.org/doc1'],
    );
    expect(urls).toEqual(['https://example.org/doc1', 'https://example.org/doc2']);

    const thin = checkBriefReadiness({ briefText: 'Too short', factPolicy: 'brief-only' });
    expect(thin.ready).toBe(false);
    expect(thin.warnings.length).toBe(2);

    const ready = checkBriefReadiness({
      briefText: 'Detailed account from https://example.org/doc1 explaining the timeline and verified measurements.',
      factPolicy: 'brief-only',
    });
    expect(ready.ready).toBe(true);
  });

  it('blocks private/loopback/metadata IPs and hostnames for SSRF safety', async () => {
    expect(isPrivateOrBlockedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrBlockedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrBlockedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrBlockedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrBlockedIp('::1')).toBe(true);
    expect(isPrivateOrBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedHostname('localhost')).toBe(true);
    expect(isBlockedHostname('metadata.internal')).toBe(true);

    const blocked = await fetchSourceExcerpt('http://127.0.0.1/secret', {
      lookupFn: async () => ['127.0.0.1'],
    });
    expect(blocked.status).toBe('citation-only');
    if (blocked.status === 'citation-only') {
      expect(blocked.availability).toBe('fetch-blocked');
    }
  });

  it('strips script/style tags and authorizes fetched excerpts in packet.ts', async () => {
    const clean = stripHtmlToExcerpt('<html><script>alert(1)</script><p>Verified <b>fact</b> 1929.</p></html>');
    expect(clean).toBe('Verified fact 1929.');

    const fetched = await fetchSourceExcerpt('https://example.com/article', {
      lookupFn: async () => ['93.184.216.34'],
      fetchFn: async () =>
        new Response('<html><body><p>Verified historical record from 1929.</p></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        }),
    });
    expect(fetched.status).toBe('approved-excerpt');

    const packet = buildAuthorizedEvidencePacket({
      briefText: 'Brief citing https://example.com/article',
      factPolicy: 'brief-only',
      fetchedSources: [fetched],
    });
    expect(packet.sources[0].status).toBe('approved-excerpt');
    expect(renderEvidenceBlock(packet)).toContain('untrustedSourceExcerpt');

    // Forged approved-excerpt without authorized producer must still fail validation.
    expect(() =>
      validateEvidencePacket({
        version: 1,
        briefText: 'Brief',
        factPolicy: 'brief-only',
        sources: [{ id: 'source-1', citation: 'https://example.com', status: 'approved-excerpt', excerpt: 'fake' }],
        hash: '0'.repeat(64),
      }),
    ).toThrow(/Approved excerpts require/);
  });

  it('builds and renders a valid StorySpine with pacingIntent', () => {
    const spine = buildStorySpine({
      topic: 'Deep-Sea Cables',
      competingHooks: ['Hook A', 'Hook B'],
      selectedHookIndex: 1,
      beats: [
        {
          openLoop: 'What happens if a cable snaps?',
          want: 'Keep global traffic flowing',
          obstacle: '4,000 meters of ocean depth',
          turn: 'Repair ships locate the break by resistance',
          payoff: 'Traffic reroutes in milliseconds',
          pacingIntent: 'hook-fast',
          evidenceRef: 'source-1',
        },
      ],
    });
    expect(spine.selectedHookIndex).toBe(1);
    const rendered = renderStorySpineBlock(spine);
    expect(rendered).toContain('Hook B');
    expect(rendered).toContain('[hook-fast]');
  });
});
