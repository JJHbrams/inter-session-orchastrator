import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../services/coordinator/store.js';
import {ParticipantDispatcher} from '../services/coordinator/participant-dispatcher.js';
import {DebateCoordinator} from '../services/coordinator/debate.js';

const verified=(nativeId='codex-thread')=>({provider:'codex',host:'codex/local',nativeId,cwd:'C:/work',profile:'default',mode:'resume',ownership:'borrowed',handle:nativeId,incarnation:'local-thread',verified:true,capabilities:{transport:'codex-direct',followup:true,steer:true}});
const legacy=(store,nativeId='codex-thread')=>store.registerSession({provider:'codex',host:'codex/local',nativeId,cwd:'C:/work',profile:'default',mode:'read_only',ownership:'borrowed',verified:false,capabilities:{followup:false}}).session;

test('Codex direct migration upgrades only the explicitly invited room and retains legacy identity',()=>{
 const store=new Store(),invited=store.createRoom('invited'),other=store.createRoom('other'),session=legacy(store);
 const readOnly=store.join(invited.id,session.id,true),unrelated=store.join(other.id,session.id,true);
 const result=store.migrateCodexDirect(invited.id,verified(),{automaticInput:true});
 assert.equal(result.session.id,session.id);assert.equal(result.membership.id,readOnly.id);assert.equal(result.membership.read_only,0);
 assert.equal(store.db.prepare('SELECT read_only FROM memberships WHERE id=?').get(unrelated.id).read_only,1);
 assert.equal(store.db.prepare('SELECT count(*) AS n FROM sessions WHERE provider=? AND native_id=?').get('codex','codex-thread').n,1);
 assert.equal(JSON.parse(result.binding.capabilities).transport,'codex-direct');
});

test('Codex direct migration refuses pending delivery without upgrading membership or replacing the binding',()=>{
 const store=new Store(),room=store.createRoom('room'),session=store.registerSession({provider:'codex',host:'codex/local',nativeId:'codex-thread',cwd:'C:/work',profile:'default',mode:'live_attach',ownership:'borrowed',verified:true,handle:'legacy',incarnation:'legacy',capabilities:{followup:true,automaticInput:true}}).session,member=store.join(room.id,session.id,false);
 const before=store.db.prepare('SELECT id FROM bindings WHERE session_id=? AND active=1').get(session.id).id;
 const delivery=store.post({roomId:room.id,body:'pending',kind:'followup',targets:[member.id]}).deliveries[0];store.claim(delivery.id);
 assert.throws(()=>store.migrateCodexDirect(room.id,verified(),{automaticInput:true}),/requires reconciliation/);
 assert.equal(store.db.prepare('SELECT read_only FROM memberships WHERE id=?').get(member.id).read_only,0);
 assert.equal(store.db.prepare('SELECT id FROM bindings WHERE session_id=? AND active=1').get(session.id).id,before);
});

test('Codex direct migration uses normalized local identity, rebinds only provably unsent target work, and preserves request identity',()=>{
 const direct={...verified(),cwd:'C:/work  space'},store=new Store(),room=store.createRoom('room'),session=store.registerSession({provider:'codex',host:'orca/local',nativeId:'codex-thread',cwd:'\\\\?\\C:\\work  space',profile:'default',mode:'live_attach',ownership:'borrowed',verified:true,handle:'legacy',incarnation:'legacy',capabilities:{followup:true,automaticInput:true}}).session,member=store.join(room.id,session.id,false);
 const delivery=store.post({roomId:room.id,body:'safe queued request',kind:'followup',targets:[member.id]}).deliveries[0];
 const result=store.migrateCodexDirect(room.id,direct,{automaticInput:false});
 assert.equal(result.session.id,session.id);assert.equal(store.db.prepare('SELECT binding_id,request_id,state FROM deliveries WHERE id=?').get(delivery.id).binding_id,result.binding.id);
 assert.equal(store.db.prepare('SELECT request_id FROM deliveries WHERE id=?').get(delivery.id).request_id,delivery.request_id);
 assert.equal(JSON.parse(result.binding.capabilities).automaticInput,false);
});

test('Codex direct automation is per room across reload and dispatch eligibility',()=>{
 const directory=mkdtempSync(join(tmpdir(),'codex-direct-store-')),path=join(directory,'rooms.sqlite');let store=new Store(path);
 try{
  const one=store.createRoom('one'),two=store.createRoom('two'),session=legacy(store),membership=store.join(one.id,session.id,true);
  const direct=store.migrateCodexDirect(one.id,verified(),{automaticInput:false});
  assert.equal(direct.membership.id,membership.id);assert.equal(JSON.parse(direct.binding.capabilities).automaticInput,false);
  const second=store.migrateCodexDirect(two.id,verified(),{automaticInput:true});
  assert.equal(second.session.id,session.id);assert.equal(JSON.parse(second.binding.capabilities).automaticInput,false);
  assert.equal(store.room(one.id).members[0].automatic_input,0);assert.equal(store.room(two.id).members[0].automatic_input,1);
  assert.equal(JSON.parse(store.room(one.id).members[0].capabilities).automaticInput,false);
  assert.equal(JSON.parse(store.room(two.id).members[0].capabilities).automaticInput,true);
  const firstDelivery=store.post({roomId:one.id,body:'hold',kind:'followup',targets:[direct.membership.id]}).deliveries[0];
  const secondDelivery=store.post({roomId:two.id,body:'send',kind:'followup',targets:[second.membership.id]}).deliveries[0];
  const dispatcher=new ParticipantDispatcher(store,{adapter:{}});
  assert.deepEqual(dispatcher.eligible().map(row=>row.id),[secondDelivery.id]);
  store.setAutomation(one.id,session.id,false);
  assert.equal(store.room(one.id).members[0].automatic_input,0);assert.equal(store.room(two.id).members[0].automatic_input,1);
  assert.throws(()=>store.dispatchEligibility(firstDelivery.id),/automatic input disabled for this room/);
  assert.equal(store.dispatchEligibility(secondDelivery.id).id,secondDelivery.id);
  store.db.close();store=new Store(path);
  const reloaded=new ParticipantDispatcher(store,{adapter:{}});
  assert.equal(store.room(one.id).members[0].automatic_input,0);assert.equal(store.room(two.id).members[0].automatic_input,1);
  assert.deepEqual(reloaded.eligible().map(row=>row.id),[secondDelivery.id]);
 }finally{store.db.close();rmSync(directory,{recursive:true,force:true});}
});

test('explicit read-only changes only that room and does not alter an existing direct binding',()=>{
 const store=new Store(),one=store.createRoom('one'),two=store.createRoom('two'),session=legacy(store),oneMember=store.join(one.id,session.id,true),twoMember=store.join(two.id,session.id,true);
 const writable=store.migrateCodexDirect(one.id,verified(),{automaticInput:true});
 const before=writable.binding.id,automatic=JSON.parse(writable.binding.capabilities).automaticInput;
 const readOnly=store.migrateCodexDirect(one.id,verified(),{readOnly:true,automaticInput:false});
 assert.equal(readOnly.binding.id,before);assert.equal(JSON.parse(readOnly.binding.capabilities).automaticInput,automatic);
 assert.equal(store.db.prepare('SELECT read_only FROM memberships WHERE id=?').get(oneMember.id).read_only,1);
 assert.equal(store.db.prepare('SELECT read_only FROM memberships WHERE id=?').get(twoMember.id).read_only,1);
 const rejoined=store.migrateCodexDirect(one.id,verified(),{readOnly:false,automaticInput:false});
 assert.equal(rejoined.membership.read_only,0);assert.equal(rejoined.binding.id,before);
 assert.equal(JSON.parse(rejoined.binding.capabilities).automaticInput,automatic);
 assert.equal(JSON.parse(store.room(one.id).members[0].capabilities).automaticInput,false);
});

test('remote, profile-mismatched, ambiguous, and chair identities cannot become writable',()=>{
 const store=new Store(),room=store.createRoom('room'),bad={...verified(),host:'remote'};
 assert.throws(()=>store.migrateCodexDirect(room.id,bad),/local Codex/);
 const a=legacy(store,'same'),b=store.registerSession({provider:'codex',host:'orca/local',nativeId:'same',cwd:'C:/work',profile:'default',mode:'read_only',ownership:'borrowed',verified:false,capabilities:{}}).session;
 assert.notEqual(a.id,b.id);assert.throws(()=>store.migrateCodexDirect(room.id,verified('same')),/ambiguous/);
 const chair=legacy(store,'chair');store.join(room.id,chair.id,true);store.role(room.id,chair.id,'chair');
 assert.throws(()=>store.migrateCodexDirect(room.id,verified('chair')),/chair/);
});

test('writable direct conversion preserves a matching owned legacy binding and original session identity',()=>{
 const store=new Store(),room=store.createRoom('room'),session=store.registerSession({provider:'codex',host:'codex/local',nativeId:'owned-thread',cwd:'C:/work',profile:'default',mode:'read_only',ownership:'owned',verified:false,capabilities:{}}).session;
 store.join(room.id,session.id,true);const before=store.db.prepare('SELECT cwd,host,identity_key FROM sessions WHERE id=?').get(session.id);
 const result=store.migrateCodexDirect(room.id,verified('owned-thread'),{automaticInput:false});
 assert.equal(result.session.id,session.id);assert.equal(result.binding.ownership,'owned');assert.deepEqual(store.db.prepare('SELECT cwd,host,identity_key FROM sessions WHERE id=?').get(session.id),before);
});

test('Codex reviewer restore latch is persisted before a turn and cleared only by its restore callback',async()=>{
 const store=new Store(),room=store.createRoom('room'),{session}=store.registerSession(verified()),member=store.join(room.id,session.id,false,{toolApproval:'auto'});store.setAutomation(room.id,session.id,true);const delivery=store.post({roomId:room.id,body:'reviewer-safe',kind:'followup',targets:[member.id]}).deliveries[0];
 const adapter={async preflight(){return {ok:true};},async send(_binding,_session,prompt,requestId,options){if(options.observeOnly){assert.equal(JSON.parse(store.db.prepare('SELECT receipt_json FROM participant_dispatches WHERE delivery_id=?').get(delivery.id).receipt_json).reviewerRestore,'user');await options.onReviewerRestored({...options.receipt,reviewerRestore:undefined});return {ok:true,stage:'turn_started',receipt:{...options.receipt,reviewerRestore:undefined}};}const receipt={transport:'codex-direct',requestId,operationId:'reviewer-op',nativeId:'codex-thread',cwd:'C:/work',payloadFingerprint:createHash('sha256').update(prompt).digest('hex'),leaseToken:'reviewer-lease',reviewerRestore:'user'};await options.onPrepared(receipt);assert.equal(JSON.parse(store.db.prepare('SELECT receipt_json FROM participant_dispatches WHERE delivery_id=?').get(delivery.id).receipt_json).reviewerRestore,'user');return {ok:true,stage:'input_accepted',receipt};}};
 const dispatcher=new ParticipantDispatcher(store,{adapter});try{assert.equal((await dispatcher.tick())[0].state,'accepted');assert.equal((await dispatcher.tick())[0].state,'running');assert.equal(JSON.parse(store.db.prepare('SELECT receipt_json FROM participant_dispatches WHERE delivery_id=?').get(delivery.id).receipt_json).reviewerRestore,undefined);}finally{store.db.close();}
});

for (const [provider, finalState] of [['codex', 'blocked'], ['claude', 'failed']]) {
 test('an attested terminal ' + provider + ' failure releases its writer once without a reply or retry', async () => {
  const store = new Store();
  const room = store.createRoom('room');
  const transport = provider + '-direct';
  const identity = {
   provider, host: provider + '/local', nativeId:'thread', cwd:'C:/work', profile:'default',
   mode:'resume', ownership:'borrowed', handle:'thread', incarnation:transport + ':test', verified:true,
   capabilities:{transport, followup:true, automaticInput:true, steer:false}
  };
  const {session} = store.registerSession(identity);
  const member = store.join(room.id, session.id, false);
  const delivery = store.post({roomId:room.id, body:'fail safely', kind:'followup', targets:[member.id]}).deliveries[0];
  const calls = [];
  const adapter = {
   async preflight() { return {ok:true}; },
   async send(_binding, _session, prompt, _requestId, options = {}) {
    calls.push(!!options.observeOnly);
    if (options.observeOnly) {
     if (provider === 'claude') return {ok:false, reasonCode:'claude_turn_closed_without_reply',
      terminalWithoutReply:true, terminalTurnId:options.receipt.operationId, receipt:options.receipt,
      reason:'Closed without a final answer'};
     return {ok:false, reasonCode:'codex_turn_failed', terminalTurnId:'native-turn-1', receipt:options.receipt};
    }
    const receipt = {transport, requestId:delivery.request_id, operationId:'operation-1', nativeId:'thread',
     cwd:identity.cwd, payloadFingerprint:createHash('sha256').update(prompt).digest('hex'), leaseToken:'lease-1'};
    await options.onPrepared(receipt);
    return {ok:true, stage:'input_accepted', receipt};
   }
  };
  const dispatcher = new ParticipantDispatcher(store, {adapter});
  dispatcher.debates = new DebateCoordinator(store);
  try {
   assert.equal((await dispatcher.tick())[0].state, 'accepted');
   assert.equal((await dispatcher.tick())[0].state, finalState);
   const row = store.db.prepare('SELECT state,outcome FROM deliveries WHERE id=?').get(delivery.id);
   assert.equal(row.state, finalState);
   assert.equal(row.outcome, 'failed');
   assert.equal(store.db.prepare('SELECT unresolved_delivery_id FROM writers WHERE session_id=?').get(session.id).unresolved_delivery_id, null);
   assert.equal(store.db.prepare('SELECT status FROM participant_dispatches WHERE delivery_id=?').get(delivery.id).status, 'failed');
   assert.equal(store.db.prepare('SELECT count(*) n FROM messages WHERE reply_request_id=?').get(delivery.request_id).n, 0);
   assert.equal((await dispatcher.retry(room.id, delivery.id)).state, finalState);
   assert.deepEqual(calls, [false, true]);
   const record = store.db.prepare('SELECT * FROM participant_dispatches WHERE delivery_id=?').get(delivery.id);
   assert.equal(dispatcher.record(delivery,record,'unknown','late observation').state, finalState);
   assert.equal(store.db.prepare('SELECT status FROM participant_dispatches WHERE delivery_id=?').get(delivery.id).status, 'failed');

   // 1.6.19 persisted the failure and released its writer before a later callback changed the display state.
   store.db.prepare("UPDATE deliveries SET state='unknown',blocked_reason='stale native failure fence' WHERE id=?").run(delivery.id);
   store.db.prepare("UPDATE participant_dispatches SET status='unknown' WHERE delivery_id=?").run(delivery.id);
   assert.equal((await dispatcher.tick())[0].state, finalState);
   assert.equal(store.db.prepare("SELECT count(*) n FROM events WHERE room_id=? AND event='native.failed'").get(room.id).n, 1);
   assert.equal(store.db.prepare('SELECT count(*) n FROM attempts WHERE delivery_id=?').get(delivery.id).n, 1);
   assert.equal((await dispatcher.tick()).length, 0);
   assert.deepEqual(calls, [false, true, true]);
  } finally { store.db.close(); }
 });
}

test('an attested superseding Claude peer turn fails once, releases the writer, and refuses a stale receipt', async () => {
 const store=new Store(),room=store.createRoom('room'),identity={
  provider:'claude',host:'claude/local',nativeId:'maya',cwd:'C:/work',profile:'default',mode:'resume',ownership:'borrowed',
  handle:'maya',incarnation:'claude-direct:test',verified:true,capabilities:{transport:'claude-direct',followup:true,automaticInput:true,steer:false}
 },{session}=store.registerSession(identity),member=store.join(room.id,session.id,false);
 const first=store.post({roomId:room.id,body:'old peer request',kind:'followup',targets:[member.id]}).deliveries[0],calls=[];
 let second;
 const adapter={
  async preflight(){return {ok:true};},
  async send(_binding,_session,prompt,requestId,options={}){
   calls.push({requestId,observeOnly:!!options.observeOnly});
   if(options.observeOnly)return {ok:false,reasonCode:'claude_peer_turn_superseded',terminalWithoutReply:true,
    terminalTurnId:options.receipt.operationId,receipt:options.receipt,reason:'An independent user input superseded this peer turn.'};
   const receipt={transport:'claude-direct',requestId,operationId:'operation-'+requestId,nativeId:'maya',cwd:identity.cwd,
    payloadFingerprint:createHash('sha256').update(prompt).digest('hex'),leaseToken:'lease-'+requestId};
   await options.onPrepared(receipt);
   return second?.request_id===requestId ? {ok:true,stage:'turn_started',receipt} : {ok:true,stage:'input_accepted',receipt};
  }
 };
 const dispatcher=new ParticipantDispatcher(store,{adapter});
 try{
  assert.equal((await dispatcher.tick())[0].state,'accepted');
  assert.equal((await dispatcher.tick())[0].state,'failed');
  assert.equal(store.db.prepare('SELECT count(*) n FROM messages WHERE reply_request_id=?').get(first.request_id).n,0);
  assert.equal((await dispatcher.retry(room.id,first.id)).state,'failed');
  assert.deepEqual(calls.map(call=>call.observeOnly),[false,true]);
  assert.equal(store.db.prepare('SELECT unresolved_delivery_id FROM writers WHERE session_id=?').get(session.id).unresolved_delivery_id,null);

  second=store.post({roomId:room.id,body:'new peer request',kind:'followup',targets:[member.id]}).deliveries[0];
  assert.equal((await dispatcher.tick())[0].deliveryId,second.id);
  assert.equal(store.db.prepare('SELECT unresolved_delivery_id FROM writers WHERE session_id=?').get(session.id).unresolved_delivery_id,second.id);

  const firstRecord=store.db.prepare('SELECT * FROM participant_dispatches WHERE delivery_id=?').get(first.id);
  const staleReceipt={...JSON.parse(firstRecord.receipt_json),leaseToken:'wrong-lease'};
  assert.throws(()=>store.terminalNativeFailureFromAdapter(first.id,firstRecord.attempt_id,{
   bindingId:first.binding_id,incarnation:identity.incarnation,receipt:staleReceipt,terminalTurnId:staleReceipt.operationId,
   terminalWithoutReply:true,reasonCode:'claude_peer_turn_superseded'
  }),/uncorrelated native terminal failure/);
 }finally{store.db.close();}
});
