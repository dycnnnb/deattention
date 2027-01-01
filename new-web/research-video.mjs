import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { researchRecommendPath } from './simulator/recommend-api.mjs';
import { recommendNode } from './deploy/node-recommend.mjs';

const origin = 'https://huggingface.co';
const repo = 'dycnnnb/deattention';
const revision = '64fa51c689f8834a1cb4be7c81beef443ba9d77e';
const folder = 'dataset/tsinghua-corrected/videos';
const apiPath = `/api/datasets/${repo}/tree/${revision}/${folder}`;
const asset = id => `${origin}/datasets/${repo}/resolve/${revision}/${folder}/${id}.mp4`;
const videoPath = /^\/__research\/video\/(0|[1-9]\d{0,11})\.mp4$/;
const filePath = /\/(0|[1-9]\d{0,11})\.mp4$/;
const byteRange = /^bytes=(?:\d{1,14}-\d{0,14}|-\d{1,14})$/;

const localHeaders = {
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

export function selectResearchPool(ids, count = 400) {
  if (ids.length < count) throw new Error('Research catalog does not contain enough videos');
  return Array.from({ length: count }, (_, index) => ids[Math.floor((index + 0.5) * ids.length / count)]);
}

export function createResearchVideoHandler({ token, port, fetcher = fetch, poolSize = 400 }) {
  if (!/^hf_[A-Za-z0-9]+$/.test(token ?? '')) {
    throw new Error('Research preview requires a Hugging Face read token in HF_TOKEN.');
  }
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  let catalog;

  async function upstream(url, { method = 'GET', range, signal } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      return await fetcher(url, {
        method,
        signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        headers: { Authorization: `Bearer ${token}`, ...(range && { Range: range }) },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadCatalog() {
    const ids = new Set();
    let next = `${origin}${apiPath}?limit=1000`;
    for (let page = 0; next && page < 20; page += 1) {
      const url = new URL(next);
      if (url.origin !== origin || url.pathname !== apiPath) throw new Error('Invalid catalog page');
      const response = await upstream(url);
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Catalog unavailable');
      }
      for (const entry of await response.json()) {
        const [, id] = filePath.exec(entry.path) ?? [];
        if (entry.type === 'file' && entry.path === `${folder}/${id}.mp4` && id && entry.size > 0) ids.add(id);
      }
      next = /<([^>]+)>\s*;\s*rel="next"/.exec(response.headers.get('link') ?? '')?.[1];
    }
    if (next || !ids.size) throw new Error('Incomplete or empty catalog');
    const sorted = selectResearchPool([...ids].map(Number).sort((a, b) => a - b), poolSize);
    const access = await upstream(asset(sorted[0]), { range: 'bytes=0-31' });
    await access.body?.cancel();
    if (!access.ok || !/^(video\/mp4|application\/octet-stream)\b/i.test(access.headers.get('content-type') ?? '')) {
      throw new Error('Raw video access unavailable');
    }
    return { ids: new Set(sorted.map(String)), sorted, clips: sorted.map(id => ({ id, category: null })) };
  }

  function mediaCatalog() {
    return catalog ??= loadCatalog().catch(error => {
      catalog = undefined;
      throw error;
    });
  }

  return async (req, res, path) => {
    const send = (status, headers = {}) => res.writeHead(status, { ...localHeaders, ...headers }).end();
    if (!hosts.has(req.headers.host) || ![undefined, 'same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return send(403);
    const isRecommendation = path === researchRecommendPath;
    if (!isRecommendation && req.method !== 'GET' && req.method !== 'HEAD') return send(405, { Allow: 'GET, HEAD' });
    const isCatalog = path === '/__research/catalog';
    const match = videoPath.exec(path);
    if (!isCatalog && !isRecommendation && !match) return send(404);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const { ids, sorted, clips } = await mediaCatalog();
      if (controller.signal.aborted) return;
      if (isRecommendation) return await recommendNode(req, res, `http://${req.headers.host}${path}`, clips);
      if (isCatalog) {
        res.writeHead(200, { ...localHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ ids: sorted }));
      }
      const id = match[1];
      if (!ids.has(id)) return send(404);
      const range = req.headers.range;
      if (range && !byteRange.test(range)) return send(416);
      const response = await upstream(asset(id), { method: req.method, range, signal: controller.signal });
      if (response.status === 416) {
        await response.body?.cancel();
        return send(416);
      }
      if (!response.ok || !/^(video\/mp4|application\/octet-stream)\b/i.test(response.headers.get('content-type') ?? '')) {
        await response.body?.cancel();
        return send(502);
      }
      const headers = { ...localHeaders, 'Content-Type': 'video/mp4' };
      for (const name of ['content-length', 'content-range', 'accept-ranges']) {
        if (response.headers.has(name)) headers[name] = response.headers.get(name);
      }
      res.writeHead(response.status, headers);
      if (req.method === 'HEAD' || !response.body) return res.end();
      await pipeline(Readable.fromWeb(response.body), res);
    } catch {
      if (controller.signal.aborted) return;
      if (res.headersSent) res.destroy();
      else send(502);
    }
  };
}
