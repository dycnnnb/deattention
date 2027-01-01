import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {ensemble,predict43} from './gbdt.mjs';
import {shadowDecision} from './shadow.mjs';

const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const model=read('./dual-v43.json');
const checks=read('./dual-checks.json');
const input={
  duration:30,category:'a',
  history:[4,3,6,12,10].map(seconds=>({duration:20,seconds,category:'a',gap:seconds+1})),
  stats:{pos:5,hits:4,total:5,userHits:4,same:5,catN:5,catHits:4,elapsed:40,distinct:1,run:5,streak:3}
};

test('v4.3 matches Python XGBoost and NumPy for both heads',()=>{
  assert.deepEqual(model.features,read('./gbdt-v42.json').features);
  assert.equal(model.anchors,267771);
  for(const name of ['watch44','cont44']){
    assert.equal(model[name].trees.length,300);
    checks.inputs.forEach((x,i)=>{
      const result=ensemble(model[name],x);
      assert(Math.abs(result.gbdt-checks[name].gbdt[i])<1e-6);
      assert(Math.abs(result.mlp-checks[name].mlp[i])<1e-12);
      assert.equal(result.probability,(result.gbdt+result.mlp)/2);
    });
  }
});

test('validates five records and compares each head with its own training median',()=>{
  assert.throws(()=>predict43(model,{...input,history:input.history.slice(1)}));
  const result=predict43(model,input);
  assert.equal(result.model_version,'v4.3-dual');
  assert.equal(result.dimensions,44);
  assert.equal(result.thresholds.watch.toFixed(6),'0.717780');
  assert.equal(result.thresholds.continuation.toFixed(6),'0.467539');
  for(const q of ['HH','HL','LH','LL']){
    const watch44={...model.watch44,median:q[0]==='H'?result.watch.probability:1};
    const cont44={...model.cont44,median:q[1]==='H'?result.continuation.probability:1};
    assert.equal(predict43({...model,watch44,cont44},input).quadrant,q);
  }
});

test('single low-watch high-continuation is insufficient, no automatic L3 or actual intervention',()=>{
  for(const [quadrant,previous,quickRun,position,expected] of [
    ['HH','LH',7,8,0],['HL','LH',5,5,0],['LL','LH',2,5,1],
    ['LH','LL',1,5,1],['LH','LL',2,4,1],['LH','LH',0,6,2],['LH',null,2,5,2]
  ]){
    const signal={quadrant,previous,quickRun,position};
    const decision=shadowDecision(signal);
    assert.equal(decision.intervention_level,0);
    assert.equal(decision.would_trigger,expected);
    assert.equal(decision.state,['Engagement','Interest Decay','Inertial Scrolling'][expected]);
    assert.deepEqual(shadowDecision({...signal,confirmed:true}),
      {state:'Disengagement',would_trigger:3,intervention_level:0});
  }
  assert.equal(shadowDecision({}).would_trigger,null);
});
