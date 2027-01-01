const {chromium}=require('../../web/.checks/node_modules/playwright-core');
const assert=require('node:assert/strict');
const weights=require('./dual-v43.json');
(async()=>{
  const {predict43,predict42}=await import('./gbdt.mjs');
  const fallback=process.argv.includes('--fallback');
  const browser=await chromium.launch({channel:'chrome'});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    let catalogs=0, delivered=0;
    const errors=[];
    const scores=[];
    page.on('request',r=>{
      if(r.url().endsWith('/r2/catalog'))catalogs++;
      if(r.url().endsWith('/r2/rank') && r.postDataJSON().mode!=='off')errors.push('active policy');
      if(/shadow|survey|telemetry|questionnaire/.test(new URL(r.url()).pathname))errors.push('unexpected collection request');
    });
    page.on('response',async r=>{
      if(r.url().endsWith('/simulator.mjs'))console.log('UI route',r.status(),r.headers()['cf-ray']);
      if(r.url().endsWith('/watch-v43'))console.log('Dual route',r.status(),r.headers()['cf-ray']);
      if(r.url().endsWith('/watch-v43') && r.ok())scores.push([r.request().postDataJSON(),await r.json()]);
      if(r.url().endsWith('/r2/rank') && r.ok() && (await r.json().catch(()=>null))?.nextClip) delivered++;
    });
    page.on('pageerror',e=>errors.push(e.message));
    if(process.argv.includes('--preview')){
      const body=require('fs').readFileSync(__dirname+'/../simulator/like.mjs','utf8')+'\n'+
        require('fs').readFileSync(__dirname+'/shadow.mjs','utf8')+'\n'+
        require('fs').readFileSync(__dirname+'/feed-production.mjs','utf8')
        .replace('/* starter */ []',()=>JSON.stringify(require('./starter.json')));
      await page.route('**/simulator/simulator.mjs*',r=>r.fulfill({body,contentType:'text/javascript'}));
      await page.route('**/simulator/watch-v43',r=>r.fulfill({json:predict43(weights,r.request().postDataJSON())}));
      await page.route('**/simulator/watch-v42',r=>r.fulfill({json:predict42(require('./gbdt-v42.json'),r.request().postDataJSON())}));
    }
    if(fallback)await page.route('**/simulator/watch-v43',r=>r.fulfill({status:503}));
    await page.goto('https://deattention.dycproject.dpdns.org/simulator/',{waitUntil:'domcontentloaded'});
    await page.locator('.feed-survey button').waitFor({timeout:12000});
    assert.match(await page.locator('.feed-survey').innerText(),/v4\.3/);
    console.log('Survey ready (ms)',await page.evaluate(()=>Math.round(performance.now())));
    await page.locator('.feed-survey button').click({timeout:12000});
    const output=page.locator('#gbdt-prediction');
    let previous='';
    for(let i=0;i<6;i++){
      const playing=await page.waitForFunction(prev=>Array.from(document.querySelectorAll('video')).find(v=>!v.paused&&v.currentTime>.4&&v.currentSrc!==prev)?.currentSrc,previous,{timeout:25000});
      previous=await playing.jsonValue();
      await page.waitForTimeout(900);
      console.log(i,await output.textContent({timeout:3000}));
      if(i<5){
        await page.keyboard.press('ArrowDown');
        assert(!await page.locator('#feed-break').isVisible());
      }
    }
    await page.waitForFunction(()=>document.querySelector('#gbdt-prediction').textContent.includes('%'),null,{timeout:8000});
    assert(await output.isVisible());
    assert.match(await output.textContent(),fallback?/v4\.2 回退.*暂无持续预测/:/v4\.3.*超过 3 秒.*%\s+同一会话后续至少 5 条.*%/);
    if(!fallback){
      const [input,result]=scores.at(-1);
      const local=predict43(weights,input);
      for(const key of ['watch','continuation']){
        assert(Math.abs(result[key].probability-local[key].probability)<1e-6);
        assert((await output.textContent()).includes((result[key].probability*100).toFixed(1)+'%'));
      }
      assert.equal(result.quadrant,local.quadrant);
      assert.match(await page.locator('.feed-policy strong').innerText(),/建议 L[012].*未执行/);
    }
    assert.equal(await page.locator('.shadow-states [aria-current]').count(),fallback?0:1);
    assert.deepEqual(errors,[]);
    assert(await page.locator('#feed-media video').evaluate(v=>v.loop&&!v.paused));
    await page.screenshot({path:'shadow-preview.png'});
    console.log({catalogs,delivered});
    assert.equal(catalogs,0);
    assert(delivered>0);
    console.log(await output.innerText());
  }finally{await browser.close()}
})();
