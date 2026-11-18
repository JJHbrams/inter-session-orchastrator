import test from 'node:test';
import assert from 'node:assert/strict';
import {createOfficeMultiSessionController} from '../apps/desktop/office-multi-session-controller.js';
import {MULTI_SESSION_FIXTURE,MULTI_SESSION_PARENTS} from '../apps/desktop/office-multi-session-layout.js';
import {canStand} from '../apps/desktop/office-scene-space.js';

const parents=state=>MULTI_SESSION_FIXTURE.parents.map(p=>({...p,state,zone:MULTI_SESSION_PARENTS.find(config=>config.id===p.id).workZone}));
const helpers=state=>MULTI_SESSION_FIXTURE.helpers.map(h=>({...h,kind:'subagent',role:'helper',state,provider:'claude'}));
const run=(c,ms=12000)=>{for(let t=0;t<ms;t+=50)c.tick(50);};

test('three parents and six helpers remain identity-stable across reordered polls',()=>{
 const c=createOfficeMultiSessionController(),agents=[...parents('running'),...helpers('running')];c.setSnapshot({roomId:'r',agents});run(c);
 let state=c.getState();assert.equal(state.actors.length,9);assert.equal(state.seats.length,3);assert.equal(state.workSeats.length,1);assert.ok(state.actors.every(a=>a.label&&a.groupColor&&a.meetingAnchor&&a.developmentAnchor));assert.ok(state.actors.filter(a=>a.kind==='session').every(a=>a.phase==='working'));assert.ok(state.actors.filter(a=>a.kind==='subagent').every(a=>a.phase!=='hold'));
 const before=new Map(state.actors.map(a=>[a.id,a.walkDistance]));c.setSnapshot({roomId:'r',agents:[...agents].reverse()});state=c.getState();for(const a of state.actors)assert.equal(a.walkDistance,before.get(a.id));
});

test('unknown helper freezes while peers continue and room reset clears old actors',()=>{
 const c=createOfficeMultiSessionController(),agents=[...parents('running'),...helpers('running')];c.setSnapshot({roomId:'r',agents});run(c,2000);const held=c.getState().actors.find(a=>a.id==='p2-h1'),peer=c.getState().actors.find(a=>a.id==='p1-h1');c.setSnapshot({roomId:'r',agents:agents.map(a=>a.id==='p2-h1'?{...a,state:'unknown'}:a)});c.tick(1000);assert.deepEqual(c.getState().actors.find(a=>a.id==='p2-h1').position,held.position);const later=c.getState().actors.find(a=>a.id==='p1-h1');assert.ok(later.workTime>peer.workTime||later.walkDistance>peer.walkDistance);c.setRoom('next');assert.equal(c.getState().actors.length,0);assert.equal(c.getState().time,0);
});

test('exported reserved stops are walkable and parent completion keeps each meeting seat',()=>{
 const c=createOfficeMultiSessionController(),agents=[...parents('running'),...helpers('running')];c.setSnapshot({roomId:'r',agents});run(c);c.setSnapshot({roomId:'r',agents:[...parents('completed'),...helpers('completed')]});run(c,16000);const state=c.getState();for(const seat of state.seats)assert.equal(canStand(seat.position),true);assert.ok(state.actors.filter(a=>a.kind==='session').every(a=>a.seat==='meeting'));
});

test('canonical session aliases retain children and stale ISO polls cannot roll a parent back',()=>{
 const c=createOfficeMultiSessionController(),parent={...MULTI_SESSION_FIXTURE.parents[0],id:'runtime-a',sessionId:'p1',state:'completed',updatedAt:'2026-11-18T10:00:00.000Z'},child={...MULTI_SESSION_FIXTURE.helpers[0],kind:'subagent',role:'helper',parentId:'p1',state:'running',updatedAt:'2026-11-18T10:00:00.000Z'};
 c.setSnapshot({roomId:'r',agents:[parent,child]});assert.ok(c.getState().actors.some(a=>a.id===child.id));c.setSnapshot({roomId:'r',agents:[{...parent,id:'runtime-b',state:'running',updatedAt:'2026-11-18T09:00:00.000Z'},child]});assert.equal(c.getState().actors.find(a=>a.id==='p1').observedState,'completed');
});
