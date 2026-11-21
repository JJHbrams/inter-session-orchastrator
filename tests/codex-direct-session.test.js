import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createCodexSessionAdapter} from '../adapters/codex/direct-session.js';

const nativeId=randomUUID(), requestId=randomUUID(), prompt='Room request';
const binding={provider:'codex',host:'codex/local',nativeId,cwd:'C:/work',handle:nativeId,incarnation:'codex-direct:test'};
function fixture(options={}){
  const calls=[], flags={closed:0};
  let client;
  const connect=callbacks=>{
    client=callbacks;
    return {async request(method,params){
      calls.push({method,params});
      if(method==='thread/read'||method==='thread/resume'){
        if(method==='thread/resume'&&options.external)throw Object.assign(Error('thread already has an active writer'),{code:-32600});
        return {thread:{id:nativeId,cwd:'C:\\work'},cwd:'C:\\work'};
      }
      if(method==='thread/queue/list')return {data:options.queued?.()||[]};
      if(method==='thread/queue/add'){
        if(options.ambiguous)throw Error('connection lost after write');
        return {queuedSubmission:{id:'native-queue-id',clientUserMessageId:params.clientUserMessageId}};
      }
      throw Error('Unexpected RPC '+method);
    },async close(){flags.closed++;}};
  };
  const adapter=createCodexSessionAdapter({verifyThread:async()=>({...binding,verified:true}),connect,
    findTurn:async()=>({status:'unknown'}),...options});
  return {adapter,calls,flags,client:()=>client};
}

test('exact native session receives one queued input after its receipt is stored',async()=>{
  const f=fixture();
  const result=await f.adapter.send(binding,{...binding,nativeId:undefined,native_id:nativeId},prompt,requestId,{
    onPrepared:receipt=>{assert.equal(receipt.transport,'codex-direct');assert.ok(!f.calls.some(c=>c.method==='thread/queue/add'));}});
  assert.equal(result.stage,'input_accepted');assert.equal(result.receipt.queuedSubmissionId,'native-queue-id');
  const added=f.calls.filter(c=>c.method==='thread/queue/add');
  assert.equal(added.length,1);assert.equal(added[0].params.threadId,nativeId);
  assert.equal(added[0].params.clientUserMessageId,result.receipt.operationId);
  assert.deepEqual(added[0].params.input,[{type:'text',text:prompt}]);await f.adapter.close();
});

test('a restart or external writer never appends the accepted message again',async()=>{
  const f=fixture({external:true});
  const first=await f.adapter.send(binding,binding,prompt,requestId);
  assert.equal((await f.adapter.send(binding,binding,prompt,requestId,{receipt:first.receipt,observeOnly:true})).stage,'input_accepted');
  await f.adapter.close();
  const second=fixture({findTurn:async input=>{
    assert.equal(input.clientUserMessageId,first.receipt.operationId);assert.equal(input.prompt,prompt);
    return {status:'completed',turnId:'native-turn',body:'native answer',itemIds:['user','assistant']};
  }});
  const result=await second.adapter.send(binding,binding,prompt,requestId,{receipt:first.receipt,observeOnly:true});
  assert.deepEqual(result.reply,{body:'native answer',turnId:first.receipt.operationId,itemIds:['user','assistant']});
  assert.equal(result.receipt.nativeTurnId,'native-turn');assert.deepEqual(second.calls,[]);
});

test('a lost native queue acknowledgment remains observe-only',async()=>{
  const f=fixture({ambiguous:true});
  const result=await f.adapter.send(binding,binding,prompt,requestId);
  assert.equal(result.ok,false);assert.notEqual(result.notRecorded,true);assert.ok(result.receipt);
  const observed=await f.adapter.send(binding,binding,prompt,requestId,{receipt:result.receipt,observeOnly:true});
  assert.equal(observed.stage,'unknown');assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,1);
  await f.adapter.close();
});

test('an acknowledged-by-provider item recovers after restart without submitting a second input',async()=>{
  const first=fixture({ambiguous:true});
  const {receipt}=await first.adapter.send(binding,binding,prompt,requestId);
  await first.adapter.close();
  const item={id:'before-crash',clientUserMessageId:receipt.operationId,input:[{type:'text',text:prompt}]};
  const after=fixture({queued:()=>[item]});
  const result=await after.adapter.send(binding,binding,prompt,requestId,{receipt,observeOnly:true});
  assert.equal(result.stage,'input_accepted');assert.equal(result.receipt.queuedSubmissionId,item.id);
  assert.ok(after.calls.some(c=>c.method==='thread/resume'));
  assert.ok(!after.calls.some(c=>c.method==='thread/queue/add'));
  await after.adapter.close();
});

test('only the correlated Codex turn can request one-time tool approval',async()=>{
  const asked=[];const f=fixture({requestPermission:async r=>{asked.push(r);return true;}});
  const {receipt}=await f.adapter.send(binding,binding,prompt,requestId);
  const p={threadId:nativeId,turnId:'turn',itemId:'tool',command:'git status',cwd:binding.cwd};
  const client=f.client(),method='item/commandExecution/requestApproval';
  assert.deepEqual(await client.onRequest(method,p,1),{decision:'decline'});
  client.onNotification('item/started',{...p,item:{type:'userMessage',clientId:receipt.operationId,content:[{type:'text',text:prompt}]}});
  assert.deepEqual(await client.onRequest(method,p,2),{decision:'accept'});
  assert.equal(asked.length,1);assert.equal(asked[0].requestId,requestId);assert.equal(asked[0].operationId,receipt.operationId);
  assert.deepEqual(await client.onRequest(method,{...p,additionalPermissions:{network:true}},3),{decision:'decline'});
  client.onNotification('turn/completed',{threadId:nativeId,turn:{id:'turn'}});
  assert.deepEqual(await client.onRequest(method,p,4),{decision:'decline'});await f.adapter.close();
});

test('passes provider-verified native policy to the approval card',async()=>{
  const asked=[];const policy={approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandboxMode:'managed'};
  const f=fixture({verifyThread:async()=>({...binding,verified:true,capabilities:{nativeAccess:policy}}),requestPermission:async r=>{asked.push(r);return true;}});
  const {receipt}=await f.adapter.send(binding,binding,prompt,requestId);
  const p={threadId:nativeId,turnId:'turn',itemId:'tool',command:'git status',cwd:binding.cwd,availableDecisions:['accept','decline']};
  const client=f.client();client.onNotification('item/started',{...p,item:{type:'userMessage',clientId:receipt.operationId,content:[{type:'text',text:prompt}]}});
  assert.deepEqual(await client.onRequest('item/commandExecution/requestApproval',p,1),{decision:'accept'});
  assert.deepEqual(f.calls.find(c=>c.method==='thread/resume').params,{threadId:nativeId,excludeTurns:true,approvalPolicy:'on-request',approvalsReviewer:'auto_review'});assert.deepEqual(receipt.nativeAccess,policy);assert.deepEqual(asked[0].nativeAccess,policy);assert.equal(asked[0].nativeSessionOption,false);await f.adapter.close();
});

test('uses a native session approval only when Codex explicitly offers it',async()=>{
  const asked=[];const f=fixture({requestPermission:async r=>{asked.push(r);return {approved:true,scope:'native-session'};}});
  const {receipt}=await f.adapter.send(binding,binding,prompt,requestId);
  const base={threadId:nativeId,turnId:'turn',itemId:'tool',command:'git status',cwd:binding.cwd};
  const client=f.client();client.onNotification('item/started',{...base,item:{type:'userMessage',clientId:receipt.operationId,content:[{type:'text',text:prompt}]}});
  assert.deepEqual(await client.onRequest('item/commandExecution/requestApproval',{...base,availableDecisions:['accept','decline']},1),{decision:'decline'});
  assert.equal(asked[0].nativeSessionOption,false);
  assert.deepEqual(await client.onRequest('item/commandExecution/requestApproval',{...base,availableDecisions:['accept','acceptForSession','decline']},2),{decision:'acceptForSession'});
  assert.equal(asked[1].nativeSessionOption,true);await f.adapter.close();
});
