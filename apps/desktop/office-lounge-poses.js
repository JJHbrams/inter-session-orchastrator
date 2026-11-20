import {OFFICE_ACTION_ASSETS} from './office-action-frames.js';

export const LOUNGE_REFERENCE_WIDTH = 1440;

const slots = [
 {id:'lounge-left',zone:'lounge',seat:true,x:75.8,y:76.7,facing:'front',approach:{x:74,y:75,zone:'lounge'},contact:{x:75.8,y:76.7},occlusion:['coffee-table-front']},
 {id:'lounge-right',zone:'lounge',seat:true,x:80.6,y:80.3,facing:'front',approach:{x:82,y:77,zone:'lounge'},contact:{x:80.6,y:80.3},occlusion:['sofa-right-arm']}
];

export const LOUNGE_SEATS = Object.freeze(slots.map(seat=>Object.freeze({...seat,approach:Object.freeze({...seat.approach}),contact:Object.freeze({...seat.contact}),occlusion:Object.freeze([...seat.occlusion])})));

const frontFrame = Object.freeze({claude:0,codex:0});
const blinkFrame = Object.freeze({claude:4,codex:4});
const frameFor = (provider,phaseMs) => phaseMs%4200>=3880 ? blinkFrame[provider] : frontFrame[provider];
const validProvider = provider => provider === 'claude' ? 'claude' : 'codex';

export function loungeSpritePose(seat,provider,phaseMs=0){
 const resolved=typeof seat==='number'?LOUNGE_SEATS[seat]:seat;
 if(!resolved||resolved.zone!=='lounge')throw Error('loungeSpritePose requires a lounge seat');
 const key=validProvider(provider),asset=`${key}-seated`,index=frameFor(key,Math.max(0,Number(phaseMs)||0)),[,,width,height]=OFFICE_ACTION_ASSETS[asset].frames[index];
 return Object.freeze({
  asset,index,row:Math.floor(index/4),column:index%4,
  anchor:Object.freeze({x:.5,y:1}),
  scale:.31,referenceWidth:LOUNGE_REFERENCE_WIDTH,
  frame:Object.freeze({width,height}),
  contact:resolved.contact,mirror:false
 });
}

export function loungeTransitionDistance(seat){
 const resolved=typeof seat==='number'?LOUNGE_SEATS[seat]:seat;
 if(!resolved?.approach)throw Error('loungeTransitionDistance requires a lounge seat');
 return Math.hypot((resolved.x-resolved.approach.x)*2.6,resolved.y-resolved.approach.y);
}

export const LOUNGE_FOREGROUND = Object.freeze([
 Object.freeze({id:'coffee-table-front',visual:Object.freeze([{x:68.3,y:80.7},{x:77.7,y:82.4},{x:77.2,y:94.9},{x:70.1,y:93.2}])}),
 Object.freeze({id:'sofa-right-arm',visual:Object.freeze([{x:81.6,y:76.2},{x:84.3,y:73.3},{x:84.3,y:83.8},{x:81.9,y:82.5}])})
]);
