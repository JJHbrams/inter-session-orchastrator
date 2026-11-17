import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotSpriteChoice} from '../apps/desktop/office-development-sprites.js';

test('whole-character asset selection honors seats and development direction',()=>{
 assert.deepEqual(pilotSpriteChoice({seat:'meeting',seatMix:1,facing:'back-left',phase:'seated'}),{kind:'composite',asset:'claude-chair-composite',row:0,column:5});
 assert.deepEqual(pilotSpriteChoice({seat:'development',seatMix:1,phase:'working',kind:'session'}),{kind:'transition',clip:'typing',index:0});
 assert.equal(pilotSpriteChoice({phase:'walking',walkDistance:8}).kind,'sprites');
});

test('unknown and local stationary states do not select a walking frame',()=>{
 assert.equal(pilotSpriteChoice({phase:'hold'}).row,0);
 assert.deepEqual(pilotSpriteChoice({phase:'hold',observedState:'unknown',seat:'meeting',seatMix:1,facing:'back-left'}),{kind:'composite',asset:'claude-chair-composite',row:0,column:5});
 assert.equal(pilotSpriteChoice({phase:'localWork',zone:'development'}).row,0);
});

test('transition direction follows the approved seat contract',()=>{
 assert.deepEqual(pilotSpriteChoice({phase:'standing',seat:'meeting',phaseProgress:0}),{kind:'transition',clip:'meetingRise',reverse:false,index:0});
 assert.deepEqual(pilotSpriteChoice({phase:'sitting',seat:'meeting',phaseProgress:.99}),{kind:'transition',clip:'meetingRise',reverse:true,index:5});
 assert.deepEqual(pilotSpriteChoice({phase:'standing',seat:'development',phaseProgress:0}),{kind:'transition',clip:'developmentSit',reverse:true,index:0});
 assert.deepEqual(pilotSpriteChoice({phase:'sitting',seat:'development',phaseProgress:.99}),{kind:'transition',clip:'developmentSit',reverse:false,index:5});
});
