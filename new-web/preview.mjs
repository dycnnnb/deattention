import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGazeHandler, isGazeRoute } from './deploy/gaze-server.mjs';
import { studioAssets } from './studio-assets.mjs';
import { simulatorAssets } from './simulator-assets.mjs';
import { createResearchVideoHandler } from './research-video.mjs';
import { proxyLicensedPool, recommendPath } from './simulator/recommend-api.mjs';
import { recommendNode } from './deploy/node-recommend.mjs';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 4174);
const playerPreview = process.argv.includes('--player');
const research = process.env.DEATTENTION_RESEARCH === '1'
  ? createResearchVideoHandler({ port, token: process.env.HF_TOKEN })
  : null;
const gaze = createGazeHandler([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const publicFiles = new Set([
  'models.shell.js',
  'models.html','models.css','models.js','deploy/session-model.mjs','deploy/session-model-weights.mjs',
  'index.html', '404.html', 'site.css', 'source-ui.css', 'site.js', 'navigation.js', 'mark.svg', 'optical-scan-v2.png',
  ...simulatorAssets,
]);
const types = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', png: 'image/png', svg: 'image/svg+xml',
  mp4: 'video/mp4', webp: 'image/webp', wasm: 'application/wasm', task: 'application/octet-stream', txt: 'text/plain; charset=utf-8',
};

function videoRange(header, size) {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(header) ?? [];
  if ((!first && !last) || !size) return null;
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return Number.isSafeInteger(start) && start <= end ? { start, end } : null;
}

const server = createServer({ requestTimeout: 8000, headersTimeout: 5000 }, async (req, res) => {
  let url;
  try { url = new URL(req.url, `http://${host}`); }
  catch { return res.writeHead(400).end(); }
  const { pathname } = url;
  if (isGazeRoute(pathname)) return gaze(req, res, pathname);
  if (pathname === recommendPath) {
    try {
      return await recommendNode(req, res, `http://${req.headers.host || host}${pathname}`);
    } catch {
      return res.writeHead(400).end();
    }
  }
  if (pathname.startsWith('/__research/')) {
    if (research) return research(req, res, pathname);
    if (!allowedHosts.has(req.headers.host)) return res.writeHead(403).end();
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const request = new Request(new URL(req.url, `http://${req.headers.host}`), {
        method: req.method, headers: req.headers, signal: controller.signal,
        ...(req.method === 'POST' && { body: Readable.toWeb(req), duplex: 'half' }),
      });
      const response = await proxyLicensedPool(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (!response.body || req.method === 'HEAD') return res.end();
      return await pipeline(Readable.fromWeb(response.body), res);
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(503).end();
      return;
    }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.writeHead(405, { Allow: 'GET, HEAD' }).end();
  if (pathname === '/studio' || pathname === '/simulator') return res.writeHead(308, { Location: `${pathname}/` }).end();
  if (playerPreview && pathname === '/simulator/simulator.mjs') {
    // Exercise the Worker player with bundled clips and no external video calls.
    const parts = await Promise.all(['simulator/like.mjs', 'deploy/shadow.mjs', 'deploy/feed-production.mjs']
      .map(file => readFile(new URL(file, import.meta.url), 'utf8')));
    res.writeHead(200, { 'Content-Type': types.mjs, 'Cache-Control':'no-store' });
    return res.end(req.method === 'HEAD' ? undefined : parts.join('\n'));
  }
  if (pathname === '/simulator/') {
    const page = await readFile(new URL('simulator/index.html', import.meta.url), 'utf8').catch(() => null);
    if (!page) return res.writeHead(503).end();
    res.writeHead(200, {
      'Content-Type': types.html,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Referrer-Policy': 'no-referrer',
    });
    const markup = playerPreview ? page : page.replace('data-samples="enabled"', research ? 'data-samples="research"' : 'data-samples="research" data-pool-source="vps"');
    return res.end(req.method === 'HEAD' ? undefined : markup);
  }
  const name = pathname.endsWith('/') ? `${pathname.slice(1)}index.html` : pathname.slice(1);
  const sample = /^web\/media\/video-(?:[1-9]|10)-gaze\.mp4$/.test(name);
  const poster = /^web\/media\/poster-(?:[1-9]|10)\.webp$/.test(name);
  const path = sample || poster ? `../${name}` : studioAssets.get(name) ?? (publicFiles.has(name) ? name : null);
  const requested = path ? new URL(path, import.meta.url) : null;
  const requestedInfo = requested && await stat(requested).catch(() => null);
  const found = requestedInfo?.isFile();
  const file = found ? requested : new URL('404.html', import.meta.url);
  const info = found ? requestedInfo : await stat(file).catch(() => null);
  if (!info?.isFile()) return res.writeHead(404).end();
  const video = found && sample;
  const range = video && req.headers.range ? videoRange(req.headers.range, info.size) : null;
  if (video && req.headers.range && !range) return res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }).end();
  const headers = {
    'Content-Type': types[found ? name.split('.').at(-1) : 'html'], 'Cache-Control': 'no-store',
    'Content-Length': range ? range.end - range.start + 1 : info.size, 'X-Content-Type-Options': 'nosniff',
  };
  if (video) headers['Accept-Ranges'] = 'bytes';
  if (range) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${info.size}`;
  res.writeHead(range ? 206 : found ? 200 : 404, headers);
  if (req.method === 'HEAD') return res.end();

  const stream = createReadStream(file, range ?? undefined);
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
});

server.listen(port, host, () => console.log(`DeAttention preview: http://${host}:${server.address().port}/`));
