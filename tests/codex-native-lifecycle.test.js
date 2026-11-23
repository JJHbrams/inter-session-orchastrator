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
  const read=(clientUserMessageId,prompt,firstOnly=false)=>findCodexTurn({threadId:'chat',clientUserMessageId,prompt,firstOnly},{codexHome:home});
  assert.deepEqual(read('op','question'),{status:'completed',turnId:'one',body:'reply one',itemIds:['uone','aone']});
  assert.deepEqual(read('op','question',true),{status:'completed',turnId:'one',body:'reply one',itemIds:['uone','aone']});
  assert.deepEqual(read('other','question',true),{status:'unknown'});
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

test('a non-blank initial prompt is the exact first native user turn before ready',async()=>{
  const id=randomUUID(),cwd=process.cwd(),calls=[];
  const connect=options=>({async request(method,params){
    calls.push({method,params});
    if(method==='thread/start')return {thread:{id,cwd}};
    if(method==='thread/name/set')return {};
    assert.equal(method,'turn/start');
    assert.deepEqual(params,{threadId:id,clientUserMessageId:'cf7ffdf4-9be8-4a95-a21d-22fe5fc46613',
      input:[{type:'text',text:'Observe quietly; do not reply yet.'}]});
    assert.deepEqual(await options.onRequest('item/commandExecution/requestApproval'),{decision:'decline'});
    await assert.rejects(()=>options.onRequest('item/unknown/requestApproval'),/Unsupported Codex request/);
    return {turn:{id:'first-turn'}};
  },async close(){calls.push({method:'close'});}});
  const launcher=createCodexSessionLauncher({connect,verify:async input=>({...input,handle:input.nativeId,verified:true}),
    findTurn:input=>{assert.equal(input.prompt,'Observe quietly; do not reply yet.');return {status:'completed',turnId:'first-turn'};}});
  const result=await launcher.launch({provider:'codex',cwd,operationId:'codex-direct:cf7ffdf4-9be8-4a95-a21d-22fe5fc46613',
    initialPrompt:'Observe quietly; do not reply yet.',toolApproval:'decline'});
  assert.equal(result.status,'ready');
  assert.deepEqual(calls.map(call=>call.method),['thread/start','thread/name/set','turn/start','close']);
});

test('blank initial prompts retain empty-thread compatibility and inherit native permissions',async()=>{
  const id=randomUUID(),cwd=process.cwd(),calls=[];
  const connect=()=>({async request(method,params){
    calls.push({method,params});
    if(method==='thread/start')return {thread:{id,cwd}};
    assert.equal(method,'thread/name/set');return {};
  },async close(){calls.push({method:'close'});}});
  const launcher=createCodexSessionLauncher({connect,verify:async input=>({...input,handle:input.nativeId,verified:true})});
  const result=await launcher.launch({provider:'codex',cwd,operationId:'codex-direct:0a88efdc-6818-4982-b3ca-092e8039d9a0',initialPrompt:'   ',toolApproval:'inherit'});
  assert.equal(result.status,'ready');
  assert.deepEqual(calls.map(call=>call.method),['thread/start','thread/name/set','close']);
});

test('blank new Codex session does not persist an auto reviewer',async()=>{
  const id=randomUUID(),cwd=process.cwd(),calls=[];
  const connect=options=>({async request(method,params){
    calls.push({method,params});
    if(method==='thread/start'){
      assert.deepEqual(params,{cwd,ephemeral:false});
      assert.deepEqual(await options.onRequest('item/commandExecution/requestApproval'),{decision:'decline'});
      return {thread:{id,cwd}};
    }
    if(method==='thread/name/set')return {};
    throw Error('unexpected '+method);
  },async close(){}});
  const launcher=createCodexSessionLauncher({connect,verify:async input=>({...input,handle:input.nativeId,verified:true})});
  const result=await launcher.launch({provider:'codex',cwd,operationId:'codex-direct:40a8c504-9435-4ab0-9e81-4464eab70a18',toolApproval:'auto'});
  assert.equal(result.status,'ready');assert.deepEqual(calls.map(call=>call.method),['thread/start','thread/name/set']);
});

test('initial auto prompt restores the captured native reviewer after starting',async()=>{
  const id=randomUUID(),cwd=process.cwd(),calls=[],prepared=[],restored=[];
  const connect=()=>({async request(method,params){
    calls.push({method,params});
    if(method==='thread/start')return {thread:{id,cwd},approvalsReviewer:'user'};
    if(method==='thread/name/set')return {};
    if(method==='thread/settings/update')return {};
    if(method==='turn/start')return {turn:{id:'first'}};
    throw Error('unexpected '+method);
  },async close(){}});
  const launcher=createCodexSessionLauncher({connect,verify:async input=>({...input,handle:input.nativeId,verified:true}),findTurn:()=>({status:'completed',turnId:'first'})});
  const result=await launcher.launch({provider:'codex',cwd,operationId:'codex-direct:1db86ec1-c1eb-4d96-bbcd-7d4cfc94e2de',initialPrompt:'first',toolApproval:'auto',onReviewerPrepared:value=>prepared.push(value),onReviewerRestored:value=>restored.push(value)});
  assert.equal(result.status,'ready');
  assert.deepEqual(prepared,[{threadId:id,reviewerRestore:'user'}]);assert.deepEqual(restored,[{threadId:id}]);
  assert.deepEqual(calls.filter(c=>c.method==='thread/settings/update').map(c=>c.params),[{threadId:id,approvalsReviewer:'auto_review'},{threadId:id,approvalsReviewer:'user'}]);
});

test('a fresh launcher never makes a named empty, unrelated, or failed initial turn ready',async()=>{
  const id=randomUUID(),cwd=process.cwd(),operationId='codex-direct:15f86ea2-cd80-4b7e-85ba-42beac70d351';let observed={status:'unknown'};
  const launcher=createCodexSessionLauncher({verify:async input=>({...input,handle:input.nativeId,verified:true}),
    findTurn:input=>{assert.deepEqual(input,{threadId:id,clientUserMessageId:'15f86ea2-cd80-4b7e-85ba-42beac70d351',prompt:'be first',firstOnly:true});return observed;}});
  const input={provider:'codex',cwd,handle:id,operationId,initialPrompt:'be first'};
  assert.equal(await launcher.observe(input),null);
  assert.equal((await launcher.reconcile(input)).status,'pending');
  observed={status:'failed',turnId:'bad'};
  assert.equal(await launcher.observe(input),null);
  assert.equal((await launcher.reconcile(input)).status,'failed');
  observed={status:'completed',turnId:'first'};
  assert.equal((await launcher.observe(input)).nativeId,id);
  assert.equal((await launcher.reconcile(input)).status,'ready');
});

test('concurrent retries share the one created thread and first native prompt',async()=>{
  const id=randomUUID(),cwd=process.cwd(),calls=[];let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const connect=()=>({async request(method,params){
    calls.push(method);
    if(method==='thread/start')return {thread:{id,cwd}};
    if(method==='thread/name/set')return {};
    await gate;assert.equal(method,'turn/start');assert.equal(params.input[0].text,'first');return {turn:{id:'turn'}};
  },async close(){calls.push('close');}});
  const launcher=createCodexSessionLauncher({connect,verify:async input=>({...input,handle:input.nativeId,verified:true}),findTurn:()=>({status:'completed',turnId:'turn'})});
  const input={provider:'codex',cwd,operationId:'codex-direct:a25ebc55-7d95-4614-9b12-1023d6823e62',initialPrompt:'first'};
  const first=launcher.launch(input),second=launcher.launch(input);await new Promise(resolve=>setImmediate(resolve));release();
  const [a,b]=await Promise.all([first,second]);
  assert.equal(a.status,'ready');assert.equal(b.status,'ready');
  assert.deepEqual(calls,['thread/start','thread/name/set','turn/start','close']);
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
