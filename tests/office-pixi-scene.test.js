import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createOfficePixiScene} from '../apps/desktop/office-pixi-scene.js';
import {OFFICE_COMPOSITE_ASSETS} from '../apps/desktop/office-composite-frames.js';
import {CLAUDE_PILOT_TRANSITIONS} from '../apps/desktop/office-pilot-transitions.js';
import {CLAUDE_SPRITE_ASSET} from '../apps/desktop/office-development-sprites.js';
import {OFFICE_ACTION_GEOMETRY} from '../apps/desktop/office-action-frames.js';
import {meetingReservations} from '../apps/desktop/office-pixi-model.js';
import {MEETING_SEAT_FRAMES} from '../apps/desktop/office-seat-frames.js';
import {facingForMovement} from '../apps/desktop/office-pilot-facing.js';

const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
const animationFrame=()=>new Promise(resolve=>globalThis.document.defaultView.requestAnimationFrame(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((ok,no)=>{resolve=ok;reject=no});return{promise,resolve,reject}};
function fakePixi({loads={},init}={}){const api={constructors:0,applications:[],loads:[],views:[],graphics:[],renderables:[],setMaskCalls:0},maskable=x=>{api.renderables.push(x);x.mask=null;x.setMask=options=>{api.setMaskCalls++;if(options?.mask)x.mask=options.mask};return x};class Container{constructor(){this.children=[];this.scale={x:1,y:1,set:(x=1,y=x)=>{this.scale.x=x;this.scale.y=y}};maskable(this)}addChild(x){this.children.push(x);x.parent=this;return x}destroy(){this.destroyed=true;this.parent&&(this.parent.children=this.parent.children.filter(x=>x!==this));for(const child of this.children)child.destroy?.()}}class Texture{constructor({source,frame}={}){this.source=source;this.frame=frame||{width:1,height:1};api.views.push(this)}destroy(){this.destroyed=true}}class Sprite{constructor(texture){this.texture=texture;this.anchor={x:0,y:0,set(x,y=x){this.x=x;this.y=y}};this.scale={x:1,y:1,set:(x=1,y=x)=>{this.scale.x=x;this.scale.y=y}};this.x=this.y=0;maskable(this)}get width(){return(this.texture?.frame?.width||1)*Math.abs(this.scale.x)}set width(value){const sign=Math.sign(this.scale.x)||1;this.scale.x=sign*value/(this.texture?.frame?.width||1)}get height(){return(this.texture?.frame?.height||1)*Math.abs(this.scale.y)}set height(value){const sign=Math.sign(this.scale.y)||1;this.scale.y=sign*value/(this.texture?.frame?.height||1)}destroy(){this.destroyed=true}}class Graphics{constructor(){this.scale={x:1,y:1,set:(x=1,y=x)=>{this.scale.x=x;this.scale.y=y}};this.x=this.y=0;this.commands=[];api.graphics.push(this)}clear(){this.commands=[];return this}rect(...v){this.commands.push(['rect',...v]);return this}poly(...v){this.commands.push(['poly',...v]);return this}fill(...v){this.commands.push(['fill',...v]);return this}destroy(){this.destroyed=true}}class Application{constructor(){api.constructors++;api.app=this;api.applications.push(this);this.canvas=globalThis.document.createElement('canvas');this.stage=new Container;this.screen={width:800,height:308};this.renderer={width:1600,height:616,resize:(w,h)=>{this.renderer.width=w*2;this.renderer.height=h*2;this.screen={width:w,height:h}}};this.ticker={listeners:[],add:f=>this.ticker.listeners.push(f),remove:f=>this.ticker.listeners=this.ticker.listeners.filter(x=>x!==f),start:()=>{this.ticker.running=true},stop:()=>{this.ticker.running=false},step:d=>this.ticker.listeners.slice().forEach(f=>f({deltaMS:d}))}}async init(options){this.initOptions=options;await init?.promise}destroy(){this.destroyed=true;this.stage.destroy()}}api.Application=Application;api.Container=Container;api.Sprite=Sprite;api.Graphics=Graphics;api.Rectangle=class Rectangle{constructor(x,y,width,height){Object.assign(this,{x,y,width,height})}};api.Texture=Texture;api.Assets={init:async()=>await init?.promise,load:url=>{api.loads.push(url);const result=loads[url];return result?.promise||result||Promise.resolve({source:{url},frame:{width:887,height:887}})}};return api}
function fixture(options={}){const dom=new JSDOM('<div id="host"></div>',{pretendToBeVisual:true}),priorDocument=globalThis.document,priorResize=globalThis.ResizeObserver;globalThis.document=dom.window.document;const statuses=[],calls=[],observers=[];globalThis.ResizeObserver=class{constructor(callback){this.callback=callback;observers.push(this)}observe(target){this.target=target}disconnect(){this.disconnected=true}};const host=dom.window.document.querySelector('#host');Object.defineProperty(host,'clientWidth',{configurable:true,value:options.width||800});let pixi;const scene=createOfficePixiScene({document:dom.window.document,host,now:options.now,onSelect:x=>calls.push(x),onStatus:x=>statuses.push(x),loadPixi:options.loadPixi||(async()=>pixi=fakePixi(options.pixi))});return{dom,host,scene,statuses,calls,observers,pixi:()=>pixi,done(){scene.destroy();globalThis.document=priorDocument;globalThis.ResizeObserver=priorResize;dom.window.close()}}}
const agent=(id,zone='library',state='running',extra={})=>({id,sessionId:'s',membershipId:'m',label:id,provider:'codex',kind:'session',role:'participant',zone,state,activity:'coding',updatedAt:'1',...extra});
const actor=(p,id)=>p.app.stage.children[1].children.find(x=>x.label===`office-agent:${id}`);

test('long-idle participants rest together, then leave the sofa for discussion or their own work', async () => {
 let clock = 5000;
 const f = fixture({width:1440, now:() => clock});
 const chair = agent('chair', 'table', 'idle', {sessionId:'chair', role:'chair', activity:'none'});
 const claude = agent('claude', 'table', 'idle', {sessionId:'claude', provider:'claude', activity:'none'});
 const codex = agent('codex', 'table', 'idle', {sessionId:'codex', activity:'none'});
 const state = id => f.host.querySelector('[data-agent-id="'+id+'"]').dataset;
 const publish = async (people) => {
  f.scene.setSnapshot({roomId:'office', agents:people});
  await f.scene.readyPromise;
  await flush();
  await flush();
 };
 const advance = (done, inspect = () => {}) => {
  for(let i=0; i<900 && !done(); i++){
   f.pixi().app.ticker.step(32);
   const host=state('chair');
   assert.equal(host.seated,'true');
   assert.equal(host.zone,'table');
   assert.equal(host.resting,'false');
   inspect();
  }
  assert.ok(done(), 'actors must reach their assigned destinations');
 };
 try {
  const group=[chair,claude,codex];
  await publish(group);
  clock+=119999;
  await publish(group);
  assert.equal(state('claude').resting,'false');
  assert.equal(state('codex').transition,'');
  clock+=1;
  await publish(group);
  const phases=new Set();
  advance(() => [claude,codex].every(a => state(a.id).resting==='true'), () => phases.add(state('codex').transition));
  assert.ok(phases.has('walking') && phases.has('loungeSitting'));
  const restingActor=f.host.querySelector('[data-agent-id="codex"]');
  assert.equal(restingActor.querySelector('.office-agent-detail').textContent,'대기 중');
  assert.match(restingActor.getAttribute('aria-label'),/대기 중 · 소파에서 쉬는 중/);
  assert.notEqual(state('claude').seatX,state('codex').seatX);
  const speaking = {...chair,state:'running',activity:'synthesis'};
  const terminal = {...codex,state:'running',zone:'server',activity:'terminal'};
  await publish([chair,claude,terminal]);
  advance(() => state('codex').station==='server' && state('codex').seated==='true', () => {
   assert.equal(state('claude').resting,'true','an individual job must not recall the other participant');
   assert.ok(!(state('codex').seated==='true' && state('codex').zone==='table'),
    'the terminal task goes directly from the sofa to the desk');
  });
  await publish([speaking,claude,terminal]);
  advance(() => state('claude').zone==='table' && state('claude').seated==='true');
  assert.equal(state('codex').station,'server');
 } finally { f.done(); }
});

test('an idle deadline without a new poll wakes the scene; work can interrupt sofa docking', async () => {
 let time=0;
 const f=fixture({now:()=>time});
 const idle=agent('participant','table','idle',{activity:'none'});
 const data=()=>f.host.querySelector('[data-id="participant"]').dataset;
 try {
  let alarm;
  const later=f.dom.window.setTimeout.bind(f.dom.window);
  f.dom.window.setTimeout=(callback,delay,...args)=>{
   if(delay===120000){alarm=callback;return later(()=>{},delay)}
   return later(callback,delay,...args);
  };
  f.scene.setSnapshot({roomId:'r',agents:[idle]});
  await f.scene.readyPromise;
  time=120000;
  assert.equal(typeof alarm,'function');
  alarm();
  await flush();
  const ticker=f.pixi().app.ticker;
  for(let i=0;i<900 && data().transition!=='loungeSitting';i++) ticker.step(32);
  assert.equal(data().transition,'loungeSitting');
  ticker.step(32);
  f.scene.setSnapshot({roomId:'r',agents:[{...idle,state:'running',zone:'development',activity:'coding'}]});
  await flush();
  for(let i=0;i<900 && data().station!=='development';i++)ticker.step(32);
  assert.equal(data().station,'development');
  assert.equal(data().routeBlocked,'false');
  assert.equal(data().resting,'false');
 } finally {f.done()}
});

test('reduced motion assigns three actual cushions and grounded floor art; room switches clear rest', async () => {
 let time=0;
 const f=fixture({now:()=>time});
 const actors=Array.from({length:28},(_,i)=>agent(String(i),'table','idle',{
  sessionId:String(i),provider:i%2?'claude':'codex',activity:'none'
 }));
 const push=async()=>{
  f.scene.setSnapshot({roomId:'r',agents:actors});
  await f.scene.readyPromise;
  await flush();
  await flush();
 };
 try {
  f.scene.setPresentation({reducedMotion:true});
  await push();
  time=120001;
  await push();
  const sofa=f.host.querySelectorAll('[data-rest-place="sofa"]');
  const floor=f.host.querySelectorAll('[data-rest-place="floor"]');
  assert.equal(sofa.length,3);
  assert.equal(floor.length,25);
  for(const node of sofa){
   assert.equal(node.dataset.bitmapFacing,'front-left');
   assert.equal(node.dataset.mirror,'true');
  }
  for(const node of floor) assert.ok(node.dataset.sourceUrl.endsWith('-floor-rest-v1.png'));
  f.scene.setRoom('another');
  assert.equal(f.host.querySelectorAll('[data-resting="true"]').length,0);
 } finally {f.done()}
});

test('the terminal chair faces the monitor while empty, docking, working, and leaving', async () => {
 const f = fixture();
 try {
  const atTable = agent('terminal-user', 'table', 'idle', {activity:'none'});
  const atServer = {...atTable, zone:'server', state:'running', activity:'terminal'};
  const frames = OFFICE_COMPOSITE_ASSETS['work-chair-composite'].frames;
  const artBounds = sprite => {
   const {x, y, width, height} = sprite.texture.frame;
   return [x, y, width, height];
  };
  const objects = () => f.pixi().app.stage.children[1].children;
  const emptyChair = () => objects().find(x => x.label === 'work-chair-empty:server');
  const ghost = () => objects().find(x => x.label === 'office-seat-ghost:terminal-user');
  const state = () => f.host.querySelector('[data-agent-id="terminal-user"]').dataset;
  f.scene.setSnapshot({agents:[atTable]});
  await f.scene.readyPromise;
  assert.deepEqual(artBounds(emptyChair()), frames[1]);
  f.scene.setSnapshot({agents:[atServer]});
  await flush();
  const ticker = f.pixi().app.ticker;
  for (let i=0; i<600 && state().transition !== 'docking'; i++) ticker.step(32);
  assert.equal(state().transition, 'docking');
  assert.deepEqual(artBounds(ghost().children[0]), frames[10]);
  for (let i=0; i<80 && state().transition; i++) ticker.step(32);
  assert.equal(state().station, 'server');
  assert.equal(state().facing, 'back-right');
  const poses = new Set();
  for (let i=0; i<50; i++) {
   ticker.step(32);
   poses.add(Number(state().pose));
  }
  assert.deepEqual([...poses].sort((a,b) => a-b), [10,13]);
  f.scene.setSnapshot({agents:[atTable]});
  await flush();
  assert.ok([10,13].some(pose => frames[pose].every((value,i) => value === artBounds(ghost().children[0])[i])));
  for (let i=0; i<600 && state().transition; i++) ticker.step(32);
  assert.equal(emptyChair().visible, true);
  assert.deepEqual(artBounds(emptyChair()), frames[1]);
 } finally { f.done(); }
});

test('queues latest snapshot before asynchronous Pixi readiness and preserves selection mapping',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('parent'),agent('child','server','queued',{kind:'subagent',parentId:'parent',sessionId:'child'})]});await f.scene.readyPromise;const nodes=f.dom.window.document.querySelectorAll('.office-agent');assert.equal(nodes.length,2);assert.equal(f.dom.window.document.querySelector('canvas').dataset.renderer,'pixi');assert.ok(nodes[0].dataset.visualX);nodes[1].click();assert.deepEqual(f.calls,[{sessionId:null,membershipId:null,parentId:'parent',id:'parent'}]);assert.equal(f.statuses.at(-1).visibleCount,2)}finally{f.done()}});
test('presentation and connection stop the Pixi ticker while retaining the rendered snapshot',async()=>{const f=fixture();try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('a')]});await flush();const canvas=f.dom.window.document.querySelector('canvas');assert.equal(canvas.dataset.ready,'true');f.scene.setConnection(false);assert.equal(f.pixi().app.ticker.running,false);f.scene.setPresentation({collapsed:true,reducedMotion:true});assert.equal(f.dom.window.document.querySelectorAll('.office-agent').length,1)}finally{f.done()}});
test('ticker changes localized body frames while a seated chair stays fixed',async()=>{const f=fixture();try{
 const parent=agent('opaque-parent','table','idle',{activity:'none',provider:'claude'}),node=id=>f.host.querySelector('[data-agent-id="'+id+'"]');f.scene.setSnapshot({agents:[parent]});await f.scene.readyPromise;const ticker=f.pixi().app.ticker,at=[node(parent.id).dataset.currentFootx,node(parent.id).dataset.currentFooty],poses=new Set;for(let i=0;i<100;i++){ticker.step(64);poses.add(node(parent.id).dataset.pose);assert.deepEqual([node(parent.id).dataset.currentFootx,node(parent.id).dataset.currentFooty],at)}assert.ok(poses.size>=2);assert.equal(node(parent.id).dataset.animationEngine,'canonical');
 const working={...parent,state:'running',activity:'coding',zone:'library'};f.scene.setSnapshot({agents:[working]});await flush();for(let i=0;i<300&&node(parent.id).dataset.transition;i++)ticker.step(64);assert.equal(node(parent.id).dataset.action,'coding');assert.equal(node(parent.id).dataset.seated,'false');assert.equal(node(parent.id).dataset.sourceUrl,'/assets/office/claude-sprites.png');
 const helper=agent('opaque-helper','library','running',{kind:'subagent',parentId:parent.id,provider:'claude',activity:'coding'});f.scene.setSnapshot({agents:[working,helper]});await flush();assert.equal(node(helper.id).dataset.action,'entering');const frames=new Set;for(let i=0;i<30;i++){ticker.step(64);frames.add(node(helper.id).dataset.frameX+':'+node(helper.id).dataset.frameY)}assert.ok(['entering','coding','walking'].includes(node(helper.id).dataset.action));assert.equal(node(helper.id).dataset.spriteVisible,'true');assert.ok(frames.size>1);assert.equal(node(helper.id)._agent.parentId,parent.id);
 }finally{f.done()}});
test('destroying before Pixi resolves does not append canvas or leak an overlay',async()=>{const loading=deferred(),f=fixture({loadPixi:()=>loading.promise});try{f.scene.setSnapshot({agents:[agent('a')]});f.scene.destroy();loading.resolve(fakePixi());await f.scene.readyPromise;assert.equal(f.host.children.length,0)}finally{f.done()}});
test('travel frame changes preserve registered head size and a nonzero directional scale',async()=>{const f=fixture({width:800});try{f.scene.setSnapshot({agents:[agent('a','server','running',{activity:'coding'})]});await f.scene.readyPromise;const p=f.pixi(),body=actor(p,'a').children[1],node=()=>f.dom.window.document.querySelector('.office-agent[data-id="a"]');f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await flush();p.app.ticker.step(160);assert.equal(node().dataset.action,'walking');const headWidth=Number(node().dataset.registeredHeadWidth);assert.ok(headWidth>10&&headWidth<80);for(let i=0;i<30;i++){p.app.ticker.step(64);assert.ok(Math.abs(body.scale.x)>0);assert.ok(Math.abs(Number(node().dataset.registeredHeadWidth)-headWidth)<1e-6)}}finally{f.done()}});
test('resize places actors from logical screen dimensions, not physical renderer pixels',async()=>{const f=fixture({width:800});try{f.scene.setSnapshot({agents:[agent('a')]});await f.scene.readyPromise;Object.defineProperty(f.host,'clientWidth',{configurable:true,value:500});f.observers[0].callback();await animationFrame();const live=actor(f.pixi(),'a');assert.equal(f.pixi().app.renderer.width,1000);assert.equal(f.pixi().app.screen.width,500);assert.equal(live.x,Number(f.dom.window.document.querySelector('.office-agent').dataset.currentFootx)*5)}finally{f.done()}});
test('a stale room paint awaiting an atlas cannot restore room A after room B reuses its id',async()=>{const atlas=deferred(),f=fixture({pixi:{loads:{'/assets/office/codex-sprites.png':atlas}}});try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('same','library','running',{label:'room A'})]});await flush();f.scene.setRoom();f.scene.setSnapshot({agents:[agent('same','server','running',{label:'room B'}),agent('new')]});atlas.resolve({source:{url:'atlas'},frame:{width:887,height:887}});await flush();await flush();const nodes=[...f.dom.window.document.querySelectorAll('.office-agent')];assert.deepEqual(nodes.map(x=>x.dataset.id).sort(),['new','same']);assert.equal(nodes.find(x=>x.dataset.id==='same').textContent.includes('room B'),true);assert.equal(f.pixi().app.stage.children[1].children.filter(x=>x.label==='office-agent:same').length,1)}finally{f.done()}});
test('duplicate snapshots share an in-flight travel atlas load and create one labelled actor container',async()=>{const atlas=deferred(),f=fixture({pixi:{loads:{'/assets/office/codex-travel.png':atlas}}});try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('a')]});f.scene.setSnapshot({agents:[agent('a')]});await flush();assert.equal(f.pixi().loads.filter(x=>x.endsWith('codex-travel.png')).length,1);atlas.resolve({source:{url:'atlas'},frame:{width:887,height:887}});await flush();await flush();assert.equal(f.pixi().app.stage.children[1].children.filter(x=>x.label==='office-agent:a').length,1)}finally{f.done()}});
test('destroy during deferred Assets.init does not construct or initialize an application',async()=>{const initializing=deferred(),p=fakePixi({init:initializing}),f=fixture({loadPixi:async()=>p});try{await flush();f.scene.destroy();initializing.resolve();await f.scene.readyPromise;assert.equal(p.constructors,0);assert.equal(f.host.children.length,0)}finally{f.done()}});
test('destroy during background load leaves no later stage, ticker, observer, or status work',async()=>{const bg=deferred(),f=fixture({pixi:{loads:{'/assets/office/office-background.png':bg}}});try{await flush();await flush();const p=f.pixi();f.scene.destroy();const count=f.statuses.length;bg.resolve({source:{url:'bg'},frame:{width:887,height:887}});await f.scene.readyPromise;assert.equal(p.app.stage.children.length,0);assert.equal(p.app.ticker.listeners.length,0);assert.equal(f.observers.length,0);assert.equal(f.statuses.length,count)}finally{f.done()}});
test('a rejected travel atlas load is evicted and a later snapshot retries successfully',async()=>{const first=deferred(),second=deferred(),f=fixture({pixi:{loads:{'/assets/office/codex-travel.png':first}}});try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('a')]});await flush();first.reject(Error('temporary atlas failure'));await flush();f.pixi().Assets.load=url=>{f.pixi().loads.push(url);return url.endsWith('codex-travel.png')?second.promise:Promise.resolve({source:{url},frame:{width:887,height:887}})};f.scene.setSnapshot({agents:[agent('a')]});second.resolve({source:{url:'retry'},frame:{width:887,height:887}});await flush();await flush();assert.equal(f.pixi().loads.filter(x=>x.endsWith('codex-travel.png')).length,2);assert.ok(actor(f.pixi(),'a'))}finally{f.done()}});
test('reduced-motion exit retires an exiting child immediately at its final foot pose',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('parent'),agent('child','server','running',{kind:'subagent',parentId:'parent'})]});await f.scene.readyPromise;for(let i=0;i<120;i++)f.pixi().app.ticker.step(64);assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="child"]').dataset.action,'coding');f.scene.setSnapshot({agents:[agent('parent'),agent('child','server','completed',{kind:'subagent',parentId:'parent',updatedAt:'2'})]});await flush();assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="child"]').dataset.action,'exiting');f.scene.setPresentation({reducedMotion:true});assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="child"]'),null);assert.equal(actor(f.pixi(),'child'),undefined)}finally{f.done()}});
test('action Texture views remain bounded across ticker frames and scene destroys only its views',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','server','running',{provider:'claude'})]});await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('a','library','running',{provider:'claude'})]});await flush();for(let i=0;i<120;i++)f.pixi().app.ticker.step(80);const views=f.pixi().views.filter(x=>/claude-(?:seated|travel)\.png$|work-chair-composite\.png$/.test(x.source?.url||''));assert.ok(views.length<=24);assert.ok(views.length>1);f.scene.destroy();assert.ok(views.every(x=>x.destroyed));assert.equal(f.pixi().loads.some(x=>x.endsWith('work-chair-composite.png')),true)}finally{f.done()}});
test('a fixed chair is always seated and the vacant meeting chair is visible only when unassigned',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('chair','library','running',{role:'chair',activity:'coding'}),agent('waiter','library','waiting',{activity:'none'})]});await f.scene.readyPromise;const chair=f.dom.window.document.querySelector('.office-agent[data-id="chair"]'),empty=()=>f.pixi().app.stage.children[1].children.find(x=>x.label==='meeting-chair-empty');assert.equal(chair.dataset.chair,'true');assert.equal(chair.dataset.seated,'true');assert.equal(chair.dataset.action,'coding');assert.ok(['front','front-left','left','back-left','back','back-right','right','front-right'].includes(chair.dataset.facing));assert.equal(f.pixi().loads.filter(x=>x.endsWith('meeting-seats.png')).length,1);assert.equal(empty().visible,false);f.scene.setSnapshot({agents:[agent('waiter','library','waiting',{activity:'none'})]});await flush();assert.equal(empty().visible,true)}finally{f.done()}});

test('chairpeople are larger than peers for both providers and leave a proportionate vacant chair',async()=>{for(const provider of['codex','claude']){const f=fixture({width:800});try{f.scene.setSnapshot({agents:[agent('chair','table','idle',{provider,role:'chair',activity:'none'}),agent('peer','table','idle',{provider,activity:'none'})]});await f.scene.readyPromise;const chair=f.dom.window.document.querySelector('.office-agent[data-id="chair"]'),peer=f.dom.window.document.querySelector('.office-agent[data-id="peer"]'),empty=()=>f.pixi().app.stage.children[1].children.find(x=>x.label==='meeting-chair-empty');assert.equal(chair.dataset.crown,'true');assert.equal(empty().visible,false);assert.ok(Math.abs(parseFloat(chair.style.height)/parseFloat(peer.style.height)-1.18)<1e-6);assert.ok(Number(chair.dataset.actualHeadWidth)>0);f.scene.setSnapshot({agents:[agent('peer','table','idle',{provider,activity:'none'})]});await flush();assert.equal(empty().visible,true);assert.ok(Math.abs(empty().height-48*.95*1.18)<1e-6)}finally{f.done()}}});

test('ordinary vacant meeting chairs use a larger rear frame for diagonal reservations',async()=>{for(const provider of['codex','claude']){const f=fixture({width:1440});try{const members=['a','b','c'].map(id=>agent(id,'table','idle',{sessionId:id,provider,activity:'none'})),seats=meetingReservations(members);f.scene.setPresentation({reducedMotion:true});await f.scene.readyPromise;f.observers[0].callback();await animationFrame();f.scene.setSnapshot({agents:members.map(member=>({...member,zone:'library',state:'running',activity:'coding'}))});await flush();await flush();const chairs=f.pixi().app.stage.children[1].children.filter(x=>x.label==='meeting-chair-decoration'&&x.visible),width=f.pixi().app.screen.width,find=seat=>chairs.find(chair=>Math.abs(chair.x-seat.x*width/100)<.001),backLeft=find(seats.get('a')),backRight=find(seats.get('c'));for(const chair of[backLeft,backRight]){assert.ok(chair,`${provider}: ${chairs.length}`);assert.deepEqual([chair.texture.frame.x,chair.texture.frame.y,chair.texture.frame.width,chair.texture.frame.height],MEETING_SEAT_FRAMES[17]);assert.ok(chair.height>71&&chair.height<73)}assert.ok(backLeft.scale.x>0);assert.ok(backRight.scale.x<0)}finally{f.done()}}});
test('chair composite binds front-right to its authored column for idle blink and talk in both providers',async()=>{for(const provider of['claude','codex']){const f=fixture();try{const chair=()=>f.dom.window.document.querySelector('.office-agent[data-id="chair"]'),asset=OFFICE_COMPOSITE_ASSETS[`${provider}-chair-composite`],assertFrame=index=>{const frame=asset.geometry[index].frame;assert.equal(chair().dataset.facing,'front-right');assert.equal(Number(chair().dataset.pose),index);assert.deepEqual([Number(chair().dataset.frameX),Number(chair().dataset.frameY),Number(chair().dataset.frameWidth),Number(chair().dataset.frameHeight)],frame)};f.scene.setSnapshot({agents:[agent('chair','library','idle',{provider,role:'chair',activity:'none'})]});await f.scene.readyPromise;for(let i=0;i<100&&chair().dataset.blink==='true';i++)f.pixi().app.ticker.step(64);assert.equal(chair().dataset.blink,'false');assertFrame(1);for(let i=0;i<100&&chair().dataset.blink!=='true';i++)f.pixi().app.ticker.step(64);assert.equal(chair().dataset.blink,'true');assertFrame(9);f.scene.setSnapshot({agents:[agent('chair','library','running',{provider,role:'chair',activity:'responding'})]});await flush();for(let i=0;i<100&&Number(chair().dataset.pose)!==17;i++)f.pixi().app.ticker.step(64);assert.equal(chair().dataset.action,'talking');assertFrame(17)}finally{f.done()}}});
test('audience seats bind their authored diagonal columns in both providers',async()=>{const expected=[['back-left',5],['back-left',5],['back-right',3],['front-left',7]];for(const provider of['claude','codex']){const f=fixture();try{
 const ids=expected.map((_,i)=>'p'+i),nodes=()=>ids.map(id=>f.host.querySelector('[data-agent-id="'+id+'"]'));
 const check=(node,index)=>{assert.equal(node.dataset.facing,expected[index][0]);const canonical=provider==='claude'&&index<3;if(canonical){assert.equal(node.dataset.animationEngine,'canonical');assert.equal(node.dataset.bitmapFacing,expected[index][0]);assert.equal(node.dataset.mirror,String(index===2));const frame=CLAUDE_PILOT_TRANSITIONS.clips.meetingRise.frames[Number(node.dataset.frameIndex)].frame;assert.deepEqual(['frameX','frameY','frameWidth','frameHeight'].map(k=>Number(node.dataset[k])),frame)}else{assert.equal(node.dataset.animationEngine,'legacy');assert.equal(Number(node.dataset.pose)%8,expected[index][1]);const frame=OFFICE_COMPOSITE_ASSETS[provider+'-chair-composite'].geometry[Number(node.dataset.pose)].frame;assert.deepEqual(['frameX','frameY','frameWidth','frameHeight'].map(k=>Number(node.dataset[k])),frame)}};
 f.scene.setSnapshot({agents:ids.map(id=>agent(id,'table','idle',{provider,activity:'none'}))});await f.scene.readyPromise;nodes().forEach(check);f.scene.setSnapshot({agents:ids.map(id=>agent(id,'table','running',{provider,activity:'responding'}))});await flush();const seen=ids.map(()=>new Set);for(let i=0;i<100;i++){f.pixi().app.ticker.step(64);nodes().forEach((n,index)=>{check(n,index);seen[index].add(n.dataset.pose);assert.equal(n._agent.state,'running')})}assert.ok(seen.every(x=>x.size>=2));
 }finally{f.done()}}});
test('the crown band stays seated on each provider through idle, blink, speech and resize',async()=>{
 for(const provider of ['claude','codex']){
  const f=fixture({width:620});
  try {
   const chair=agent('chair','table','idle',{role:'chair',provider,activity:'none'});
   f.scene.setSnapshot({agents:[chair]});
   await f.scene.readyPromise;
   const data=f.host.querySelector('[data-id="chair"]').dataset;
   const checkBand=()=>{
    assert.equal(data.crown,'true');
    const width=Number(data.crownWidth),headWidth=Number(data.headWidth),headHeight=Number(data.headHeight);
    const base=Number(data.crownTop)+Number(data.crownHeight);
    const contact=(base-Number(data.headTop))/headHeight;
    const centre=(Number(data.crownLeft)+width/2-Number(data.headLeft))/headWidth;
    assert.ok(width/headWidth>.46 && width/headWidth<.57);
    assert.ok(contact>.075 && contact<.16);
    assert.ok(centre>.40 && centre<.56);
    return Number(data.pose);
   };
   const ticker=f.pixi().app.ticker;
   const idle=new Set();
   for(let i=0;i<110;i++){ticker.step(32);idle.add(checkBand())}
   assert.deepEqual([...idle].sort((a,b)=>a-b),[1,9]);
   Object.defineProperty(f.host,'clientWidth',{configurable:true,value:1440});
   f.observers[0].callback();await animationFrame();
   f.scene.setSnapshot({agents:[{...chair,state:'running',activity:'synthesis'}]});
   await flush();
   const speaking=new Set();
   for(let i=0;i<60;i++){ticker.step(32);speaking.add(checkBand())}
   assert.deepEqual([...speaking].sort((a,b)=>a-b),[1,17]);
  } finally {f.done()}
 }
});

test('only a seated parent chairperson wears the crown',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('chair','library','running',{role:'chair',activity:'responding'}),agent('participant','library','idle'),agent('child','library','idle',{kind:'subagent',parentId:'chair',role:'chair'})]});await f.scene.readyPromise;for(const id of['chair','participant','child'])assert.ok(f.dom.window.document.querySelector(`.office-agent[data-id="${id}"]`));assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="chair"]').dataset.crown,'true');assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="participant"]').dataset.crown,'false');assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="child"]').dataset.crown,'false');f.scene.setSnapshot({agents:[agent('chair','library','running',{role:'participant'}),agent('participant','library','idle')]});await flush();assert.equal(f.dom.window.document.querySelector('.office-agent[data-id="chair"]').dataset.crown,'false')}finally{f.done()}});
test('waiting participants occupy exactly their deterministic seats and preserve identity across reordered snapshots',async()=>{const f=fixture();try{const people=[agent('a','library','waiting',{activity:'none'}),agent('b','library','waiting',{activity:'none'}),agent('c','library','waiting',{activity:'none'})];f.scene.setSnapshot({agents:people});await f.scene.readyPromise;const before=Object.fromEntries(people.map(p=>{const n=f.dom.window.document.querySelector(`.office-agent[data-id="${p.id}"]`);return[p.id,[n.dataset.currentFootx,n.dataset.currentFooty,n.dataset.facing]]}));assert.equal(f.dom.window.document.querySelectorAll('.office-agent[data-seated="true"][data-chair="false"]').length,3);f.scene.setSnapshot({agents:[...people].reverse()});await flush();for(const p of people){const n=f.dom.window.document.querySelector(`.office-agent[data-id="${p.id}"]`);assert.deepEqual([n.dataset.currentFootx,n.dataset.currentFooty,n.dataset.facing],before[p.id])}}finally{f.done()}});
test('a working participant leaves the meeting, walks to a seated station, then returns to the meeting',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await f.scene.readyPromise;const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="a"]');assert.equal(node().dataset.seated,'true');f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await flush();assert.equal(node().dataset.action,'walking');for(let i=0;i<120;i++)f.pixi().app.ticker.step(64);assert.equal(node().dataset.seated,'true');assert.equal(node().dataset.station,'library');assert.equal(node().dataset.action,'coding');f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await flush();assert.equal(node().dataset.action,'walking');for(let i=0;i<120;i++)f.pixi().app.ticker.step(64);assert.equal(node().dataset.seated,'true');assert.equal(node().dataset.station,'');assert.equal(node().dataset.action,'idle');assert.ok(['front','front-left','left','back-left','back','back-right','right','front-right'].includes(node().dataset.facing))}finally{f.done()}});
test('reduced motion settles a returning participant directly into its correct seat and idle pose',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await flush();const node=f.dom.window.document.querySelector('.office-agent[data-id="a"]');assert.equal(node.dataset.action,'walking');f.scene.setPresentation({reducedMotion:true});assert.equal(node.dataset.seated,'true');assert.equal(node.dataset.action,'idle');assert.ok(['front','front-left','left','back-left','back','back-right','right','front-right'].includes(node.dataset.facing));assert.equal(node.dataset.currentFootx,node.dataset.x);assert.equal(node.dataset.currentFooty,node.dataset.y)}finally{f.done()}});
test('seat departures use a static seat ghost before portal-only walking and dock at the destination',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await f.scene.readyPromise;const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="a"]');f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await flush();assert.equal(node().dataset.transition,'undocking');assert.ok(f.pixi().app.stage.children[1].children.some(x=>x.label==='office-seat-ghost:a'));for(let i=0;i<240&&node().dataset.action==='walking';i++)f.pixi().app.ticker.step(33);assert.equal(node().dataset.action,'coding');assert.equal(node().dataset.station,'library')}finally{f.done()}});
test('running responders stay seated and talking while a chair keeps its fixed seat',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('chair','library','running',{role:'chair',activity:'responding'}),agent('speaker','table','running',{activity:'responding'})]});await f.scene.readyPromise;const chair=f.dom.window.document.querySelector('.office-agent[data-id="chair"]'),speaker=f.dom.window.document.querySelector('.office-agent[data-id="speaker"]'),chairFoot=[chair.dataset.currentFootx,chair.dataset.currentFooty];assert.equal(chair.dataset.seated,'true');assert.equal(chair.dataset.action,'talking');assert.equal(speaker.dataset.chair,'false');assert.equal(speaker.dataset.seated,'true');assert.equal(speaker.dataset.action,'talking');f.scene.setSnapshot({agents:[agent('chair','library','running',{role:'chair',activity:'coding'}),agent('speaker','table','running',{activity:'responding'})]});await flush();assert.deepEqual([chair.dataset.currentFootx,chair.dataset.currentFooty],chairFoot);assert.equal(chair.dataset.seated,'true');assert.equal(chair.dataset.action,'coding')}finally{f.done()}});
test('a newly observed Claude worker enters from the door and uses the approved library floor pose',async()=>{const f=fixture();try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('new','library','running',{activity:'reading',provider:'claude'})]});await flush();const node=()=>f.host.querySelector('[data-agent-id="new"]');assert.equal(node().dataset.action,'entering');assert.equal(node().dataset.station,'');for(let i=0;i<300&&node().dataset.transition;i++)f.pixi().app.ticker.step(64);assert.equal(node().dataset.action,'reading');assert.equal(node().dataset.seated,'false');assert.equal(node().dataset.station,'library');assert.deepEqual([Number(node().dataset.currentFootx),Number(node().dataset.currentFooty)],[22,50]);assert.equal(node().dataset.sourceUrl,'/assets/office/claude-sprites.png');assert.equal(node().dataset.animationEngine,'canonical');assert.equal(node().dataset.spriteVisible,'true')}finally{f.done()}});
test('a newly observed idle Claude participant finishes its canonical meeting docking sequence',async()=>{const f=fixture();try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('idle-entry','table','idle',{activity:'none',provider:'claude'})]});await flush();const node=()=>f.host.querySelector('[data-agent-id="idle-entry"]');assert.equal(node().dataset.action,'entering');for(let i=0;i<400&&node().dataset.transition;i++)f.pixi().app.ticker.step(64);assert.equal(node().dataset.seated,'true');assert.equal(node().dataset.action,'idle');assert.equal(node().dataset.transition,'');assert.equal(node().dataset.animationEngine,'canonical')}finally{f.done()}});
test('snapshot removals animate both parent and child to the door and disable their clicks',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('parent'),agent('child','server','running',{kind:'subagent',parentId:'parent'})]});await f.scene.readyPromise;f.scene.setSnapshot({agents:[]});await flush();for(const id of['parent','child']){const node=f.dom.window.document.querySelector(`.office-agent[data-id="${id}"]`);assert.equal(node.dataset.action,'exiting');assert.equal(node.disabled,true)}for(let i=0;i<300&&f.dom.window.document.querySelector('.office-agent');i++)f.pixi().app.ticker.step(64);assert.equal(f.dom.window.document.querySelector('.office-agent'),null)}finally{f.done()}});

test('changing rooms cannot retire a completed parent with the same provider session id',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('same','table','completed',{label:'old room'})]});await f.scene.readyPromise;f.scene.setRoom();f.scene.setSnapshot({agents:[agent('same','table','completed',{label:'new room'})]});await flush();await flush();const node=f.dom.window.document.querySelector('.office-agent[data-id="same"]');assert.ok(node);assert.ok(node.textContent.includes('new room'));assert.equal(node.dataset.state,'completed')}finally{f.done()}});

test('registered work-head width and seat baseline stay stable through frame cycles while station foreground remains in front',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('worker','development','running',{activity:'coding'})]});await f.scene.readyPromise;const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="worker"]');for(let i=0;i<180&&node().dataset.action==='entering';i++)f.pixi().app.ticker.step(64);assert.equal(node().dataset.action,'coding');const live=actor(f.pixi(),'worker'),heads=[],baselines=[];for(let i=0;i<16;i++){f.pixi().app.ticker.step(160);heads.push(Number(node().dataset.registeredHeadWidth));baselines.push(Number(node().dataset.seatBaseline))}assert.ok(heads.every(v=>Math.abs(v-heads[0])<.1));assert.ok(baselines.every(v=>Math.abs(v-baselines[0])<1e-6));assert.equal(node().dataset.spriteAsset,'work-chair-composite');assert.equal(live.children[0].visible,false)}finally{f.done()}});

test('a working parent keeps measured head width close to a seated parent',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','table','waiting',{activity:'none'}),agent('work','development','running',{activity:'coding'}),agent('seat','table','waiting',{activity:'none'})]});await f.scene.readyPromise;const node=id=>f.dom.window.document.querySelector(`.office-agent[data-id="${id}"]`);for(let i=0;i<180&&node('work').dataset.action==='entering';i++)f.pixi().app.ticker.step(64);assert.equal(node('work').dataset.action,'coding');assert.equal(node('seat').dataset.action,'idle');assert.ok(Math.abs(Number(node('work').dataset.registeredHeadWidth)-Number(node('seat').dataset.registeredHeadWidth))<6)}finally{f.done()}});

test('every seated and work pose keeps the actual measured head rectangle and its center registered',async()=>{const f=fixture();try{
 const people=Array.from({length:14},(_,i)=>agent(String(i).padStart(2,'0'),'table','idle',{provider:i%2?'codex':'claude',activity:'none'}));f.scene.setSnapshot({agents:people});await f.scene.readyPromise;
 for(const talking of[false,true]){f.scene.setSnapshot({agents:people.map(a=>({...a,state:talking?'running':'idle',activity:talking?'responding':'none'}))});await flush();const seen=new Set;for(let frame=0;frame<100;frame++){f.pixi().app.ticker.step(64);for(const n of f.host.querySelectorAll('.office-agent')){const live=actor(f.pixi(),n.dataset.id),canonical=n.dataset.animationEngine==='canonical',rig=canonical?live.children.find(c=>c.label==='pilot-sprite:'+n.dataset.id):null,sprite=canonical?rig.children[0]:live.children.find(c=>c.label==='office-body:'+n.dataset.id),index=Number(n.dataset.pose);let g,head;
 if(canonical){const clip=CLAUDE_PILOT_TRANSITIONS.clips[n.dataset.transitionClip];if(clip){g=clip.frames[index];head=g.body||g.head}else if(n.dataset.sourceUrl.endsWith('claude-sprites.png')){g={frame:CLAUDE_SPRITE_ASSET.frames[index]};head=CLAUDE_SPRITE_ASSET.bodies[index]||g.frame}else{g=OFFICE_ACTION_GEOMETRY['claude-travel'][index];head=g.head}}
 else{g=(OFFICE_COMPOSITE_ASSETS[n.dataset.spriteAsset]?.geometry||OFFICE_ACTION_GEOMETRY[n.dataset.spriteAsset])[index];head=g.head}
 assert.ok(g&&head);const tf=sprite.texture.frame;assert.deepEqual([tf.x,tf.y,tf.width,tf.height],g.frame);assert.deepEqual(['frameX','frameY','frameWidth','frameHeight'].map(k=>Number(n.dataset[k])),g.frame);
 const scaleX=sprite.scale.x*(canonical?rig.scale.x:1)*live.scale.x,scaleY=sprite.scale.y*(canonical?rig.scale.y:1)*live.scale.y,ox=(sprite.x||0)+(canonical?(rig.x||0):0),oy=(sprite.y||0)+(canonical?(rig.y||0):0),x=live.x+(head[0]-tf.x-sprite.anchor.x*tf.width)*scaleX+ox*live.scale.x,y=live.y+(head[1]-tf.y-sprite.anchor.y*tf.height)*scaleY+oy*live.scale.y,w=head[2]*Math.abs(scaleX),h=head[3]*Math.abs(scaleY),left=scaleX<0?x-w:x;
 assert.ok(Math.abs(w-Number(n.dataset.actualHeadWidth))<.002,n.dataset.id+' width');assert.ok(Math.abs(h-Number(n.dataset.actualHeadHeight))<.002,n.dataset.id+' height');assert.ok(Math.abs(left-Number(n.dataset.headLeft))<.002,n.dataset.id+' left');assert.ok(Math.abs(y-Number(n.dataset.headTop))<.002,n.dataset.id+' top');seen.add(n.dataset.id);
 }}assert.equal(seen.size,14)}
 }finally{f.done()}});

test('ticker tolerates an actor whose atlas is still pending and resumes after it resolves',async()=>{const atlas=deferred(),f=fixture({pixi:{loads:{'/assets/office/codex-travel.png':atlas}}});try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('late')]});await flush();assert.doesNotThrow(()=>f.pixi().app.ticker.step(16));atlas.resolve({source:{url:'late'},frame:{width:887,height:887}});await flush();await flush();assert.ok(actor(f.pixi(),'late'));f.pixi().app.ticker.step(16);assert.ok(Number(f.dom.window.document.querySelector('canvas').dataset.frame)>0)}finally{f.done()}});

test('Pixi v8 mask detachment never leaves a live renderable with destroyed graphics and stationary ticks allocate none',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await f.scene.readyPromise;for(let i=0;i<180;i++)f.pixi().app.ticker.step(64);const p=f.pixi(),liveMasks=()=>p.renderables.filter(r=>!r.destroyed&&r.mask).map(r=>r.mask);const stableGraphics=p.graphics.length;for(let i=0;i<60;i++)p.app.ticker.step(32);assert.equal(p.graphics.length,stableGraphics);Object.defineProperty(f.host,'clientWidth',{configurable:true,value:720});f.observers[0].callback();await animationFrame();assert.ok(p.graphics.some(g=>g.destroyed));assert.ok(liveMasks().every(mask=>!mask.destroyed));f.scene.destroy();assert.ok(p.renderables.filter(r=>!r.destroyed&&r.mask).every(r=>!r.mask.destroyed))}finally{f.done()}});

test('standing Codex workers use task props on the floor and keep the last pose while unobserved',async()=>{
 const f=fixture();
 try{
  const primary=agent('00-primary','development','running',{sessionId:'primary'});
  const peer=activity=>agent('01-peer','development','running',{sessionId:'peer',activity});
  const push=async a=>{f.scene.setSnapshot({agents:[primary,a]});await f.scene.readyPromise;await flush()};
  const node=()=>f.host.querySelector('[data-id="01-peer"]');
  const draw=()=>f.pixi().app.ticker.step(32);
  let position;
  for(const [activity,pose] of [['coding',4],['reading',3],['terminal',5]]){
   await push(peer(activity));draw();
   const d=node().dataset;
   assert.equal(d.station,'development');
   assert.equal(d.seated,'false');
   assert.equal(d.spriteAsset,'codex-sprites');
   assert.equal(Number(d.pose),pose);
   assert.equal(d.action,activity);
   const foot=[d.currentFootx,d.currentFooty];
   if(position)assert.deepEqual(foot,position);
   position=foot;
   const sprite=actor(f.pixi(),'01-peer').children.find(x=>x.label==='office-body:01-peer');
   assert.equal(sprite.anchor.y,1);
   assert.equal(sprite.y,0);
   assert.equal(sprite.texture.source.url,'/assets/office/codex-sprites.png');
  }
  await push({...peer('none'),state:'unknown',zone:'table'});draw();
  assert.equal(node().dataset.spriteAsset,'codex-sprites');
  assert.equal(Number(node().dataset.pose),5);
  assert.deepEqual([node().dataset.currentFootx,node().dataset.currentFooty],position);
  assert.equal(f.pixi().app.stage.children[1].children.some(x=>x.label==='office-seat-ghost:01-peer'),false);
 }finally{f.done()}
});

test('reduced motion clears undocking and docking ghosts while restoring the live body',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await f.scene.readyPromise;const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="a"]'),ghost=()=>f.pixi().app.stage.children[1].children.some(x=>x.label==='office-seat-ghost:a'),body=()=>actor(f.pixi(),'a').children[1];f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await flush();assert.equal(node().dataset.transition,'undocking');assert.equal(ghost(),true);f.scene.setPresentation({reducedMotion:true});assert.equal(ghost(),false);assert.equal(body().visible,true);assert.equal(actor(f.pixi(),'a').alpha,1);assert.equal(node().style.opacity,'1');f.scene.setPresentation({reducedMotion:false});f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await flush();for(let i=0;i<300&&node().dataset.transition!=='docking';i++)f.pixi().app.ticker.step(32);assert.equal(node().dataset.transition,'docking');assert.equal(ghost(),true);f.scene.setPresentation({reducedMotion:true});assert.equal(ghost(),false);assert.equal(body().visible,true);assert.equal(actor(f.pixi(),'a').alpha,1);assert.equal(node().style.opacity,'1')}finally{f.done()}});

test('an invalid custom station target remains route-blocked without docking away from the old seat',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await f.scene.readyPromise;const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="a"]'),before=[node().dataset.currentFootx,node().dataset.currentFooty,node().dataset.seatX,node().dataset.seatY];f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})],anchors:{library:[101,50]}});await flush();assert.equal(node().dataset.routeBlocked,'true');assert.equal(node().dataset.seated,'true');assert.deepEqual([node().dataset.currentFootx,node().dataset.currentFooty,node().dataset.seatX,node().dataset.seatY],before);assert.equal(f.pixi().app.stage.children[1].children.some(x=>x.label==='office-seat-ghost:a'),false)}finally{f.done()}});

test('meeting occupants do not consume deterministic primary work slots across snapshot reorder',async()=>{const f=fixture();try{const parent=agent('idle-parent','library','waiting',{activity:'none'}),primary=agent('worker-a','library','running',{activity:'coding'}),secondary=agent('worker-b','library','running',{activity:'coding'}),child=agent('00-child','library','running',{activity:'coding',kind:'subagent',parentId:'worker-a'}),node=id=>f.dom.window.document.querySelector(`.office-agent[data-id="${id}"]`),feet=id=>[node(id).dataset.currentFootx,node(id).dataset.currentFooty,node(id).dataset.secondary];f.scene.setSnapshot({agents:[parent,child,secondary,primary]});await f.scene.readyPromise;for(let i=0;i<300;i++)f.pixi().app.ticker.step(64);assert.equal(node('worker-a').dataset.seated,'true');assert.equal(node('worker-a').dataset.secondary,'false');assert.equal(node('worker-b').dataset.seated,'false');assert.equal(node('worker-b').dataset.secondary,'true');assert.equal(node('00-child').dataset.seated,'false');assert.equal(node('00-child').dataset.secondary,'true');const before={primary:feet('worker-a'),secondary:feet('worker-b'),child:feet('00-child')};f.scene.setSnapshot({agents:[primary,parent,secondary,child]});await flush();for(let i=0;i<20;i++)f.pixi().app.ticker.step(64);assert.deepEqual(feet('worker-a'),before.primary);assert.deepEqual(feet('worker-b'),before.secondary);assert.deepEqual(feet('00-child'),before.child)}finally{f.done()}});

test('entry walking keeps its sprite visible and reroutes from the actual foot without a phantom ghost',async()=>{const f=fixture();try{await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('entry','library','running',{activity:'coding'})]});await flush();const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="entry"]'),body=()=>actor(f.pixi(),'entry').children[1];f.pixi().app.ticker.step(64);assert.equal(node().dataset.action,'entering');assert.equal(node().dataset.spriteVisible,'true');assert.equal(body().visible,true);const before=[node().dataset.currentFootx,node().dataset.currentFooty];f.scene.setSnapshot({agents:[agent('entry','server','running',{activity:'coding'})]});await flush();assert.deepEqual([node().dataset.currentFootx,node().dataset.currentFooty],before);assert.notEqual(node().dataset.transition,'undocking');assert.equal(node().dataset.spriteVisible,'true');assert.equal(body().visible,true);assert.equal(f.pixi().app.stage.children[1].children.some(x=>x.label==='office-seat-ghost:entry'),false)}finally{f.done()}});

test('secondary-to-primary station walking keeps its sprite visible',async()=>{const f=fixture();try{const primary=agent('a','library','running',{activity:'coding'}),secondary=agent('b','library','running',{activity:'coding'});f.scene.setSnapshot({agents:[primary,secondary]});await f.scene.readyPromise;for(let i=0;i<300;i++)f.pixi().app.ticker.step(64);const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="b"]'),body=()=>actor(f.pixi(),'b').children[1];assert.equal(node().dataset.secondary,'true');f.scene.setSnapshot({agents:[secondary]});await flush();assert.equal(node().dataset.action,'walking');assert.equal(node().dataset.spriteVisible,'true');assert.equal(body().visible,true);assert.notEqual(node().dataset.transition,'undocking')}finally{f.done()}});

test('a departing reserved seat has exactly one chair representation until its ghost clears',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await f.scene.readyPromise;f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await flush();const children=()=>f.pixi().app.stage.children[1].children,ghost=children().find(x=>x.label==='office-seat-ghost:a'),atGhost=()=>children().filter(x=>(x.label==='office-seat-ghost:a'||x.label==='meeting-chair-decoration')&&x.visible!==false&&Math.abs(x.x-ghost.x)<.01&&Math.abs(x.y-ghost.y)<.01);assert.ok(ghost);assert.equal(atGhost().length,1);for(let i=0;i<4;i++)f.pixi().app.ticker.step(64);assert.equal(children().some(x=>x.label==='office-seat-ghost:a'),false);assert.equal(children().filter(x=>x.label==='meeting-chair-decoration'&&x.visible!==false&&Math.abs(x.x-ghost.x)<.01&&Math.abs(x.y-ghost.y)<.01).length,1)}finally{f.done()}});

test('a working chairperson at the table does not hide the vacant library work chair',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('chair','library','running',{role:'chair',activity:'coding'})]});await f.scene.readyPromise;const empty=f.pixi().app.stage.children[1].children.find(x=>x.label==='work-chair-empty:library');assert.equal(empty.visible,true)}finally{f.done()}});

test('docking crossfade starts its target ghost at zero alpha while the source body remains visible',async()=>{const f=fixture();try{f.scene.setSnapshot({agents:[agent('a','library','running',{activity:'coding'})]});await f.scene.readyPromise;for(let i=0;i<300;i++)f.pixi().app.ticker.step(64);f.scene.setSnapshot({agents:[agent('a','library','waiting',{activity:'none'})]});await flush();const node=()=>f.dom.window.document.querySelector('.office-agent[data-id="a"]');for(let i=0;i<300&&node().dataset.transition!=='docking';i++)f.pixi().app.ticker.step(32);const ghost=f.pixi().app.stage.children[1].children.find(x=>x.label==='office-seat-ghost:a'),body=actor(f.pixi(),'a').children[1];assert.equal(node().dataset.transition,'docking');assert.equal(ghost.alpha,0);assert.equal(body.visible,true);f.pixi().app.ticker.step(32);assert.ok(ghost.alpha>0);assert.ok(actor(f.pixi(),'a').alpha<1)}finally{f.done()}});


test('a completed parent without an observation timestamp is not mistaken for a retired agent',async()=>{const f=fixture();try{const parent=agent('completed-parent','table','completed',{updatedAt:undefined,activity:'none'});f.scene.setSnapshot({agents:[parent]});await f.scene.readyPromise;const node=f.dom.window.document.querySelector('[data-id="completed-parent"]');assert.ok(node);assert.equal(node.dataset.seated,'true');assert.equal(node.dataset.state,'completed')}finally{f.done()}});

test('observed five parents and nine unknown children keep distinct places and an attached crown at narrow and wide sizes',async()=>{for(const width of[570,1200]){const f=fixture({width});try{const names=['나린','준호','유리아','알렉스'],parents=[agent('chair','table','unknown',{provider:'claude',role:'chair',label:'다은',activity:'none'}),...names.map((label,index)=>agent(`p${index}`,'table','completed',{provider:'claude',label,activity:'none'}))],children=Array.from({length:9},(_,index)=>agent(`child-${index}`,'table','unknown',{provider:'claude',kind:'subagent',parentId:index<7?'p0':'p1',activity:'none'}));f.scene.setSnapshot({agents:[...parents,...children]});await f.scene.readyPromise;f.observers[0].callback();await new Promise(resolve=>f.dom.window.requestAnimationFrame(resolve));const nodes=[...f.dom.window.document.querySelectorAll('.office-agent')],helpers=nodes.filter(n=>n.dataset.kind==='subagent'),chair=nodes.find(n=>n.dataset.id==='chair');assert.equal(nodes.length,14);assert.equal(helpers.length,9);assert.equal(nodes.filter(n=>n.dataset.seated==='true').length,5);assert.equal(nodes.filter(n=>n.dataset.crown==='true').length,1);assert.equal(chair.dataset.facing,'front-right');assert.deepEqual([Number(chair.dataset.seatX),Number(chair.dataset.seatY)],[45,71]);const bandDepth=Number(chair.dataset.crownBaseGap)/Number(chair.dataset.headHeight);assert.ok(bandDepth>.075&&bandDepth<.16);const crownCenter=Number(chair.dataset.crownLeft)+Number(chair.dataset.crownWidth)/2;assert.ok(crownCenter>=Number(chair.dataset.headLeft)&&crownCenter<=Number(chair.dataset.headLeft)+Number(chair.dataset.headWidth));assert.equal(new Set(nodes.map(n=>`${n.dataset.currentFootx},${n.dataset.currentFooty}`)).size,14);for(const node of helpers){assert.equal(node.dataset.state,'unknown');assert.equal(node.dataset.support,'true');assert.equal(node.dataset.seated,'false');assert.ok(node.textContent.includes(node.dataset.parentId==='p0'?'나린·':'준호·'));if(Number(node.dataset.currentFootx)<37)assert.ok(Number(node.dataset.headLeft)>width*.194)}for(let i=0;i<nodes.length;i++)for(let j=i+1;j<nodes.length;j++){const a=nodes[i].dataset,b=nodes[j].dataset,dx=Math.max(0,Math.min(+a.headLeft + +a.headWidth,+b.headLeft + +b.headWidth)-Math.max(+a.headLeft,+b.headLeft)),dy=Math.max(0,Math.min(+a.headTop + +a.headHeight,+b.headTop + +b.headHeight)-Math.max(+a.headTop,+b.headTop));assert.ok(dx*dy/Math.min(a.headWidth*a.headHeight,b.headWidth*b.headHeight)<.1,`${a.id}/${b.id} heads intersect`)} }finally{f.done()}}});

test('canonical development bridge preserves contact anchors and freezes unknown while peers continue',async()=>{const f=fixture();try{
 const p=agent('opaque-claude','table','idle',{provider:'claude',activity:'none'}),peer=agent('opaque-peer','table','idle',{activity:'none'});f.scene.setSnapshot({agents:[p,peer]});await f.scene.readyPromise;const node=id=>f.host.querySelector('[data-agent-id="'+id+'"]');f.scene.setSnapshot({agents:[{...p,state:'running',zone:'development',activity:'coding'},peer]});await flush();const phases=new Set;for(let i=0;i<500;i++){f.pixi().app.ticker.step(32);phases.add(node(p.id).dataset.transition);if(node(p.id).dataset.transition==='canonicalSeatTurn')break}assert.ok(phases.has('canonicalMeetingRise'));assert.ok(phases.has('canonicalApproach'));assert.equal(node(p.id).dataset.transition,'canonicalSeatTurn');assert.deepEqual([Number(node(p.id).dataset.currentFootx),Number(node(p.id).dataset.currentFooty)],[59.45,43.14]);
 f.scene.setSnapshot({agents:[{...p,state:'unknown',zone:'table',activity:'none'},peer]});await flush();const frozen={x:node(p.id).dataset.currentFootx,y:node(p.id).dataset.currentFooty,frame:node(p.id).dataset.frameIndex};for(let i=0;i<30;i++)f.pixi().app.ticker.step(64);assert.deepEqual({x:node(p.id).dataset.currentFootx,y:node(p.id).dataset.currentFooty,frame:node(p.id).dataset.frameIndex},frozen);
 f.scene.setSnapshot({agents:[{...p,state:'running',zone:'development',activity:'coding'},peer]});await flush();for(let i=0;i<100&&node(p.id).dataset.transition;i++)f.pixi().app.ticker.step(32);assert.equal(node(p.id).dataset.seated,'true');assert.equal(node(p.id).dataset.transitionClip,'typing');assert.equal(node(p.id)._agent.id,p.id);
 }finally{f.done()}});

test('canonical contact interrupt finishes its unsafe bridge before returning to the meeting',async()=>{const f=fixture();try{
 const p=agent('contact-parent','table','idle',{provider:'claude',activity:'none'}),node=()=>f.host.querySelector('[data-agent-id="contact-parent"]');f.scene.setSnapshot({agents:[p]});await f.scene.readyPromise;f.scene.setSnapshot({agents:[{...p,state:'running',activity:'coding',zone:'development'}]});await flush();for(let i=0;i<600&&node().dataset.transition!=='canonicalSeatTurn';i++)f.pixi().app.ticker.step(32);assert.equal(node().dataset.transition,'canonicalSeatTurn');const contact=[node().dataset.currentFootx,node().dataset.currentFooty];f.scene.setSnapshot({agents:[{...p,state:'completed',activity:'none',zone:'table'}]});await flush();assert.deepEqual([node().dataset.currentFootx,node().dataset.currentFooty],contact);
 const {canStand,segmentClear}=await import('../apps/desktop/office-scene-space.js');let previous=null,walks=0;for(let i=0;i<1500;i++){f.pixi().app.ticker.step(32);const d=node().dataset,point={x:Number(d.currentFootx),y:Number(d.currentFooty)};if(d.transition==='walking'){assert.equal(canStand(point),true);if(previous)assert.equal(segmentClear(previous,point),true);previous=point;walks++;}else previous=null;if(!d.transition&&d.seated==='true')break}assert.ok(walks>10);assert.deepEqual([Number(node().dataset.currentFootx),Number(node().dataset.currentFooty)],[64,86]);assert.equal(node()._agent.state,'completed');
 }finally{f.done()}});
test('joining participant retains the seats of existing opaque participants',async()=>{const f=fixture();try{
 const a=agent('opaque-b','table','idle',{activity:'none'}),b=agent('opaque-c','table','idle',{activity:'none'}),node=id=>f.host.querySelector('[data-agent-id="'+id+'"]');f.scene.setPresentation({reducedMotion:true});f.scene.setSnapshot({agents:[a,b]});await f.scene.readyPromise;const before=[a,b].map(a=>[node(a.id).dataset.currentFootx,node(a.id).dataset.currentFooty]);f.scene.setSnapshot({agents:[agent('opaque-a','table','idle',{activity:'none'}),b,a]});await flush();assert.deepEqual([a,b].map(a=>[node(a.id).dataset.currentFootx,node(a.id).dataset.currentFooty]),before);assert.equal(new Set([...f.host.querySelectorAll('.office-agent')].map(n=>n.dataset.seatX+','+n.dataset.seatY)).size,3);
 }finally{f.done()}});
test('older rotated runtime observation cannot roll a stable session backwards',async()=>{const f=fixture();try{
 const a=agent('runtime-a','table','completed',{sessionId:'stable-real-session',activity:'none',updatedAt:'2026-11-18T10:01:00Z'});f.scene.setSnapshot({agents:[a]});await f.scene.readyPromise;f.scene.setSnapshot({agents:[{...a,id:'runtime-b',state:'running',zone:'development',activity:'coding',updatedAt:'2026-11-18T10:00:00Z'}]});await flush();assert.equal(f.host.querySelectorAll('.office-agent').length,1);const n=f.host.querySelector('.office-agent');assert.equal(n._agent.id,'runtime-a');assert.equal(n._agent.state,'completed');assert.equal(n._agent.sessionId,'stable-real-session');
 }finally{f.done()}});

for (const provider of ['codex', 'claude']) {
 test(`doorway opacity follows the ${provider} helper through entry and exit`, async () => {
  const f = fixture();
  const parent = agent('parent', 'development', 'running', {sessionId:'parent'});
  const child = agent('child', 'library', 'running', {kind:'subagent', provider, parentId:parent.id, activity:'reading'});
  const node = () => f.host.querySelector('[data-id="child"]');
  const publish = async agents => {
   f.scene.setSnapshot({agents});
   await f.scene.readyPromise;
   await flush();
  };
  const checkDoorway = phase => {
   const alphas = [];
   for (let frame = 0; frame < 700 && node(); frame++) {
    f.pixi().app.ticker.step(32);
    if (!node()) break;
    const d = node().dataset;
    if (d.action !== phase) break;
    if (d.transition !== 'walking') continue;
    const distance = Math.hypot((Number(d.currentFootx) - 15) * 2.6, Number(d.currentFooty) - 80);
    const expected = Math.min(1, distance / 7);
    const alpha = actor(f.pixi(), child.id).alpha;
    assert.ok(Math.abs(alpha - expected) < 0.001, `${phase} alpha ${alpha} at door distance ${distance}`);
    assert.ok(Math.abs(Number(node().style.opacity) - alpha) < 0.001);
    if (alpha > 0 && alpha < 1) alphas.push(alpha);
   }
   assert.ok(alphas.length >= 3);
   assert.ok(phase === 'entering' ? alphas[0] < alphas.at(-1) : alphas[0] > alphas.at(-1));
  };
  try {
   await publish([parent]);
   await publish([parent, child]);
   assert.equal(node().dataset.action, 'entering');
   checkDoorway('entering');
   assert.equal(actor(f.pixi(), child.id).alpha, 1);
   await publish([parent]);
   assert.equal(node().dataset.action, 'exiting');
   checkDoorway('exiting');
   assert.equal(node(), null);
   assert.equal(actor(f.pixi(), child.id), undefined);
  } finally { f.done(); }
 });
}

for (const [provider, observedState] of [['claude','unknown'], ['codex','failed']]) {
 test(`an omitted ${observedState} ${provider} helper exits from its actual position`, async () => {
  const f = fixture();
  const parent = agent('parent', 'table', 'waiting', {sessionId:'parent', activity:'none'});
  const child = agent('child', 'development', 'running', {kind:'subagent', provider, parentId:parent.id});
  const node = () => f.host.querySelector('[data-id="child"]');
  const position = () => [node().dataset.currentFootx, node().dataset.currentFooty];
  const publish = async agents => {
   f.scene.setSnapshot({agents});
   await f.scene.readyPromise;
   await flush();
  };
  try {
   await publish([parent, child]);
   if (provider === 'codex') {
    assert.equal(node().dataset.seated, 'true');
    const {canStand} = await import('../apps/desktop/office-scene-space.js');
    assert.equal(canStand({x:Number(position()[0]), y:Number(position()[1])}), false);
   }
   const unknown = {...child, state:observedState, activity:'none', zone:'table'};
   await publish([parent, unknown]);
   const frozen = position();
   const frame = [node().dataset.frameX, node().dataset.frameY];
   for (let i = 0; i < 40; i++) f.pixi().app.ticker.step(32);
   assert.deepEqual(position(), frozen);
   assert.deepEqual([node().dataset.frameX, node().dataset.frameY], frame);
   assert.equal(node().dataset.state, observedState);
   assert.equal(node().disabled, false);
   await publish([parent]);
   if (provider === 'claude') {
    f.pixi().app.ticker.step(32);
    assert.notDeepEqual(position(), frozen);
    await publish([parent, unknown]);
    const returned = position();
    for (let i = 0; i < 40; i++) f.pixi().app.ticker.step(32);
    assert.deepEqual(position(), returned);
    assert.equal(node().dataset.state, observedState);
    assert.equal(node().disabled, false);
    await publish([parent]);
   }
   const frames = new Set();
   let moved = false;
   for (let i = 0; i < 700 && node(); i++) {
    const before = position().map(Number);
    f.pixi().app.ticker.step(32);
    if (!node()) break;
    assert.equal(node().disabled, true);
    if (node().dataset.transition !== 'walking') continue;
    const d = node().dataset;
    assert.equal(d.action, 'exiting');
    if (provider === 'claude') {
     assert.equal(d.animationPhase, 'exiting');
     const after = position().map(Number);
     if (after.some((value,index) => value !== before[index])) {
      assert.equal(d.facing, facingForMovement({x:before[0],y:before[1]}, {x:after[0],y:after[1]}));
     }
    }
    frames.add(d.frameX + ',' + d.frameY);
    moved ||= position().some((v,index) => v !== frozen[index]);
   }
   assert.ok(moved);
   assert.ok(frames.size > 1);
   assert.equal(node(), null);
   assert.equal(actor(f.pixi(), child.id), undefined);
  } finally { f.done(); }
 });
}
