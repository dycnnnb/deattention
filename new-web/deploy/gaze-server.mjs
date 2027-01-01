import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const maxBody = 4096;
const maxPoints = 20;
const routes = new Set(['/api/gaze', '/api/gaze/health']);
export const isGazeRoute = path => routes.has(path);

export function createGazeHandler(origins) {
  let requests = 0;
  let windowStarted = 0;
  return async (req, res, path) => {
    const origin = req.headers.origin;
    const allowed = origins.includes(origin);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', Vary: 'Origin',
      ...(allowed && { 'Access-Control-Allow-Origin': origin }),
    };
    const send = (status, body) => {
      res.writeHead(status, headers).end(body ? JSON.stringify(body) : undefined);
    };
    if (req.method === 'GET' && path === '/api/gaze/health') return send(200, { ok: true });
    if (!allowed) return send(403, { error: 'origin_not_allowed' });
    if (req.method === 'OPTIONS') {
      headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type';
      headers['Access-Control-Max-Age'] = '600';
      return send(204);
    }
    if (req.method !== 'POST' || path !== '/api/gaze') return send(405, { error: 'method_not_allowed' });
    if (req.headers['content-type']?.split(';', 1)[0] !== 'application/json') return send(415, { error: 'json_required' });
    if (Date.now() - windowStarted >= 1000) {
      windowStarted = Date.now();
      requests = 0;
    }
    if (++requests > 80) return send(429, { error: 'busy' });
    if (Number(req.headers['content-length']) > maxBody) return send(413, { error: 'body_too_large' });

    let len = 0;
    const chunks = [];
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        len += chunk.length;
        if (len > maxBody) return send(413, { error: 'body_too_large' });
        chunks.push(chunk);
      }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const valid = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite) &&
        p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1 && p[2] >= 0 && p[2] <= 86400;
      if (!Array.isArray(payload) || payload.length < 1 || payload.length > maxPoints || !payload.every(valid)) {
        return send(400, { error: 'invalid_points' });
      }
      const points = payload.map(([x, y, t]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, Math.round(t * 10) / 10]);
      return send(200, { points });
    } catch {
      if (!res.destroyed && !res.headersSent) send(400, { error: 'invalid_json' });
    }
  };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const origins = ['https://deattention.dycproject.dpdns.org', 'https://deattention-showcase.pages.dev'];
  const handle = createGazeHandler(origins);
  const server = createServer({ requestTimeout: 8000, headersTimeout: 5000 }, (req, res) => {
    const path = req.url?.split('?', 1)[0];
    if (!isGazeRoute(path)) return res.writeHead(404).end();
    void handle(req, res, path);
  });
  server.listen(Number(process.env.GAZE_PORT || 8786), '127.0.0.1');
}
