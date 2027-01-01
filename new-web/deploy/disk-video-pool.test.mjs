import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDiskPool } from './disk-video-pool.mjs';

test('VPS pool fails closed before verification, serves exact ranges, and recommends an unseen verified ID', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'deattention-disk-pool-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'videos'));
  const bytes = Buffer.from('original-video-bytes');
  const digest = createHash('sha256').update(bytes).digest('hex');
  for (const id of [4, 42, 401]) await writeFile(join(directory, 'videos', `${id}.mp4`), bytes);
  const serve = createDiskPool({ directory, count: 3 });
  const server = createServer((req, res) => serve(req, res, new URL(req.url, `http://${req.headers.host}`)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/__research/`;
  assert.equal((await fetch(base + 'catalog')).status, 503);
  assert.equal((await fetch(base + 'video/4.mp4')).status, 503);
  const document = { videos: [4, 401, 42].map(id => ({ id, bytes: bytes.length, sha256: digest })) };
  await writeFile(join(directory, 'pool.json'), JSON.stringify(document));
  assert.deepEqual(await (await fetch(base + 'catalog')).json(), { ids: [4, 42, 401] });
  const range = await fetch(base + 'video/42.mp4', { headers: { Range: 'bytes=3-7' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 3-7/${bytes.length}`);
  assert.equal(range.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(3, 8));
  const entire = await fetch(base + 'video/42.mp4');
  assert.deepEqual(Buffer.from(await entire.arrayBuffer()), bytes);
  assert.equal((await fetch(base + 'video/999.mp4')).status, 404);
  assert.equal((await fetch(base + 'video/42.mp4', { headers: { Range: 'bytes=999-1000' } })).status, 416);
  const result = await fetch(base + 'recommend', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ shown: [4, 42], quick: true, streak: 1 }),
  });
  assert.deepEqual(await result.json(), {
    nextId: 401, rule: 'fallback', candidates: 1, pool: 3, quickSkips: 2, engine: 'session-rules-v1',
  });
});

test('licensed catalog sends observed session history to the trained scorer, not the public rule endpoint', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'deattention-licensed-pool-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'videos'));
  const contents = Buffer.from('licensed-test-bytes');
  const sha256 = createHash('sha256').update(contents).digest('hex');
  const clips = [
    { id: 1, category: 'food', duration: 12 },
    { id: 2, category: 'tech', duration: 35 },
    { id: 3, category: 'food', duration: 5 },
  ];
  for (const { id } of clips) await writeFile(join(directory, 'videos', `${id}.mp4`), contents);
  await writeFile(join(directory, 'pool.json'), JSON.stringify({
    kind: 'licensed-drive-v1', videos: clips.map(clip => ({ ...clip, bytes: contents.length, sha256 })),
  }));
  const serve = createDiskPool({ directory, count: clips.length });
  const server = createServer((req, res) => serve(req, res, new URL(req.url, `http://${req.headers.host}`)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/__research/`;
  assert.deepEqual(await (await fetch(base + 'catalog')).json(), { ids: [1, 2, 3], clips, engine: 'session-state-logit-v1' });
  const send = body => fetch(base + 'recommend', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const input = { shown: [1], quick: false, streak: 0, history: [{ id: 1, watchMs: 6200, gapMs: 0 }], gapMs: 8000 };
  const reply = await (await send(input)).json();
  assert.equal(reply.engine, 'session-state-logit-v1');
  assert.equal(reply.rule, 'model');
  assert.equal(reply.candidates, 2);
  assert.notEqual(reply.nextId, 1);
  assert.ok(reply.score > 0 && reply.score < 1);
  assert.equal((await send({ ...input, gapMs: 1 })).status, 400);
  assert.equal((await send({ ...input, history: [{ id: 2, watchMs: 6200, gapMs: 0 }] })).status, 400);
  assert.equal((await (await send({ shown: [1], quick: false, streak: 0 })).json()).engine, 'session-rules-v1');
});

test('licensed catalog grows atomically without a server restart', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'deattention-live-pool-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'videos'));
  const bytes = Buffer.from('verified original');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const entries = [1, 2, 3].map(id => ({ id, bytes: bytes.length, sha256, category: 'city', duration: 12 }));
  for (const id of [1, 2]) await writeFile(join(directory, 'videos', `${id}.mp4`), bytes);
  const publish = async count => {
    await writeFile(join(directory, 'pool.next'), JSON.stringify({ kind: 'licensed-drive-v1', videos: entries.slice(0, count) }));
    await rename(join(directory, 'pool.next'), join(directory, 'pool.json'));
  };
  await publish(1);
  const serve = createDiskPool({ directory, count: 3 });
  const server = createServer((req, res) => serve(req, res, new URL(req.url, `http://${req.headers.host}`)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/__research/`;
  assert.deepEqual((await (await fetch(base + 'catalog')).json()).ids, [1]);
  assert.equal((await fetch(base + 'video/2.mp4')).status, 404);
  await publish(2);
  assert.deepEqual((await (await fetch(base + 'catalog')).json()).ids, [1, 2]);
  assert.equal((await fetch(base + 'video/2.mp4', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(base + 'video/3.mp4')).status, 404);
});
