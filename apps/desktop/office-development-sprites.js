import {OFFICE_ACTION_ASSETS,OFFICE_ACTION_GEOMETRY} from './office-action-frames.js';
import {CLAUDE_PILOT_TRANSITIONS} from './office-pilot-transitions.js';
import {pilotTravelDirection} from './office-pilot-facing.js';

export const CLAUDE_SPRITE_ASSET=Object.freeze({url:'/assets/office/claude-sprites.png',columns:4,rows:2,size:[1774,887],frames:[[87,80,282,307],[525,80,282,307],[964,79,278,308],[1401,82,290,306],[80,525,319,307],[518,527,300,304],[955,513,287,318],[1405,530,310,301]],bodies:[[98,90,259,245],[537,89,270,242],[975,89,257,246],[1411,82,270,271]],bodyHeight:245});
const WALKING=new Set(['walking','entering','exiting','localMoving','taskMoving','approachingSeat','leavingSeat']);
const clipFrames=clip=>CLAUDE_PILOT_TRANSITIONS.clips[clip].frames.length;
const transition=(clip,index,{reverse=false,mirror=false,anchorMode='floor',chairSeat=null}={})=>({kind:'transition',clip,index,reverse,mirror,anchorMode,chairSeat});
const seatPick=(clip,index,seat,{reverse=false}={})=>transition(clip,index,{reverse,anchorMode:seat,chairSeat:seat});
const neutralFor=facing=>{
 const clip=['back-left','back-right'].includes(facing)?'neutralBackRight':/^back/.test(facing)?'neutralBack':facing==='front-left'?'neutralFrontRight':/^front/.test(facing)?'neutralFrontRight':'neutralSide';
 return transition(clip,0,{mirror:clip==='neutralSide'?facing==='right':/left$/.test(facing||'')});
};
const meetingVariant=(actor,pick)=>actor.meetingMirror?{...pick,mirror:!pick.mirror}:pick;
const sharedNeutral=seat=>transition('neutralBackRight',0,{mirror:seat==='meeting'});
const transitionStep=(actor,clip,reverse,seat)=>{
 const frames=clipFrames(clip),progress=Math.max(0,Math.min(1,actor.phaseProgress||0)),index=Math.min(frames-1,Math.floor(progress*frames));
 if(clip==='meetingRise'&&((actor.phase==='standing'&&progress>.84)||(actor.phase==='sitting'&&progress<.16)))return sharedNeutral('meeting');
 if(clip==='developmentSit'&&((actor.phase==='standing'&&progress>.86)||(actor.phase==='sitting'&&progress<.14)))return sharedNeutral('development');
 return seatPick(clip,index,seat,{reverse});
};
const classic=(row,column)=>({kind:'sprites',row,column,anchorMode:'floor',chairSeat:null,mirror:false});
const action=(row,column,prop,mirror=false)=>({kind:'action',asset:'claude-travel',row,column,prop,anchorMode:'floor',chairSeat:null,mirror});
const travelFrame=actor=>Math.floor((actor.walkDistance||0)/3.5)%4;
const travelPick=(actor,index=travelFrame(actor),prop=null)=>{
 const direction=pilotTravelDirection(actor.facing||'front');
 if(prop){
  if(direction.rear)return {...transition(prop==='fileFolder'?'rearFileFolderWalk':'rearBriefcaseWalk',index,{mirror:direction.mirror}),prop};
  return action(prop==='fileFolder'?2:0,index,prop,direction.mirror);
 }
 return transition(direction.rear?'backWalk':'frontWalk',index,{mirror:direction.mirror});
};
export const pilotBitmapFacing=pick=>{
 let facing=pick.kind==='action'?(pick.row===1?'front-left':'front-right'):
 pick.clip==='neutralSide'?'left':pick.clip==='neutralBack'?'back':pick.clip==='meetingRise'?'back-left':
 ['frontWalk','neutralFrontRight'].includes(pick.clip)?'front-right':pick.kind==='transition'?'back-right':'front';
 if(pick.mirror)facing=({'front-right':'front-left','front-left':'front-right','back-right':'back-left','back-left':'back-right',right:'left',left:'right'})[facing]||facing;
 return facing;
};

export const pilotTransitionUrls=()=>[...new Set([...Object.values(CLAUDE_PILOT_TRANSITIONS.clips).map(clip=>clip.url),CLAUDE_SPRITE_ASSET.url,OFFICE_ACTION_ASSETS['claude-travel'].url])];

export const pilotSpriteChoice=(actor,time=0)=>{
 const phase=actor.phase||'hold',facing=actor.facing||'front';
 if(phase==='standing'){const pick=transitionStep(actor,actor.seat==='development'?'developmentSit':'meetingRise',actor.seat==='development',actor.seat||'meeting');return actor.seat==='meeting'?meetingVariant(actor,pick):pick;}
 if(phase==='sitting'){const pick=transitionStep(actor,actor.seat==='development'?'developmentSit':'meetingRise',actor.seat==='meeting',actor.seat||'meeting');return actor.seat==='meeting'?meetingVariant(actor,pick):pick;}
 if(phase==='seated'&&actor.seat==='development')return seatPick('typing',0,'development');
 if(phase==='working'&&actor.workSeated===false){const task=actor.visualTask||actor.activity;if(['research','reading'].includes(task))return classic(0,3);if(task==='terminal')return classic(1,1);if(task==='coding')return classic(1,0);return neutralFor(facing);}
 if(phase==='working'&&actor.seat==='development')return seatPick('typing',Math.floor(time/180)%clipFrames('typing'),'development');
 if(phase==='seated'&&actor.seat==='meeting')return meetingVariant(actor,seatPick('meetingRise',actor.talking?(Math.floor(time/600)%2):(actor.idleAnimation||actor.observedState==='running')&&time%4400>=4160?1:0,'meeting'));
 if(phase==='entering'&&actor.kind==='subagent'&&actor.entryProp)return travelPick(actor,travelFrame(actor),actor.entryProp);
 if(phase==='taskMoving'&&actor.kind==='subagent'&&actor.visualTask==='research'&&actor.helperStage==='delivering')return travelPick(actor,travelFrame(actor),'fileFolder');
 if(phase==='approachingSeat'||phase==='leavingSeat'){
  const progress=Math.max(0,Math.min(1,actor.phaseProgress||0));
  if(progress<.16||progress>.84)return neutralFor(facing);
  const index=Math.min(3,Math.floor((progress-.16)/.68*4));
  return travelPick(actor,index);
 }
 if((phase==='localWork'||phase==='taskWork')&&actor.kind==='subagent'){
  if(actor.visualTask==='coding')return classic(1,0);
  if(actor.visualTask==='terminal')return classic(1,1);
  if(phase==='taskWork'&&actor.visualTask==='research'&&actor.helperStage==='collecting')return classic(0,3);
  if(phase==='taskWork'&&actor.visualTask==='research'&&actor.helperStage==='delivering')return travelPick(actor,0,'fileFolder');
 }
 if(['aligning','seatAligning','exitAligning','localWork','hold'].includes(phase))return neutralFor(facing);
 if(WALKING.has(phase)){
  return travelPick(actor);
 }
 if(actor.kind==='subagent'){
  if(actor.visualTask==='coding')return classic(1,0);
  if(actor.visualTask==='terminal')return classic(1,1);
  if(actor.visualTask==='research'&&actor.helperStage==='collecting')return classic(0,3);
 }
 return neutralFor(facing);
};

export function createOfficeDevelopmentSprite(P,{id='actor',atlases}){
 const root=new P.Container(),sprite=new P.Sprite(P.Texture.EMPTY);root.label=`pilot-sprite:${id}`;root.sortableChildren=true;sprite.zIndex=2;root.addChild(sprite);
 const set=(actor,time=0)=>{
  const walking=WALKING.has(actor.phase)&&!['approachingSeat','leavingSeat'].includes(actor.phase);
  if(walking&&root._walkPhase!==actor.phase){root._walkPhase=actor.phase;root._walkStartDistance=actor.walkDistance||0}
  if(!walking)root._walkPhase=null;
  const pickedActor=walking?{...actor,walkDistance:Math.max(0,(actor.walkDistance||0)-(root._walkStartDistance||0))}:actor;
  const pick=pilotSpriteChoice(pickedActor,time);let asset,base,index,frame,geo,key,nominal,url;
  if(pick.kind==='transition'){
   const clip=CLAUDE_PILOT_TRANSITIONS.clips[pick.clip];index=pick.reverse?clip.frames.length-1-pick.index:pick.index;geo=clip.frames[index];frame=geo.frame;base=atlases[clip.url];key=`${clip.url}:${frame.join(',')}`;nominal=clip.bodyHeight||geo.body[3];url=clip.url;
  }else if(pick.kind==='action'){
   asset=OFFICE_ACTION_ASSETS[pick.asset];index=pick.row*asset.columns+pick.column;geo=OFFICE_ACTION_GEOMETRY[pick.asset][index];frame=geo.frame||asset.frames[index];base=atlases[asset.url];key=`${asset.url}:${frame.join(',')}`;nominal=194;url=asset.url;
  }else{
   asset=CLAUDE_SPRITE_ASSET;index=pick.row*asset.columns+pick.column;frame=asset.frames[index];geo={frame,body:asset.bodies[index]||frame};base=atlases[asset.url];key=`${asset.url}:${frame.join(',')}`;nominal=asset.bodyHeight;url=asset.url;
  }
  if(!base)throw Error(`missing required office atlas: ${url}`);
  const views=root._views||(root._views=new Map());
  if(root._key!==key){let view=views.get(key);if(!view){view=new P.Texture({source:base.source,frame:new P.Rectangle(...frame)});views.set(key,view)}sprite.texture=view;root._key=key}
  const foot=geo.foot||[frame[0]+frame[2]/2,frame[1]+frame[3]],body=geo.body||geo.head||frame,scale=52/nominal;
  sprite.anchor.set((foot[0]-frame[0])/frame[2],(foot[1]-frame[1])/frame[3]);sprite.scale.set(pick.mirror?-scale:scale,scale);
  root._bodyBounds={x:body[0],y:body[1],width:body[2],height:body[3],asset:pick.clip||pick.asset||'claude-sprites',index,registeredHeight:52,sourceBodyHeight:nominal};
  root._sourceURL=url;root._bitmapFacing=pilotBitmapFacing(pick);root._pick={...pick,index,actualIndex:index};
 };
 return {root,update(actor,time){root._actor=actor;if((actor.phase==='hold'||actor.phase==='finishing'||(!actor.leavingRoom&&['unknown','failed'].includes(actor.observedState)))&&root._pick)return;set(actor,time);},destroy(){for(const view of root._views?.values()||[])view.destroy?.();root.destroy?.({children:true})}};
}
