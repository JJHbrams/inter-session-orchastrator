import test from'node:test';import assert from'node:assert/strict';import{createProductionHelpers}from'../apps/desktop/office-production-helpers.js';import{canStand,floorPath}from'../apps/desktop/office-scene-space.js';
const metric=(a,b)=>Math.hypot((a.x-b.x)*2.6,a.y-b.y),parent=new Map([['actual-a',{x:57,y:41.9,zone:'development',approach:{x:60.75,y:47.25}}],['actual-b',{x:22,y:50,zone:'library'}],['actual-c',{x:75,y:46,zone:'server'}]]),child=(id,activity,parentId='actual-a',state='running')=>({id,provider:'claude',kind:'subagent',parentId,activity,state,zone:activity==='reading'?'library':activity==='terminal'?'server':'development'});
test('six opaque helpers reserve distinct connected stops near their real parent and resource',()=>{
 const h=createProductionHelpers(),agents=[child('a:r','reading'),child('a:c','coding'),child('b:r','reading','actual-b'),child('b:c','coding','actual-b'),child('c:t','terminal','actual-c'),child('c:c','coding','actual-c')];h.sync(agents,parent,[...parent.values()]);
 const all=agents.map(a=>{const s=h.get(a.id);assert.ok(s,a.id);assert.ok(metric(s.reservations.handoff,parent.get(a.parentId))<=35);assert.ok(metric(s.reservations.handoff,parent.get(a.parentId))>=12);assert.ok(metric(s.reservations.handoff,s.reservations.taskTarget)>=6);for(const p of[s.reservations.handoff,s.reservations.taskTarget]){assert.equal(canStand(p),true);assert.ok(floorPath({x:15,y:80},p).length)}return s;});
 for(let i=0;i<all.length;i++)for(let j=i+1;j<all.length;j++)for(const a of all[i].allStops)for(const b of all[j].allStops)assert.ok(metric(a,b)>=8);
});
test('research must visit its task station before delivering back to the parent',()=>{
 const h=createProductionHelpers();h.sync([child('r','reading')],parent,[...parent.values()]);const start=h.get('r');assert.equal(start.stage,'briefing');h.arrived('r');assert.equal(h.tick('r',1499),null);const collect=h.tick('r',1);assert.equal(collect.stage,'collecting');assert.deepEqual(collect.target,start.reservations.taskTarget);h.arrived('r');const deliver=h.tick('r',1500);assert.equal(deliver.stage,'delivering');assert.deepEqual(deliver.target,start.reservations.handoff);h.arrived('r');assert.equal(h.tick('r',1500).stage,'collecting');
});
test('twenty unchanged two-second polls do not reset work or active patrol targets',()=>{
 const h=createProductionHelpers(),agents=[child('c','coding'),child('t','terminal','actual-c')];h.sync(agents,parent);h.arrived('c');h.tick('c',700);const before=h.get('c');for(let i=0;i<20;i++)h.sync([...agents].reverse().map(a=>({...a,updatedAt:new Date(1800000000000+i*2000).toISOString()})),parent);assert.deepEqual(h.get('c'),before);const next=h.tick('c',800);assert.equal(next.phase,'travel');assert.notDeepEqual(next.target,before.target);h.arrived('c');assert.deepEqual(h.tick('c',1500).target,before.target);
});
test('unknown freezes one helper while a peer continues, then resumes its saved work time',()=>{
 const h=createProductionHelpers(),agents=[child('r','reading'),child('c','coding','actual-c')];h.sync(agents,parent);h.arrived('r');h.arrived('c');h.tick('r',600);h.sync([child('r','reading','actual-a','unknown'),agents[1]],parent);const frozen=h.get('r');assert.equal(h.tick('r',3000),null);assert.deepEqual(h.get('r'),frozen);assert.ok(h.tick('c',1500));h.sync(agents,parent);assert.equal(h.get('r').elapsed,600);assert.equal(h.tick('r',900).stage,'collecting');
});
test('no parent, no explicit activity, unsupported provider, or terminal state invents no routine',()=>{
 const h=createProductionHelpers();h.sync([child('x','coding','missing'),child('y',undefined),{...child('z','coding'),provider:'codex'},child('done','coding','actual-a','completed')],parent);for(const id of['x','y','z','done'])assert.equal(h.get(id),undefined);h.clear();
});
import {hasClearTerminalView, SERVER_STANDING_POSITION} from '../apps/desktop/office-scene-occlusion.js';
import {stationSpot} from '../apps/desktop/office-pixi-model.js';

test('terminal sessions and helpers stop in view behind the lounge partition', () => {
 const server = { zone: 'server', activity: 'terminal' };
 const stations = Array.from({ length: 4 }, (_, i) => stationSpot(server, i));
 for (const station of stations) assert.ok(hasClearTerminalView(station));
 for (const extra of stations.slice(1)) assert.ok(metric(extra,SERVER_STANDING_POSITION)>=16);
 assert.equal(hasClearTerminalView({x:85, y:65}), false);
 const helpers = createProductionHelpers();
 const parents = new Map([['run', { ...SERVER_STANDING_POSITION, zone: 'server' }]]);
 const children = ['a', 'b', 'c'].map(id => child(id, 'terminal', 'run'));
 helpers.sync(children, parents, [...parents.values()]);
 for (const {id} of children) {
  const state = helpers.get(id);
  assert.ok(state, id);
  for (const point of state.allStops) {
   assert.ok(canStand(point));
   assert.ok(hasClearTerminalView(point));
  }
 }
});
