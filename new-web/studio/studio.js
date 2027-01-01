import {
  checks, eyeFeatures, fitCalibration, fitRect, fixationFrames, fixationWindow, medianFeatures, poseMatches,
  recenterCalibration, stableFixation, suspectTargets, targets, validateCalibration,
} from './gaze-math.mjs';
import { createGazeHeatmap } from './gaze-heatmap.mjs';
import { setupPrediction, supportedMediaType } from './prediction-ui.mjs';

const $ = id => document.getElementById(id);
const input = $('media-input');
const image = $('stimulus-image');
const video = $('stimulus-video');
const preview = $('camera-preview');
const stage = $('stage');
const frame = $('media-frame');
const canvas = $('gaze-overlay');
const ctx = canvas.getContext('2d');
const renderGazeHeat = createGazeHeatmap();
const target = $('calibration-target');
const screen = $('calibration-screen');
const report = $('calibration-report');
const consent = $('camera-consent');
const open = $('camera-open');
const stop = $('camera-stop');
const capture = $('capture');
const calibrate = $('calibrate');
const recenter = $('recenter');
const clear = $('clear-results');
const removeMedia = $('remove-media');
const endpoint = document.documentElement.dataset.gazeEndpoint;
const observations = [];
let media;
let url;
let loadingFile = false;
let stream;
let cameraGeneration = 0;
let opening = false;
let raf;
let tracker;
let buildTracker;
let calibration;
let referencePose;
const recentGaze = [];
let predict;
let basePredict;
let recording = false;
let trackingPaused = false;
let latest;
let pending = [];
let request;
let pointCount = 0;
let batchTime = 0;
let lastTime = 0;
let lastFaceTime = 0;
let cameraFrame = -1;
let lastTick = 0;
let overlay = 'point';
const modelOverlay = setupPrediction({
  redraw: draw,
  selectModel() {
    document.querySelector('input[name="overlay"][value="model"]').checked = true;
    overlay = 'model';
    draw();
  },
  currentTime: () => media === video ? video.currentTime : 0,
  playing: () => media === video && !video.paused && !video.seeking,
  loadMedia: setFile,
});

const say = text => { $('studio-message').textContent = text; };
const setDelivery = text => { if ($('delivery-state').textContent !== text) $('delivery-state').textContent = text; };
const announceCount = () => { $('received-count').value = `${pointCount} 个已确认注视点`; };
const sizeOfMedia = () => media === image ? [image.naturalWidth, image.naturalHeight] : [video.videoWidth, video.videoHeight];

function updateButtons() {
  open.disabled = !media || loadingFile || !consent.checked || opening || Boolean(stream);
  open.hidden = Boolean(stream) || opening;
  stop.hidden = !stream && !opening;
  calibrate.disabled = !stream || opening || !media || recording || Boolean(calibration);
  recenter.hidden = !predict || Boolean(calibration);
  capture.disabled = !predict || !stream || Boolean(calibration);
  capture.querySelector('span').textContent = recording ? '停止采集' : '开始采集';
  clear.disabled = !pointCount && !observations.length && !recording && !request;
  const state = $('capture-state');
  state.parentElement.toggleAttribute('data-active', Boolean(stream));
  state.textContent = opening ? '正在启动摄像头' : recording ? '正在采集' :
    calibration ? '校准中' :
      stream ? (predict ? '已校准' : '摄像头已开启') : '摄像头未开启';
}

function stopUpload() {
  recording = false;
  pending = [];
  request?.abort();
  request = null;
}

function stopCamera(text = '') {
  cameraGeneration++;
  opening = false;
  cancelAnimationFrame(raf);
  stopUpload();
  for (const track of stream?.getTracks() ?? []) track.stop();
  stream = null;
  preview.srcObject = null;
  $('camera-view').hidden = true;
  resetCalibration();
  calibrate.querySelector('span').textContent = '自动九点校准';
  updateButtons();
  draw();
  if (text) say(text);
}

function clearResults() {
  stopUpload();
  pointCount = 0;
  latest = null;
  observations.length = 0;
  setDelivery('服务器尚未接收');
  announceCount();
  draw();
  updateButtons();
}

function fit() {
  if (!media || !ctx) return;
  const rim = 12;
  const fitted = fitRect(stage.clientWidth - rim * 2, stage.clientHeight - rim * 2, ...sizeOfMedia());
  fitted.left += rim;
  fitted.top += rim;
  for (const [key, val] of Object.entries(fitted)) frame.style[key] = `${val}px`;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.round(fitted.width * scale));
  canvas.height = Math.max(1, Math.round(fitted.height * scale));
  draw();
}

function draw() {
  if (!ctx || !media) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  if (overlay === 'model') {
    modelOverlay.render(ctx, w, h);
  } else if (overlay === 'heat') {
    renderGazeHeat(ctx, observations, media === video ? video.currentTime : null);
  } else if (latest) {
    const [x, y] = [latest[0] * w, latest[1] * h];
    const r = Math.max(7, Math.min(w, h) * .024);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.strokeStyle = '#0c1008';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = '#e0ff69';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, r * .27, 0, 2 * Math.PI);
    ctx.fillStyle = '#e0ff69';
    ctx.fill();
  }
}

function unloadMedia() {
  stopCamera();
  clearResults();
  modelOverlay.fileChanging();
  image.onload = image.onerror = video.onloadedmetadata = video.onerror = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  image.removeAttribute('src');
  if (url) URL.revokeObjectURL(url);
  url = media = null;
  image.hidden = video.hidden = frame.hidden = $('video-controls').hidden = true;
  modelOverlay.syncView();
  $('empty-state').hidden = false;
}

function setFile(file) {
  if (!file) return;
  const mime = supportedMediaType(file);
  if (!mime || file.size > 120 * 1024 * 1024) {
    say('请选择支持的图片或视频，文件不超过 120 MB。');
    return;
  }
  unloadMedia();
  const source = URL.createObjectURL(file.type === mime ? file : file.slice(0, file.size, mime));
  url = source;
  loadingFile = true;
  removeMedia.hidden = false;
  $('file-name').textContent = file.name;
  const next = mime.startsWith('image/') ? image : video;
  const clean = () => {
    if (next.onload === ready) next.onload = null;
    if (next.onloadedmetadata === ready) next.onloadedmetadata = null;
    if (next.onerror === failed) next.onerror = null;
  };
  const ready = () => {
    if (source !== url) return clean();
    if (next === video && (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth)) return failed();
    clean();
    loadingFile = false;
    media = next;
    modelOverlay.fileChanged(file);
    next.hidden = frame.hidden = false;
    modelOverlay.syncView();
    $('video-controls').hidden = next !== video;
    $('empty-state').hidden = true;
    say('');
    fit();
    updateVideo();
    updateButtons();
  };
  const failed = () => {
    clean();
    if (source !== url) return;
    loadingFile = false;
    $('file-name').textContent = file.name;
    modelOverlay.fileFailed(file);
    say('本机无法预览此素材，仍可上传至模型服务进行解码。');
    updateButtons();
  };
  if (next === image) next.onload = ready;
  else next.onloadedmetadata = ready;
  next.onerror = failed;
  next.src = source;
  say('正在读取素材');
  updateButtons();
}

async function getTracker() {
  if (tracker) return tracker;
  if (!buildTracker) {
    buildTracker = (async () => {
      const [vision, model] = await Promise.all([
        import('./vendor/vision_bundle.mjs'),
        fetch('./models/face_landmarker.task', { signal: AbortSignal.timeout(180000) }),
      ]);
      if (!model.ok || !model.body) throw Error('Eye model unavailable');
      const { FaceLandmarker, FilesetResolver } = vision;
      const fileset = await FilesetResolver.forVisionTasks('./vendor/wasm');
      return FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model.body.getReader(), delegate: 'CPU' },
        runningMode: 'VIDEO', numFaces: 1,
      });
    })().then(installed => {
      tracker = installed;
      return installed;
    }).finally(() => { buildTracker = null; });
  }
  return buildTracker;
}

async function openCamera() {
  if (!media || !consent.checked || opening || stream) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    say('请在 HTTPS 或本机预览地址中使用支持摄像头的浏览器。');
    return;
  }
  const generation = ++cameraGeneration;
  opening = true;
  say('请在浏览器里允许使用摄像头。');
  updateButtons();
  try {
    const feed = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' }, audio: false });
    if (generation !== cameraGeneration) { feed.getTracks().forEach(track => track.stop()); return; }
    stream = feed;
    preview.srcObject = feed;
    $('camera-view').hidden = false;
    feed.getVideoTracks().forEach(track => track.addEventListener('ended', () => {
      if (generation === cameraGeneration) stopCamera('摄像头连接已断开。');
    }, { once: true }));
    await preview.play();
    if (generation !== cameraGeneration) return;
    say('正在加载本机眼动模型。首次需要下载识别资源，可取消后重试。');
    let timeout;
    try {
      await Promise.race([getTracker(), new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new DOMException('Eye model timed out', 'TimeoutError')), 185000);
      })]);
    } finally { clearTimeout(timeout); }
    if (generation !== cameraGeneration) return;
    opening = false;
    cameraFrame = -1;
    say('正对摄像头，保持头部稳定。校准时跟随亮点，无需点击。');
    updateButtons();
    raf = requestAnimationFrame(tick);
  } catch (error) {
    if (generation !== cameraGeneration) return;
    stopCamera(error.name === 'TimeoutError' ? '眼动模型加载超时，请检查网络后重新开启摄像头。' :
      error.name === 'NotAllowedError' ? '摄像头未获授权，可在浏览器权限里重新开启。' :
      error.name === 'NotFoundError' ? '没有找到摄像头。' : '摄像头或眼动模型启动失败，请关闭占用摄像头的应用后重试。');
  }
}

function resetCalibration() {
  if (screen.open) screen.close();
  target.hidden = report.hidden = true;
  calibration = predict = basePredict = referencePose = latest = null;
  recentGaze.length = 0;
}

function beginPass(phase, indices) {
  const c = calibration;
  c.phase = phase;
  c.indices = indices;
  c.index = 0;
  c.readings = [];
  screen.dataset.phase = phase;
  $('calibration-title').textContent = { grid: '自动九点校准', repair: '局部补测', check: '精度验证', quick: '快速校正' }[phase];
  $('calibration-steps').replaceChildren(...indices.map(() => document.createElement('i')));
  showTarget();
}

function hint(text) {
  const el = $('calibration-hint');
  if (el.textContent !== text) el.textContent = text;
}

function showTarget() {
  const c = calibration;
  const positions = c.phase === 'quick' ? [[.5, .5], [.72, .36]] : c.phase === 'check' ? checks[c.round] : targets;
  const [x, y] = positions[c.indices[c.index]];
  const margin = Math.min(.31, (c.h <= 510 ? 68 : 90) / c.h);
  const top = Math.max(margin, Math.min(1 - margin, y));
  // Derive the label from the same coordinates we draw, not the last painted dot.
  const bounds = screen.getBoundingClientRect();
  c.point = [(bounds.left + x * bounds.width) / c.w, (bounds.top + top * bounds.height) / c.h];
  target.style.left = `${x * 100}%`;
  target.style.top = `${top * 100}%`;
  target.style.setProperty('--progress', '0%');
  target.hidden = false;
  c.frames = [];
  c.lastFrame = null;
  c.start = performance.now();
  c.stableSince = null;
  const step = c.previous && Math.hypot(c.point[0] - c.previous.point[0], c.point[1] - c.previous.point[1]);
  c.settleUntil = c.start + (!c.previous ? 480 : step > .51 ? 315 : 245);
  $('calibration-count').textContent = `${c.index + 1} / ${c.indices.length}`;
  [...$('calibration-steps').children].forEach((step, i) => {
    step.className = i < c.index ? 'done' : i === c.index ? 'current' : '';
  });
  hint('保持头部稳定，注视亮点中心');
}

function endCalibration(message, result, correction) {
  const c = calibration;
  resetCalibration();
  if (c.prior) {
    ({ base: basePredict, model: predict, pose: referencePose } = c.prior);
    report.hidden = c.prior.reportHidden;
    if (correction) {
      predict = correction.predict;
      referencePose = c.pose;
      report.hidden = false;
      report.removeAttribute('data-failed');
      $('calibration-verdict').textContent = '快速校正完成';
      $('calibration-error').textContent = `复核点偏差 ${Math.round(correction.error)} px`;
      if (c.prior.recording) startCapture(c.prior.playing);
    }
  }
  if (result) {
    report.hidden = false;
    report.toggleAttribute('data-failed', !result.passed);
    $('calibration-verdict').textContent = result.passed ? '五点验证通过' :
      result.usable ? '五点验证 · 可采集，偏差略高' : '五点验证 · 建议重校';
    $('calibration-error').textContent = `平均偏差 ${Math.round(result.mean)} px · 最大偏差 ${Math.round(result.worst)} px`;
    if (result.usable) {
      predict = basePredict = c.model;
      referencePose = c.pose;
    }
  }
  calibrate.querySelector('span').textContent = '重新校准';
  say(message);
  updateButtons();
  (predict ? capture : calibrate).focus({ preventScroll: true });
}

function finishPass() {
  const c = calibration;
  if (c.phase === 'quick') {
    const correction = recenterCalibration(c.prior.base, ...c.readings, c.w, c.h);
    return endCalibration(correction ? '快速校正完成，已校正整体偏移。' :
      '快速校正未通过，已保留原校准。偏差明显时请重新九点校准。', null, correction);
  }
  if (c.phase === 'check') {
    const result = validateCalibration(c.model, c.readings, c.w, c.h);
    if (result.passed) return endCalibration('校准完成，可以开始采集。', result);
    if (result.usable || c.round === 1) {
      return endCalibration(result.usable ? '可以开始采集。当前校准适合观察大致注视区域。' :
        '偏差仍偏大，请调整坐姿和光线后重新校准。', result);
    }
    // Recollect nearby grid locations, never train on the validation observations.
    const retry = new Set();
    for (const { point, severity } of result.errors) {
      if (retry.size === 3 || (retry.size && severity < .5)) break;
      const distances = c.samples.map(s => Math.hypot(s.point[0] - point[0], s.point[1] - point[1]));
      retry.add(distances.indexOf(Math.min(...distances)));
    }
    c.round++;
    return beginPass('repair', [...retry]);
  }
  c.model = fitCalibration(c.samples);
  if (!c.model) {
    const retry = c.phase === 'grid' ? suspectTargets(c.samples) : [];
    if (retry.length) return beginPass('repair', retry);
    return endCalibration('没有识别到稳定的视线变化。请正对摄像头，跟随亮点重新校准。');
  }
  c.pose = medianFeatures(c.samples.map(s => s.features));
  beginPass('check', checks[c.round].map((_, i) => i));
}

function measureTarget(features, now) {
  const c = calibration;
  if (now < c.settleUntil) return;
  if (c.lastFrame !== null && now - c.lastFrame > 300) {
    c.frames.length = 0;
    target.style.setProperty('--progress', '0%');
    c.stableSince = null;
    c.lastFrame = null;
  }
  // Fit on valid eye samples; a short blink does not restart the target.
  const moved = features && c.pose && c.phase !== 'grid' && !poseMatches(features, c.pose);
  if (!features || moved) {
    if (now - c.start > 950) hint(moved ? '请短暂保持当前坐姿，或取消后重新校准' : '请正对摄像头，保持双眼可见');
    return;
  }
  c.stableSince ??= now;
  c.lastFrame = now;
  c.frames.push(features);
  if (c.frames.length > fixationWindow) c.frames.shift();
  const elapsed = now - c.stableSince;
  const steady = elapsed >= 160 ? stableFixation(c.frames) : null;
  target.style.setProperty('--progress', `${Math.min(95, elapsed / 160 * 100, c.frames.length / fixationFrames * 100)}%`);
  if (!steady) {
    if (c.frames.length < fixationFrames) hint('保持头部稳定，注视亮点中心');
    else if (now - c.start > 2000) hint('视线尚未稳定，请看亮点中心');
    return;
  }
  if (c.previous && Math.hypot(c.point[0] - c.previous.point[0], c.point[1] - c.previous.point[1]) > .27 &&
    Math.hypot(steady[0] - c.previous.features[0], steady[1] - c.previous.features[1]) < .004) {
    hint('请将视线移到新的亮点');
    return;
  }
  c.pose ??= steady;
  c.previous = { features: steady, point: c.point };
  if (c.phase === 'check' || c.phase === 'quick') c.readings.push(c.previous);
  else c.samples[c.indices[c.index]] = c.previous;
  if (++c.index === c.indices.length) finishPass();
  else showTarget();
}

async function sendPoints() {
  if (request || !pending.length || !recording || document.hidden) return;
  const controller = new AbortController();
  request = controller;
  const batch = pending.splice(0, 16);
  try {
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch), credentials: 'omit',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4500)]),
    });
    if (!response.ok) throw Error('Gaze receiver unavailable');
    const { points } = await response.json();
    if (request !== controller) return;
    if (!Array.isArray(points) || points.length !== batch.length) throw Error('Unexpected acknowledgement');
    pointCount += points.length;
    setDelivery('服务器已接收');
    announceCount();
  } catch {
    if (request === controller) setDelivery('服务器暂不可用 · 本机预览中');
  } finally {
    if (request === controller) { request = null; updateButtons(); }
  }
}

function tick(now) {
  if (!stream) return;
  raf = requestAnimationFrame(tick);
  if (calibration && now - calibration.start > 7000) {
    endCalibration('当前点未能稳定采样，请检查光线和摄像头位置后重新校准。');
    return;
  }
  if (preview.readyState < 2 || now - lastTick < (calibration ? 32 : 50) || preview.currentTime === cameraFrame) return;
  lastTick = now;
  cameraFrame = preview.currentTime;
  let features;
  try {
    const landmarks = tracker.detectForVideo(preview, now).faceLandmarks[0];
    features = eyeFeatures(landmarks, preview.videoWidth / preview.videoHeight);
  } catch {
    stopCamera('眼动识别已中断。请重新开启摄像头。');
    return;
  }
  if (calibration) {
    measureTarget(features, now);
  } else if (predict && recording) {
    if (features && poseMatches(features, referencePose)) {
      if (now - lastFaceTime > 320) recentGaze.length = 0;
      lastFaceTime = now;
      recentGaze.push(predict(features));
      if (recentGaze.length > 3) recentGaze.shift();
      const [x, y] = medianFeatures(recentGaze);
      const rect = frame.getBoundingClientRect();
      const normalized = [(x * innerWidth - rect.left) / rect.width, (y * innerHeight - rect.top) / rect.height];
      if (normalized.every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
        const jump = latest && Math.hypot(normalized[0] - latest[0], normalized[1] - latest[1]);
        const weight = jump > .12 ? .8 : .32;
        latest = latest ? normalized.map((n, i) => n * weight + latest[i] * (1 - weight)) : normalized;
        lastTime = now;
        const observation = [...latest, media === video ? video.currentTime : 0];
        observations.push(observation);
        if (observations.length > 3000) observations.shift();
        pending.push(observation);
        if (pending.length > 16) pending.shift();
      }
      if (trackingPaused) {
        trackingPaused = false;
        say('正在采集画面范围内的注视点。');
      }
    } else if (now - lastFaceTime > 850) {
      trackingPaused = true;
      const message = features ? '跟踪暂停：位置变化较大，可用快速校正恢复。' : '跟踪暂停，请保持双眼可见。';
      if ($('studio-message').textContent !== message) say(message);
    }
    if (now - lastTime > 320) latest = null;
    if (overlay === 'point') draw();
    if (now - batchTime >= 550) {
      batchTime = now;
      if (overlay === 'heat') draw();
      void sendPoints();
    }
  }
}

function updateVideo() {
  const playing = !video.paused && !video.ended;
  const control = $('video-toggle');
  const label = playing ? '暂停视频' : '播放视频';
  control.title = label;
  control.setAttribute('aria-label', label);
  const [play, pause] = control.querySelectorAll('path');
  play.toggleAttribute('hidden', playing);
  pause.toggleAttribute('hidden', !playing);
  $('video-seek').max = video.duration || 1;
  $('video-seek').value = video.currentTime || 0;
  const stamp = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  $('video-time').textContent = `${stamp(video.currentTime || 0)} / ${stamp(video.duration || 0)}`;
  if (overlay === 'heat') draw();
  else if (overlay === 'model') modelOverlay.syncFrame();
}

input.addEventListener('change', () => { setFile(input.files[0]); input.value = ''; });
removeMedia.addEventListener('click', () => {
  unloadMedia();
  loadingFile = false;
  removeMedia.hidden = true;
  $('file-name').textContent = '未选择文件';
  modelOverlay.fileCleared();
  say('');
  updateButtons();
  input.focus({ preventScroll: true });
});
stage.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  stage.setAttribute('data-dragging', '');
});
stage.addEventListener('dragleave', event => {
  if (!stage.contains(event.relatedTarget)) stage.removeAttribute('data-dragging');
});
stage.addEventListener('drop', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  stage.removeAttribute('data-dragging');
  if (event.dataTransfer.files.length !== 1) return say('请一次选择一个图片或视频。');
  setFile(event.dataTransfer.files[0]);
});
consent.addEventListener('change', () => {
  if (!consent.checked) stopCamera('已撤回同意并关闭摄像头。');
  else if (media && window.isSecureContext) void getTracker().catch(() => {});
  updateButtons();
});
open.addEventListener('click', openCamera);
stop.addEventListener('click', () => { stopCamera('摄像头已关闭。'); open.focus(); });
clear.addEventListener('click', () => { clearResults(); say('本页的注视结果已清空。'); });
function startCalibration(quick = false) {
  if (!stream || opening || calibration || (quick ? !predict : recording)) return;
  const prior = quick && { base: basePredict, model: predict, pose: referencePose, reportHidden: report.hidden,
    recording, playing: media === video && !video.paused };
  video.pause();
  stopUpload();
  resetCalibration();
  draw();
  say('');
  calibration = { samples: [], round: 0, w: innerWidth, h: innerHeight, prior };
  screen.showModal();
  if (quick) beginPass('quick', [0, 1]);
  else beginPass('grid', targets.map((_, i) => i));
  updateButtons();
}
calibrate.addEventListener('click', () => startCalibration());
recenter.addEventListener('click', () => startCalibration(true));
const cancelCalibration = () => endCalibration('已取消校准，摄像头仍开启。');
$('calibration-cancel').addEventListener('click', cancelCalibration);
screen.addEventListener('cancel', event => {
  event.preventDefault();
  cancelCalibration();
});
function startCapture(playVideo = true) {
  recording = true;
  trackingPaused = false;
  lastFaceTime = performance.now();
  recentGaze.length = 0;
  latest = null;
  if (overlay === 'model') {
    document.querySelector('input[name="overlay"][value="point"]').click();
  }
  say('正在采集画面范围内的注视点。');
  setDelivery('正在连接服务器');
  stage.scrollIntoView({ block: 'center', behavior: 'instant' });
  if (media === video && playVideo) void video.play().catch(() => {});
  updateButtons();
}
capture.addEventListener('click', () => {
  if (!predict || !stream) return;
  if (!recording) return startCapture();
  stopUpload();
  say('采集已停止，摄像头仍开启。');
  updateButtons();
});
document.querySelectorAll('input[name="overlay"]').forEach(input => input.addEventListener('change', () => {
  overlay = input.value;
  modelOverlay.syncView();
  if (overlay === 'model') modelOverlay.syncFrame();
  draw();
}));
$('video-toggle').addEventListener('click', () => {
  if (media !== video) return;
  if (video.paused) void video.play().catch(() => say('视频无法播放。'));
  else video.pause();
});
$('video-seek').addEventListener('input', event => {
  if (media !== video) return;
  video.currentTime = Number(event.target.value);
  if (overlay === 'model') modelOverlay.syncFrame(true);
});
for (const event of ['play', 'pause', 'timeupdate', 'ended', 'seeked']) video.addEventListener(event, updateVideo);
function invalidateCalibration() {
  if (!predict && !calibration) return;
  stopUpload();
  resetCalibration();
  calibrate.querySelector('span').textContent = '重新校准';
  say('窗口尺寸已改变，请重新校准。');
  draw();
  updateButtons();
}
new ResizeObserver(fit).observe(stage);
window.addEventListener('resize', invalidateCalibration);
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (stream || opening)) stopCamera('离开标签页后，摄像头已关闭。');
});
window.addEventListener('pagehide', () => stopCamera());
updateButtons();
