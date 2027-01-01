import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createDiskPool, isDiskPoolRoute } from './disk-video-pool.mjs';
import { simulatorAssets } from '../simulator-assets.mjs';

const port = Number(process.env.RESEARCH_PORT ?? 8789);
const lanHost = `127.0.0.1:${port}`;
const publicHost = process.env.RESEARCH_HOST;
const site = 'https://deattention.dycproject.dpdns.org/';
const pool = createDiskPool({ directory: process.env.RESEARCH_DIRECTORY ?? '/srv/deattention-licensed-pool' });
const licensedPool = createDiskPool({ directory: '/srv/deattention-licensed-pool', requireLicensed: true });
const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', svg: 'image/svg+xml',
};
const assets = new Set(['site.css', 'source-ui.css', 'navigation.js', 'mark.svg', ...simulatorAssets]);
const headers = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
};

export async function serveResearch(req, res) {
  const send = (status, extra = {}, body) => res.writeHead(status, { ...headers, ...extra }).end(body);
  const host = req.headers.host;
  const localhost = host === lanHost || host === `localhost:${port}`;
  const licensedIngress = host === 'licensed-pool.internal';
  // The tunnel verifies Access JWTs for the exact app audience before forwarding.
  const behindAccess = publicHost && host === publicHost && Boolean(req.headers['cf-access-jwt-assertion']);
  if (!localhost && !behindAccess && !licensedIngress) return send(403);
  if (![undefined, 'same-origin', 'same-site', 'none'].includes(req.headers['sec-fetch-site'])) return send(403);
  let url;
  try { url = new URL(req.url, `${behindAccess ? 'https' : 'http'}://${host}`); }
  catch { return send(400); }
  if (licensedIngress) {
    if (isDiskPoolRoute(url.pathname)) return licensedPool(req, res, url);
    if (!url.pathname.startsWith('/__licensed/simulator/')) return send(404);
    url.pathname = url.pathname.slice('/__licensed'.length);
  }
  if (isDiskPoolRoute(url.pathname)) return pool(req, res, url);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, { Allow: 'GET, HEAD' });
  if (url.pathname === '/' || url.pathname === '/simulator') return send(302, { Location: '/simulator/' + url.search });
  const name = url.pathname === '/simulator/' ? 'simulator/index.html' : url.pathname.slice(1);
  if (!assets.has(name)) return send(404);
  try {
    const bytes = await readFile(new URL(`../${name}`, import.meta.url));
    const page = name === 'simulator/index.html'
      ? bytes.toString('utf8').replace('data-samples="enabled"', 'data-samples="research" data-pool-source="vps"')
        .replace('href="https://research-video.dycproject.dpdns.org/simulator/">研究原片', licensedIngress
          ? 'href="https://research-video.dycproject.dpdns.org/simulator/">研究版'
          : `href="${site}simulator/">公开模拟器`)
        .replaceAll('href="../"', `href="${site}"`)
        .replaceAll('href="../#research"', `href="${site}#research"`)
        .replaceAll('href="../studio/"', `href="${site}studio/"`)
      : bytes;
    return send(200, { 'Content-Type': MIME[name.split('.').at(-1)] }, req.method === 'HEAD' ? undefined : page);
  } catch {
    return send(503);
  }
}

createServer({ requestTimeout: 10_000, headersTimeout: 5000 }, serveResearch)
  .listen(port, '127.0.0.1', () => console.log(`Research video server: ${lanHost}`));
