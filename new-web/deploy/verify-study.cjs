const {chromium}=require('../../web/.checks/node_modules/playwright-core');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');

// Only this browser test receives the local consent screen and event probes.
function instrument(feed){
  function insert(anchor,code,after=false){
    assert.equal(feed.split(anchor).length,2,'Missing or ambiguous preview hook: '+anchor);
    feed=feed.replace(anchor,()=>after?anchor+'\n'+code:code+'\n'+anchor);
  }
  insert('const submit=document.createElement','const startLog=localConsent(form);');
  insert('const options={immersive:form.elements.immersive.checked};','options.log=startLog();',true);
  insert('dialog.append(confirmTail);',`const logger=mountLocalStudy(options.log,{
    stage,layout,dialog,reflect,currentRow:()=>exposure
  });`,true);
  insert('scoredRow=row;', 'logger?.predict(result,shadowDecision(signal??{}));');
  insert('session.cursor=index;', "logger?.leave(index<session.cursor?'swipe_prev':'swipe_next');");
  insert('loadClip(!document.hidden && left===null,', "logger?.leave('swipe_next');");
  insert('loadClip(true);',"logger?.leave('playback_error');");
  return feed;
}

(async()=>{
  const privateTest=process.argv.includes('--private');
  const playerPreview=process.argv.includes('--player-preview');
  const selfTest=privateTest||process.argv.includes('--self-test');
  let exportTask;
  if(privateTest)console.log('自愿导出后，关闭自测窗口可在终端单独确认是否提交。未确认不会上传。');
  const browser=await chromium.launch({channel:'chrome',headless:!(selfTest||playerPreview)});
  try{
    for(const width of selfTest||playerPreview?[1360]:[360,1360]){
      const height=width===360?640:810;
      const page=await browser.newPage({viewport:playerPreview?null:{width,height},hasTouch:width===360});
      const errors=[];
      if(!selfTest && !playerPreview){
        page.on('response',r=>{
          if(r.url().includes('/simulator/watch-v'))console.log(new URL(r.url()).pathname,r.status(),Math.round(r.request().timing().responseStart)+'ms');
        });
        page.on('requestfailed',r=>{
          if(r.url().includes('/simulator/watch-v'))console.log(new URL(r.url()).pathname,r.failure()?.errorText);
        });
      }
      page.on('pageerror',e=>errors.push(e.message));
      page.on('request',r=>{
        if(r.method()==='POST' && (!/\/simulator\/(r2\/rank|watch-v4[23])$/.test(r.url()) ||
          /participant_key|session_id|t_exposure|shadow-1/.test(r.postData()??'')))errors.push(r.url());
      });
      const local=!playerPreview && (selfTest||process.argv.includes('--preview'));
      if(!selfTest && process.argv.includes('--fixture')){
        const clip=readFileSync(__dirname+'/../../web/media/video-1-gaze.mp4');
        await page.route(/\.mp4(?:\?|$)/,r=>r.fulfill({body:clip,contentType:'video/mp4',
          headers:{'Access-Control-Allow-Origin':'*','Accept-Ranges':'none'}}));
      }
      if(local||playerPreview||process.argv.includes('--check-release')){
        const read=f=>readFileSync(__dirname+'/'+f,'utf8');
        const feed=read('feed-production.mjs');
        const body=[read('../simulator/like.mjs'),read('shadow.mjs'),
          local?read('study-local.mjs'):'',
          (local?instrument(feed):feed).replace('/* starter */ []',()=>JSON.stringify(require('./starter.json')))].join('\n');
        await page.route('**/simulator/simulator.mjs*',r=>r.fulfill({body,contentType:'text/javascript'}));
      }
      if(selfTest){
        page.on('download',file=>{
          if(!/^DeAttention-shadow-\d{4}-\d{2}-\d{2}\.json$/.test(file.suggestedFilename()))return;
          if(exportTask)return;
          const path=require('node:path').join(require('node:os').homedir(),'Downloads','DeAttention-shadow-'+Date.now()+'.json');
          exportTask=file.saveAs(path).then(()=>{
            console.log('仅本机导出，未上传：',path);
            return path;
          }).catch(()=>console.error('导出失败，未提交。'));
        });
      }
      await page.goto('https://deattention.dycproject.dpdns.org/simulator/',{waitUntil:'domcontentloaded'});
      if(playerPreview){
        await page.locator('[name=immersive]').check();
        assert.equal(await page.locator('input[name=record]').count(),0);
        await page.waitForEvent('close',{timeout:0});
        return;
      }
      if(selfTest){
        await page.waitForEvent('close',{timeout:0});
        const file=await exportTask;
        if(privateTest && file){
          const result=require('node:child_process').spawnSync('python',[
            require('node:path').join(__dirname,'study_private.py'),'--file',file
          ],{stdio:'inherit'});
          if(result.error)throw result.error;
          if(result.status!==0)throw Error('提交未全部确认，请保留本机文件。');
        }
        return;
      }
      const record=page.locator('input[name=record]');
      const immersive=page.locator('input[name=immersive]');
      await immersive.waitFor({timeout:15000});
      if(!local){
        assert.equal(await record.count(),0);
        assert.equal(await page.locator('.feed-consent,.study-badge,.study-actions').count(),0);
        await immersive.check();
        await page.locator('.feed-survey button').click();
        await page.waitForFunction(()=>document.querySelector('#feed-media video')?.currentTime>.4);
        const box=await page.locator('#feed-stage').boundingBox();
        assert(Math.abs(box.width-width)<2 && Math.abs(box.height-height)<2 && Math.abs(box.y)<2);
        assert.equal(await page.locator('.masthead:visible,.study-bear:visible,#feed-monitor:visible').count(),0);
        assert(await page.locator('#feed-category').isVisible());
        const clip=await page.locator('#feed-media video').elementHandle();
        await page.screenshot({path:'immersive-'+width+'.png'});
        await page.locator('#feed-immersive').click();
        assert.equal(await page.locator('#feed-immersive').getAttribute('aria-pressed'),'false');
        assert(await page.locator('.masthead').isVisible());
        await page.locator('#feed-immersive').click();
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#feed-immersive').getAttribute('aria-pressed'),'false');
        assert(await clip.evaluate(v=>v.isConnected&&!v.paused));
        assert.deepEqual(errors,[]);
        console.log('Immersive only, no experiment',box);
        await page.close();
        continue;
      }
      assert(!await record.isChecked() && !await immersive.isChecked());
      await immersive.click();
      await record.click();
      const ok=page.locator('.feed-consent [value=agree]');
      assert(await ok.isDisabled());
      await page.keyboard.press('Escape');
      assert(!await record.isChecked());
      await record.click();
      await page.locator('.feed-consent input').check();
      await ok.click();
      await page.waitForFunction(()=>document.querySelector('[name=record]').checked);
      await page.locator('.feed-survey button').click();
      const playing=()=>page.waitForFunction(()=>document.querySelector('#feed-media video')?.currentTime>.4);
      await playing();
      const stage=page.locator('#feed-stage');
      const box=await stage.boundingBox();
      console.log(width,box);
      await page.screenshot({path:'study-'+width+'.png'});
      assert(Math.abs(box.width-width)<2 && Math.abs(box.height-height)<2 && Math.abs(box.y)<2);
      assert.equal(await page.locator('.masthead:visible,.study-bear:visible,#feed-monitor:visible').count(),0);
      assert(await page.locator('.study-badge').isVisible());
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#feed-immersive').getAttribute('aria-pressed'),'false');
      await page.locator('#feed-immersive').click();
      if(width===360){
        await page.locator('.study-badge').click();
        await page.locator('.study-actions button').last().click();
        assert.equal(await page.locator('.study-badge').count(),0);
        await page.locator('#feed-continue').click();
        await page.locator('.feed-checkin').click();
        assert.equal(await page.locator('.study-actions').count(),0);
        console.log('consent, revoke, resume OK');
      }else{
        await page.locator('.feed-like').click();
        await page.locator('#feed-stage').focus();
        for(let i=0;i<5;i++){
          await page.waitForTimeout(600);
          const video=await page.locator('#feed-media video').elementHandle();
          await page.keyboard.press('ArrowDown');
          await video.waitForElementState('hidden',{timeout:15000});
          await playing();
        }
        await page.waitForFunction(()=>document.querySelector('#gbdt-prediction').textContent.includes('%'));
        await page.locator('.study-badge').click();
        const saved=page.waitForEvent('download');
        await page.locator('.study-actions button').first().click();
        const file=await saved;
        const data=JSON.parse(readFileSync(await file.path(),'utf8'));
        await file.delete();
        assert.equal(data.records.length,6);
        assert.equal(data.records[0].interactions.filter(e=>e.type==='like').length,1);
        assert.equal(data.records[5].model_version,'v4.3-dual');
        assert(data.records.every((e,i)=>e.seq===i && e.intervention_level===0 && e.response===null));
        console.log('6 exposures, live dual scores, local download OK');
      }
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }finally{await browser.close()}
})();
