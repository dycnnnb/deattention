(() => {
  const bear = document.createElement('div');
  bear.className = 'study-bear';
  bear.innerHTML = `
    <svg width="0" height="0" aria-hidden="true">
      <filter id="bear-key" color-interpolation-filters="sRGB">
        <feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  3 2 1 0 -1.15"/>
      </filter>
    </svg>
    <aside hidden aria-label="小憩的解说">
      <header><strong>小憩</strong><button type="button">收起</button></header>
      <p role="status"></p>
      <button type="button">暂时安静</button>
    </aside>
    <button type="button" class="bear-pet" aria-label="和小憩互动" title="和小憩互动"><span></span></button>`;
  const [close, quiet, pet] = bear.querySelectorAll('button');
  const bubble = bear.querySelector('aside');
  const message = bear.querySelector('p');
  const enableChat = false;
  let pending;
  let explain;
  if(enableChat){
    const storageKey='deattention.bear.chat.v1';
    let history=[];
    try{
      const saved=JSON.parse(localStorage.getItem(storageKey));
      if(Array.isArray(saved))history=saved.filter(row=>typeof row?.question==='string' && typeof row.answer==='string').slice(-30);
    }catch{ /* Storage may be disabled. */ }
    const log=document.createElement('div');
    log.className='ia-log';
    log.setAttribute('role','log');
    log.setAttribute('aria-label','聊天记录');
    bubble.insertBefore(log,message);
    const clear=document.createElement('button');
    clear.type='button';
    clear.textContent='清空记录';
    close.before(clear);
    const render=()=>{
      clear.hidden=log.hidden=!history.length;
      log.replaceChildren();
      for(const {question,answer} of history){
        const user=document.createElement('div'), reply=document.createElement('div');
        user.textContent=question;
        reply.textContent=answer;
        log.append(user,reply);
      }
      log.scrollTop=log.scrollHeight;
    };
    render();
    let topic='';
    const formulas=[
      ['x_(时长)', 't 是观看秒数，ln 是自然对数。加 1 后，观看 0 秒对应 ln(1) = 0，9 秒对应 ln(10) ≈ 2.30。这样能保留时长顺序，又能缩小极长记录与普通记录之间的差距。'],
      ['F(x)', '先把初始分数 b 和 M 棵树各自给出的分数相加，再用 Sigmoid 把总分换成概率。总分为 0 时，概率是 1 ÷ (1 + 1) = 50%。预测的是下一条看超过 3 秒的概率，不是退出意愿。'],
      ['p_(集成)', 'GBDT 和 MLP 分别给同一条视频打分，两者权重相同。例如 (0.60 + 0.80) ÷ 2 = 1.40 ÷ 2 = 0.70。取平均的是每条视频的预测概率，不是两个模型的 AUC。'],
      ['C =', '比较两张热图的相同位置，每次取较小的概率，再把它们加起来。假设只有两个位置，分布是 (0.7, 0.3) 和 (0.4, 0.6)，重叠度就是 0.4 + 0.3 = 0.7。'],
      ['p_(g)', '组内有 n 条记录，k 条满足下一次曝光且快划。为了避免小组的比例波动太大，加入相当于 20 条记录的全局信息。比如 n = 10、k = 6、全局比例为 30%，平滑后为 (6 + 20 × 0.3) ÷ 30 = 40%。'],
      ['Brier', '把每条预测概率与真实结果的差平方，再对 N 条记录取平均。比如预测 0.8，实际发生记为 1，这条的平方误差为 0.04；若没发生，误差就是 0.64。分数越低越好。']
    ];
    function remember(question,answer){
      history=[...history,{question,answer}].slice(-30);
      render();
      message.textContent='';
      try{localStorage.setItem(storageKey,JSON.stringify(history))}
      catch{message.textContent='本次对话仅在此页保留。'}
    }
    clear.onclick=()=>{
      if(!confirm('删除本浏览器中小憩的全部聊天记录？'))return;
      pending?.abort();
      history=[];
      topic='';
      try{localStorage.removeItem(storageKey)}catch{}
      render();
      message.textContent='聊天记录已清空。';
    };
    // Restrict excerpts to published copy, never user comments or live session data.
    const copy=[
      '.atlas main section :is(.equation,h1,h2,h3,article b,p,td,th)',
      'main :is(.hero,#demo,#motivation,#research,#archive) :is(h1,h2,h3,h4,p,figcaption,small,li,dt,dd,.overlap-study img)',
      '#shares :is(h2,blockquote)', 'main h1','#controls-title','#model-controls-title','#feed-diagram-title'
    ].join(',');
    function excerpt(el){
      if(!el)return '';
      if(el.tagName==='IMG')return el.alt;
      const clone=el.cloneNode(true);
      clone.querySelectorAll('sup,sub').forEach(n=>n.replaceWith((n.tagName==='SUP'?'^':'_')+'('+n.textContent+')'));
      clone.querySelectorAll('br').forEach(n=>n.replaceWith(' '));
      return clone.textContent.replace(/\s+/g,' ').trim().slice(0,480);
    }
    function pageContext(el){
      const article=el?.closest('article,tr');
      const section=el?.closest('section');
      const parts=[document.title,excerpt(section?.querySelector('h2,h1')),excerpt(el)];
      if(article)parts.push(...Array.from(article.querySelectorAll('b,.equation,p,td,th')).slice(0,6).map(excerpt));
      return [...new Set(parts.filter(Boolean))].join(' · ').slice(0,1400);
    }
    function visibleContext(){
      const items=Array.from(document.querySelectorAll(copy));
      const visible=items.filter(el=>{
        const box=el.getBoundingClientRect();
        return box.height && box.top<innerHeight && box.bottom>90;
      });
      return pageContext(visible.find(el=>el.matches('.equation,p,blockquote'))||visible[0]);
    }
    /* From Uiverse.io by Cobp - https://uiverse.io/Cobp/cowardly-goat-90
       MIT License, Copyright (c) Cobp (Fabio Cobb) */
    const form=document.createElement('form');
    form.innerHTML=`
      <div class="ia-ideas" hidden></div>
      <div class="ia-line">
        <button type="button" aria-label="常见问题" title="常见问题" aria-expanded="false">+</button>
        <input required maxlength="300" aria-label="问小憩" placeholder="问小憩…">
        <button type="submit" class="ia-send" title="发送" aria-label="发送" disabled>
          <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m5 12l7-7l7 7m-7 7V5"/></svg>
        </button>
      </div>
      <!-- From Uiverse.io by andrew-manzyk - https://uiverse.io/andrew-manzyk/young-walrus-64
      MIT License, Copyright (c) andrew-manzyk (Andrew Manzyk) -->
      <button type="button" class="ia-stop" hidden>
        <span class="ia-loader" aria-hidden="true">
          <svg width="100" height="100" viewBox="0 0 100 100">
            <defs><mask id="bear-ai-clip">
              <polygon points="0,0 100,0 100,100 0,100" fill="black"/>
              <polygon points="25,25 75,25 50,75" fill="white"/>
              <polygon points="50,25 75,75 25,75" fill="white"/>
              <polygon points="35,35 65,35 50,65" fill="white"/>
              <polygon points="35,35 65,35 50,65" fill="white"/>
              <polygon points="35,35 65,35 50,65" fill="white"/>
              <polygon points="35,35 65,35 50,65" fill="white"/>
            </mask></defs>
            <linearGradient id="bear-ai-color" x2="0" y2="1">
              <stop offset="30%" stop-color="#ffbf48"/><stop offset="70%" stop-color="#be4a1d"/>
            </linearGradient>
            <rect width="100" height="100" mask="url(#bear-ai-clip)" fill="url(#bear-ai-color)"/>
          </svg>
        </span>停止回答
      </button>`;
    bubble.insertBefore(form,quiet);
    const input=form.querySelector('input');
    const line=form.querySelector('.ia-line'), ideas=form.querySelector('.ia-ideas');
    const more=line.querySelector('button'), stop=form.querySelector('.ia-stop');
    const toggleIdeas=open=>{
      ideas.hidden=!open;
      more.setAttribute('aria-expanded',String(open));
    };
    more.onclick=()=>toggleIdeas(ideas.hidden);
    input.oninput=()=>line.querySelector('.ia-send').disabled=!input.value.trim();
    for(const text of ['什么是平滑退出？','GBDT 预测的是什么？','热图是真实眼动吗？']){
      const item=document.createElement('button');
      item.type='button';
      item.textContent=text;
      item.onclick=()=>{input.value=text;input.oninput();toggleIdeas(false);input.focus()};
      ideas.append(item);
    }
    stop.onclick=()=>{pending?.abort();message.textContent='已停止回答。'};
    form.onkeydown=e=>{if(e.key!=='Escape')e.stopPropagation()};
    form.onsubmit=e=>{
      e.preventDefault();
      if(!pending && input.value.trim())ask(input.value.trim(),topic||visibleContext(),false);
    };
    explain=target=>{
      const el=target.closest(copy);
      if(!el || !excerpt(el))return false;
      speak('','look');
      topic=pageContext(el);
      const prefix=el.matches('.equation')?'请解释这个公式：':'请解释：';
      const question=prefix+excerpt(el).slice(0,180);
      const formula=el.matches('.equation') && formulas.find(([key])=>excerpt(el).startsWith(key));
      if(formula)remember(question,formula[1]);
      else ask(question,topic,true);
      return true;
    };
    async function ask(question,context,clicked){
      const job=pending=new AbortController();
      toggleIdeas(false);
      line.hidden=true;
      stop.hidden=false;
      stop.focus({preventScroll:true});
      message.textContent=question+' · 正在思考…';
      log.scrollTop=log.scrollHeight;
      pose('look');
      try{
        const response=await fetch('/companion/chat',{
          method:'POST',headers:{'Content-Type':'application/json'},signal:job.signal,
          body:JSON.stringify({question,context,history:history.slice(-5)})
        });
        const {answer}=await response.json();
        if(job.signal.aborted)return;
        if(!response.ok){message.textContent=answer;return}
        remember(question,answer);
        if(!clicked && input.value.trim()===question)input.value='';
      }catch{
        if(!job.signal.aborted)message.textContent='连接中断，请再试一次。';
      }finally{
        if(pending!==job)return;
        pending=null;
        line.hidden=false;
        stop.hidden=true;
        input.oninput();
        if(!clicked && !bubble.hidden)input.focus({preventScroll:true});
      }
    };
  }
  document.body.append(bear);
  const key = 'deattention.bear.position';
  const monitor=document.getElementById('feed-monitor');
  let dock = monitor ? {x:.04, y:.55} : {x:.94, y:.88};
  let drag;
  let moved = false;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Number.isFinite(saved?.x) && Number.isFinite(saved.y)) dock = saved;
  } catch { /* Storage is optional. */ }

  function place() {
    bear.classList.remove('dragging');
    bear.classList.toggle('left', dock.x < .5);
    bear.style.left = 8 + dock.x * Math.max(0,innerWidth-pet.offsetWidth-16) + 'px';
    bubble.style.setProperty('--chat-left',Math.max(10,Math.min(bear.offsetLeft,innerWidth-342))-bear.offsetLeft+'px');
    const range = Math.max(0, innerHeight - pet.offsetHeight - 16);
    bear.style.top = 8 + Math.min(range, Math.max(0, range * dock.y)) + 'px';
    bear.style.bottom = 'auto';
    bear.classList.toggle('below', dock.y < .5);
  }
  place();
  window.addEventListener('resize', place);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let nextWalk = performance.now() + 6500;
  let lastFrame = 0;
  let goal;
  const idlePoses = ['idle', 'rest', 'stretch', 'pause', 'sleep', 'cookie'];
  let idleIndex = 0;
  let poseUntil = 0;
  function pose(name, hold = 0) {
    if (pet.dataset.pose !== name) pet.dataset.pose = name;
    poseUntil = performance.now() + hold;
  }
  function canWalk() {
    return !drag && bubble.hidden && !reduced.matches && !bear.classList.contains('quiet')
      && !pet.matches(':focus-visible') && !document.querySelector('dialog[open]');
  }
  window.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' || e.buttons || !canWalk()) return;
    if (bear.contains(e.target)) {
      goal = null;
      nextWalk = performance.now()+6500;
      return;
    }
    const rect = pet.getBoundingClientRect();
    const delta = e.clientX-rect.left-rect.width/2;
    if (!goal && Math.abs(delta)>85 && Math.abs(delta)<170 && Math.abs(e.clientY-rect.top)<100) {
      goal = {x:rect.left+Math.sign(delta)*32,y:rect.top};
      nextWalk=performance.now()+14000;
    }
  }, {passive:true});
  function walk(now) {
    requestAnimationFrame(walk);
    const dt = Math.min(50, now - lastFrame);
    lastFrame = now;
    if (!canWalk()) {
      goal = null;
      return;
    }
    if (now >= nextWalk && !goal) {
      const {left,top} = bear.getBoundingClientRect();
      const radius = 55 + Math.random()*55;
      const sign = left < 120 ? 1 : left > innerWidth-190 ? -1 : Math.random()<.5 ? -1 : 1;
      goal = {x:left+sign*radius, y:top+Math.random()*60-30};
      nextWalk = now + 15000 + Math.random()*5000;
    }
    if (!goal && now > poseUntil && pet.dataset.pose === 'walk') pose(idlePoses[++idleIndex % idlePoses.length], 3000);
    if (!goal) return;
    const {left,top,width,height} = bear.getBoundingClientRect();
    // Keep idle movement out of the live prediction panel; manual dragging stays unrestricted.
    if (monitor?.open) {
      const edge=monitor.getBoundingClientRect().left;
      if(edge>width+24 && left+width<edge)goal.x=Math.min(goal.x,edge-width-10);
    }
    const dx = Math.max(8, Math.min(innerWidth-width-8, goal.x)) - left;
    const dy = Math.max(8, Math.min(innerHeight-height-8, goal.y)) - top;
    const distance = Math.hypot(dx,dy);
    if (distance < 1) {
      if (pet.dataset.pose === 'walk') poseUntil = now + 650;
      goal = null;
      return;
    }
    if (distance > 12 && now > poseUntil) pose('walk');
    const step = Math.min(1, dt*.01/distance);
    const x = left+dx*step, y = top+dy*step;
    bear.style.left = x+'px';
    bear.style.top = y+'px';
    bear.classList.toggle('left', x+width/2 < innerWidth/2);
    bear.classList.toggle('below', y < innerHeight/2);
    dock = {x:(x-8)/Math.max(1,innerWidth-width-16),y:(y-8)/Math.max(1,innerHeight-height-16)};
    if (Math.abs(dx)>5) pet.style.setProperty('--direction', dx > 0 ? 1 : -1);
  }
  requestAnimationFrame(walk);
  pet.title = '点击互动，拖动小憩换位置';
  pet.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0) return;
    moved = false;
    drag = {id:e.pointerId, x:e.clientX, y:e.clientY};
    pet.setPointerCapture(e.pointerId);
  };
  pet.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    if (!moved && Math.hypot(e.clientX-drag.x, e.clientY-drag.y) < 6) return;
    if (!moved) {
      moved = true;
      dismiss();
      pose('roll');
      pet.getAnimations().forEach(a => a.cancel());
      bear.classList.add('dragging');
    }
    const w = pet.offsetWidth, h = pet.offsetHeight;
    bear.style.left = Math.max(0, Math.min(innerWidth-w, e.clientX-w/2)) + 'px';
    bear.style.top = Math.max(0, Math.min(innerHeight-h, e.clientY-h/2)) + 'px';
  };
  pet.onpointerup = pet.onpointercancel = pet.onlostpointercapture = e => {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    if (!moved) return;
    nextWalk = performance.now()+6500;
    pose('rest', 2500);
    if (e.type === 'pointerup') {
      const rect = pet.getBoundingClientRect();
      const ratio = (v,range) => Math.max(0,Math.min(1,(v-8)/Math.max(1,range-16)));
      dock = {x:ratio(rect.left,innerWidth-rect.width),y:ratio(rect.top,innerHeight-rect.height)};
      try { localStorage.setItem(key, JSON.stringify(dock)); } catch {}
    }
    place();
  };

  const notes = [
    ['#experiment', '模型叠加展示的是预测分布。注视点和热图则来自你在本机采集的记录。'],
    ['#feed', '影子验证只显示建议，不打断视频。点“停一下”可以自己选择退出、继续看或确认收尾。'],
    ['.atlas #vision', '热区越亮，表示模型认为这里越可能吸引视线，不代表每个人都会看这里。'],
    ['.atlas', '会话模型预测的是下一条能否看过 3 秒，不是你是否想停下来。'],
    ['.not-found-main', '这个页面没有找到，可以从首页重新进入研究资料库。'],
    ['#rq-transition', '看图里的两端：DeepGaze IIE 从 74.6% 到 74.5%，几乎没变。热区更像，并不一定会多看。'],
    ['#rq-session, .terminal-wrap', '这里把间隔超过 5 分钟的观看记录分开，作为两次会话。它不一定等于打开应用的次数。'],
    ['#rq-memory', '前一条和后几条的观看行为有关联，也可能是因为推荐了相似内容。'],
    ['#rq-inertia', '秒划指观看不超过 3 秒。连续秒划越多，下一条看超过 3 秒的比例越低。'],
    ['#rq-ranking', '第 6 条是统计分组，不是每个人都会看腻的临界点。'],
    ['#rq-exit', '末条的继续看率比个人基线低 6.06 个百分点。这是群体趋势，不能据此替你决定退出。'],
    ['#attention-model, #gbdt-study', 'v4.3 分开预测本条是否看超过 3 秒、之后是否还有至少 5 条曝光。低观看、高持续只是惯性滑动的候选信号，不代表你想退出。'],
    ['#demo', '热图的亮区是模型预测的注视位置，不是摄像头记录的真实视线。'],
    ['#shares', '这些情景描述的是观看体验，和下方从日志得出的统计结果不同。'],
    ['#archive', '资料夹前两项分别是模型验证结果和早期假设的对照实验。'],
    ['#motivation', '自动播放让继续看变得很容易。我们想研究的是，怎样让停下来也一样自然。'],
    ['#research', '这部分研究一段连续观看的记录，重点是人在停下之前有哪些行为变化。'],
    ['main', '平滑退出是给你一个放慢节奏的机会，是否继续看由你决定。']
  ];
  const tips = ['我是小憩。点一下折线图，我陪你读数据。','眼动互动里的亮区是预测结果。试试比较两张样本。','读到这里，可以看看远处，让眼睛休息一下。'];
  let tip = 0;
  function speak(text, action) {
    pending?.abort();
    place();
    pose(action);
    bubble.hidden = false;
    const log=bubble.querySelector('.ia-log');
    if(log)log.scrollTop=log.scrollHeight;
    message.textContent = text;
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const lift = Math.min(12, pet.getBoundingClientRect().top - 4);
      pet.animate([{transform:'none'}, {transform:`translateY(-${lift}px)`}, {transform:'none'}], 380);
    }
  }
  function dismiss() {
    pending?.abort();
    bubble.hidden = true;
    pet.dataset.pose = '';
    if (bear.contains(document.activeElement)) pet.focus({preventScroll:true});
  }
  close.onclick = dismiss;
  quiet.onclick = () => {
    dismiss();
    bear.classList.add('quiet');
    pose('sleep');
    place();
    pet.title = '唤醒小憩';
  };
  pet.onclick = event => {
    if (moved && event.detail) { moved = false; return; }
    bear.classList.remove('quiet');
    pet.title = '和小憩互动';
    const page = notes.find(([selector]) => selector !== 'main' && document.querySelector('main')?.closest(selector));
    speak(page ? (tip % 2 ? tips[2] : page[1]) : tips[tip % tips.length], ['cookie','roll','pause','stretch'][tip % 4]);
    tip++;
  };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !bubble.hidden) dismiss();
  });
  document.addEventListener('click', e => {
    if (bear.contains(e.target) || bear.classList.contains('quiet')) return;
    if (e.target.closest('a,button,input,label,textarea,summary,dialog,select,[contenteditable]') || !window.getSelection().isCollapsed) return;
    if(explain?.(e.target))return;
    const note = notes.find(([selector]) => e.target.closest(selector));
    if (note && e.target.closest('p,h1,h2,h3,h4,li,blockquote,figure,dl,.model-slot,small')) speak(note[1], 'look');
    else dismiss();
  });
  try {
    if (!sessionStorage.getItem('bear-intro')) {
      const intro='你好，我是小憩。我会陪你慢慢逛，点一下研究内容，我来帮你读懂它。';
      speak(intro,'idle');
      sessionStorage.setItem('bear-intro','1');
      setTimeout(()=>{ if(message.textContent===intro && !bubble.matches(':focus-within')) dismiss(); },5200);
    }
  } catch { /* Storage disabled. */ }
})();

/* From Uiverse.io by Praashoo7 - https://uiverse.io/Praashoo7/quick-fish-43
MIT License, Copyright (c) Praashoo7 (Prashant) */
(() => {
  function addProjectLinks() {
    const brand = document.querySelector('.site-footer .footer-grid > div:first-child');
    if (!brand) return false;
    if (brand.querySelector('.project-links')) return true;
    brand.insertAdjacentHTML('beforeend', `
      <nav class="project-links" aria-label="项目链接">
        <a href="https://huggingface.co/dycnnnb/deattention" target="_blank" rel="noopener noreferrer" title="Hugging Face 模型">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10"/></svg>模型
        </a>
        <a href="https://huggingface.co/datasets/dycnnnb/deattention" target="_blank" rel="noopener noreferrer" title="Hugging Face 数据集">
          <svg aria-hidden="true" viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0"/></svg>数据集
        </a>
        <a href="https://github.com/dycnnnb/deattention" target="_blank" rel="noopener noreferrer" title="GitHub 源码">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30" width="30px" height="30px" aria-hidden="true" class="project-github">    <path d="M15,3C8.373,3,3,8.373,3,15c0,5.623,3.872,10.328,9.092,11.63C12.036,26.468,12,26.28,12,26.047v-2.051 c-0.487,0-1.303,0-1.508,0c-0.821,0-1.551-0.353-1.905-1.009c-0.393-0.729-0.461-1.844-1.435-2.526 c-0.289-0.227-0.069-0.486,0.264-0.451c0.615,0.174,1.125,0.596,1.605,1.222c0.478,0.627,0.703,0.769,1.596,0.769 c0.433,0,1.081-0.025,1.691-0.121c0.328-0.833,0.895-1.6,1.588-1.962c-3.996-0.411-5.903-2.399-5.903-5.098 c0-1.162,0.495-2.286,1.336-3.233C9.053,10.647,8.706,8.73,9.435,8c1.798,0,2.885,1.166,3.146,1.481C13.477,9.174,14.461,9,15.495,9 c1.036,0,2.024,0.174,2.922,0.483C18.675,9.17,19.763,8,21.565,8c0.732,0.731,0.381,2.656,0.102,3.594 c0.836,0.945,1.328,2.066,1.328,3.226c0,2.697-1.904,4.684-5.894,5.097C18.199,20.49,19,22.1,19,23.313v2.734 c0,0.104-0.023,0.179-0.035,0.268C23.641,24.676,27,20.236,27,15C27,8.373,21.627,3,15,3z"></path></svg>GitHub
        </a>
        <a href="mailto:dycdycedu@outlook.com" title="dycdycedu@outlook.com">
          <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 6 9 7 9-7"/></svg>邮箱
        </a>
      </nav>`);
    return true;
  }
  // Standalone pages insert their footer after loading the shared navigation.
  if (!addProjectLinks()) {
    const observer = new MutationObserver(() => {
      if (addProjectLinks()) observer.disconnect();
    });
    observer.observe(document.body, {childList:true});
  }
})();
