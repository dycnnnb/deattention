const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('../../web/.checks/node_modules/playwright-core');

(async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'deattention-lab-smoke-'));
  const format = process.env.DEATTENTION_SMOKE_FORMAT || 'avi';
  const codecs = { webm: ['webm', 'libvpx'], avi: ['avi', 'mpeg4'], flv: ['flv', 'flv1'], wmv: ['asf', 'wmv2'] };
  if (!Object.hasOwn(codecs, format)) throw new Error('Unsupported synthetic test format');
  const original = path.join(directory, 'synthetic.' + format);
  let browser;
  let page;
  try {
    execFileSync('python', ['-c', [
      'import av,numpy as np,sys',
      'with av.open(sys.argv[1], "w", format=sys.argv[2]) as output:',
      '    stream=output.add_stream(sys.argv[3], rate=10)',
      '    stream.width=128; stream.height=96; stream.pix_fmt="yuv420p"',
      '    for i in range(3):',
      '        pixels=np.zeros((96,128,3),dtype=np.uint8); pixels[20:60,10+i*30:35+i*30]=[210,150,70]',
      '        for packet in stream.encode(av.VideoFrame.from_ndarray(pixels,format="rgb24")): output.mux(packet)',
      '    for packet in stream.encode(): output.mux(packet)',
    ].join('\n'), original, ...codecs[format]]);
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' });
    page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    if (process.argv.includes('--preview')) {
      const body=await fs.readFile(path.join(__dirname,'../studio/prediction-ui.mjs'));
      await page.route('**/prediction-ui.mjs*', r=>r.fulfill({body,contentType:'text/javascript'}));
    }
    page.on('response',r=>{
      if(/\/(uploads|chunks\/0|original|frames\/0|[a-f0-9]{32})$/.test(r.url()))
        console.log(r.request().method(),new URL(r.url()).host,r.status());
    });
    if(process.argv.includes('--fail-route')){
      for(const suffix of ['chunks/0','original']){
        await page.route('**/predictions/*/'+suffix,r=>r.fulfill({status:502,body:'Bad Gateway'}),{times:1});
      }
    }
    if (process.argv.includes('--fail-complete')) {
      await page.route('**/predictions/*/complete', async route => {
        const response = await route.fetch();
        assert(response.ok());
        await route.fulfill({status:502,body:'Bad Gateway'});
      }, { times: 1 });
      page.on('response', r => {
        if (r.url().endsWith('/complete')) console.log(new URL(r.url()).hostname, r.status());
      });
    }
    if (process.argv.includes('--truncate')) {
      await page.route('**/frames/0', route => route.fulfill({
        contentType: 'application/octet-stream', body: Buffer.alloc(4),
      }), { times: 1 });
      page.on('response', r => {
        if (r.url().endsWith('/frames/0')) console.log(new URL(r.url()).hostname, r.status());
      });
    }
    await page.goto('https://deattention.dycproject.dpdns.org/studio/', { timeout: 45000 });
    await page.locator('#media-input').setInputFiles(original);
    await page.locator('#upload-consent').check();
    await page.locator('#upload-model').click();
    await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('预测完成'),
      null, { timeout: 180000 });
    assert.equal(await page.locator('#stimulus-video').isVisible(), true);
    assert.ok(await page.locator('#stimulus-video').evaluate(video => video.videoWidth > 0));
    if (format === 'webm') {
      const loaded = page.waitForResponse(r => r.url().endsWith('/frames/2') && r.ok(), { timeout: 30000 });
      await page.locator('#video-seek').evaluate(input => {
        input.value = '0.22';
        input.dispatchEvent(new Event('input'));
      });
      await loaded;
      await page.waitForFunction(() => document.querySelector('#prediction-status').textContent.includes('预测完成'));
    }
    assert.ok(await page.locator('#gaze-overlay').evaluate(canvas =>
      canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value > 0)));
    const download=page.waitForEvent('download');
    await page.locator('#download-upload').click();
    assert.deepEqual(await fs.readFile(await (await download).path()),await fs.readFile(original));
    console.log('Live lab: '+format+' prediction, heatmap and exact original download verified.');
  } finally {
    if (page && await page.locator('#delete-upload').isVisible().catch(() => false)) {
      await page.locator('#delete-upload').click().catch(() => {});
      await page.locator('#delete-upload').waitFor({ state: 'hidden', timeout: 20000 }).catch(() => {});
    }
    await browser?.close();
    await fs.unlink(original).catch(() => {});
    await fs.rmdir(directory).catch(() => {});
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
