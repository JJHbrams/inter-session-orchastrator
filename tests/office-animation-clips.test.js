import test from 'node:test';
import assert from 'node:assert/strict';
import {poseForActor} from '../apps/desktop/office-animation-clips.js';

test('the mascot body moves continuously between its short standing support and chair seat',()=>{
 const samples=Array.from({length:101},(_,i)=>poseForActor({phase:'sitting',seatMix:i/100,observedState:'idle'}));
 assert.equal(samples[0].bodyY,-18);
 assert.equal(samples.at(-1).bodyY,-35);
 for(let i=1;i<samples.length;i++){
  assert.ok(samples[i].bodyY<=samples[i-1].bodyY);
  assert.ok(Math.abs(samples[i].bodyY-samples[i-1].bodyY)<.2);
 }
});
test('only actual moving and running work phases animate',()=>{
 assert.equal(poseForActor({phase:'localWork',observedState:'running'}).walking,false);
 assert.equal(poseForActor({phase:'localWork',observedState:'running'}).work,true);
 assert.equal(poseForActor({phase:'hold',observedState:'unknown'}).work,false);
 assert.notEqual(poseForActor({phase:'walking',walkDistance:3}).gait,0);
 assert.equal(poseForActor({phase:'walking',walkDistance:3},0).gait,poseForActor({phase:'walking',walkDistance:3},10000).gait);
});
