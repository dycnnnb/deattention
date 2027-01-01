import { breakInterval, move, newSession, nextDecision, recommendationInput, recordPlayback, samples } from './session.mjs';
import { swipeDirection, wheelDirection } from './gestures.mjs';
import { recommendPath, researchRecommendPath } from './recommend-api.mjs';

void import('/models.shell.js');
const get = id => document.getElementById(`feed-${id}`);
const mode = document.documentElement.dataset.samples;
const vpsPool = document.documentElement.dataset.poolSource === 'vps';
const sessionEngine = 'session-state-logit-v1';
const watchModel = {version:'v4.3',path:'/simulator/watch-v43',auc:'0.7329'};
const backupModel = {version:'v4.2',path:'/simulator/watch-v42'};
const categoryNames = {
  other: '综合', food: '美食', pets: '宠物', city: '城市', travel: '旅行', sports: '运动',
  nature: '自然', tech: '科技', dance: '舞蹈', education: '教育', comedy: '喜剧',
};
// Query strings miss the exact Worker route that supplies the R2 media policy.
if (vpsPool && location.pathname==='/simulator/' && location.search) {
  location.replace(location.pathname+location.hash);
} else if (mode === 'enabled') init(samples);
else if (mode === 'research') loadResearch();
else get('unavailable').hidden = false;

async function loadResearch() {
  const unavailable = get('unavailable');
  const message = unavailable.querySelector('h2');
  message.textContent = vpsPool ? '正在读取视频推荐池' : '正在读取清华 ShortVideo 原片清单';
  if (vpsPool) {
    const starter = /* starter */ [];
    const clips = starter.length ? starter : await fetch('/simulator/r2/catalog',{signal:AbortSignal.timeout(8000)})
      .then(r=>r.ok?r.json():null).catch(()=>null);
    if (Array.isArray(clips) && clips.length && clips.every(c=>Number.isInteger(c.id) &&
        c.size>0 && /^pool-20261224\/[a-z0-9_-]+\.mp4$/i.test(c.r2Key))) {
      unavailable.hidden=true;
      return askPreference(clips);
    }
  }
  unavailable.hidden = false;
  try {
    const response = await fetch('/__research/catalog');
    if (!response.ok) throw new Error('Research catalog unavailable');
    const { ids, clips, engine } = await response.json();
    if (!Array.isArray(ids) || !ids.length || ids.some(id => !Number.isSafeInteger(id) || id < 0)) {
      throw new Error('Invalid research catalog');
    }
    const model = vpsPool && engine === sessionEngine;
    if (model && (!Array.isArray(clips) || clips.length !== ids.length || !clips.every((clip, i) =>
      clip?.id === ids[i] && typeof clip.category === 'string' && Number.isFinite(clip.duration) && clip.duration > 0))) {
      throw new Error('Invalid licensed catalog');
    }
    unavailable.hidden = true;
    init(model ? clips : ids.map(id => ({ id, category: null })), true, model);
  } catch {
    message.textContent = vpsPool ? 'VPS 视频池尚未就绪' : '无法读取 HF 原片，请确认账号已获仓库访问权限后刷新';
  }
}

async function refreshLicensedCatalog(catalog, signal) {
  const response = await fetch('/__research/catalog', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('Research catalog unavailable');
  const { clips, engine } = await response.json();
  if (engine !== sessionEngine || !Array.isArray(clips) || clips.length > 2000 ||
      clips.length < catalog.length || !clips.every(clip => Number.isSafeInteger(clip?.id) &&
        typeof clip.category === 'string' && Number.isFinite(clip.duration) && clip.duration > 0) ||
      new Set(clips.map(clip => clip.id)).size !== clips.length ||
      !catalog.every(clip => clips.some(item => item.id === clip.id))) {
    throw new Error('Invalid catalog update');
  }
  return clips;
}

/* From Uiverse.io by Cobp - https://uiverse.io/Cobp/old-cat-57
MIT License, Copyright (c) Cobp (Fabio Cobb), Cobp (Fabio Cobb) */
function askPreference(clips) {
  const sheet=new CSSStyleSheet();
  sheet.replaceSync(`
    .feed-survey{box-sizing:border-box;width:min(388px,94vw);max-height:94dvh;padding:4px;border:0;border-radius:32px;color:white;
      background:linear-gradient(to top right,#975af4,#2f7cf8 40%,#78aafa 65%,#934cff);
      box-shadow:0 24px 80px #0009;font:14px/1.5 system-ui;animation:feed-arrive .45s ease-out}
    .feed-survey::backdrop{background:#0e0e11ed}
    .feed-survey .model-banner{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;font:bold italic 14px system-ui;text-shadow:2px 2px 6px #2975ee}
    .feed-survey .model-banner svg{animation:feed-shine 3s ease-in-out infinite}
    .feed-survey form{padding:22px;display:grid;gap:14px;border-radius:28px;background:#161a20;color:#c3c9d3}
    .feed-survey h2{font:700 28px/1.25 system-ui;color:white;margin:0}
    .feed-survey p{font:13px/1.6 system-ui;margin:0;color:#bfc6d0}
    .feed-survey .model-scores{display:grid;grid-template-columns:1fr 1fr;gap:12px}
    .feed-survey .model-scores strong{display:block;color:white;font:600 30px/1.35 system-ui;font-variant-numeric:tabular-nums}
    .feed-survey .model-scores span{font-size:13px;color:#dce6fa}
    .feed-survey .model-scores span+span{padding-left:14px;border-left:1px solid #ffffff25}
    .feed-survey .model-divider{display:flex;align-items:center;gap:10px;color:#a9b1bf;font-size:12px}
    .feed-survey .model-divider::before,.feed-survey .model-divider::after{content:'';flex:1;height:1px;background:#ffffff30}
    .feed-survey button{width:100%;background:linear-gradient(4deg,#975af4,#2f7cf8 40%,#78aafa 65%,#934cff);
      border:0;border-radius:8px;color:white;font:700 16px system-ui;text-shadow:0 1px 4px #152956;
      min-height:46px;transition:.3s ease-in-out;cursor:pointer;box-shadow:inset 0 2px 4px #fff9}
    .feed-survey button:disabled{opacity:.65;cursor:wait}
    .feed-survey button:enabled:hover{text-shadow:0 0 8px white;transform:scale(1.03)}
    .feed-survey button:enabled:active{transform:scale(1)}
    .feed-survey a{text-align:center;color:#d1d6df;font-size:14px;text-decoration:none;padding:3px}
    .feed-survey a:hover{text-decoration:underline}
    @keyframes feed-arrive{from{opacity:0;transform:translateY(14px) scale(.97)}}
    @keyframes feed-shine{50%{transform:rotate(12deg) scale(1.18)}}

    /* From Uiverse.io by 3bdel3ziz-T - https://uiverse.io/3bdel3ziz-T/gentle-vampirebat-46
    MIT License, Copyright (c) 3bdel3ziz-T (3bdel3zizT) */
    .feed-survey details{position:relative;color:white;font:15px system-ui}
    .feed-survey details[open]{z-index:2}
    .feed-survey summary{display:flex;align-items:center;gap:8px;cursor:pointer;background:#2a2f3b;border-radius:5px;padding:12px;list-style:none}
    .feed-survey summary::-webkit-details-marker{display:none}
    .feed-survey summary span{color:#bcc4d4;font-size:13px;margin-right:auto}
    .feed-survey summary svg{width:18px;height:10px;fill:white;transform:rotate(-90deg);transition:300ms}
    .feed-survey details[open] summary svg{transform:rotate(0)}
    .feed-survey .feed-options{position:absolute;bottom:100%;left:0;right:0;max-height:min(218px,40dvh);overflow:auto;
      background:#2a2f3b;border-radius:5px;padding:5px;box-shadow:0 -10px 30px #0006;overscroll-behavior:contain}
    .feed-survey details[open] .feed-options{animation:feed-options-in .3s ease}
    .feed-survey .feed-options label{display:block;cursor:pointer;padding:10px;border-radius:5px;transition:300ms}
    .feed-survey .feed-options label:hover,.feed-survey .feed-options label:focus-visible{background:#41495b}
    .feed-survey .feed-options input,.feed-survey .feed-options input:checked+label{display:none}
    @keyframes feed-options-in{from{opacity:0;transform:translateY(18px)}}
    .feed-survey .feed-choice{display:flex;align-items:center;justify-content:space-between;min-height:40px;gap:12px;cursor:pointer;color:#f4f6fa}
    .feed-choice input{appearance:none;flex:none;width:38px;height:22px;border-radius:12px;background:#4d5664;cursor:pointer;margin:0;padding:3px}
    .feed-choice input:before{content:"";display:block;width:16px;height:16px;background:white;border-radius:50%;transition:transform .2s}
    .feed-choice input:checked{background:#9fe0d6}
    .feed-choice input:checked:before{transform:translateX(16px);background:#182421}
    .feed-choice input:focus-visible{outline:2px solid #e5ff68;outline-offset:3px}
    @media(max-height:750px){.feed-survey form{gap:8px;padding:14px 18px}.feed-survey .model-banner{padding:8px 16px}}
    @media(prefers-reduced-motion:reduce){.feed-survey,.feed-survey *{animation:none!important;transition:none!important}}
  `);
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];
  const dialog=document.createElement('dialog');
  dialog.className='feed-survey';
  dialog.setAttribute('aria-labelledby','feed-question');
  dialog.innerHTML=`
    <div class="model-banner">DeAttention / MODEL PREVIEW <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" ><path fill="currentColor" d="M10.277 16.515c.005-.11.187-.154.24-.058c.254.45.686 1.111 1.177 1.412c.49.3 1.275.386 1.791.408c.11.005.154.186.058.24c-.45.254-1.111.686-1.412 1.176s-.386 1.276-.408 1.792c-.005.11-.187.153-.24.057c-.254-.45-.686-1.11-1.176-1.411s-1.276-.386-1.792-.408c-.11-.005-.153-.187-.057-.24c.45-.254 1.11-.686 1.411-1.177c.301-.49.386-1.276.408-1.791m8.215-1c-.008-.11-.2-.156-.257-.062c-.172.283-.421.623-.697.793s-.693.236-1.023.262c-.11.008-.155.2-.062.257c.283.172.624.42.793.697s.237.693.262 1.023c.009.11.2.155.258.061c.172-.282.42-.623.697-.792s.692-.237 1.022-.262c.11-.009.156-.2.062-.258c-.283-.172-.624-.42-.793-.697s-.236-.692-.262-1.022M14.704 4.002l-.242-.306c-.937-1.183-1.405-1.775-1.95-1.688c-.545.088-.806.796-1.327 2.213l-.134.366c-.149.403-.223.604-.364.752c-.143.148-.336.225-.724.38l-.353.141l-.248.1c-1.2.48-1.804.753-1.881 1.283c-.082.565.49 1.049 1.634 2.016l.296.25c.325.275.488.413.58.6c.094.187.107.403.134.835l.024.393c.093 1.52.14 2.28.634 2.542s1.108-.147 2.336-.966l.318-.212c.35-.233.524-.35.723-.381c.2-.032.402.024.806.136l.368.102c1.422.394 2.133.591 2.52.188c.388-.403.196-1.14-.19-2.613l-.099-.381c-.11-.419-.164-.628-.134-.835s.142-.389.365-.752l.203-.33c.786-1.276 1.179-1.914.924-2.426c-.254-.51-.987-.557-2.454-.648l-.379-.024c-.417-.026-.625-.039-.806-.135c-.18-.096-.314-.264-.58-.6m-5.869 9.324C6.698 14.37 4.919 16.024 4.248 18c-.752-4.707.292-7.747 1.965-9.637c.144.295.332.539.5.73c.35.396.852.82 1.362 1.251l.367.31l.17.145c.005.064.01.14.015.237l.03.485c.04.655.08 1.294.178 1.805" ></path></svg></div>
    <form>
      <h2 id="feed-question">短视频模拟</h2>
      <div class="model-divider">新模型 · 离线 AUC</div>
      <div class="model-scores">
        <span>观看预测 ${watchModel.version}<strong>${watchModel.auc}</strong>本条看超过 3 秒</span>
        <span>持续曝光预测<strong>0.6800</strong>后续至少还有 5 条</span>
      </div>
      <p>v4.3 双模型 · 影子验证。只显示行为信号，不会自动打断播放。收尾由你决定。</p>
      <div class="model-divider">本次观看</div>
    </form>`;
  const form=dialog.querySelector('form');
  function picker(name,title,entries){
    const menu=document.createElement('details');
    menu.name='feed-settings';
    menu.innerHTML=`<summary><span></span><b></b><svg viewBox="0 0 512 512" aria-hidden="true"><path d="M233.4 406.6c12.5 12.5 32.8 12.5 45.3 0l192-192c12.5-12.5 12.5-32.8 0-45.3s-32.8-12.5-45.3 0L256 338.7 86.6 169.4c-12.5-12.5-32.8-12.5-45.3 0s-12.5 32.8 0 45.3l192 192z"/></svg></summary><div class="feed-options"></div>`;
    const summary=menu.querySelector('summary');
    summary.querySelector('span').textContent=title;
    const selected=summary.querySelector('b');
    const options=menu.lastElementChild;
    selected.textContent=entries[0][1];
    entries.forEach(([value,text],i)=>{
      const input=document.createElement('input'), label=document.createElement('label');
      input.type='radio';input.name=name;input.value=value;input.id='feed-'+name+'-'+value;
      input.checked=i===0;
      label.htmlFor=input.id;label.textContent=text;label.tabIndex=-1;
      input.onchange=()=>{
        selected.textContent=text;
        menu.open=false;
        summary.focus({preventScroll:true});
      };
      options.append(input,label);
    });
    let hovering=false;
    menu.onpointerenter=e=>{
      hovering=e.pointerType==='mouse' && !menu.open;
      if(hovering)menu.open=true;
    };
    summary.onclick=e=>{
      if(hovering && menu.open && e.detail){e.preventDefault();hovering=false}
    };
    menu.onpointerleave=e=>{if(e.pointerType==='mouse')menu.open=false};
    menu.onfocusout=e=>{if(e.relatedTarget && !menu.contains(e.relatedTarget))menu.open=false};
    menu.onkeydown=e=>{
      if(e.key==='Escape' && menu.open){
        e.preventDefault();menu.open=false;summary.focus();return;
      }
      if(e.target!==summary && ['Enter',' '].includes(e.key)){
        e.preventDefault();e.target.click();return;
      }
      if(!['ArrowDown','ArrowUp'].includes(e.key))return;
      e.preventDefault();menu.open=true;
      const items=[...options.querySelectorAll('input:not(:checked)+label')];
      const step=e.key==='ArrowDown'?1:-1;
      const index=items.indexOf(document.activeElement);
      items.at(index<0?(step===1?0:-1):(index+step)%items.length)?.focus();
    };
    form.append(menu);
  }
  const categories=Object.keys(categoryNames).filter(key=>clips.some(c=>c.category===key));
  picker('interest','先看哪类',[['any','随便看看'],...categories.map(key=>[key,categoryNames[key]])]);
  picker('minutes','观看限额',[['0','不设限额'],['5','5 分钟'],['10','10 分钟'],['15','15 分钟']]);
  form.insertAdjacentHTML('beforeend','<label class="feed-choice">沉浸模式<input type="checkbox" role="switch" name="immersive" autocomplete="off"></label>');
  const submit=document.createElement('button');
  form.append(submit);
  form.insertAdjacentHTML('beforeend','<a href="/">先不看，返回首页</a>');
  submit.textContent='开始观看';
  form.onsubmit=e=>{
    e.preventDefault();
    if(submit.disabled)return;
    const interest=form.elements.interest.value;
    const options={immersive:form.elements.immersive.checked};
    dialog.close();dialog.remove();
    init(clips,true,true,interest,Number(form.elements.minutes.value),options);
  };
  dialog.oncancel=e=>{e.preventDefault();location.assign('/')};
  document.body.append(dialog);
  dialog.showModal();
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches){
    const scores=[...dialog.querySelectorAll('.model-scores strong')];
    const values=scores.map(el=>Number(el.textContent));
    const start=performance.now();
    requestAnimationFrame(function animate(now){
      const t=Math.max(0,Math.min(1,(now-start)/950));
      scores.forEach((el,i)=>el.textContent=(values[i]*(1-(1-t)**3)).toFixed(4));
      if(t<1 && dialog.open)requestAnimationFrame(animate);
    });
  }
}

function init(catalog, originals = false, model = false, interest='any', minutes=0, options={}) {
  const limit=minutes?minutes*60000:Infinity;
  let previousMs=0, capped=false;
  const layout = get('layout');
  const media = get('media');
  const stage = get('stage');
  const play = get('play');
  const start = get('start');
  const mute = get('mute');
  const immersive = get('immersive');
  const like = get('like');
  get('subscribe')?.remove();
  const prev = get('prev');
  const next = get('next');
  const error = get('error');
  const buffer = get('buffer');
  /* From Uiverse.io by deax_9186 - https://uiverse.io/deax_9186/wise-moose-80
     MIT License, Copyright (c) deax_9186 (Deax) */
  const loader=document.createElement('span');
  loader.className='feed-bounce';
  loader.setAttribute('aria-hidden','true');
  loader.innerHTML='<i></i><i></i><i></i><b></b><b></b><b></b>';
  buffer.append(loader);
  const dialog = get('break');
  const reminder = get('break-toggle');
  const engine = get('engine');
  const flow = get('flow');
  const trace = get('trace');
  const endpoint = originals ? researchRecommendPath : recommendPath;
  function beginSession(){
    if(!catalog[0].r2Key)return newSession(catalog);
    const pool=catalog.filter(c=>interest==='any'||c.category===interest).sort((a,b)=>a.size-b.size).slice(0,20);
    const fresh=newSession(pool);
    fresh.catalog=catalog;
    return fresh;
  }
  let session = beginSession();
  let video;
  let muted = false;
  let gain = .5;
  try {
    const saved=JSON.parse(localStorage.getItem('deattention:audio'));
    if(saved && Number.isFinite(saved.gain) && saved.gain>0 && saved.gain<=1){
      gain=saved.gain;
      muted=saved.muted===true;
    }
  } catch {}
  function saveAudio(){
    try{localStorage.setItem('deattention:audio',JSON.stringify({gain,muted}))}catch{}
  }
  /* From Uiverse.io by bbaginuk - https://uiverse.io/bbaginuk/quiet-lionfish-18
  MIT License, Copyright (c) bbaginuk */
  start.innerHTML=`<svg aria-hidden="true" viewBox="0 0 384 512"><path d="M73 39c-14.8-9.1-33.4-9.4-48.5-.9S0 62.6 0 80V432c0 17.4 9.4 33.4 24.5 41.9s33.7 8.1 48.5-.9L361 297c14.3-8.7 23-24.2 23-41s-8.7-32.2-23-41L73 39z"/></svg>
    <svg aria-hidden="true" viewBox="0 0 320 512"><path d="M48 64C21.5 64 0 85.5 0 112V400c0 26.5 21.5 48 48 48H80c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H48zm192 0c-26.5 0-48 21.5-48 48V400c0 26.5 21.5 48 48 48h32c26.5 0 48-21.5 48-48V112c0-26.5-21.5-48-48-48H240z"/></svg>`;
  // From Uiverse.io by Galahhad - https://uiverse.io/Galahhad/happy-dodo-17
  const style=new CSSStyleSheet();
  style.replaceSync(`
    #feed-start{border:none;background:none;box-shadow:none;backdrop-filter:none;display:grid;place-items:center;z-index:3;touch-action:pan-x pinch-zoom}
    #feed-start[hidden]{display:none}
    #feed-start svg{width:40px;height:45px;fill:white;stroke:none;filter:drop-shadow(0 2px 7px #0009);animation:feed-symbol .3s}
    #feed-start[aria-pressed=true] svg:first-child,#feed-start[aria-pressed=false] svg:last-child{display:none}
    #feed-start[aria-pressed=true]:not(:focus-visible){animation:feed-fade .25s .4s forwards;pointer-events:none}
    @keyframes feed-symbol{0%{transform:scale(0);opacity:0}50%{transform:scale(1.1)}}
    @keyframes feed-fade{to{opacity:0}}
    .feed-history{margin:12px 0;color:var(--text)}
    .feed-history>div{max-height:180px;overflow:auto}
    .feed-history button{display:block;width:100%;background:none;color:inherit;text-align:left;border:0;padding:9px;cursor:pointer}
    .feed-history button:disabled{color:var(--lime)}
    .feed-page .feed-shell{max-width:none;width:100%;padding:0}
    .feed-shell:has(.feed-layout:not([hidden])) .feed-heading{position:absolute;clip-path:inset(100%);width:1px;height:1px;overflow:hidden}
    .feed-layout{gap:0}
    .feed-layout>aside.feed-monitor-glass{padding:2px;overflow:hidden;align-self:start}
    .feed-monitor-glass>.feed-monitor{box-sizing:border-box;padding:12px;max-height:calc(100dvh - var(--feed-header,63px) - 4px);overflow:auto;scrollbar-width:thin}
    .feed-monitor-glass::before{z-index:1;animation-timing-function:linear}
    .feed-stage .feed-media{overflow:visible;pointer-events:none;height:calc(100% - 48px - max(4px,env(safe-area-inset-bottom)))}
    .feed-media .feed-neighbor,.feed-pane{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none}
    .feed-layout[data-immersive] .feed-media{container:player / size}
    @container player (min-aspect-ratio: 1/2) and (max-aspect-ratio: 5/8){
      .feed-media [data-vertical]{object-fit:cover}
    }
    .feed-pane{background:#10111380;overflow:hidden}
    .feed-stage[data-sliding] .feed-buffer,.feed-stage:has(.feed-pane) .feed-buffer{display:none}
    /* From Uiverse.io by deax_9186 - https://uiverse.io/deax_9186/wise-moose-80
       MIT License, Copyright (c) deax_9186 (Deax) */
    .feed-bounce{position:absolute;inset:0;margin:auto;width:90px;height:34px;isolation:isolate;pointer-events:none}
    .feed-bounce>*{position:absolute;left:15%;width:10px;border-radius:50%;animation:feed-bounce-dot .5s ease infinite alternate both}
    .feed-bounce>i{box-sizing:border-box;height:10px;top:0;border:2px solid #101113;background:white}
    .feed-bounce>b{height:2px;top:30px;z-index:-1;background:#0008;filter:blur(.5px);animation-name:feed-bounce-shadow}
    .feed-bounce>:nth-child(3n+2){left:45%;animation-delay:.1s}
    .feed-bounce>:nth-child(3n){left:auto;right:15%;animation-delay:.3s}
    @keyframes feed-bounce-dot{
      0%{transform:translateY(25px) scale(2.7,.35);background:#808080;border-radius:50px 50px 25px 25px}
      40%{transform:translateY(10px);background:#2c2c2c;border-radius:50%}
      100%{transform:translateY(0);background:white}
    }
    @keyframes feed-bounce-shadow{
      0%{transform:scaleX(1.5)}
      40%{transform:scaleX(1);opacity:.7}
      100%{transform:scaleX(.2);opacity:.4}
    }
    .feed-stage{user-select:none;cursor:grab}
    .feed-stage:active{cursor:grabbing}
    .feed-layout .feed-player,.feed-layout[data-immersive] .feed-player{width:100%;margin:0}
    .feed-player .feed-stage{aspect-ratio:auto;height:max(310px,calc(100dvh - var(--feed-header,63px)));border-radius:0}
    .feed-page:has(.feed-layout[data-immersive]) :is(.site-footer,.study-bear,.masthead),
    .feed-layout[data-immersive] .feed-monitor-glass,
    .feed-layout[data-immersive] :is(.feed-meta,#feed-provenance){display:none}
    .feed-shell:has(.feed-layout[data-immersive]){padding:0}
    .feed-shell .feed-layout[data-immersive]{position:fixed;inset:0;z-index:100;display:block;background:#080909}
    .feed-layout[data-immersive] .feed-stage{height:100dvh;border-radius:0}
    .feed-layout:not([data-immersive]) #feed-show-flow{display:none}
    .feed-layout[data-immersive][data-flow] .feed-monitor-glass{
      display:block;position:absolute;inset:8px 8px auto auto;width:min(370px,calc(100% - 16px));
      z-index:6;background:#121617f7;border-radius:8px
    }
    .feed-layout[data-immersive][data-flow] .feed-monitor{max-height:calc(100dvh - 80px - env(safe-area-inset-bottom));overscroll-behavior:contain}
    .feed-layout[data-immersive][data-flow] .feed-social{visibility:hidden}
    .feed-monitor #gbdt-prediction{display:block;color:#9ee4da;font-size:12px;line-height:1.55}
    .feed-monitor #session-load{border-top:1px solid #ffffff24;margin-top:12px;padding-top:12px}
    .feed-monitor #feed-trace summary{padding:4px 0;min-height:0;font:500 12px/1.5 system-ui}
    .feed-layout :is(.feed-transport,.feed-seek,.feed-social){transition:opacity .25s}
    .feed-layout .feed-transport:not(:hover,:focus-within){opacity:.76}
    .feed-layout .feed-seek:not(:hover,:active,:focus-visible){opacity:.52;--rail:2px;--knob:7px}
    .feed-layout[data-immersive][data-quiet]:not([data-clean]) :is(.feed-transport,.feed-social):not(:hover,:has(:focus-visible)){opacity:.48}
    .feed-layout[data-immersive][data-quiet] .feed-seek:not(:hover,:active,:focus-visible){opacity:.28}
    .feed-layout[data-clean] :is(#feed-category,.feed-outgoing-tag,.feed-meta,#feed-provenance,.feed-like){visibility:hidden}
    .feed-layout[data-clean][data-quiet] :is(.feed-transport,.feed-exit,.feed-social):not(:focus-within):not(:hover){opacity:0;pointer-events:none}
    .feed-exit{display:none}
    [data-immersive] .feed-exit{display:grid;position:absolute;z-index:4;top:max(16px,env(safe-area-inset-top));left:max(16px,env(safe-area-inset-left));border-radius:50%;background:#10111470;color:white;border:1px solid #ffffff26;backdrop-filter:blur(12px)}
    [data-recording] .feed-exit{left:auto;right:16px}
    .feed-stage .feed-backdrop{position:absolute;inset:-8%;width:116%;height:116%;object-fit:cover;filter:blur(28px) brightness(.48);pointer-events:none}
    .feed-player .feed-meta,.feed-player .feed-transport{position:absolute;inset:auto 0 0;transform:none;width:100%;margin:0;z-index:2;color:white}
    .feed-player .feed-meta{inset:0 0 auto;padding:16px 18px 36px;background:linear-gradient(#070809b3,transparent);pointer-events:none}
    .feed-player .feed-social{left:auto;z-index:3}
    .feed-stage .feed-buffer{position:absolute;inset:0;margin:auto;width:90px;height:34px;padding:0;background:none;color:transparent;font-size:0;animation:feed-show-wait .15s .25s both;z-index:2}
    @keyframes feed-show-wait{from{opacity:0}to{opacity:1}}
    .feed-player .feed-provenance{position:absolute;top:38px;left:18px;margin:0;color:white;text-shadow:0 1px 4px black;pointer-events:none}
    @media(max-width:720px){.feed-monitor-glass>.feed-monitor{max-height:none}}
    @media(max-width:300px){.feed-player .feed-transport{padding-inline:4px}}
    .feed-social .feed-social-icon{background:none;border:none;box-shadow:none;backdrop-filter:none;filter:drop-shadow(0 1px 3px #0009)}
    .feed-social .feed-social-icon svg{height:24px;width:24px}
    .feed-player .feed-social{display:grid;justify-items:center}
    .feed-player .feed-social-icon{position:relative;margin:0;padding:0}
    .feed-player .feed-social-icon svg{position:absolute;inset:0;margin:auto;pointer-events:none}
    #feed-stage{container:video-stage / inline-size}
    .feed-player :is(#feed-category,.feed-outgoing-tag){position:absolute;inset:auto auto 21px max(20px,env(safe-area-inset-left));z-index:2;max-width:min(560px,calc(100% - 108px));color:white;font:600 17px/1.4 system-ui;text-shadow:0 1px 4px #000,0 1px 12px #0008;pointer-events:none;overflow-wrap:anywhere}
    .feed-player :is(#feed-category,.feed-outgoing-tag) strong{display:block;font-weight:700}
    .feed-player :is(#feed-category,.feed-outgoing-tag) small{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin-top:6px;font:500 14px/1.45 system-ui}
    .feed-player :is(#feed-category,.feed-outgoing-tag) span{display:block;margin-top:5px;font:600 15px/1.4 system-ui;color:#ffffffbd}
    .feed-player .feed-social{bottom:calc(88px + env(safe-area-inset-bottom));gap:17px;grid-template-columns:64px;right:max(12px,env(safe-area-inset-right))}
    #feed-stage .feed-social .feed-checkin{display:grid;place-items:center;gap:5px;position:static;background:none;border:0;padding:0;width:64px;min-height:52px;color:white;font:600 12px/18px system-ui;cursor:pointer;filter:drop-shadow(0 1px 3px #0009);text-shadow:0 1px 4px #000}
    #feed-stage .feed-social .feed-checkin[data-alert]{color:#c2ddcf}
    #feed-stage .feed-social .feed-checkin:hover{color:white}
    .feed-checkin svg{width:29px;height:29px;overflow:visible}
    @media(prefers-reduced-motion:no-preference){
      .feed-checkin svg path:not(:nth-child(3)){animation:feed-steam 2.4s ease-out infinite}
      .feed-checkin svg path:nth-child(2){animation-delay:-.8s}
      .feed-checkin svg path:last-child{animation-delay:-1.6s}
      @keyframes feed-steam{
        0%{transform:translateY(1px);opacity:0}
        35%{transform:translate(-1px,-2px);opacity:1}
        100%{transform:translate(1px,-9px);opacity:0}
      }
    }
    .feed-player .feed-transport{container-type:inline-size;box-sizing:border-box;display:flex;align-items:center;padding:4px max(14px,env(safe-area-inset-right)) max(4px,env(safe-area-inset-bottom)) max(18px,env(safe-area-inset-left));background:#08090be8;z-index:4}
    .feed-stage::after{content:"";position:absolute;inset:auto 0 0;height:min(240px,40%);background:linear-gradient(transparent,#000a);z-index:1;pointer-events:none}
    .feed-layout[data-clean] .feed-stage::after{display:none}
    .feed-transport .feed-buttons{width:100%;display:flex;align-items:center;gap:6px}
    .feed-transport .feed-buttons .feed-icon{color:#fff;border:0;background:none;border-radius:50%;width:42px;height:44px}
    .feed-transport .feed-icon:hover{background:#ffffff14}
    .feed-transport .feed-icon svg{width:21px;height:21px}
    .feed-transport .feed-icon[aria-pressed=true]{color:var(--lime)}
    .feed-clock{white-space:nowrap;font:600 14px/1.2 system-ui;font-variant-numeric:tabular-nums;margin-right:auto;text-shadow:0 1px 3px #000}
    .feed-clock span{color:#c5c6c9;font-weight:500}
    .feed-media .feed-seek{appearance:none;position:absolute;z-index:4;bottom:-4px;left:0;width:100%;height:22px;margin:0;cursor:pointer;touch-action:none;pointer-events:auto;background:transparent;--rail:3px;--knob:9px;--track:linear-gradient(to right,#fff var(--progress,0%),#ffffff52 var(--progress,0%))}
    .feed-layout[data-clean][data-quiet] .feed-seek:not(:focus-visible){visibility:hidden}
    #feed-stage[data-sliding] .feed-seek,.feed-media .feed-seek[aria-hidden]{pointer-events:none}
    .feed-seek:is(:hover,:focus-visible,:active){--rail:5px;--knob:13px}
    .feed-seek::-webkit-slider-runnable-track{height:var(--rail);background:var(--track)}
    .feed-seek::-webkit-slider-thumb{appearance:none;height:var(--knob);width:var(--knob);margin-top:calc((var(--rail) - var(--knob)) / 2);background:white;border-radius:50%;box-shadow:0 0 4px #0005}
    .feed-seek::-moz-range-track{height:var(--rail);background:var(--track)}
    .feed-seek::-moz-range-thumb{background:white;border-radius:50%;border:0;height:var(--knob);width:var(--knob)}
    @container video-stage (max-width:520px){
      .feed-player :is(#feed-category,.feed-outgoing-tag){left:14px;max-width:calc(100% - 86px);font-size:15px}
      .feed-player .feed-social{right:max(2px,env(safe-area-inset-right))}
    }
    @container (max-width:440px){
      .feed-transport .feed-volume input{display:none}
      .feed-transport .feed-buttons{gap:0}
      .feed-transport .feed-buttons .feed-icon{width:38px}
      .feed-transport .feed-clock{font-size:12px}
    }
    @container (max-width:305px){
      .feed-transport .feed-volume small{display:none}
      .feed-transport .feed-buttons .feed-icon{width:34px}
    }
    #feed-break{width:min(390px,92vw);box-sizing:border-box;border:1px solid #535953;border-radius:8px;background:#161a19;color:#fafbf7;padding:26px}
    #feed-break::backdrop{background:#060807dc;backdrop-filter:blur(10px)}
    #feed-break h2{font:700 23px/1.4 system-ui;margin:0}
    #feed-break p{font:15px/1.7 system-ui;color:#d4dbd7;white-space:pre-line;margin:16px 0 22px}
    #feed-break .feed-buttons{display:grid;grid-template-columns:1fr;gap:10px}
    #feed-break button{width:100%;min-height:46px;font:600 15px system-ui;border:1px solid #505b56;border-radius:6px;background:transparent;color:white;cursor:pointer}
    #feed-break #feed-leave{background:#e5ff68;color:#151814;border:0}
    .feed-volume{display:inline-flex;align-items:center;height:40px;cursor:pointer}
    .feed-volume input{appearance:none;width:76px;height:6px;background:#525252;overflow:hidden;border-radius:999px;transition:height .1s;cursor:pointer;margin:0 4px}
    .feed-volume:hover input,.feed-volume input:focus-visible{height:12px}
    .feed-volume input::-webkit-slider-thumb{appearance:none;width:0;height:0;box-shadow:-200px 0 0 200px white}
    .feed-volume input::-moz-range-progress{background:white;height:100%}
    .feed-volume input::-moz-range-thumb{border:none;width:0;height:0}
    .feed-volume small{font-size:11px;white-space:nowrap}
    #feed-mute{border:0;background:none}
    #feed-mute svg{width:23px;height:23px}
    #feed-trace summary{cursor:pointer;color:#dfff92}
    .feed-policy{display:grid;gap:6px;margin:10px 0;color:#d6e2df;font-size:13px;line-height:1.55}
    #gbdt-prediction{white-space:pre-line;font-variant-numeric:tabular-nums}
    .shadow-states{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;margin:10px 0;padding:0;list-style:none}
    .shadow-states li{border:1px solid #ffffff24;color:#acb7b4;padding:7px 10px;border-radius:5px;font-size:13px}
    .shadow-states li[aria-current]{border-color:var(--lime);color:var(--lime);background:#d5ff7010}
    #session-load .shadow-mode{color:#9ee4da;font:600 12px/1.6 system-ui}
    #session-load .shadow-controls{display:flex;gap:8px;flex-wrap:wrap}
    #session-load .shadow-controls button{background:transparent;color:inherit;border:1px solid #ffffff40;border-radius:5px;cursor:pointer;padding:7px 10px}
    #feed-break .feed-finish-queue{width:100%;margin:12px 0 0}
    #feed-break .feed-finish-queue[hidden]{display:none}
    .feed-policy strong{color:var(--lime)}
    #session-load .feed-export{display:block;margin:10px 0 0;padding:6px 0;color:var(--lime);background:none;border:0;cursor:pointer;font-size:13px}
    #session-load .feed-export:hover{text-decoration:underline}
    #feed-trace span{display:block;color:#d4dcda;font-variant-numeric:tabular-nums}
    .feed-transport .feed-volume{flex:none;cursor:default}
    @container (max-width:440px){.feed-transport .feed-volume small{display:none}}
    @media(prefers-reduced-motion:reduce){
      .feed-bounce>*{animation:none}
      .feed-bounce>i{top:12px}
      .feed-bounce>b{display:none}
    }
  `);
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,style];
  const backdrop = document.createElement('canvas');
  backdrop.className = 'feed-backdrop';
  backdrop.setAttribute('aria-hidden','true');
  get('stage').prepend(backdrop);
  const audible=new Set([53, 77, 83, 44, 70, 3, 4, 51, 40, 39, 5, 1, 64, 50, 29, 28, 54, 101, 2, 65, 55, 52, 98]);
  const volume=document.createElement('label');
  volume.className='feed-volume';
  volume.innerHTML='<input aria-label="音量" type="range" min="0" max="100" value="0"><small hidden>原片无声</small>';
  mute.after(volume);
  const slider=volume.firstChild;
  function applyVolume(){
    try{video.volume=gain}catch{}
    video.muted=muted;
    slider.value=video.muted?0:Math.round(gain*100);
    slider.title='音量 '+slider.value+'%';
  }
  slider.oninput=()=>{
    muted=Number(slider.value)===0;
    if(!muted)gain=Number(slider.value)/100;
    saveAudio();
    applyVolume();update();
  };
  slider.onkeydown=e=>e.stopPropagation();
  let rankKey;

  let wanted = false;
  let playAttempt=0;
  let manualResume=false;
  let playingSince = null;
  let interval;
  let timeout;
  let finished = false;
  let breakAt = Infinity;
  let request;
  let lastInput;
  let lastDecision;
  let replayed = false;
  let failedRecommendation = false;
  let exposure;
  let exposureHistory = [];

  const current = () => session.path[session.cursor];
  const idLabel = ({ id }) => String(id).padStart(2, '0');
  const categoryLabel = ({ category }) => (Object.hasOwn(categoryNames, category) && categoryNames[category]) || category || '未标注类目';
  const r2 = Boolean(catalog[0].r2Key);
  let route='video';
  const seek=document.createElement('input');
  seek.type='range';seek.min=0;seek.max=1000;seek.value=0;
  seek.className='feed-seek';seek.setAttribute('aria-label','播放进度');
  const controls=mute.parentElement;
  const clock=document.createElement('div');
  clock.className='feed-clock';
  clock.innerHTML='<time></time><span> / <time></time></span>';
  controls.prepend(clock);
  function formatTime(seconds){
    if(!Number.isFinite(seconds))return '--:--';
    const pad=n=>String(Math.floor(n)).padStart(2,'0');
    return (seconds>=3600?pad(seconds/3600)+':':'')+pad(seconds/60%60)+':'+pad(seconds%60);
  }
  function timeline(clip){
    const time=formatTime(clip.currentTime), duration=formatTime(Number.isFinite(clip.duration)?clip.duration:current().duration);
    const progress=clip.duration>0 && Number.isFinite(clip.duration)?clip.currentTime/clip.duration:0;
    seek.value=Math.round(1000*progress);
    seek.style.setProperty('--progress',progress*100+'%');
    if(clock.firstChild.textContent!==time || clock.lastChild.lastChild.textContent!==duration)
      seek.setAttribute('aria-valuetext',time+' / '+duration);
    if(clock.firstChild.textContent!==time)clock.firstChild.textContent=time;
    if(clock.lastChild.lastChild.textContent!==duration)clock.lastChild.lastChild.textContent=duration;
  }
  seek.oninput=()=>{
    if(Number.isFinite(video.duration)){
      video.currentTime=video.duration*Number(seek.value)/1000;
      timeline(video);
    }
  };
  /* Lucide icons v0.468.0
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
  */
  const clean=document.createElement('button');
  clean.type='button';
  clean.className='feed-icon';
  clean.title=clean.ariaLabel='清屏';
  clean.setAttribute('aria-pressed','false');
  clean.innerHTML='<svg aria-hidden="true" class="lucide lucide-eye-off" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" > <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" /> <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /> <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" /> <path d="m2 2 20 20" /> </svg>';
  clean.onclick=()=>{
    const active=layout.toggleAttribute('data-clean');
    clean.setAttribute('aria-pressed',String(active));
    clean.title=clean.ariaLabel=active?'恢复画面信息':'清屏';
    clean.innerHTML=active?'<svg aria-hidden="true" class="lucide lucide-eye" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" > <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /> <circle cx="12" cy="12" r="3" /> </svg>':'<svg aria-hidden="true" class="lucide lucide-eye-off" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" > <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" /> <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /> <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" /> <path d="m2 2 20 20" /> </svg>';
  };
  const exit=document.createElement('button');
  exit.type='button';
  exit.className='feed-exit feed-icon';
  exit.title=exit.ariaLabel='退出沉浸模式';
  exit.innerHTML='<svg aria-hidden="true" class="lucide lucide-x" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" > <path d="M18 6 6 18" /> <path d="m6 6 12 12" /> </svg>';
  exit.onclick=()=>setImmersive(false);
  stage.append(exit);
  const monitor=get('monitor');
  const flowToggle=document.createElement('button');
  flowToggle.id='feed-show-flow';
  flowToggle.type='button';
  flowToggle.className='feed-icon';
  flowToggle.setAttribute('aria-controls',monitor.id);
  flowToggle.append(monitor.querySelector('.feed-monitor-title svg').cloneNode(true));
  function showFlow(open){
    layout.toggleAttribute('data-flow',open);
    flowToggle.setAttribute('aria-expanded',String(open));
    flowToggle.title=flowToggle.ariaLabel=open?'关闭推荐流程图':'查看推荐流程图';
    if(open){
      monitor.open=true;
      monitor.scrollTop=0;
    }
  }
  flowToggle.onclick=()=>showFlow(!layout.hasAttribute('data-flow'));
  monitor.addEventListener('toggle',()=>{
    if(!monitor.open && layout.hasAttribute('data-flow'))showFlow(false);
  });
  showFlow(false);
  controls.insertBefore(flowToggle,immersive);
  controls.insertBefore(clean,immersive);
  play.remove();
  const arrows=prev.parentElement;
  prev.remove();
  next.remove();
  if(!arrows.childElementCount)arrows.remove();
  const socialKey = `deattention:video-reactions:${r2?'r2-20261224':originals ? (vpsPool ? 'vps' : 'originals') : 'demo'}`;
  const readReactions = key => {
    try {
      const saved = JSON.parse(localStorage.getItem(socialKey))?.[key];
      return new Set(Array.isArray(saved) ? saved.filter(value => typeof value === 'string').slice(0, 1000) : []);
    } catch { return new Set(); }
  };
  const reactions = { likes: readReactions('likes'), saved: readReactions('saved') };
  function setReaction(key, value, active) {
    if (active) reactions[key].add(value);
    else reactions[key].delete(value);
    try {
      localStorage.setItem(socialKey, JSON.stringify(Object.fromEntries(
        Object.entries(reactions).map(([name, values]) => [name, [...values]]),
      )));
    } catch { /* Reactions still work in memory. */ }
    showReactions();
    logEvent((active?'':'取消')+'点赞',{watchMs:Math.round(exposure.watchMs)});
    exposure.feedback={like:like.checked};
    renderFeedback();
    updateCheckin();
  }
  function showReactions() {
    const { id } = current();
    like.checked = reactions.likes.has(String(id));
  }
  if (originals) get('provenance').textContent = model ? '授权视频 · 原始帧率' :
    vpsPool ? 'VPS 研究原片 · 保留原始帧率' : '清华 ShortVideo · 研究原片 · 仅本机预览';
  if (model) get('privacy').textContent = '选片和预测会发送样本编号、观看时长、间隔、类别统计、偏好与点赞等信息。点赞保存在本机。未开启研究日志或问卷。';
  const reasons = {
    order: '未触发换类，按样本编号选择。',
    quick: '若此时划走，连续快划满两条，优先换类。',
    category: '连续两条属于同类，优先换类。',
    fallback: originals ? '候选类目未标注，按编号选择。' : '没有其他类别的候选，按编号选择。',
    history: '返回已浏览的路径，不重新推荐。',
    end: '全部样本已展示，可回看或重置。',
    finished: '本次会话已结束。',
  };

  function update() {
    const decision = finished ? { rule: 'finished', remaining: 0 } : nextDecision(session);
    const seconds = Math.floor(session.elapsed / 1000);
    get('sample').textContent = `SAMPLE ${idLabel(current())}`;
    get('elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    get('watched').textContent = session.watched.size;
    get('switches').textContent=session.switches;
    get('skips').textContent = session.quickSkips;
    get('output').textContent = decision.clip
      ? `${decision.rule === 'history' ? '可回看' : '下一条预判'}：${idLabel(decision.clip)} / ${categoryLabel(decision.clip)}`
      : finished ? '观看已结束' : '没有更多样本';
    get('reason').textContent = reasons[decision.rule];
    updateFlow(decision);
    prev.disabled = Boolean(request) || finished || session.cursor === 0;
    next.disabled = Boolean(request) || !decision.clip;
    play.disabled = Boolean(request) || !error.hidden;
    const label = finished ? '开始新会话' : wanted ? '暂停视频' : video?.ended ? '重播视频' : '播放视频';
    play.title = play.ariaLabel = label;
    play.querySelector('path:first-child').toggleAttribute('hidden', wanted);
    play.querySelector('path:last-child').toggleAttribute('hidden', !wanted);
    start.title = start.ariaLabel = label;
    start.hidden = Boolean(request) || !error.hidden || (wanted && !manualResume);
    start.setAttribute('aria-pressed',String(wanted));
    const silentNow=video?.muted??muted;
    const muteLabel = mute.disabled?'原片无声':silentNow ? '取消静音' : '静音';
    mute.title = mute.ariaLabel = muteLabel;
    mute.querySelector('path:nth-child(2)').toggleAttribute('hidden', !silentNow);
    mute.querySelector('path:last-child').toggleAttribute('hidden', silentNow);
  }

  function updateFlow(decision) {
    const phase = finished ? 'finished' : request ? 'pending' : failedRecommendation ? 'error' :
      lastDecision?.source ?? (replayed ? 'history' : 'idle');
    if (flow.dataset.phase !== phase) flow.dataset.phase = phase;
    const result = phase === 'server' || phase === 'fallback' ? lastDecision : null;
    const scored = result?.engine === sessionEngine;
    const chosen = result?.clip ?? (phase === 'history' ? current() : null);
    const id = chosen ? idLabel(chosen) : '';
    const [badge, state, outcome] = {
      idle: ['待推荐', '等待首次推荐', '等待切换'],
      pending: ['筛选中', '已发送推荐请求 · 等待后端', '等待后端'],
      server: [result?.preloaded ? '服务端预选' : scored ? '实时排序' : '服务端规则', `${result?.preloaded ? '沿用预载时的排序' : scored ? '按本次观看行为排序' : '按规则选片'} · 样本 ${id}`, `样本 ${id}`],
      fallback: ['本地选片', `${result?.reason} · 样本 ${id}`, `样本 ${id}`],
      error: ['请求失败', 'VPS 后端未返回推荐 · 可重试下一条', '尚无结果'],
      history: ['历史回看', '沿已浏览顺序回看 · 未请求后端', `样本 ${id}`],
      finished: ['已结束', '本次会话已结束', '观看已结束'],
    }[phase];
    const write = (node, value) => { if (node.textContent !== value) node.textContent = value; };
    write(get('phase'), badge);
    write(get('monitor-state'), badge);
    write(engine, state);
    const input = ['pending', 'server', 'fallback', 'error'].includes(phase) ? lastInput : null;
    const inputClip = input?.from ?? current();
    write(get('input'), `样本 ${idLabel(inputClip)} / ${categoryLabel(inputClip)}`);
    write(get('signal'), input
      ? `${input.quick ? '本次为快划' : '本次非快划'} · 此前连续快划 ${input.streak} 次`
      : phase === 'history' ? '沿用已浏览路径' : `当前连续快划 ${session.quickSkips} 次`);
    const count = result?.remaining ?? (input ? catalog.length - input.shown.length : decision.remaining);
    write(get('candidates'), finished ? '会话已结束' : phase === 'pending' ? '正在筛选候选视频' :
      count > 0 ? `排除已展示样本 · 剩余 ${count} 条` : '当前候选已展示');

    const branch = !result ? '' : scored || ['quick', 'category'].includes(result.rule) ? 'diverse' : 'order';
    if (flow.dataset.branch !== branch) flow.dataset.branch = branch;
    write(get('rule-label'), scored ? '两阶段评分' : result ? '命中规则' : '规则分流');
    for (const [key, label] of (scored ? [['order', '基础分'], ['diverse', '综合排序']] :
      [['order', '编号优先'], ['diverse', '不同类别优先']])) {
      const node = get(`branch-${key}`);
      const active = key === branch;
      write(node, active ? `${label} · 命中` : label);
      if (active) node.setAttribute('aria-current', 'step');
      else node.removeAttribute('aria-current');
    }
    write(get('result-label'), result ? `${phase === 'server' ? '后端' : '本地'}选择 / ${categoryLabel(chosen)}` : '推荐结果');
    write(get('result-value'), outcome);
    trace.hidden = !result;
    if (scored && result.comparison) {
      if(rankKey!==result){
        rankKey=result;
        const details=document.createElement('details');
        const summary=document.createElement('summary');
        const best=result.comparison[0];
        summary.textContent='入选 #'+best.id+' · 第 '+best.before+' → 1 名';
        details.append(summary);
        for(const row of result.comparison){
          const line=document.createElement('span');
          line.textContent='#'+row.id+' · '+row.before+'→'+row.after+'  '+row.base.toFixed(3)+'→'+row.adjusted.toFixed(3);
          details.append(line);
        }
        trace.replaceChildren(details);
      }
    } else if(result) write(trace, result.rule==='quick'?'连续快速划走，优先换类。':reasons[result.rule]);

  }

  const panel=document.createElement('section');
  panel.id='session-load';
  panel.innerHTML='<div class="shadow-mode">v4.3 · 影子验证 · 不自动干预</div><ol class="shadow-states" aria-label="四种会话状态"><li>投入观看</li><li>兴趣减弱</li><li>惯性滑动候选</li><li>确认收尾</li></ol><div role="status"></div><div class="shadow-controls"></div>';
  flow.after(panel);
  const [,states,message,actions]=panel.children;
  get('diagram-title').textContent='推荐流程图';
  document.querySelector('.feed-monitor-title span').textContent='会话与选片';
  panel.firstElementChild.textContent='会话状态 · v4.3 影子验证 · 不自动干预';
  const records=[];
  const status=document.createElement('div');
  status.setAttribute('role','status');
  const download=document.createElement('button');
  download.type='button';
  download.className='feed-export';
  download.textContent='导出本次观看记录';
  panel.append(status,download);
  const budget=document.createElement('p');
  if(minutes)panel.append(budget);
  const historyPanel=document.createElement('details');
  historyPanel.className='feed-history';
  historyPanel.innerHTML='<summary>播放历史</summary><div></div>';
  panel.append(historyPanel);
  function renderHistory(){
    const list=historyPanel.lastElementChild;
    list.replaceChildren();
    for(let index=session.path.length-1;index>=0;index--){
      const sample=session.path[index];
      const button=document.createElement('button');
      button.type='button';
      button.disabled=index===session.cursor;
      button.textContent=(button.disabled?'正在播放 · ':'')+categoryLabel(sample)+' #'+idLabel(sample);
      button.onclick=()=>revisit(index);
      list.append(button);
    }
  }
  historyPanel.ontoggle=()=>{if(historyPanel.open)renderHistory()};
  function logEvent(type,details={}){
    exposure?.events.push({at:new Date().toISOString(),type,...details});
  }
  function note(text){
    status.textContent=text;
    logEvent(text);
  }
  download.onclick=()=>{
    account();
    const at=new Date().toISOString();
    const data={exportedAt:at,interest,records:records.map(({startedAt,...row})=>({...row,watchMs:Math.round(row.watchMs)}))};
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    link.download='DeAttention-'+at.replace(/[:.]/g,'-')+'.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  };
  const policy=document.createElement('div');
  policy.className='feed-policy';
  const prediction=document.createElement('span'), scoring=document.createElement('span');
  prediction.id='gbdt-prediction';
  prediction.setAttribute('aria-live','polite');
  const feedbackLine=document.createElement('span');
  feedbackLine.id='feed-feedback-policy';
  const pacing=document.createElement('strong');
  get('signal').after(prediction);
  policy.append(scoring,pacing,feedbackLine);
  message.before(policy);
  let inference, scoredRow, signal, previousQuadrant;
  let sessionStart=0;
  function renderSignal(){
    const decision=shadowDecision({...signal,confirmed:left!==null});
    const names=['Engagement','Interest Decay','Inertial Scrolling','Disengagement'];
    for(const [i,node] of [...states.children].entries()){
      if(names[i]===decision.state)node.setAttribute('aria-current','step');
      else node.removeAttribute('aria-current');
    }
    const level=decision.would_trigger;
    pacing.textContent=level===null?'暂无状态判断':level===3?'L3 · 已由你确认收尾':
      '建议 L'+level+' · '+['不打扰','继续观察','提供暂停选择'][level]+'（未执行）';
  }
  function beginPrediction(){
    inference?.abort();
    previousQuadrant=signal?.quadrant;
    signal=null;
    scoredRow=null;
    prediction.textContent=watchModel.version+' · 等待视频信息';
    scoring.textContent='';
    renderSignal();
  }
  // Only count deliberate actions in this session, not persisted likes on page load.
  function feedbackWindows(){
    const rows=records.slice(Math.max(sessionStart,records.length-30));
    return [5,15,30].map(size=>{
      const latest=new Map(rows.slice(-size).map(row=>[row.id,row]));
      const likes=[...latest.values()].filter(row=>row.feedback?.like).length;
      return {size,likes};
    });
  }
  function renderFeedback(){
    const counts=feedbackWindows().map(w=>w.likes).join(' · ');
    feedbackLine.textContent='近 5 / 15 / 30 次曝光点赞数：'+counts;
  }
  async function predictWatch(row) {
    if(row!==exposure || row===scoredRow || !r2)return;
    const prior = records.slice(sessionStart,-1);
    const start = prior.findLastIndex((item,i)=>
      records[sessionStart+i+1].startedAt-item.startedAt-item.watchMs>300000)+1;
    const segment=prior.slice(start);
    const history = segment.slice(-5).map((item,i,list)=>({
      seconds:item.watchMs/1000, duration:item.duration, category:item.category,
      gap:((list[i+1]??row).startedAt-item.startedAt)/1000
    }));
    if(history.length<5 || history.some(h=>!h.duration || !h.seconds || !h.category) || !row.category){
      prediction.textContent='有效历史 '+history.filter(h=>h.seconds && h.duration && h.category).length+' / 5 条 · 从第 6 条开始预测';
      return;
    }
    const watched=h=>h.watchMs>3000;
    const same=h=>h.category===row.category;
    const categoryHistory=prior.filter(same);
    const last=segment.at(-1);
    const tailLength=matches=>segment.length-1-segment.findLastIndex(h=>!matches(h));
    const stats={
      pos:segment.length,hits:segment.filter(watched).length,
      total:prior.length,userHits:prior.filter(watched).length,
      same:segment.filter(same).length,catN:categoryHistory.length,catHits:categoryHistory.filter(watched).length,
      elapsed:(row.startedAt-segment[0].startedAt)/1000,
      distinct:new Set(prior.slice(-15).map(h=>h.category)).size,
      run:tailLength(h=>h.category===last.category),streak:tailLength(h=>watched(h)===watched(last))
    };
    inference?.abort();
    const job=new AbortController();
    inference=job;
    // The head only needs category equality, not the names of watched categories.
    const keys=[...new Set(history.map(h=>h.category).concat(row.category))];
    const body=JSON.stringify({history:history.map(h=>({...h,category:String(keys.indexOf(h.category))})),
      stats,category:String(keys.indexOf(row.category)),duration:row.duration});
    prediction.textContent=watchModel.version+' · 正在预测本条';
    for (const target of [watchModel,backupModel]) {
      const fallback=target===backupModel;
      try {
        const response=await fetch(target.path,{
          method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body,
          signal:AbortSignal.any([job.signal,AbortSignal.timeout(3500)])
        });
        if(!response.ok)throw Error('Prediction unavailable');
        const result=await response.json();
        if(row!==exposure || job.signal.aborted)return;
        const valid=p=>Number.isFinite(p)&&p>=0&&p<=1;
        const validHead=head=>head && [head.probability,head.gbdt,head.mlp].every(valid) &&
          Math.abs(head.probability-(head.gbdt+head.mlp)/2)<1e-8;
        if(result.model!=='DeAttention '+target.version || result.imputed!==0 || result.dimensions!==44 ||
           !validHead(fallback?result:result.watch))throw Error('Invalid prediction');
        const pct=p=>(p*100).toFixed(1)+'%';
        if(fallback){
          prediction.textContent='v4.2 回退 · 本条观看超过 3 秒 '+pct(result.probability)+' · 暂无持续预测';
        }else{
          const {watch,continuation,thresholds,quadrant}=result;
          if(!validHead(continuation)||!valid(thresholds?.watch)||!valid(thresholds?.continuation)||
            quadrant!==(watch.probability>=thresholds.watch?'H':'L')+(continuation.probability>=thresholds.continuation?'H':'L'))
            throw Error('Invalid dual prediction');
          prediction.textContent='v4.3 · 本条观看超过 3 秒 '+pct(watch.probability)+
            '\n同一会话后续至少 5 条 '+pct(continuation.probability);
          scoring.textContent=(quadrant[0]==='H'?'高':'低')+'观看 × '+(quadrant[1]==='H'?'高':'低')+
            '持续 · 相对训练中位数，不代表退出意愿';
          signal={quadrant,previous:stats.pos>5?previousQuadrant:null,
            quickRun:watched(last)?0:stats.streak,position:stats.pos};
        }
        scoredRow=row;
        renderSignal();
        return;
      } catch {
        if(row!==exposure || job.signal.aborted)return;
        prediction.textContent=fallback?'预测暂不可用':'v4.3 暂不可用 · 正在回退至 v4.2';
      }
    }
  }
  let left=null, advances=0, checkpoint=false;
  const confirmTail=document.createElement('button');
  confirmTail.className='feed-action feed-finish-queue';
  confirmTail.type='button';
  confirmTail.hidden=true;
  confirmTail.textContent='确认收尾 · 含本条共 3 条';
  confirmTail.onclick=()=>{
    if(!dialog.open || !checkpoint || left!==null || capped)return;
    checkpoint=false;
    dialog.close();
    left=3;
    note('用户确认收尾');
    buttons([['取消收尾',normal],['现在结束',finish]]);
    showTail();
  };
  dialog.append(confirmTail);
  const checkin=document.createElement('button');
  checkin.type='button';
  checkin.className='feed-checkin';
  checkin.title='暂停并查看本次观看记录';
  checkin.innerHTML='<svg aria-hidden="true" class="lucide lucide-coffee" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" > <path d="M10 2v2" /> <path d="M14 2v2" /> <path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" /> <path d="M6 2v2" /> </svg><span>休息</span>';
  const rail=like.closest('.feed-social');
  rail.append(checkin);
  stage.append(rail);
  function watchedTime(){
    const seconds=Math.floor((previousMs+session.elapsed)/1000);
    return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
  }
  function updateCheckin(){
    checkin.toggleAttribute('data-alert',left!==null);
    const label=left!==null?'收尾 '+(4-left)+'/3':'休息';
    if(checkin.lastChild.textContent!==label)checkin.lastChild.textContent=label;
  }
  function reflect(reason){
    if(dialog.open || capped)return;
    cancelRecommendation();
    confirmTail.hidden=left!==null;
    pause();
    checkpoint=true;
    const stats='累计播放 '+watchedTime()+' · 本段向前切换 '+advances+' 次';
    note(reason+' · '+stats);
    message.textContent=reason+' · 已暂停，等待选择';
    get('break-title').textContent=reason;
    dialog.querySelector('p').textContent=stats;
    get('leave').textContent='结束观看';
    get('continue').textContent='继续观看';
    dialog.showModal();
    advances=0;
    updateCheckin();
  }
  checkin.onclick=()=>reflect('休息一下');
  updateCheckin();
  function buttons(items){
    actions.replaceChildren();
    for(const [label,fn] of items){
      const b=document.createElement('button');b.type='button';b.textContent=label;
      b.onclick=fn;actions.append(b);
    }
  }
  function normal(){
    left=null;
    if(video)video.loop=true;
    renderSignal();
    actions.replaceChildren();message.textContent='';
    updateCheckin();
  }
  function finish(){
    const reason=capped?'已达到 '+minutes+' 分钟限额':left===1?'L3 收尾完成':'主动结束';
    note(reason);
    cancelRecommendation();
    confirmTail.hidden=true;
    normal();pause();message.textContent=reason;
    get('break-title').textContent=reason;
    dialog.querySelector('p').textContent='累计播放 '+watchedTime()+' · '+(capped?'已达到自选限额。':'在这里停下，还是继续观看？');
    get('leave').textContent='结束并返回首页';
    get('continue').textContent=capped?'导出本次观看记录':'继续观看';
    if(!dialog.open)dialog.showModal();
  }
  function showTail(){
    video.loop=false;
    renderSignal();
    message.textContent='收尾 · 第 '+(4-left)+' / 3 条 · '+(left===1?'播完结束':'手动切换至下一条');
    updateCheckin();
  }
  function clearSegment(){
    normal();
    exposureHistory=[];
    signal=null;
    renderSignal();
  }
  function account() {
    if (playingSince === null) return;
    const now = performance.now();
    const watched = now - playingSince;
    recordPlayback(session, watched);
    if (exposure) exposure.watchMs += watched;
    playingSince = now;
  }

  function stopClock() {
    account();
    playingSince = null;
    clearInterval(interval);
  }

  function tick() {
    account();
    updateCheckin();
    if(minutes){
      const remaining=limit-previousMs-session.elapsed;
      budget.textContent='本次剩余 '+Math.max(0,Math.ceil(remaining/1000))+' 秒';
      if(remaining<=0){capped=true;finish();return}
    }
    if (!request && !sliding && !gesture && !dialog.open) {
      if (session.elapsed >= breakAt) {
        breakAt = Infinity;
        return reflect('已累计播放 5 分钟');
      }
    }
    update();
  }

  function clearWait() {
    clearTimeout(timeout);
    buffer.hidden = true;
  }

  function pause() {
    showControls();
    playAttempt++;
    manualResume=false;
    wanted = false;
    stopClock();
    clearWait();
    video?.pause();
    update();
  }

  function fail(message) {
    note('播放错误 · '+message);
    session.failed.add(current().id);
    const playerFocused = document.activeElement === play || document.activeElement === start;
    get('error-message').textContent = message;
    error.hidden = false;
    pause();
    if (playerFocused) get('retry').focus({ preventScroll: true });
  }

  function failover(clip) {
    if(!r2 || clip!==video || clip.retried || request)return false;
    route=route==='video'?'video-hk':'video';
    releaseWarm();
    loadClip(wanted,null,{position:clip.currentTime,exposure});
    return true;
  }
  function waitForClip(clip) {
    if (!wanted || !buffer.hidden) return;
    buffer.hidden = false;
    timeout = setTimeout(() => {
      if (video === clip && wanted && !failover(clip)) fail('视频载入超时');
    }, r2 && !clip.retried ? 6500 : 20000);
  }

  function playClip() {
    if(capped || dialog.open)return;
    if (!error.hidden || !video) return;
    const clip = video;
    const attempt=++playAttempt;
    wanted = true;
    if (document.activeElement === start) stage.focus({ preventScroll: true });
    waitForClip(clip);
    update();
    function rejected(reason) {
      if (clip !== video || !wanted || attempt!==playAttempt) return;
      if(reason.name==='NotAllowedError' && !clip.muted){
        // Browser autoplay policy is per element, not a user volume change.
        clip.muted=true;
        slider.value=0;
        slider.title='点击音量图标恢复声音';
        logEvent('浏览器限制有声播放 · 临时静音');
        update();
        clip.play().catch(rejected);
        return;
      }
      if(reason.name==='AbortError' && !clip.retriedPlay && !document.hidden){
        clip.retriedPlay=true;
        requestAnimationFrame(()=>{
          if(clip===video && wanted && attempt===playAttempt)clip.play().catch(rejected);
        });
        return;
      }
      if (reason.name === 'NotAllowedError' || reason.name === 'AbortError') {
        note(reason.name==='NotAllowedError'?'浏览器限制自动播放':'播放请求中断');
        pause();
      }
      else fail('此视频无法播放');
    }
    clip.play().catch(rejected);
  }

  // Keep one speculative player. Only the decision at swipe time commits a view.
  let warm, warmDecision, pendingWarm, warmTimer, warmReady;
  let previousPlayer, clipEvents;
  function dropPrevious(){
    if(previousPlayer)dispose(previousPlayer);
    previousPlayer=undefined;
  }
  function dispose(clip) {
    clip.removeAttribute('src');
    clip.load();
  }
  function attach(clip,sample) {
    clip.dataset.clipId=sample.id;
    clip.src=sourceFor(sample);
  }
  function releaseWarm() {
    clearTimeout(warmTimer);
    warmTimer = undefined;
    pendingWarm?.abort();
    pendingWarm = undefined;
    warmReady = undefined;
    warmDecision = undefined;
    if(video)video.triedWarm=false;
    if (warm) {
      dispose(warm);
      warm = undefined;
    }
  }
  async function prepareNext(clip) {
    if (clip !== video || clip.paused || document.hidden || request || finished || left===1 ||
        navigator.connection?.saveData || /2g/.test(navigator.connection?.effectiveType || '')) return;
    const job = pendingWarm = new AbortController();
    try {
      let decision = nextDecision(session);
      if (!decision?.clip) return;
      if (previousPlayer?.dataset.clipId===String(decision.clip.id))return;
      if (decision.rule !== 'history') {
        const input = recommendationInput(session);
        if (model) {
          const gapMs = Math.round(performance.now() - exposure.startedAt);
          input.history = [...exposureHistory, {id:exposure.id, watchMs:Math.min(gapMs,Math.round(exposure.watchMs)),gapMs:exposure.gapMs}].slice(-5);
          input.gapMs = gapMs;
        }
        decision = await backendDecision(job, input, true);
      }
      // The outgoing player pauses when the slide finishes. Its request may
      // still need the validated preselection until the new clip is committed.
      if (job.signal.aborted || clip !== video || document.hidden) return;
      warmDecision=decision;
      bufferNext(clip);
    } catch { /* A failed speculative request must never interrupt playback. */ }
    finally { if(pendingWarm===job)pendingWarm=undefined; }
  }
  function bufferNext(clip){
    if(!warmDecision || warm || clip!==video || clip.paused || document.hidden)return;
    // Rank as soon as playback starts, but reserve bandwidth for the visible video.
    if(r2 && !request){
      const ranges=clip.buffered;
      const target=Math.min(clip.currentTime+1.5,clip.duration-.1);
      let ready=false;
      for(let i=0;i<ranges.length;i++){
        if(ranges.start(i)<=clip.currentTime && ranges.end(i)>=target)ready=true;
      }
      if(!ready)return;
    }
    warm=document.createElement('video');
    warm.muted=true;
    warm.playsInline=true;
    warm.preload='auto';
    attach(warm,warmDecision.clip);
  }
  const sourceFor = sample => {
    if (!originals) return `../web/media/video-${sample.id}-gaze.mp4`;
    if (/^pool-20261224\/[a-z0-9_-]+\.mp4$/i.test(sample.r2Key)) {
      return `https://${route}.dycproject.dpdns.org/${sample.r2Key}`;
    }
    return `/__research/video/${sample.id}.mp4`;
  };
  function loadClip(autoplay, from = null, resume = null) {
    pause();
    error.hidden = true;
    const sample = current();
    // Retain just one decoded player for immediate back/forward swipes.
    // Abort the old exposure's callbacks before the element can be reused.
    clipEvents?.abort();
    clipEvents=new AbortController();
    const signal=clipEvents.signal;
    const returning=!resume && previousPlayer?.dataset.clipId===String(sample.id) &&
      !previousPlayer.error ? previousPlayer : null;
    if(returning)previousPlayer=undefined;
    else dropPrevious();
    if(video){
      if(!resume && sliding && video.readyState>=2 && !video.error){
        previousPlayer=video;
        previousPlayer.preload='metadata';
      }else dispose(video);
    }
    const startedAt = performance.now();
    const gapMs = from === null ? 0 : Math.round(startedAt - from);
    if (gapMs > 300_000) clearSegment();
    exposure = resume?.exposure ?? { id: sample.id, category:sample.category, video:sample.r2Key,
      at:new Date().toISOString(), startedAt, watchMs: 0, gapMs: gapMs > 300_000 ? 0 : gapMs,
      interventionEnabled:false, events:[] };
    if(!resume)records.push(exposure);
    status.textContent='';
    logEvent(resume?'切换线路':'载入',{route:r2?route:'original'});
    const reuse = warm && !warm.error && warm.dataset.clipId === String(sample.id);
    const clip = returning || (reuse ? warm : document.createElement('video'));
    if (reuse) warm = undefined;
    releaseWarm();
    video = clip;
    if(returning){
      clip.currentTime=0;
      clip.started=clip.triedWarm=clip.initialRetry=clip.retriedPlay=false;
      clip.lastBufferedEnd=0;
    }
    const row=exposure;
    if(!resume)beginPrediction();
    const metadata=()=>{
      if(clip!==video || !Number.isFinite(clip.duration) || clip.duration<=0)return;
      row.duration=clip.duration;
      void predictWatch(row);
    };
    if(clip.readyState)metadata();
    else clip.addEventListener('loadedmetadata',metadata,{once:true,signal});
    clip.retried=Boolean(resume);
    clip.loop=left===null;
    clip.addEventListener('ended',()=>{
      if(clip!==video || dialog.open || left===null)return;
      stopClock();
      if(left===1)finish();
      else pause();
    },{signal});
    if(historyPanel.open)renderHistory();
    let tick;
    function trackTime(){
      if(signal.aborted || clip.paused)return;
      timeline(clip);
      tick=requestAnimationFrame(trackTime);
    }
    on('playing',()=>{cancelAnimationFrame(tick);trackTime()});
    signal.addEventListener('abort',()=>cancelAnimationFrame(tick),{once:true});
    timeline(clip);
    for(const name of ['durationchange','timeupdate','seeked'])on(name,()=>timeline(clip));
    // Sample the decoded frame without opening another video stream.
    const paintBackdrop = () => {
      if (video !== clip || !clip.videoWidth) return;
      markVertical(clip,clip);
      // Keep a decoded fallback if the viewer leaves while seeking or buffering.
      if(!frames.has(sample.id))rememberFrame();
      backdrop.width=96;
      backdrop.height = Math.round(96 * clip.videoHeight / clip.videoWidth);
      backdrop.getContext('2d').drawImage(clip, 0, 0, 96, backdrop.height);
    };
    if (clip.readyState >= 2) paintBackdrop();
    else clip.addEventListener('loadeddata', paintBackdrop, {once:true,signal});
    if(returning)on('seeked',paintBackdrop);
    clip.playsInline = true;
    const silent=!r2 && originals && !(sample.hasAudio ?? audible.has(sample.id));
    slider.hidden=silent;
    volume.lastChild.hidden=!silent;
    mute.disabled=silent;
    applyVolume();
    clip.preload = 'auto';
    if (!originals) clip.poster = `../web/media/poster-${sample.id}.webp`;
    clip.setAttribute('aria-label', `研究样本 ${idLabel(sample)}，${categoryLabel(sample)}`);
    function on(event, handler) {
      clip.addEventListener(event, () => {
        if (clip === video) handler();
      },{signal});
    }
    function scheduleWarm() {
      if(warmDecision)return bufferNext(clip);
      if (clip.paused || pendingWarm || warm || warmTimer || clip.triedWarm) return;
      warmTimer = setTimeout(() => {
        warmTimer = undefined;
        clip.triedWarm=true;
        warmReady=prepareNext(clip);
      }, r2 ? 0 : 1200);
    }
    if (r2) on('progress', () => {
      if (wanted && !buffer.hidden && clip.buffered.length) {
        const end=clip.buffered.end(clip.buffered.length-1);
        if (end>(clip.lastBufferedEnd||0)) {
          clip.lastBufferedEnd=end;
          clearWait();
          waitForClip(clip);
        }
      }
      scheduleWarm();
    });
    function playing() {
      clip.started=true;
      scheduleWarm();
      if (!wanted || document.hidden) return pause();
      showControls();
      clearWait();
      session.failed.delete(sample.id);
      if (playingSince === null) {
        status.textContent='';
        logEvent('开始播放');
        recordPlayback(session, 0);
        playingSince = performance.now();
        interval = setInterval(tick, 250);
      }
      update();
    }
    on('playing',playing);
    on('timeupdate',()=>{
      if(wanted && !clip.paused && !clip.seeking && clip.readyState>=3 && !buffer.hidden)playing();
    });
    for (const event of ['waiting', 'seeking']) on(event, () => {
      if(!wanted || (!clip.seeking && clip.readyState>=3))return;
      if(playingSince!==null)note(event==='waiting'?'视频缓冲 · 非模型干预':'跳转播放位置');
      stopClock();
      waitForClip(clip);
    });
    on('pause', () => {
      if(clip.paused && !clip.ended && wanted){
        if(!clip.started && !clip.initialRetry && !document.hidden){
          clip.initialRetry=true;
          playClip();
          return;
        }
        note('播放器暂停 · 非模型干预');
        pause();
      }
    });
    on('error', () => {
      if(!failover(clip))fail('此视频暂时无法载入');
    });
    if(!reuse && !returning)attach(clip,sample);
    if(resume?.position)clip.currentTime=resume.position;
    media.replaceChildren(clip,tag,seek);
    const topic=document.createElement('span');
    topic.textContent='#'+categoryLabel(sample);
    const brand=document.createElement('strong');
    brand.textContent='DeAttention';
    tag.replaceChildren(brand,topic);
    if(sample.title){
      const title=document.createElement('small');
      title.textContent=sample.title;
      topic.before(title);
    }
    showReactions();
    renderFeedback();
    updateCheckin();
    get('selection').textContent = `已选样本 ${idLabel(sample)}，${categoryLabel(sample)}`;
    update();
    if (autoplay && !document.hidden) {
      playClip();
      if(r2)scheduleWarm();
    }
  }

  async function backendDecision(job, input, speculative = false) {
    const ready = r2 && warm?.buffered.length && warm.buffered.end(0)>=Math.min(4,warm.duration-0.1)
      ? Number(warm.dataset.clipId) : undefined;
    const response = await fetch(r2 ? '/simulator/r2/rank' : model ? '/simulator/enhanced' : endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: vpsPool ? 'same-origin' : 'omit',
      body: JSON.stringify(model ? {...input, interest, ready, speculative, mode:'off', depth:session.path.length, feedback:input.history?.map(({id})=>({
        like:reactions.likes.has(String(id)),save:false
      }))} : input),
      signal: AbortSignal.any([job.signal, AbortSignal.timeout(vpsPool ? 12000 : 2500)]),
    });
    if (!response.ok) throw new Error('排序接口返回 '+response.status);
    const { engine: revision, nextId, nextClip, rule, candidates, pool, quickSkips, score, comparison, state } = await response.json();
    if (!r2 && !speculative && model && pool > catalog.length) {
      const fresh = await refreshLicensedCatalog(catalog, AbortSignal.any([job.signal, AbortSignal.timeout(10000)]));
      if (fresh.length > catalog.length) catalog = session.catalog = fresh;
    }
    const cached = catalog.find(({ id }) => id === nextId);
    const delivered = r2 && nextClip?.id === nextId && Number.isSafeInteger(nextId) &&
      nextId>0 && nextId<=pool && nextClip.size>0 && typeof nextClip.category==='string' &&
      /^pool-20261224\/[a-z0-9_-]+\.mp4$/i.test(nextClip.r2Key);
    const clip = delivered ? nextClip : cached;
    const validModel = model && revision === sessionEngine && rule === 'model' && Number.isFinite(score) && score >= 0 && score <= 1;
    const validRules = revision === 'session-rules-v1' && ['order', 'quick', 'category', 'fallback'].includes(rule);
    const validPool = model ? Number.isSafeInteger(pool) && (r2 || pool <= catalog.length) : pool === catalog.length;
    if ((!validModel && !validRules) || !clip || input.shown.includes(nextId) || !validPool ||
        candidates !== pool - input.shown.length || quickSkips !== (input.quick ? input.streak + 1 : 0)) {
      throw new Error('排序结果未通过校验');
    }
    if (delivered && !cached) catalog.push(clip);
    return { clip, rule, remaining: candidates, quickSkips, source: 'server', engine: revision, score, comparison, state };
  }

  let switchAfter=0;
  function revisit(index){
    if(request || dialog.open || index===session.cursor || !session.path[index])return;
    if(left===1){finish();return}
    if(left!==null)left--;
    rememberFrame();
    pause();
    finished=false;
    session.cursor=index;
    session.switches++;
    exposureHistory=[];
    lastDecision=lastInput=undefined;
    replayed=true;
    failedRecommendation=false;
    loadClip(!document.hidden && left===null);
    if(left!==null)showTail();
    exposure.trigger='历史回看';
    switchAfter=performance.now()+360;
  }
  async function change(direction) {
    if(performance.now()<switchAfter)return;
    if (request || finished || dialog.open || (direction < 0 ? prev.disabled : next.disabled)) return;
    if(direction<0 || session.cursor+1<session.path.length){
      revisit(session.cursor+direction);
      return;
    }
    if(direction>0 && left===1){finish();return}
    const focused = document.activeElement;
    account();
    // Keep the current video running while the next recommendation is pending.
    failedRecommendation = false;
    let decision = direction > 0 ? nextDecision(session) : undefined;
    if (decision?.clip && decision.rule !== 'history') {
      replayed = false;
      const job = new AbortController();
      const input = recommendationInput(session);
      if (model && !session.failed.has(current().id)) {
        const gapMs = Math.round(performance.now() - exposure.startedAt);
        if(gapMs>300_000) clearSegment(); if (gapMs <= 300_000) {
          const { id, watchMs, gapMs: priorGap } = exposure;
          input.history = [...exposureHistory, { id, watchMs: Math.min(gapMs, Math.round(watchMs)), gapMs: priorGap }].slice(-5);
          input.gapMs = gapMs;
        }
      }
      lastInput = { ...input, from: current() };
      request = job;
      status.textContent='正在推荐下一条';
      update();
      // Give live ranking the slide duration. After that, accept a server
      // preselection as soon as it arrives, even before its video has buffered.
      const canReuse=()=>r2 && warmDecision?.source==='server' && !warm?.error &&
        !input.shown.includes(warmDecision.clip.id);
      const timeout=r2?setTimeout(()=>job.abort(),3200):null;
      const preferWarm=r2?setTimeout(async()=>{
        await warmReady;
        if(request===job && canReuse())job.abort();
      },430):null;
      try {
        decision = await backendDecision(job, input);
      } catch (err) {
        if (vpsPool && !r2) {
          if (request !== job) return;
          request = undefined;
          failedRecommendation = true;
          update();
          return;
        }
        if(canReuse()){
          decision={...warmDecision,preloaded:true,quickSkips:input.quick?input.streak+1:0};
        }else{
          const reason=job.signal.aborted || err.name==='TimeoutError'?'排序超时':
            err.message.startsWith('排序')?err.message:'未收到有效排序结果';
          decision = { ...decision, source:'fallback', reason };
        }
      } finally {
        clearTimeout(timeout);
        clearTimeout(preferWarm);
      }
      if (request !== job) return;
      request = undefined;
      lastDecision = decision;
      exposureHistory = input.history ?? [];
    } else {
      exposureHistory = [];
      lastInput = undefined;
      lastDecision = undefined;
      replayed = true;
    }
    rememberFrame();
    stopClock();
    if (!move(session, direction, decision)) return;
    advances++;
    switchAfter=performance.now()+360;
    if(left!==null)left--;
    loadClip(!document.hidden && left===null, exposureHistory.length ? exposure.startedAt : null);
    exposure.trigger='手动切换';
    exposure.recommendation={source:decision?.source??'history',engine:decision?.engine,
      score:decision?.score,comparison:decision?.comparison};
    if(left!==null)showTail();
    updateCheckin();
    if ((focused === prev && prev.disabled) || (focused === next && next.disabled) || focused === get('retry')) {
      stage.focus({ preventScroll: true });
    }
  }

  function cancelRecommendation() {
    request?.abort();
    request = undefined;
  }

  if (model) {
    const catalogTimer = setInterval(async () => {
      if (r2 || request || document.hidden || catalog.length >= 2000) return;
      try {
        const fresh = await refreshLicensedCatalog(catalog, AbortSignal.timeout(5000));
        if (fresh.length > catalog.length) {
          catalog = session.catalog = fresh;
          update();
        }
      } catch { /* Keep the last verified catalog during network interruptions. */ }
    }, 15000);
    window.addEventListener('pagehide', () => clearInterval(catalogTimer), { once: true });
  }

  function reset() {
    sessionStart=records.length;
    logEvent('会话重置');
    cancelRecommendation();
    lastInput = undefined;
    exposureHistory = [];
    lastDecision = undefined;
    replayed = false;
    failedRecommendation = false;
    pause();
    finished = false;
    previousMs+=session.elapsed;
    advances=0;
    clearSegment();session = beginSession();
    breakAt = reminder.checked ? breakInterval : Infinity;
    loadClip(!document.hidden);
  }

  function togglePlay() {
    if (request) return;
    if (finished) reset();
    else if (wanted) { note('手动暂停');pause(); }
    else {manualResume=true;playClip();}
  }

  let quietTimer;
  function showControls(){
    clearTimeout(quietTimer);
    layout.removeAttribute('data-quiet');
    if(layout.hasAttribute('data-immersive') && wanted)quietTimer=setTimeout(()=>{
      if(!video?.paused)layout.setAttribute('data-quiet','');
    },2500);
  }
  function setImmersive(active) {
    showFlow(false);
    if(!active)monitor.open=true;
    layout.toggleAttribute('data-immersive', active);
    immersive.setAttribute('aria-pressed', String(active));
    immersive.title = immersive.ariaLabel = active ? '退出沉浸模式' : '进入沉浸模式';
    immersive.querySelector('path:first-child').toggleAttribute('hidden', active);
    immersive.querySelector('path:last-child').toggleAttribute('hidden', !active);
    showControls();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  for(const type of ['pointermove','pointerdown','keydown'])layout.addEventListener(type,showControls,{passive:true});

  play.addEventListener('click', togglePlay);
  immersive.addEventListener('click', () => setImmersive(!layout.hasAttribute('data-immersive')));
  like.addEventListener('change', () => setReaction('likes', String(current().id), like.checked));
  mute.addEventListener('click', () => {
    muted=!video.muted;saveAudio();applyVolume();
    update();
  });
  prev.addEventListener('click', () => change(-1));
  next.addEventListener('click', () => change(1));
  get('retry').addEventListener('click', () => {
    exposureHistory = [];
    loadClip(true);
    stage.focus({ preventScroll: true });
  });
  get('reset').addEventListener('click', () => reset());
  reminder.addEventListener('change', () => {
    account();
    breakAt = reminder.checked ? session.elapsed + breakInterval : Infinity;
  });
  get('leave').addEventListener('click', () => {
    logEvent('选择退出');
    location.assign('/');
  });
  get('continue').addEventListener('click', () => {
    if(capped){download.click();return}
    if(checkpoint){
      checkpoint=false;
      logEvent('主动继续观看');
      message.textContent=left===null?'已选择继续观看':'收尾 · 第 '+(4-left)+' / 3 条';
    }else scheduleBreak();
    dialog.close();
    playClip();
  });
  function scheduleBreak() {
    breakAt = reminder.checked ? session.elapsed + breakInterval : Infinity;
  }
  dialog.addEventListener('cancel', e=>{
    if(capped)e.preventDefault();
    else if(checkpoint){checkpoint=false;note('保持暂停');message.textContent='已暂停'}
  });

  document.addEventListener('visibilitychange', () => { if (document.hidden) {
    if(wanted)note('切到后台 · 已暂停');
    releaseWarm();pause();
  } });
  window.addEventListener('pagehide', () => { dropPrevious(); releaseWarm(); cancelRecommendation(); pause(); });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || dialog.open || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key === 'Escape' && layout.hasAttribute('data-immersive')) {
      if(layout.hasAttribute('data-flow')){
        showFlow(false);
        flowToggle.focus({preventScroll:true});
        return;
      }
      setImmersive(false);
      immersive.focus({ preventScroll: true });
      return;
    }
    if(event.target===seek || event.target===slider)return;
    if (event.target !== document.body && event.target !== document.getElementById('feed') && !stage.closest('figure').contains(event.target)) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (!event.repeat && !sliding && !gesture && !request && video && performance.now()>=switchAfter) {
      void slideTo({clip:video,offset:0,dir:event.key==='ArrowDown'?1:-1},true);
    }
  });

  const tag=get('category');
  const wheelStep = wheelDirection();
  stage.addEventListener('wheel', event => {
    if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    const step = wheelStep(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1), performance.now());
    if (step && !gesture && !sliding && !request && video && performance.now()>=switchAfter &&
        !(step>0?next.disabled:prev.disabled)) {
      void slideTo({clip:video,offset:0,dir:step},true);
    }
  }, { passive: false });

  let gesture, sliding=false;
  let swipedAt = -Infinity;
  const frames=new Map();
  // Use identical framing on both sides of the handoff from preview to video.
  function markVertical(element,clip){
    element.toggleAttribute('data-vertical',Math.abs(clip.videoWidth/clip.videoHeight-9/16)<.01);
  }
  function captureFrame(clip){
    if(!clip?.videoWidth || clip.readyState<2)return;
    const frame=document.createElement('canvas');
    frame.height=540;
    frame.width=Math.round(frame.height*clip.videoWidth/clip.videoHeight);
    frame.getContext('2d').drawImage(clip,0,0,frame.width,frame.height);
    frame.className='feed-neighbor';
    markVertical(frame,clip);
    return frame;
  }
  function rememberFrame(){
    const frame=captureFrame(video);
    if(!frame)return;
    frames.set(current().id,frame);
    if(frames.size>4)frames.delete(frames.keys().next().value);
  }
  start.addEventListener('click', event => {
    if (!event.detail || performance.now() - swipedAt >= 350) togglePlay();
  });
  stage.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button!==0 || request || sliding ||
        event.target.closest('input,select,button:not(#feed-start),label,a')) return;
    gesture={id:event.pointerId,x:event.clientX,y:event.clientY,offset:0,clip:video,
      speed:0,time:event.timeStamp,dragged:false};
    if(!event.target.closest('#feed-start'))stage.setPointerCapture(event.pointerId);
  });
  stage.addEventListener('pointermove',event=>{
    const g=gesture;
    if(!g || g.id!==event.pointerId || g.clip!==video)return;
    const dy=event.clientY-g.y, h=media.clientHeight;
    if(!g.dragged && (Math.abs(dy)<6 || Math.abs(dy)<Math.abs(event.clientX-g.x)))return;
    if(!g.dragged)stage.setPointerCapture(event.pointerId);
    g.dragged=true;
    const dir=dy<0?1:-1;
    const blocked=dir===1?next.disabled:prev.disabled;
    if(g.dir!==dir){
      g.neighbor?.remove();
      g.dir=dir;
      g.neighbor=blocked?null:neighbor(dir);
    }
    const offset=dy*(blocked?0.14:0.94)/(1+Math.abs(dy)/h*0.32);
    // Measure the moving edge after resistance, in player heights per second.
    const elapsed=Math.max(1,event.timeStamp-g.time);
    const speed=(offset-g.offset)*1000/(h*elapsed);
    g.speed=speed+(g.speed-speed)*Math.exp(-elapsed/55);
    g.time=event.timeStamp;
    g.offset=offset;
    media.style.transform='translate3d(0,'+offset+'px,0)';
  });
  async function releaseGesture(event){
    const g=gesture;
    if(!g || g.id!==event.pointerId)return;
    gesture=null;
    if(!g.dragged)return;
    if(g.clip!==video){
      media.style.transform='';
      g.neighbor?.remove();
      return;
    }
    swipedAt=performance.now();
    const dir=event.type==='pointerup'?swipeDirection(event.clientX-g.x,event.clientY-g.y,stage.clientHeight):0;
    const h=media.clientHeight;
    const momentum=Math.max(0,-dir*g.speed)*Math.exp(-Math.max(0,event.timeStamp-g.time)/90);
    const threshold=0.5-0.2*Math.min(1,momentum/1.5);
    const accepted=dir===g.dir && Math.abs(g.offset)>=threshold*h &&
      performance.now()>=switchAfter && !(dir===1?next.disabled:prev.disabled);
    await slideTo(g,accepted);
  }
  function neighbor(dir){
    const pane=document.createElement('div');
    pane.className='feed-pane';
    pane.setAttribute('aria-hidden','true');
    pane.style.top=(dir*100)+'%';
    const adjacent=session.path[session.cursor+dir];
    const preview=frames.get(adjacent?.id) || (dir===1?captureFrame(warm):null);
    if(preview){
      pane.dataset.id=String(adjacent?.id??warm.dataset.clipId);
      pane.append(preview);
    }else pane.append(loader.cloneNode(true));
    if(dir<0){
      const rail=seek.cloneNode();
      rail.tabIndex=-1;
      rail.value=0;
      rail.style.setProperty('--progress','0%');
      rail.setAttribute('aria-hidden','true');
      pane.append(rail);
    }
    media.append(pane);
    return pane;
  }
  async function slideTo(g,accepted){
    sliding=true;
    stage.setAttribute('data-sliding','');
    const h=media.clientHeight, dir=g.dir;
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    let motion;
    function animate(from,to,ms){
      motion=media.animate([from,to].map(y=>({transform:'translate3d(0,'+y+'px,0)'})),
        {duration:reduced?0:ms,easing:'cubic-bezier(.24,.7,.25,1)',fill:'both'});
      return motion.finished.catch(()=>{});
    }
    const oldSeek=seek.cloneNode();
    oldSeek.tabIndex=-1;
    oldSeek.setAttribute('aria-hidden','true');
    const oldTag=tag.cloneNode(true);
    oldTag.removeAttribute('id');
    oldTag.className='feed-outgoing-tag';
    oldTag.setAttribute('aria-hidden','true');
    const id=current().id;
    let frame, incoming;
    try{
      if(!accepted){
        await animate(g.offset,0,210);
        return;
      }
      // Animate one track, including the adjacent frame, while ranking is in flight.
      // Replacing its children never restarts the compositor animation.
      g.neighbor??=neighbor(dir);
      const done=animate(g.offset,-dir*h,g.offset?270:430);
      const switching=change(dir);
      done.then(()=>{
        if(request && video===g.clip && !reduced)pause();
      });
      await switching;
      if(video===g.clip || current().id===id){
        const y=new DOMMatrixReadOnly(getComputedStyle(media).transform).m42;
        motion.cancel();
        await animate(y,0,220);
        return;
      }
      frame=frames.get(id);
      if(frame)media.append(frame);
      media.append(oldTag,oldSeek);
      incoming=video;
      incoming.style.top=dir*100+'%';
      tag.style.translate='0 '+dir*h+'px';
      seek.style.translate=tag.style.translate;
      const preview=frames.get(current().id) ||
        (g.neighbor.dataset.id===String(current().id)?g.neighbor.firstChild:null);
      if(preview && (incoming.seeking || incoming.readyState<2)){
        preview.style.top=dir*100+'%';
        media.append(preview);
        g.preview=preview;
        const removePreview=()=>{
          if(g.preview===preview){
            preview.remove();
            preview.style.top='';
            g.preview=null;
          }
        };
        incoming.addEventListener('playing',removePreview,{once:true,signal:clipEvents.signal});
      }
      await done;
    }finally{
      motion?.cancel();
      media.style.transform='';
      if(incoming)incoming.style.top='';
      tag.style.translate='';
      seek.style.translate='';
      oldSeek.remove();
      frame?.remove();
      oldTag.remove();
      g.neighbor?.remove();
      if(g.preview){
        g.preview.style.top='';
        if(!wanted || incoming.readyState>=2)g.preview.remove();
      }
      sliding=false;
      stage.removeAttribute('data-sliding');
    }
  }
  stage.addEventListener('pointercancel',releaseGesture);
  stage.addEventListener('lostpointercapture',releaseGesture);
  stage.addEventListener('pointerup',releaseGesture);
  stage.addEventListener('click', event => {
    if (sliding || performance.now() - swipedAt < 350 || event.target.closest('button,input,label') || !error.hidden) return;
    togglePlay();
  });

  monitor.open=true;
  layout.hidden = false;
  if(options.immersive)setImmersive(true);
  loadClip(!document.hidden);
}
