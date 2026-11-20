import {OFFICE_ACTION_ASSETS} from './office-action-frames.js';

export const LOUNGE_REFERENCE_WIDTH = 1440;

const slots = [
 {id:'lounge-left',zone:'lounge',seat:true,x:75.8,y:76.7,facing:'front',approach:{x:74,y:75,zone:'lounge'},contact:{x:75.8,y:76.7},occlusion:['coffee-table-front']},
 {id:'lounge-right',zone:'lounge',seat:true,x:80.6,y:80.3,facing:'front',approach:{x:82,y:77,zone:'lounge'},contact:{x:80.6,y:80.3},occlusion:['sofa-right-arm']}
];

export const LOUNGE_SEATS = Object.freeze(slots.map(seat=>Object.freeze({...seat,approach:Object.freeze({...seat.approach}),contact:Object.freeze({...seat.contact}),occlusion:Object.freeze([...seat.occlusion])})));

const validProvider = provider => provider === 'claude' ? 'claude' : 'codex';
const sideFor = facing => facing === 'front-right' ? 'right' : 'left';
const sofaPose = Object.freeze({
 left:Object.freeze({index:0,mirror:true}),
 right:Object.freeze({index:0,mirror:false})
});
const centeredAnchor = Object.freeze({x:.5,y:1});

export const LOUNGE_FLOOR_ASSETS = Object.freeze({
 claude:Object.freeze({asset:'claude-floor-rest',url:'/assets/office/claude-floor-rest-v1.png',size:Object.freeze([1223,1286]),frame:Object.freeze([216,152,759,909]),scale:.08}),
 codex:Object.freeze({asset:'codex-floor-rest',url:'/assets/office/codex-floor-rest-v1.png',size:Object.freeze([1312,1199]),frame:Object.freeze([359,214,592,777]),scale:.1})
});

export function loungeSpritePose(seat,provider,phaseMs=0){
 const resolved=typeof seat==='number'?LOUNGE_SEATS[seat]:seat;
 if(!resolved||resolved.zone!=='lounge')throw Error('loungeSpritePose requires a lounge seat');
 const key=validProvider(provider),side=sideFor(resolved.facing),kind=resolved.floor?'floor':'sofa';
 if(kind==='floor'){
  const floor=LOUNGE_FLOOR_ASSETS[key],frame=Object.freeze({x:floor.frame[0],y:floor.frame[1],width:floor.frame[2],height:floor.frame[3]});
  return Object.freeze({asset:floor.asset,url:floor.url,index:0,row:0,column:0,pose:kind,facing:side==='left'?'front-left':'front-right',anchor:centeredAnchor,scale:floor.scale,referenceWidth:LOUNGE_REFERENCE_WIDTH,sourceSize:floor.size,frame,contact:resolved.contact||Object.freeze({x:resolved.x,y:resolved.y}),mirror:side==='left'});
 }
 const asset=`${key}-seated`,visual=sofaPose[side],index=visual.index,[,,width,height]=OFFICE_ACTION_ASSETS[asset].frames[index];
 return Object.freeze({
  asset,index,row:Math.floor(index/4),column:index%4,
  pose:kind,facing:side==='left'?'front-left':'front-right',
  anchor:centeredAnchor,
  scale:.26,referenceWidth:LOUNGE_REFERENCE_WIDTH,
  frame:Object.freeze({width,height}),
  contact:resolved.contact||Object.freeze({x:resolved.x,y:resolved.y}),mirror:visual.mirror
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
