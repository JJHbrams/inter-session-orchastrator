import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalActor, canonicalAtlasUrls, helperReservations, isCanonicalClaude, isCanonicalMeetingSeat} from '../apps/desktop/office-production-animation.js';

test('canonical production policy accepts opaque actual ids and never reclassifies Codex',()=>{
 const claude={id:'cld_0d9e-opaque',provider:'claude',kind:'session',state:'running',activity:'coding'};
 assert.equal(isCanonicalClaude(claude),true);assert.equal(isCanonicalClaude({...claude,provider:'codex'}),false);
 assert.equal(isCanonicalMeetingSeat({seat:true,facing:'back-left'}),true);assert.equal(isCanonicalMeetingSeat({seat:true,facing:'front-left'}),false);
 assert.ok(canonicalAtlasUrls().every(url=>url.startsWith('/assets/office/')));
});

test('helper reservations use actual opaque parent ids, activity semantics, and unique floor stops',()=>{
 const agents=[{id:'parent:real/9',kind:'session',state:'running',activity:'coding'},{id:'h:1',kind:'subagent',parentId:'parent:real/9',state:'running',activity:'coding'},{id:'h:2',kind:'subagent',parentId:'parent:real/9',state:'running',activity:'research'},{id:'orphan',kind:'subagent',parentId:'missing',state:'running',activity:'terminal'}];
 const reservations=helperReservations(agents);assert.equal(reservations.size,2);assert.equal(reservations.get('h:1').task,'coding');assert.equal(reservations.get('h:2').task,'research');assert.notDeepEqual(reservations.get('h:1').target,reservations.get('h:2').target);
});

test('canonical actor follows observed movement and freezes unknown work without inventing a pose',()=>{
 const record={agent:{id:'opaque-child-17',provider:'claude',kind:'subagent',state:'running',activity:'research'},displaySeat:null,displayStation:null,walkDistance:9,node:{dataset:{facing:'front'}}};
 const walking=canonicalActor(record,{mode:'walking',from:{x:22,y:50},points:[{x:75,y:46}],index:0},0);
 assert.equal(walking.phase,'walking');assert.equal(walking.facing,'right');
 const frozen=canonicalActor({...record,agent:{...record.agent,state:'unknown',activity:undefined}},null,0);
 assert.equal(frozen.phase,'hold');assert.equal(frozen.activity,undefined);
});
