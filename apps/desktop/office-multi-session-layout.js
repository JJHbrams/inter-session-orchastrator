import {DEVELOPMENT_PILOT_LAYOUT,copyPoint,distance,safePath} from './office-workspace-layout.js';
import {SERVER_STANDING_POSITION} from './office-scene-occlusion.js';
import {canStand,roomContains,segmentClear} from './office-scene-space.js';

const point=(x,y)=>Object.freeze({x,y});
const parent=(id,label,color,workZone,workSeated,meetingSeat,meetingFacing,workStand,helpers)=>Object.freeze({id,label,color,workZone,workSeated,meetingSeat,meetingFacing,workStand,helpers:Object.freeze(helpers)});
export const MULTI_SESSION_PARENTS=Object.freeze([
 parent('p1','민아','#65d8bd','development',true,point(64,86),'back-left',point(60.75,47.25),['p1-h1','p1-h2']),
 parent('p2','도윤','#efb560','library',false,point(42.5,85),'back-right',point(22,50),['p2-h1','p2-h2']),
 parent('p3','준호','#a4a1ff','server',false,point(54,91),'back-left',SERVER_STANDING_POSITION,['p3-h1','p3-h2'])
]);
export const MULTI_SESSION_HELPERS=Object.freeze([
 {id:'p1-h1',parentId:'p1',activity:'coding',zone:'development'},{id:'p1-h2',parentId:'p1',activity:'reading',zone:'library'},
 {id:'p2-h1',parentId:'p2',activity:'reading',zone:'library'},{id:'p2-h2',parentId:'p2',activity:'coding',zone:'library'},
 {id:'p3-h1',parentId:'p3',activity:'terminal',zone:'server'},{id:'p3-h2',parentId:'p3',activity:'coding',zone:'server'}
].map(Object.freeze));
export const MULTI_SESSION_FIXTURE=Object.freeze({parents:Object.freeze(MULTI_SESSION_PARENTS.map(p=>Object.freeze({id:p.id,sessionId:p.id,label:p.label,provider:'claude',kind:'session',role:'participant',state:'idle',activity:'coding',zone:p.workZone}))),helpers:MULTI_SESSION_HELPERS,chair:Object.freeze({id:'chair',kind:'session',role:'chair',state:'idle',activity:'none',zone:'table'})});

const handoffs=Object.freeze({
 'p1-h1':point(53,53),'p1-h2':point(64,52),'p2-h1':point(27,60),'p2-h2':point(34,60),'p3-h1':point(69.5,50),'p3-h2':point(72,36)
});
const targets=Object.freeze({
 'p1-h1':point(53,53),'p1-h2':point(14,59),'p2-h1':point(17,55),'p2-h2':point(34,60),'p3-h1':point(85.8,52.5),'p3-h2':point(72,36)
});
const patrols=Object.freeze({
 'p1-h1':Object.freeze([point(53,53),point(56,54)]),'p2-h2':Object.freeze([point(34,60),point(31,65)]),'p3-h2':Object.freeze([point(72,36),point(71,37)])
});
export function multiSessionLayout(parentConfig){
 const base=DEVELOPMENT_PILOT_LAYOUT;
 return Object.freeze({...base,meetingSeat:parentConfig.meetingSeat,meetingStand:point(parentConfig.meetingSeat.x+(parentConfig.meetingFacing==='back-right'?1.78:-1.78),parentConfig.meetingSeat.y),...(parentConfig.workSeated?{}:{developmentSeat:parentConfig.workStand,developmentStand:parentConfig.workStand,developmentContact:parentConfig.workStand}),workStand:parentConfig.workStand,helperHandoffs:handoffs,helperTargets:targets,helperPatrols:patrols});
}
export function validateMultiSessionLayout(){
 const stops=[...MULTI_SESSION_PARENTS.map(p=>p.meetingSeat),...MULTI_SESSION_PARENTS.map(p=>p.workStand),...Object.values(handoffs),...Object.values(targets),...Object.values(patrols).flat()];
 const helperStops=MULTI_SESSION_HELPERS.map(h=>({id:h.id,parentId:h.parentId,points:[handoffs[h.id],targets[h.id],...(patrols[h.id]||[])]}));
 const parentDistance=helperStops.every(h=>h.points.every(point=>distance(point,MULTI_SESSION_PARENTS.find(parent=>parent.id===h.parentId).workSeated?DEVELOPMENT_PILOT_LAYOUT.developmentSeat:MULTI_SESSION_PARENTS.find(parent=>parent.id===h.parentId).workStand)>=12));
 const helperDistance=helperStops.every((h,index)=>helperStops.slice(index+1).every(other=>h.points.every(point=>other.points.every(candidate=>distance(point,candidate)>=8))));
 return stops.every(p=>canStand(p)&&roomContains(p))&&parentDistance&&helperDistance&&stops.every(p=>{const route=safePath(DEVELOPMENT_PILOT_LAYOUT.door,p);return route.length>0&&route.every((q,i,a)=>i===0||segmentClear(a[i-1],q));});
}
