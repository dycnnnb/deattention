const reply = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const thread = /^\/api\/comments\/(0[123])$/.exec(url.pathname)?.[1];
    if (!thread) return reply({}, 404);
    if (request.method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT id,body FROM comments WHERE thread=? ORDER BY id DESC LIMIT 50'
      ).bind(thread).all();
      return reply(results);
    }
    if (request.method !== 'POST') return reply({}, 405);
    if (request.headers.get('Origin') !== url.origin) return reply({}, 403);
    if (request.headers.get('Content-Type') !== 'application/json') return reply({}, 415);
    const length = Number(request.headers.get('Content-Length'));
    if (!length || length > 2048) return reply({}, 413);
    const data = await request.json().catch(() => null);
    const body = typeof data?.body === 'string' ? data.body.trim() : '';
    if (!body || body.length > 300) return reply({}, 400);
    const { success } = await env.POSTS.limit({key: request.headers.get('CF-Connecting-IP') || 'unknown'});
    if (!success) return reply({}, 429);
    const row = await env.DB.prepare(
      "INSERT INTO comments(thread,body,bucket) VALUES(?,?,'') RETURNING id,body"
    ).bind(thread, body).first();
    return reply(row, 201);
  }
};
