import assert from 'node:assert/strict';
import test from 'node:test';
import {createStudyLog} from './study-local.mjs';
import {shadowDecision} from './shadow.mjs';

const clip={id:31,category:'tech',duration:10,watchMs:0};
const score={model_version:'v4.3-dual',quadrant:'LH',watch:{probability:.25},continuation:{probability:.6}};
const decision=shadowDecision({quadrant:'LH',previous:'LH'});

test('off by default, no identifiers without explicit consent',()=>{
  assert.equal(createStudyLog(),null);
  for(const consent of [false,'true',1,null]){
    assert.equal(createStudyLog({consent,uuid:()=>assert.fail()}),null);
  }
});

test('scores frozen before playback, loops do not duplicate exposures and sessions split',()=>{
  let t=0;
  const log=createStudyLog({consent:true,now:()=>t});
  log.predict(score,decision);
  assert.equal(log.count,0);
  log.begin(clip,true,false);
  log.predict({probability:.83},shadowDecision({}));
  t=401;
  log.event('like');
  t=3000;
  log.begin(clip,true,false);
  log.finish(3000,'swipe_next');
  log.begin(clip,false,false);
  t=6010;
  log.predict({probability:.72},shadowDecision({}));
  log.split(3001,'background_timeout');
  log.begin({...clip,watchMs:3001},false,true);
  log.finish(3101,'recording_stopped');
  const {records:[a,b,c]}=JSON.parse(log.exportJSON());
  assert.equal(a.pred_continuation_prob,.6);
  assert.equal(a.pred_effective_watch_prob,.25);
  assert.equal(a.would_trigger_level,2);
  assert.equal(a.intervention_level,0);
  assert.equal(a.response,null);
  assert.equal(a.effective_watch,false);
  assert.deepEqual(a.interactions,[{type:'like',offset_ms:401}]);
  assert.equal(b.seq,1);
  assert.equal(b.effective_watch,true);
  assert.equal(b.pred_continuation_prob,null);
  assert.equal(c.seq,0);
  assert.notEqual(b.session_id,c.session_id);
  assert.equal(c.watch_ms,100);
  assert.equal(c.pred_effective_watch_prob,null);
});

test('discard unplayed items; revocation permanently erases the buffer',()=>{
  const log=createStudyLog({consent:true});
  log.predict(score,decision);
  log.finish(0,'swipe_next');
  log.begin(clip,true,false);
  log.finish(0,'swipe_prev');
  assert.equal(JSON.parse(log.exportJSON()).records[0].quadrant,null);
  log.begin(clip,true,false);
  log.revoke();
  log.begin(clip,true,false);
  log.event('like');
  log.finish(100,'exit_app');
  assert.equal(log.count,0);
  assert.equal(log.exportJSON(),null);
});
