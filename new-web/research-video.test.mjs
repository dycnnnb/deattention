import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createResearchVideoHandler, selectResearchPool } from './research-video.mjs';

test('the research pool contains 400 distinct confirmed IDs sampled across the catalog', () => {
  const ids = Array.from({ length: 957 }, (_, index) => index + 1);
  const selected = selectResearchPool(ids);
  assert.equal(new Set(selected).size, 400);
  assert.ok(selected[0] <= 2 && selected.at(-1) >= 956);
  assert.throws(() => selectResearchPool(ids.slice(0, 399)), /enough videos/);
});

test('the loopback preview lists and streams only allowlisted MP4s without returning Hub credentials', async t => {
  const calls = [];
  const prefix = 'dataset/tsinghua-corrected/videos/';
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), ...options.headers, method: options.method });
    if (String(url).includes('/tree/')) {
      return Response.json([
        { type: 'file', path: prefix + '32.mp4', size: 3 },
        { type: 'file', path: prefix + '11.mp4', size: 3 },
        { type: 'file', path: prefix + '12.mp4', size: 0 },
        { type: 'file', path: prefix + 'annotation.csv', size: 3 },
        { type: 'file', path: prefix + 'nested/10.mp4', size: 3 },
      ]);
    }
    return new Response(options.method === 'HEAD' ? null : 'mp4', {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes 0-2/3',
        'Content-Length': '3',
        'Accept-Ranges': 'bytes',
        'Set-Cookie': 'upstream-only=mock',
        'Location': 'https://storage.example/signed-url',
      },
    });
  };
  let handler;
  const server = createServer((req, res) => handler(req, res, req.url));
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const port = server.address().port;
  handler = createResearchVideoHandler({ token: 'hf_example', port, fetcher, poolSize: 2 });
  const base = `http://127.0.0.1:${port}/__research/`;
  assert.equal((await fetch(base + 'catalog', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal(calls.length, 0);
  const catalog = await fetch(base + 'catalog');
  assert.deepEqual(await catalog.json(), { ids: [11, 32] });
  assert.equal(catalog.headers.get('cache-control'), 'no-store');
  const decision = await fetch(base + 'recommend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shown: [11], quick: true, streak: 0 }),
  });
  assert.deepEqual(await decision.json(), {
    nextId: 32, rule: 'order', candidates: 1, pool: 2, quickSkips: 1, engine: 'session-rules-v1',
  });
  assert.equal((await fetch(base + 'video/12.mp4')).status, 404);
  assert.equal((await fetch(base + 'video/11.mp4', { headers: { Range: 'bytes=0-1,4-5' } })).status, 416);
  const media = await fetch(base + 'video/32.mp4', { headers: { Range: 'bytes=0-2' } });
  assert.equal(media.status, 206);
  assert.equal(media.headers.get('content-type'), 'video/mp4');
  assert.equal(media.headers.get('content-range'), 'bytes 0-2/3');
  assert.equal(media.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(media.headers.get('authorization'), null);
  assert.equal(media.headers.get('set-cookie'), null);
  assert.equal(media.headers.get('location'), null);
  assert.equal(await media.text(), 'mp4');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].Range, 'bytes=0-2');
  assert.ok(calls.every(call => call.Authorization === 'Bearer hf_example'));
});
