import {CLAUDE_PILOT_HEADS} from './office-pilot-heads.js';
import {poseForActor} from './office-animation-clips.js';

const directionIndex=facing=>Math.max(0,CLAUDE_PILOT_HEADS.directions.indexOf(facing||'front'));
const add=(p,c)=>p.addChild?.(c);
const line=(g,a,b,w,color)=>g.moveTo(a[0],a[1]).lineTo(b[0],b[1]).stroke({width:w,color,cap:'round'});

// The orange asterisk is the whole mascot body; only short limbs attach to it.
export function createOfficeDevelopmentRig(P,{id='actor',scale=1}={}){
 const root=new P.Container(), body=new P.Sprite(P.Texture.EMPTY), limbs=new P.Graphics(), hands=new P.Graphics();
 root.label=`pilot-rig:${id}`;root.sortableChildren=true;root.scale.set(scale); body.zIndex=3;limbs.zIndex=1;hands.zIndex=5;
 add(root,limbs);add(root,body);add(root,hands);
 const setHead=(texture,facing='front')=>{
  const h=CLAUDE_PILOT_HEADS.frames[directionIndex(facing)];const cache=root._headTextures||(root._headTextures=new Map()),key=String(directionIndex(facing));let crop=cache.get(key);if(!crop){crop=new P.Texture({source:texture.source,frame:new P.Rectangle(h[0],h[1],h[2],h[3])});cache.set(key,crop)}
  body.texture=crop;body.anchor.set(.5,1);body.height=52;body.width=52*h[2]/h[3];body.x=0;
  root._headBounds={x:h[0],y:h[1],width:h[2],height:h[3],direction:CLAUDE_PILOT_HEADS.directions[directionIndex(facing)]};
 };
 const draw=pose=>{
  limbs.clear();hands.clear();body.x=root._actor?.seat==='development'?-8*pose.seatMix:0;body.y=pose.bodyY;hands.zIndex=/back/.test(root._actor?.facing||'')&&pose.work?2:5;const stride=pose.walking?pose.gait*5:0,s=pose.seatMix;
  const l0=[-10,pose.bodyY-5],r0=[10,pose.bodyY-5],lf=[(-7-stride)*(1-s)-10*s,-21*s],rf=[(7+stride)*(1-s)+10*s,-21*s];
  line(limbs,l0,lf,5,0x252a30);line(limbs,r0,rf,5,0x252a30);limbs.roundRect(lf[0]-4,lf[1]-2,8,3,1).fill({color:0x14181d});limbs.roundRect(rf[0]-4,rf[1]-2,8,3,1).fill({color:0x14181d});
  const ls=[-15,pose.bodyY-18],rs=[15,pose.bodyY-18],lh=pose.work?[9,pose.bodyY-30+pose.type]:[-18,pose.bodyY-7],rh=pose.work?[28,pose.bodyY-34-pose.type]:[18,pose.bodyY-7];
  line(limbs,ls,lh,5,0x30363d);line(limbs,rs,rh,5,0x30363d);hands.circle(lh[0],lh[1],3).circle(rh[0],rh[1],3).fill({color:0x20252b});
 };
 return {root,setHead,update(actor,time){root._actor=actor;draw(poseForActor(actor,time));root._headBounds&&Object.assign(root._headBounds,{direction:actor.facing||'front'});},destroy(){root.destroy?.({children:true})}};
}
