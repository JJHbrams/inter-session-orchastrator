import test from 'node:test';
import assert from 'node:assert/strict';
import {SOFA_SEATS,loungeSeatFor,loungeForegroundAt} from '../apps/desktop/office-lounge-layout.js';
import {canStand,floorPath,segmentClear} from '../apps/desktop/office-scene-space.js';
import {meetingReservations,WORK_STATIONS} from '../apps/desktop/office-pixi-model.js';

test('three cushions follow the painted sofa towards the viewer; extra seats are on the rug',()=>{
 assert.equal(SOFA_SEATS.length,3);
 for(const [i,seat] of SOFA_SEATS.entries()){
  assert.equal(canStand(seat),false);
  assert.equal(seat.facing,'front-left');
  if(i){assert.ok(seat.x>SOFA_SEATS[i-1].x && seat.y>SOFA_SEATS[i-1].y)}
 }
 for(let i=3;i<25;i++){
  const seat=loungeSeatFor(i);
  const x=seat.x*14.4, y=seat.y*5.54;
  assert.equal(seat.floor,true);
  assert.equal(canStand(seat),true);
  assert.ok(x<999 || x>1127 || y>480, 'a resting actor must be clear of the coffee tabletop');
 }
 assert.ok(loungeForegroundAt({x:75,y:79},true).some(o=>o.id==='coffee-top'));
 assert.ok(!loungeForegroundAt({x:75,y:90},false).some(o=>o.id==='coffee-top'));
});

test('both sides of the coffee table connect to the meeting seats and every workstation',()=>{
 const members=Array.from({length:6},(_,i)=>({id:String(i),kind:'session',state:'idle'}));
 const origins=[...meetingReservations(members).values(),...Object.values(WORK_STATIONS)].map(s=>s.approach);
 for(const origin of origins)for(let i=0;i<9;i++){
  const end=loungeSeatFor(i).approach;
  const path=[origin,...floorPath(origin,end)];
  assert.ok(path.length>1,'reachable '+loungeSeatFor(i).id);
  assert.ok(path.slice(1).every((p,n)=>segmentClear(path[n],p)));
  assert.equal(path.at(-1).x,end.x);
  assert.equal(path.at(-1).y,end.y);
 }
});
