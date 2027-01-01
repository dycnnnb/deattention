import feed from './feed-production.mjs';
import likeUI from '../simulator/like.mjs';
import shadow from './shadow.mjs';
import starter from './starter.json';
const simulator = likeUI + '\n' + shadow + '\n' + feed.replace('/* starter */ []', () => JSON.stringify(starter));
import weights from './gbdt-v3.json';
import v41 from './gbdt-v41.json';
import v42 from './gbdt-v42.json';
import v43 from './dual-v43.json';
import { predict, predict41, predict42, predict43 } from './gbdt.mjs';

const predictors=new Map([
  ['/simulator/gbdt-v3',input=>predict(weights,input)],
  ['/simulator/watch-v41',input=>predict41(v41,input)],
  ['/simulator/watch-v42',input=>predict42(v42,input)],
  ['/simulator/watch-v43',input=>predict43(v43,input)]
]);

export default {
  async fetch(request,env) {
    const path=new URL(request.url).pathname;
    const run=predictors.get(path);
    if (run) {
      const size = Number(request.headers.get('content-length'));
      if (request.method !== 'POST' || !size || size > 4096 ||
          request.headers.get('content-type') !== 'application/json') return new Response(null,{status:400});
      try {
        const input=await request.json();
        const result=run(input);
        return Response.json(result,{headers:{'Cache-Control':'no-store'}});
      } catch { return new Response(null,{status:422}); }
    }
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405});
    if (new URL(request.url).pathname==='/simulator/') {
      const upstream=await env.SIMULATOR.fetch(request);
      const response=new Response(upstream.body,upstream);
      const policy=response.headers.get('Content-Security-Policy');
      if (policy) {
        const videoOrigin = 'https://video.dycproject.dpdns.org https://video-hk.dycproject.dpdns.org';
        const updated = /(?:^|;)\s*media-src\b/i.test(policy)
          ? policy.replace(/((?:^|;)\s*media-src\b[^;]*)/i, '$1 '+videoOrigin)
          : policy+"; media-src 'self' "+videoOrigin;
        response.headers.set('Content-Security-Policy',updated+"; connect-src 'self' https://video-hk.dycproject.dpdns.org");
      }
      if (!response.ok || request.method === 'HEAD') return response;
      return new HTMLRewriter().on('head', {
        element(head) {
          for (const name of ['simulator','session','gestures','recommend-api']) {
            head.prepend(`<link rel="modulepreload" href="/simulator/${name}.mjs">`,{html:true});
          }
          head.append('<link rel="stylesheet" href="/companion.css"><script defer src="/companion.js"></script>', {html:true});
        }
      }).transform(response);
    }
    return new Response(request.method === 'HEAD' ? null : simulator, {
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control':'no-cache',
        'Permissions-Policy':'camera=(self), microphone=(), geolocation=()',
        'X-Content-Type-Options':'nosniff'
      }
    });
  }
};
