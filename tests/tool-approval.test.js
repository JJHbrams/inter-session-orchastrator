import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../services/coordinator/store.js';

test('room tool approval defaults to inherit, is room-scoped, and cannot change during a live delivery',()=>{
 const store=new Store(),first=store.createRoom('first'),second=store.createRoom('second'),registered=store.registerSession({provider:'codex',host:'local',nativeId:'native',cwd:'C:/work',profile:'default',mode:'live_attach',verified:true,handle:'h',incarnation:'i',capabilities:{followup:true,automaticInput:true,transport:"codex-direct"}});
 store.join(first.id,registered.session.id,false);store.join(second.id,registered.session.id,false);
 assert.equal(store.room(first.id).members[0].tool_approval,'inherit');assert.deepEqual(store.setToolApproval(first.id,registered.session.id,'decline'),{toolApproval:'decline'});assert.equal(store.room(first.id).members[0].tool_approval,'decline');assert.equal(store.room(second.id).members[0].tool_approval,'inherit');
 const message=store.post({roomId:first.id,body:'work',kind:'followup',targets:[store.room(first.id).members[0].id]}),delivery=message.deliveries[0];store.claim(delivery.id);
 assert.throws(()=>store.setToolApproval(first.id,registered.session.id,'inherit'),/active delivery/);store.db.close();
});

test('join applies an explicit policy atomically and preserves it when reinvited without one',()=>{
 const store=new Store(),room=store.createRoom('room'),session=store.registerSession({provider:'codex',host:'local',nativeId:'n',cwd:'C:/work',profile:'default',mode:'read_only',verified:false,capabilities:{}}).session;
 store.join(room.id,session.id,true,{toolApproval:'decline'});store.join(room.id,session.id,true);assert.equal(store.room(room.id).members[0].tool_approval,'decline');assert.throws(()=>store.join(room.id,session.id,true,{toolApproval:'bad'}),/invalid/);assert.equal(store.room(room.id).members[0].tool_approval,'decline');store.db.close();
});
