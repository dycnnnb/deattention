// The tree ensemble uses raw values. Standardisation is for the MLP only.
export function score(model, values) {
  let logit = model.base;
  for (let node of model.trees) {
    while (node[0] === 'node') {
      const [,feature,bin] = node;
      node = node[values[feature] <= model.edges[feature][bin] ? 3 : 4];
    }
    logit += model.lr * node[1];
  }
  return 1 / (1 + Math.exp(-logit));
}

// XGBoost stores scaled leaves and compares float32 inputs using strict <.
function xgb(model,x) {
  let margin=Math.fround(model.base);
  const input=x.map(Math.fround);
  for(const [left,right,index,cut] of model.trees){
    let n=0;
    while(left[n]!==-1)n=input[index[n]]<Math.fround(cut[n])?left[n]:right[n];
    margin=Math.fround(margin+Math.fround(cut[n]));
  }
  return 1/(1+Math.exp(-margin));
}

export function ensemble(model, x) {
  let hidden=x.map((v,i)=>(v-model.mu[i])/model.sd[i]);
  for (const layer of [1,2,3]) {
    const weights=model['W'+layer];
    const out=model['b'+layer].slice();
    hidden.forEach((value,i)=>{
      for(let j=0;j<out.length;j++) out[j]+=value*weights[i][j];
    });
    hidden=layer===3 ? out : out.map(v=>Math.max(0,v));
  }
  const gbdt=model.edges ? score(model,x) : xgb(model,x);
  const mlp=1/(1+Math.exp(-hidden[0]));
  return {gbdt,mlp,probability:(gbdt+mlp)/2};
}

function watchFeatures({history,duration,category,stats}) {
  const time=v=>Number.isFinite(v)&&v>0&&v<86400;
  const count=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
  const tag=v=>typeof v==='string'&&v.length>0&&v.length<=80;
  if(!Array.isArray(history)||history.length!==5||!time(duration)||!tag(category)||
    history.some(h=>!time(h.seconds)||!time(h.duration)||!tag(h.category)||
      !Number.isFinite(h.gap)||h.gap<0||h.gap-h.seconds>300)) throw Error('Invalid history');
  const {pos,hits,total,userHits,same,catN,catHits,elapsed,distinct,run,streak}=stats;
  if(!count(total,1e7)||!count(pos,total)||pos<5||!count(hits,pos)||!count(userHits,total)||
    !count(same,pos)||!count(catN,total)||!count(catHits,catN)||!count(distinct,15)||
    !count(run,pos)||!count(streak,pos)||!Number.isFinite(elapsed)||elapsed<0||elapsed>1e10)
    throw Error('Invalid session summary');
  const log=Math.log1p;
  const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
  const rate=(k,n)=>(k+7.26)/(n+10);
  const w=history.map(h=>log(h.seconds));
  const avg=mean(w);
  const comp=history.map(h=>Math.min(3,h.seconds/h.duration));
  const gaps=history.map(h=>Math.max(0,h.gap-h.seconds));
  const last=history[4];
  const hour=((new Date().getUTCHours()+8)%24)*Math.PI/12;
  const user=rate(userHits,total), session=rate(hits,pos), cat=rate(catHits,catN);
  // The simulator has one category level, used as the fallback when cat2 is absent.
  const observed={
    same_cat_prev:Number(last.category===category),log_pos:log(pos),
    hour_sin:Math.sin(hour),hour_cos:Math.cos(hour),prev_log_wt:w[4],
    wt_mean5:avg,wt_var5:mean(w.map(v=>(v-avg)**2)),wt_trend5:w[4]-w[0],
    wt_recent_minus_old:mean(w.slice(2))-mean(w.slice(0,2)),
    prev_completion:comp[4],completion_mean5:mean(comp),curr_log_duration:log(duration),
    prev_log_duration:log(last.duration),same_cat_share5:mean(history.map(h=>Number(h.category===category))),
    distinct_cat5:new Set(history.map(h=>h.category)).size,log_net_gap:log(gaps[4]),
    net_gap_gt60:Number(gaps[4]>60),log_net_gap_mean3:log(mean(gaps.slice(-3))),
    log_sess_elapsed:log(elapsed),user_hist_rate:user,log_user_hist_n:log(total),
    sess_prior_rate:session,user_hist_minus_sess:user-session,ux_cat_main_rate:cat,
    log_ux_cat_main_n:log(catN),uxcat_main_minus_user:cat-user,ux_cat1_rate:cat,
    log_ux_cat1_n:log(catN),distinct_cat15:distinct,log1p_same_cat_cum_sess:log(same),
    cat_missing:1,log1p_quick_streak:last.seconds<=3?log(streak):0,
    log1p_watch_streak:last.seconds>3?log(streak):0,log1p_cat_run:log(run)
  };
  history.forEach((h,i)=>{
    observed['lag'+(5-i)+'_gt3']=Number(h.seconds>3);
    observed['lag'+(5-i)+'_log_wt']=w[i];
  });
  return observed;
}

function deployValues(model,input) {
  const observed=watchFeatures(input);
  const values=model.features.map(key=>observed[key]);
  if(values.length!==44 || !values.every(Number.isFinite)) throw Error('Incomplete features');
  return values;
}

export function predict43(model,input) {
  const values=deployValues(model,input);
  const watch=ensemble(model.watch44,values);
  const continuation=ensemble(model.cont44,values);
  const thresholds={watch:model.watch44.median,continuation:model.cont44.median};
  const quadrant=(watch.probability>=thresholds.watch?'H':'L')+
    (continuation.probability>=thresholds.continuation?'H':'L');
  return {model:'DeAttention v4.3',model_version:'v4.3-dual',dimensions:44,imputed:0,
    watch,continuation,thresholds,quadrant};
}

export function predict42(model,input) {
  const values=deployValues(model,input);
  return {model:'DeAttention v4.2',...ensemble(model,values),imputed:0,dimensions:values.length};
}

export function predict41(model,input) {
  const observed=watchFeatures(input);
  const values=model.features.map((key,i)=>observed[key]??model.mu[i]);
  return {model:'DeAttention v4.1',...ensemble(model,values),
    imputed:model.features.filter(k=>!(k in observed)).length};
}

export function predict(model,{history, duration, position}) {
  const valid = seconds => Number.isFinite(seconds) && seconds > 0 && seconds < 86400;
  if (!Array.isArray(history) || history.length !== 5 || !valid(duration) ||
      !Number.isSafeInteger(position) || position < 6 ||
      history.some(h=>!valid(h.seconds) || !valid(h.duration) || !valid(h.gap) ||
        h.gap > 300 || typeof h.same !== 'boolean')) throw Error('Invalid session');
  const log = Math.log1p;
  const mean = a => a.reduce((s,n)=>s+n,0)/a.length;
  const last = history.at(-1);
  const w = history.map(h=>log(h.seconds));
  const completion = history.map(h=>Math.min(1,h.seconds/h.duration));
  const recent = history.slice().reverse();
  const streak = quick => log(recent.findIndex(h=>(h.seconds<=3)!==quick) < 0 ?
    5 : recent.findIndex(h=>(h.seconds<=3)!==quick));
  const hour = ((new Date().getUTCHours()+8)%24)*Math.PI/12;
  const avg = mean(w);
  const observed = {
    same_cat3_prev:Number(last.same), log_pos:log(position), hour_sin:Math.sin(hour), hour_cos:Math.cos(hour),
    prev_log_wt:w[4], wt_mean5:avg, wt_var5:mean(w.map(v=>(v-avg)**2)),
    prev_completion:completion[4], completion_mean5:mean(completion),
    curr_log_duration:log(duration), prev_log_duration:log(last.duration),
    same_cat_share5:mean(history.map(h=>Number(h.same))), log_gap:log(last.gap),
    gap_gt60:Number(last.gap>60), log1p_quick_streak:streak(true), log1p_watch_streak:streak(false)
  };
  recent.forEach((h,i)=>{
    observed['lag'+(i+1)+'_gt3'] = Number(h.seconds>3);
    observed['lag'+(i+1)+'_log1p_wt'] = log(h.seconds);
  });
  const values = model.features.map((key,i)=>observed[key] ?? model.mu[i]);
  return {model:'GBDT v3', probability:score(model,values),
    imputed:model.features.filter(k=>!(k in observed)).length};
}
