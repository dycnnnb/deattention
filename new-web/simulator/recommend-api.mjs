export const recommendPath = '/api/simulator/recommend';
export const researchRecommendPath = '/__research/recommend';
const licensedCatalogPath = '/__research/catalog';
const licensedMediaPath = /^\/__research\/video\/(?:[1-9]\d{0,2}|1\d{3}|2000)\.mp4$/;
const licensedOrigin = 'https://gaze-api.dycproject.dpdns.org';
const maxBytes = 16384;

export const samples = [
  '家居日常', '现场记录', '现场记录', '现场记录', '产品展示',
  '产品展示', '农业观察', '学习笔记', '个人护理', '个人护理',
].map((category, index) => ({ id: index + 1, category }));

export function rankNext(catalog, { shown, quick, streak }) {
  const shownSet = new Set(shown);
  const remaining = catalog.filter(({ id }) => !shownSet.has(id));
  if (!remaining.length) return { clip: null, rule: 'end', remaining: 0 };
  const current = catalog.find(({ id }) => id === shown.at(-1));
  const previous = catalog.find(({ id }) => id === shown.at(-2));
  const quickSkips = quick ? streak + 1 : 0;
  const sameCategory = Boolean(current?.category) && previous?.category === current.category;
  const shouldDiversify = quickSkips >= 2 || sameCategory;
  const different = shouldDiversify && current?.category && remaining.find(clip => clip.category && clip.category !== current.category);
  const rule = different ? (quickSkips >= 2 ? 'quick' : 'category') : (shouldDiversify ? 'fallback' : 'order');
  return { clip: different || remaining[0], rule, quickSkips, remaining: remaining.length };
}

function readInput(input, catalog, withModel) {
  if (!input || typeof input !== 'object') return null;
  const { shown, quick, streak, history, gapMs } = input;
  const hasHistory = Object.hasOwn(input, 'history');
  if (Object.keys(input).length !== (hasHistory && withModel ? 5 : 3) || (hasHistory && !withModel)) return null;
  if (!Array.isArray(shown) || shown.length < 1 || shown.length > catalog.length ||
      typeof quick !== 'boolean' || !Number.isInteger(streak) || streak < 0 || streak >= shown.length) return null;
  const allowed = new Set(catalog.map(({ id }) => id));
  if (new Set(shown).size !== shown.length || !shown.every(id => allowed.has(id))) return null;
  if (!hasHistory) return { shown, quick, streak };
  const ms = value => Number.isSafeInteger(value) && value >= 0 && value <= 300_000;
  if (!Array.isArray(history) || history.length < 1 || history.length > Math.min(5, shown.length) || !ms(gapMs)) return null;
  const tail = shown.slice(-history.length);
  if (!history.every((row, index) => row && typeof row === 'object' && Object.keys(row).length === 3 &&
    row.id === tail[index] && ms(row.watchMs) && ms(row.gapMs) && row.watchMs <= (history[index + 1]?.gapMs ?? gapMs))) return null;
  return { shown, quick, streak, history, gapMs };
}

export async function handleRecommendation(request, catalog = samples, rankModel) {
  const send = (status, data, extra = {}) => Response.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
  });
  if (request.method !== 'POST') return send(405, { error: 'method' }, { Allow: 'POST' });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return send(403, { error: 'origin' });
  if (request.headers.get('content-type')?.split(';', 1)[0] !== 'application/json') return send(415, { error: 'json_required' });
  if (Number(request.headers.get('content-length')) > maxBytes) return send(413, { error: 'body_too_large' });
  if (!request.body) return send(400, { error: 'invalid_input' });

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  let input;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return send(413, { error: 'body_too_large' });
      }
      body += decoder.decode(value, { stream: true });
    }
    input = readInput(JSON.parse(body + decoder.decode()), catalog, Boolean(rankModel));
  } catch {
    return send(400, { error: 'invalid_json' });
  } finally {
    reader.releaseLock();
  }
  if (!input) return send(400, { error: 'invalid_input' });
  const decision = rankNext(catalog, input);
  const ranked = rankModel && input.history ? rankModel(catalog, input) : null;
  return send(200, {
    nextId: (ranked?.clip ?? decision.clip)?.id ?? null,
    rule: ranked?.rule ?? decision.rule,
    candidates: decision.remaining,
    pool: catalog.length,
    quickSkips: decision.quickSkips ?? input.streak,
    engine: ranked?.engine ?? 'session-rules-v1',
    ...(ranked && { score: ranked.score }),
  });
}

export async function proxyLicensedPool(request, upstream = fetch) {
  const url = new URL(request.url);
  const recommend = url.pathname === researchRecommendPath;
  const media = licensedMediaPath.test(url.pathname);
  const allowed = recommend || media || url.pathname === licensedCatalogPath;
  const headers = {
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  };
  const send = status => new Response(null, { status, headers });
  if (!allowed) return send(404);
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') && request.headers.get('origin') !== url.origin)) return send(403);
  if (recommend ? request.method !== 'POST' : !['GET', 'HEAD'].includes(request.method)) return send(405);
  const forwarded = new Headers({ 'Accept-Encoding': 'identity' });
  for (const name of recommend ? ['Content-Type'] : media ? ['Range'] : []) {
    if (request.headers.has(name)) forwarded.set(name, request.headers.get(name));
  }
  try {
    let body;
    if (recommend) {
      if (Number(request.headers.get('content-length')) > maxBytes) return send(413);
      if (!request.body) return send(400);
      const reader = request.body.getReader();
      const buffer = new Uint8Array(maxBytes);
      let offset = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (offset + value.byteLength > maxBytes) {
            await reader.cancel();
            return send(413);
          }
          buffer.set(value, offset);
          offset += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }
      body = buffer.subarray(0, offset);
    }
    const result = await upstream(new URL(url.pathname, licensedOrigin), {
      method: request.method,
      headers: forwarded,
      body,
      redirect: 'manual',
      signal: request.signal,
    });
    if (result.status >= 300 && result.status < 400) return send(502);
    for (const name of ['Content-Type', 'Content-Range', 'Accept-Ranges', ...(media ? ['Content-Length'] : [])]) {
      if (result.headers.has(name)) headers[name] = result.headers.get(name);
    }
    return new Response(request.method === 'HEAD' ? null : result.body, { status: result.status, headers });
  } catch {
    return send(503);
  }
}

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/__research/')) return proxyLicensedPool(request);
    if (path === recommendPath) return handleRecommendation(request);
    return env.ASSETS.fetch(request);
  },
};
