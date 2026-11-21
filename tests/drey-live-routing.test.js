import {mkdtemp, mkdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {createClaudeSessionAdapter} from '../adapters/claude/direct-session.js';
import {ClaudeSessionLease} from '../adapters/claude/session-lease.js';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(),'session-rooms-peer-route-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const input = {provider:'claude',nativeId:randomUUID(),cwd:directory};
  const owner = {pid:48681,start:'drey-start',status:'idle'};
  const plan = {nativeId:input.nativeId,offset:140};
  const processInspector = {
    async self(){return {pid:811,start:'coordinator-start'};},
    async inspect(pid){return pid===owner.pid ? owner : null;}
  };
  const lease = new ClaudeSessionLease({configDirectory:directory,processInspector});
  const fixture = {input,owner,plan,lease,writes:0,stage:'waiting',result:'written'};
  const log = operationId => join(directory,'session-rooms-journal',operationId+'.json');
  const dreyPeerTransport = {
    async prepare(binding, target) {
      assert.equal(binding.nativeId,input.nativeId);
      assert.equal(target,owner);
      return {ok:true,plan};
    },
    async send(savedPlan, prompt, operationId) {
      assert.deepEqual(savedPlan,plan);
      const intent = JSON.parse(await readFile(log(operationId),'utf8'));
      assert.equal(intent.status,'peer_pending');
      assert.equal(intent.receipt.operationId,operationId);
      assert.equal((await lease.state(lease.path(input.nativeId))).phase,'peer_pending');
      if (fixture.result!=='not_written') fixture.writes++;
      return {state:fixture.result};
    },
    async observe(savedPlan, prompt, operationId) {
      assert.deepEqual(savedPlan,plan);
      return fixture.stage==='reply'
        ? {stage:'reply',reply:{body:'Original live reply',turnId:operationId,itemIds:['drey-answer']}}
        : {stage:fixture.stage,...fixture.boundary};
    }
  };
  const options = {
    configDirectory:directory,catalog:async()=>true,processInspector,lease,dreyPeerTransport,
    ownershipGuard:{async check(){return {ok:false,reasonCode:'native_session_busy',owner};}},
    spawnProcess(){assert.fail('an existing peer is never resumed in another process');}
  };
  const adapter = createClaudeSessionAdapter(options);
  return Object.assign(fixture,{adapter,options,binding:await adapter.verify(input),log});
}

test('Drey peer operations retain their pending lease and recover one exact reply after restart',async t=>{
  const f=await fixture(t);
  const requestId=randomUUID(),prompt='Please reply in the open conversation';
  const disabled=await f.adapter.send(f.binding,f.input,prompt,requestId);
  assert.equal(disabled.reasonCode,'native_session_busy');
  const submitted=await f.adapter.send(f.binding,f.input,prompt,requestId,{
    allowDreyPeer:true,
    async onPrepared(receipt){
      assert.equal(f.writes,0);
      assert.equal(JSON.parse(await readFile(f.log(receipt.operationId),'utf8')).method,'drey-peer');
    }
  });
  assert.equal(submitted.stage,'unknown');
  assert.equal(f.writes,1);
  const restarted=createClaudeSessionAdapter(f.options);
  assert.equal((await restarted.send(f.binding,f.input,'another request',randomUUID(),{allowDreyPeer:true})).reasonCode,
    'session_lease_held');
  assert.equal((await restarted.send(f.binding,f.input,'changed prompt',requestId,{receipt:submitted.receipt})).ok,false);
  f.stage='turn_started';
  assert.equal((await restarted.send(f.binding,f.input,prompt,requestId,{receipt:submitted.receipt})).stage,'turn_started');
  f.stage='reply';
  const observed=await restarted.send(f.binding,f.input,prompt,requestId,{receipt:submitted.receipt,observeOnly:true});
  assert.equal(observed.reply.body,'Original live reply');
  assert.equal(await f.lease.state(f.lease.path(f.input.nativeId)),null);
  f.stage='conflict';
  assert.deepEqual((await restarted.send(f.binding,f.input,prompt,requestId,{receipt:submitted.receipt})).reply,observed.reply);
  assert.equal(f.writes,1);
});

test('a confirmed pre-input Drey refusal is recoverable without retaining a writer lease',async t=>{
  const f=await fixture(t);
  f.result='not_written';
  const requestId=randomUUID(),prompt='An idle-state race before writing';
  const refused=await f.adapter.send(f.binding,f.input,prompt,requestId,{allowDreyPeer:true});
  assert.equal(refused.notRecorded,true);
  assert.equal(f.writes,0);
  assert.equal(await f.lease.state(f.lease.path(f.input.nativeId)),null);
  assert.equal((await f.adapter.send(f.binding,f.input,prompt,requestId,{receipt:refused.receipt})).notRecorded,true);
});

test('a verified independent successor releases only the old peer request and survives restart',async t=>{
  const f=await fixture(t),requestId=randomUUID(),prompt='previous unanswered question';
  const {receipt}=await f.adapter.send(f.binding,f.input,prompt,requestId,{allowDreyPeer:true});
  f.stage='superseded';
  f.boundary={inputId:'peer-input',nextInputId:'independent-turn'};
  const observe=adapter=>adapter.send(f.binding,f.input,prompt,requestId,{receipt,observeOnly:true});
  const result=await observe(f.adapter);
  assert.equal(result.reasonCode,'claude_peer_turn_superseded');
  assert.equal(result.terminalTurnId,receipt.operationId);
  assert.equal(await f.lease.state(f.lease.path(f.input.nativeId)),null);
  f.stage='conflict';
  assert.deepEqual(await observe(createClaudeSessionAdapter(f.options)),result);
  assert.equal(f.writes,1);
});
