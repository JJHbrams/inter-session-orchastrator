import {helperTaskPolicy} from './office-helper-task-policy.js';
import {canStand,floorPath} from './office-scene-space.js';

const metric=(a,b)=>Math.hypot((a.x-b.x)*2.6,a.y-b.y);
const points={development:[[53,53],[56,54],[60,50],[49,54]],library:[[27,60],[17,55],[14,59],[31,65]],server:[[69.5,50],[80,47],[72,36],[71,37]]};
const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y;
const copy=p=>({x:p.x,y:p.y,zone:p.zone,seat:false});

export function createProductionHelpers({pauseMs=1500}={}){
 const states=new Map();
 const choose=(policy,parent,used,id)=>{const origin=canStand(parent)?parent:{x:73,y:53};const candidates=points[policy.targetZone]||[];const ranked=[...candidates].sort((a,b)=>metric(a,origin)-metric(b,origin)||String(id).localeCompare(String(id)));for(const p of ranked){const q={x:p[0],y:p[1],zone:policy.targetZone,seat:false};if(canStand(q)&&floorPath(origin,q).length&&metric(q,origin)>=12&&used.every(x=>metric(q,x)>=8))return q}return null};
 const sync=(agents=[],parentTargetsMap=new Map(),occupiedPoints=[])=>{const live=new Set(),used=[...occupiedPoints];for(const child of agents.filter(a=>a?.provider==='claude'&&a.kind==='subagent').sort((a,b)=>String(a.id).localeCompare(String(b.id)))){live.add(child.id);const policy=helperTaskPolicy(child),parent=parentTargetsMap.get(child.parentId);if(!parent||policy.visualTask==='neutral'||['completed','left'].includes(child.state)){states.delete(child.id);continue}let state=states.get(child.id);const semantic=`${child.parentId}|${child.activity}|${child.zone}|${policy.visualTask}`;if(!state||state.semantic!==semantic){const handoff=choose(policy,parent,used,child.id);if(!handoff)continue;const alternatives=(points[policy.targetZone]||[]).map(([x,y])=>({x,y,zone:policy.targetZone,seat:false})).filter(p=>canStand(p)&&!same(p,handoff));state={semantic,task:policy.visualTask,stage:policy.helperStage,entryProp:policy.entryProp,phase:'travel',elapsed:0,target:copy(handoff),reservations:{handoff:copy(handoff),taskTarget:copy(alternatives[0]||handoff),patrol:alternatives.map(copy)},running:child.state==='running'};states.set(child.id,state)}else state.running=child.state==='running';used.push(state.target)}for(const id of states.keys())if(!live.has(id))states.delete(id);return states};
 const get=id=>{const s=states.get(id);return s&&{...s,target:copy(s.target),reservations:{handoff:copy(s.reservations.handoff),taskTarget:copy(s.reservations.taskTarget),patrol:s.reservations.patrol.map(copy)}}};
 const arrived=id=>{const s=states.get(id);if(!s||s.phase!=='travel'||!s.running)return null;s.phase='work';s.elapsed=0;return get(id)};
 const tick=(id,ms)=>{const s=states.get(id);if(!s||s.phase!=='work'||!s.running)return null;s.elapsed+=Math.max(0,ms||0);if(s.elapsed<pauseMs)return null;s.elapsed=0;if(s.task==='coding'){const list=[s.reservations.handoff,...s.reservations.patrol];const index=list.findIndex(p=>same(p,s.target));s.target=copy(list[(index+1)%list.length]);s.stage='coding'}else{s.stage=s.stage==='collecting'?'delivering':'collecting';s.target=copy(s.stage==='delivering'?s.reservations.handoff:s.reservations.taskTarget)}s.phase='travel';return get(id)};
 return {sync,get,arrived,tick,remove:id=>states.delete(id),clear:()=>states.clear()};
}
