'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('../../web/.checks/node_modules/playwright-core');
const base = new URL(process.env.DEATTENTION_PREVIEW_URL || 'http://127.0.0.1:4174/');
const url = new URL('simulator/', base).href;
const screenshots = process.env.DEATTENTION_SCREENSHOTS;
const root = path.join(__dirname, '..');

async function demoFixture(browser, options) {
  const page = await browser.newPage(options);
  const body = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  await page.route(url.href, route => route.fulfill({ contentType: 'text/html', body }));
  return page;
}

async function waitSample(page, id) {
  await page.waitForFunction(id => document.getElementById('feed-sample').textContent === `SAMPLE ${id}`, id);
}

function play(page) {
  return page.waitForFunction(() => {
    const video = document.querySelector('#feed-media video');
    return video && !video.paused && video.currentTime > 0.07 && document.getElementById('feed-buffer').hidden;
  });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  try {
    const page = await demoFixture(browser, { viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base.href);
    await page.locator('#site-entry').waitFor({ state: 'hidden' });
    await page.locator('.main-nav a[href="./simulator/"]').click();
    await page.waitForURL(url);
    await page.locator('#site-entry').waitFor({ state: 'hidden' });
    const requests = [];
    page.on('request', request => requests.push([request.method(), new URL(request.url())]));
    await waitSample(page, '01');
    assert.equal(await page.locator('#feed-monitor').getAttribute('open'), '');
    assert.equal(await page.locator('#feed-prev').isDisabled(), true);
    await play(page);
    assert.equal(await page.locator('video').evaluate(video => video.muted), true);
    assert.equal(await page.locator('#feed-start').isVisible(), false);
    await page.locator('#feed-next').click();
    await waitSample(page, '02');
    await play(page);
    assert.match(await page.locator('#feed-output').innerText(), /05/);
    assert.match(await page.locator('#feed-reason').innerText(), /快划/);
    let allowRecommendation;
    const waitToRespond = new Promise(resolve => { allowRecommendation = resolve; });
    await page.route('**/api/simulator/recommend', async route => {
      const response = await route.fetch();
      await waitToRespond;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.keyboard.press('ArrowDown');
    try {
      await page.locator('#feed-flow[data-phase="pending"]').waitFor();
      assert.equal(await page.locator('#feed-result-value').innerText(), '等待后端');
      assert.equal(await page.locator('#feed-branch-diverse').getAttribute('aria-current'), null);
      assert.match(await page.locator('#feed-input').innerText(), /02/);
      assert.ok(await page.locator('.feed-step').nth(2).evaluate(step =>
        step.getAnimations().some(animation => animation.animationName === 'feed-scan')));
    } finally {
      allowRecommendation();
    }
    await waitSample(page, '05');
    assert.match(await page.locator('#feed-result-label').innerText(), /后端选择/);
    assert.equal(await page.locator('#feed-result-value').innerText(), '样本 05');
    assert.match(await page.locator('#feed-trace').innerText(), /优先换类/);
    assert.match(await page.locator('#feed-input').innerText(), /02/);
    assert.equal(await page.locator('#feed-flow').getAttribute('data-phase'), 'server');
    assert.equal(await page.locator('#feed-branch-diverse').getAttribute('aria-current'), 'step');
    assert.ok(await page.locator('#feed-result-value').evaluate(result => result.getAnimations().length > 0));
    if (screenshots) {
      await page.waitForFunction(() => document.getElementById('feed-result-value').getAnimations().every(a => a.playState === 'finished'));
      await page.screenshot({ path: path.join(screenshots, 'deattention-simulator-desktop.png') });
    }
    await play(page);
    assert.equal(await page.locator('#feed-skips').innerText(), '2');
    await page.locator('#feed-play').click();
    const elapsed = await page.locator('#feed-elapsed').innerText();
    await page.waitForTimeout(470);
    assert.equal(await page.locator('#feed-elapsed').innerText(), elapsed);
    await page.locator('#feed-mute').click();
    assert.equal(await page.locator('video').evaluate(video => video.muted), false);
    await page.locator('#feed-stage').hover();
    await page.mouse.wheel(0, -125);
    await waitSample(page, '02');
    await page.waitForTimeout(260);
    await page.mouse.wheel(0, -48);
    await page.waitForTimeout(260);
    await page.mouse.wheel(0, -24);
    assert.equal(await page.locator('#feed-sample').innerText(), 'SAMPLE 02');
    assert.match(await page.locator('#feed-reason').innerText(), /已浏览/);
    await page.locator('#feed-next').click();
    await waitSample(page, '05');
    assert.equal(await page.locator('#feed-switches').innerText(), '4');
    await page.route('**/api/simulator/recommend', route => route.fulfill({ status: 503 }));
    await page.locator('#feed-next').click();
    await page.locator('#feed-flow[data-phase="fallback"]').waitFor();
    assert.match(await page.locator('#feed-result-label').innerText(), /本地选择/);
    await page.unroute('**/api/simulator/recommend');
    for (let i = 0; i < 10 && await page.locator('#feed-next').isEnabled(); i++) {
      await page.locator('#feed-next').click();
      await page.waitForFunction(() => document.getElementById('feed-flow').dataset.phase !== 'pending');
    }
    assert.equal(await page.locator('#feed-next').isDisabled(), true);
    assert.equal(await page.locator('#feed-output').innerText(), '没有更多样本');
    await page.locator('#feed-reset').click();
    await waitSample(page, '01');
    await play(page);
    assert.equal(await page.locator('#feed-switches').innerText(), '0');

    await page.route('**/video-2-gaze.mp4', route => route.abort());
    await page.locator('#feed-next').click();
    await page.locator('#feed-error').waitFor();
    await page.unroute('**/video-2-gaze.mp4');
    await page.locator('#feed-retry').click();
    await play(page);
    assert.equal(await page.locator('#feed-error').isVisible(), false);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await page.locator('video').evaluate(v => v.paused), true);
    assert.ok(requests.every(([method, target]) => target.origin === base.origin &&
      (['GET', 'HEAD'].includes(method) && !target.pathname.startsWith('/api/') ||
      method === 'POST' && target.pathname === '/api/simulator/recommend')));
    assert.deepEqual(errors, []);
    await page.close();

    const blocked = await demoFixture(browser, { reducedMotion: 'reduce' });
    await blocked.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      let blockFirstAttempt = true;
      HTMLMediaElement.prototype.play = function () {
        if (blockFirstAttempt) {
          blockFirstAttempt = false;
          return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
        }
        return play.call(this);
      };
    });
    await blocked.goto(url);
    await blocked.locator('#feed-start').waitFor({ state: 'visible' });
    assert.equal(await blocked.locator('#feed-error').isVisible(), false);
    await blocked.locator('#feed-start').click();
    await play(blocked);
    await blocked.close();

    const immersive = await demoFixture(browser, { viewport: { width: 1440, height: 900 } });
    await immersive.goto(url);
    await play(immersive);
    await immersive.locator('#site-entry').waitFor({ state: 'hidden' });
    await immersive.waitForFunction(() => Number(getComputedStyle(document.querySelector('#feed')).opacity) > .98);
    await immersive.locator('#feed-like').check();
    assert.equal(await immersive.locator('#feed-save').count(), 0);
    await immersive.locator('#feed-subscribe').click();
    assert.equal(await immersive.locator('#feed-subscribe').getAttribute('aria-pressed'), 'true');
    assert.equal(await immersive.locator('#feed-like').isChecked(), true);
    const player = immersive.locator('#feed-media video');
    const originalVideo = await player.elementHandle();
    const stageBefore = await immersive.locator('#feed-stage').boundingBox();
    const monitor = immersive.locator('#feed-monitor');
    const glass = immersive.locator('.feed-monitor-glass');
    assert.ok(await glass.evaluate(node => node.getAnimations({ subtree: true })
      .some(animation => animation.animationName === 'feed-glass-bounce')));
    await monitor.locator('summary').click();
    assert.equal(await monitor.locator('.feed-monitor-body').isVisible(), false);
    const toggle = immersive.locator('#feed-immersive');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await immersive.locator('.masthead').isVisible(), false);
    assert.equal(await glass.isVisible(), false);
    const stageAfter = await immersive.locator('#feed-stage').boundingBox();
    assert.ok(stageAfter.height > stageBefore.height);
    assert.ok(Math.abs(stageAfter.x + stageAfter.width / 2 - 720) < 2);
    assert.equal(await player.evaluate((node, original) => node === original && !node.paused, originalVideo), true);
    if (screenshots) await immersive.screenshot({ path: path.join(screenshots, 'deattention-simulator-immersive.png') });
    await immersive.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await glass.isVisible(), true);
    assert.equal(await monitor.getAttribute('open'), null);
    await monitor.locator('summary').click();
    assert.equal(await monitor.getAttribute('open'), '');
    await immersive.locator('#feed-next').click();
    await waitSample(immersive, '02');
    assert.equal(await immersive.locator('#feed-like').isChecked(), false);
    await immersive.locator('#feed-prev').click();
    await waitSample(immersive, '01');
    assert.equal(await immersive.locator('#feed-like').isChecked(), true);
    await immersive.reload();
    await play(immersive);
    await immersive.close();

    const reminders = await demoFixture(browser, { reducedMotion: 'reduce' });
    await reminders.clock.install();
    await reminders.goto(url);
    await reminders.locator('#feed-break-toggle').check();
    await play(reminders);
    await reminders.clock.fastForward(300_100);
    await reminders.locator('#feed-break').waitFor();
    assert.equal(await reminders.locator('video').evaluate(v => v.paused), true);
    await reminders.locator('#feed-continue').click();
    await play(reminders);
    await reminders.clock.fastForward(300_100);
    await reminders.locator('#feed-break').waitFor();
    await reminders.locator('#feed-leave').click();
    assert.equal(await reminders.locator('#feed-output').innerText(), '观看已结束');
    await reminders.locator('#feed-play').click();
    await play(reminders);
    assert.equal(await reminders.locator('#feed-switches').innerText(), '0');
    await reminders.close();

    for (const [width, height] of [[700, 613], [390, 812], [320, 620], [409, 465]]) {
      const mobile = await demoFixture(browser, { viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
      await mobile.goto(url);
      await waitSample(mobile, '01');
      await play(mobile);
      assert.equal(await mobile.locator('video').evaluate(video => video.muted), true);
      assert.equal(await mobile.locator('#feed-monitor').getAttribute('open'), null);
      assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), width);
      const summary = mobile.locator('#feed-monitor summary');
      await summary.tap();
      await mobile.locator('#feed-monitor[open]').waitFor({ timeout: 2000 });
      assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), width);
      if (screenshots && width === 390) {
        await mobile.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
        await mobile.screenshot({ path: path.join(screenshots, 'deattention-simulator-mobile-monitor.png'), fullPage: true });
      }
      // Reset before injecting a separate touch gesture via CDP.
      await mobile.reload();
      await waitSample(mobile, '01');
      await mobile.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      const stage = mobile.locator('#feed-stage');
      const { x, y, width: stageWidth, height: stageHeight } = await stage.boundingBox();
      assert.ok(y + stageHeight < height, 'video stage should fit in the first viewport');
      const controls = await mobile.locator('.feed-transport').boundingBox();
      assert.ok(controls.y + controls.height <= height, 'video controls should fit in the first viewport');
      const client = await mobile.context().newCDPSession(mobile);
      const sx = Math.round(x + stageWidth / 2), sy = Math.round(y + stageHeight / 2);
      await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: sy }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sx + 12, y: sy - 33 }] });
      await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await client.detach();
      await waitSample(mobile, '02');
      await mobile.locator('#feed-monitor summary').press('Enter');
      await mobile.locator('#feed-monitor[open]').waitFor();
      assert.equal(await mobile.locator('#feed-result-value').innerText(), '样本 02');
      assert.equal(await mobile.locator('#feed-result-value').evaluate(result => result.getAnimations().length), 0);
      assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), width);
      if (screenshots && width === 390) {
        await mobile.locator('#feed-monitor summary').blur();
        await mobile.locator('.feed-monitor-glass').screenshot({ path: path.join(screenshots, 'deattention-simulator-mobile.png') });
      }
      await mobile.locator('#feed-immersive').tap();
      assert.equal(await mobile.locator('#feed-immersive').getAttribute('aria-pressed'), 'true');
      assert.equal(await mobile.locator('#feed-monitor').isVisible(), false);
      assert.ok((await mobile.locator('.feed-transport').boundingBox()).y + 44 <= height);
      await mobile.close();
    }

    if (process.env.DEATTENTION_CHECK_BUILD) {
      const withoutSamples = path.join(root, 'dist/simulator/index.html');
      const withSamples = path.join(root, 'dist-with-samples');
      assert.match(fs.readFileSync(path.join(withSamples, 'simulator/index.html'), 'utf8'), /data-samples="enabled"/);
      assert.deepEqual(new Set(fs.readdirSync(path.join(withSamples, 'web/media'))), new Set(
        Array.from({ length: 10 }, (_, i) => [`poster-${i + 1}.webp`, `video-${i + 1}-gaze.mp4`]).flat()));
      assert.equal(fs.existsSync(path.join(root, 'dist/web')), false);
      const empty = await browser.newPage({ reducedMotion: 'reduce' });
      const mediaRequests = [];
      empty.on('request', request => { if (request.url().includes('/web/media/')) mediaRequests.push(request.url()); });
      await empty.route(url, route => route.fulfill({ path: withoutSamples }));
      await empty.goto(url);
      await empty.locator('#feed-unavailable').waitFor();
      assert.equal(await empty.locator('#feed-layout').isVisible(), false);
      assert.deepEqual(mediaRequests, []);
      await empty.close();
    }

    const research = await browser.newPage({ reducedMotion: 'reduce' });
    const researchUrl = url + '?research=1';
    await research.context().addCookies([{ name: 'fixture_access', value: 'granted', url: base.href }]);
    const researchHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8')
      .replace('data-samples="enabled"', 'data-samples="research" data-pool-source="vps"');
    await research.route(researchUrl, route => route.fulfill({ contentType: 'text/html', body: researchHtml }));
    await research.route('**/__research/catalog', route => route.fulfill({ json: { ids: [11, 32, 101] } }));
    await research.route('**/__research/recommend', async route => {
      const headers = await route.request().allHeaders();
      return headers.cookie?.includes('fixture_access=granted')
        ? route.fulfill({ json: { nextId: 32, rule: 'order', candidates: 2, pool: 3, quickSkips: 1, engine: 'session-rules-v1' } })
        : route.fulfill({ status: 401 });
    });
    await research.route('**/__research/video/*.mp4', async route => {
      const fixture = await route.fetch({ url: new URL('web/media/video-1-gaze.mp4', base).href });
      return route.fulfill({ response: fixture });
    });
    await research.goto(researchUrl);
    await waitSample(research, '11');
    assert.match(await research.locator('#feed-provenance').innerText(), /VPS/);
    assert.match(await research.locator('#feed-candidates').innerText(), /候选就绪/);
    assert.equal(await research.locator('#feed-pool-meter').count(), 0);
    await play(research);
    await research.locator('#feed-next').click();
    await waitSample(research, '32');
    assert.equal(await research.locator('#feed-flow').getAttribute('data-phase'), 'server');
    assert.match(await research.locator('video').getAttribute('src'), /\/__research\/video\/32\.mp4$/);
    await research.unroute('**/__research/recommend');
    await research.route('**/__research/recommend', route => route.fulfill({ status: 503 }));
    await research.locator('#feed-next').click();
    await research.locator('#feed-flow[data-phase="error"]').waitFor();
    assert.equal(await research.locator('#feed-result-value').innerText(), '尚无结果');
    assert.equal(await research.locator('#feed-sample').innerText(), 'SAMPLE 32');
    await research.close();

    const licensed = await browser.newPage({ reducedMotion: 'reduce' });
    const licensedUrl = url + '?licensed=1';
    await licensed.route(licensedUrl, route => route.fulfill({ contentType: 'text/html', body: researchHtml }));
    await licensed.route('**/__research/catalog', route => route.fulfill({
      json: {
        ids: [11, 32, 101], engine: 'session-state-logit-v1',
        clips: [{ id: 11, category: 'food', duration: 10 }, { id: 32, category: 'tech', duration: 14 }, { id: 101, category: 'travel', duration: 8 }],
      },
    }));
    await licensed.route('**/__research/video/*.mp4', async route => {
      const fixture = await route.fetch({ url: new URL('web/media/video-1-gaze.mp4', base).href });
      return route.fulfill({ response: fixture });
    });
    let modelInput;
    await licensed.route('**/__research/recommend', route => {
      modelInput = route.request().postDataJSON();
      return route.fulfill({
        json: { nextId: 101, rule: 'model', candidates: 2, pool: 3,
          quickSkips: modelInput.quick ? modelInput.streak + 1 : 0, engine: 'session-state-logit-v1', score: .731 },
      });
    });
    await licensed.goto(licensedUrl);
    await play(licensed);
    await licensed.locator('#feed-next').click();
    await waitSample(licensed, '101');
    assert.equal(modelInput.history[0].id, 11);
    assert.ok(modelInput.history[0].watchMs > 0 && modelInput.gapMs >= modelInput.history[0].watchMs);
    assert.equal(await licensed.locator('#feed-phase').innerText(), '模型结果');
    assert.equal(await licensed.locator('#feed-result-value').innerText(), '样本 101');
    assert.match(await licensed.locator('#feed-trace').innerText(), /0\.731/);
    assert.equal(await licensed.locator('#feed-branch-diverse').getAttribute('aria-current'), 'step');
    await licensed.close();

    console.log('Simulator browser checks passed: playback, keyboard, wheel, touch, rules, reminder, retry and privacy.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
