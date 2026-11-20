import test from 'node:test';
import assert from 'node:assert/strict';
import {LOUNGE_FLOOR_ASSETS,loungeSpritePose} from '../apps/desktop/office-lounge-poses.js';
import {SOFA_SEATS,loungeSeatFor} from '../apps/desktop/office-lounge-layout.js';

test('all sofa positions use the same forward diagonal and the original chairless provider art',()=>{
 for(const provider of ['claude','codex'])for(const seat of SOFA_SEATS){
  const pose=loungeSpritePose(seat,provider);
  assert.equal(pose.asset,provider+'-seated');
  assert.equal(pose.index,0);
  assert.deepEqual(pose.anchor,{x:.5,y:1});
  assert.equal(pose.mirror,true);
 }
});

test('floor sprites have a grounded pelvis and the authored left-facing image is mirrored only for right-facing spots',()=>{
 for(const provider of ['claude','codex'])for(const i of [3,4]){
  const seat=loungeSeatFor(i), pose=loungeSpritePose(seat,provider);
  const art=LOUNGE_FLOOR_ASSETS[provider];
  assert.equal(pose.url,art.url);
  assert.deepEqual(Object.values(pose.frame),art.frame);
  assert.equal(pose.mirror,seat.facing==='front-right');
 }
});
