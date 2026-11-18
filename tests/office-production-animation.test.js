import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalActor, canonicalAtlasUrls, isCanonicalClaude, isCanonicalMeetingSeat} from '../apps/desktop/office-production-animation.js';

test('canonical production policy accepts opaque actual ids and never reclassifies Codex',()=>{
 const claude={id:'cld_0d9e-opaque',provider:'claude',kind:'session',state:'running',activity:'coding'};
 assert.equal(isCanonicalClaude(claude),true);assert.equal(isCanonicalClaude({...claude,provider:'codex'}),false);
 assert.equal(isCanonicalMeetingSeat({seat:true,facing:'back-left'}),true);assert.equal(isCanonicalMeetingSeat({seat:true,facing:'front-left'}),false);
 assert.ok(canonicalAtlasUrls().every(url=>url.startsWith('/assets/office/')));
});

test('canonical actor follows observed movement and freezes unknown work without inventing a pose',()=>{
 const record={agent:{id:'opaque-child-17',provider:'claude',kind:'subagent',state:'running',activity:'research'},displaySeat:null,displayStation:null,walkDistance:9,node:{dataset:{facing:'front'}}};
 const walking=canonicalActor(record,{mode:'walking',from:{x:22,y:50},points:[{x:75,y:46}],index:0},0);
 assert.equal(walking.phase,'walking');assert.equal(walking.facing,'right');
 const frozen=canonicalActor({...record,agent:{...record.agent,state:'unknown',activity:undefined}},null,0);
 assert.equal(frozen.phase,'hold');assert.equal(frozen.activity,undefined);
});
