import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotSpriteChoice,createOfficeDevelopmentSprite,pilotTransitionUrls} from '../apps/desktop/office-development-sprites.js';
import {CLAUDE_PILOT_TRANSITIONS} from '../apps/desktop/office-pilot-transitions.js';

test('interaction picks state their fixed chair ownership and shared endpoints stay on the floor',()=>{
 assert.deepEqual(pilotSpriteChoice({phase:'seated',seat:'meeting',seatMix:1,facing:'back-left'}),{kind:'transition',clip:'meetingRise',index:0,reverse:false,mirror:false,anchorMode:'meeting',chairSeat:'meeting'});
 for(const actor of [{phase:'standing',seat:'meeting',phaseProgress:.99},{phase:'sitting',seat:'meeting',phaseProgress:0}])assert.deepEqual(pilotSpriteChoice(actor),{kind:'transition',clip:'neutralBackRight',index:0,reverse:false,mirror:true,anchorMode:'floor',chairSeat:null});
 for(const actor of [{phase:'standing',seat:'development',phaseProgress:.99},{phase:'sitting',seat:'development',phaseProgress:0}])assert.deepEqual(pilotSpriteChoice(actor),{kind:'transition',clip:'neutralBackRight',index:0,reverse:false,mirror:false,anchorMode:'floor',chairSeat:null});
 assert.deepEqual(pilotSpriteChoice({phase:'working',seat:'development',observedState:'running'},0),{kind:'transition',clip:'typing',index:0,reverse:false,mirror:false,anchorMode:'development',chairSeat:'development'});
});

test('floor movement uses only canonical front/back walks and correct back-left mirroring',()=>{
 const front=pilotSpriteChoice({phase:'walking',facing:'front-right',walkDistance:8});
 assert.equal(front.clip,'frontWalk');assert.equal(front.anchorMode,'floor');assert.equal(front.chairSeat,null);
 const rear=pilotSpriteChoice({phase:'walking',facing:'back-left',walkDistance:8});
 assert.equal(rear.clip,'backWalk');assert.equal(rear.mirror,true);
 const approach=pilotSpriteChoice({phase:'approachingSeat',phaseProgress:.5,facing:'back-left'});
 assert.equal(approach.clip,'backWalk');assert.ok([1,2].includes(approach.index));assert.equal(approach.chairSeat,null);assert.equal(approach.mirror,true);
 const leave=pilotSpriteChoice({phase:'leavingSeat',phaseProgress:.5,facing:'front-right'});assert.equal(leave.reverse,false);assert.equal(leave.clip,'frontWalk');
});

test('helper semantic poses reserve entry props and do not turn coding into a book',()=>{
 const bag=pilotSpriteChoice({kind:'subagent',phase:'entering',entryProp:'briefcase',facing:'back-left',walkDistance:8});
 assert.equal(bag.clip,'rearBriefcaseWalk');assert.equal(bag.index,2);assert.equal(bag.mirror,true);assert.equal(bag.prop,'briefcase');
 const file=pilotSpriteChoice({kind:'subagent',phase:'entering',entryProp:'fileFolder',walkDistance:8});
 assert.deepEqual([file.row,file.column,file.prop],[2,2,'fileFolder']);
 const coding=pilotSpriteChoice({kind:'subagent',phase:'localWork',visualTask:'coding'});
 assert.deepEqual([coding.row,coding.column],[1,0]);
 const research=pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'research',helperStage:'collecting'});
 assert.deepEqual([research.row,research.column],[0,3]);
});

function spriteRuntime(){
 const views=[];
 class Container {constructor(){this.children=[]}addChild(child){this.children.push(child)}destroy(){this.destroyed=true}}
 class Texture {static EMPTY={empty:true};constructor(options){Object.assign(this,options);views.push(this)}destroy(){this.destroyed=true}}
 class Sprite {constructor(texture){this.texture=texture;this.anchor={set:(x,y)=>this.origin={x,y}};this.scale={set:(x,y)=>this.sizeScale={x,y}}}}
 class Rectangle {constructor(x,y,width,height){Object.assign(this,{x,y,width,height})}}
 const atlas={source:{shared:true}},atlases=new Proxy({}, {get:()=>atlas});return {P:{Container,Texture,Sprite,Rectangle},atlases,views};
}

test('player registers clip nominal body height, keeps texture cache bounded, and records actual pick',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'parent',atlases:env.atlases});
 const actor={phase:'working',seat:'development',seatMix:1,observedState:'running',facing:'back-right'};
 for(let n=0;n<120;n++)player.update(actor,n*180);
 assert.equal(player.root.children[0].sizeScale.y,52/130);
 assert.equal(env.views.length,4);
 assert.equal(player.root._sourceURL,'/assets/office/claude-canonical-bridge-v6.png');
 assert.equal(player.root._pick.chairSeat,'development');
 assert.equal(player.root._bodyBounds.registeredHeight,52);
 player.destroy();assert.ok(env.views.every(view=>view.destroyed));
});

test('freeze preserves an already rendered whole bitmap while first unknown chooses a neutral bitmap',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'parent',atlases:env.atlases});
 player.update({phase:'working',seat:'development',seatMix:1,observedState:'running'},180);
 const rendered=player.root.children[0].texture;
 player.update({phase:'finishing',seat:'development',observedState:'completed'},40000);
 assert.equal(player.root.children[0].texture,rendered);
 const unknown=createOfficeDevelopmentSprite(env.P,{id:'unknown',atlases:env.atlases});
 unknown.update({phase:'hold',observedState:'unknown',facing:'back-right'},0);
 assert.notEqual(unknown.root.children[0].texture,env.P.Texture.EMPTY);
 unknown.destroy();player.destroy();
});

test('all three interaction handoffs render the actual shared neutral frame and walks restart on frame zero',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'parent',atlases:env.atlases});
 for(const actor of [
  {phase:'standing',seat:'meeting',phaseProgress:.99,facing:'back-left'},
  {phase:'sitting',seat:'meeting',phaseProgress:0,facing:'back-left'},
  {phase:'standing',seat:'development',phaseProgress:.99,facing:'back-right'},
  {phase:'sitting',seat:'development',phaseProgress:0,facing:'back-right'}
 ]){player.update(actor,0);assert.equal(player.root._pick.clip,'neutralBackRight');assert.equal(player.root._bodyBounds.index,0);assert.equal(player.root._sourceURL,'/assets/office/claude-canonical-bridge-v6.png')}
 player.update({phase:'walking',facing:'back-right',walkDistance:91},0);
 assert.equal(player.root._bodyBounds.index,0);
 player.destroy();
});

test('chair transition reverse is applied to the rendered frame in every direction',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'parent',atlases:env.atlases});
 const actual=(phase,seat,progress)=>{player.update({phase,seat,phaseProgress:progress,facing:'back-right'},0);return [player.root._pick.clip,player.root._pick.actualIndex]};
 assert.deepEqual(actual('standing','meeting',0),['meetingRise',0]);
 assert.deepEqual(actual('standing','meeting',.4),['meetingRise',2]);
 assert.deepEqual(actual('standing','meeting',.8),['meetingRise',4]);
 assert.deepEqual(actual('sitting','meeting',.2),['meetingRise',3]);
 assert.deepEqual(actual('sitting','meeting',.4),['meetingRise',2]);
 assert.deepEqual(actual('sitting','meeting',.99),['meetingRise',0]);
 assert.deepEqual(actual('standing','development',0),['developmentSit',5]);
 assert.deepEqual(actual('standing','development',.4),['developmentSit',3]);
 assert.deepEqual(actual('standing','development',.8),['developmentSit',1]);
 assert.deepEqual(actual('sitting','development',.2),['developmentSit',1]);
 assert.deepEqual(actual('sitting','development',.4),['developmentSit',2]);
 assert.deepEqual(actual('sitting','development',.99),['developmentSit',5]);
 player.destroy();
});

test('task movement uses a walk while books are limited to collecting task work',()=>{
 assert.equal(pilotSpriteChoice({kind:'subagent',phase:'taskMoving',visualTask:'research',facing:'back-right'}).clip,'backWalk');
 assert.equal(pilotSpriteChoice({kind:'subagent',phase:'localWork',visualTask:'research',helperStage:'collecting',facing:'back-right'}).clip,'neutralBackRight');
 assert.deepEqual([pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'research',helperStage:'collecting'}).row,pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'research',helperStage:'collecting'}).column],[0,3]);
 assert.deepEqual([pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'terminal'}).row,pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'terminal'}).column],[1,1]);
 assert.deepEqual([pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'coding'}).row,pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'coding'}).column],[1,0]);
 const delivery=pilotSpriteChoice({kind:'subagent',phase:'taskMoving',visualTask:'research',helperStage:'delivering',walkDistance:11});
 assert.deepEqual([delivery.asset,delivery.row,delivery.column,delivery.prop],['claude-travel',2,3,'fileFolder']);
 const stationaryDelivery=pilotSpriteChoice({kind:'subagent',phase:'taskWork',visualTask:'research',helperStage:'delivering'});
 assert.deepEqual([stationaryDelivery.asset,stationaryDelivery.row,stationaryDelivery.column],['claude-travel',2,0]);
});

test('canonical sources include bridges, front walk, classic helper and entry atlas',()=>{
 const urls=pilotTransitionUrls();
 assert.ok(urls.includes('/assets/office/claude-canonical-bridge-v6.png'));
 assert.ok(urls.includes('/assets/office/claude-canonical-front-v5.png'));
 assert.ok(urls.includes('/assets/office/claude-sprites.png'));
 assert.ok(urls.includes('/assets/office/claude-travel.png'));
});

test('switching clips on one atlas selects the actual raster rectangle, not a same-index cached clip',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'handoff',atlases:env.atlases});
 const states=[
  [{phase:'seated',seat:'meeting'},[32,89,164,217]],
  [{phase:'standing',seat:'meeting',phaseProgress:.99},[867,700,144,177]],
  [{phase:'walking',facing:'back-right',walkDistance:0},[37,699,139,179]],
  [{phase:'sitting',seat:'development',phaseProgress:0},[867,700,144,177]],
  [{phase:'sitting',seat:'development',phaseProgress:.2},[221,428,189,166]],
  [{phase:'working',seat:'development'},[17,985,167,210]]
 ];
 for(const [actor,rect]of states){player.update(actor,0);const f=player.root.children[0].texture.frame;assert.deepEqual([f.x,f.y,f.width,f.height],rect,JSON.stringify(actor))}
 player.destroy();
});


test('both diagonal rear headings use the same canonical neutral with the correct mirroring',()=>{
 for(const facing of ['back-left','back-right']){const p=pilotSpriteChoice({phase:'aligning',facing});assert.equal(p.clip,'neutralBackRight');assert.equal(p.mirror,facing==='back-left')}
});

test('a reduced-motion development seat keeps the complete seated work raster',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{atlases:env.atlases});player.update({phase:'seated',seat:'development',facing:'back-right'},0);
 assert.equal(player.root._pick.chairSeat,'development');assert.equal(player.root._pick.anchorMode,'development');const f=player.root.children[0].texture.frame;assert.deepEqual([f.x,f.y,f.width,f.height],[17,985,167,210]);player.destroy();
});

test('the authored left profile is mirrored only for a right-facing turn',()=>{
 assert.equal(pilotSpriteChoice({phase:'aligning',facing:'left'}).mirror,false);assert.equal(pilotSpriteChoice({phase:'aligning',facing:'right'}).mirror,true);
});

const headingCases=[
 ['right',1,0,'frontWalk',false,'front-right'],['front-right',1,1,'frontWalk',false,'front-right'],['front',0,1,'frontWalk',false,'front-right'],['front-left',-1,1,'frontWalk',true,'front-left'],
 ['left',-1,0,'frontWalk',true,'front-left'],['back-left',-1,-1,'backWalk',true,'back-left'],['back',0,-1,'backWalk',false,'back-right'],['back-right',1,-1,'backWalk',false,'back-right']
];
test('actual walking texture and signed sprite scale agree with every travel heading',()=>{
 const vectors={'front-right':[1,1],'front-left':[-1,1],'back-right':[1,-1],'back-left':[-1,-1]};
 for(const phase of ['walking','exiting','localMoving','taskMoving'])for(const [facing,dx,dy,clip,mirror,visible]of headingCases){
  const env=spriteRuntime(),p=createOfficeDevelopmentSprite(env.P,{atlases:env.atlases});p.update({kind:'subagent',phase,facing,walkDistance:0},0);const f=p.root.children[0].texture.frame,expected=CLAUDE_PILOT_TRANSITIONS.clips[clip].frames[0].frame;
  assert.deepEqual([f.x,f.y,f.width,f.height],expected,phase+':'+facing);assert.equal(p.root.children[0].sizeScale.x<0,mirror);assert.equal(p.root._bitmapFacing,visible);const v=vectors[visible];assert.ok(dx*v[0]+dy*v[1]>0,'bitmap cannot look against displacement');p.destroy();
 }
});
test('carried entry and research delivery resolve real rear or mirrored front bitmaps',()=>{
 for(const prop of ['briefcase','fileFolder'])for(const [facing,,,plainClip,mirror]of headingCases){
  const env=spriteRuntime(),p=createOfficeDevelopmentSprite(env.P,{atlases:env.atlases});
  p.update({kind:'subagent',phase:'entering',facing,entryProp:prop,walkDistance:0},0);const pick=p.root._pick;
  if(plainClip==='backWalk'){const clip=prop==='briefcase'?'rearBriefcaseWalk':'rearFileFolderWalk';assert.equal(pick.clip,clip);assert.equal(p.root._sourceURL,prop==='fileFolder'?'/assets/office/claude-document-rear-v2.png':'/assets/office/claude-carry-rear-v1.png');const f=p.root.children[0].texture.frame;assert.deepEqual([f.x,f.y,f.width,f.height],CLAUDE_PILOT_TRANSITIONS.clips[clip].frames[0].frame)}else{assert.equal(pick.asset,'claude-travel');assert.equal(pick.row,prop==='fileFolder'?2:0)}
  assert.equal(p.root.children[0].sizeScale.x<0,mirror);p.destroy();
 }
 const back=pilotSpriteChoice({kind:'subagent',phase:'taskMoving',facing:'back-left',visualTask:'research',helperStage:'delivering',walkDistance:8});assert.equal(back.clip,'rearFileFolderWalk');assert.equal(back.mirror,true);
});
test('front-right neutral uses the inspected right-facing frame from the front sheet',()=>{
 const env=spriteRuntime(),p=createOfficeDevelopmentSprite(env.P,{atlases:env.atlases});p.update({phase:'exitAligning',facing:'front-right'},0);assert.equal(p.root._sourceURL,'/assets/office/claude-canonical-front-v5.png');const f=p.root.children[0].texture.frame;assert.deepEqual([f.x,f.y,f.width,f.height],[866,700,145,178]);p.destroy();
});

test('front carried poses use one full-body scale even when the document hides orange lobes',()=>{
 const env=spriteRuntime(),p=createOfficeDevelopmentSprite(env.P,{atlases:env.atlases});
 for(const prop of ['briefcase','fileFolder'])for(const distance of [0,4,8,12]){p.update({kind:'subagent',phase:'entering',facing:'front-right',entryProp:prop,walkDistance:distance},0);assert.equal(p.root.children[0].sizeScale.y,52/194);assert.equal(p.root._bodyBounds.sourceBodyHeight,194)}p.destroy();
});

test('floor work parents use complete activity sprites without acquiring a workstation chair',()=>{
 for(const [task,row,column]of [['coding',1,0],['research',0,3],['terminal',1,1]]){const p=pilotSpriteChoice({kind:'session',phase:'working',seat:'development',workSeated:false,visualTask:task});assert.equal(p.kind,'sprites');assert.equal(p.row,row);assert.equal(p.column,column);assert.equal(p.chairSeat,null);assert.equal(p.anchorMode,'floor')}
});
test('mirrored meeting seats keep the whole chair and floor handoff direction consistent',()=>{
 const seated=pilotSpriteChoice({phase:'seated',seat:'meeting',meetingMirror:true});assert.equal(seated.mirror,true);assert.equal(seated.chairSeat,'meeting');
 const rise=pilotSpriteChoice({phase:'standing',seat:'meeting',meetingMirror:true,phaseProgress:.99});assert.equal(rise.clip,'neutralBackRight');assert.equal(rise.mirror,false);assert.equal(rise.chairSeat,null);
 const sit=pilotSpriteChoice({phase:'sitting',seat:'meeting',meetingMirror:true,phaseProgress:0});assert.equal(sit.mirror,false);
});
