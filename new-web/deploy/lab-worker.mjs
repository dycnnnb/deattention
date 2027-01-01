const api = 'https://gaze-api.dycproject.dpdns.org';
const base = '/api/predictions';
const jobPath = /^\/api\/predictions\/[a-f0-9]{32}(?:\/(original|preview|complete|frames\/[0-9]{1,5}|chunks\/[0-9]{1,10}))?$/;
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

async function boundedBody(request, limit) {
  if (Number(request.headers.get('Content-Length')) > limit) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const buffer = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > limit) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    return buffer.subarray(0, length);
  } finally {
    reader.releaseLock();
  }
}

export function createLabWorker(assets, upstream = fetch) {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname;
      if (Object.hasOwn(assets, path)) {
        if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
        return new Response(request.method === 'HEAD' ? null : assets[path], {
          headers: {
            ...headers,
            'Content-Type': path === '/studio/' ? 'text/html; charset=utf-8' : path.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8',
            'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
            'Content-Security-Policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob: https://video.dycproject.dpdns.org; connect-src 'self' https://gaze-api.dycproject.dpdns.org https://lab-api.dycproject.dpdns.org:51273; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            'Referrer-Policy': 'no-referrer',
          },
        });
      }
      const match = jobPath.exec(path);
      const tail = match?.[1] ?? '';
      const isChunk = tail.startsWith('chunks/');
      const expected = path === base + '/uploads' || tail === 'complete' ? 'POST' :
        isChunk ? 'PUT' : match && !tail && request.method === 'DELETE' ? 'DELETE' : 'GET';
      const send = (status, error) => Response.json({ error }, { status, headers });
      if (!match && ![base + '/uploads', base + '/health'].includes(path)) return send(404, 'not_found');
      if (request.method !== expected) return send(405, 'method');
      const mutating = ['POST', 'PUT', 'DELETE'].includes(expected);
      const origin = request.headers.get('Origin');
      if (request.headers.get('Sec-Fetch-Site') === 'cross-site' || (origin && origin !== url.origin) ||
          (mutating && origin !== url.origin)) return send(403, 'origin_not_allowed');
      const forwarded = new Headers({ Origin: 'https://deattention.dycproject.dpdns.org', 'Accept-Encoding': 'identity' });
      for (const name of ['Authorization', 'Content-Type', 'X-Upload-Consent']) {
        if (request.headers.has(name)) forwarded.set(name, request.headers.get(name));
      }
      try {
        const body = ['POST', 'PUT'].includes(expected) ? await boundedBody(request, isChunk ? 2 * 1024 * 1024 : 1024) : undefined;
        if (body === null) return send(413, 'upload_limit');
        const response = await upstream(api + path, { method: expected, headers: forwarded, body, redirect: 'manual' });
        if (response.status >= 300 && response.status < 400) return send(502, 'upstream');
        const resultHeaders = new Headers(headers);
        for (const name of ['Content-Type', 'Content-Disposition', 'Content-Length']) {
          if (response.headers.has(name)) resultHeaders.set(name, response.headers.get(name));
        }
        return new Response(response.body, { status: response.status, headers: resultHeaders });
      } catch {
        return send(503, 'upstream');
      }
    },
  };
}
