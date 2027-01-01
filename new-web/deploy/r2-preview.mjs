import { feed } from './r2-rank.mjs';
export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (['/simulator/r2/catalog','/simulator/r2/rank'].includes(path)) return feed(request,env.VIDEOS);
    if (!['GET','HEAD'].includes(request.method)) return new Response(null,{status:405});
    if (/^\/simulator\/r2\/pool-20261224\/[a-z0-9_-]+\.mp4$/i.test(path)) {
      const key = path.slice('/simulator/r2/'.length);
      const range = request.headers.get('Range');
      const file = request.method === 'HEAD' ? await env.VIDEOS.head(key)
        : await env.VIDEOS.get(key, {range:request.headers});
      if (!file) return new Response(null,{status:404});
      const headers = new Headers({'Content-Type':'video/mp4','Accept-Ranges':'bytes',
        'Cache-Control':'public, max-age=86400','ETag':file.httpEtag,'Content-Length':String(file.size)});
      if (range && file.range && request.method === 'GET') {
        const start = file.range.offset ?? Math.max(0,file.size-file.range.suffix);
        const length = file.range.length ?? file.size-start;
        headers.set('Content-Range', 'bytes '+start+'-'+(start+length-1)+'/'+file.size);
        headers.set('Content-Length',String(length));
        return new Response(file.body,{headers,status:206});
      }
      return new Response(file.body ?? null,{headers});
    }
    if (path !== '/simulator/r2/') return new Response(null,{status:404});
    const keys = [], small = [];
    let cursor;
    do {
      const page = await env.VIDEOS.list({prefix:'pool-20261224/', cursor, limit:1000});
      for (const {key,size} of page.objects) {
        if (!/^pool-20261224\/[a-z0-9_-]+\.mp4$/i.test(key)) continue;
        keys.push(key);
        if (size <= 3200000) small.push(key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor && keys.length < 2000);
    if (!keys.length) return new Response('视频池暂不可用',{status:503});
    return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DeAttention · R2 试播</title>
<style>
body{margin:0;background:#0e0f11;color:white;font:16px system-ui;height:100dvh;display:grid;grid-template-rows:auto minmax(0,1fr) auto}
header,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px;max-width:640px;width:100%;box-sizing:border-box;margin:auto}
a,output{color:#e5ff68;font-size:14px}video{width:100%;height:100%;background:black;touch-action:pan-x}
button{background:#e5ff68;color:#121513;border:none;border-radius:6px;padding:12px 18px;font-weight:bold;white-space:nowrap}
</style><header><b>DeAttention</b><button id="mode"></button><a href="/simulator/">返回模拟器</a></header>
<video controls autoplay muted playsinline loop></video>
<footer><button id="prev">上一条</button><output>加载中</output><button id="next">下一条</button></footer>
<script>
const all=${JSON.stringify(keys)}, small=${JSON.stringify(small)};
const mode=document.querySelector('#mode');
let keys=small.length>1 ? small : all;
const video=document.querySelector('video'), statusLine=document.querySelector('output');
let index=0, start, backup, timer, warm, activeUrl, pending, recovering=false;
function resetPool(){
  for(let i=keys.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    [keys[i],keys[j]]=[keys[j],keys[i]];
  }
  index=0;
  mode.textContent=keys===small?'轻量优先':'全部原片';
  show(0);
}
mode.hidden=small.length<2;
mode.onclick=()=>{keys=keys===small?all:small;resetPool()};
function dropWarm(){
  warm?.controller.abort();
  if(warm?.url) URL.revokeObjectURL(warm.url);
  warm=null;
}
function bufferedAhead(){
  for(let i=0;i<video.buffered.length;i++){
    if(video.buffered.start(i)<=video.currentTime && video.buffered.end(i)>=video.currentTime)
      return video.buffered.end(i)-video.currentTime;
  }
  return 0;
}
function prefetch(){
  if(warm || video.paused || document.hidden || navigator.connection?.saveData) return;
  const ahead=bufferedAhead();
  if(!Number.isFinite(video.duration) || (ahead<6 && ahead+video.currentTime<video.duration-0.1))return;
  const key=keys[(index+1)%keys.length];
  const task=warm={key,controller:new AbortController()};
  task.ready=fetch('/simulator/r2/'+key,{signal:task.controller.signal,priority:'low'})
    .then(response=>{
      if(response.status!==200 || Number(response.headers.get('content-length'))>10000000){
        task.controller.abort();
        return null;
      }
      return response.blob();
    }).then(blob=>{
      if(blob && warm===task)task.url=URL.createObjectURL(blob);
      else return blob;
    }).catch(()=>null);
}
video.ontimeupdate=prefetch;
video.onprogress=()=>{
  if(recovering && (bufferedAhead()>=4 || bufferedAhead()+video.currentTime>=video.duration-0.1)){
    recovering=false;
    video.play().catch(()=>statusLine.textContent='点击播放');
  }
  prefetch();
};
function watchdog(){
  clearTimeout(timer);
  timer=setTimeout(()=>{
    if(backup) statusLine.textContent='备用线路缓冲超时';
    else connect(true);
  },8000);
}
async function show(step){
  clearTimeout(timer);
  pending?.controller.abort();
  pending=null;
  recovering=false;
  video.pause();
  index=(index+step+keys.length)%keys.length;
  if(activeUrl)URL.revokeObjectURL(activeUrl);
  if(keys===small && !(warm?.key===keys[index] && warm.url)){
    if(warm?.key!==keys[index]){
      dropWarm();
      const controller=new AbortController();
      warm={controller,key:keys[index],ready:fetch('/simulator/r2/'+keys[index],{signal:controller.signal})
        .then(r=>r.status===200?r.blob():null).catch(()=>null)};
    }
    const task=pending=warm;
    warm=null;
    statusLine.textContent='缓存中';
    const deadline=setTimeout(()=>task.controller.abort(),20000);
    const blob=await task.ready;
    clearTimeout(deadline);
    if(pending!==task)return;
    pending=null;
    if(blob)task.url=URL.createObjectURL(blob);
    warm=task;
  }
  activeUrl=warm?.key===keys[index]?warm.url:null;
  if(activeUrl)warm.url=null;
  dropWarm();
  connect(false);
}
function connect(fallback){
  recovering=false;
  backup=fallback;
  const position=fallback ? video.currentTime : 0;
  statusLine.textContent=backup?'备用线路加载中':'直连加载中';
  video.preload='auto';
  video.src=backup?'/simulator/r2/'+keys[index]:activeUrl||'https://video.dycproject.dpdns.org/'+keys[index];
  if(position)video.currentTime=position;
  watchdog();
  video.play().catch(e=>{if(e.name==='NotAllowedError')statusLine.textContent='点击播放'});
}
video.onplaying=()=>{
  recovering=false;
  clearTimeout(timer);
  statusLine.textContent=(backup?'备用':activeUrl?'已预载':'直连')+' · '+Math.min(video.videoWidth,video.videoHeight)+'p';
  prefetch();
};
video.onpause=()=>{if(video.paused && !recovering)clearTimeout(timer)};
video.onwaiting=()=>{
  if(video.paused)return;
  if(!warm?.url)dropWarm();
  statusLine.textContent=backup?'备用缓冲中':'直连缓冲中';
  if(video.currentTime>0 && !video.seeking && !activeUrl && !backup && bufferedAhead()<1){
    recovering=true;
    video.pause();
  }
  watchdog();
};
video.onerror=()=>{clearTimeout(timer);if(!backup)connect(true);else statusLine.textContent='播放失败 · '+video.error.code};
document.querySelector('#prev').onclick=()=>show(-1);
document.querySelector('#next').onclick=()=>show(1);
video.ontouchstart=e=>start=e.touches[0].clientY;
video.ontouchend=e=>{const delta=start-e.changedTouches[0].clientY;if(Math.abs(delta)>60)show(Math.sign(delta))};
resetPool();
</script></html>`,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}});
  }
};
