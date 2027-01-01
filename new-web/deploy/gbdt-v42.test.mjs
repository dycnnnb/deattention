import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ensemble,predict42} from './gbdt.mjs';

const model=JSON.parse(readFileSync(new URL('./gbdt-v42.json',import.meta.url)));
const removed=['log_pop','cat_trans_logp','curr_cat_log_share','log_item_prior_n',
  'item_prior_rate','log_item_age_h','log_item_recent24h'];
const previous=JSON.parse(readFileSync(new URL('./gbdt-v41.json',import.meta.url)));
assert.deepEqual(model.features,previous.features.filter(name=>!removed.includes(name)));

// Independent NumPy evaluation of the Drive checkpoint at mu and mu +/- sd.
for(const [scale,tree,net] of [
  [0,0.6298394099978265,0.651332451746763],
  [1,0.8782635472291651,0.8415801111359622],
  [-1,0.3704702862987882,0.4078963336883012]
]){
  const result=ensemble(model,model.mu.map((v,i)=>v+scale*model.sd[i]));
  assert(Math.abs(result.gbdt-tree)<1e-12);
  assert(Math.abs(result.mlp-net)<1e-12);
  assert.equal(result.probability,(result.gbdt+result.mlp)/2);
}

const input={
  duration:30,category:'food',
  history:[4,3,6,12,10].map(seconds=>({duration:20,seconds,category:'food',gap:seconds+1})),
  stats:{pos:5,hits:4,total:5,userHits:4,same:5,catN:5,catHits:4,elapsed:40,distinct:1,run:5,streak:3}
};
const result=predict42(model,input);
assert.equal(result.model,'DeAttention v4.2');
assert.equal(result.imputed,0);
assert.equal(result.dimensions,44);
assert(Number.isFinite(result.probability));
assert.throws(()=>predict42({...model,features:[...model.features.slice(1),'log_pop']},input));
assert.throws(()=>predict42(model,{...input,category:''}));
assert.throws(()=>predict42(model,{...input,history:input.history.slice(1)}));
input.history.at(-1).gap=310;
assert.doesNotThrow(()=>predict42(model,input));
input.history.at(-1).gap=311;
assert.throws(()=>predict42(model,input));
