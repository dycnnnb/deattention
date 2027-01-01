// Local Playwright preview only. This module is not a dependency of the deployed Worker.
// Created only for an opted-in self-test. No network, persistent IDs or browser storage.
export function createStudyLog({consent,now=Date.now,uuid=()=>crypto.randomUUID()}={}) {
  if(consent!==true)return null;
  const participant=uuid();
  const schema='shadow-1.1-local';
  const records=[];
  const iso=t=>new Date(t).toISOString();
  let session=uuid(), seq=0, dropped=0, active=true;
  let row, start, pending, baseline=0;
  function freezePrediction(prediction){
    if(row.t_prediction)return;
    Object.assign(row,prediction,{t_prediction:iso(now())});
  }
  function finish(watchMs,reason){
    pending=null;
    if(!active || !row)return;
    const ms=Math.max(0,Math.round(watchMs-baseline));
    records.push({...row,t_exposure_end:iso(now()),end_reason:reason,
      watch_ms:ms,effective_watch:ms>3000,completion_ratio:Math.min(1,ms/row.video_duration_ms),
      like_count:row.interactions.filter(e=>e.type==='like').length,save_count:null});
    if(records.length>2000){records.shift();dropped++}
    row=null;
  }
  return {
    get count(){return records.length+Number(Boolean(row))},
    // Metadata and scores can arrive before the first playing event. Pauses, loops
    // and media retries within the same exposure must not create extra rows.
    begin({id,category,duration,watchMs},immersive,tail){
      if(!active||row||!Number.isFinite(duration)||duration<=0)return;
      start=now();
      baseline=watchMs;
      row={schema_version:schema,event_id:uuid(),participant_key:participant,
        session_id:session,seq:seq++,video_id:String(id),category,
        video_duration_ms:Math.round(duration*1000),t_exposure_start:iso(start),
        immersive,tail_confirmed:tail,model_version:null,feature_version:null,
        t_prediction:null,pred_effective_watch_prob:null,pred_continuation_prob:null,
        quadrant:null,state:null,would_trigger_level:null,
        policy:'shadow',arm:'shadow',propensity:1,intervention_level:0,
        intervention_shown_at_offset_ms:null,response:null,interactions:[]};
      if(pending)freezePrediction(pending);
      pending=null;
    },
    predict(result,decision){
      if(!active || pending || row?.t_prediction)return;
      const data={model_version:result.model_version??'v4.2',feature_version:'netgap-44',
        pred_effective_watch_prob:(result.watch??result).probability,
        pred_continuation_prob:result.continuation?.probability??null,
        quadrant:result.quadrant??null,state:decision.state,would_trigger_level:decision.would_trigger};
      if(row)freezePrediction(data);
      else pending=data;
    },
    event(type){
      if(!row||!active)return;
      row.interactions.push({type,offset_ms:Math.max(0,now()-start)});
    },
    finish,
    split(watchMs,reason){
      finish(watchMs,reason);
      if(active){session=uuid();seq=0}
    },
    exportJSON(){
      if(!active || row || !records.length)return null;
      return JSON.stringify({export_meta:{schema_version:schema,scope:'self_test',
        exported_at:iso(now()),participant_key:participant,record_count:records.length,
        dropped_count:dropped,session_timeout_ms:300000,background_timeout_ms:60000},records});
    },
    revoke(){
      active=false;
      records.length=0;
      row=pending=null;
    }
  };
}

export function localConsent(form){
  const sheet=new CSSStyleSheet();
  sheet.replaceSync(`
    .feed-choice small{color:#a8b9ce}
    .feed-consent{color:#f7faf8;background:#181c21;max-height:90dvh;width:min(410px,92vw);box-sizing:border-box;border-radius:8px;padding:22px;border:1px solid #48515c;font:14px/1.65 system-ui}
    .feed-consent::backdrop{background:#080b10cd}
    .feed-consent h2{font-size:20px;margin:0}
    .feed-consent p{color:#c6cfd8;margin:12px 0}
    .feed-consent label{display:flex;align-items:center;gap:8px;margin:16px 0}
    .feed-consent input{accent-color:#9fe0d6;min-width:18px;height:18px}
    .feed-consent form div{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .feed-consent button{border-radius:6px;border:1px solid #69767a;background:transparent;color:white;min-height:44px;font:600 14px system-ui;cursor:pointer}
    .feed-consent button:disabled{opacity:.5;cursor:default}
    .feed-consent button:enabled:last-child{color:#16211e;background:#9fe0d6}
    #feed-stage .study-badge{position:absolute;top:max(14px,env(safe-area-inset-top));left:max(14px,env(safe-area-inset-left));z-index:5;padding:8px 12px;min-height:38px;font:600 13px system-ui;color:#b6f0d6;background:#071813eb;border:1px solid #92dabb80;border-radius:20px;cursor:pointer}
    .study-badge:before{content:"";display:inline-block;width:7px;height:7px;border-radius:50%;background:#8edec5;margin-right:6px}
    #feed-break .study-actions{border-top:1px solid #ffffff24;margin-top:15px;padding-top:12px}
    #feed-break .study-actions p{font-size:13px;margin:0 0 10px}
    #feed-break .study-actions button{font-size:14px;margin:3px 0}
    #feed-break .study-actions button:first-of-type{color:#a1e6d3}
    #feed-break .study-actions button:disabled{opacity:.5;cursor:default}
    #feed-break .study-actions button:last-child{color:#f6c4bd}
    .feed-layout[data-recording] :is(.feed-meta,#feed-provenance){display:none}
    @container video-stage (min-width:310px){
      .feed-layout[data-recording] #feed-stage .feed-checkin{top:max(14px,env(safe-area-inset-top))}
    }
  `);
  document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];
  form.insertAdjacentHTML('beforeend',`<label class="feed-choice"><span>真人实验记录 <small>仅本机自测</small></span><input type="checkbox" role="switch" name="record" autocomplete="off"></label>`);
  const consent=document.createElement('dialog');
  consent.className='feed-consent';
  consent.setAttribute('aria-labelledby','feed-consent-title');
  consent.innerHTML=`<form method="dialog">
    <h2 id="feed-consent-title">本机实验记录</h2>
    <p>用于自测短视频平滑退出模型，不招募受试者。不同意也能正常观看，模型建议不会自动干预。</p>
    <p>记录随机编号、视频编号与类别、播放和切换时间、点赞操作、观看模式、模型预测及收尾选择。不记录姓名、账号、IP、定位或设备指纹。</p>
    <p>实验记录只在本页内存中，最多 2,000 条，不自动上传。选片和即时预测仍需联网。可随时撤回并清空，离开页面也会清空。</p>
    <p>导出文件由你保管，撤回无法删除已下载的副本。请在分析完成后或 90 天内删除，以较早者为准。</p>
    <label><input type="checkbox" autocomplete="off">我已满 18 岁，自愿开启本次自测记录</label>
    <div><button value="cancel" autofocus>不开启</button><button value="agree" disabled>确认开启</button></div>
  </form>`;
  document.body.append(consent);
  const record=form.elements.record;
  const agree=consent.querySelector('input');
  const confirm=consent.querySelector('[value="agree"]');
  let consented=false;
  agree.onchange=()=>{confirm.disabled=!agree.checked};
  record.onchange=()=>{
    consented=false;
    if(!record.checked)return;
    record.checked=agree.checked=false;
    confirm.disabled=true;
    consent.returnValue='';
    consent.showModal();
  };
  consent.onclose=()=>{
    record.checked=consented=consent.returnValue==='agree' && agree.checked;
    record.focus({preventScroll:true});
  };
  return ()=>{
    consent.remove();
    return createStudyLog({consent:consented && record.checked});
  };
}

export function mountLocalStudy(study,{stage,layout,dialog,reflect,currentRow}){
  if(!study)return null;
  const resume=document.querySelector('#feed-continue');
  const badge=document.createElement('button');
  badge.className='study-badge';
  badge.type='button';
  badge.textContent='本机记录中';
  badge.title='暂停并管理实验记录';
  const studyActions=document.createElement('section');
  studyActions.className='study-actions';
  studyActions.innerHTML='<p></p><button type="button">结束记录并导出 JSON</button><button type="button">撤回并清空实验记录</button>';
  const [studySummary,exportStudy,revokeStudy]=studyActions.children;
  function updateStudy(){
    layout.toggleAttribute('data-recording',Boolean(study));
    if(!study){badge.remove();studyActions.remove();return}
    studySummary.textContent='本机自测 · '+study.count+' 条记录。离开页面将清空未导出的记录。';
    exportStudy.disabled=!study.count;
  }
  function stopStudy(){
    monitor.disconnect();
    mode.disconnect();
    events.abort();
    study?.revoke();
    study=null;
    updateStudy();
  }
  stage.append(badge);
  dialog.append(studyActions);
  badge.onclick=()=>reflect('管理实验记录');
  revokeStudy.onclick=()=>{
    stopStudy();
    dialog.querySelector('p').textContent='实验记录已清空。本次观看不再记录实验数据。';
    resume.focus();
  };
  exportStudy.onclick=()=>{
    study.finish(currentRow().watchMs,'recording_stopped');
    const json=study.exportJSON();
    if(!json)return;
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([json],{type:'application/json'}));
    link.download='DeAttention-shadow-'+new Date().toISOString().slice(0,10)+'.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    stopStudy();
    dialog.querySelector('p').textContent='实验记录已结束，已请求下载。后续观看不会加入文件。';
    resume.focus();
  };
  updateStudy();
  const monitor=new MutationObserver(updateStudy);
  monitor.observe(dialog,{attributes:true,attributeFilter:['open']});
  const events=new AbortController();
  const opts={signal:events.signal};
  window.addEventListener('pagehide',stopStudy,opts);
  let hiddenAt=null, idleAt=null;
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)hiddenAt=performance.now();
    else if(hiddenAt!==null){
      if(performance.now()-hiddenAt>=60000){
        study.split(currentRow().watchMs,'background_timeout');
        idleAt=null;
      }
      hiddenAt=null;
    }
  },opts);
  const pause=()=>{idleAt=performance.now()};
  stage.addEventListener('pause',pause,{capture:true,...opts});
  stage.addEventListener('playing',e=>{
    if(!e.target.matches('#feed-media video')||document.hidden)return;
    if(idleAt!==null && performance.now()-idleAt>300000)study.split(currentRow().watchMs,'session_timeout');
    idleAt=null;
    study.begin(currentRow(),layout.hasAttribute('data-immersive'),Boolean(layout.querySelector('.feed-checkin[data-alert]')));
  },{capture:true,...opts});
  stage.addEventListener('ended',e=>{
    if(e.target.matches('#feed-media video'))queueMicrotask(()=>study?.finish(currentRow().watchMs,'completed'));
  },{capture:true,...opts});
  document.querySelector('#feed-like').addEventListener('change',e=>study.event(e.target.checked?'like':'unlike'),opts);
  document.querySelector('#feed-reset').addEventListener('click',()=>study.split(currentRow().watchMs,'session_reset'),opts);
  dialog.querySelector('.feed-finish-queue').addEventListener('click',()=>study.event('confirm_tail'),opts);
  const mode=new MutationObserver(()=>study.event(layout.hasAttribute('data-immersive')?'immersive_on':'immersive_off'));
  mode.observe(layout,{attributes:true,attributeFilter:['data-immersive']});
  return {
    predict:(...args)=>study?.predict(...args),
    leave:reason=>study?.finish(currentRow().watchMs,reason)
  };
}
