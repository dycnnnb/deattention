'use strict';

function setupHomeMotion() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const contentMotion = document.documentElement.dataset.contentMotion;
  const animateContent = () => contentMotion === 'on' || (contentMotion !== 'off' && !reduced.matches);
  const keywords = document.querySelector('.hero-word-window');
  const sections = document.querySelectorAll('main > .band > .shell, .site-footer > .shell');
  const nestedGroups = '.motivation-grid, .voices-grid, .rq-list, .footer-grid';
  const blocks = [...sections].flatMap(section =>
    [...section.children].filter(child => !child.matches('noscript')).flatMap(child =>
      child.matches(nestedGroups) ? [...child.children] : [child]));
  const keywordObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
      for (const { target, intersectionRatio } of entries) {
        target.classList.toggle('is-animated', intersectionRatio >= .35);
      }
    }, { threshold: .35 })
    : null;
  const sectionObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        target.classList.toggle('is-in-view', isIntersecting);
      }
    }, { rootMargin: '-75px 0px -48px 0px' })
    : null;
  const footerObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => {
      for (const { target, isIntersecting } of entries) {
        target.classList.toggle('is-in-view', isIntersecting);
      }
    })
    : null;
  function refreshKeywords() {
    const hidden = document.hidden;
    document.documentElement.classList.toggle('motion-background', hidden);
    keywordObserver?.disconnect();
    keywordObserver?.takeRecords();
    keywords?.classList.remove('is-animated');
    if (keywords && !hidden && !reduced.matches) keywordObserver?.observe(keywords);
  }
  function refreshSections() {
    if (!sectionObserver) return;
    sectionObserver.disconnect();
    sectionObserver.takeRecords();
    footerObserver.disconnect();
    footerObserver.takeRecords();
    const enabled = animateContent();
    for (const block of blocks) {
      block.classList.remove('is-in-view');
      block.classList.toggle('section-reveal', enabled);
      if (enabled) (block.closest('.site-footer') ? footerObserver : sectionObserver).observe(block);
    }
  }
  document.addEventListener('visibilitychange', refreshKeywords);
  window.addEventListener('pageshow', event => { if (event.persisted) refreshKeywords(); });
  reduced.addEventListener('change', () => { refreshKeywords(); refreshSections(); });
  refreshKeywords();
  refreshSections();
}

setupHomeMotion();

const privacy = document.querySelector('#privacy');
document.querySelectorAll('[data-privacy]').forEach(trigger => {
  trigger.addEventListener('click', () => privacy?.showModal());
});
privacy?.querySelector('[data-close-privacy]')?.addEventListener('click', () => privacy.close());

const hero = document.querySelector('.hero');
if (hero && matchMedia('(pointer: fine) and (prefers-reduced-motion: no-preference)').matches) {
  hero.addEventListener('pointermove', (event) => {
    const b = hero.getBoundingClientRect();
    hero.style.setProperty('--art-x', `${((event.clientX - b.left) / b.width - 0.5) * -14}px`);
    hero.style.setProperty('--art-y', `${((event.clientY - b.top) / b.height - 0.5) * -14}px`);
  });
  hero.addEventListener('pointerleave', () => {
    hero.style.removeProperty('--art-x');
    hero.style.removeProperty('--art-y');
  });
}

const archiveSearch = document.querySelector('#archive-search');
const archiveList = [...document.querySelectorAll('#archive-list a')];
const archiveEmpty = document.querySelector('#archive-empty');
archiveSearch.addEventListener('input', () => {
  const query = archiveSearch.value.trim().toLowerCase();
  for (const link of archiveList) link.hidden = !link.textContent.toLowerCase().includes(query);
  archiveEmpty.hidden = archiveList.some(link => !link.hidden);
});

const shareFeedback = document.querySelector('#share-feedback');
const feelingsKey = 'deattention:voice-agreement-v1';
let feelings = new Set();
try {
  const stored = JSON.parse(localStorage.getItem(feelingsKey));
  if (Array.isArray(stored)) feelings = new Set(stored.filter(value => ['01', '02', '03'].includes(value)));
} catch { /* Reactions remain available in memory. */ }
for (const button of document.querySelectorAll('[data-agree-voice]')) {
  const id = button.dataset.agreeVoice;
  const render = () => {
    const active = feelings.has(id);
    button.setAttribute('aria-pressed', String(active));
    button.querySelector('span').textContent = active ? '已同感' : '有同感';
  };
  render();
  button.addEventListener('click', () => {
    if (feelings.has(id)) feelings.delete(id);
    else feelings.add(id);
    try { localStorage.setItem(feelingsKey, JSON.stringify([...feelings])); } catch { /* Session still works. */ }
    render();
    shareFeedback.value = feelings.has(id) ? '已标记同感。' : '已取消同感。';
  });
}
for (const toggle of document.querySelectorAll('.voice-discuss')) {
  const card = toggle.closest('figure');
  const endpoint = '/api/comments/' + card.querySelector('[data-agree-voice]').dataset.agreeVoice;
  const panel = document.createElement('div');
  panel.className = 'voice-thread';
  panel.hidden = true;
  panel.innerHTML = '<form><div class="voice-wave"><textarea rows="2" maxlength="300" required></textarea><label></label></div><button>发表</button></form><output></output><ol></ol>';
  card.append(panel);
  const field = panel.querySelector('textarea');
  const label = panel.querySelector('label');
  label.htmlFor = field.id = 'comment-' + card.querySelector('[data-agree-voice]').dataset.agreeVoice;
  Array.from('写下公开评论').forEach((letter, index) => {
    const span = document.createElement('span');
    span.style.transitionDelay = index * 50 + 'ms';
    span.textContent = letter;
    label.append(span);
  });
  const list = panel.querySelector('ol');
  const status = panel.querySelector('output');
  const send = panel.querySelector('button');
  let revision = 0;
  function render(rows) {
    list.replaceChildren(...rows.map(({body}) => {
      const row = document.createElement('li');
      row.textContent = body;
      return row;
    }));
  }
  toggle.onclick = async () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (panel.hidden || send.disabled) return;
    field.focus();
    const id = ++revision;
    status.textContent = '正在加载评论…';
    try {
      const response = await fetch(endpoint, {cache:'no-store', signal:AbortSignal.timeout(12000)});
      if (!response.ok) throw Error();
      const rows = await response.json();
      if (revision !== id) return;
      render(rows);
      status.textContent = rows.length ? '' : '暂无评论';
    } catch {
      if (revision === id) status.textContent = '评论加载失败，请重新展开';
    }
  };
  panel.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    const body = field.value.trim();
    if (!body || send.disabled) return field.focus();
    revision++;
    send.disabled = field.readOnly = true;
    status.textContent = '正在发表…';
    try {
      const response = await fetch(endpoint, {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({body}), signal:AbortSignal.timeout(15000)
      });
      if (response.status === 429) {
        status.textContent = '发表太频繁，请稍后重试';
        return;
      }
      if (response.status !== 201) throw Error();
      const row = document.createElement('li');
      row.textContent = (await response.json()).body;
      list.prepend(row);
      list.scrollTop = 0;
      field.value = '';
      status.textContent = '已公开发表';
    } catch { status.textContent = '未确认发表结果，请重新展开查看'; }
    finally { send.disabled = field.readOnly = false; }
  };
}

const header = document.querySelector('.masthead');
const sections = [...document.querySelectorAll('.main-nav a[href^="#"], .nav-archive')]
  .map(link => ({link, section: document.querySelector(link.hash)}))
  .filter(item => item.section);
function syncNavigation() {
  const line = header.getBoundingClientRect().bottom + innerHeight * .2;
  const current = sections.findLast(item => item.section.getBoundingClientRect().top <= line);
  for (const item of sections) {
    if (item === current) item.link.setAttribute('aria-current', 'location');
    else item.link.removeAttribute('aria-current');
  }
}
for (const event of ['scroll', 'resize', 'pageshow', 'hashchange']) {
  window.addEventListener(event, syncNavigation, {passive:true});
}
syncNavigation();

const modelToggle = document.querySelector('#model-details-toggle');
modelToggle.addEventListener('click', () => {
  const open = modelToggle.closest('.model-slot').classList.toggle('is-open');
  modelToggle.setAttribute('aria-pressed', String(open));
});

function setupHistory() {
  const stepper = document.querySelector('.history-stepper');
  const steps = [...stepper.querySelectorAll('.history-step')];
  const controls = stepper.querySelector('.history-controls');
  const previous = stepper.querySelector('.history-prev');
  const next = stepper.querySelector('.history-next');
  const status = stepper.querySelector('#history-status');
  let current = 0;

  const select = (index, announce) => {
    if (index < 0 || index >= steps.length) return;
    const focused = document.activeElement;
    current = index;
    steps.forEach((step, i) => {
      const selected = i === current;
      const button = step.querySelector('.history-select');
      step.classList.toggle('is-current', selected);
      step.classList.toggle('is-past', i < current);
      button.setAttribute('aria-expanded', String(selected));
      if (selected) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
      step.querySelector('.history-detail').hidden = !selected;
    });
    previous.disabled = current === 0;
    next.disabled = current === steps.length - 1;
    const active = steps[current];
    if ((focused === previous && previous.disabled) || (focused === next && next.disabled)) {
      active.querySelector('.history-select').focus({ preventScroll: true });
    }
    if (announce) status.value = active.querySelector('.history-step-label').textContent.trim();
  };

  steps.forEach((step, i) => {
    const button = step.querySelector('.history-select');
    button.disabled = false;
    button.addEventListener('click', () => select(i, true));
  });
  previous.addEventListener('click', () => select(current - 1, true));
  next.addEventListener('click', () => select(current + 1, true));
  controls.hidden = false;
  select(0, false);
}

setupHistory();

function setupGazeDemo() {
  const mediaBase = new URL(document.documentElement.dataset.mediaBase, document.baseURI);
  const $ = (id) => document.getElementById(id);
  const video = $('demo-video');
  const buttons = [...document.querySelectorAll('[data-clip]')];
  const deck = document.querySelector('.gaze-deck');
  const orbitToggle = $('orbit-toggle');
  const orbitOpen = $('orbit-open');
  const [spinPause, spinPlay] = orbitToggle.querySelectorAll('path');
  const playback = $('demo-playback');
  const stage = $('demo-stage');
  const status = $('demo-status');
  const empty = $('demo-empty');
  const loading = $('demo-loading');
  const message = $('demo-message');
  const play = $('demo-play');
  const seek = $('demo-seek');
  const timer = $('demo-time');
  const reset = $('demo-reset');
  const retry = $('demo-retry');
  const [playIcon, pauseIcon] = play.querySelectorAll('path');
  let choice = null;
  let ready = false;
  let operation = null;
  let angle = 0;
  let autoRotate = true;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const orbitDuration = 20000;
  const panelStep = 360 / buttons.length;
  const wrap = (value, count) => ((value % count) + count) % count;
  const centeredIndex = () => wrap(Math.round(-angle / panelStep), buttons.length);
  const spinning = () => deck.classList.contains('is-spinning');

  function updateOrbitControls() {
    const running = spinning();
    const label = running ? '暂停旋转' : '继续旋转';
    orbitToggle.setAttribute('aria-label', label);
    orbitToggle.title = label;
    orbitToggle.disabled = reducedMotion.matches;
    spinPause.toggleAttribute('hidden', !running);
    spinPlay.toggleAttribute('hidden', running);
    orbitOpen.disabled = Boolean(choice);
  }

  function freezeOrbit() {
    if (!spinning()) return;
    const rotation = deck.getAnimations().find(animation => animation.animationName === 'da-gaze-rotation');
    const elapsed = Number(rotation?.currentTime ?? 0);
    angle += 360 * (elapsed % orbitDuration) / orbitDuration;
    deck.style.setProperty('--gaze-angle', `${angle}deg`);
    deck.classList.remove('is-spinning');
  }

  function centerPanel(index) {
    freezeOrbit();
    // Use the shortest turn so moving from 10 to 01 does not sweep the full ring.
    angle += wrap(-index * panelStep - angle + 180, 360) - 180;
    deck.style.setProperty('--gaze-angle', `${angle}deg`);
  }

  const timestamp = (time) => {
    const seconds = Number.isFinite(time) ? Math.floor(time) : 0;
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };

  function updateTransport() {
    const playing = ready && !video.paused && !video.ended;
    const description = playing ? '暂停' : '播放';
    playIcon.toggleAttribute('hidden', playing);
    pauseIcon.toggleAttribute('hidden', !playing);
    play.setAttribute('aria-label', description);
    play.title = description;
    seek.max = ready ? String(video.duration) : '1';
    seek.value = ready ? String(video.currentTime) : '0';
    const time = timestamp(ready ? video.currentTime : 0);
    const duration = timestamp(ready ? video.duration : 0);
    timer.textContent = `${time} / ${duration}`;
    seek.setAttribute('aria-valuetext', `${time}，总时长 ${duration}`);
  }

  function show(state) {
    ready = state === 'ready';
    const busy = state === 'loading';
    const error = state === 'error';
    playback.hidden = !choice;
    video.hidden = !ready;
    loading.hidden = !busy;
    empty.hidden = !error;
    stage.setAttribute('aria-busy', String(busy));
    message.textContent = error ? '样本暂时无法读取。' : '';
    status.textContent = busy ? '正在读取' : ready ? `${choice.getAttribute('aria-label')} · 预测注视` : error ? '读取失败' : '10 / 预测注视样本';
    play.disabled = seek.disabled = !ready;
    reset.disabled = !choice;
    deck.classList.toggle('is-viewing', Boolean(choice));
    for (const button of buttons) {
      const selected = button === choice;
      button.hidden = selected;
      button.setAttribute('aria-pressed', String(selected));
      button.closest('.gaze-card').classList.toggle('is-selected', selected);
    }
    updateOrbitControls();
    updateTransport();
  }

  function clearClip() {
    operation?.abort();
    operation = null;
    ready = false;
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  function waitForClip(src, signal) {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        video.removeEventListener('loadeddata', loaded);
        video.removeEventListener('error', failed);
        signal.removeEventListener('abort', cancelled);
      };
      const loaded = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new Error('Sample unavailable')); };
      const cancelled = () => { cleanup(); reject(new DOMException('Cancelled', 'AbortError')); };
      const timeout = setTimeout(failed, 12000);
      video.addEventListener('loadeddata', loaded);
      video.addEventListener('error', failed);
      signal.addEventListener('abort', cancelled, { once: true });
      video.preload = 'auto';
      video.src = src;
      video.load();
    });
  }

  async function selectClip(button) {
    if (choice === button && (ready || operation)) return;
    clearClip();
    choice = button;
    centerPanel(buttons.indexOf(button));
    const card = button.closest('.gaze-card');
    card.querySelector('.gaze-card-media').append(playback);
    show('loading');
    reset.focus({ preventScroll: true });
    const controller = new AbortController();
    operation = controller;
    try {
      await waitForClip(new URL(`video-${button.dataset.clip}-gaze.mp4`, mediaBase).href, controller.signal);
      if (operation !== controller) return;
      if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) throw new Error('Invalid sample');
      operation = null;
      show('ready');
      if (document.activeElement === reset) play.focus({ preventScroll: true });
    } catch {
      if (operation !== controller) return;
      clearClip();
      show('error');
      if (document.activeElement === reset) retry.focus({ preventScroll: true });
    }
  }

  function closeClip() {
    clearClip();
    choice = null;
    show('empty');
  }

  function resumeOrbit() {
    if (autoRotate && !choice && !reducedMotion.matches) deck.classList.add('is-spinning');
    updateOrbitControls();
  }

  for (const [id, direction] of [['orbit-prev', -1], ['orbit-next', 1]]) {
    $(id).addEventListener('click', () => {
      autoRotate = false;
      freezeOrbit();
      centerPanel(wrap(centeredIndex() + direction, buttons.length));
      closeClip();
    });
  }
  orbitToggle.addEventListener('click', () => {
    autoRotate = !spinning();
    if (autoRotate) closeClip();
    else freezeOrbit();
    resumeOrbit();
  });
  orbitOpen.addEventListener('click', () => {
    freezeOrbit();
    selectClip(buttons[centeredIndex()]);
  });
  reducedMotion.addEventListener('change', () => {
    if (reducedMotion.matches) freezeOrbit();
    resumeOrbit();
  });
  for (const button of buttons) {
    const poster = button.querySelector('img');
    poster.src = new URL(poster.dataset.poster, mediaBase).href;
    button.closest('.gaze-card').style.setProperty('--gaze-poster', `url(${JSON.stringify(poster.src)})`);
    button.addEventListener('click', () => selectClip(button));
  }
  retry.addEventListener('click', () => { if (choice) selectClip(choice); });
  play.addEventListener('click', async () => {
    if (!ready) return;
    if (!video.paused) return video.pause();
    try { await video.play(); }
    catch (error) {
      if (error.name !== 'AbortError' && ready) status.textContent = '暂时无法播放，请重试';
    }
  });
  seek.addEventListener('input', () => { if (ready) video.currentTime = Number(seek.value); });
  reset.addEventListener('click', () => {
    const previousChoice = choice;
    closeClip();
    resumeOrbit();
    (spinning() ? orbitOpen : previousChoice)?.focus({ preventScroll: true });
  });
  for (const event of ['play', 'pause', 'timeupdate', 'ended']) video.addEventListener(event, updateTransport);
  video.addEventListener('error', () => {
    if (!ready) return;
    clearClip();
    show('error');
  });
  resumeOrbit();
}

if (document.documentElement.dataset.samples === 'enabled') {
  const demo = document.querySelector('#demo');
  if (demo && 'IntersectionObserver' in window) {
    const nearby = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      nearby.disconnect();
      setupGazeDemo();
    }, {rootMargin: '200px'});
    nearby.observe(demo);
  } else setupGazeDemo();
}
