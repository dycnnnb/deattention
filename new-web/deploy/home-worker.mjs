export function createHomeWorker(assets, fallback = fetch) {
  return {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const name = path === '/index.html' ? '/' : path;
      if (!Object.hasOwn(assets, name)) return fallback(request);
      if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
      const type = name === '/' || name.endsWith('.html') ? 'text/html; charset=utf-8' : name.endsWith('.css')
        ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8';
      return new Response(request.method === 'HEAD' ? null : assets[name], {
        headers: {
          'Content-Type': type,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
        },
      });
    },
  };
}
