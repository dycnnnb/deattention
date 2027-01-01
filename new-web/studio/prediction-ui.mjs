const limit = 80 * 1024 * 1024;
const chunkSize = 128 * 1024;
const sessionKey = 'deattention-prediction-v1';
const labels = {
  busy: '服务器队列已满，请稍后重试。',
  invalid_media: '无法识别这份素材。',
  unsupported_media: '服务器无法解码这个格式。请尝试 JPEG、PNG，或 H.264 编码的 MP4。',
  image_size: '边长须为 64 至 8192 像素，且总像素不超过 1600 万。',
  frame_limit: '视频超过 3600 帧。原件仍在服务器，可手动删除。',
  variable_resolution: '视频中途改变了分辨率，未生成预测。',
  animated_image: '动图请使用视频格式进行逐帧预测。',
  unsupported_rotation: '不支持此视频的旋转信息。',
  storage_limit: '服务器空间不足，未生成预测。',
  prediction_failed: '完整模型未能处理此素材，原件仍可删除。',
  upload_limit: '文件超过上传上限。',
  incomplete_upload: '上传尚未完成，可继续上传。',
};

const formats = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/avif', 'avif'],
  ['image/gif', 'gif'], ['image/bmp', 'bmp'],
  ['video/mp4', 'mp4'], ['video/webm', 'webm'], ['video/quicktime', 'mov'],
  ['video/x-matroska', 'mkv'], ['video/x-msvideo', 'avi'], ['video/mpeg', 'mpg'], ['video/mp2t', 'ts'],
  ['video/x-flv', 'flv'], ['video/x-ms-wmv', 'wmv'], ['video/ogg', 'ogv'],
]);
const aliases = new Map([
  ['image/jpg', 'image/jpeg'], ['image/pjpeg', 'image/jpeg'], ['image/x-ms-bmp', 'image/bmp'],
  ['video/x-m4v', 'video/mp4'], ['video/mov', 'video/quicktime'],
  ['video/avi', 'video/x-msvideo'], ['video/msvideo', 'video/x-msvideo'], ['video/mkv', 'video/x-matroska'],
  ['video/3gpp', 'video/mp4'],
  ['application/x-matroska', 'video/x-matroska'], ['video/flv', 'video/x-flv'], ['video/x-ms-asf', 'video/x-ms-wmv'],
  ['application/vnd.ms-asf', 'video/x-ms-wmv'], ['application/ogg', 'video/ogg'],
]);
const extensions = new Map([
  ...Array.from(formats, ([mime, ext]) => [ext, mime]), ['jpeg', 'image/jpeg'], ['m4v', 'video/mp4'],
  ['mpeg', 'video/mpeg'], ['mts', 'video/mp2t'], ['m2ts', 'video/mp2t'], ['3gp', 'video/mp4'],
  ['asf', 'video/x-ms-wmv'],
]);

export function supportedMediaType(file) {
  const declared = aliases.get(file.type) ?? file.type;
  if (formats.has(declared)) return declared;
  return extensions.get(file.name.split('.').pop().toLowerCase());
}

export function setupPrediction({ redraw, selectModel, currentTime, playing, loadMedia }) {
  const fallback = document.documentElement.dataset.predictionEndpoint;
  const direct = 'https://lab-api.dycproject.dpdns.org:51273/api/predictions';
  const production = location.origin === 'https://deattention.dycproject.dpdns.org';
  const gateway = production && fallback === '/api/predictions';
  const upstream = 'https://gaze-api.dycproject.dpdns.org/api/predictions';
  let endpoint = fallback;
  async function chooseEndpoint() {
    if (!gateway) return fallback;
    try {
      const response = await fetch(direct + '/health', {
        credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(3500),
      });
      const data = response.ok && await response.json();
      if (data.ok === true && data.model === 'DeepGaze IIE' && data.allFrames === true) return direct;
    } catch {
      // Only probe without credentials. Never replay an in-flight upload on another route.
    }
    return fallback;
  }
  const consent = document.getElementById('upload-consent');
  const upload = document.getElementById('upload-model');
  const remove = document.getElementById('delete-upload');
  const download = document.getElementById('download-upload');
  const status = document.getElementById('prediction-status');
  const loader = document.getElementById('prediction-loading');
  const stage = document.getElementById('stage');
  const frame = document.getElementById('media-frame');
  const modelMode = document.querySelector('input[name="overlay"][value="model"]');
  const readout = document.getElementById('model-readout');
  const cameraReadout = document.getElementById('delivery-state').parentElement;
  const retry = document.getElementById('retry-prediction');
  const scratch = document.createElement('canvas');
  const scratchContext = scratch.getContext('2d');
  let file;
  let attached;
  let job;
  let working = false;
  let frameRequest;
  let restoreRequest;
  let restoreTimer;
  let restoreAutomatically = true;
  let frameTimer;
  let loadingMedia = false;
  let localPreviewFailed = false;
  let previewAttempt = false;
  let generating = false;
  let pollFailures = 0;
  let fastPollUntil = 0;
  let timer;
  let result;
  let displayed = -1;
  let desired = -1;
  let lastFetch = 0;

  const syncView = () => {
    const active = modelMode.checked && Boolean(status.textContent);
    const host = frame.hidden || loader.dataset.phase === 'upload' ? stage : frame;
    if (loader.parentElement !== host) host.append(loader);
    loader.hidden = !generating || !active || (!file && !restoreAutomatically) || Boolean(file && file !== attached);
    stage.setAttribute('aria-busy', String(!loader.hidden));
    cameraReadout.hidden = active;
    readout.parentElement.hidden = !active && retry.hidden;
  };
  function show(text, { busy = false, action = '', phase = 'waiting' } = {}) {
    loader.dataset.phase = phase;
    if (status.textContent !== text) status.textContent = readout.textContent = text;
    generating = busy;
    retry.hidden = !action;
    retry.textContent = action;
    syncView();
  }
  function resetFrames() {
    clearTimeout(frameTimer);
    frameRequest?.abort();
    frameRequest = null;
    displayed = desired = -1;
    lastFetch = -Infinity;
  }
  const sync = () => {
    upload.disabled = !file || file.size > limit || !consent.checked || working || Boolean(job && !job.uploading);
    remove.hidden = !job;
    download.hidden = !job || Boolean(job.uploading);
    remove.disabled = download.disabled = working;
  };
  const save = () => {
    try {
      if (job) sessionStorage.setItem(sessionKey, JSON.stringify(job));
      else sessionStorage.removeItem(sessionKey);
    } catch { /* The current page can still manage the job. */ }
  };
  try {
    const previous = JSON.parse(sessionStorage.getItem(sessionKey));
    if (/^[a-f0-9]{32}$/.test(previous?.id) && /^[A-Za-z0-9_-]{43}$/.test(previous.token)) {
      job = previous;
      if (gateway && job.direct === true) endpoint = direct;
    }
  } catch { /* A clean session has no token. */ }

  const forget = () => {
    clearTimeout(timer);
    clearTimeout(restoreTimer);
    restoreRequest?.abort();
    restoreRequest = null;
    resetFrames();
    job = result = attached = null;
    previewAttempt = false;
    pollFailures = 0;
    save();
    sync();
    redraw();
  };
  const call = (path = '', options = {}, timeout = 12000, route = endpoint) => fetch(route + path, {
    ...options, credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: options.signal && AbortSignal.any ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });
  const auth = current => ({ Authorization: `Bearer ${current.token}` });
  // Completion is idempotent: an already queued job returns its stored digest.
  async function confirmUpload(current, original, sha256) {
    const path = '/' + current.id + '/complete';
    const routes = [endpoint];
    if (gateway) {
      if (endpoint !== direct) routes.push(direct);
      else routes.push(fallback);
      routes.push(upstream);
    }
    routes.push(fallback, fallback);
    let status;
    for (const [attempt, route] of routes.entries()) {
      if (attempt) {
        show('正在重新确认上传，无需重传文件…', { busy: true, phase: 'upload' });
        await new Promise(resolve => setTimeout(resolve, 600 * attempt));
      }
      if (current !== job || file !== original) throw Error('素材已更换。');
      const response = await call(path, { method: 'POST', headers: auth(current) }, route === direct ? 12000 : 45000, route).catch(() => null);
      status = response?.status;
      if (!response || status >= 500 || status === 408 || status === 429) continue;
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        if (route !== endpoint) continue;
        throw Error(labels[body?.error] || '上传确认失败（HTTP ' + status + '）。');
      }
      if (!body?.sha256) continue;
      if (body.sha256 !== sha256) throw Error('原件校验不一致，请删除任务后重新上传。');
      return;
    }
    throw Error('服务器未确认上传' + (status ? '（HTTP ' + status + '）' : '') + '，请继续上传以重试确认。');
  }
  function switchRoute(current, route) {
    if (current !== job || endpoint === route) return;
    current.direct = route === direct;
    endpoint = route;
    save();
  }
  async function readJob(current, suffix = '', signal, timeout = 12000, blob = false) {
    const path = '/' + current.id + suffix;
    const options = { headers: auth(current), signal };
    const routes = gateway ? [endpoint, endpoint === direct ? fallback : direct, upstream] : [fallback];
    for (const route of routes) {
      try {
        const response = await call(path, options, timeout, route);
        if (!response.ok && (response.status >= 500 || response.status === 408) && route !== routes.at(-1)) continue;
        const value = blob && response.ok ? await response.blob() : response;
        if (response.ok && !signal?.aborted && route !== upstream) switchRoute(current, route);
        return value;
      } catch (error) {
        if (signal?.aborted || current !== job || route === routes.at(-1)) throw error;
      }
    }
  }
  const bar = loader.querySelector('progress');
  function transfer(sent, size, confirmed = false) {
    const percent = Math.min(confirmed ? 100 : 99, Math.floor(100 * sent / size));
    bar.value = percent;
    bar.previousElementSibling.textContent = percent + '%';
  }
  // Reserve 100% for the final server acknowledgement.
  function sendChunk(current, offset, part, size) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', endpoint + '/' + current.id + '/chunks/' + offset);
      xhr.timeout = 45000;
      xhr.responseType = 'json';
      xhr.setRequestHeader('Authorization', auth(current).Authorization);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = event => transfer(offset + event.loaded, size);
      xhr.onerror = xhr.onabort = () => reject(new TypeError('上传中断'));
      xhr.ontimeout = () => reject(new DOMException('上传超时', 'TimeoutError'));
      xhr.onload = () => resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, body: xhr.response ?? {} });
      xhr.send(part);
    });
  }
  const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await value.arrayBuffer())),
    x => x.toString(16).padStart(2, '0')).join('');

  async function restoreOriginal(attempt = 0) {
    const current = job;
    if (!current || restoreRequest) return;
    clearTimeout(restoreTimer);
    const controller = new AbortController();
    restoreRequest = controller;
    selectModel();
    show('正在恢复原素材…', { busy: true });
    try {
      const usePreview = Boolean(result?.preview && (!file || file !== attached || localPreviewFailed));
      previewAttempt = usePreview;
      const response = await readJob(current, usePreview ? '/preview' : '/original', controller.signal, 180000, true);
      if (job !== current || controller.signal.aborted) return;
      if (response.status === 404) { forget(); show('服务器副本已删除或到期。'); return; }
      if (!(response instanceof Blob)) throw Error('original');
      const blob = response;
      if (job !== current || controller.signal.aborted) return;
      if (!formats.has(blob.type) || !blob.size || blob.size > limit) throw Error('invalid original');
      attached = new File([blob], (usePreview ? '兼容播放副本.' : '原始素材.') + formats.get(blob.type), { type: blob.type });
      restoreRequest = null;
      loadMedia(attached);
    } catch {
      if (job === current && !controller.signal.aborted) {
        restoreRequest = null;
        if (attempt < 2) {
          show('网络暂时中断，正在重新载入素材…', { busy: true });
          restoreTimer = setTimeout(() => {
            if (job === current) void restoreOriginal(attempt + 1);
          }, 1500 * (attempt + 1));
        } else {
          show('原素材暂未载入，服务器上的预测仍可用。', { action: '重试载入' });
        }
      }
    }
  }

  function loadResult() {
    if (loadingMedia || !result) return;
    if (!file && restoreAutomatically) return void restoreOriginal();
    if (file === attached && localPreviewFailed) {
      if (result.preview && !previewAttempt) return void restoreOriginal();
      show('预测已完成，但当前浏览器无法播放素材。', { action: '重试载入' });
      return;
    }
    if (file !== attached) {
      show('预测对应另一份素材。', { action: '打开原素材与预测' });
      return;
    }
    selectModel();
    show('正在载入模型热图…', { busy: true });
    syncFrame();
  }

  async function poll() {
    clearTimeout(timer);
    const current = job;
    if (!current) return;
    try {
      const response = await readJob(current);
      if (current !== job) return;
      if (response.status === 404) { forget(); show('服务器副本已删除或到期。'); return; }
      if (!response.ok) throw Error('status');
      const details = await response.json();
      if (current !== job) return;
      pollFailures = 0;
      if (details.state === 'uploading') {
        job.uploading = true;
        save();
        sync();
        show('原件尚未传完，请选择同一文件并继续上传。');
        return;
      }
      if (details.state === 'ready') {
        if (details.frames === 1 && !details.times?.length) details.times = [0];
        if (!Number.isInteger(details.frames) || details.frames < 1 ||
            !Array.isArray(details.times) || details.times.length !== details.frames ||
            !details.times.every(Number.isFinite) || !(details.width > 0 && details.height > 0)) {
          show('预测信息不完整，暂时无法载入。', { action: '重试载入' });
          return;
        }
        result = details;
        loadResult();
        return;
      }
      if (details.state === 'failed') {
        show(labels[details.error] || labels.prediction_failed);
        return;
      }
      show(details.state === 'queued' ? '原件已保存，正在排队…' : `逐帧推理中 · 已处理 ${details.frames} 帧`, { busy: true, phase: details.state });
    } catch {
      if (current !== job) return;
      if (++pollFailures >= 3) {
        show('预测任务仍在服务器，正在自动重连…', { busy: true, action: '立即重试' });
      } else {
        show('正在重新连接预测服务…', { busy: true });
      }
    }
    if (current === job) timer = setTimeout(poll, pollFailures ? Math.min(15000, 2200 * 2 ** Math.min(pollFailures, 3)) :
      performance.now() < fastPollUntil ? 1000 : 2200);
  }

  async function readFrame(index, attempt = 0) {
    if (frameRequest || !job || !result || !file || file !== attached) return;
    const current = job;
    const { width, height } = result;
    const controller = new AbortController();
    frameRequest = controller;
    lastFetch = performance.now();
    try {
      // Retry the entire binary transfer, not just the response headers.
      const suffix = '/frames/' + index;
      const alternate = attempt === 1 && fallback === '/api/predictions' &&
        location.origin === 'https://deattention.dycproject.dpdns.org';
      const response = alternate
        ? await call('/' + current.id + suffix, { headers: auth(current), signal: controller.signal },
          18000, 'https://gaze-api.dycproject.dpdns.org/api/predictions')
        : await readJob(current, suffix, controller.signal, attempt ? 30000 : 12000);
      if (!response.ok) throw Error('HTTP ' + response.status);
      const data = new Float32Array(await response.arrayBuffer());
      if (job !== current || file !== attached || controller.signal.aborted) return;
      if (!playing()) syncFrame();
      if (desired !== index && !playing()) return;
      if (data.length !== width * height) throw Error('density size');
      let max = 0;
      for (const p of data) max = Math.max(max, p);
      if (!Number.isFinite(max) || max <= 0) throw Error('empty density');
      if (scratch.width !== width || scratch.height !== height) {
        scratch.width = width;
        scratch.height = height;
      }
      const rgba = scratchContext.createImageData(width, height);
      for (let i = 0; i < data.length; i++) {
        const level = Math.sqrt(data[i] / (max || 1));
        const offset = i * 4;
        rgba.data[offset] = 255;
        rgba.data[offset + 1] = 227 - level * 107;
        rgba.data[offset + 2] = 104 - level * 47;
        rgba.data[offset + 3] = 185 * Math.max(0, (level - .17) / .83);
      }
      scratchContext.putImageData(rgba, 0, 0);
      displayed = index;
      redraw();
      show(`预测完成 · ${result.frames} 帧`);
    } catch (error) {
      if (job !== current || controller.signal.aborted || desired !== index) return;
      const invalid = ['density size', 'empty density'].includes(error.message) || error instanceof RangeError;
      const missing = ['HTTP 401','HTTP 403','HTTP 404','HTTP 410'].includes(error.message);
      if (attempt < 2) {
        show('正在重新载入模型热图…', { busy: displayed < 0 });
        frameTimer = setTimeout(() => {
          if (current === job && desired === index) void readFrame(index, attempt + 1);
        }, 600 * (attempt + 1));
      } else {
        const reason = missing ? '无法访问预测任务，请检查任务是否已过期。'
          : invalid ? '服务器返回的热图数据不完整或无效。'
          : error.name === 'TimeoutError' ? '热图下载超时。'
          : error.message.startsWith('HTTP ') ? '热图服务返回 ' + error.message + '。'
          : '热图读取中断。';
        show(reason, { action: '重试载入' });
      }
    } finally {
      if (frameRequest === controller) {
        frameRequest = null;
        if (desired !== index) scheduleFrame();
      }
    }
  }

  function syncFrame(seeking = false) {
    if (!job || !result || !file || file !== attached) return;
    const time = currentTime();
    let low = 0;
    let high = result.times.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (result.times[mid] <= time) low = mid;
      else high = mid - 1;
    }
    if (desired === low && !seeking) return;
    clearTimeout(frameTimer);
    desired = low;
    if (seeking || displayed === desired) {
      frameRequest?.abort();
      frameRequest = null;
      redraw();
      if (displayed === desired) show(`预测完成 · ${result.frames} 帧`);
      else show('正在载入模型热图…', { busy: displayed < 0 });
    }
    if (seeking && displayed !== desired) frameTimer = setTimeout(scheduleFrame, 90);
    else scheduleFrame();
  }

  function scheduleFrame() {
    if (displayed === desired || frameRequest || desired < 0) return;
    const delay = Math.max(0, 230 - (performance.now() - lastFetch));
    frameTimer = setTimeout(() => void readFrame(desired), delay);
  }

  retry.addEventListener('click', () => {
    if (!job) return;
    if (!result) {
      pollFailures = 0;
      selectModel();
      show('正在查询任务…', { busy: true });
      void poll();
    } else if (!file || file !== attached) {
      void restoreOriginal();
    } else {
      previewAttempt = false;
      resetFrames();
      loadResult();
    }
  });

  upload.addEventListener('click', async () => {
    if (upload.disabled) return;
    const original = file;
    working = true;
    attached = original;
    sync();
    selectModel();
    transfer(0, original.size);
    show('正在准备上传原件…', { busy: true, phase: 'upload' });
    stage.scrollIntoView({ block: 'center' });
    try {
      const [sha256, route] = await Promise.all([digest(original), job ? endpoint : chooseEndpoint()]);
      if (file !== original || !consent.checked) throw Error('已停止上传。');
      let offset = 0;
      if (job?.uploading && job.sha256 !== sha256) throw Error('请选择原来的同一文件，或删除旧任务后重新上传。');
      if (!job) {
        endpoint = route;
        const create = () => call('/uploads', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Upload-Consent': 'original-v1' },
          body: JSON.stringify({ mime: supportedMediaType(original) ?? 'application/octet-stream', size: original.size }),
        }, 25000);
        let response = await create();
        // Only replay a POST if Cloudflare confirms it never reached the origin.
        for (const delay of [1500, 3000, 6000]) {
          if (response.status !== 530 || !/\b1033\b/.test(await response.clone().text())) break;
          show('预测服务正在重连，原件仍在本机…', {busy:true});
          await new Promise(resolve => setTimeout(resolve, delay));
          if (file !== original || !document.getElementById('upload-consent').checked) {
            throw Error('已停止上传。');
          }
          response = await create();
        }
        if (response.status === 530) throw Error('预测服务暂时离线，原件未上传。请稍后重试。');
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw Error(labels[body.error] || '创建上传任务失败（HTTP ' + response.status + '）。');
        if (!body.id || !body.token) throw Error('未收到有效的上传凭据，请稍后重试。');
        job = { id: body.id, token: body.token, sha256, uploading: true, direct: endpoint === direct };
        save();
      } else {
        const response = await readJob(job, '', undefined, 25000);
        if (response.status === 404) { forget(); throw Error('上传任务已到期，请重新上传。'); }
        if (!response.ok) throw Error('暂时无法恢复上传。');
        const details = await response.json();
        offset = details.state === 'uploading' ? details.offset : original.size;
      }
      const validOffset = value => Number.isSafeInteger(value) && value >= 0 && value <= original.size;
      if (!validOffset(offset)) throw Error('无法读取续传位置，请重试。');
      transfer(offset, original.size, true);
      show('正在上传原件…', { busy: true, phase: 'upload' });
      let block = chunkSize;
      let failures = 0;
      while (offset < original.size) {
        if (file !== original || !consent.checked || !job) throw Error('已停止上传。');
        const end = Math.min(offset + block, original.size);
        const part = original.slice(offset, end);
        const current = job;
        const response = await sendChunk(current, offset, part, original.size).catch(() => null);
        if (job !== current) throw Error('已停止上传。');
        const code = response?.status;
        if (code === 507) throw Error(labels.storage_limit);
        if (code >= 400 && code < 500 && ![408, 409, 429].includes(code) &&
            response.body?.error !== 'incomplete_upload') {
          throw Error(labels[response.body?.error] || '上传失败（HTTP ' + code + '）。');
        }
        let next = response?.ok && response.body?.offset === end ? end : null;
        // A lost PUT response does not mean the origin discarded the bytes.
        if (next === null) {
          show('正在核对续传位置…', { busy: true, phase: 'upload' });
          if (gateway && (!response || code >= 500 || code === 408)) {
            switchRoute(current, endpoint === direct ? fallback : direct);
          }
          const check = await readJob(current).catch(() => null);
          if (check?.status === 404) { forget(); throw Error('上传任务已到期，请重新上传。'); }
          const saved = check?.ok && await check.json().catch(() => null);
          if (saved?.state === 'uploading' && saved.size === original.size && validOffset(saved.offset)) {
            next = saved.offset;
          }
          block = Math.max(64 * 1024, block / 2);
        }
        if (next === null || next <= offset) {
          if (next !== null) offset = next;
          transfer(offset, original.size);
          if (++failures >= 6) throw Error('连接暂时中断，已保留已上传部分。请点击上传继续。');
          show('网络不稳定，正在自动续传…', { busy: true, phase: 'upload' });
          await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** (failures - 1)));
          continue;
        }
        failures = 0;
        offset = next;
        show('正在上传原件…', { busy: true, phase: 'upload' });
        transfer(offset, original.size, true);
      }
      await confirmUpload(job, original, sha256);
      job.uploading = false;
      attached = original;
      fastPollUntil = performance.now() + 10000;
      save();
      show('原件已保存，正在排队…', { busy: true });
      void poll();
    } catch (error) {
      show(job?.uploading ? (error.name === 'TypeError' || error.name === 'TimeoutError'
        ? '上传暂时中断，已接收的分块仍保留。可继续上传。'
        : error.message || '上传暂时中断，可继续上传。') :
        error.name === 'TimeoutError' ? '请求超时，请稍后重试。' :
        error.name === 'TypeError' ? '暂时无法连接模型服务，请重试。' : error.message);
    } finally {
      working = false;
      sync();
    }
  });
  remove.addEventListener('click', async () => {
    if (!job || working) return;
    const current = job;
    working = true;
    sync();
    try {
      const response = await call('/' + current.id, { method: 'DELETE', headers: auth(current) });
      if (!response.ok && response.status !== 404) throw Error('delete');
      forget();
      show('服务器原件和预测结果已删除。');
    } catch { show('服务器暂未响应，未能确认删除。'); }
    finally { working = false; sync(); }
  });
  download.addEventListener('click', async () => {
    if (!job || working) return;
    working = true;
    sync();
    try {
      const blob = await readJob(job, '/original', undefined, 110000, true);
      if (!(blob instanceof Blob) || !blob.size) throw Error('download');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'deattention-original.' + (formats.get(blob.type) ?? 'bin');
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch { show('暂时无法下载原件。'); }
    finally { working = false; sync(); }
  });
  consent.addEventListener('change', sync);
  sync();
  if (job) {
    selectModel();
    show('正在恢复上次任务…', { busy: true });
    void poll();
  }
  return {
    fileChanging() {
      loadingMedia = true;
      clearTimeout(restoreTimer);
      restoreRequest?.abort();
      restoreRequest = null;
      file = null;
      consent.checked = false;
      resetFrames();
      sync();
    },
    fileFailed(next) {
      file = next;
      loadingMedia = false;
      localPreviewFailed = true;
      sync();
      if (job && result && next === attached) loadResult();
      else if (!job) show('浏览器无法预览，仍可上传并由服务器解码。');
    },
    fileCleared() {
      loadingMedia = false;
      restoreAutomatically = false;
      consent.checked = false;
      if (result) loadResult();
      else if (!job && !working) show('');
      else syncView();
    },
    async fileChanged(next) {
      file = next;
      localPreviewFailed = false;
      loadingMedia = false;
      consent.checked = false;
      if (next?.size > limit && !job) show('模型上传上限为 80 MB，本机仍可预览。');
      else if (!job) show('');
      sync();
      const current = job;
      restoreAutomatically = true;
      if (current && next !== attached && current.sha256 && next.size <= limit) {
        try {
          const hash = await crypto.subtle.digest('SHA-256', await next.arrayBuffer());
          if (file !== next || job !== current) return;
          const hex = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
          if (hex === current.sha256) attached = next;
        } catch { /* The authenticated server copy remains available. */ }
      }
      if (file === next && current === job && result) loadResult();
    },
    syncFrame,
    syncView,
    render(context, width, height) {
      if (job && result && file === attached && displayed >= 0 && (displayed === desired || playing())) {
        context.drawImage(scratch, 0, 0, width, height);
      }
    },
  };
}
