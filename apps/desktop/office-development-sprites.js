import {OFFICE_ACTION_ASSETS,OFFICE_ACTION_GEOMETRY} from './office-action-frames.js';
import {COMPOSITE_DIRECTIONS,OFFICE_COMPOSITE_ASSETS} from './office-composite-frames.js';

const actionFrame=(asset,row,col)=>OFFICE_ACTION_GEOMETRY[asset][row*4+col];
export const pilotSpriteChoice=(actor,time=0)=>{
 const phase=actor.phase||'seated',development=actor.seat==='development'||actor.zone==='development';
 if(actor.seatMix>=.99&&actor.seat==='meeting')return {kind:'composite',asset:'claude-chair-composite',row:actor.observedState==='running'?2:0,column:Math.max(0,COMPOSITE_DIRECTIONS.indexOf(actor.facing||'back-left'))};
 if(actor.seatMix>=.99&&actor.seat==='development')return {kind:'composite',asset:'work-chair-composite',row:actor.kind==='subagent'?2:1,column:1};
 if(['walking','entering','exiting','localMoving'].includes(phase))return {kind:'action',asset:'claude-travel',row:phase==='exiting'?1:2,column:Math.floor((actor.walkDistance||0)/3.5)%4};
 if(development&&phase==='localWork')return {kind:'action',asset:'claude-travel',row:0,column:0};
 return {kind:'action',asset:'claude-travel',row:0,column:0};
};
export function createOfficeDevelopmentSprite(P,{id='actor',atlases}){
 const root=new P.Container(),sprite=new P.Sprite(P.Texture.EMPTY);root.label=`pilot-sprite:${id}`;root.sortableChildren=true;sprite.zIndex=2;root.addChild(sprite);
 const set=(actor)=>{const pick=pilotSpriteChoice(actor),asset=pick.kind==='composite'?OFFICE_COMPOSITE_ASSETS[pick.asset]:OFFICE_ACTION_ASSETS[pick.asset],base=atlases[pick.asset],index=pick.row*asset.columns+pick.column,frame=pick.kind==='composite'?asset.frames[index]:actionFrame(pick.asset,pick.row,pick.column).frame,geo=pick.kind==='composite'?asset.geometry[index]:actionFrame(pick.asset,pick.row,pick.column),foot=geo.foot||[frame[0]+frame[2]/2,frame[1]+frame[3]],key=`${pick.asset}:${index}`;
  if(!base)throw Error(`missing required office atlas: ${pick.asset}`);if(root._key!==key){sprite.texture=new P.Texture({source:base.source,frame:new P.Rectangle(...frame)});root._key=key}sprite.anchor.set((foot[0]-frame[0])/frame[2],(foot[1]-frame[1])/frame[3]);const body=geo.body||geo.head||frame,target=52,scale=target/body[3];sprite.scale.set(scale);root._bodyBounds={x:body[0],y:body[1],width:body[2],height:body[3],asset:pick.asset,index,registeredHeight:target};root._pick=pick;};
 return {root,update(actor){set(actor);root._actor=actor;},destroy(){root.destroy?.({children:true})}};
}
