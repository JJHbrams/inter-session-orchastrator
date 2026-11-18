import {createOfficeAnimationController} from './office-animation-controller.js';
import {MULTI_SESSION_PARENTS,MULTI_SESSION_FIXTURE,multiSessionLayout,validateMultiSessionLayout} from './office-multi-session-layout.js';

const configFor=agent=>MULTI_SESSION_PARENTS.find(p=>p.id===agent?.id||p.id===agent?.sessionId||p.label===agent?.label);
const copy=p=>({x:p.x,y:p.y});

export function createOfficeMultiSessionController(){
 if(!validateMultiSessionLayout())throw new Error('Multi-session layout has unsafe reservations');
 let roomId=null,time=0,destroyed=false,connection=true,presentation={visible:true,collapsed:false,reducedMotion:false};
 const controllers=new Map(), rawById=new Map(), configs=new Map(), updatedAt=new Map();
 const timestamp=value=>{if(typeof value==='number'&&Number.isFinite(value))return value;if(typeof value!=='string')return null;if(/^\d+(?:\.\d+)?$/.test(value))return Number(value);const parsed=Date.parse(value);return Number.isFinite(parsed)?parsed:null;};
 const ensure=(config)=>{
  if(controllers.has(config.id))return controllers.get(config.id);
  const layout=multiSessionLayout(config);
  const controller=createOfficeAnimationController({layout,workZone:config.workZone,workSeated:config.workSeated,meetingFacing:config.meetingFacing,helperHandoffs:layout.helperHandoffs,helperTargets:layout.helperTargets,helperPatrols:layout.helperPatrols});
  controller.setConnection(connection);controller.setPresentation(presentation);controllers.set(config.id,controller);configs.set(config.id,config);return controller;
 };
 const normalizeParent=(agent,config)=>({...agent,id:config.id,kind:'session',parentId:null,label:agent.label||config.label,provider:agent.provider||'claude'});
 return {
  setSnapshot(snapshot={}){
   if(destroyed)return;
   const nextRoom=snapshot.roomId??roomId;
   if(nextRoom!==roomId){roomId=nextRoom;time=0;rawById.clear();updatedAt.clear();for(const controller of controllers.values())controller.setRoom(nextRoom);}
   const incoming=(snapshot.agents||[]).filter(a=>a&&a.id&&a.role!=='chair').map(a=>{const identity=configFor(a)?.id||a.id,value=timestamp(a.updatedAt),previous=updatedAt.get(identity);if(value===null)return a;if(previous!==undefined&&value<previous)return rawById.get(identity)||rawById.get(a.id)||a;updatedAt.set(identity,value);return a;});
   const parents=incoming.filter(a=>a.kind==='session'&&!a.parentId).map(a=>[a,configFor(a)]).filter(([,config])=>config);
   const groups=parents.map(([raw,config])=>({raw,config,agents:[]}));
   const byParent=new Map(groups.flatMap(group=>[[group.raw.id,group],[group.raw.sessionId,group],[group.config.id,group]].filter(([id])=>id)));
   for(const child of incoming.filter(a=>a.kind==='subagent'&&a.parentId)){const group=byParent.get(child.parentId);if(group)group.agents.push({...child,parentId:group.config.id});}
   for(const {raw,config,agents} of groups){
    rawById.set(config.id,raw);
    for(const child of agents)rawById.set(child.id,child);
    ensure(config).setSnapshot({roomId,agents:[normalizeParent(raw,config),...agents]});
   }
   for(const [id,controller] of controllers)if(!groups.some(x=>x.config.id===id))controller.setSnapshot({roomId,agents:[]});
  },
  tick(ms=0){if(destroyed||!connection||!presentation.visible||presentation.collapsed||presentation.reducedMotion)return;time+=Math.max(0,Number(ms)||0);for(const controller of controllers.values())controller.tick(ms);},
  getState(){
   const actors=[];
   for(const [id,controller] of controllers){const config=configs.get(id);for(const actor of controller.getState().actors){const raw=rawById.get(actor.id)||{};actors.push({...actor,label:raw.label||config.label,rawLabel:raw.label||config.label,provider:raw.provider||'claude',zone:raw.zone??actor.zone,activity:raw.activity??actor.activity,visualTask:actor.kind==='session'?(raw.activity||'neutral'):actor.visualTask,groupColor:config.color,workZone:config.workZone,workSeated:config.workSeated,meetingMirror:config.meetingFacing==='back-right',meetingAnchor:copy(config.meetingSeat),developmentAnchor:copy(config.workSeated?{x:57,y:41.9}:config.workStand),seatMix:config.workSeated||actor.seat!=='development'?actor.seatMix:0});}}
   return {roomId,time,actors,seats:MULTI_SESSION_PARENTS.map(p=>({parentId:p.id,position:copy(p.meetingSeat),facing:p.meetingFacing,mirror:p.meetingFacing==='back-right'})),workSeats:[{parentId:'p1',position:{x:57,y:41.9},seated:true}],events:[]};
  },
  setConnection(value){connection=Boolean(value);for(const c of controllers.values())c.setConnection(connection);},
  setPresentation(value){presentation={...presentation,...value};for(const c of controllers.values())c.setPresentation(presentation);},
  setRoom(id){if(id!==roomId){roomId=id;time=0;rawById.clear();updatedAt.clear();for(const c of controllers.values())c.setRoom(id);}},
  destroy(){destroyed=true;rawById.clear();for(const c of controllers.values())c.destroy();controllers.clear();configs.clear();}
 };
}

export {MULTI_SESSION_FIXTURE};
