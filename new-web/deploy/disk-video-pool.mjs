import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { researchRecommendPath } from '../simulator/recommend-api.mjs';
import { recommendNode } from './node-recommend.mjs';
import { engine, rankSession } from './session-model.mjs';

const catalogPath = '/__research/catalog';
const mediaPath = /^\/__research\/video\/(0|[1-9]\d{0,11})\.mp4$/;
export const isDiskPoolRoute = path => path === catalogPath || path === researchRecommendPath || mediaPath.test(path);
const protectedHeaders = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

function byteRange(header, size) {
  const [, first, last] = /^bytes=(\d{0,14})-(\d{0,14})$/.exec(header) ?? [];
  if (!first && !last) return null;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(size - 1, Number(last)) : size - 1;
  return start <= end ? { start, end } : null;
}

export function createDiskPool({ directory, count = 400, requireLicensed = false }) {
  let cached;
  async function loadPool() {
    const root = await lstat(directory);
    const videos = join(directory, 'videos');
    if (!root.isDirectory() || !(await lstat(videos)).isDirectory()) throw new Error('Invalid pool directory');
    const manifest = join(directory, 'pool.json');
    const meta = await lstat(manifest);
    if (!meta.isFile() || meta.size > 100_000) throw new Error('Invalid pool manifest');
    const { kind, videos: entries } = JSON.parse(await readFile(manifest, 'utf8'));
    const licensed = kind === 'licensed-drive-v1';
    if (requireLicensed && !licensed) throw new Error('Nonlicensed pool unavailable');
    if (!Array.isArray(entries) || !entries.length || entries.length > count ||
        (!licensed && entries.length !== count)) throw new Error('Incomplete pool');
    const files = new Map();
    for (const { id, bytes, sha256, category, duration } of entries) {
      if (!Number.isSafeInteger(id) || id < 0 || id >= 1e12 || files.has(id) ||
          !Number.isSafeInteger(bytes) || bytes < 1 || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid pool item');
      const filename = join(videos, `${id}.mp4`);
      const file = await lstat(filename);
      if (!file.isFile() || file.size !== bytes) throw new Error('Pool file mismatch');
      if (licensed && (typeof category !== 'string' || !/^[a-z][a-z0-9_-]{0,23}$/.test(category) ||
        !Number.isFinite(duration) || duration <= 0 || duration > 120)) throw new Error('Invalid licensed catalog metadata');
      files.set(id, { filename, bytes, clip: licensed ? { id, category, duration } : { id, category: null } });
    }
    const ids = [...files.keys()].sort((a, b) => a - b);
    return { files, ids, clips: ids.map(id => files.get(id).clip), licensed };
  }

  async function pool() {
    const meta = await lstat(join(directory, 'pool.json'));
    const revision = `${meta.ino}:${meta.mtimeMs}:${meta.size}`;
    if (cached?.revision !== revision) {
      const entry = { revision, promise: loadPool() };
      cached = entry;
      entry.promise.catch(() => { if (cached === entry) cached = undefined; });
    }
    return cached.promise;
  }

  return async function serveDiskPool(req, res, url) {
    const { pathname } = url;
    const send = (status, headers = {}) => res.writeHead(status, { ...protectedHeaders, ...headers }).end();
    if (pathname !== researchRecommendPath && req.method !== 'GET' && req.method !== 'HEAD') return send(405, { Allow: 'GET, HEAD' });
    let handle;
    try {
      const { files, ids, clips, licensed } = await pool();
      if (pathname === researchRecommendPath) return await recommendNode(req, res, url, clips, licensed ? rankSession : undefined);
      if (pathname === catalogPath) {
        res.writeHead(200, { ...protectedHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify(licensed ? { ids, clips, engine } : { ids }));
      }
      const match = mediaPath.exec(pathname);
      const item = match && files.get(Number(match[1]));
      if (!item) return send(404);

      const range = req.headers.range ? byteRange(req.headers.range, item.bytes) : null;
      if (req.headers.range && !range) return send(416, { 'Content-Range': `bytes */${item.bytes}` });
      handle = await open(item.filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== item.bytes) return send(503);
      const headers = {
        ...protectedHeaders,
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Content-Length': range ? range.end - range.start + 1 : item.bytes,
      };
      if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${item.bytes}`;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD') return res.end();
      const stream = handle.createReadStream(range ?? {});
      handle = undefined;
      res.on('close', () => stream.destroy());
      stream.on('error', () => res.destroy());
      stream.pipe(res);
    } catch {
      if (!res.headersSent) send(503);
      else res.destroy();
    } finally {
      await handle?.close().catch(() => {});
    }
  };
}
