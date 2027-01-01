import { proxyLicensedPool } from './recommend-api.mjs';

const origin = 'https://gaze-api.dycproject.dpdns.org';
const assets = new Set(['index.html', 'simulator.css', 'simulator.mjs', 'session.mjs', 'gestures.mjs', 'recommend-api.mjs']);

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.startsWith('/__research/')) return proxyLicensedPool(request);
    if (path === '/simulator') return Response.redirect(new URL('/simulator/' + url.search, url), 302);
    const name = path === '/simulator/' ? 'index.html' : path.slice('/simulator/'.length);
    if (!path.startsWith('/simulator/') || !assets.has(name)) return new Response(null, { status: 404 });
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
    const target = origin + '/__licensed/simulator/' + (name === 'index.html' ? '' : name);
    try {
      const response = await fetch(target, { method: request.method, redirect: 'manual' });
      if (!response.ok) return new Response(null, { status: 503 });
      return new Response(request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        headers: {
          'Content-Type': response.headers.get('content-type') || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response(null, { status: 503 });
    }
  },
};
