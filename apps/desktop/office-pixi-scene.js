import {createChairCrown, fitChairCrown, crownBounds} from './office-chair-crown.js';
import {ATTENTION, TERMINAL, OFFICE_ANCHORS, WORK_STATIONS, brief, floorPath, spot, stationSpot, selection, distance, floorPoint, meetingLayout, meetingReservations, supportLayout, CHAIR_SEAT} from './office-pixi-model.js';
import {createLoungeState} from './office-lounge-state.js';
import {loungeSeatFor, SOFA_SEATS, loungeForegroundAt} from './office-lounge-layout.js';
import {loungeSpritePose} from './office-lounge-poses.js';
import {roomContains,canStand} from './office-scene-space.js';
import {occludersAt, SERVER_STANDING_POSITION} from './office-scene-occlusion.js';
import {MEETING_SEAT_FRAMES} from './office-seat-frames.js';
import {OFFICE_ACTION_ASSETS, OFFICE_ACTION_GEOMETRY} from './office-action-frames.js';
import {COMPOSITE_DIRECTIONS, OFFICE_COMPOSITE_ASSETS} from './office-composite-frames.js';
import {createOfficeDevelopmentSprite} from './office-development-sprites.js';
import {canonicalActor, canonicalAtlasUrls, canonicalSeatSpec, canonicalDeparture, canonicalArrival, turnFacing, isCanonicalClaude, isCanonicalMeetingSeat} from './office-production-animation.js';
import {createOfficePilotObjectLayers} from './office-pilot-object-layers.js';
import {OFFICE_PILOT_OBJECT_ASSETS} from './office-pilot-object-assets.js';
import {createProductionHelpers} from './office-production-helpers.js';
import {facingForMovement} from './office-pilot-facing.js';

const poseFor = a => a.state === 'completed' ? 7 : ({reading:3,research:3,coding:4,terminal:5,responding:6,synthesis:6,delegating:6}[a.activity] ?? 0);
const provider = a => a.provider === 'claude' ? 'claude' : 'codex';
const add = (p,c) => p.addChild?.(c);
const gone = (x,o) => x?.destroy?.(o);
const actionFor = a => a.state === 'running' ? ({reading:'reading',research:'reading',coding:'coding',terminal:'terminal',responding:'thinking',synthesis:'thinking',delegating:'thinking'}[a.activity] || 'working') : 'idle';
const phaseFor = id => [...String(id)].reduce((n,c) => ((n*31)+c.charCodeAt(0))>>>0,7)%500/100;
const CHAIRPERSON_SCALE=1.18;
const EMPTY_MEETING_CHAIR_SCALE=1.05;
const LOUNGE_SETTLE_MS=440;
const isChairperson=agent=>agent.kind==='session'&&!agent.parentId&&agent.role==='chair';
const isFrozen=r=>!r.leavingRoom && ['unknown','failed'].includes(r.agent.state);
const spriteSize=(agent,w,support)=>{const size=support?.meetingOverflow?Math.max(16,Math.min(38,w*.032)):agent.kind==='subagent'?Math.max(16,Math.min(40,w*.035)):Math.max(28,Math.min(72,w*.06));return size*(isChairperson(agent)?CHAIRPERSON_SCALE:1)};
const directions = COMPOSITE_DIRECTIONS;
// Both desk monitors sit to the right of the seated worker. Column 1 has the chair back on the left.
const workChairColumns = Object.freeze({library: 0, development: 1, server: 1});
const legacyDirections = ['front','back','left','right'];
const legacyFacing = facing => ({'front-left':'left','back-left':'left','front-right':'right','back-right':'right'})[facing]||facing;

export function createOfficePixiScene({document,host,onSelect,onStatus,now=Date.now,loadPixi=()=>import('/vendor/pixi.mjs')}={}) {
 if (!document || !host) throw Error('createOfficePixiScene requires document and host');
 let snapshot={agents:[]}, online=true, destroyed=false, visible=!document.hidden;
 let presentation={collapsed:false,visible:true,reducedMotion:false};
 let P,app,actors,bg,fg,mask,tableFg,tableMask,doorFg,doorMask,seatAtlas,emptyChair,workAtlas,objectMasks;
 let started=false,frame=0,revision=0,appInitialized=false,appDisposed=false,snapshotBeforeReady=false,resizeFrame=0;
 const textures=new Map(),actionAtlases=new Map(),compositeAtlases=new Map(),views=new Map(),records=new Map(),trips=new Map(),retired=new Map(),pilotAtlases=new Map();
 const decorations=[],stationFronts=[],emptyWorkChairs=[],helpers=createProductionHelpers(),observedTimes=new Map(),observedAgents=new Map(),meetingSlots=new Map();
 const lounge = createLoungeState();
 let loungeSlots = new Map(), loungeTimer = null, loungeDeadline = null;
 let occupiedLayout = new Map(), reservedChairs = [];
 const cancelLoungeTimer = () => {
  if (loungeTimer !== null) document.defaultView.clearTimeout(loungeTimer);
  loungeTimer = null;
  loungeDeadline = null;
 };
 const updateLounge = () => {
  if (!online || destroyed) return;
  const time = now();
  const unavailable = new Set();
  for (const agent of snapshot.agents || []) {
   if (agent.state!=='unknown' && agent.state!=='failed') continue;
   const record=records.get(agent.id);
   const i=SOFA_SEATS.indexOf(record?.displaySeat);
   if (i>=0) unavailable.add(i);
  }
  const {seats, nextDeadline} = lounge.update(snapshot, time, unavailable);
  loungeSlots = seats;
  if (nextDeadline === loungeDeadline) return;
  cancelLoungeTimer();
  if (nextDeadline === null) return;
  loungeDeadline = nextDeadline;
  loungeTimer = document.defaultView.setTimeout(() => {
   loungeTimer = null;
   loungeDeadline = null;
   if (destroyed || !online) return;
   updateLounge();
   revision++;
   if (started) void paint(revision);
  }, Math.max(1, nextDeadline - time));
 };
 const resetLounge = () => {
  cancelLoungeTimer();
  lounge.clear();
  loungeSlots = new Map();
 };
 const board=host;
 board.classList.add('office-artboard');board.dataset.renderer='pixi';board.dataset.ready='false';
 const overlay=document.createElement('div');overlay.className='office-sprite-layer';board.replaceChildren(overlay);
 const disposeApp=()=>{if(!appInitialized||appDisposed||!app)return;appDisposed=true;app.destroy?.(true,{children:true,texture:false,textureSource:false})};
 const moving=()=>!destroyed&&online&&visible&&presentation.visible!==false&&!presentation.collapsed&&!presentation.reducedMotion;
 const status=e=>{if(!destroyed)onStatus?.({visibleCount:records.size,workingCount:[...records.values()].filter(r=>r.agent.state==='running'&&!trips.get(r.agent.id)?.removeAfter).length,ready:started,error:e?.message})};
 const logical=()=>({w:app?.screen?.width||board.clientWidth||800,h:app?.screen?.height||Math.round((board.clientWidth||800)/2.6)});
 const doorSpot=()=>({x:OFFICE_ANCHORS.door[0],y:OFFICE_ANCHORS.door[1],zone:'door'});
 const foot=r=>({x:+r.node.dataset.currentFootx,y:+r.node.dataset.currentFooty,zone:r.node.dataset.zone||'floor'});
 const visualFoot=r=>r.visualAnchor||foot(r);
 const loungeAt = r => {
  const trip=trips.get(r.agent.id);
  if(trip) return trip.phase==='loungeSitting'||trip.phase==='loungeRising' ? trip.loungeSeat : null;
  const seat=r.displaySeat;
  return seat?.zone==='lounge' && distance(foot(r),seat)<.01 ? seat : null;
 };
 const place=r=>{
  if(!r.container)return;
  const {w,h}=logical(),p=visualFoot(r);
  r.container.x=p.x*w/100;r.container.y=p.y*h/100;r.container.zIndex=Math.round(p.y*10);
  const size=spriteSize(r.agent,w,r.support);
  r.container.scale?.set?.(size/r.size);
  r.node.style.width=`${size+12}px`;r.node.style.height=`${size}px`;
  r.node.style.left=`${p.x}%`;r.node.style.top=`${p.y}%`;r.node.style.zIndex=String(10+Math.round(p.y*10));
  r.node.dataset.visualX=String(r.container.x.toFixed(2));r.node.dataset.visualY=String(r.container.y.toFixed(2));
  r.node.dataset.pose=String(r.pose);r.node.dataset.idleOffset='0';
  let holes=occludersAt(p);
  const atLounge=loungeAt(r);
  if(atLounge && !atLounge.floor) holes=holes.filter(object=>object.id!=='sofa');
  const fronts=loungeForegroundAt(p, atLounge && !atLounge.floor);
  if(fronts.length) holes=holes.concat(fronts);
  maskRenderable(r.container,p,holes);
  r.node.dataset.occluders=holes.map(o=>o.id).join(',');
 };
 const setFoot=(r,p)=>{r.node.dataset.x=String(p.x);r.node.dataset.y=String(p.y);r.node.dataset.currentFootx=String(p.x);r.node.dataset.currentFooty=String(p.y);r.node.dataset.zone=p.zone||'floor';place(r)};
 const detachMask=renderable=>{if(!renderable)return;renderable.mask=null;gone(renderable._occlusionMask);renderable._occlusionMask=null;renderable._occlusionKey=null;renderable._objectMaskKey=null;renderable._objectMask=null};
 const clearGhost=r=>{if(r.ghost){detachMask(r.ghost);gone(r.ghost,{children:true})}r.ghost=null;r.ghostSeat=null};
 const ghostAt=(r,point,targetSeat=null)=>{clearGhost(r);if(!r.body||!point)return;const g=new P.Container(),sprite=new P.Sprite(r.body.texture),{w,h}=logical();if(targetSeat){const station=targetSeat.station,assetKey=station?'work-chair-composite':`${provider(r.agent)}-chair-composite`,asset=OFFICE_COMPOSITE_ASSETS[assetKey],column=station?workChairColumns[station]:Math.max(0,directions.indexOf(targetSeat.facing||'front')),row=station?(provider(r.agent)==='claude'?1:3):0,texture=compositeTexture(assetKey,station?r.texture.work:r.texture.seated,column,row),geometry=asset.geometry[row*asset.columns+column],artFoot=geometry.foot; sprite.texture=texture;sprite.anchor?.set?.((artFoot[0]-texture.frame.x)/texture.frame.width,(artFoot[1]-texture.frame.y)/texture.frame.height);const scale=r.size*(station?1.75:1.6)/(asset.size[1]/asset.rows);sprite.scale?.set?.(scale,scale)}else{sprite.anchor?.set?.(r.body.anchor?.x??.5,r.body.anchor?.y??.95);sprite.scale?.set?.(r.body.scale?.x??1,r.body.scale?.y??1)}g.x=point.x*w/100;g.y=point.y*h/100;g.scale?.set?.(r.container.scale?.x??1,r.container.scale?.y??1);g.zIndex=Math.round(point.y*10);g.label=`office-seat-ghost:${r.agent.id}`;add(g,sprite);add(actors,g);maskRenderable(g,point);r.ghost=g;r.ghostSeat={x:point.x,y:point.y}};
 const maskRenderable=(renderable,point,holes=occludersAt(point))=>{if(!renderable?.setMask||!P)return;const {w,h}=logical(),key=`${w}x${h}:${holes.map(o=>o.id).join(',')}`;if(renderable._occlusionKey===key)return;detachMask(renderable);renderable._occlusionKey=key;if(!holes.length)return;if(objectMasks?.has(holes.map(o=>o.id))){void objectMasks.retain(renderable,holes.map(o=>o.id)).catch(error=>status(error));return}const g=new P.Graphics();for(const o of holes)g.poly(o.visual.flatMap(p=>[p.x*w/100,p.y*h/100])).fill({color:0xffffff,alpha:1});renderable._occlusionMask=g;add(actors,g);renderable.setMask({mask:g,inverse:true})};
 const loadWorkArt=async key=>{
  if(key==='codex')return actionAtlas('codex-sprites');
  await Promise.all(canonicalAtlasUrls().map(async url=>{pilotAtlases.set(url,await P.Assets.load(url))}));
 };
 const tex=async a=>{
  const key=provider(a);
  if(!textures.has(key)){const loading=Promise.all([actionAtlas(`${key}-travel`),compositeAtlas(`${key}-chair-composite`),compositeAtlas('work-chair-composite'),loadWorkArt(key)]).then(([travel,seated,work,standingWork])=>({travel,seated,work,standingWork})).catch(error=>{if(textures.get(key)===loading)textures.delete(key);throw error});textures.set(key,loading)}
  return textures.get(key);
 };
 const compositeAtlas=async key=>{
  const asset=OFFICE_COMPOSITE_ASSETS[key];if(!asset)throw Error(`unknown office composite atlas: ${key}`);
  const cached=compositeAtlases.get(key);if(cached?.frame)return cached;
  if(!cached){const loading=P.Assets.load(asset.url).then(value=>{if(!destroyed&&compositeAtlases.get(key)===loading)compositeAtlases.set(key,value);return value}).catch(error=>{if(compositeAtlases.get(key)===loading)compositeAtlases.delete(key);throw error});compositeAtlases.set(key,loading)}
  return compositeAtlases.get(key);
 };
 const actionAtlas=async key=>{
  const asset=OFFICE_ACTION_ASSETS[key];if(!asset)throw Error(`unknown office action atlas: ${key}`);
  const cached=actionAtlases.get(key);if(cached?.frame)return cached;
  if(!cached){const loading=P.Assets.load(asset.url).then(value=>{if(!destroyed&&actionAtlases.get(key)===loading)actionAtlases.set(key,value);return value}).catch(error=>{if(actionAtlases.get(key)===loading)actionAtlases.delete(key);throw error});actionAtlases.set(key,loading)}
  return actionAtlases.get(key);
 };
 const actionTexture=(key,base,col,row)=>{
  const asset=OFFICE_ACTION_ASSETS[key],index=row*asset.columns+col,id=`action:${key}:${index}`;
  if(!views.has(id)){const specified=OFFICE_ACTION_GEOMETRY[key]?.[index]?.frame||asset.frames?.[index],fw=base.frame.width/asset.columns,fh=base.frame.height/asset.rows,[x,y,w,h]=specified||[col*fw,row*fh,fw,fh];views.set(id,new P.Texture({source:base.source,frame:new P.Rectangle(x,y,w,h)}))}
  return views.get(id);
 };
 const compositeTexture=(key,base,col,row)=>{
  const asset=OFFICE_COMPOSITE_ASSETS[key],index=row*asset.columns+col,id=`composite:${key}:${index}`;
  if(!views.has(id)){const cellWidth=base.frame.width/asset.columns,cellHeight=base.frame.height/asset.rows,[x,y,w,h]=asset.frames?.[index]||[col*cellWidth,row*cellHeight,cellWidth,cellHeight];views.set(id,new P.Texture({source:base.source,frame:new P.Rectangle(x,y,w,h)}))}
  return views.get(id);
 };
 const crop=(key,base,p)=>{
  const id=`${key}:${p}`;
  if(!views.has(id))views.set(id,new P.Texture({source:base.source,frame:new P.Rectangle((p%4)*443.5,p>=4?443.5:0,443.5,443.5)}));
  return views.get(id);
 };
 const seatTexture=(row,facing)=>{
  const col=Math.max(0,legacyDirections.indexOf(legacyFacing(facing))),index=row*4+col,key=`meeting:${index}`;
  if(!views.has(key)){const [x,y,w,h]=MEETING_SEAT_FRAMES[index];views.set(key,new P.Texture({source:seatAtlas.source,frame:new P.Rectangle(x,y,w,h)}))}
  return views.get(key);
 };
 const graphic=draw=>{const g=new P.Graphics();draw(g);return g};
 const parts=r=>{
  if(r.container)return;
  const {w}=logical(),s=spriteSize(r.agent,w,r.support);
  r.size=s;r.container=new P.Container();r.container.label='office-agent:'+r.agent.id;r.container.sortableChildren=true;
  r.chairSprite=new P.Sprite(seatTexture(4,'front'));r.chairSprite.label=`office-chair:${r.agent.id}`;r.chairSprite.visible=false;r.chairSprite.zIndex=0;
  r.chairFront=new P.Sprite(seatTexture(4,'back'));r.chairFront.label=`office-chair-front:${r.agent.id}`;r.chairFront.visible=false;r.chairFront.zIndex=2;
  r.body=new P.Sprite(actionTexture(`${provider(r.agent)}-travel`,r.texture.travel,0,0));r.body.label='office-body:'+r.agent.id;r.body.anchor?.set?.(.5,.85);r.body.width=s;r.body.height=s;r.body.zIndex=1;
  if(isCanonicalClaude(r.agent)){r.pilot=createOfficeDevelopmentSprite(P,{id:r.agent.id,atlases:Object.fromEntries(pilotAtlases)});r.pilot.root.zIndex=1;add(r.container,r.pilot.root)}
  r.eyes=graphic(g=>{g.rect(-s*.045,-s*.4,s*.075,s*.08).fill({color:0xf49b6a});g.rect(s*.095,-s*.41,s*.075,s*.08).fill({color:0xf49b6a});g.rect(-s*.04,-s*.355,s*.065,s*.015).fill({color:0x302523});g.rect(s*.10,-s*.365,s*.065,s*.015).fill({color:0x302523})});
  r.eyes.visible=false;r.prop=graphic(()=>{});r.prop.visible=false;
  r.crown=createChairCrown(P);r.crown.visible=false;r.crown.zIndex=4;
  add(r.container,r.chairSprite);add(r.container,r.body);add(r.container,r.eyes);add(r.container,r.prop);add(r.container,r.crown);add(r.container,r.chairFront);add(actors,r.container);
 };
 const remove=id=>{const r=records.get(id);if(!r)return;trips.delete(id);clearGhost(r);r.pilot?.destroy?.();detachMask(r.container);gone(r.container,{children:true});retired.set(id,r.agent.updatedAt||'');r.node.remove();records.delete(id);status()};
 const create=(agent,target,atTarget=false)=>{
  const node=document.createElement('button');node.type='button';node.className='office-agent';node.dataset.agentId=node.dataset.id=agent.id;
  node.onclick=()=>{if(!node.disabled)onSelect?.(selection(node._agent))};
  const label=document.createElement('span'),detail=document.createElement('small');label.className='office-agent-label';detail.className='office-agent-detail';node.append(label,detail);overlay.append(node);
  const r={agent,node,label,detail,phase:phaseFor(agent.id),pose:poseFor(agent),texture:null,seated:false,seat:null,station:null,displaySeat:null,displayStation:null,walkDistance:0};records.set(agent.id,r);
  setFoot(r,atTarget?target:doorSpot());return r;
 };
 const stableReservations=agents=>{const suggested=meetingReservations(agents),active=new Set(suggested.keys());for(const id of meetingSlots.keys())if(!active.has(id))meetingSlots.delete(id);const pool=[...suggested.values()];for(const[id]of suggested)if(!meetingSlots.has(id)){const point=pool.find(p=>![...meetingSlots.values()].some(q=>distance(p,q)<.01));if(point)meetingSlots.set(id,point)}return new Map([...meetingSlots].filter(([id])=>active.has(id)))};
 const stageStart=(r,t,stage)=>{t.stage=stage;t.elapsed=0;t.phase=stage.name;stage.currentFacing=stage.fromFacing||stage.facing||r.lastFacing||'front';};
 // Blend the last rendered walking pose into the seated pose at the cushion edge.
 const rememberStandingPose = r => {
  const pilot=r.pilot?.root.visible ? r.pilot.root : null;
  const source=pilot?.children[0] || r.body;
  if(!source?.texture)return;
  if(!r.loungeStand){
   r.loungeStand=new P.Sprite(source.texture);
   r.loungeStand.zIndex=1;
   add(r.container,r.loungeStand);
  }
  const sprite=r.loungeStand, sx=pilot?.scale.x??1, sy=pilot?.scale.y??1;
  sprite.texture=source.texture;
  sprite.anchor.set(source.anchor.x,source.anchor.y);
  sprite.scale.set(source.scale.x*sx,source.scale.y*sy);
  sprite.x=(pilot?.x||0)+(source.x||0)*sx;
  sprite.y=(pilot?.y||0)+(source.y||0)*sy;
  sprite.visible=false;
 };
 const beginArrival=(r,t)=>{if(t.toSeat?.zone==='lounge'){rememberStandingPose(r);t.loungeSeat=t.toSeat;t.phase='loungeSitting';t.elapsed=0;return}const stages=t.targetSpec?canonicalArrival(t.targetSpec,r.lastFacing||'front'):[];if(stages.length){t.stages=stages;stageStart(r,t,t.stages.shift());return}if(t.toSeat){ghostAt(r,t.target,t.toSeat);r.ghost.alpha=0;r.body.visible=true;t.phase='docking';t.elapsed=0;return}completeTrip(r,t);};
 const completeTrip=(r,t)=>{trips.delete(r.agent.id);clearGhost(r);setFoot(r,t.target);r.displaySeat=t.toSeat&&!t.toSeat.station?t.toSeat:null;r.displayStation=t.toSeat?.station?t.toSeat:null;if(t.removeAfter){remove(r.agent.id);return}if(helpers.get(r.agent.id))helpers.arrived(r.agent.id);if(r.pendingTrip){const p=r.pendingTrip;r.pendingTrip=null;r.seated=!!t.toSeat;travel(r.agent.id,p.target,p.removeAfter,t.toSeat,p.toSeat,p.mode)}};
 const travel=(id,target,removeAfter=false,fromSeat=null,toSeat=null,mode='walking')=>{
  const r=records.get(id);if(!r||!target)return false;const active=trips.get(id),from=foot(r);
  if(active&&distance(active.target,target)<.01){
   r.pendingTrip=null;
   if(removeAfter){active.removeAfter=true;active.mode=mode}
   return true;
  }
  if(active?.phase==='loungeSitting'||active?.phase==='loungeRising'||active?.stage&&(!canStand(from)||active.stage.phase==='standing'||active.stage.phase==='sitting')){r.pendingTrip={target,removeAfter,toSeat,mode};return true}
  const leavingSeat=!!fromSeat&&r.seated&&distance(from,fromSeat)<.01;
  const sourceSpec=leavingSeat&&fromSeat.zone!=='lounge'&&isCanonicalClaude(r.agent)?canonicalSeatSpec(fromSeat):null,targetSpec=toSeat?.zone!=='lounge'&&isCanonicalClaude(r.agent)?canonicalSeatSpec(toSeat):null;
  const exit=sourceSpec?.stand||(leavingSeat?fromSeat.approach:canStand(from)?from:active?.exitApproach),enter=targetSpec?.stand||toSeat?.approach||(canStand(target)?target:null);
  if(!roomContains(target,0)||(!toSeat&&!canStand(target))||!exit||!enter||!canStand(exit)||!canStand(enter)){r.node.dataset.routeBlocked='true';return false}
  const route=floorPath(exit,enter);if(!route.length&&distance(exit,enter)>.01){r.node.dataset.routeBlocked='true';return false}
  r.node.dataset.routeBlocked='false';r.seated=false;clearGhost(r);r.visualAnchor=null;const t={from:exit,target,points:route,index:0,progress:0,removeAfter,exitApproach:exit,enterApproach:enter,mode,phase:'walking',elapsed:0,toSeat,sourceSpec,targetSpec,stage:null,stages:[]};
  if(leavingSeat&&fromSeat.zone==='lounge'){t.loungeSeat=fromSeat;t.phase='loungeRising'}else if(sourceSpec){t.stages=canonicalDeparture(sourceSpec);stageStart(r,t,t.stages.shift())}else if(leavingSeat){ghostAt(r,fromSeat);r.body.visible=false;t.phase='undocking'}else r.body&&(r.body.visible=true);
  trips.set(id,t);return true;
 };
 const setAction=r=>{
  const at=foot(r);
  const seat=r.displaySeat||r.displayStation;r.seated=!!seat&&!trips.has(r.agent.id)&&at.x===seat.x&&at.y===seat.y;
  r.node.dataset.seated=String(r.seated);r.node.dataset.chair=String(r.agent.role==='chair');
  r.node.dataset.facing=r.seated?(seat.facing||'front'):(r.support?.facing||'');
  r.node.dataset.support=String(!!r.support);r.node.dataset.meetingOverflow=String(!!r.support?.meetingOverflow);
  r.node.dataset.station=r.seated&&r.displayStation?r.displayStation.station:!trips.has(r.agent.id)&&r.station?.seat===false?r.station.station:'';
  r.node.dataset.secondary=String(!!r.station?.secondary);
  r.node.dataset.seatX=seat?String(seat.x):'';r.node.dataset.seatY=seat?String(seat.y):'';
  const trip = trips.get(r.agent.id);
  const resting = r.seated && seat?.zone==='lounge';
  const activity=brief(r.agent);
  let motion='';
  if(r.node.dataset.routeBlocked==='true') motion='이동 경로 확인 필요';
  else if(!['unknown','failed'].includes(r.agent.state)){
   if(resting) motion=seat.floor?'바닥에 앉아 쉬는 중':'소파에서 쉬는 중';
   else if(trip?.target.zone==='lounge') motion=trip.target.floor?'휴게 공간으로 이동 중':'소파로 이동 중';
   else if(trip?.mode==='entering') motion='입장 중';
   else if(trip?.mode==='exiting') motion='퇴장 중';
  }
  if(r.detail.textContent!==activity) r.detail.textContent=activity;
  const title=(r.displayLabel||r.agent.label||'이름 없는 세션')+' · '+activity+(motion?' · '+motion:'');
  if(r.node.title!==title || r.node.getAttribute('aria-label')!==title){
   r.node.title=title;
   r.node.setAttribute('aria-label',title);
  }
  let action=actionFor(r.agent);
  if(trip) action=trip.mode||'walking';
  else if(resting) action='resting';
  else if(r.seated && r.agent.state==='running' && ['responding','synthesis','delegating'].includes(r.agent.activity)) action='talking';
  if(isFrozen(r)&&r.visualAction) action=r.visualAction;
  else r.visualAction=action;
  r.node.dataset.action=action;
  r.node.dataset.transition=trip?.phase||'';
  r.node.dataset.resting=String(!!resting);
  r.node.dataset.restPlace=resting?(seat.floor?'floor':'sofa'):'';
  r.node.disabled=!!trip?.removeAfter;
  r.node.dataset.crown=String(!!r.crown?.visible);
  if(r.container){
   const doorAlpha=['entering','exiting'].includes(trip?.mode)?Math.min(1,distance(at,doorSpot())/7):1;
   let alpha=doorAlpha;
   if(trip?.phase==='undocking'||trip?.phase==='docking'){
    const progress=Math.min(1,trip.elapsed/220);
    alpha*=trip.phase==='undocking'?progress:1-progress;
   }
   r.container.alpha=alpha;
   r.node.style.opacity=String(alpha);
   r.node.dataset.visibleAlpha=alpha.toFixed(3);
   r.node.dataset.doorOcclusion=(1-doorAlpha).toFixed(3);
  }
  place(r);r.node.dataset.spriteVisible=String(r.body?.visible!==false);
 };
 const animateComposite=(r,atMeeting,atStation)=>{
  const a=r.node.dataset.action,p=r.phase,assetKey=atMeeting?`${provider(r.agent)}-chair-composite`:'work-chair-composite';
  const asset=OFFICE_COMPOSITE_ASSETS[assetKey],column=atMeeting?Math.max(0,directions.indexOf(r.node.dataset.facing||'front')):workChairColumns[r.displayStation.station];
  const row=atMeeting?(a==='talking'?(Math.floor(p/.6)%2?2:0):(p%3.2)<.16?1:0):(provider(r.agent)==='claude'?(Math.floor(p*2)%2?2:1):(Math.floor(p*2)%2?4:3));
  r.chairSprite.visible=false;r.chairFront.visible=false;
  r.body.texture=compositeTexture(assetKey,atMeeting?r.texture.seated:r.texture.work,column,row);
  r.body.rotation=0;r.body.x=0;r.body.y=0;
  const frameRect=r.body.texture.frame,geometry=asset.geometry?.[row*asset.columns+column],head=geometry?.head||[frameRect.x,frameRect.y,frameRect.width,frameRect.height*.45];
  const artFoot=geometry?.foot||[frameRect.x+frameRect.width/2,frameRect.y+frameRect.height];
  r.body.anchor?.set?.((artFoot[0]-frameRect.x)/frameRect.width,(artFoot[1]-frameRect.y)/frameRect.height);
  const pixelScale=r.size*(assetKey==='work-chair-composite'?1.75:1.6)/(asset.size[1]/asset.rows);r.body.scale.set?.(pixelScale,pixelScale);
  const scaleY=Math.abs(r.body.scale.y),scaleX=Math.abs(r.body.scale.x),containerScaleX=Math.abs(r.container.scale?.x??1),containerScaleY=Math.abs(r.container.scale?.y??1);
  const headTop=(head[1]-artFoot[1])*scaleY;
  r.node.dataset.headLeft=String(r.container.x+(head[0]-artFoot[0])*scaleX*containerScaleX);
  r.node.dataset.headTop=String(r.container.y+headTop*containerScaleY);
  r.node.dataset.headWidth=String(head[2]*scaleX*containerScaleX);
  r.node.dataset.headHeight=String(head[3]*scaleY*containerScaleY);
  r.crown.visible=!!(isChairperson(r.agent)&&atMeeting);
  r.node.dataset.crown=String(r.crown.visible);
  if(r.crown.visible){
   fitChairCrown(r.crown,r.body,provider(r.agent),row);
   const bounds=crownBounds(r.crown);
   Object.assign(r.node.dataset,{
    crownLeft:String(r.container.x+bounds.left*containerScaleX),
    crownTop:String(r.container.y+bounds.top*containerScaleY),
    crownWidth:String(bounds.width*containerScaleX),
    crownHeight:String(bounds.height*containerScaleY),
    crownBaseGap:String((r.crown.y-headTop)*containerScaleY)
   });
  }
  r.pose=row*asset.columns+column;r.node.dataset.pose=String(r.pose);r.node.dataset.spriteAsset=assetKey;r.node.dataset.idleOffset='0';r.node.dataset.visualX=String(r.container.x.toFixed(2));r.node.dataset.visualY=String(r.container.y.toFixed(2));r.node.dataset.frameX=String(frameRect.x);r.node.dataset.frameY=String(frameRect.y);r.node.dataset.frameWidth=String(frameRect.width);r.node.dataset.frameHeight=String(frameRect.height);r.node.dataset.bodyScaleX=String((scaleX*containerScaleX).toFixed(6));r.node.dataset.bodyScaleY=String((scaleY*containerScaleY).toFixed(6));r.node.dataset.registeredHeadWidth=String((head[2]*scaleX*containerScaleX).toFixed(3));r.node.dataset.registeredHeadHeight=String((head[3]*scaleY*containerScaleY).toFixed(3));r.node.dataset.registeredHeadY=String((headTop*containerScaleY).toFixed(3));r.node.dataset.actualHeadX=String((head[0]*scaleX*containerScaleX).toFixed(3));r.node.dataset.actualHeadY=String((head[1]*scaleY*containerScaleY).toFixed(3));r.node.dataset.actualHeadWidth=String((head[2]*scaleX*containerScaleX).toFixed(3));r.node.dataset.actualHeadHeight=String((head[3]*scaleY*containerScaleY).toFixed(3));r.node.dataset.seatBaseline='0';r.node.dataset.renderDepth=String(r.container.zIndex);r.node.dataset.blink=String(atMeeting&&a==='idle'&&row===1);
 };
 const animateLounge = (r,seat,trip) => {
  const key=provider(r.agent);
  if(r.loungePose?.seat!==seat || r.loungePose?.provider!==key){
   r.loungePose={seat,provider:key,asset:loungeSpritePose(seat,key)};
  }
  const asset=r.loungePose.asset;
  const column=asset.index%4, row=Math.floor(asset.index/4);
  r.visualAnchor=null;
  r.canonicalOwner=null;
  if(r.pilot)r.pilot.root.visible=false;
  r.chairSprite.visible=r.chairFront.visible=r.prop.visible=r.eyes.visible=r.crown.visible=false;
  const body=r.body;
  body.visible=true;
  body.alpha=1;
  if(trip && r.loungeStand){
   const progress=Math.min(1,trip.elapsed/LOUNGE_SETTLE_MS);
   const seated=trip.phase==='loungeSitting'?progress:1-progress;
   const blend=Math.max(0,Math.min(1,(seated-.20)/.52));
   body.alpha=blend;
   r.loungeStand.visible=blend<1;
   r.loungeStand.alpha=1-blend;
  }
  body.texture=seat.floor?r.texture.floorRest:actionTexture(asset.asset,r.texture.lounge,column,row);
  body.anchor.set(asset.anchor.x,asset.anchor.y);
  const scale=asset.scale*logical().w/asset.referenceWidth/Math.abs(r.container.scale.x||1);
  body.scale.set(asset.mirror?-scale:scale,scale);
  body.x=0;
  body.y=0;
  const settle=(!trip && moving())?Math.max(0,Math.sin(r.phase*1.1)-.70):0;
  body.rotation=(asset.mirror?-1:1)*settle*.035;
  r.pose=asset.index;
  place(r);
  const frame=body.texture.frame;
  Object.assign(r.node.dataset,{animationEngine:'lounge',canonical:'false',facing:seat.facing,
   animationPhase:trip?.phase||'resting',anchorMode:'lounge',chairSeat:'',transitionClip:'',
   visualTask:'resting',helperStage:'',spriteAsset:asset.asset,sourceUrl:asset.url,
   frameIndex:String(asset.index),frameX:String(frame.x),frameY:String(frame.y),frameWidth:String(frame.width),
   frameHeight:String(frame.height),bitmapFacing:seat.facing,mirror:String(asset.mirror),crown:'false',spriteVisible:'true'});
 };
 const animate=r=>{
  if(!r.body)return;
  if(r.loungeStand)r.loungeStand.visible=false;
  r.body.alpha=1;
  const a=r.node.dataset.action,p=r.phase,s=r.size,isClaude=provider(r.agent)==='claude';
  const inTransit=['walking','entering','exiting'].includes(a),atStation=r.seated&&r.displayStation,atMeeting=r.seated&&r.displaySeat,standingStation=!!r.station&&r.station.seat===false;
  const trip=trips.get(r.agent.id),canonicalMeeting=atMeeting&&isCanonicalMeetingSeat(r.displaySeat),canonicalDevelopment=atStation&&!!canonicalSeatSpec(r.displayStation);
  const loungeSeat=loungeAt(r);
  if(loungeSeat && (loungeSeat.floor?r.texture.floorRest:r.texture.lounge)){animateLounge(r,loungeSeat,trip);return}
  const canonicalTravel=trip?.phase==='walking'||!!trip?.stage;
  const helper=helpers.get(r.agent.id);r.helperTask=helper?.task||null;r.helperStage=helper?.stage||'';r.helperEntryProp=helper?.entryProp||null;
  if(isClaude&&r.pilot&&r.agent.role!=='chair'&&(canonicalTravel||canonicalMeeting||canonicalDevelopment||standingStation||r.agent.kind==='subagent'&&!trip)){
   const actor=canonicalActor(r,trip,r.phase*1000);r.pilot.update(actor,r.phase*1000);const pick=r.pilot.root._pick,sprite=r.pilot.root.children[0],bounds=r.pilot.root._bodyBounds||{},tf=sprite.texture.frame;
   const spec=trip?.stage?.spec||canonicalSeatSpec(r.seated?(r.displaySeat||r.displayStation):null);r.visualAnchor=pick.anchorMode==='meeting'||pick.anchorMode==='development'?spec?.anchor:null;
   r.pilot.root.visible=true;r.body.visible=false;r.chairSprite.visible=false;r.chairFront.visible=false;r.eyes.visible=false;r.prop.visible=false;r.crown.visible=false;
   const localScale=(logical().w/1175)*(r.agent.kind==='subagent'?.6:1)/Math.abs(r.container.scale?.x||1);r.pilot.root.scale?.set?.(localScale,localScale);place(r);
   const rootScale=Math.abs(r.container.scale?.x??1)*localScale,sy=Math.abs(sprite.scale?.y??1)*rootScale,sx=(sprite.scale?.x??1)*rootScale,fx=tf.x+(sprite.anchor?.x??.5)*tf.width,fy=tf.y+(sprite.anchor?.y??1)*tf.height;
   const left=(bounds.x-fx)*sx,right=(bounds.x+(bounds.width||0)-fx)*sx,top=(bounds.y-fy)*sy,headWidth=Math.abs(right-left),headHeight=(bounds.height||0)*sy;
   r.canonicalOwner=pick.chairSeat?{seat:pick.chairSeat,anchor:r.visualAnchor}:null;
   Object.assign(r.node.dataset,{animationEngine:'canonical',canonical:'true',facing:actor.facing,bitmapFacing:r.pilot.root._bitmapFacing||'',mirror:String(!!pick.mirror),animationPhase:actor.phase,anchorMode:pick.anchorMode||'floor',chairSeat:pick.chairSeat||'',transitionClip:pick.clip||'',sourceUrl:r.pilot.root._sourceURL||'',frameIndex:String(pick.actualIndex??0),visualTask:actor.visualTask||'',helperStage:actor.helperStage||'',pose:String(pick.actualIndex??0),spriteAsset:'canonical:'+(pick.clip||pick.asset||'sprites'),spriteVisible:'true',crown:'false',headLeft:String(r.container.x+Math.min(left,right)),headTop:String(r.container.y+top),headWidth:String(headWidth),headHeight:String(headHeight),actualHeadWidth:String(headWidth),actualHeadHeight:String(headHeight),registeredHeadWidth:String(headWidth),registeredHeadHeight:String(headHeight),registeredHeadY:String(top),bodyScaleX:String(Math.abs(sx)),bodyScaleY:String(sy),frameX:String(tf.x),frameY:String(tf.y),frameWidth:String(tf.width),frameHeight:String(tf.height),seatBaseline:'0',renderDepth:String(r.container.zIndex),idleOffset:'0'});return;
  }
  r.visualAnchor=null;r.canonicalOwner=null;if(r.pilot)r.pilot.root.visible=false;place(r);
  r.node.dataset.animationEngine='legacy';r.node.dataset.canonical='false';r.node.dataset.animationPhase=trip?.phase||'legacy';r.node.dataset.anchorMode='floor';r.node.dataset.sourceUrl='';r.node.dataset.frameIndex=String(r.pose||0);r.node.dataset.visualTask=r.agent.activity||'';r.node.dataset.helperStage='';
  const direction=Math.max(0,directions.indexOf(r.node.dataset.facing||'front'));
  if(atStation||atMeeting){animateComposite(r,atMeeting,atStation);return}
  let bodyY=0,key,col,row;
  r.chairSprite.visible=!!(atMeeting||atStation&&r.station.secondary);
  r.chairSprite.texture=seatTexture(4,r.node.dataset.facing||'front');
  r.chairSprite.anchor?.set?.(.5,1);r.chairSprite.height=s*.8;r.chairSprite.width=r.chairSprite.height*(r.chairSprite.texture.frame.width/r.chairSprite.texture.frame.height);
  r.chairFront.visible=!!atMeeting&&r.node.dataset.facing==='back';
  if(r.chairFront.visible){const id='meeting-chair-front:back',base=r.chairSprite.texture,rect=base.frame;if(!views.has(id))views.set(id,new P.Texture({source:base.source,frame:new P.Rectangle(rect.x,rect.y+rect.height*.55,rect.width,rect.height*.45)}));r.chairFront.texture=views.get(id);r.chairFront.anchor?.set?.(.5,1);r.chairFront.height=r.chairSprite.height*.45;r.chairFront.width=r.chairSprite.width;}

  if(atStation){
   key='work-torsos';row={library:0,development:1,server:2}[r.station.station]??0;col=(isClaude?0:2)+(Math.floor(p*2.5)%2);
   r.body.texture=actionTexture(key,r.texture.work,col,row);bodyY=-s*.55;
  }else if(atMeeting){
   key=`${provider(r.agent)}-seated`;row=(a==='talking'?2:0)+(Math.floor(p*(a==='talking'?2.6:.75))%2);col=direction;
   r.body.texture=actionTexture(key,r.texture.seated,col,row);
   if(a==='idle')bodyY=Math.sin(p*2.1)*.4;
  }else{
   const workPose=!isClaude&&!trip&&standingStation&&({reading:3,coding:4,terminal:5})[a];
   if(workPose){
    key='codex-sprites';col=workPose%4;row=Math.floor(workPose/4);
    r.body.texture=actionTexture(key,r.texture.standingWork,col,row);
   }else{
    key=`${provider(r.agent)}-travel`;row=a==='entering'?0:a==='exiting'?1:a==='idle'?0:2;col=inTransit?Math.floor((r.walkDistance||0)/3.5)%4:0;
    r.body.texture=actionTexture(key,r.texture.travel,col,row);
   }
   if(inTransit)bodyY=Math.abs(Math.sin((r.walkDistance||0)*Math.PI/3.5))*s*.025;
  }
  const geometry=OFFICE_ACTION_GEOMETRY[key][row*4+col],frameRect=r.body.texture.frame;
  const refKey=`${provider(r.agent)}-seated`,refDirection=atMeeting?direction:atStation&&r.station.station!=='library'?1:0;
  const reference=OFFICE_ACTION_GEOMETRY[refKey][refDirection],unit=s*1.2/255;
  const targetHeadWidth=reference.head[2]*unit,targetHeadHeight=reference.head[3]*unit;
  const [hx,hy,hw,hh]=geometry.head;
  r.body.anchor?.set?.((hx+hw/2-frameRect.x)/frameRect.width,(hy+hh/2-frameRect.y)/frameRect.height);
  r.body.scale.set?.(targetHeadWidth/hw,targetHeadHeight/hh);r.body.rotation=0;r.body.x=0;
  const idleMotion=atMeeting&&a==='idle'&&moving()?Math.sin(p*2.1)*.4:0;
  bodyY=-(reference.frame[1]+reference.frame[3]-reference.head[1]-reference.head[3]/2)*unit;
  if(!atMeeting&&!atStation)bodyY=-((frameRect.y+frameRect.height)-(hy+hh/2))*Math.abs(r.body.scale.y);
  if(atMeeting&&direction===1)bodyY=-(s*.8*.45+targetHeadHeight/2+1);
  if(atStation){
   const {h}=logical(),containerScale=Math.abs(r.container.scale?.y||1),worldHeadHeight=targetHeadHeight*containerScale;
   const seam={library:.385,development:.37,server:.417}[r.station.station];
   bodyY=r.station.secondary?-(s*.8+targetHeadHeight/2):(seam*h-foot(r).y*h/100-worldHeadHeight/2-2)/containerScale;
  }
  bodyY+=idleMotion;
  if(inTransit&&moving())bodyY+=Math.abs(Math.sin((r.walkDistance||0)*Math.PI/3.5))*s*.025;
  if(inTransit){
   const trip=trips.get(r.agent.id),next=trip?.points[trip.index],dx=next?next.x-foot(r).x:0;
   if(Math.abs(dx)>.001)r.walkLeft=dx<0;
   const flip=a==='exiting'?!r.walkLeft:!!r.walkLeft;r.body.scale.x=(flip?-1:1)*Math.abs(r.body.scale.x);
  }
  r.body.y=bodyY;
  if(key==='codex-sprites'){
   r.body.anchor.y=1;r.body.y=0;
   r.body.rotation=moving()?Math.sin(p*2)*.012:0;
  }
  r.eyes.visible=false;r.prop.visible=false;
  r.crown.visible=false;r.node.dataset.crown='false';
  const {h}=logical();r.container.y=foot(r).y*h/100;
  const containerScale=Math.abs(r.container.scale?.x??1),containerScaleY=Math.abs(r.container.scale?.y??1);
  r.node.dataset.headLeft=String(r.container.x-targetHeadWidth*containerScale/2);r.node.dataset.headTop=String(r.container.y+(bodyY-targetHeadHeight/2)*containerScaleY);r.node.dataset.headWidth=String(targetHeadWidth*containerScale);r.node.dataset.headHeight=String(targetHeadHeight*containerScaleY);r.node.dataset.actualHeadWidth=String(hw*Math.abs(r.body.scale.x)*containerScale);r.node.dataset.actualHeadHeight=String(hh*Math.abs(r.body.scale.y)*containerScaleY);
  r.node.dataset.bodyScaleX=String((Math.abs(r.body.scale.x)*containerScale).toFixed(6));r.node.dataset.bodyScaleY=String((Math.abs(r.body.scale.y)*Math.abs(r.container.scale?.y??1)).toFixed(6));r.node.dataset.frameX=String(frameRect.x);r.node.dataset.frameY=String(frameRect.y);r.node.dataset.frameWidth=String(frameRect.width);r.node.dataset.frameHeight=String(frameRect.height);
  r.pose=row*4+col;r.node.dataset.pose=String(r.pose);r.node.dataset.spriteAsset=key;r.node.dataset.idleOffset=String(bodyY.toFixed(3));r.node.dataset.visualX=String(r.container.x.toFixed(2));r.node.dataset.visualY=String(r.container.y.toFixed(2));r.node.dataset.chairVisualX=String((r.container.x+(r.chairSprite.x||0)).toFixed(2));r.node.dataset.chairVisualY=String((r.container.y+(r.chairSprite.y||0)).toFixed(2));r.node.dataset.crownHeadOffset=String((r.crown.y-r.body.y).toFixed(3));r.node.dataset.registeredHeadWidth=String((hw*Math.abs(r.body.scale.x)*containerScale).toFixed(3));r.node.dataset.registeredHeadHeight=String((hh*Math.abs(r.body.scale.y)*Math.abs(r.container.scale?.y??1)).toFixed(3));r.node.dataset.registeredHeadY=String((r.body.y*Math.abs(r.container.scale?.y??1)).toFixed(3));r.node.dataset.seatBaseline=String((r.body.y).toFixed(3));r.node.dataset.renderDepth=String(r.container.zIndex);r.node.dataset.blink=String(atMeeting&&a==='idle'&&row===1);
 };
 const tick=d=>{
  if(!moving())return;const ms=Math.min(64,Math.max(0,d?.deltaMS??d??16));app.canvas.dataset.frame=String(++frame);
  for(const[id,t]of [...trips]){
   const r=records.get(id);if(!r){trips.delete(id);continue}if(isFrozen(r))continue;
   if(t.phase==='loungeSitting'||t.phase==='loungeRising'){
    const sitting=t.phase==='loungeSitting', seat=t.loungeSeat;
    t.elapsed+=ms;
    const progress=Math.min(1,t.elapsed/LOUNGE_SETTLE_MS);
    const u=progress*progress*(3-2*progress), weight=sitting?u:1-u;
    setFoot(r,{x:seat.approach.x+(seat.x-seat.approach.x)*weight,y:seat.approach.y+(seat.y-seat.approach.y)*weight,zone:'lounge'});
    if(progress<1)continue;
    if(sitting){completeTrip(r,t);continue}
    r.lastFacing=seat.facing;
    t.phase='walking';
    t.elapsed=0;
    setFoot(r,t.exitApproach);
    if(r.pendingTrip){const next=r.pendingTrip;r.pendingTrip=null;trips.delete(id);travel(id,next.target,next.removeAfter,null,next.toSeat,next.mode)}
    continue;
   }
   if(t.stage){const stage=t.stage;t.elapsed+=ms;const raw=Math.min(1,t.elapsed/stage.duration),p=raw*raw*(3-2*raw);stage.currentFacing=stage.fromFacing?turnFacing(stage.fromFacing,stage.facing,raw):stage.facing;r.lastFacing=stage.currentFacing;setFoot(r,{x:stage.from.x+(stage.to.x-stage.from.x)*p,y:stage.from.y+(stage.to.y-stage.from.y)*p,zone:t.target.zone});if(raw<1)continue;
    t.stage=null;if(t.stages.length){stageStart(r,t,t.stages.shift());continue}if(stage.phase==='sitting'){completeTrip(r,t);continue}t.phase='walking';t.elapsed=0;r.visualAnchor=null;setFoot(r,t.exitApproach);if(r.pendingTrip){const next=r.pendingTrip;r.pendingTrip=null;trips.delete(id);travel(id,next.target,next.removeAfter,null,next.toSeat,next.mode)}continue;
   }
   if(t.phase==='undocking'){t.elapsed+=ms;if(r.ghost)r.ghost.alpha=Math.max(0,1-t.elapsed/220);r.body.visible=true;r.container.alpha=Math.min(1,t.elapsed/220);setFoot(r,t.exitApproach);if(t.elapsed<220)continue;t.phase='walking';clearGhost(r);continue}
   if(t.phase==='docking'){t.elapsed+=ms;if(r.ghost)r.ghost.alpha=Math.min(1,t.elapsed/220);r.container.alpha=Math.max(0,1-t.elapsed/220);if(t.elapsed<220)continue;r.body.visible=true;r.container.alpha=1;completeTrip(r,t);continue}
   const before=foot(r);let rest=(isCanonicalClaude(r.agent)?18:30)*ms/1000;
   while(rest&&t.index<t.points.length){const end=t.points[t.index],len=distance(t.from,end)||1,step=Math.min(rest,(1-t.progress)*len);t.progress+=step/len;r.walkDistance=(r.walkDistance||0)+step;setFoot(r,{x:t.from.x+(end.x-t.from.x)*t.progress,y:t.from.y+(end.y-t.from.y)*t.progress,zone:t.target.zone});rest-=step;if(t.progress>=1){setFoot(r,{...end,zone:t.target.zone});t.from=end;t.index++;t.progress=0}}
   if(distance(before,foot(r))>.00001)r.lastFacing=facingForMovement(before,foot(r),r.lastFacing||'front');if(t.index===t.points.length)beginArrival(r,t);
  }
  for(const r of [...records.values()]){if(!r.container||!r.body)continue;if(!isFrozen(r))r.phase=(r.phase+ms/1000)%100;
   const routine=helpers.get(r.agent.id);if(!trips.has(r.agent.id)&&routine){if(routine.phase==='travel'&&distance(foot(r),routine.target)<.01)helpers.arrived(r.agent.id);const next=helpers.tick(r.agent.id,ms);if(next)travel(r.agent.id,next.target,false,null,null,'walking')}
   setAction(r);animate(r);r.node.dataset.spriteVisible=String(r.pilot?.root.visible||r.body.visible!==false);
  }refreshOccupancy();
 };
 const sync=()=>{if(app?.ticker)moving()?app.ticker.start?.():app.ticker.stop?.()};
 const drawMasks=(w,h)=>{
  for(const front of stationFronts)front.mask.clear().poly(front.points.map((n,i)=>n*(i%2?h:w))).fill({color:0xffffff,alpha:1});
  doorMask?.clear?.().poly([w*.068,h*.524,w*.128,h*.597,w*.128,h*.872,w*.07,h*.796]).poly([w*.184,h*.584,w*.194,h*.59,w*.194,h*.838,w*.184,h*.834]).fill({color:0xffffff,alpha:1});
  mask?.clear?.().poly([w*.39,h*.39,w*.48,h*.35,w*.49,h*.60,w*.47,h*.64,w*.39,h*.65,w*.38,h*.61]).fill({color:0xffffff,alpha:1});
  tableMask?.clear?.().poly([w*.442,h*.70,w*.45,h*.65,w*.49,h*.61,w*.56,h*.596,w*.61,h*.62,w*.624,h*.66,w*.62,h*.72,w*.605,h*.76,w*.605,h*.825,w*.596,h*.825,w*.596,h*.765,w*.51,h*.792,w*.51,h*.845,w*.5,h*.845,w*.5,h*.79,w*.46,h*.778,w*.46,h*.81,w*.45,h*.81,w*.45,h*.764,w*.444,h*.735]).fill({color:0xffffff,alpha:1});
 };
 const placeChair=(sprite,seat,scale=1,mirror=false)=>{
  const {w,h}=logical(),texture=sprite.texture,ratio=texture.frame.width/texture.frame.height;
  sprite.anchor?.set?.(.5,1);sprite.scale.x=Math.abs(sprite.scale.x)||1;sprite.height=Math.max(28,Math.min(72,w*.06))*.95*scale;sprite.width=sprite.height*ratio;if(mirror)sprite.scale.x=-sprite.scale.x;
  sprite.x=seat.x*w/100;sprite.y=seat.y*h/100;sprite.zIndex=Math.round(seat.y*10);
 };
 const emptyMeetingFacing=facing=>['back-left','back-right'].includes(facing)?'back':facing;
 const placeEmptyWorkChair=(sprite,station,column)=>{
  const {w,h}=logical(),asset=OFFICE_COMPOSITE_ASSETS['work-chair-composite'],frame=sprite.texture.frame,geometry=asset.geometry[column],foot=geometry.foot,size=Math.max(28,Math.min(72,w*.06)),pixelScale=size*1.75/(asset.size[1]/asset.rows);
  sprite.anchor?.set?.((foot[0]-frame.x)/frame.width,(foot[1]-frame.y)/frame.height);sprite.scale?.set?.(pixelScale,pixelScale);sprite.x=station.x*w/100;sprite.y=station.y*h/100;sprite.zIndex=Math.round(station.y*10);
 };
 const addDecoration=seat=>{const sprite=new P.Sprite(seatTexture(4,seat.facing));sprite.label='meeting-chair-decoration';decorations.push({sprite,seat});add(actors,sprite)};
 const refreshOccupancy=()=>{
  if(!emptyChair)return;
  const seats=[...occupiedLayout.values()];emptyChair.visible=!seats.some(s=>s.chair);placeChair(emptyChair,CHAIR_SEAT,CHAIRPERSON_SCALE);
  maskRenderable(emptyChair,CHAIR_SEAT);const reservations=reservedChairs;
  while(decorations.length<reservations.length)addDecoration(reservations[decorations.length][1]);
  for(let i=0;i<decorations.length;i++){const d=decorations[i],[,seat]=reservations[i]||[];if(!seat){d.sprite.visible=false;continue}const occupied=[...records.values()].some(r=>(r.seated&&r.displaySeat?.x===seat.x&&r.displaySeat?.y===seat.y)||(r.ghostSeat?.x===seat.x&&r.ghostSeat?.y===seat.y)||(r.canonicalOwner?.seat==='meeting'&&distance(r.canonicalOwner.anchor,seat)<.01));d.sprite.visible=!occupied;d.sprite.texture=seatTexture(4,emptyMeetingFacing(seat.facing));placeChair(d.sprite,seat,EMPTY_MEETING_CHAIR_SCALE,seat.facing==='back-right');maskRenderable(d.sprite,seat)}
  const occupiedStations=new Set([...records.values()].filter(r=>r.seated&&r.displayStation||r.ghostSeat&&r.displayStation||r.canonicalOwner?.seat==='development').map(r=>r.canonicalOwner?.seat==='development'?'development':r.displayStation.station));
  for(const chair of emptyWorkChairs){chair.sprite.visible=!occupiedStations.has(chair.station);placeEmptyWorkChair(chair.sprite,WORK_STATIONS[chair.station],chair.column);maskRenderable(chair.sprite,WORK_STATIONS[chair.station])}
 };
 const resizeNow=()=>{
  if(!appInitialized||destroyed)return;
  const w=Math.max(1,board.clientWidth||800),h=Math.max(1,Math.round(w/2.6));for(const r of records.values()){detachMask(r.container);if(r.ghost)detachMask(r.ghost)}for(const d of decorations)detachMask(d.sprite);for(const c of emptyWorkChairs)detachMask(c.sprite);detachMask(emptyChair);objectMasks?.clear();app.renderer.resize?.(w,h,Math.min(globalThis.devicePixelRatio||1,2));
  for(const sprite of[bg,fg,tableFg,doorFg])if(sprite){sprite.width=w;sprite.height=h}
  for(const front of stationFronts){front.sprite.width=w;front.sprite.height=h}
  drawMasks(w,h);refreshOccupancy();for(const r of records.values()){place(r);animate(r)}app.render?.();
 };
 const resize=()=>{if(resizeFrame||destroyed)return;const view=document.defaultView;resizeFrame=view?.requestAnimationFrame?.(()=>{resizeFrame=0;resizeNow()})||0;if(!resizeFrame)resizeNow()};
 const paint=async expected=>{
  if(!started||destroyed||expected!==revision)return;
  const active=(snapshot.agents||[]).filter(a=>a.state!=='left');
  const participants=active.filter(a=>a.kind!=='subagent');
  const helpersToDisplay=active.filter(a=>a.kind==='subagent').slice(0,Math.max(0,25-participants.length));
  const agents=participants.concat(helpersToDisplay),layout=meetingLayout(agents),reservations=stableReservations(agents),supportPlaces=supportLayout(agents,reservations),shown=new Set(),slots=new Map(),stationSlots=new Map(),stationCounts=new Map(),anchors={...OFFICE_ANCHORS,...(snapshot.anchors||{})};
  const parents=new Map(agents.filter(a=>a.kind!=='subagent').map(a=>[a.id,a])),childLabels=new Map(),childCounts=new Map();
  for(const child of agents.filter(a=>a.kind==='subagent').sort((a,b)=>String(a.parentId).localeCompare(String(b.parentId))||String(a.id).localeCompare(String(b.id)))){const n=(childCounts.get(child.parentId)||0)+1;childCounts.set(child.parentId,n);childLabels.set(child.id,`${parents.get(child.parentId)?.label||'보조'}·${n}`)}
  for(const agent of agents.filter(a=>!layout.has(a.id)&&a.state==='running'&&['library','development','server'].includes(a.zone)).sort((a,b)=>((a.kind==='subagent'||a.parentId?1:0)-(b.kind==='subagent'||b.parentId?1:0))||String(a.id).localeCompare(String(b.id)))){const index=stationCounts.get(agent.zone)||0;stationSlots.set(agent.id,index);stationCounts.set(agent.zone,index+1)}
  for(const [id,seat] of layout){
   if(!seat.chair && reservations.has(id))layout.set(id,reservations.get(id));
  }
  for (const [id, index] of loungeSlots) {
   layout.set(id, loungeSeatFor(index));
  }
  // Membership and reserved chairs change on a snapshot. The animation ticker
  // only needs to update their visibility when a character sits or stands.
  occupiedLayout=layout;
  reservedChairs=[...reservations].filter(([,seat])=>seat.seat!==false);
  const targets=new Map();for(const agent of agents.filter(a=>a.kind==='session')){const seat=layout.get(agent.id),station=!seat&&agent.state==='running'&&['library','development','server'].includes(agent.zone)?stationSpot(agent,stationSlots.get(agent.id)||0,anchors):null;let target=seat||station||spot(agent,0,anchors);if(isCanonicalClaude(agent)&&station&&!station.secondary&&['library','server'].includes(station.station)){target={...(station.station==='library'?{x:22,y:50}:SERVER_STANDING_POSITION),zone:station.station,station:station.station,seat:false,secondary:false};target.approach={x:target.x,y:target.y}}if(['unknown','failed'].includes(agent.state)&&records.has(agent.id)){const old=records.get(agent.id),p=foot(old);target={...p,zone:old.displayStation?.station||p.zone,approach:canonicalSeatSpec(old.displayStation||old.displaySeat)?.stand||old.displayStation?.approach||p}}if(target)targets.set(agent.id,target)}
  helpers.sync(agents,targets,[...targets.values()]);
  refreshOccupancy();
  for(const agent of agents){
   if(expected!==revision)return;
   const old=retired.get(agent.id);if(retired.has(agent.id)&&old===agent.updatedAt&&TERMINAL.has(agent.state))continue;if(old&&!TERMINAL.has(agent.state))retired.delete(agent.id);shown.add(agent.id);
   const requestedSeat=layout.get(agent.id)||null,seat=requestedSeat?.seat===false?null:requestedSeat,support=supportPlaces.get(agent.id)||(requestedSeat?.seat===false?requestedSeat:null),zone=TERMINAL.has(agent.state)&&agent.kind==='subagent'?'door':ATTENTION.has(agent.state)?'table':agent.zone||'table',i=slots.get(zone)||0;slots.set(zone,i+1);
   const routine=helpers.get(agent.id);let station=!routine&&!seat&&agent.state==='running'&&['library','development','server'].includes(zone)?stationSpot(agent,stationSlots.get(agent.id)||0,anchors):null;if(agent.kind==='session'&&targets.get(agent.id)?.seat===false)station=targets.get(agent.id);
   const stationSeat=station?.seat===false?null:station,target=routine?.target||seat||station||support||spot(agent,i,anchors);
   let r=records.get(agent.id);const entering=!r;if(!r){if(TERMINAL.has(agent.state)&&agent.kind==='subagent'){retired.set(agent.id,agent.updatedAt||'');continue}r=create(agent,target,snapshotBeforeReady&&!!target&&roomContains(target,0)&&(!!seat||!!stationSeat||canStand(target)))}
   const previousSeat=r.displaySeat||r.displayStation;
   if(r.leavingRoom){
    const trip=trips.get(agent.id);
    if(trip?.removeAfter){trip.removeAfter=false;trip.mode='walking'}
    if(r.pendingTrip?.removeAfter)r.pendingTrip=null;
    r.leavingRoom=false;
   }
   r.agent=agent;
   if(entering||!isFrozen(r)){r.seat=seat;r.station=station;r.support=support}
   r.displayLabel=childLabels.get(agent.id)||agent.label||'세션';r.node._agent=agent;r.label.textContent=r.displayLabel;r.node.title=`${r.displayLabel} · ${brief(agent)}`;r.detail.textContent=brief(agent);
   r.node.dataset.state=agent.state;r.node.dataset.kind=agent.kind;r.node.dataset.parentId=agent.parentId||'';r.node.dataset.provider=agent.provider||'';r.node.classList.toggle('office-child',agent.kind==='subagent');r.node.classList.toggle('office-overflow',!!support?.meetingOverflow);r.node.classList.toggle('office-working',agent.state==='running');r.node.classList.toggle('office-attention',ATTENTION.has(agent.state));
   r.node.setAttribute('aria-label',`${agent.label||'이름 없는 세션'} · ${brief(agent)}`);
   if(!r.texture){try{const base=await tex(agent);if(destroyed||expected!==revision||records.get(agent.id)!==r)return;r.texture=base;parts(r);place(r)}catch(e){status(e)}}
   if(seat?.zone==='lounge' && r.texture && !(seat.floor?r.texture.floorRest:r.texture.lounge)){
    try {
     if(seat.floor){
      const pose=loungeSpritePose(seat,provider(agent));
      const base=await P.Assets.load(pose.url);
      if(destroyed || expected!==revision || records.get(agent.id)!==r)return;
      if(!views.has(pose.asset)){
       const {x,y,width,height}=pose.frame;
       views.set(pose.asset,new P.Texture({source:base.source,frame:new P.Rectangle(x,y,width,height)}));
      }
      r.texture.floorRest=views.get(pose.asset);
     } else r.texture.lounge=await actionAtlas(provider(agent)+'-seated');
     if(destroyed || expected!==revision || records.get(agent.id)!==r)return;
    } catch(error){status(error);continue}
   }
   if(['unknown','failed'].includes(agent.state)){if(entering){r.displaySeat=seat;r.displayStation=stationSeat;setFoot(r,target)}}
   else if(agent.role==='chair'){trips.delete(agent.id);r.displaySeat=seat;r.displayStation=stationSeat;setFoot(r,target)}
   else if(TERMINAL.has(agent.state)&&agent.kind==='subagent'){
    if(presentation.reducedMotion)remove(agent.id);else travel(agent.id,doorSpot(),true,previousSeat,null,'exiting');
   }else{
    const at=foot(r);
    if(presentation.reducedMotion){if((seat||stationSeat||canStand(target))&&roomContains(target,0)){trips.delete(agent.id);r.displaySeat=seat;r.displayStation=stationSeat;setFoot(r,target)}else r.node.dataset.routeBlocked='true';}
    else if(at.x!==target.x||at.y!==target.y||trips.has(agent.id)){const moved=travel(agent.id,target,false,previousSeat,seat||stationSeat,entering?'entering':'walking');if(moved){r.displaySeat=seat;r.displayStation=stationSeat}}
    else {r.displaySeat=seat;r.displayStation=stationSeat}
   }
   if(records.get(agent.id)===r){setAction(r);animate(r)}
  }
  if(expected!==revision)return;
  for(const [id,r] of records){
   if(shown.has(id))continue;
   if(presentation.reducedMotion){remove(id);continue}
   r.leavingRoom=true;
   travel(id,doorSpot(),true,r.seated?(r.displaySeat||r.displayStation):null,null,'exiting');
   if(records.get(id)===r){setAction(r);animate(r)}
  }
  refreshOccupancy();sync();app.render?.();status();
 };
 const visibility=()=>{visible=!document.hidden;sync()};document.addEventListener('visibilitychange',visibility);
 const readyPromise=Promise.resolve().then(loadPixi).then(async lib=>{
  if(destroyed)return;P=lib;await P.Assets.init?.({preferences:{preferWorkers:false}});if(destroyed)return;
  app=new P.Application();await app.init({width:Math.max(1,board.clientWidth||800),height:Math.max(1,Math.round((board.clientWidth||800)/2.6)),autoDensity:true,resolution:Math.min(globalThis.devicePixelRatio||1,2),preference:['webgl','canvas'],backgroundAlpha:0});
  appInitialized=true;if(destroyed){disposeApp();return}
  app.canvas.dataset.renderer='pixi';app.canvas.dataset.ready='false';app.canvas.dataset.frame='0';board.prepend(app.canvas);app.stage.sortableChildren=true;
  await P.Assets.load('/assets/office/office-background.png');if(destroyed)return;
  const base=await P.Assets.load('/assets/office/office-chairless-background.png');if(destroyed)return;
  seatAtlas=await P.Assets.load('/assets/office/meeting-seats.png');if(destroyed)return;
  workAtlas=await compositeAtlas('work-chair-composite');if(destroyed)return;
  bg=new P.Sprite(base);bg.width=app.screen.width;bg.height=app.screen.height;add(app.stage,bg);
  actors=new P.Container();actors.sortableChildren=true;add(app.stage,actors);
  if(P.RenderTexture?.create)objectMasks=createOfficePilotObjectLayers({P,renderer:app.renderer,assets:OFFICE_PILOT_OBJECT_ASSETS,load:url=>P.Assets.load(url),logical});
  doorFg=new P.Sprite(base);doorFg.width=app.screen.width;doorFg.height=app.screen.height;doorMask=new P.Graphics();doorFg.mask=doorMask;doorFg.zIndex=901;doorMask.zIndex=901;add(actors,doorMask);add(actors,doorFg);drawMasks(app.screen.width,app.screen.height);
  emptyChair=new P.Sprite(seatTexture(4,CHAIR_SEAT.facing));emptyChair.label='meeting-chair-empty';add(actors,emptyChair);
  for(const seat of[{x:61.8,y:67,facing:'left'},{x:49,y:87,facing:'back'},{x:62,y:82,facing:'back'}])addDecoration(seat)
  for(const [station,column] of Object.entries(workChairColumns)){const sprite=new P.Sprite(compositeTexture('work-chair-composite',workAtlas,column,0));sprite.label=`work-chair-empty:${station}`;emptyWorkChairs.push({sprite,station,column});add(actors,sprite)}
  const ro=globalThis.ResizeObserver?new ResizeObserver(resize):null;ro?.observe(board);board._pixiResizeObserver=ro;
  app.ticker.maxFPS=30;app.ticker.add(tick);started=true;board.dataset.ready='true';sync();await paint(revision);snapshotBeforeReady=false;if(!destroyed)app.canvas.dataset.ready='true';status();
 }).catch(e=>{if(destroyed)return;board.dataset.ready='false';status(e);throw e});
 return {
  readyPromise,
  setSnapshot(next={}){
   if(destroyed)return;
   if(!started)snapshotBeforeReady=true;
   const agents=(next.agents||[]).map(agent=>{
    const id=agent.kind==='session'?(agent.sessionId||agent.id):agent.id;
    const previous=observedAgents.get(id);
    const sameMember=previous && previous.membershipId===agent.membershipId;
    const time=Date.parse(agent.updatedAt);
    if(!sameMember)observedTimes.delete(id);
    if(Number.isFinite(time)){
     if(sameMember && time<observedTimes.get(id))return previous;
     observedTimes.set(id,time);
    }
    observedAgents.set(id,agent);
    return agent;
   });
   snapshot={...next,agents};
   updateLounge();
   revision++;
   if(started)void paint(revision);
   return snapshot;
  },
  setRoom(){if(destroyed)return;resetLounge();revision++;helpers.clear();observedTimes.clear();observedAgents.clear();meetingSlots.clear();trips.clear();for(const id of[...records.keys()])remove(id);retired.clear();snapshot={agents:[]};if(started)void paint(revision)},
  setConnection(next){
   if(destroyed)return;
   const changed=online!==!!next;
   online=!!next;
   if(changed){
    if(online){updateLounge();revision++;if(started)void paint(revision)}
    else resetLounge();
   }
   sync();status();
  },
  setPresentation(next={}){
   if(destroyed)return;presentation={...presentation,...next};
   if(presentation.reducedMotion){
    const pending=[...trips];
    trips.clear();
    for(const [id,activeTrip] of pending){
     const r=records.get(id);
     if(!r)continue;
     const t=r.pendingTrip||activeTrip;
     r.pendingTrip=null;
     clearGhost(r);
     if(r.body)r.body.visible=true;
     if(r.container)r.container.alpha=1;
     r.node.style.opacity='1';
     if(t.removeAfter){remove(id);continue}
     if(t.target && roomContains(t.target,0) && (t.toSeat || canStand(t.target))){
      r.displaySeat=t.toSeat && !t.toSeat.station?t.toSeat:null;
      r.displayStation=t.toSeat?.station?t.toSeat:null;
      setFoot(r,t.target);
     }else r.node.dataset.routeBlocked='true';
     setAction(r);
     animate(r);
    }
    refreshOccupancy();
   }
   sync();if(appInitialized)app.render?.();status();
  },
  destroy(){destroyed=true;resetLounge();revision++;helpers.clear();observedTimes.clear();observedAgents.clear();meetingSlots.clear();document.removeEventListener('visibilitychange',visibility);board._pixiResizeObserver?.disconnect?.();if(resizeFrame)document.defaultView?.cancelAnimationFrame?.(resizeFrame);resizeFrame=0;for(const id of[...records.keys()])remove(id);for(const sprite of[emptyChair,...decorations.map(d=>d.sprite),...emptyWorkChairs.map(c=>c.sprite)])detachMask(sprite);objectMasks?.destroy();app?.ticker?.remove?.(tick);disposeApp();for(const view of views.values())gone(view);views.clear();textures.clear();actionAtlases.clear();board.replaceChildren()}
 };
}
