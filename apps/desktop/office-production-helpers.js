import {hasClearTerminalView, SERVER_STANDING_POSITION} from './office-scene-occlusion.js';
import{helperTaskPolicy}from'./office-helper-task-policy.js';
import{canStand,floorPath}from'./office-scene-space.js';
const metric=(a,b)=>Math.hypot((a.x-b.x)*2.6,a.y-b.y),same=(a,b)=>a&&b&&metric(a,b)<.01;
const copy=p=>({x:p.x,y:p.y,zone:p.zone,seat:false});
const centers={development:{x:57,y:47},library:{x:22,y:50},server:SERVER_STANDING_POSITION};
const preferred=[[53,53],[56,54],[64,52],[14,59],[17,55],[27,60],[34,60],[31,65],[69.5,50],[80,47],[72,36],[71,37],[22,60],[28,60],[22,76],[28,76],[34,76],[34,90],[70,60],[70,78],[70,90]];
const visible=p=>p.x<70 || hasClearTerminalView(p) || p.y>=89;
const pool=()=>{const out=preferred.map(([x,y])=>({x,y}));for(let y=36;y<=92;y+=2)for(let x=14;x<=80;x+=2)if(!out.some(p=>p.x===x&&p.y===y))out.push({x,y});return out.filter(p=>visible(p)&&canStand(p));};
let candidates;
export function createProductionHelpers({pauseMs=1500}={}){
 const states=new Map();
 const reserve=(origin,zone,occupied,otherStops,ownStops=[],range=Infinity,minOrigin=12)=>{
  candidates||=pool();const routeOrigin=canStand(origin)?origin:canStand(origin.approach)?origin.approach:{x:60.75,y:47.25};
  return candidates.map(p=>({...p,zone,seat:false})).filter(p=>(zone!=='server'||hasClearTerminalView(p))&&metric(p,origin)>=minOrigin&&metric(p,origin)<=range&&occupied.every(q=>metric(p,q)>=12)&&otherStops.every(q=>metric(p,q)>=8)&&ownStops.every(q=>metric(p,q)>=6)).sort((a,b)=>metric(a,origin)-metric(b,origin)).find(p=>same(p,routeOrigin)||floorPath(routeOrigin,p).length)||null;
 };
 const sync=(agents=[],parentTargetsMap=new Map(),occupiedPoints=[])=>{
  const children=agents.filter(a=>a?.provider==='claude'&&a.kind==='subagent'),live=new Set(children.map(a=>a.id));
  for(const[id,s]of states)if(!live.has(id)||!parentTargetsMap.has(s.parentId))states.delete(id);
  for(const child of [...children].sort((a,b)=>String(a.id).localeCompare(String(b.id)))){
   const parent=parentTargetsMap.get(child.parentId),policy=helperTaskPolicy(child);let s=states.get(child.id);
   if(!parent||['completed','left'].includes(child.state)){states.delete(child.id);continue;}
   if(['unknown','failed'].includes(child.state)){if(s)s.running=false;continue;}
   if(policy.visualTask==='neutral'){states.delete(child.id);continue;}
   const semantic=JSON.stringify([child.parentId,policy.visualTask,policy.targetZone,parent.x,parent.y,parent.zone]);
   if(s?.semantic===semantic){s.running=child.state==='running';continue;}
   const otherStops=[...states.entries()].filter(([id])=>id!==child.id).flatMap(([,s])=>s.allStops);
   const zone=['library','server','development'].includes(parent.zone)?parent.zone:'development';
   const handoff=reserve(parent,zone,occupiedPoints,otherStops,[],35);if(!handoff)continue;
   let target,patrol=[];
   if(policy.visualTask==='coding'){target=reserve({...handoff,approach:handoff},zone,occupiedPoints,otherStops,[handoff],20,0);if(!target)continue;patrol=[handoff,target];}
   else{const center=centers[policy.targetZone]||centers.development;target=reserve({...center,approach:center},policy.targetZone,occupiedPoints,otherStops,[handoff],35,0);if(!target)continue;}
   s={semantic,parentId:child.parentId,task:policy.visualTask,stage:policy.visualTask==='coding'?'coding':'briefing',entryProp:policy.entryProp,phase:'travel',elapsed:0,target:copy(handoff),allStops:[copy(handoff),copy(target)],reservations:{handoff:copy(handoff),taskTarget:copy(target),patrol:patrol.map(copy)},running:child.state==='running'};states.set(child.id,s);
  }return states;
 };
 const get=id=>{const s=states.get(id);return s&&{...s,target:copy(s.target),reservations:{handoff:copy(s.reservations.handoff),taskTarget:copy(s.reservations.taskTarget),patrol:s.reservations.patrol.map(copy)}};};
 const arrived=id=>{const s=states.get(id);if(!s||s.phase!=='travel'||!s.running)return null;s.phase='work';s.elapsed=0;return get(id);};
 const tick=(id,ms)=>{const s=states.get(id);if(!s||s.phase!=='work'||!s.running)return null;s.elapsed+=Math.max(0,Number(ms)||0);if(s.elapsed<pauseMs)return null;s.elapsed=0;if(s.task==='coding'){s.target=copy(same(s.target,s.reservations.handoff)?s.reservations.taskTarget:s.reservations.handoff);s.stage='coding';}else if(s.stage==='collecting'){s.stage='delivering';s.target=copy(s.reservations.handoff);}else{s.stage='collecting';s.target=copy(s.reservations.taskTarget);}s.phase='travel';return get(id);};
 return{sync,get,arrived,tick,remove:id=>states.delete(id),clear:()=>states.clear()};
}
