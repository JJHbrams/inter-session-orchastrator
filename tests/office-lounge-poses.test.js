import test from 'node:test';
import assert from 'node:assert/strict';
import {LOUNGE_FOREGROUND,LOUNGE_REFERENCE_WIDTH,LOUNGE_SEATS,loungeSpritePose,loungeTransitionDistance} from '../apps/desktop/office-lounge-poses.js';
import {canStand,floorPath,roomContains} from '../apps/desktop/office-scene-space.js';
import {WORK_STATIONS} from '../apps/desktop/office-pixi-model.js';

test('lounge slots are generic sofa cushion contacts with compact sit transitions',()=>{
 assert.equal(LOUNGE_SEATS.length,2);
 assert.equal(new Set(LOUNGE_SEATS.map(seat=>seat.id)).size,2);
 for(const seat of LOUNGE_SEATS){
  assert.equal(seat.zone,'lounge');assert.equal(seat.seat,true);assert.equal(seat.facing,'front');
  assert.equal(roomContains(seat,0),true);assert.equal(canStand(seat),false);
  assert.ok(loungeTransitionDistance(seat)<=5);
 }
});

test('lounge pose uses the chairless provider atlas and feet-contact anchor at reference width',()=>{
 for(const [provider,asset] of [['claude','claude-seated'],['codex','codex-seated']]){
  const idle=loungeSpritePose(LOUNGE_SEATS[0],provider,0),blink=loungeSpritePose(LOUNGE_SEATS[1],provider,4000);
  assert.equal(idle.asset,asset);assert.deepEqual([idle.index,idle.row,idle.column],[0,0,0]);
  assert.deepEqual([blink.index,blink.row,blink.column],[4,1,0]);
  assert.deepEqual(idle.anchor,{x:.5,y:1});assert.equal(idle.scale,.31);assert.equal(idle.referenceWidth,LOUNGE_REFERENCE_WIDTH);
  assert.equal(idle.contact,LOUNGE_SEATS[0].contact);assert.ok(idle.frame.width>0&&idle.frame.height>0);
 }
 assert.deepEqual(LOUNGE_FOREGROUND.map(layer=>layer.id),['coffee-table-front','sofa-right-arm']);
});
