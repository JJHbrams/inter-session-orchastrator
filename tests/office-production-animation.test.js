import test from'node:test';import assert from'node:assert/strict';
import{canonicalActor,canonicalSeatSpec,canonicalDeparture,canonicalArrival,turnFacing,isCanonicalClaude}from'../apps/desktop/office-production-animation.js';
import{canStand,floorPath,segmentClear}from'../apps/desktop/office-scene-space.js';
test('production uses actual opaque ids and only authored Claude chair geometry',()=>{
 assert.equal(isCanonicalClaude({id:'9a72:actual',provider:'claude'}),true);assert.equal(isCanonicalClaude({provider:'codex'}),false);
 assert.equal(canonicalSeatSpec({x:64,y:86,seat:true,facing:'back-left'}).mirror,false);assert.equal(canonicalSeatSpec({x:42.5,y:85,seat:true,facing:'back-right'}).mirror,true);
 assert.equal(canonicalSeatSpec({x:54,y:64,seat:true,facing:'front-left'}),null);assert.equal(canonicalSeatSpec({x:57,y:41.9,station:'development',seat:true}).seat,'development');assert.equal(canonicalSeatSpec({x:70,y:50,station:'development',secondary:true}),null);
});
test('development bridges retain authored stand/contact/seat endpoints and stationary turns',()=>{
 const spec=canonicalSeatSpec({x:57,y:41.9,station:'development',seat:true}),out=canonicalDeparture(spec),incoming=canonicalArrival(spec,'front-left');
 assert.deepEqual(out.map(s=>s.phase),['standing','exitAligning','leavingSeat']);assert.deepEqual(incoming.map(s=>s.phase),['aligning','approachingSeat','seatAligning','sitting']);
 assert.equal(canStand(spec.stand),true);assert.equal(canStand(spec.contact),false);assert.deepEqual(out.at(-1).to,spec.stand);assert.deepEqual(incoming.at(-1).to,spec.anchor);
 for(const s of [...out,...incoming])if(/Aligning|aligning/.test(s.phase))assert.deepEqual(s.from,s.to);
 assert.equal(out[0].duration,450);assert.equal(incoming[1].duration,400);assert.equal(incoming.at(-1).duration,450);
 assert.equal(incoming[1].facing,'back-left');assert.equal(incoming[2].facing,'back-right');
});
test('source meeting chair remains the source when the requested target is development',()=>{
 const source=canonicalSeatSpec({x:42.5,y:85,facing:'back-right',seat:true}),target=canonicalSeatSpec({x:57,y:41.9,station:'development'}),rise=canonicalDeparture(source)[0];
 const r={agent:{id:'opaque',kind:'session',provider:'claude',state:'running',activity:'coding'},displayStation:{x:57,y:41.9,station:'development'},lastFacing:'back-right'};
 const a=canonicalActor(r,{stage:rise,elapsed:225},100);assert.equal(a.seat,'meeting');assert.equal(a.meetingMirror,true);assert.equal(a.phase,'standing');assert.equal(a.phaseProgress,.5);assert.equal(a.observedState,'running');assert.ok(target);
});
test('southeast canonical departure clears the table and partition on the way to the revised terminals',()=>{
 const southeast=canonicalSeatSpec({x:64,y:86,seat:true,facing:'back-left'}),departure=canonicalDeparture(southeast),terminalApproach={x:85.8,y:52.5},targets=[{x:80.4,y:44},terminalApproach];
 assert.deepEqual(departure.at(-1).to,southeast.stand);
 const route=floorPath(southeast.stand,terminalApproach);assert.deepEqual(route,[{x:70,y:66},terminalApproach]);assert.equal(segmentClear(southeast.stand,terminalApproach),false);
 for(const target of targets){const points=[southeast.stand,...floorPath(southeast.stand,target)];for(let index=1;index<points.length;index++){assert.equal(canStand(points[index-1]),true);assert.equal(segmentClear(points[index-1],points[index]),true)}}
 assert.equal(canStand(terminalApproach),true);
});
test('actual movement heading and unknown pose do not fabricate observed state',()=>{
 const record={agent:{id:'opaque-child',kind:'subagent',state:'running',activity:'reading'},lastFacing:'back-right',walkDistance:9,helperTask:'research',helperStage:'delivering'};
 const a=canonicalActor(record,{mode:'walking'},0);assert.equal(a.phase,'taskMoving');assert.equal(a.facing,'back-right');assert.equal(a.visualTask,'research');assert.equal(a.helperStage,'delivering');
 const held=canonicalActor({...record,agent:{...record.agent,state:'unknown',activity:'none'},pilot:{root:{_pick:{}}}},null,0);assert.equal(held.phase,'hold');assert.equal(held.observedState,'unknown');
 assert.equal(turnFacing('back-left','back-right',1),'back-right');
});
