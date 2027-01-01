import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { handleRecommendation, proxyLicensedPool, recommendPath } from './recommend-api.mjs';

const base = 'https://deattention.dycproject.dpdns.org';
function request(input, origin = base) {
  return new Request(base + recommendPath, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

test('the Pages worker returns the actual branch and output, and leaves static routes untouched', async () => {
  const result = await worker.fetch(request({ shown: [1, 2], quick: true, streak: 1 }));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), {
    nextId: 5, rule: 'quick', candidates: 8, pool: 10, quickSkips: 2, engine: 'session-rules-v1',
  });
  const staticRequest = new Request(base + '/studio/');
  const staticAsset = new Response('untouched');
  assert.equal(worker.fetch(staticRequest, { ASSETS: { fetch: req => req === staticRequest && staticAsset } }), staticAsset);
});

test('backend decisions use all unseen videos from the configured research pool', async () => {
  const clips = Array.from({ length: 400 }, (_, index) => ({ id: index + 15, category: null }));
  const result = await handleRecommendation(request({ shown: [15, 16], quick: true, streak: 1 }), clips);
  assert.deepEqual(await result.json(), {
    nextId: 17, rule: 'fallback', candidates: 398, pool: 400, quickSkips: 2, engine: 'session-rules-v1',
  });
});

test('rejects unknown IDs, unneeded viewer information, and cross-origin requests', async () => {
  for (const input of [
    { shown: [1, 1], quick: false, streak: 0 },
    { shown: [20], quick: false, streak: 0 },
    { shown: [1], quick: false, streak: 0, viewer: 'not needed' },
  ]) {
    assert.equal((await handleRecommendation(request(input))).status, 400);
  }
  assert.equal((await handleRecommendation(request({ shown: [1], quick: false, streak: 0 }, 'https://elsewhere.example'))).status, 403);
});

test('public simulator proxies only licensed catalog, range video and recommendation routes', async () => {
  const requests = [];
  const upstream = async (url, init) => {
    requests.push([url, init]);
    return new Response('bytes', { status: 206, headers: {
      'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-4/50', 'Accept-Ranges': 'bytes',
      'Content-Length': '5', 'Set-Cookie': 'private=ignored',
    } });
  };
  const result = await proxyLicensedPool(new Request(base + '/__research/video/116.mp4', {
    headers: { Range: 'bytes=0-4', Cookie: 'session=ignored', Origin: base },
  }), upstream);
  assert.equal(result.status, 206);
  assert.equal(result.headers.get('content-range'), 'bytes 0-4/50');
  assert.equal(result.headers.has('set-cookie'), false);
  assert.equal(requests[0][0].href, 'https://gaze-api.dycproject.dpdns.org/__research/video/116.mp4');
  assert.equal(requests[0][1].headers.get('range'), 'bytes=0-4');
  assert.equal(requests[0][1].headers.has('cookie'), false);
  assert.equal(requests[0][1].headers.has('origin'), false);
  assert.equal(await result.text(), 'bytes');
  const input = { shown: [1], quick: false, streak: 0 };
  const decision = await proxyLicensedPool(new Request(base + '/__research/recommend', {
    method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }), async (url, init) => {
    assert.equal(url.pathname, '/__research/recommend');
    assert.deepEqual(await new Response(init.body).json(), input);
    return Response.json({ pool: 116, nextId: 2, engine: 'session-state-logit-v1' });
  });
  assert.equal((await decision.json()).pool, 116);
  assert.equal((await proxyLicensedPool(new Request(base + '/__research/private.txt'), upstream)).status, 404);
  assert.equal((await proxyLicensedPool(new Request(base + '/__research/catalog', { headers: { Origin: 'https://elsewhere.example' } }), upstream)).status, 403);
});
