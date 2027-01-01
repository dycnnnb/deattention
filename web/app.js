import { paintIcon } from './icons.js';

const $ = (selector) => document.querySelector(selector);
const records = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 57222, 92971].map((id) => ({
  id,
  label: `片段 ${String(id).padStart(2, '0')}`,
  url: `./media/video-${id}-gaze.mp4`,
  poster: `./media/poster-${id}.webp`,
}));
const clips = $('#clip-list');
const video = { a: $('#video-a'), b: $('#video-b') };
const selected = { a: records[0], b: records[1] };
const seek = $('#seek');
const player = $('#player');
let compare = false;
let target = 'a';
let muted = true;
let playing = false;
let playbackRequest = 0;

document.querySelectorAll('[data-icon]').forEach((element) => paintIcon(element));

function makeClip(record) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'clip';
  button.innerHTML = '<span class="thumbnail"><span data-icon="film"></span></span><span class="clip-text"><strong></strong><small></small></span><span class="clip-marker" aria-hidden="true"></span>';
  paintIcon(button.querySelector('[data-icon]'));
  const thumbnail = document.createElement('img');
  thumbnail.loading = 'lazy';
  thumbnail.alt = '';
  thumbnail.addEventListener('error', () => thumbnail.remove());
  thumbnail.src = record.poster;
  button.querySelector('.thumbnail').append(thumbnail);
  button.querySelector('strong').textContent = record.label;
  button.querySelector('small').textContent = `ID ${record.id}`;
  button.addEventListener('click', () => select(record));
  clips.append(button);
  return button;
}

const buttons = records.map(makeClip);
const empty = document.createElement('p');
empty.className = 'empty';
empty.textContent = '没有匹配的片段';
empty.hidden = true;
clips.append(empty);

function formatTime(seconds) {
  const time = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(time / 60)}:${String(time % 60).padStart(2, '0')}`;
}

function durationOf(media) {
  return Number.isFinite(media.duration) ? media.duration : 0;
}

function length() {
  return compare ? Math.min(durationOf(video.a), durationOf(video.b)) : durationOf(video.a);
}

function updateTime() {
  const total = length();
  const current = total ? Math.min(video.a.currentTime, total) : 0;
  seek.max = String(total || 1);
  seek.value = String(current);
  seek.disabled = !total;
  seek.style.setProperty('--progress', `${total ? current / total * 100 : 0}%`);
  seek.setAttribute('aria-valuetext', `${formatTime(current)} / ${formatTime(total)}`);
  $('#time-now').textContent = formatTime(current);
  $('#time-total').textContent = formatTime(total);
  $('#inspector-duration').textContent = total ? `${total.toFixed(1)} 秒` : '–';
}

function renderSelection() {
  buttons.forEach((button, index) => {
    const record = records[index];
    const isA = record === selected.a;
    const isB = compare && record === selected.b;
    button.classList.toggle('is-current', isA || isB);
    button.setAttribute('aria-pressed', String((target === 'a' && isA) || (target === 'b' && isB)));
    button.querySelector('.clip-marker').textContent = isA ? (compare ? 'A' : '●') : isB ? 'B' : '';
  });
  $('#active-title').textContent = compare ? `${selected.a.label} / ${selected.b.label}` : selected.a.label;
  $('#inspector-clip').textContent = compare ? `${selected.a.id} / ${selected.b.id}` : selected.a.label;
  $('#duration-name').textContent = compare ? '同步时长' : '片段时长';
  $('#label-a').textContent = `A · ${selected.a.id}`;
  $('#label-b').textContent = `B · ${selected.b.id}`;
  document.querySelectorAll('[data-target]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.target === target)));
  updateDimensions();
}

function updateDimensions() {
  const focus = video[target];
  $('#dimensions').textContent = focus.videoWidth ? `${focus.videoWidth} × ${focus.videoHeight}` : '–';
}

function drawPlaying() {
  const label = playing ? '暂停' : '播放';
  const button = $('#play');
  button.setAttribute('aria-label', label);
  button.title = label;
  paintIcon(button.querySelector('[data-icon]'), playing ? 'pause' : 'play');
  $('#stage-play').hidden = playing || Boolean(video.a.error || (compare && video.b.error));
}

function pause() {
  playbackRequest++;
  playing = false;
  video.a.pause();
  video.b.pause();
  drawPlaying();
}

function seekTo(time) {
  const at = Math.min(Math.max(time, 0), length());
  if (durationOf(video.a)) video.a.currentTime = at;
  if (compare && durationOf(video.b)) video.b.currentTime = at;
  updateTime();
}

async function play() {
  if (video.a.error || (compare && video.b.error)) return;
  if (length() && video.a.currentTime >= length() - 0.035) seekTo(0);
  const request = ++playbackRequest;
  playing = true;
  drawPlaying();
  try {
    await Promise.all(compare ? [video.a.play(), video.b.play()] : [video.a.play()]);
  } catch {
    if (request === playbackRequest) pause();
  }
}

function togglePlay() {
  if (playing) pause(); else void play();
}

function load(which, record) {
  const element = video[which];
  if (element.getAttribute('src') === record.url) return;
  $(`#status-${which}`).hidden = true;
  element.poster = record.poster;
  element.src = record.url;
  element.load();
}

function select(record) {
  if (selected[target] === record) return;
  const other = target === 'a' ? 'b' : 'a';
  if (compare && selected[other] === record) {
    [selected.a, selected.b] = [selected.b, selected.a];
  } else {
    selected[target] = record;
  }
  pause();
  load('a', selected.a);
  if (compare) load('b', selected.b);
  seekTo(0);
  renderSelection();
  drawPlaying();
}

function setCompare(value) {
  if (value === compare) return;
  compare = value;
  pause();
  target = 'a';
  if (compare) {
    if (selected.a === selected.b) selected.b = records[(records.indexOf(selected.a) + 1) % records.length];
    load('b', selected.b);
  }
  seekTo(0);
  $('#stage').classList.toggle('is-compare', compare);
  $('#lane-b').hidden = !compare;
  $('#slot-switch').hidden = !compare;
  $('#single').setAttribute('aria-pressed', String(!compare));
  $('#compare').setAttribute('aria-pressed', String(compare));
  renderSelection();
  drawPlaying();
}

function stepClip(direction) {
  const visible = records.filter((_, index) => !buttons[index].hidden);
  if (!visible.length) return;
  const index = visible.indexOf(selected[target]);
  const next = index === -1 ? (direction > 0 ? 0 : visible.length - 1) : (index + direction + visible.length) % visible.length;
  select(visible[next]);
  if (clips.scrollHeight > clips.clientHeight) buttons[records.indexOf(visible[next])].scrollIntoView({ block: 'nearest' });
}

for (const [slot, element] of Object.entries(video)) {
  element.addEventListener('loadedmetadata', () => {
    updateTime();
    updateDimensions();
    drawPlaying();
  });
  element.addEventListener('error', () => {
    const status = $(`#status-${slot}`);
    status.textContent = '这个片段无法播放，请切换到其他片段。';
    status.hidden = false;
    pause();
  });
  element.addEventListener('ended', pause);
  element.addEventListener('click', togglePlay);
}
video.a.addEventListener('timeupdate', () => {
  const total = length();
  if (playing && compare && total) {
    if (video.a.currentTime >= total - 0.045 || video.b.ended) {
      pause();
      seekTo(total);
    } else if (!video.a.seeking && !video.b.seeking && Math.abs(video.b.currentTime - video.a.currentTime) > 0.24) {
      video.b.currentTime = video.a.currentTime;
    }
  }
  updateTime();
});
video.b.addEventListener('ended', () => { if (compare) seekTo(length()); });

$('#search').addEventListener('input', (event) => {
  const query = event.target.value.trim().toLowerCase();
  let count = 0;
  buttons.forEach((button, index) => {
    const record = records[index];
    button.hidden = !`${record.label} id ${record.id}`.toLowerCase().includes(query);
    if (!button.hidden) count++;
  });
  empty.hidden = count !== 0;
  $('#clip-count').textContent = String(count);
});
$('#single').addEventListener('click', () => setCompare(false));
$('#compare').addEventListener('click', () => setCompare(true));
document.querySelectorAll('[data-target]').forEach((button) => button.addEventListener('click', () => {
  target = button.dataset.target;
  renderSelection();
}));
$('#back').addEventListener('click', () => stepClip(-1));
$('#next').addEventListener('click', () => stepClip(1));
$('#play').addEventListener('click', togglePlay);
$('#stage-play').addEventListener('click', togglePlay);
seek.addEventListener('input', (event) => seekTo(Number(event.target.value)));
$('#speed').addEventListener('change', (event) => {
  video.a.playbackRate = video.b.playbackRate = Number(event.target.value);
});
$('#mute').addEventListener('click', () => {
  muted = !muted;
  video.a.muted = muted;
  video.b.muted = true;
  const button = $('#mute');
  const label = muted ? '取消静音' : '静音';
  button.setAttribute('aria-label', label);
  button.title = label;
  paintIcon(button.querySelector('[data-icon]'), muted ? 'volumeOff' : 'volume');
});

function updateFullscreen() {
  const expanded = document.fullscreenElement === player || player.classList.contains('fullscreen-fallback');
  const button = $('#fullscreen');
  const label = expanded ? '退出全屏' : '进入全屏';
  button.title = label;
  button.setAttribute('aria-label', label);
  paintIcon(button.querySelector('[data-icon]'), expanded ? 'minimize' : 'maximize');
}
$('#fullscreen').addEventListener('click', async () => {
  if (document.fullscreenElement === player) {
    await document.exitFullscreen();
  } else if (player.classList.contains('fullscreen-fallback')) {
    player.classList.remove('fullscreen-fallback');
  } else {
    try {
      if (!player.requestFullscreen) throw new Error('Fullscreen unavailable');
      await player.requestFullscreen();
    } catch {
      player.classList.add('fullscreen-fallback');
    }
  }
  updateFullscreen();
});
document.addEventListener('fullscreenchange', updateFullscreen);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && player.classList.contains('fullscreen-fallback')) {
    player.classList.remove('fullscreen-fallback');
    updateFullscreen();
  }
  if (!player.contains(document.activeElement) || event.target.closest('button, input, select, a')) return;
  if (event.code === 'Space') { event.preventDefault(); togglePlay(); }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    seekTo(video.a.currentTime + (event.key === 'ArrowLeft' ? -5 : 5));
  }
});

function route() {
  const research = location.hash === '#research';
  $('#research').hidden = !research;
  $('#studio').hidden = research;
  if (research) pause();
  document.querySelectorAll('.nav-link').forEach((link) => {
    if (link.hash === (research ? '#research' : '#studio')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  document.title = `DeAttention — ${research ? '研究项目' : '眼动工作台'}`;
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
player.tabIndex = 0;
load('a', selected.a);
renderSelection();
route();
