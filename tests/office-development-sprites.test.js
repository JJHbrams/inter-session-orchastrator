import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotSpriteChoice} from '../apps/desktop/office-development-sprites.js';

test('whole-character asset selection honors seats and development direction',()=>{
 assert.deepEqual(pilotSpriteChoice({seat:'meeting',seatMix:1,facing:'back-left',phase:'seated'}),{kind:'composite',asset:'claude-chair-composite',row:0,column:5});
 assert.deepEqual(pilotSpriteChoice({seat:'development',seatMix:1,phase:'working',kind:'session'}),{kind:'composite',asset:'work-chair-composite',row:1,column:1});
 assert.equal(pilotSpriteChoice({phase:'walking',walkDistance:8}).asset,'claude-travel');
});

test('unknown and local stationary states do not select a walking frame',()=>{
 assert.equal(pilotSpriteChoice({phase:'hold'}).row,0);
 assert.equal(pilotSpriteChoice({phase:'localWork',zone:'development'}).row,0);
});
