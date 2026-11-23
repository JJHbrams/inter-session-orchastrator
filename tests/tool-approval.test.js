import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../services/coordinator/store.js';

test('room policy defaults to inherit, members follow it by default, and active deliveries freeze changes',()=>{
 const store=new Store(),first=store.createRoom('first'),second=store.createRoom('second'),registered=store.registerSession({provider:'codex',host:'local',nativeId:'native',cwd:'C:/work',profile:'default',mode:'live_attach',verified:true,handle:'h',incarnation:'i',capabilities:{followup:true,automaticInput:true,transport:"codex-direct"}});
 store.join(first.id,registered.session.id,false);store.join(second.id,registered.session.id,false);
 assert.equal(store.room(first.id).tool_approval,'inherit');assert.equal(store.room(first.id).members[0].tool_approval,'room');assert.equal(store.room(first.id).members[0].effective_tool_approval,'inherit');assert.deepEqual(store.setToolApproval(first.id,registered.session.id,'decline'),{toolApproval:'decline',effectiveToolApproval:'decline'});assert.equal(store.room(first.id).members[0].tool_approval,'decline');assert.equal(store.room(second.id).members[0].tool_approval,'room');
 const message=store.post({roomId:first.id,body:'work',kind:'followup',targets:[store.room(first.id).members[0].id]}),delivery=message.deliveries[0];store.claim(delivery.id);
 assert.deepEqual(store.setToolApproval(first.id,registered.session.id,'inherit'),{toolApproval:'inherit',effectiveToolApproval:'inherit'});assert.equal(store.db.prepare('SELECT tool_approval FROM deliveries WHERE id=?').get(delivery.id).tool_approval,'decline');store.db.close();
});

test('room auto reaches followers but never overwrites explicit decline',()=>{
 const store=new Store(),room=store.createRoom('room'),first=store.registerSession({provider:'codex',host:'local',nativeId:'one',cwd:'C:/work',profile:'default',mode:'live_attach',verified:true,handle:'one',incarnation:'i',capabilities:{followup:true,automaticInput:true,transport:'codex-direct'}}).session,second=store.registerSession({provider:'codex',host:'local',nativeId:'two',cwd:'C:/work',profile:'default',mode:'live_attach',verified:true,handle:'two',incarnation:'i',capabilities:{followup:true,automaticInput:true,transport:'codex-direct'}}).session;
 store.join(room.id,first.id,false);store.join(room.id,second.id,false,{toolApproval:'decline'});assert.deepEqual(store.setRoomToolApproval(room.id,'auto'),{toolApproval:'auto'});const members=store.room(room.id).members;assert.equal(members.find(m=>m.session_id===first.id).effective_tool_approval,'auto');assert.equal(members.find(m=>m.session_id===second.id).effective_tool_approval,'decline');store.db.close();
});

test('room policy changes despite an unknown native delivery and snapshots that delivery',()=>{
 const store=new Store(),room=store.createRoom('room'),session=store.registerSession({provider:'codex',host:'local',nativeId:'native',cwd:'C:/work',profile:'default',mode:'live_attach',verified:true,handle:'h',incarnation:'i',capabilities:{followup:true,automaticInput:true,transport:'codex-direct'}}).session;
 const member=store.join(room.id,session.id,false),posted=store.post({roomId:room.id,body:'work',kind:'followup',targets:[member.id]}),delivery=posted.deliveries[0];
 store.claim(delivery.id);store.db.prepare("UPDATE deliveries SET state='unknown' WHERE id=?").run(delivery.id);
 assert.deepEqual(store.setRoomToolApproval(room.id,'auto'),{toolApproval:'auto'});
 assert.equal(store.db.prepare('SELECT tool_approval FROM deliveries WHERE id=?').get(delivery.id).tool_approval,'inherit');
 assert.equal(store.room(room.id).members[0].effective_tool_approval,'auto');
 store.db.close();
});

test('join applies an explicit policy atomically and preserves it when reinvited without one',()=>{
 const store=new Store(),room=store.createRoom('room'),session=store.registerSession({provider:'codex',host:'local',nativeId:'n',cwd:'C:/work',profile:'default',mode:'read_only',verified:false,capabilities:{}}).session;
 store.join(room.id,session.id,true,{toolApproval:'decline'});store.join(room.id,session.id,true);assert.equal(store.room(room.id).members[0].tool_approval,'decline');assert.throws(()=>store.join(room.id,session.id,true,{toolApproval:'bad'}),/invalid/);assert.equal(store.room(room.id).members[0].tool_approval,'decline');store.db.close();
});

test('an explicit inherit override survives reopening an auto room database',async()=>{
 const directory=await mkdtemp(join(tmpdir(),'rooms-policy-')),path=join(directory,'rooms.sqlite');
 try{let store=new Store(path),room=store.createRoom('room');store.setRoomToolApproval(room.id,'auto');const session=store.registerSession({provider:'codex',host:'local',nativeId:'native',cwd:'C:/work',profile:'default',mode:'live_attach',verified:true,handle:'h',incarnation:'i',capabilities:{followup:true,automaticInput:true,transport:'codex-direct'}}).session;store.join(room.id,session.id,false,{toolApproval:'inherit'});store.db.close();store=new Store(path);const member=store.room(room.id).members[0];assert.equal(member.tool_approval,'inherit');assert.equal(member.effective_tool_approval,'inherit');store.db.close();}finally{await rm(directory,{recursive:true,force:true});}
});
