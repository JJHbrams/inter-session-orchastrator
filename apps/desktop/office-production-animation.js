import {pilotTransitionUrls} from './office-development-sprites.js';
import {facingForMovement} from './office-pilot-facing.js';

export const CLAUDE_DEVELOPMENT_SEAT=Object.freeze({x:57,y:41.9,stand:{x:60.75,y:47.25},contact:{x:59.45,y:43.14},facing:'back-right'});

export const isCanonicalClaude=agent=>agent?.provider==='claude';
export const isCanonicalMeetingSeat=seat=>!!seat&&seat.seat!==false&&['back-left','back-right'].includes(seat.facing);
export const canonicalAtlasUrls=()=>pilotTransitionUrls();

// This adapter deliberately consumes only observed record fields.  A missing
// activity freezes the last pick in the player rather than inventing a task.
export function canonicalActor(record,trip,time=0){
 const agent=record.agent||{}, from=trip?.from, next=trip?.points?.[trip?.index];
 const facing=from&&next?facingForMovement(from,next,record.lastFacing||record.node?.dataset?.facing||'front'):record.lastFacing||record.node?.dataset?.facing||'front';
 if(next)record.lastFacing=facing;
 const unknown=['unknown','failed'].includes(agent.state)||!agent.activity&&agent.state==='running';
 const meeting=record.displaySeat&&isCanonicalMeetingSeat(record.displaySeat);
 const development=record.displayStation?.station==='development'&&!record.displayStation.secondary;
 const floorWork=record.station?.seat===false||['library','server'].includes(record.displayStation?.station);
 let phase='hold';
 if(unknown)phase='hold';
 else if(trip?.phase==='canonicalMeetingRise'||trip?.phase==='canonicalDevelopmentRise')phase='standing';
 else if(trip?.phase==='canonicalMeetingDock'||trip?.phase==='canonicalDevelopmentDock')phase='sitting';
 else if(trip)phase=trip.mode==='entering'?'entering':trip.mode==='exiting'?'exiting':'walking';
 else if(meeting)phase='seated';
 else if(development)phase='seated';
 else if(floorWork)phase='working';
 else if(agent.kind==='subagent'&&agent.state==='running')phase='localWork';
 const phaseProgress=trip?.elapsed/(trip?.phase==='canonicalMeetingRise'||trip?.phase==='canonicalDevelopmentRise'?450:630);
 return {id:agent.id,kind:agent.kind,activity:agent.activity,visualTask:agent.activity,observedState:meeting&&agent.state==='idle'?'running':agent.state,phase,phaseProgress,seat:meeting?'meeting':development?'development':null,workSeated:!floorWork,meetingMirror:record.displaySeat?.facing==='back-right',facing,walkDistance:record.walkDistance||0,entryProp:agent.kind==='subagent'&&trip?.mode==='entering'?(agent.activity==='research'?'fileFolder':'briefcase'):null,time};
}
