import './like.mjs';
import { breakInterval, move, newSession, nextDecision, recommendationInput, recordPlayback, samples } from './session.mjs';
import { swipeDirection, wheelDirection } from './gestures.mjs';
import { recommendPath, researchRecommendPath } from './recommend-api.mjs';

const get = id => document.getElementById(`feed-${id}`);
const mode = document.documentElement.dataset.samples;
const vpsPool = document.documentElement.dataset.poolSource === 'vps';
const sessionEngine = 'session-state-logit-v1';
const categoryNames = {
  food: '美食', pets: '宠物', city: '城市', travel: '旅行', sports: '运动',
  nature: '自然', tech: '科技', dance: '舞蹈', education: '教育', comedy: '喜剧',
};
if (mode === 'enabled') init(samples);
else if (mode === 'research') loadResearch();
else get('unavailable').hidden = false;

async function loadResearch() {
  const unavailable = get('unavailable');
  const message = unavailable.querySelector('h2');
  message.textContent = vpsPool ? '正在读取 VPS 原片推荐池' : '正在读取清华 ShortVideo 原片清单';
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
  if (engine !== sessionEngine || !Array.isArray(clips) || clips.length > 400 ||
      clips.length < catalog.length || !clips.every(clip => Number.isSafeInteger(clip?.id) &&
        typeof clip.category === 'string' && Number.isFinite(clip.duration) && clip.duration > 0) ||
      new Set(clips.map(clip => clip.id)).size !== clips.length ||
      !catalog.every(clip => clips.some(item => item.id === clip.id))) {
    throw new Error('Invalid catalog update');
  }
  return clips;
}

function init(catalog, originals = false, model = false) {
  const layout = get('layout');
  const media = get('media');
  const stage = get('stage');
  const play = get('play');
  const start = get('start');
  const mute = get('mute');
  const immersive = get('immersive');
  const like = get('like');
  const prev = get('prev');
  const next = get('next');
  const error = get('error');
  const buffer = get('buffer');
  const dialog = get('break');
  const reminder = get('break-toggle');
  const engine = get('engine');
  const flow = get('flow');
  const trace = get('trace');
  const endpoint = originals ? researchRecommendPath : recommendPath;
  let session = newSession(catalog);
  let video;
  let muted = true;
  let wanted = false;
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
  const socialKey = `deattention:video-reactions:${originals ? (vpsPool ? 'vps' : 'originals') : 'demo'}`;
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
  }
  function showReactions() {
    const { id } = current();
    like.checked = reactions.likes.has(String(id));
  }
  if (originals) get('provenance').textContent = model ? '授权视频 · 原始帧率' :
    vpsPool ? 'VPS 研究原片 · 保留原始帧率' : '清华 ShortVideo · 研究原片 · 仅本机预览';
  if (model) get('privacy').textContent = '只发送推荐所需的样本编号、播放时长、曝光间隔和快划信号，不保存服务端观看记录。';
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
    get('category').textContent = categoryLabel(current());
    get('elapsed').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    get('watched').textContent = session.watched.size;
    get('switches').textContent = session.switches;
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
    start.hidden = Boolean(request) || wanted || !error.hidden;
    const muteLabel = muted ? '取消静音' : '静音';
    mute.title = mute.ariaLabel = muteLabel;
    mute.querySelector('path:nth-child(2)').toggleAttribute('hidden', !muted);
    mute.querySelector('path:last-child').toggleAttribute('hidden', muted);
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
      server: [scored ? '模型结果' : '后端结果', `${scored ? '会话模型' : '规则 v1'} · 后端已选 ${id}`, `样本 ${id}`],
      fallback: ['本地回退', `后端暂不可用 · 浏览器已选 ${id}`, `样本 ${id}`],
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
      count > 0 ? '已排除历史样本 · 候选就绪' : '当前候选已展示');

    const branch = !result ? '' : scored || ['quick', 'category'].includes(result.rule) ? 'diverse' : 'order';
    if (flow.dataset.branch !== branch) flow.dataset.branch = branch;
    write(get('rule-label'), result ? '命中规则' : '规则分流');
    for (const [key, label] of (scored ? [['order', '规则基线'], ['diverse', '会话模型']] :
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
    if (result) write(trace, scored ? `预测继续观看分数 ${result.score.toFixed(3)} · 在未展示候选中最高` :
      result.rule === 'quick' ? '连续快速划走，优先换类。' : reasons[result.rule]);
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
    if (session.elapsed >= breakAt) {
      breakAt = Infinity;
      pause();
      dialog.showModal();
    }
    update();
  }

  function clearWait() {
    clearTimeout(timeout);
    buffer.hidden = true;
  }

  function pause() {
    wanted = false;
    stopClock();
    clearWait();
    video?.pause();
    update();
  }

  function fail(message) {
    session.failed.add(current().id);
    const playerFocused = document.activeElement === play || document.activeElement === start;
    get('error-message').textContent = message;
    error.hidden = false;
    pause();
    if (playerFocused) get('retry').focus({ preventScroll: true });
  }

  function waitForClip(clip) {
    if (!wanted || !buffer.hidden) return;
    buffer.hidden = false;
    timeout = setTimeout(() => {
      if (video === clip && wanted) fail('视频载入超时');
    }, 15_000);
  }

  function playClip() {
    if (!error.hidden || !video) return;
    const clip = video;
    wanted = true;
    if (document.activeElement === start) play.focus({ preventScroll: true });
    waitForClip(clip);
    update();
    clip.play().catch(reason => {
      if (clip !== video || !wanted) return;
      if (reason.name === 'NotAllowedError' || reason.name === 'AbortError') pause();
      else fail('此视频无法播放');
    });
  }

  function loadClip(autoplay, from = null) {
    pause();
    if (video) {
      video.removeAttribute('src');
      video.load();
    }
    error.hidden = true;
    const sample = current();
    const startedAt = performance.now();
    const gapMs = from === null ? 0 : Math.round(startedAt - from);
    if (gapMs > 300_000) exposureHistory = [];
    exposure = { id: sample.id, startedAt, watchMs: 0, gapMs: gapMs > 300_000 ? 0 : gapMs };
    const clip = document.createElement('video');
    video = clip;
    clip.playsInline = true;
    clip.muted = muted;
    clip.preload = 'metadata';
    if (!originals) clip.poster = `../web/media/poster-${sample.id}.webp`;
    clip.setAttribute('aria-label', `研究样本 ${idLabel(sample)}，${categoryLabel(sample)}`);
    function on(event, handler) {
      clip.addEventListener(event, () => {
        if (clip === video) handler();
      });
    }
    on('playing', () => {
      if (!wanted || document.hidden) return pause();
      clearWait();
      session.failed.delete(sample.id);
      if (playingSince === null) {
        recordPlayback(session, 0);
        playingSince = performance.now();
        interval = setInterval(tick, 250);
      }
      update();
    });
    for (const event of ['waiting', 'seeking']) on(event, () => {
      stopClock();
      waitForClip(clip);
    });
    on('ended', pause);
    on('pause', () => { if (clip.paused) pause(); });
    on('error', () => fail('此视频暂时无法载入'));
    clip.src = originals ? `/__research/video/${sample.id}.mp4` : `../web/media/video-${sample.id}-gaze.mp4`;
    media.replaceChildren(clip);
    showReactions();
    get('selection').textContent = `已选样本 ${idLabel(sample)}，${categoryLabel(sample)}`;
    update();
    if (autoplay) playClip();
  }

  async function backendDecision(job, input) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: vpsPool ? 'same-origin' : 'omit',
      body: JSON.stringify(input),
      signal: AbortSignal.any([job.signal, AbortSignal.timeout(vpsPool ? 12000 : 2500)]),
    });
    if (!response.ok) throw new Error('Recommendation unavailable');
    const { engine: revision, nextId, rule, candidates, pool, quickSkips, score } = await response.json();
    if (model && pool > catalog.length) {
      const fresh = await refreshLicensedCatalog(catalog, AbortSignal.any([job.signal, AbortSignal.timeout(10000)]));
      if (fresh.length > catalog.length) catalog = session.catalog = fresh;
    }
    const clip = catalog.find(({ id }) => id === nextId);
    const validModel = model && revision === sessionEngine && rule === 'model' && Number.isFinite(score) && score >= 0 && score <= 1;
    const validRules = revision === 'session-rules-v1' && ['order', 'quick', 'category', 'fallback'].includes(rule);
    const validPool = model ? Number.isSafeInteger(pool) && pool <= catalog.length : pool === catalog.length;
    if ((!validModel && !validRules) || !clip || input.shown.includes(nextId) || !validPool ||
        candidates !== pool - input.shown.length || quickSkips !== (input.quick ? input.streak + 1 : 0)) {
      throw new Error('Invalid recommendation');
    }
    return { clip, rule, remaining: candidates, quickSkips, source: 'server', engine: revision, score };
  }

  async function change(direction) {
    if (request || finished || dialog.open || (direction < 0 ? prev.disabled : next.disabled)) return;
    const focused = document.activeElement;
    account();
    const wasPlaying = wanted || video.ended;
    pause();
    failedRecommendation = false;
    let decision = direction > 0 ? nextDecision(session) : undefined;
    if (decision?.clip && decision.rule !== 'history') {
      replayed = false;
      const job = new AbortController();
      const input = recommendationInput(session);
      if (model && !session.failed.has(current().id)) {
        const gapMs = Math.round(performance.now() - exposure.startedAt);
        if (gapMs <= 300_000) {
          const { id, watchMs, gapMs: priorGap } = exposure;
          input.history = [...exposureHistory, { id, watchMs: Math.min(gapMs, Math.round(watchMs)), gapMs: priorGap }].slice(-5);
          input.gapMs = gapMs;
        }
      }
      lastInput = { ...input, from: current() };
      request = job;
      update();
      try {
        decision = await backendDecision(job, input);
      } catch {
        if (vpsPool) {
          if (request !== job) return;
          request = undefined;
          failedRecommendation = true;
          if (wasPlaying && !document.hidden) playClip();
          else update();
          return;
        }
        decision = { ...decision, source: 'fallback' };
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
    if (!move(session, direction, decision)) return;
    loadClip(wasPlaying && !document.hidden, exposureHistory.length ? exposure.startedAt : null);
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
      if (request || document.hidden || catalog.length >= 400) return;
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
    cancelRecommendation();
    lastInput = undefined;
    exposureHistory = [];
    lastDecision = undefined;
    replayed = false;
    failedRecommendation = false;
    pause();
    finished = false;
    session = newSession(catalog);
    breakAt = reminder.checked ? breakInterval : Infinity;
    loadClip(!document.hidden);
  }

  function togglePlay() {
    if (request) return;
    if (finished) reset();
    else if (wanted) pause();
    else playClip();
  }

  function setImmersive(active) {
    layout.toggleAttribute('data-immersive', active);
    immersive.setAttribute('aria-pressed', String(active));
    immersive.title = active ? '退出沉浸模式' : '进入沉浸模式';
    immersive.querySelector('path:first-child').toggleAttribute('hidden', active);
    immersive.querySelector('path:last-child').toggleAttribute('hidden', !active);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  play.addEventListener('click', togglePlay);
  immersive.addEventListener('click', () => setImmersive(!layout.hasAttribute('data-immersive')));
  like.addEventListener('change', () => setReaction('likes', String(current().id), like.checked));
  mute.addEventListener('click', () => {
    video.muted = muted = !muted;
    update();
  });
  prev.addEventListener('click', () => change(-1));
  next.addEventListener('click', () => change(1));
  get('retry').addEventListener('click', () => {
    exposureHistory = [];
    loadClip(true);
    play.focus({ preventScroll: true });
  });
  get('reset').addEventListener('click', () => reset());
  reminder.addEventListener('change', () => {
    account();
    breakAt = reminder.checked ? session.elapsed + breakInterval : Infinity;
  });
  get('leave').addEventListener('click', () => {
    finished = true;
    dialog.close();
    update();
    play.focus({ preventScroll: true });
  });
  get('continue').addEventListener('click', () => {
    scheduleBreak();
    dialog.close();
    playClip();
  });
  function scheduleBreak() {
    breakAt = reminder.checked ? session.elapsed + breakInterval : Infinity;
  }
  dialog.addEventListener('cancel', scheduleBreak);

  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('pagehide', () => { cancelRecommendation(); pause(); });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || dialog.open || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key === 'Escape' && layout.hasAttribute('data-immersive')) {
      setImmersive(false);
      immersive.focus({ preventScroll: true });
      return;
    }
    if (event.target !== document.body && event.target !== document.getElementById('feed') && !stage.closest('figure').contains(event.target)) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    if (!event.repeat) change(event.key === 'ArrowDown' ? 1 : -1);
  });

  const wheelStep = wheelDirection();
  stage.addEventListener('wheel', event => {
    if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    event.preventDefault();
    const step = wheelStep(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1), performance.now());
    if (step) change(step);
  }, { passive: false });

  let gesture;
  let swipedAt = -Infinity;
  start.addEventListener('click', event => {
    if (!event.detail || performance.now() - swipedAt >= 350) togglePlay();
  });
  stage.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || !error.hidden) return;
    gesture = event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  });
  stage.addEventListener('pointercancel', () => { gesture = null; });
  stage.addEventListener('pointerup', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const step = swipeDirection(event.clientX - gesture.x, event.clientY - gesture.y, stage.clientHeight);
    gesture = null;
    if (step) {
      swipedAt = performance.now();
      change(step);
    }
  });
  stage.addEventListener('click', event => {
    if (performance.now() - swipedAt < 350 || event.target.closest('button') || !error.hidden) return;
    togglePlay();
  });

  const mobile = matchMedia('(max-width: 720px)');
  function setMonitor() { get('monitor').open = !mobile.matches; }
  mobile.addEventListener('change', setMonitor);
  setMonitor();
  layout.hidden = false;
  loadClip(!document.hidden);
}
