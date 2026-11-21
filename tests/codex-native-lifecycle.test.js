import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {findCodexTurn} from '../adapters/codex/thread-history.js';
import {createCodexSessionLauncher} from '../adapters/codex/session-create.js';
import {verifyCodexThread} from '../adapters/codex/thread-identity.js';

test('native history correlates the exact sole input and final answer even if a later turn exists',t=>{
  const home=mkdtempSync(join(tmpdir(),'rooms-native-history-'));
  const db=new DatabaseSync(join(home,'thread_history_1.sqlite'));
  t.after(()=>{ db.close(); rmSync(home,{recursive:true,force:true}); });
  db.exec('CREATE TABLE thread_turns(thread_id,turn_id,status,final_agent_item_id); CREATE TABLE thread_items(thread_id,turn_id,item_id,item_type,item_json,rollout_ordinal)');
  const item=db.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?)');
  function insertTurn(turn,client,prompt,phase){
    const user={type:'userMessage',id:'u'+turn,clientId:client,content:[{type:'text',text:prompt}]};
    const reply={type:'agentMessage',id:'a'+turn,phase,text:'reply '+turn};
    db.prepare('INSERT INTO thread_turns VALUES(?,?,?,?)').run('chat',turn,'completed',reply.id);
    for(const [i,message] of [user,reply].entries())item.run('chat',turn,message.id,message.type,JSON.stringify(message),i);
  }
  insertTurn('one','op','question','final_answer');
  insertTurn('two','other','question','final_answer');
  insertTurn('three','comment','unrelated','commentary');
  const read=(clientUserMessageId,prompt)=>findCodexTurn({threadId:'chat',clientUserMessageId,prompt},{codexHome:home});
  assert.deepEqual(read('op','question'),{status:'completed',turnId:'one',body:'reply one',itemIds:['uone','aone']});
  assert.deepEqual(read('op','edited'),{status:'unknown'});
  assert.deepEqual(read('comment','unrelated'),{status:'unknown'});
  db.prepare("UPDATE thread_turns SET status='interrupted' WHERE turn_id='one'").run();
  assert.deepEqual(read('op','question'),{status:'failed',turnId:'one'});
  item.run('chat','one','second','userMessage','{}',2);
  assert.deepEqual(read('op','question'),{status:'unknown'});
});

test('creating and reconciling a native session reuses the saved handle without another launch',async()=>{
  const id=randomUUID(),cwd=process.cwd(),calls=[];
  const connect=()=>({async request(method,params){
    calls.push(method);
    if(method==='thread/start'){
      assert.equal(params.cwd,cwd);assert.equal(params.model,'test-model');
      assert.deepEqual(params.config,{model_reasoning_effort:'high'});return {thread:{id,cwd}};
    }
    assert.deepEqual(method,'thread/name/set');assert.equal(params.threadId,id);return {};
  },async close(){calls.push('close');}});
  const launcher=createCodexSessionLauncher({connect,verify:async input=>({...input,handle:input.nativeId,verified:true})});
  const input={provider:'codex',cwd,operationId:launcher.createOperationId(),model:'test-model',effort:'high',
    onCreated:handle=>{assert.equal(handle,id);calls.push('saved');}};
  const created=await launcher.launch(input);
  assert.equal(created.status,'ready');assert.equal(created.nativeId,id);
  assert.equal((await launcher.reconcile({...input,handle:id})).nativeId,id);
  assert.equal((await launcher.reconcile({...input,handle:null})).status,'pending');
  assert.deepEqual(calls,['thread/start','saved','thread/name/set','close']);
});

test('verified Codex identity exposes only its own sanitized native access metadata',async t=>{
  const home=mkdtempSync(join(tmpdir(),'rooms-native-identity-')),id=randomUUID(),cwd=process.cwd();
  const db=new DatabaseSync(join(home,'state_5.sqlite'));
  t.after(()=>{db.close();rmSync(home,{recursive:true,force:true});});
  db.exec('CREATE TABLE threads(id,cwd,archived,approval_mode,sandbox_policy)');
  db.prepare('INSERT INTO threads VALUES(?,?,?,?,?)').run(id,cwd,0,'on-request',JSON.stringify({type:'managed',file_system:{}}));
  const verified=await verifyCodexThread({provider:'codex',host:'codex/local',nativeId:id,cwd},{codexHome:home});
  assert.deepEqual(verified.capabilities.nativeAccess,{approvalPolicy:'on-request',sandboxMode:'managed'});
  db.prepare('UPDATE threads SET approval_mode=?, sandbox_policy=? WHERE id=?').run('unsafe value','../../broad',id);
  const sanitized=await verifyCodexThread({provider:'codex',host:'codex/local',nativeId:id,cwd},{codexHome:home});
  assert.equal(sanitized.capabilities.nativeAccess,undefined);
});

test('old Codex thread schema remains resumable without policy columns',async t=>{
  const home=mkdtempSync(join(tmpdir(),'rooms-native-legacy-')),id=randomUUID(),cwd=process.cwd();
  const db=new DatabaseSync(join(home,'state_5.sqlite'));
  t.after(()=>{db.close();rmSync(home,{recursive:true,force:true});});
  db.exec('CREATE TABLE threads(id,cwd,archived)');db.prepare('INSERT INTO threads VALUES(?,?,?)').run(id,cwd,0);
  const verified=await verifyCodexThread({provider:'codex',host:'codex/local',nativeId:id,cwd},{codexHome:home});
  assert.equal(verified.verified,true);assert.equal(verified.capabilities.nativeAccess,undefined);
});
