const { chromium }=require('../../web/.checks/node_modules/playwright-core');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({channel:'chrome'});
  try {
    const page=await browser.newPage({viewport:{width:1360,height:850},hasTouch:true});
    const errors=[];
    const verifyFlow=process.argv.includes('--flow');
    if(verifyFlow){
      const isRank=r=>r.url().endsWith('/simulator/r2/rank');
      page.on('response',r=>{
        if(isRank(r))console.log('rank',r.request().postDataJSON().speculative?'preload':'swipe',r.status(),Math.round(r.request().timing().responseStart),'ms');
      });
      page.on('requestfailed',r=>{if(isRank(r))console.log('rank',r.failure()?.errorText)});
    }
    let releaseVideo;
    const gate=new Promise(resolve=>{releaseVideo=resolve});
    const verifyBuffer=process.argv.includes('--fixture') && process.argv.includes('--immersive');
    page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
    if(process.argv.includes('--fixture')){
      const clip=require('fs').readFileSync(__dirname+'/../../web/media/video-1-gaze.mp4');
      await page.route(/\.mp4(?:\?|$)/,async r=>{
        if(verifyBuffer)await gate;
        const range=/^bytes=(\d+)-(\d*)$/.exec(r.request().headers().range);
        const headers={'Access-Control-Allow-Origin':'*','Accept-Ranges':'bytes'};
        if(!range)return r.fulfill({body:clip,contentType:'video/mp4',headers});
        const start=Number(range[1]),end=Math.min(Number(range[2]||clip.length-1),clip.length-1);
        headers['Content-Range']='bytes '+start+'-'+end+'/'+clip.length;
        return r.fulfill({status:206,body:clip.subarray(start,end+1),contentType:'video/mp4',headers});
      });
    }
    if(process.argv.includes('--preview')){
      const body=require('fs').readFileSync(__dirname+'/../simulator/like.mjs','utf8')+'\n'+
        require('fs').readFileSync(__dirname+'/shadow.mjs','utf8')+'\n'+
        require('fs').readFileSync(__dirname+'/feed-production.mjs','utf8')
        .replace('/* starter */ []',()=>JSON.stringify(require('./starter.json')));
      await page.route('**/simulator/simulator.mjs*',r=>r.fulfill({body,contentType:'text/javascript'}));
    }
    await page.goto('https://deattention.dycproject.dpdns.org/simulator/',{waitUntil:'domcontentloaded'});
    await page.locator('.feed-survey button').waitFor();
    assert(await page.locator('.feed-survey button').isEnabled());
    assert.equal(await page.locator('.feed-survey a').getAttribute('href'),'/');
    if(process.argv.includes('--survey')){
      await page.waitForTimeout(1100);
      const menu=page.locator('.feed-survey details');
      assert.deepEqual(await page.locator('.model-scores strong').allTextContents(),['0.7329','0.6800']);
      await page.locator('.feed-survey').screenshot({path:'survey-desktop.png'});
      await menu.first().locator('summary').hover();
      await menu.first().getByText('美食',{exact:true}).click({timeout:4000});
      assert.equal(await page.locator('input[name=interest]:checked').inputValue(),'food');
      await page.setViewportSize({width:360,height:640});
      await page.mouse.move(5,5);
      await menu.last().locator('summary').focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('input[name=minutes]:checked').inputValue(),'5');
      await page.locator('.feed-survey').screenshot({path:'survey-mobile.png'});
    }
    const immersive=process.argv.includes('--immersive');
    if(immersive)await page.locator('[name=immersive]').check();
    await page.locator('.feed-survey button').click();
    if(verifyBuffer){
      try {
        const loader=page.locator('#feed-buffer .feed-bounce');
        await loader.waitFor({state:'visible',timeout:6000});
        await page.waitForTimeout(510);
        assert.equal(await loader.locator('i').count(),3);
        assert.equal(await loader.locator('b').count(),3);
        assert.equal(await loader.evaluate(el=>el.getAnimations({subtree:true}).length),6);
        await page.screenshot({path:'player-loader.png'});
      } finally {releaseVideo()}
    }
    await page.waitForFunction(()=>document.querySelector('#feed-media video')?.currentTime>.5);
    if(verifyBuffer)await page.locator('#feed-buffer').waitFor({state:'hidden',timeout:2000});
    if(process.argv.includes('--survey')){
      console.log('Playing',await page.locator('#feed-category').textContent());
      return;
    }
    const stage=page.locator('#feed-stage');
    if(verifyFlow){
      const video=page.locator('#feed-media video');
      for(const delay of [40,1700,3500]){
        await page.waitForTimeout(delay);
        const old=await video.elementHandle();
        await stage.hover();
        await page.mouse.wheel(0,320);
        await old.waitForElementState('hidden',{timeout:12000});
        await page.waitForFunction(()=>document.querySelector('#feed-media video')?.currentTime>.5);
        console.log(await page.locator('#feed-engine').innerText());
      }
      await page.screenshot({path:'player-flow.png'});
      assert(await page.locator('#feed-flow').isVisible());
      assert.deepEqual(errors,[]);
      return;
    }
    if(immersive){
      const video=page.locator('#feed-media video');
      for(const width of [1360,390,320]){
        await page.setViewportSize({width,height:width===320?568:800});
        await page.waitForTimeout(250);
        await page.locator('#feed-show-flow').click();
        assert(await page.locator('#feed-flow').isVisible());
        const drawer=await page.locator('#feed-monitor').boundingBox();
        assert(drawer.x>=0 && drawer.x+drawer.width<=width);
        assert(drawer.y+drawer.height<(await page.locator('.feed-transport').boundingBox()).y);
        await page.keyboard.press('Escape');
        assert(!await page.locator('#feed-monitor').isVisible());
        assert.match(await page.locator('.feed-clock').textContent(),/^\d\d:\d\d \/ \d\d:\d\d$/);
        await page.screenshot({path:'player-'+width+'.png'});
        const position=await page.evaluate(()=>{
          const rect=s=>document.querySelector(s).getBoundingClientRect();
          return rect('.feed-clock').right<=rect('.feed-volume').left;
        });
        assert(position);
        assert((await page.locator('.feed-checkin').innerText()).includes('休息'));
      }
      await page.setViewportSize({width:1360,height:800});
      assert.equal(await page.locator('.feed-speed').count(),0);
      assert.equal(await page.locator('.like-disc svg').evaluate(el=>getComputedStyle(el).stroke),'none');
      await page.locator('.feed-like').click();
      assert(await page.locator('.feed-like').evaluate(el=>el.getAnimations({subtree:true}).some(a=>a.animationName==='feed-jump')));
      assert(await page.locator('.feed-checkin').evaluate(el=>el.getAnimations({subtree:true}).some(a=>a.animationName==='feed-steam')));
      const track=await page.locator('.feed-seek').boundingBox();
      await page.locator('.feed-seek').click({position:{x:Math.floor(track.width*.4),y:11}});
      await page.waitForFunction(()=>{
        const v=document.querySelector('#feed-media video');
        return !v.seeking && v.currentTime/v.duration>.30;
      },null,{timeout:5500});
      await page.mouse.move(555,390);
      for(const delta of [320,-320]){
        const id=await video.getAttribute('data-clip-id');
        await page.mouse.wheel(0,delta);
        await page.waitForFunction(dir=>{
          const track=document.querySelector('#feed-media');
          const offset=track.getBoundingClientRect().y;
          return -Math.sign(dir)*offset>20 && Math.abs(offset)<innerHeight*.98;
        },delta,{timeout:2500});
        await page.waitForTimeout(62);
        await page.screenshot({path:'player-wheel-'+delta+'.png'});
        await page.waitForFunction(id=>{
          const clip=document.querySelector('#feed-media video');
          return clip?.dataset.clipId!==id && clip?.currentTime>.3 && !clip.paused &&
            !document.querySelector('#feed-media').getAnimations().length;
        },id,{timeout:14000});
        assert.equal(await page.locator('.feed-seek').count(),1);
        await page.waitForTimeout(640);
      }
      await page.locator('.feed-checkin').click();
      await page.screenshot({path:'player-break.png'});
      assert(await video.evaluate(v=>v.paused));
      await page.locator('#feed-continue').click();
      await page.setViewportSize({width:390,height:800});
      const cdp=await page.context().newCDPSession(page);
      const touch=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:148,y}]:[]});
      const old=await video.getAttribute('data-clip-id');
      await touch('touchStart',615);
      await touch('touchMove',520);
      await touch('touchEnd');
      await page.waitForTimeout(340);
      assert.equal(await video.getAttribute('data-clip-id'),old);
      await touch('touchStart',665);
      for(let i=1;i<=9;i++)await touch('touchMove',665-i*62);
      assert((await page.locator('.feed-seek').boundingBox()).y<500);
      await page.screenshot({path:'player-touch.png'});
      await touch('touchEnd');
      await page.waitForFunction(id=>document.querySelector('#feed-media video').dataset.clipId!==id,old,{timeout:4500});
      await page.waitForTimeout(650);
      await page.locator('[aria-label="清屏"]').click();
      assert.equal(await page.locator('#feed-category').isVisible(),false);
      await page.locator('[aria-label="恢复画面信息"]').click();
      await page.setViewportSize({width:1360,height:800});
      await page.locator('.feed-exit').click();
      await page.screenshot({path:'player-normal.png'});
      assert.deepEqual(errors,[]);
      console.log('Clock, sliding seek, like, steam, wheel both ways, rest and exit OK');
      return;
    }
    if(process.argv.includes('--overlay')){
      for(const width of [1360,768,390,320]){
        await page.setViewportSize({width,height:740});
        await page.waitForTimeout(300);
        const result=await page.evaluate(()=>{
          const button=document.querySelector('.feed-checkin');
          const original=button.textContent;
          const rect=id=>document.getElementById('feed-'+id).getBoundingClientRect();
          const frame=rect('stage');
          try {
            return [original,'12:34 · 已快划 12 条','120:30 · L3 收尾 3/3'].every(label=>{
              button.textContent=label;
              const b=button.getBoundingClientRect();
              return b.left>=frame.left && b.right<=frame.right &&
                [rect('sample'),rect('provenance')].every(r=>b.left>=r.right+6 || b.top>=r.bottom+6);
            });
          } finally {button.textContent=original}
        });
        assert(result,'overlap at '+width);
        console.log(width,'OK');
      }
      return;
    }
    const box=await stage.boundingBox();
    const tag=await page.locator('#feed-category').boundingBox();
    console.log(box,tag);
    assert(tag.x-box.x<30 && tag.y>box.y+box.height*.6);
    await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
    if(process.argv.includes('--tail')){
      const modal=page.locator('#feed-break[open]');
      const clip=page.locator('#feed-media video');
      for(let i=1;i<=6;i++){
        await page.waitForFunction(()=>document.querySelector('#feed-media video').currentTime>.25);
        await page.waitForTimeout(850);
        const old=await clip.elementHandle();
        await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
        await page.mouse.wheel(0,320);
        await old.waitForElementState('hidden',{timeout:15000});
        assert(!await modal.isVisible());
        if(i===4){
          assert(await clip.evaluate(v=>v.loop));
          await page.locator('.feed-checkin').click();
          await page.locator('.feed-finish-queue').click();
        }
        if(i>=4){
          const label=await page.locator('.feed-checkin').textContent();
          console.log(label);
          assert(label.includes('收尾 '+(i-3)+'/3'));
          assert(await clip.evaluate(v=>v.paused && !v.loop));
          await page.locator('#feed-start').click();
        }
      }
      await page.waitForFunction(()=>document.querySelector('#feed-media video').currentTime>.3);
      await clip.evaluate(v=>v.currentTime=v.duration-.35);
      await modal.waitFor({timeout:15000});
      console.log(await modal.innerText());
      assert.match(await modal.innerText(),/L3 收尾完成/);
      assert(await clip.evaluate(v=>v.paused));
      return;
    }
    if(process.argv.includes('--feedback')){
      const line=page.locator('#feed-feedback-policy');
      const modal=page.locator('#feed-break[open]');
      const advance=async()=>{
        const old=await page.locator('#feed-media video').elementHandle();
        await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);
        await page.mouse.wheel(0,320);
        await old.waitForElementState('hidden',{timeout:15000});
      };
      assert.equal(await page.locator('#feed-save,.feed-save').count(),0);
      await page.locator('.feed-like').hover();
      await page.waitForTimeout(350);
      assert(await page.locator('.like-disc').isVisible());
      await page.locator('.feed-like').click();
      assert.match(await line.textContent(),/1 · 1 · 1/);
      await advance();
      await page.waitForFunction(()=>document.querySelector('#feed-media video').currentTime>.4);
      await page.waitForTimeout(700);
      await advance();
      assert(!await modal.isVisible());
      await page.waitForFunction(()=>document.querySelector('#feed-media video').currentTime>.4);
      await page.waitForTimeout(700);
      assert.equal(await page.locator('#feed-like').isChecked(),false);
      return;
    }
    if(process.argv.includes('--reflect')){
      for(let i=0;i<3;i++){
        const old=await page.locator('#feed-media video').elementHandle();
        await page.mouse.wheel(0,320);
        await old.waitForElementState('hidden',{timeout:15000});
        if(i<2){
          await page.waitForFunction(()=>document.querySelector('#feed-media video').currentTime>.3);
          await page.waitForTimeout(750);
        }
      }
      const modal=page.locator('#feed-break[open]');
      assert(!await modal.isVisible());
      await page.locator('.feed-checkin').click();
      await modal.waitFor({timeout:5000});
      await page.waitForTimeout(2000);
      assert(await page.locator('#feed-media video').evaluate(v=>v.paused));
      await page.locator('#feed-continue').click();
      await page.waitForFunction(()=>document.querySelector('#feed-media video').currentTime>.3);
      await page.locator('.feed-checkin').click();
      await modal.waitFor({timeout:3000});
      console.log('resume and manual stop verified');
      return;
    }
    for(const delta of [320,-320]){
      await page.mouse.wheel(0,delta);
      await page.waitForFunction(()=>{
        const outgoing=document.querySelector('.feed-media .feed-neighbor');
        if(!outgoing)return false;
        const y=outgoing.getBoundingClientRect().y-document.querySelector('#feed-stage').getBoundingClientRect().y;
        return Math.abs(y)>30 && Math.abs(y)<outgoing.clientHeight*.92;
      },null,{timeout:12000});
      console.log('slide',delta);
      await page.waitForTimeout(1200);
    }
    await page.waitForFunction(()=>!document.querySelector('#feed-media video').paused);
    await page.locator('#feed-break-toggle').check();
    await page.evaluate(()=>{
      const now=performance.now.bind(performance);
      performance.now=()=>now()+301000;
    });
    await page.locator('#feed-break[open]').waitFor({timeout:5000});
    assert(await page.locator('#feed-media video').evaluate(v=>v.paused));
    console.log(await page.locator('#feed-break').innerText());
  }finally{await browser.close()}
})();
