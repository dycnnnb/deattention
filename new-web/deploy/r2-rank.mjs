import { engine, features, predict } from './session-model.mjs';
import titles from './clip-titles.json';

let snapshot, expires = 0;
const durations = new Map();
async function catalog(bucket) {
  if (snapshot && Date.now() < expires) return snapshot;
  const clips = [];
  let cursor;
  do {
    const page = await bucket.list({prefix:'pool-20261224/', cursor});
    for (const {key,size} of page.objects) {
      const match = /^pool-20261224\/([a-z]+)_[a-z0-9_-]+\.mp4$/i.exec(key);
      if (match && size) clips.push({id:clips.length+1, category:match[1], r2Key:key, size, title:titles[key.split('/').pop()]});
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  snapshot = clips;
  expires = Date.now()+600000;
  return clips;
}

// MP4 movie header: the timescale precedes the 32- or 64-bit duration.
async function duration(bucket, clip) {
  if (durations.has(clip.r2Key)) return durations.get(clip.r2Key);
  for (const offset of [0,Math.max(0,clip.size-131072)]) {
    const file = await bucket.get(clip.r2Key,{range:{offset,length:offset?131072:8192}});
    if (!file) break;
    const data = new DataView(await file.arrayBuffer());
    for (let i=4;i+36<data.byteLength;i++) {
      if (data.getUint32(i)!==0x6d766864) continue;
      const wide = data.getUint8(i+4)===1;
      const scale = data.getUint32(i+(wide?24:16));
      const ticks = wide?Number(data.getBigUint64(i+28)):data.getUint32(i+20);
      const seconds=ticks/scale;
      if (seconds>0 && seconds<86400) {
        durations.set(clip.r2Key,seconds);
        return seconds;
      }
    }
  }
  throw new Error('Missing movie header');
}

export async function feed(request,bucket) {
  const url=new URL(request.url);
  if (url.pathname.endsWith('/catalog') && request.method==='GET') {
    return Response.json(await catalog(bucket),{headers:{'Cache-Control':'private, max-age=300'}});
  }
  if (request.method!=='POST'||request.headers.get('origin')!==url.origin ||
      !request.headers.get('content-type')?.startsWith('application/json') ||
      !(Number(request.headers.get('content-length'))>0 && Number(request.headers.get('content-length'))<=16384))
    return new Response(null,{status:403});
  const input=await request.json().catch(()=>null);
  const clips=await catalog(bucket);
  const valid=id=>Number.isInteger(id)&&id>=1&&id<=clips.length;
  if (!Array.isArray(input?.shown)||!input.shown.every(valid)||!Array.isArray(input.history)||
      !input.history.length||input.history.length>5||!input.history.every(h=>valid(h?.id)&&
      Number.isFinite(h.watchMs)&&h.watchMs>=0&&Number.isFinite(h.gapMs)&&h.gapMs>=0)||
      !Number.isFinite(input.gapMs)||input.gapMs<0||!Number.isInteger(input.streak))
    return new Response(null,{status:400});
  const seen=new Set(input.shown);
  const prior=input.history.map(h=>({...h,clip:clips[h.id-1]}));
  const last=prior.at(-1).clip;
  const run=input.quick?input.streak+1:0;
  let same=0;
  for (const h of [...prior].reverse()) {
    if(h.clip.category!==last.category)break;
    same++;
  }
  const fast=prior.filter(h=>!h.completed && h.watchMs>0 && h.watchMs<3000).length;
  const value=Math.min(100,Math.round(9*run+3*fast+4*(same-1)+Math.min(35,seen.size*1.5)));
  const level=input.mode==='off'?0:input.mode==='tail'?3:value>=80?3:value>=55?2:value>=30?1:0;
  const delayMs=run && !['cooldown','tail'].includes(input.mode)?[0,1000,2000,3000][level]:0;
  const calm=level>0||['tail','calm'].includes(input.mode);
  // Keep the shortlist stable between the preload and the swipe.
  const available=clips.filter(c=>!seen.has(c.id));
  const start=(last.id*173+seen.size*43)%available.length;
  const stride=Math.max(1,Math.floor(available.length/12));
  const candidates=Array.from({length:Math.min(12,available.length)},(_,i)=>available[(start+i*stride)%available.length]);
  const preferred=available.filter(c=>c.category===input.interest);
  if(preferred.length && seen.size<8){
    const candidate=preferred[(last.id+seen.size)%preferred.length];
    if(!candidates.includes(candidate))candidates.push(candidate);
  }
  await Promise.all([...prior.map(h=>h.clip),...candidates].map(async c=>{
    try { c.duration=await duration(bucket,c); } catch { /* Skip unreadable headers. */ }
  }));
  if (prior.some(h=>!h.clip.duration))return new Response(null,{status:503});
  const now=Date.now();
  const ranked=candidates.filter(c=>c.duration).map(c=>{
    const base=predict(features(c,prior,seen.size,input.gapMs,now));
    const liked=prior.some((h,i)=>h.clip.category===c.category &&
      (input.feedback?.[i]?.like||input.feedback?.[i]?.save));
    const repeats=prior.filter(h=>h.clip.category===c.category).length;
    const penalty=level ? repeats*[0,0.035,0.065,0.1][level] : 0;
    const preference=c.category===input.interest && !calm ? Math.max(0,8-seen.size)*0.035 : 0;
    const adjusted=base+preference+(liked&&!calm?0.05:0)-penalty-(c.category===last.category?(calm?0.19:0.04):0)
      -(c.size>3200000 && !input.speculative && input.ready!==c.id?0.16:0)
      -(calm?Math.min(c.duration/120,0.2):0);
    return {id:c.id,base,adjusted,penalty,preference,category:c.category};
  }).sort((a,b)=>b.base-a.base);
  ranked.forEach((c,i)=>c.before=i+1);
  ranked.sort((a,b)=>b.adjusted-a.adjusted);
  if (!ranked.length)return new Response(null,{status:503});
  return Response.json({engine,rule:'model',pool:clips.length,candidates:available.length,
    nextClip:clips[ranked[0].id-1],
    nextId:ranked[0].id,score:ranked[0].base,quickSkips:run,state:{value,level,run,same,fast,delayMs,
      changed:ranked[0].category!==last.category,demoted:ranked.filter(c=>c.penalty>0).length},
    comparison:ranked.slice(0,5).map((c,i)=>({...c,after:i+1}))});
}
