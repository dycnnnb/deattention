'use strict';

/* From Uiverse.io by seyed-mohsen-mousavi - https://uiverse.io/seyed-mohsen-mousavi/heavy-cobra-18
MIT License, Copyright (c) seyed-mohsen-mousavi (SEYED) */
(() => {
  const stack = document.createElement('div');
  stack.className = 'da-errors';
  document.body.append(stack);
  const log = [];
  window.deAttentionErrors = log;
  function report(message) {
    if ([...stack.children].some(card => card.querySelector('small').textContent === message)) return;
    log.push({ time: new Date().toISOString(), message });
    if (log.length > 30) log.shift();
    console.warn('[DeAttention]', message);
    const card = document.createElement('div');
    card.className = 'da-error';
    card.setAttribute('role', 'alert');
    card.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path stroke-linecap="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z"/></svg>
      <div>操作未完成<small></small></div>
      <button type="button" aria-label="关闭错误提示"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M6 18 18 6M6 6l12 12"/></svg></button>`;
    card.querySelector('small').textContent = message;
    card.querySelector('button').onclick = () => card.remove();
    stack.append(card);
    if (stack.childElementCount > 3) stack.firstChild.remove();
    setTimeout(() => { if (!card.matches(':focus-within,:hover')) card.remove(); }, 9000);
  }
  // A single asset failure does not establish that the browser is offline.
  let offlineTimer;
  function checkOffline() {
    if (navigator.onLine || document.hidden || offlineTimer) return;
    offlineTimer = setTimeout(() => {
      offlineTimer = undefined;
      if (!navigator.onLine && !document.hidden) report('网络已断开，请检查连接。');
    }, 3000);
  }
  window.addEventListener('offline', checkOffline);
  window.addEventListener('online', () => {
    clearTimeout(offlineTimer);
    offlineTimer = undefined;
    stack.replaceChildren();
  });
  window.addEventListener('error', e => {
    const node = e.target;
    if (!node?.matches?.('script[src],link[rel~="stylesheet"][href]') ||
        !node.isConnected || node.disabled || node.dataset.optional !== undefined) return;
    const url = new URL(node.src || node.href, location.href);
    if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) return;
    log.push({time:new Date().toISOString(), message:'资源加载失败', path:url.pathname});
    if (log.length > 30) log.shift();
    checkOffline();
    if (node.tagName === 'LINK' && !node.dataset.retried) {
      node.dataset.retried = 'true';
      setTimeout(() => {
        if (node.isConnected && !node.sheet && !node.disabled && node.href === url.href) node.href = url.href;
      }, 1200);
    }
  }, true);
  window.addEventListener('unhandledrejection', e => {
    if (e.reason?.name !== 'AbortError') checkOffline();
  });
})();

(() => {
  const letters = [
    [5, 'M28 8v43M28 36c0-10-5-15-14-15S0 27 0 36s5 15 14 15 14-5 14-15'],
    [43, 'M1 35h27c0-9-5-14-13-14C6 21 0 28 0 36s6 15 15 15c5 0 9-2 12-5'],
    [80, 'M28 21v30m0-15c0-10-5-15-14-15S0 27 0 36s5 15 14 15 14-5 14-15'],
    [116, 'M8 11v30c0 7 3 10 10 10M0 22h19'],
    [144, 'M8 11v30c0 7 3 10 10 10M0 22h19'],
    [173, 'M1 35h27c0-9-5-14-13-14C6 21 0 28 0 36s6 15 15 15c5 0 9-2 12-5'],
    [211, 'M0 51V22m0 10c1-7 7-11 14-11 8 0 13 5 13 13v17'],
    [247, 'M8 11v30c0 7 3 10 10 10M0 22h19'],
    [277, 'M0 23v28m0-41v.1'],
    [292, 'M15 21a15 15 0 1 1 0 30 15 15 0 1 1 0-30'],
    [331, 'M0 51V22m0 10c1-7 7-11 14-11 8 0 13 5 13 13v17'],
  ];
  const word = letters.map(([x, path], i) => {
    const round = i === 9;
    const ink = ['frost', 'pearl', 'mist'][i % 3];
    return `<g transform="translate(${x} 0)"><path class="site-entry-base" d="${path}"/>
      <path class="site-entry-${round ? 'spin' : 'dash'}" pathLength="360" stroke="url(#entry-ink-${round ? 'round' : ink})" d="${path}"/></g>`;
  }).join('');
  const template = document.createElement('template');
  template.innerHTML = `
  <div class="site-entry" id="site-entry" aria-hidden="true" hidden>
    <div class="site-entry-content">
    <svg class="site-entry-word" viewBox="0 0 364 60" aria-label="deattention">
      <defs>
        <linearGradient id="entry-ink-frost" x1="0" x2="0" y1="1" y2="0"><stop stop-color="#aec6cc"/><stop offset="1" stop-color="#fff"/></linearGradient>
        <linearGradient id="entry-ink-pearl" x1="0" x2="0" y1="1" y2="0"><stop stop-color="#c4cbd3"/><stop offset="1" stop-color="#fffdf9"/></linearGradient>
        <linearGradient id="entry-ink-mist" x1="0" x2="0" y1="1" y2="0"><stop stop-color="#b9d4ce"/><stop offset="1" stop-color="#f6fffb"/></linearGradient>
        <linearGradient id="entry-ink-round" gradientUnits="userSpaceOnUse" x1="15" x2="15" y1="51" y2="21">
          <stop stop-color="#a5c2c8"/><stop offset=".66" stop-color="#efffff"/><stop offset="1" stop-color="#fff"/>
          <animateTransform attributeName="gradientTransform" type="rotate" dur="8s" repeatCount="indefinite"
            calcMode="spline" keyTimes="0;.125;.25;.375;.5;.625;.75;.875;1"
            keySplines=".42 0 .58 1;.42 0 .58 1;.42 0 .58 1;.42 0 .58 1;.42 0 .58 1;.42 0 .58 1;.42 0 .58 1;.42 0 .58 1"
            values="0 15 36;-270 15 36;-270 15 36;-540 15 36;-540 15 36;-810 15 36;-810 15 36;-1080 15 36;-1080 15 36"/>
        </linearGradient>
      </defs>
      ${word}
    </svg>
    <div class="domino-spinner"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>
    </div>
  </div>`;
  const entry = template.content.firstElementChild;
  const page = document.body;
  page.prepend(entry);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const storageKey = 'da-navigation-entry';
  const motionKey = 'da-content-motion';
  const explicitMotion = new URLSearchParams(location.search).get('motion');
  let contentMotion = ['on', 'off'].includes(explicitMotion) ? explicitMotion : 'auto';
  try {
    if (['on', 'off', 'auto'].includes(explicitMotion)) sessionStorage.setItem(motionKey, contentMotion);
    else contentMotion = sessionStorage.getItem(motionKey) || 'auto';
  } catch { /* The URL still works when storage is not available. */ }
  document.documentElement.dataset.contentMotion = contentMotion;
  const animateContent = () => contentMotion === 'on' || (contentMotion !== 'off' && !reduced.matches);
  let leaving = false;
  let guard;
  let settle;
  let enteredAt = 0;
  function clearReveal() {
    page.classList.remove('site-revealing', 'site-fade-after-loader', 'site-departing');
  }
  function revealPage(afterLoader = false) {
    if (!animateContent() || document.hidden) return;
    page.classList.toggle('site-fade-after-loader', afterLoader);
    page.classList.add('site-revealing');
  }
  page.addEventListener('animationend', event => {
    if (event.animationName === 'da-page-in') clearReveal();
  });
  function hide() {
    clearTimeout(guard);
    clearTimeout(settle);
    leaving = false;
    entry.hidden = true;
    entry.classList.remove('is-leaving');
  }
  function show(elapsed = 0) {
    clearTimeout(guard);
    clearTimeout(settle);
    entry.classList.remove('is-leaving');
    entry.style.setProperty('--phase', (-350 - elapsed) + 'ms');
    entry.hidden = false;
    if (reduced.matches) entry.querySelector('svg').pauseAnimations?.();
    enteredAt = performance.now();
    guard = setTimeout(hide, 10000);
  }
  entry.addEventListener('animationend', e => {
    if (e.target === entry && entry.classList.contains('is-leaving')) hide();
  });
  // Carry only a pending local navigation, never a loading state across a reload or back navigation.
  let handedOff = false;
  let elapsed = 0;
  try {
    const pending = JSON.parse(sessionStorage.getItem(storageKey));
    sessionStorage.removeItem(storageKey);
    handedOff = pending?.href === location.href && Date.now() - pending.time < 15000;
    if (handedOff) elapsed = Math.max(0, Date.now() - pending.time);
  } catch { /* The current page still works without session storage. */ }
  if (handedOff || (animateContent() && !location.hash && document.readyState !== 'complete')) {
    show(elapsed);
    const finish = () => {
      if (entry.hidden || leaving) return;
      const dismiss = () => {
        if (!animateContent()) hide();
        else {
          revealPage(true);
          entry.classList.add('is-leaving');
        }
      };
      const remaining = animateContent() ? 440 - (performance.now() - enteredAt) : 0;
      if (remaining > 0) settle = setTimeout(dismiss, remaining);
      else dismiss();
    };
    if (document.readyState === 'complete') finish();
    else window.addEventListener('load', finish, { once: true });
  } else revealPage();
  // Only ordinary same-site link clicks get a short departure; keep native anchors and history.
  document.addEventListener('click', e => {
    const link = e.target.closest('a[href]');
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey ||
        link.hasAttribute('download') || (link.target && link.target !== '_self') ||
        link.origin !== location.origin || link.pathname === location.pathname) return;
    if (!animateContent() || leaving) return;
    e.preventDefault();
    leaving = true;
    try { sessionStorage.setItem(storageKey, JSON.stringify({ href: link.href, time: Date.now() })); }
    catch { /* The native navigation does not depend on the animation. */ }
    page.classList.add('site-departing');
    show();
    setTimeout(() => location.assign(link.href), 160);
  });
  window.addEventListener('pageshow', e => {
    if (e.persisted) { hide(); revealPage(); }
  });
  window.addEventListener('pagehide', () => { hide(); clearReveal(); });
  document.addEventListener('keydown', hide);
  document.addEventListener('pointerdown', hide);
  reduced.addEventListener('change', () => {
    if (!reduced.matches) entry.querySelector('svg').unpauseAnimations?.();
    hide();
    clearReveal();
  });
})();
