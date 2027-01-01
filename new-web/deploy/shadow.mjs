// Recommendations only. No player, storage, network or study hooks.
export function shadowDecision({quadrant, previous, quickRun, position, confirmed=false}) {
  const result=(state,level)=>({state,would_trigger:level,intervention_level:0});
  if(confirmed)return result('Disengagement',3);
  if(quadrant==='HH'||quadrant==='HL')return result('Engagement',0);
  if(quadrant==='LH' && (previous==='LH'||(quickRun>=2 && position>=5))){
    return result('Inertial Scrolling',2);
  }
  if(quadrant==='LL'||quadrant==='LH')return result('Interest Decay',1);
  return result(null,null);
}
