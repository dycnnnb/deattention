const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { chromium } = require('../../web/.checks/node_modules/playwright-core');

const base = process.env.DEATTENTION_STUDIO_URL || 'http://127.0.0.1:4174/';
const screenshots = process.env.DEATTENTION_SCREENSHOTS;

async function testHeatmap(page) {
  const field = await page.evaluate(async () => {
    const { createGazeHeatmap } = await import('./gaze-heatmap.mjs');
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 400;
    const ctx = canvas.getContext('2d');
    const render = createGazeHeatmap();
    const alpha = x => ctx.getImageData(Math.round(x * 639), 200, 1, 1).data[3];
    const capture = (points, time) => {
      ctx.clearRect(0, 0, 640, 400);
      render(ctx, points, time);
      return [.18, .40, .425, .45, .475, .50, .82].map(alpha);
    };
    return {
      near: capture([[.415, .5, 1], [.485, .5, 1]]),
      far: capture([[.18, .5, 1], [.82, .5, 1]]),
      video: capture([[.18, .5, 1], [.82, .5, 7]], 7),
      empty: capture([[.18, .5, 1]], 7),
    };
  });
  const [, , left, center, right] = field.near;
  assert.ok(center >= left - 2 && center >= right - 2 && center >= 165, 'nearby samples should share one bright center');
  assert.deepEqual(field.far.slice(1, 6), [0, 0, 0, 0, 0], 'distant samples must not create a bridge');
  assert.ok(field.far[0] > 160 && field.far[6] > 160);
  assert.equal(field.video[0], 0);
  assert.ok(field.video[6] > 160);
  assert.ok(field.empty.every(alpha => alpha === 0));
}

async function testCalibration(page, width) {
  let submissions = 0;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const waitForPhase = async phase => {
    await page.waitForFunction(expected => {
      const screen = document.querySelector('#calibration-screen');
      return !screen.open || screen.dataset.phase === expected;
    }, phase, { timeout: 45000 }).catch(error => errors.push(error.message));
    const status = await page.evaluate(() => ({
      open: document.querySelector('#calibration-screen').open,
      phase: document.querySelector('#calibration-screen').dataset.phase,
      progress: document.querySelector('#calibration-count').textContent,
      hint: document.querySelector('#calibration-hint').textContent,
      message: document.querySelector('#studio-message').textContent,
    }));
    assert.ok(status.open && status.phase === phase && !errors.length, JSON.stringify({ phase, status, errors }));
  };
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/gaze') submissions++;
  });
  await page.route('**/vision_bundle.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export const FilesetResolver={forVisionTasks:async()=>null};
      export const FaceLandmarker={createFromOptions:async()=>({detectForVideo(){
        if (window.noEyes) return {faceLandmarks:[]};
        const t=document.querySelector('#calibration-target');
        const phase=document.querySelector('#calibration-screen').dataset.phase;
        let x=t.hidden ? .5 : parseFloat(t.style.left)/100,y=t.hidden ? .5 : parseFloat(t.style.top)/100;
        if (window.shifted) x+=.08;
        if (phase==='check' && !t.hidden && window.badCheck && x<.4 && y<.4) x+=window.badCheck==='mild'?.16:.32;
        const l=Array.from({length:478},()=>({x:.5,y:.5}));
        const set=(i,x,y)=>l[i]={x,y};
        set(33,.28,.40);set(133,.44,.40);set(159,.36,.37);set(145,.36,.43);
        set(362,.56,.40);set(263,.72,.40);set(386,.64,.37);set(374,.64,.43);
        set(468,.36+(x-.5)*.032,.40+(y-.5)*.021);
        set(473,.64+(x-.5)*.032,.40+(y-.5)*.021);
        if (window.moved) set(1,.7,.65);
        else if (window.shifted) set(1,.555,.5);
        return {faceLandmarks:[l]};
      }})};`,
  }));
  await page.locator('#camera-consent').check();
  await page.locator('#camera-open').click();
  await page.getByRole('button', { name: '自动九点校准' }).click();
  const dialog = page.locator('#calibration-screen');
  const target = page.locator('#calibration-target');
  await target.waitFor();
  assert.equal(await target.evaluate(el => el.tagName), 'DIV');
  assert.equal(await dialog.locator('.calibration-steps i').count(), 9);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('#capture').isDisabled());
  await page.evaluate(() => { window.noEyes = true; window.badCheck = true; });
  await page.locator('#calibrate').click();
  await page.waitForFunction(() => document.querySelector('#calibration-hint').textContent.includes('双眼可见'));
  assert.equal(await page.locator('#calibration-count').innerText(), '1 / 9');
  await page.evaluate(() => { window.noEyes = false; });
  const acquisitionStarted = Date.now();
  await page.waitForFunction(() => {
    const box = document.querySelector('#calibration-target').getBoundingClientRect();
    const bounds = document.querySelector('#calibration-screen').getBoundingClientRect();
    return document.querySelector('#calibration-count').textContent === '2 / 9' &&
      Math.abs(box.x + box.width / 2 - bounds.x - bounds.width * .1) < 2 && box.y > 60;
  });
  if (screenshots) await page.screenshot({ path: path.join(screenshots, `deattention-calibration-${width}.png`) });
  await waitForPhase('check');
  assert.equal(await dialog.locator('.calibration-steps i').count(), 5);
  assert.ok(await page.locator('#capture').isDisabled());
  await waitForPhase('repair');
  const elapsed = Date.now() - acquisitionStarted;
  assert.ok(elapsed < 14000, 'nine points and the first five checks should finish without the old long hold');
  console.log(`Calibration at ${width}px: first 9 + 5 readings in ${(elapsed / 1000).toFixed(1)}s with a simulated camera.`);
  assert.equal(await dialog.locator('.calibration-steps i').count(), 1);
  await page.evaluate(value => { window.badCheck = value; }, width === 390 ? true : 'mild');
  await waitForPhase('check');
  await dialog.waitFor({ state: 'hidden' });
  assert.match(await page.locator('#calibration-error').innerText(), /平均偏差 \d+ px · 最大偏差 \d+ px/);
  assert.equal(submissions, 0);
  if (width === 390) {
    assert.equal(await page.locator('#calibration-verdict').innerText(), '五点验证 · 建议重校');
    assert.ok(await page.locator('#capture').isDisabled());
    await page.locator('#calibrate').click();
    await page.setViewportSize({ width: 850, height: 390 });
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await page.locator('#capture').isDisabled());
    await page.locator('#camera-stop').click();
    return;
  }
  let disconnected = true;
  await page.route('**/api/gaze', route => {
    if (disconnected) return route.abort('failed');
    return route.fulfill({ json: { points: route.request().postDataJSON() } });
  });
  assert.equal(await page.locator('#calibration-verdict').innerText(), '五点验证 · 可采集，偏差略高');
  await page.getByRole('button', { name: '开始采集' }).click();
  await page.waitForFunction(() => document.querySelector('#delivery-state').textContent.includes('本机预览中'));
  await page.getByText('热图', { exact: true }).click();
  assert.equal(await page.locator('#received-count').innerText(), '0 个已确认注视点');
  assert.ok(await page.locator('#gaze-overlay').evaluate(canvas =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value > 100)));
  disconnected = false;
  await page.waitForFunction(() => document.querySelector('#delivery-state').textContent === '服务器已接收');
  assert.ok(submissions > 0);
  const beforeShift = await page.locator('#received-count').innerText();
  await page.evaluate(() => { window.shifted = true; });
  await page.waitForFunction(previous => Number.parseInt(document.querySelector('#received-count').value, 10) >= Number.parseInt(previous, 10) + 5, beforeShift);
  assert.doesNotMatch(await page.locator('#studio-message').innerText(), /跟踪暂停/);
  const correctionStarted = Date.now();
  await page.getByRole('button', { name: '快速校正' }).click();
  await waitForPhase('quick');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#calibration-verdict').innerText(), '快速校正完成');
  assert.equal(await page.getByRole('button', { name: '停止采集' }).isEnabled(), true);
  const correctionTime = Date.now() - correctionStarted;
  assert.ok(correctionTime < 4000, 'two-point recenter should be brief');
  console.log(`Two-point recenter completed in ${(correctionTime / 1000).toFixed(1)}s with a simulated camera.`);
  await page.evaluate(() => { window.moved = true; });
  await page.waitForFunction(() => document.querySelector('#studio-message').textContent.includes('跟踪暂停'));
  await page.evaluate(() => { window.moved = false; });
  await page.waitForFunction(() => document.querySelector('#studio-message').textContent.includes('正在采集'));
  await page.waitForFunction(() => Number.parseInt(document.querySelector('#received-count').value, 10) >= 6);
  await page.getByRole('button', { name: '关闭摄像头' }).click();
  assert.equal(await page.locator('#camera-preview').evaluate(v => v.srcObject), null);
  await page.getByRole('button', { name: '清空结果' }).click();
  assert.equal(await page.locator('#received-count').innerText(), '0 个已确认注视点');
  assert.ok(await page.locator('#gaze-overlay').evaluate(canvas =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.every(value => value === 0)));
}

async function verify() {
  const { checks, fitCalibration, fitRect, poseMatches, recenterCalibration, stableFixation, suspectTargets, targets, validateCalibration } = await import('./gaze-math.mjs');
  assert.deepEqual(fitRect(600, 450, 450, 450), { left: 75, top: 0, width: 450, height: 450 });
  assert.equal(fitCalibration(targets.map(point => ({ point, features: [0, 0, 0, 0] }))), null);
  const model = fitCalibration(targets.map(point => ({ point, features: [...point, 0, 0] })));
  assert.ok(model([.33, .67, 0, 0]).every((value, i) => Math.abs(value - [.33, .67][i]) < .03));
  assert.equal(fitCalibration(targets.map(point => ({ point, features: [point[0], 0, 0, 0] }))), null);
  const steady = [.01, -.02, .5, .45, .24, 0, 0, 0];
  assert.deepEqual(stableFixation(Array(5).fill(steady)), steady);
  assert.equal(stableFixation(Array(4).fill(steady)), null);
  assert.ok(poseMatches([.01, -.02, .56, .45, .24, 0, .12, 0], steady));
  assert.equal(poseMatches([.01, -.02, .66, .45, .24, 0, .25, 0], steady), false);
  assert.deepEqual(stableFixation([...Array(10).fill(steady), [.5, .1, .9, .1]]), steady);
  assert.equal(stableFixation(Array.from({ length: 11 }, (_, i) => [i * .005, 0, .5, .45, .24])), null);
  const training = targets.map(point => ({ point, features: [...point, 0, 0] }));
  training[3].features = [.33, .77, 0, 0];
  assert.ok(suspectTargets(training).includes(3));
  const heldOut = checks[0].map(point => ({ point, features: [...point, 0, 0] }));
  const anchor = { point: [.5, .5], features: [.58, .46] };
  const check = { point: [.72, .36], features: [.8, .32] };
  const correction = recenterCalibration(features => features, anchor, check, 1280, 720);
  assert.ok(correction && correction.error < 1);
  assert.equal(recenterCalibration(features => features, anchor, { ...check, features: [.36, .7] }, 1280, 720), null);
  assert.equal(recenterCalibration(features => features, anchor, { ...check, features: check.point }, 1280, 720), null);
  assert.ok(validateCalibration(model, heldOut, 1280, 720).passed);
  const approximate = validateCalibration(([x, y]) => [x + .09, y], heldOut, 1280, 720);
  assert.equal(approximate.passed, false);
  assert.equal(approximate.usable, true);
  assert.equal(validateCalibration(() => [.5, .5], heldOut, 1280, 720).usable, false);

  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  try {
    for (const width of [1240, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 850 }, permissions: ['camera'], reducedMotion: 'reduce' });
      const response = await page.goto(new URL('studio/', base).href);
      assert.equal(response.status(), 200);
      if (base.startsWith('https:')) {
        assert.match(response.headers()['permissions-policy'], /camera=\(self\)/);
        assert.match(response.headers()['content-security-policy'], /gaze-api\.dycproject\.dpdns\.org/);
      }
      assert.equal(await page.locator('h1').innerText(), 'lab');
      assert.equal(await page.locator('.studio-footnote').count(), 0);
      assert.equal(await page.locator('.studio-consent-mark path').count(), 2);
      assert.equal(await page.locator('#camera-open').isDisabled(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.ok(await page.locator('#studio-pattern').isVisible());
      assert.equal(await page.locator('.studio-camera-kit .studio-meet-icon path').count(), 4);
      if (screenshots) await page.locator('#stage').screenshot({ path: path.join(screenshots, `deattention-upload-${width}.png`) });
      await page.locator('#media-input').setInputFiles(path.join(__dirname, '../optical-scan-v2.png'));
      await page.locator('#stimulus-image').waitFor();
      assert.equal(await page.locator('#studio-pattern').isVisible(), true);
      await page.locator('#remove-media').click();
      assert.ok(await page.locator('#studio-pattern').isVisible());
      assert.equal(await page.locator('#file-name').innerText(), '未选择文件');
      await page.locator('#media-input').setInputFiles(path.join(__dirname, '../optical-scan-v2.png'));
      await page.locator('#stimulus-image').waitFor();
      assert.equal(await page.locator('#camera-open').isDisabled(), true);
      if (screenshots) await page.screenshot({ path: path.join(screenshots, `deattention-studio-${width}.png`), fullPage: true });

      if (width === 390) {
        await testHeatmap(page);
        await page.locator('#media-input').setInputFiles(path.join(__dirname, '../../web/media/video-1-gaze.mp4'));
        await page.locator('#video-controls').waitFor();
        let releaseFirst;
        const delayed = new Promise(resolve => { releaseFirst = resolve; });
        let firstRequested = false;
        const videoOriginal = await fs.readFile(path.join(__dirname, '../../web/media/video-1-gaze.mp4'));
        await page.route('**/api/predictions**', async route => {
          const req = route.request();
          if (req.url().endsWith('/uploads')) return route.fulfill({ status: 201, json: { id: 'b'.repeat(32), token: 'B'.repeat(43) } });
          if (req.method() === 'PUT') return route.fulfill({ json: { offset: Number(req.url().split('/').at(-1)) + req.postDataBuffer().length } });
          if (req.url().endsWith('/complete')) return route.fulfill({ status: 202, json: { sha256: createHash('sha256').update(videoOriginal).digest('hex') } });
          if (req.method() === 'DELETE') return route.fulfill({ json: { deleted: true } });
          if (req.url().endsWith('/frames/0')) {
            firstRequested = true;
            await delayed;
            return route.fulfill({ body: Buffer.from(new Float32Array([.9, .1]).buffer), contentType: 'application/octet-stream' });
          }
          if (req.url().endsWith('/frames/1')) return route.fulfill({
            body: Buffer.from(new Float32Array([.01, .99]).buffer), contentType: 'application/octet-stream',
          });
          return route.fulfill({ json: { state: 'ready', frames: 2, width: 2, height: 1, times: [0, .5] } });
        });
        await page.locator('#upload-consent').check();
        await page.locator('#upload-model').click();
        await page.locator('#prediction-loading').waitFor();
        await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('正在载入'));
        assert.equal(await page.locator('.prediction-loader-ring').evaluate(el => getComputedStyle(el).animationName), 'none');
        if (screenshots) await page.locator('.studio-workspace').screenshot({ path: path.join(screenshots, 'deattention-predicting-mobile.png') });
        await page.locator('#video-seek').press('End');
        await page.waitForFunction(() => document.querySelector('#stimulus-video').currentTime > .5);
        assert.ok(firstRequested);
        releaseFirst();
        await page.locator('#prediction-loading').waitFor({ state: 'hidden' });
        assert.ok(await page.locator('#gaze-overlay').evaluate(canvas => {
          const ctx = canvas.getContext('2d');
          return ctx.getImageData(0, 0, 1, 1).data[3] < ctx.getImageData(canvas.width - 1, 0, 1, 1).data[3];
        }));
        await page.locator('#delete-upload').click();
        await page.locator('#delete-upload').waitFor({ state: 'hidden' });
        await page.locator('#video-seek').press('Home');
        await page.getByRole('button', { name: '播放视频' }).click();
        await page.waitForFunction(() => document.querySelector('#stimulus-video').currentTime > .15);
        await testCalibration(page, width);
        await page.close();
        continue;
      }

      const original = await fs.readFile(path.join(__dirname, '../optical-scan-v2.png'));
      const id = 'a'.repeat(32);
      const token = 'A'.repeat(43);
      let saved = false;
      let uploads = 0;
      let polls = 0;
      let frames = 0;
      let failFrame = false;
      const loader = page.locator('#prediction-loading');
      let uploadOffline = true;
      const received = [];
      let checkOffset = false;
      await page.route('**/api/predictions**', async route => {
        const req = route.request();
        if (req.url().endsWith('/uploads')) {
          if (uploadOffline) return route.abort('failed');
          assert.equal(req.postDataJSON().size, original.length);
          assert.equal(req.headers()['x-upload-consent'], 'original-v1');
          return route.fulfill({ status: 201, json: { id, token } });
        }
        if (req.method() === 'PUT') {
          received.push(req.postDataBuffer());
          assert.equal(await loader.locator('.lab-transfer progress').count(), 1);
          assert.ok(await loader.locator('.lab-transfer progress').evaluate(el => el.value < 100));
          assert.ok(await loader.locator('.lab-transfer').isVisible());
          assert.equal(await loader.locator('.prediction-loader').isVisible(), false);
          if (received.length === 1) {
            checkOffset = true;
            return route.fulfill({ status: 502 });
          }
          return route.fulfill({ json: { offset: Number(req.url().split('/').at(-1)) + req.postDataBuffer().length } });
        }
        if (checkOffset) {
          assert.equal(req.method(), 'GET');
          checkOffset = false;
          return route.fulfill({ json: { state: 'uploading', offset: received[0].length, size: original.length } });
        }
        if (req.url().endsWith('/complete')) {
          assert.deepEqual(Buffer.concat(received), original);
          saved = true;
          uploads++;
          return route.fulfill({ status: 202, json: { sha256: createHash('sha256').update(original).digest('hex') } });
        }
        assert.equal(req.headers().authorization, `Bearer ${token}`);
        if (req.method() === 'DELETE') {
          saved = false;
          return route.fulfill({ json: { deleted: true } });
        }
        if (req.url().endsWith('/original')) return route.fulfill({ body: original, contentType: 'image/png' });
        if (req.url().endsWith('/frames/0')) {
          frames++;
          if (frames === 1 || failFrame) return route.fulfill({ status: 503 });
          return route.fulfill({ body: Buffer.from(new Float32Array([.1, .05, .7, .15]).buffer), contentType: 'application/octet-stream' });
        }
        if (++polls === 1) return route.fulfill({ json: { state: 'queued' } });
        if (polls === 2) return route.fulfill({ json: { state: 'running', frames: 1 } });
        return route.fulfill({ json: { state: 'ready', frames: 1, width: 2, height: 2, times: [0] } });
      });
      assert.equal(await page.locator('#upload-model').isDisabled(), true);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.locator('#upload-consent').check();
      await page.locator('#upload-model').click();
      await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('无法连接模型服务'));
      assert.equal(await page.locator('#stimulus-image').isVisible(), true);
      assert.equal(await page.locator('#studio-pattern').isVisible(), true);
      uploadOffline = false;
      await page.locator('#upload-model').click();
      await loader.waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.querySelector('.lab-transfer progress').value === 100);
      await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('逐帧推理'));
      assert.equal(await loader.locator('.lab-transfer progress').last().evaluate(el => el.value), 100);
      assert.ok(await loader.locator('.prediction-loader').isVisible());
      assert.equal(await loader.evaluate(el => el.parentElement.id), 'media-frame');
      assert.equal(await loader.locator('.prediction-loader > span').count(), 10);
      assert.equal(await loader.locator('.prediction-loader-ring').evaluate(ring => getComputedStyle(ring).animationDuration), '2s');
      assert.equal(await page.locator('#stage').getAttribute('aria-busy'), 'true');
      if (screenshots) await page.locator('#stage').screenshot({ path: path.join(screenshots, 'deattention-predicting.png') });
      await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('重新载入'));
      assert.ok(await loader.isVisible());
      await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('预测完成'));
      assert.equal(saved, true);
      assert.equal(await loader.isVisible(), false);
      assert.equal(frames, 2);
      await page.waitForFunction(() => document.querySelector('#gaze-overlay').getContext('2d')
        .getImageData(0, 0, 1, 1).data[3] > 0);
      failFrame = true;
      await page.reload();
      await page.locator('#retry-prediction').waitFor();
      assert.equal(await loader.isVisible(), false);
      assert.equal(await page.locator('#stage').getAttribute('aria-busy'), 'false');
      assert.equal(frames, 5);
      failFrame = false;
      await page.locator('#retry-prediction').click();
      await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('预测完成'));
      assert.equal(await page.locator('#stimulus-image').isVisible(), true);
      await page.locator('#media-input').setInputFiles(path.join(__dirname, '../optical-scan-v2.png'));
      await page.waitForFunction(() => document.querySelector('#gaze-overlay').getContext('2d')
        .getImageData(0, 0, 1, 1).data[3] > 0 && document.querySelector('#file-name').textContent === 'optical-scan-v2.png');
      assert.equal(uploads, 1);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.locator('#delete-upload').click();
      await page.locator('#delete-upload').waitFor({ state: 'hidden' });
      assert.equal(saved, false);
      await page.getByText('注视点', { exact: true }).click();

      await testCalibration(page, width);
      await page.close();
    }
    const raw = await browser.newPage({ permissions: ['camera'] });
    await raw.goto(new URL('studio/', base).href);
    await raw.locator('#media-input').setInputFiles(path.join(__dirname, '../optical-scan-v2.png'));
    await raw.locator('#camera-consent').check();
    await raw.locator('#camera-open').click();
    await raw.waitForFunction(() => !document.querySelector('#calibrate').disabled, null, { timeout: base.startsWith('https:') ? 190000 : 60000 });
    assert.ok(await raw.locator('#camera-preview').evaluate(v => v.srcObject.active));
    await raw.getByRole('button', { name: '关闭摄像头' }).click();
    await raw.close();
  } finally {
    await browser.close();
  }
  console.log('Studio: loader, frame retry, session restore, seeking, model startup and simulated calibration verified.');
}

verify().catch(problem => { console.error(problem); process.exitCode = 1; });
