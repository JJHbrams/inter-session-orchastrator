import{pilotTransitionUrls}from'./office-development-sprites.js';
import{canStand}from'./office-scene-space.js';
import{facingForMovement,PILOT_FACINGS}from'./office-pilot-facing.js';

export const CLAUDE_DEVELOPMENT_SEAT=Object.freeze({x:57,y:41.9,stand:{x:60.75,y:47.25},contact:{x:59.45,y:43.14},facing:'back-right'});
const point=p=>({x:p.x,y:p.y}),near=(a,b)=>!!a&&Math.abs(a.x-b.x)<.01&&Math.abs(a.y-b.y)<.01;
export const isCanonicalClaude=a=>a?.provider==='claude';
export const isCanonicalMeetingSeat=s=>!!s&&s.seat!==false&&!s.station&&['back-left','back-right'].includes(s.facing)&&canStand({x:s.x+(s.facing==='back-right'?1.78:-1.78),y:s.y});
export const canonicalAtlasUrls=()=>pilotTransitionUrls();
export function canonicalSeatSpec(seat){
 if(isCanonicalMeetingSeat(seat))return{seat:'meeting',anchor:point(seat),stand:{x:seat.x+(seat.facing==='back-right'?1.78:-1.78),y:seat.y},facing:seat.facing,mirror:seat.facing==='back-right'};
 if(seat?.station==='development'&&!seat.secondary&&near(seat,CLAUDE_DEVELOPMENT_SEAT))return{seat:'development',anchor:point(seat),stand:point(CLAUDE_DEVELOPMENT_SEAT.stand),contact:point(CLAUDE_DEVELOPMENT_SEAT.contact),facing:'back-right',mirror:false};
 return null;
}
const stage=(name,phase,from,to,duration,extra={})=>({name,phase,from:point(from),to:point(to),duration,...extra});
export function canonicalDeparture(spec){
 if(!spec)return[];
 if(spec.seat==='meeting')return[stage('canonicalMeetingRise','standing',spec.anchor,spec.stand,450,{spec,seat:spec.seat,facing:spec.facing})];
 return[stage('canonicalDevelopmentRise','standing',spec.anchor,spec.contact,450,{spec,seat:spec.seat,facing:'back-right'}),stage('canonicalExitTurn','exitAligning',spec.contact,spec.contact,180,{spec,fromFacing:'back-right',facing:'front-right'}),stage('canonicalLeave','leavingSeat',spec.contact,spec.stand,400,{spec,facing:facingForMovement(spec.contact,spec.stand)})];
}
export function canonicalArrival(spec,fromFacing='front'){
 if(!spec)return[];
 if(spec.seat==='meeting')return[stage('canonicalMeetingTurn','aligning',spec.stand,spec.stand,180,{spec,fromFacing,facing:spec.facing}),stage('canonicalMeetingDock','sitting',spec.stand,spec.anchor,450,{spec,seat:spec.seat,facing:spec.facing})];
 const approachFacing=facingForMovement(spec.stand,spec.contact);
 return[stage('canonicalApproachTurn','aligning',spec.stand,spec.stand,180,{spec,fromFacing,facing:approachFacing}),stage('canonicalApproach','approachingSeat',spec.stand,spec.contact,400,{spec,facing:approachFacing}),stage('canonicalSeatTurn','seatAligning',spec.contact,spec.contact,180,{spec,fromFacing:approachFacing,facing:'back-right'}),stage('canonicalDevelopmentDock','sitting',spec.contact,spec.anchor,450,{spec,seat:spec.seat,facing:'back-right'})];
}
export function turnFacing(from='front',to='front',progress=1){const a=Math.max(0,PILOT_FACINGS.indexOf(from)),b=Math.max(0,PILOT_FACINGS.indexOf(to));let d=(b-a+8)%8;if(d>4)d-=8;const step=Math.min(Math.abs(d),Math.floor(Math.max(0,progress)*(Math.abs(d)+1)));return PILOT_FACINGS[(a+Math.sign(d)*step+8)%8];}
export function canonicalActor(record,trip,time=0){
 const a=record.agent||{},s=trip?.stage,seat=record.seated?(record.displaySeat||record.displayStation):null,spec=s?.spec||canonicalSeatSpec(seat),unknown=['unknown','failed'].includes(a.state),task=record.helperTask||({reading:'research'})[a.activity]||a.activity;
 let phase='hold',facing=record.lastFacing||record.node?.dataset?.facing||spec?.facing||'front',seatName=null;
 if(s){phase=s.phase;seatName=s.seat||null;facing=s.currentFacing||s.facing||facing;}
 else if(trip)phase=trip.mode==='entering'?'entering':trip.mode==='exiting'?'exiting':record.helperTask?'taskMoving':'walking';
 else if(spec){phase=spec.seat==='development'&&a.state==='running'?'working':'seated';seatName=spec.seat;facing=spec.facing;}
 else if(a.kind==='subagent'&&a.state==='running'&&record.helperTask)phase=record.helperTask==='coding'?'localWork':'taskWork';
 else if(record.station?.seat===false&&a.state==='running')phase='working';
 if(unknown&&!record.leavingRoom&&record.pilot?.root?._pick)phase='hold';
 const progress=s?Math.min(1,(trip.elapsed||0)/s.duration):0;
 return{id:a.id,kind:a.kind,activity:a.activity,visualTask:task,helperStage:record.helperStage,observedState:a.state,leavingRoom:!!record.leavingRoom,phase,phaseProgress:progress,seat:seatName,talking:a.state==='running'&&['responding','synthesis','delegating'].includes(a.activity),idleAnimation:!!spec&&spec.seat==='meeting'&&!unknown,workSeated:!!seatName,meetingMirror:!!spec?.mirror,facing,walkDistance:record.walkDistance||0,entryProp:a.kind==='subagent'&&trip?.mode==='entering'?record.helperEntryProp||null:null,time};
}
