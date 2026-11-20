import test from 'node:test';
import assert from 'node:assert/strict';
import {LOUNGE_FLOOR_ASSETS,LOUNGE_FOREGROUND,LOUNGE_REFERENCE_WIDTH,LOUNGE_SEATS,loungeSpritePose,loungeTransitionDistance} from '../apps/desktop/office-lounge-poses.js';

test('lounge slots are generic sofa cushion contacts with compact sit transitions',()=>{
 assert.equal(new Set(LOUNGE_SEATS.map(seat=>seat.id)).size,2);
 for(const seat of LOUNGE_SEATS){
  assert.equal(seat.zone,'lounge');assert.equal(seat.seat,true);assert.equal(seat.facing,'front');
  assert.ok(loungeTransitionDistance(seat)<=5);
 }
});

test('lounge sofa pose uses the forward-facing chairless frame for mixed and same providers',()=>{
 const sofaLeft={zone:'lounge',x:75,y:77,facing:'front-left',contact:{x:75,y:77}},sofaRight={zone:'lounge',x:80,y:81,facing:'front-right',contact:{x:80,y:81}};
 for(const [provider,asset] of [['claude','claude-seated'],['codex','codex-seated']]){
  const left=loungeSpritePose(sofaLeft,provider),right=loungeSpritePose(sofaRight,provider);
  assert.equal(left.asset,asset);assert.deepEqual([left.index,left.row,left.column],[0,0,0]);
  assert.deepEqual([right.index,right.row,right.column],[0,0,0]);
  assert.deepEqual(left.anchor,{x:.5,y:1});assert.deepEqual(right.anchor,{x:.5,y:1});
  assert.equal(left.mirror,true);assert.equal(right.mirror,false);assert.equal(left.pose,'sofa');assert.equal(right.pose,'sofa');assert.equal(left.scale,.26);assert.equal(left.referenceWidth,LOUNGE_REFERENCE_WIDTH);
  assert.equal(left.contact,sofaLeft.contact);assert.ok(left.frame.width>0&&left.frame.height>0);
 }
 assert.deepEqual(LOUNGE_FOREGROUND.map(layer=>layer.id),['coffee-table-front','sofa-right-arm']);
});

test('floor lounge records use cropped relaxed floor-rest art instead of dangling seated frames',()=>{
 for(const provider of ['claude','codex'])for(const facing of ['front-left','front-right']){
  const pose=loungeSpritePose({zone:'lounge',floor:true,x:70,y:87,facing},provider);
  const asset=LOUNGE_FLOOR_ASSETS[provider];
  assert.equal(pose.pose,'floor');assert.equal(pose.asset,asset.asset);assert.equal(pose.url,asset.url);assert.deepEqual(pose.sourceSize,asset.size);assert.deepEqual(pose.frame,{x:asset.frame[0],y:asset.frame[1],width:asset.frame[2],height:asset.frame[3]});assert.equal(pose.scale,asset.scale);assert.deepEqual(pose.anchor,{x:.5,y:1});assert.equal(pose.mirror,facing==='front-left');
 }
});
