import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ensemble,predict41} from './gbdt.mjs';

const model=JSON.parse(readFileSync(new URL('./gbdt-v41.json',import.meta.url)));
// NumPy reference predictions at the mean and one standard deviation on either side.
for(const [scale,tree,net] of [[0,.66532036,.64985710],[1,.87454661,.81048788],[-1,.32703125,.31523460]]){
  const result=ensemble(model,model.mu.map((v,i)=>v+scale*model.sd[i]));
  assert(Math.abs(result.gbdt-tree)<1e-8);
  assert(Math.abs(result.mlp-net)<1e-8);
  assert.equal(result.probability,(result.gbdt+result.mlp)/2);
}
const input={
  duration:30,category:'food',
  history:[4,3,6,12,10].map(seconds=>({duration:20,seconds,category:'food',gap:seconds+1})),
  stats:{pos:5,hits:4,total:5,userHits:4,same:5,catN:5,catHits:4,elapsed:40,distinct:1,run:5,streak:3}
};
const last=input.history.at(-1);
last.gap=310;
assert.equal(predict41(model,input).imputed,7);
last.gap=311;
assert.throws(()=>predict41(model,input));
last.gap=10;
const zero=predict41(model,input).probability;
last.gap=2;
assert.equal(predict41(model,input).probability,zero);
input.history.pop();
assert.throws(()=>predict41(model,input));
