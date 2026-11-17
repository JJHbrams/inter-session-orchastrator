import {OFFICE_ACTION_ASSETS,OFFICE_ACTION_GEOMETRY} from './office-action-frames.js';
import {COMPOSITE_DIRECTIONS,OFFICE_COMPOSITE_ASSETS} from './office-composite-frames.js';
import {CLAUDE_PILOT_TRANSITIONS} from './office-pilot-transitions.js';

export const CLAUDE_SPRITE_ASSET=Object.freeze({url:'/assets/office/claude-sprites.png',columns:4,rows:2,size:[1774,887],frames:[[87,80,282,307],[525,80,282,307],[964,79,278,308],[1401,82,290,306],[80,525,319,307],[518,527,300,304],[955,513,287,318],[1405,530,310,301]],bodies:[[98,90,259,245],[537,89,270,242],[975,89,257,246],[1411,82,270,271]]});
export const pilotTransitionUrls=()=>[...new Set(Object.values(CLAUDE_PILOT_TRANSITIONS.clips).map(clip=>clip.url))];
const actionFrame=(asset,row,col)=>OFFICE_ACTION_GEOMETRY[asset][row*4+col];
export const pilotSpriteChoice=(actor,time=0)=>{
 const phase=actor.phase||'seated',development=actor.seat==='development'||actor.zone==='development';
 if(phase==='standing')return {kind:'transition',clip:actor.seat==='development'?'developmentSit':'meetingRise',reverse:actor.seat==='development',index:Math.min(5,Math.floor((actor.phaseProgress||0)*6))};
 if(phase==='sitting')return {kind:'transition',clip:actor.seat==='development'?'developmentSit':'meetingRise',reverse:actor.seat==='meeting',index:Math.min(5,Math.floor((actor.phaseProgress||0)*6))};
 if(phase==='working'&&actor.seat==='development')return {kind:'transition',clip:'typing',index:Math.floor(time/180)%4};
 if(['walking','entering','exiting','localMoving'].includes(phase)&&/back/.test(actor.facing||''))return {kind:'transition',clip:'backWalk',mirror:actor.facing==='back-left',index:Math.floor((actor.walkDistance||0)/3.5)%4};
 if(actor.seatMix>=.99&&actor.seat==='meeting'){const blink=actor.observedState!=='unknown'&&time%3800>=3640;return {kind:'composite',asset:'claude-chair-composite',row:actor.observedState==='running'?2:blink?1:0,column:Math.max(0,COMPOSITE_DIRECTIONS.indexOf(actor.facing||'back-left'))};}
 if(actor.seatMix>=.99&&actor.seat==='development')return {kind:'composite',asset:'work-chair-composite',row:actor.kind==='subagent'?2:1,column:1};
 if(['walking','entering','exiting','localMoving'].includes(phase))return {kind:'sprites',row:0,column:Math.floor((actor.walkDistance||0)/3.5)%3};
 if(development&&phase==='localWork')return {kind:'sprites',row:0,column:3};
 return {kind:'sprites',row:0,column:0};
};
export function createOfficeDevelopmentSprite(P,{id='actor',atlases}){
 const root=new P.Container(),sprite=new P.Sprite(P.Texture.EMPTY);root.label=`pilot-sprite:${id}`;root.sortableChildren=true;sprite.zIndex=2;root.addChild(sprite);
 const set=(actor,time=0)=>{const pick=pilotSpriteChoice(actor,time);let asset,base,index,frame,geo,key,nominal;if(pick.kind==='transition'){const clip=CLAUDE_PILOT_TRANSITIONS.clips[pick.clip];index=pick.reverse?clip.frames.length-1-pick.index:pick.index;geo=clip.frames[index];frame=geo.frame;base=atlases[clip.url];key=`${pick.clip}:${index}`;nominal=clip.bodyHeight||geo.body[3]}else{asset=pick.kind==='composite'?OFFICE_COMPOSITE_ASSETS[pick.asset]:CLAUDE_SPRITE_ASSET;base=atlases[pick.kind==='sprites'?CLAUDE_SPRITE_ASSET.url:pick.asset];index=pick.row*asset.columns+pick.column;frame=asset.frames[index];geo=pick.kind==='composite'?asset.geometry[index]:{frame,body:asset.bodies[index]||frame};key=`${pick.asset||'sprites'}:${index}`;nominal=(geo.head||geo.body)[3]}
  if(!base)throw Error(`missing required office atlas: ${pick.asset||pick.clip}`);const views=root._views||(root._views=new Map());if(root._key!==key){let view=views.get(key);if(!view){view=new P.Texture({source:base.source,frame:new P.Rectangle(...frame)});views.set(key,view)}sprite.texture=view;root._key=key}const foot=geo.foot||[frame[0]+frame[2]/2,frame[1]+frame[3]],body=geo.body||geo.head||frame,scale=52/nominal;sprite.anchor.set((foot[0]-frame[0])/frame[2],(foot[1]-frame[1])/frame[3]);sprite.scale.set(pick.mirror?-scale:scale,scale);root._bodyBounds={x:body[0],y:body[1],width:body[2],height:body[3],asset:pick.asset||pick.clip,index,registeredHeight:52};root._sourceURL=pick.kind==='transition'?CLAUDE_PILOT_TRANSITIONS.clips[pick.clip].url:(pick.kind==='sprites'?CLAUDE_SPRITE_ASSET.url:asset.url);root._pick=pick;root._sourceURL=pick.kind==='transition'?CLAUDE_PILOT_TRANSITIONS.clips[pick.clip].url:asset.url;};
 return {root,update(actor,time){root._actor=actor;if((actor.phase==='hold'||actor.phase==='finishing'||['unknown','failed'].includes(actor.observedState))&&root._pick)return;set(actor,time);},destroy(){for(const view of root._views?.values()||[])view.destroy?.();root.destroy?.({children:true})}};
}
