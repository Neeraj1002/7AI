import { test, assert } from 'vitest';
import { buildSignedVideoShareUrl } from './share-video';

test('buildSignedVideoShareUrl joins apiUrl and sharePath without leaking bearer tokens', () => {
  const url = buildSignedVideoShareUrl('https://studio.example.com/', '/runs/r1/video?share=abc.def');
  assert.strictEqual(url, 'https://studio.example.com/runs/r1/video?share=abc.def');
  assert.strictEqual(url.includes('Bearer'), false);
});
