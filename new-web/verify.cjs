const assert = require('node:assert/strict');
const { readFile, readdir } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('../web/.checks/node_modules/playwright-core');

const here = pathToFileURL(__dirname + path.sep);
const previewUrl = process.env.DEATTENTION_PREVIEW_URL;
const screenshots = process.env.DEATTENTION_SCREENSHOTS;

async function verify() {
  const [snippet, adopted] = await Promise.all(['sources/button.txt', 'source-ui.css'].map(file => readFile(new URL(file, here), 'utf8')));
  const source = snippet.match(/```css\s+([\s\S]+?)```/)[1];
  const normalize = css => css.replace(/#[\da-f]{3,8}\b/gi, '<color>').replace(/\s+/g, ' ').trim();
  assert.equal(normalize(adopted.split('.gaze-card {')[0]), normalize(source), 'Gooey button CSS must only change colors');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
  const url = previewUrl || new URL('index.html', here).href;
  try {
    for (const width of [1440, 700, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: width === 700 ? 613 : width > 1000 ? 900 : 812 }, reducedMotion: 'reduce' });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(url);
      assert.equal(await page.locator('h1').innerText(), 'DeAttention');
      assert.equal(await page.locator('.hero-word-toggle, .hero-coordinate, .gaze-caption p').count(), 0);
      assert.doesNotMatch(await page.locator('body').innerText(), /[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F]/u);
      assert.equal(await page.locator('.hero-word-window.is-animated').count(), 0);
      assert.equal(await page.locator('.section-reveal, .site-revealing').count(), 0);
      assert.equal(await page.locator('.hero-word').first().innerText(), '会话节奏');
      assert.match(await page.title(), /短视频会话节奏/);
      assert.equal(await page.locator('header .brand img').evaluate(img => img.complete && img.naturalWidth > 0), true);
      assert.equal(await page.locator('#site-entry').isVisible(), false);
      assert.equal(await page.locator('.history-step').count(), 4);
      const video = page.locator('#demo-video');
      assert.equal(await video.getAttribute('src'), null);
      assert.equal(await video.isVisible(), false);
      assert.equal(await page.locator('.gaze-deck .gaze-card').count(), 10);
      assert.equal(await page.locator('#orbit-toggle').isDisabled(), true);
      assert.equal(await page.locator('#shares blockquote').count(), 3);
      assert.match(await page.locator('#shares .section-mark').innerText(), /观看情景/);
      assert.equal(await page.locator('#shares figcaption').count(), 0);
      assert.doesNotMatch(await page.locator('#attention-model').innerText(), /眼动转盘目前仍展示/);
      assert.equal(await page.locator('main .hero-stroke-mark').count(), 0);
      const flat = page.locator('#shares .voice-card-flat');
      assert.equal(await flat.count(), 3);
      assert.equal(await page.locator('[data-agree-voice]').count(), 3);
      assert.equal(new Set(await flat.evaluateAll(cards => cards.map(card => getComputedStyle(card).backgroundColor))).size, 3);
      assert.equal(await page.locator('#research .evidence').count(), 0);
      assert.match(await page.locator('.gaze-caption').innerText(), /原假设回顾/);
      assert.equal(await page.locator('.gaze-card-media').first().evaluate(node => getComputedStyle(node).borderWidth), '0px');
      assert.equal(await page.locator('.gaze-card[style*="--color-card"]').count(), 0);
      assert.equal(await page.locator('.gaze-card').evaluateAll(cards => cards.every(card =>
        getComputedStyle(card, '::before').backgroundImage.includes(`/poster-${card.dataset.sample}.webp`))), true);
      assert.equal(await page.locator('.band').evaluateAll(bands => bands.every(band =>
        getComputedStyle(band).borderTopWidth === '0px')), true);
      assert.equal(await page.locator('#research .rq-list article').count(), 5);
      assert.match(await page.locator('#rq-transition').innerText(), /未发现热区重叠度与继续看的稳定关系/);
      assert.match(await page.locator('#rq-inertia').innerText(), /65\.4% 降到 16\.4%/);
      assert.match(await page.locator('#research .study-boundary').innerText(), /不能还原完整刷屏过程/);
      assert.match(await page.locator('#attention-model .model-state').innerText(), /已离线评估/);
      assert.match(await page.locator('#attention-model .model-reserve-copy').innerText(), /0\.531.+0\.715/);
      assert.equal(await page.locator('a[href="./studio/"]').count(), 2);
      assert.equal(await page.locator('input[type="file"]').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('a[href^="#"]'))
        .map(link => link.hash.slice(1)).filter(id => !document.getElementById(id))), []);
      await page.evaluate(() => document.fonts.ready);
      if (screenshots) await page.screenshot({ path: path.join(screenshots, `deattention-home-${width}.png`), fullPage: width !== 320 });
      if (width === 1440 || width === 390) {
        await page.locator('#demo').scrollIntoViewIfNeeded();
        await page.waitForFunction(() => Array.from(document.querySelectorAll('.gaze-cover img')).every(img => img.naturalWidth > 0));
        if (screenshots) await page.locator('#demo').screenshot({ path: path.join(screenshots, `deattention-orbit-${width}.png`) });
      }
      await page.locator('.hero-actions .c-button').click();
      assert.equal(new URL(page.url()).hash, '#motivation');
      const previousEra = page.getByRole('button', { name: '上一阶段' });
      const nextEra = page.getByRole('button', { name: '下一阶段' });
      assert.equal(await previousEra.isDisabled(), true);
      assert.equal(await page.locator('#history-era-1').isVisible(), true);
      await nextEra.click();
      assert.equal(await page.locator('#history-era-1').isVisible(), false);
      assert.equal(await page.locator('#history-era-2').isVisible(), true);
      if (screenshots) await page.locator('#motivation').screenshot({ path: path.join(screenshots, `deattention-motivation-${width}.png`) });
      await page.getByRole('button', { name: /短视频成为日常媒介/ }).click();
      assert.equal(await nextEra.isDisabled(), true);
      await previousEra.click();
      assert.equal(await page.locator('#history-era-3').isVisible(), true);
      const modelToggle = page.getByRole('button', { name: '固定显示模型详情' });
      const modelFields = page.locator('.model-slot-details > div');
      await modelToggle.press('Enter');
      assert.equal(await modelToggle.getAttribute('aria-pressed'), 'true');
      await page.waitForFunction(() => [...document.querySelectorAll('.model-slot-details > div')]
        .every(field => getComputedStyle(field).opacity === '1'));
      if (screenshots) await page.locator('#attention-model').screenshot({ path: path.join(screenshots, `deattention-model-${width}.png`) });
      await modelToggle.press('Enter');
      assert.equal(await modelToggle.getAttribute('aria-pressed'), 'false');
      assert.equal(await modelFields.count(), 3);
      await page.getByRole('button', { name: '隐私说明' }).click();
      assert.equal(await page.locator('dialog').evaluate(node => node.open), true);
      await page.getByRole('button', { name: '关闭' }).click();
      assert.equal(await page.locator('dialog').evaluate(node => node.open), false);
      await page.locator('.archive-folder summary').click();
      const folderSearch = page.getByRole('searchbox', { name: '搜索研究资料' });
      await folderSearch.fill('deepgaze');
      assert.equal(await page.locator('#archive-list a:visible').count(), 1);
      await folderSearch.fill('unknown-record');
      assert.equal(await page.locator('#archive-empty').isVisible(), true);
      await folderSearch.clear();
      assert.equal(await page.locator('#archive-list a:visible').count(), 15);
      if (screenshots && width !== 320) {
        await page.locator('#shares').screenshot({ path: path.join(screenshots, `deattention-voices-${width}.png`) });
        await page.locator('#archive').screenshot({ path: path.join(screenshots, `deattention-folder-${width}.png`) });
      }
      if (previewUrl && width === 1440) {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.getByRole('button', { name: '复制摘录', exact: true }).first().click();
        await page.locator('#share-feedback').waitFor({ state: 'attached' });
        const quote = await page.locator('#shares blockquote').first().innerText();
        await page.waitForFunction(async (content) => (await navigator.clipboard.readText()) === content,
          `${quote}（示例文案，非真实访谈）`);
        await page.locator('#shares').getByRole('link', { name: '关联研究' }).first().click();
        assert.equal(new URL(page.url()).hash, '#rq-session');
      }
      await page.locator('.archive-folder summary').click();
      assert.equal(await folderSearch.isVisible(), false);
      if (width === 1440 || width === 390) {
        const next = page.getByRole('button', { name: '下一个样本' });
        const previous = page.getByRole('button', { name: '上一个样本' });
        await next.click();
        assert.equal(await page.locator('#orbit-count').innerText(), '02 / 10');
        await page.getByRole('button', { name: '样本 02', exact: true }).click();
        await video.waitFor();
        assert.match(await page.locator('#demo-status').innerText(), /样本 02/);
        assert.equal(await video.evaluate(node => node.closest('.gaze-card').dataset.sample), '2');
        const play = page.getByRole('button', { name: '播放', exact: true });
        if (width === 1440) await play.click();
        else await play.press('Enter');
        await page.waitForFunction(() => document.querySelector('#demo-video').currentTime > 0.18, null, { timeout: 8000 });
        await page.getByRole('button', { name: '暂停', exact: true }).click();
        const seek = page.getByRole('slider', { name: '视频进度' });
        await seek.press('End');
        await page.waitForFunction(() => {
          const video = document.querySelector('#demo-video');
          return video.currentTime >= video.duration - 0.01 && !video.seeking;
        });
        await previous.click();
        await previous.click();
        assert.equal(await page.locator('#orbit-count').innerText(), '10 / 10');
        await page.getByRole('button', { name: '打开当前样本' }).click();
        await video.waitFor();
        assert.match(await page.locator('#demo-status').innerText(), /样本 10/);
        assert.equal(await video.evaluate(node => node.closest('.gaze-card').dataset.sample), '10');
        assert.equal(await page.locator('.gaze-card.is-selected').count(), 1);
        if (screenshots) await page.locator('#demo').screenshot({ path: path.join(screenshots, `deattention-orbit-playing-${width}.png`) });
        await page.getByRole('button', { name: '清空样本' }).click();
        assert.equal(await video.getAttribute('src'), null);
        assert.equal(await video.isVisible(), false);
        assert.equal(await page.locator('.gaze-deck .gaze-cover:not([hidden])').count(), 10);
      }
      await page.getByRole('link', { name: '返回顶部' }).click();
      assert.equal(new URL(page.url()).hash, '#top');
      assert.deepEqual(errors, []);
      if (previewUrl) assert.deepEqual(await page.context().cookies(), []);
      await page.close();
      console.log(`${width}px: responsive layout, quotes, folder search, navigation and privacy verified`);
    }
    const spinningPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
    await spinningPage.goto(url, { waitUntil: 'domcontentloaded' });
    const intro = spinningPage.locator('#site-entry');
    await intro.waitFor({ state: 'visible', timeout: 1200 });
    assert.equal(await intro.locator('.site-entry-word').getAttribute('aria-label'), 'deattention');
    assert.equal(await intro.locator('.site-entry-word > g').count(), 11);
    assert.equal(await intro.locator('.site-entry-spin').evaluate(el => getComputedStyle(el).animationDuration), '2s, 8s, 2s');
    assert.equal(await intro.locator('.entry-glitch').count(), 0);
    assert.equal(await intro.locator('.domino-spinner span').count(), 8);
    assert.equal(await intro.locator('.domino-spinner span').first().evaluate(el => {
      const style = getComputedStyle(el);
      return style.animationName === 'da-dominos' && style.backgroundColor === 'rgb(237, 247, 247)';
    }), true);
    if (screenshots) await spinningPage.screenshot({ path: path.join(screenshots, 'deattention-loading.png') });
    const waitForPageFade = (page, selector = 'body > main') => page.waitForFunction(selector => {
      const surface = document.querySelector(selector);
      if (!surface) return false;
      const style = getComputedStyle(surface);
      return style.animationName === 'da-page-in' && Number(style.opacity) < 1;
    }, selector);
    await waitForPageFade(spinningPage);
    await intro.waitFor({ state: 'hidden', timeout: 2300 });
    assert.ok(await spinningPage.locator('main').evaluate(node => Number(getComputedStyle(node).opacity)) < .65);
    await spinningPage.locator('.hero-word-window.is-animated').waitFor();
    const animatedWord = spinningPage.locator('.hero-word').first();
    const captionAnimation = await animatedWord.evaluate(word => {
      const { duration, iterations } = word.getAnimations()[0].effect.getTiming();
      return { duration, iterations };
    });
    assert.deepEqual(captionAnimation, { duration: 4000, iterations: 1 });
    const deck = spinningPage.locator('.gaze-deck');
    await spinningPage.locator('#archive-title').scrollIntoViewIfNeeded();
    await spinningPage.locator('#demo .gaze-orbit.is-in-view').waitFor({ state: 'detached' });
    await spinningPage.locator('#demo .gaze-orbit').scrollIntoViewIfNeeded();
    await spinningPage.waitForFunction(() => {
      const section = document.querySelector('#demo .gaze-orbit');
      const opacity = Number(getComputedStyle(section).opacity);
      return opacity > 0 && opacity < 1 && section.contains(document.querySelector('.gaze-deck'));
    });
    assert.equal(await spinningPage.locator('#demo-title > span').evaluate(node => getComputedStyle(node).animationName), 'none');
    const duration = await deck.evaluate(node => node.getAnimations().find(a => a.animationName === 'da-gaze-rotation').effect.getTiming().duration);
    assert.equal(duration, 20000);
    const firstTransform = await deck.evaluate(node => getComputedStyle(node).transform);
    await spinningPage.waitForFunction((initial) => getComputedStyle(document.querySelector('.gaze-deck')).transform !== initial, firstTransform);
    await spinningPage.getByRole('button', { name: '暂停旋转' }).click();
    assert.equal(await deck.evaluate(node => node.classList.contains('is-spinning')), false);
    await spinningPage.getByRole('button', { name: '继续旋转' }).click();
    assert.equal(await deck.evaluate(node => node.classList.contains('is-spinning')), true);
    await spinningPage.locator('#shares-title').scrollIntoViewIfNeeded();
    await spinningPage.locator('#shares .section-top.is-in-view').waitFor();
    await spinningPage.locator('#archive-title').scrollIntoViewIfNeeded();
    await spinningPage.locator('#shares .section-top.is-in-view').waitFor({ state: 'detached' });
    await spinningPage.locator('#shares-title').scrollIntoViewIfNeeded();
    await spinningPage.locator('#shares .section-top.is-in-view').waitFor();
    await spinningPage.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await deck.evaluate(node => getComputedStyle(node).animationPlayState), 'paused');
    await spinningPage.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await spinningPage.locator('#shares .section-top.is-in-view').waitFor();
    assert.equal(await deck.evaluate(node => getComputedStyle(node).animationPlayState), 'running');
    await spinningPage.getByRole('button', { name: '打开当前样本' }).click();
    await spinningPage.locator('#demo-video').waitFor();
    assert.equal(await deck.evaluate(node => node.classList.contains('is-spinning')), false);
    await spinningPage.getByRole('button', { name: '清空样本' }).click();
    assert.equal(await deck.evaluate(node => node.classList.contains('is-spinning')), true);
    await spinningPage.locator('.model-slot').hover();
    await spinningPage.waitForFunction(() => getComputedStyle(document.querySelector('.model-slot-details > div:last-child')).opacity === '1');
    assert.equal(await spinningPage.locator('#model-details-toggle').getAttribute('aria-pressed'), 'false');
    await spinningPage.goto(new URL('#research', url).href, { waitUntil: 'load' });
    await spinningPage.reload();
    assert.equal(await intro.isVisible(), false);
    if (previewUrl) {
      await spinningPage.route('**/studio/', async route => {
        await new Promise(resolve => setTimeout(resolve, 850));
        await route.continue();
      });
      await spinningPage.getByRole('navigation', { name: '主要导航' }).getByRole('link', { name: 'lab', exact: true }).click({ noWaitAfter: true });
      await intro.waitFor({ state: 'visible' });
      await spinningPage.getByRole('heading', { name: 'lab', exact: true }).waitFor();
      await spinningPage.waitForFunction(() => location.pathname === '/studio/' && !document.querySelector('#site-entry')?.hidden &&
        document.querySelector('#site-entry .domino-spinner span'));
      await waitForPageFade(spinningPage);
      await intro.waitFor({ state: 'hidden' });
      await spinningPage.goBack();
      await intro.waitFor({ state: 'hidden' });
      await spinningPage.unroute('**/studio/');
      await spinningPage.getByRole('navigation', { name: '主要导航' }).getByRole('link', { name: 'lab', exact: true }).click({ noWaitAfter: true });
      await spinningPage.waitForURL('**/studio/', { waitUntil: 'domcontentloaded' });
      await intro.waitFor({ state: 'visible', timeout: 2500 });
      if (screenshots) await spinningPage.screenshot({ path: path.join(screenshots, 'deattention-loading-handoff.png') });
      await intro.waitFor({ state: 'hidden' });
      await spinningPage.goto(new URL('simulator/', previewUrl).href, { waitUntil: 'domcontentloaded' });
      await waitForPageFade(spinningPage);
      await spinningPage.goto(new URL('not/a/page', previewUrl).href, { waitUntil: 'domcontentloaded' });
      await waitForPageFade(spinningPage, 'body > .not-found');
      const anchorPage = await browser.newPage({ viewport: { width: 532, height: 621 }, reducedMotion: 'no-preference' });
      await anchorPage.goto(new URL('#demo', previewUrl).href, { waitUntil: 'domcontentloaded' });
      await waitForPageFade(anchorPage);
      assert.equal(await anchorPage.locator('#site-entry').isVisible(), false);
      await anchorPage.locator('#demo .gaze-orbit.is-in-view').waitFor();
      await anchorPage.close();
      const motionOverride = await browser.newPage({ viewport: { width: 532, height: 621 }, reducedMotion: 'reduce' });
      await motionOverride.goto(new URL('?motion=on#demo', previewUrl).href, { waitUntil: 'domcontentloaded' });
      await waitForPageFade(motionOverride);
      assert.equal(await motionOverride.locator('html').getAttribute('data-content-motion'), 'on');
      await motionOverride.locator('.main-nav a[href="./simulator/"]').click({ noWaitAfter: true });
      await motionOverride.waitForURL('**/simulator/');
      await waitForPageFade(motionOverride);
      assert.equal(await motionOverride.locator('html').getAttribute('data-content-motion'), 'on');
      await motionOverride.goto(new URL('?motion=off', previewUrl).href);
      assert.equal(await motionOverride.locator('.site-revealing, .section-reveal').count(), 0);
      await motionOverride.close();
    }
    await spinningPage.close();
    console.log('Page and section fades, timeline and carousel rotation verified with and without motion.');
    if (previewUrl) {
      for (const width of [1440, 390]) {
        const missing = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: 'reduce' });
        const response = await missing.goto(new URL('not/a/page', previewUrl).href);
        assert.equal(response.status(), 404);
        assert.match(response.headers()['content-type'], /text\/html/);
        assert.equal(await missing.getByRole('heading', { name: '页面不见了' }).count(), 1);
        assert.equal(await missing.locator('.not-found-face').isVisible(), true);
        assert.equal(await missing.evaluate(() => document.documentElement.scrollWidth), width);
        if (screenshots) await missing.screenshot({ path: path.join(screenshots, `deattention-404-${width}.png`) });
        await missing.getByRole('link', { name: '返回首页' }).press('Enter');
        assert.equal(new URL(missing.url()).pathname, '/');
        await missing.close();
      }
      for (const retired of ['studio.html', 'web/media/video-57222-gaze.mp4', 'web/media/poster-57222.webp']) {
        const response = await fetch(new URL(retired, previewUrl));
        assert.equal(response.status, 404);
      }
      const clip = await fetch(new URL('web/media/video-1-gaze.mp4', previewUrl), { headers: { Range: 'bytes=0-255' } });
      assert.equal(clip.status, 206);
      assert.equal((await clip.arrayBuffer()).byteLength, 256);
      const poster = await fetch(new URL('web/media/poster-1.webp', previewUrl), { method: 'HEAD' });
      assert.equal(poster.headers.get('Content-Type'), 'image/webp');
      console.log('Inline video playback and seeking verified; no separate studio or unlisted media is served.');
    }
    if (process.env.DEATTENTION_CHECK_BUILD) {
      const exported = await browser.newPage({ reducedMotion: 'reduce' });
      await exported.goto(new URL('dist/index.html', here).href);
      assert.equal(await exported.locator('.gaze-public-note').isVisible(), true);
      assert.equal(await exported.locator('.gaze-orbit').isVisible(), false);
      assert.equal(await exported.locator('img[src$=".webp"], video[src]').count(), 0);
      assert.equal((await readdir(new URL('dist/', here))).includes('web'), false);
      assert.equal((await readdir(new URL('dist/', here))).includes('404.html'), true);
      await exported.goto(new URL('dist-with-samples/index.html', here).href);
      await exported.waitForFunction(() => [...document.querySelectorAll('.gaze-cover img')].every(img => img.naturalWidth > 0));
      await exported.getByRole('button', { name: '打开当前样本' }).click();
      await exported.locator('#demo-video').waitFor();
      assert.equal((await readdir(new URL('dist-with-samples/web/media/', here))).length, 20);
      await exported.close();
      console.log('Both deployment directories verified; the default deployment excludes research media.');
    }
  } finally {
    await browser.close();
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
