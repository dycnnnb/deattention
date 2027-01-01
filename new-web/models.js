import weights from './deploy/session-model-weights.mjs';
const el = id => document.getElementById(id);
const tree = document.querySelector('.tree');
const bridge = document.createElement('a');
bridge.href='#bridge';
bridge.textContent='LightGCN · ContentBridge';
tree.querySelector('nav').append(bridge);
tree.onpointerenter = e => { if (e.pointerType === 'mouse') tree.open = true; };
tree.onpointerleave = () => { if (!tree.matches(':focus-within')) tree.open = false; };
document.addEventListener('click', e => {
  if (!tree.contains(e.target) || e.target.closest('a')) tree.open = false;
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') tree.open = false; });
const names = ['热度 ln1p','候选时长 ln1p','间隔秒 ln1p','历史位置 ln1p','时刻 sin','时刻 cos','快划段 / 5','长看段 / 5','同类段 / 5','类别已知'];
for(let i=1;i<=5;i++) for(const label of ['观看秒 ln1p','时长 ln1p','观看比例','超过 3 秒','同候选类']) names.push(i+' · '+label);
for(let i=1;i<=5;i++) names.push(i+' · 间隔分钟');
el('bias').textContent=weights.intercept.toFixed(5);
names.forEach((name,i)=>{
  const row=document.querySelector('tbody').insertRow();
  row.insertCell().textContent=name;
  for(const list of [weights.mean,weights.scale,weights.weight]) row.insertCell().textContent=list[i].toFixed(5);
});
for(const [name,score] of [['历史热度',.521],['候选上下文',.633],['加入历史状态',.687],['普通 GRU',.6917],['间隔衰减 GRU',.6932]]){
  const row=el('scores').appendChild(document.createElement('div'));
  const meter=document.createElement('progress');
  meter.max=1;
  meter.value=score;
  row.append(name,meter,score.toFixed(4));
}
