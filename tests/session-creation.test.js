import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {Store} from '../services/coordinator/store.js';import {SessionCreationService} from '../services/coordinator/session-creation.js';import {createOrcaSessionCreateAdapter} from '../adapters/orca/session-create.js';
const caps={transport:'orca-native-chat',followup:true,automaticInput:true,nativeChat:{runtimeId:'runtime',fence:4}};
function binding(provider,cwd,handle='tab',nativeId='native'){return {provider,cwd,handle,nativeId,host:'orca/local',profile:'default',mode:'live_attach',ownership:'owned',incarnation:'runtime:4',verified:true,capabilities:caps}}
function fixture(result){const cwd=mkdtempSync(join(tmpdir(),'session-create-')),store=new Store(),room=store.createRoom('create',null,cwd);let launches=0,reconciles=0;const ready={status:'ready',nativeId:'native',handle:'tab',binding:binding('codex',cwd)};const launcher={createOperationId:()=>`1234567890123-${'a'.repeat(32)}`,launch:async input=>{launches++;return result?result(input):ready},reconcile:async input=>{reconciles++;return {status:'pending',handle:input.handle}}};return {cwd,store,room,launcher,service:new SessionCreationService(store,{launcher}),counts:()=>({launches,reconciles})}}
test('persists a verified native binding and joins a dispatchable native-chat participant',async()=>{const f=fixture(),made=await f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'one'});assert.equal(made.status,'ready');assert.equal(made.binding.incarnation,'runtime:4');const stored=f.store.room(f.room.id).members[0];assert.equal(JSON.parse(stored.capabilities).transport,'orca-native-chat');assert.equal(stored.incarnation,'runtime:4');});
test('pending handle persists and concurrent same key performs one launch',async()=>{let release;const gate=new Promise(resolve=>release=resolve);const f=fixture(async()=>{await gate;return {status:'pending',handle:'tab'}});const a=f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'same'}),b=f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'same'});release();const [first,second]=await Promise.all([a,b]);assert.equal(first.handle,'tab');assert.equal(second.handle,'tab');assert.equal(f.counts().launches,1);assert.equal(f.service.forRoom(f.room.id)[0].handle,'tab');});
test('persists an exact optional first prompt and replays it through launch, reconcile, and observation',async()=>{
 const f=fixture(()=>({status:'pending',handle:'tab'})),prompt='  You are the imaging reviewer.\n\nKeep this indentation.  ';
 let launched,reconciled,observed;
 f.launcher.launch=async input=>{launched=input;return {status:'pending',handle:'tab'}};
 const made=await f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'prompt',initialPrompt:prompt,toolApproval:'decline'});
 assert.equal(made.initialPrompt,prompt);assert.equal(launched.initialPrompt,prompt);assert.equal(launched.toolApproval,'decline');
 f.launcher.reconcile=async input=>{reconciled=input;return {status:'pending',handle:'tab'}};
 await f.service.reconcile(f.room.id,made.id);assert.equal(reconciled.initialPrompt,prompt);assert.equal(reconciled.toolApproval,'decline');
 f.service.observe=async input=>{observed=input;return null};
 await f.service.observePending(f.room.id,made.id);assert.equal(observed.initialPrompt,prompt);
 assert.equal(f.service.forRoom(f.room.id)[0].initialPrompt,prompt);
 f.store.db.close();
});
test('treats whitespace-only first prompts as empty, bounds content, and conflicts on changed content',async()=>{
 const f=fixture(()=>({status:'pending',handle:'tab'})),base={provider:'codex',cwd:f.cwd,requestKey:'prompt-key'};
 const empty=await f.service.create(f.room.id,{...base,initialPrompt:' \n\t '});assert.equal(empty.initialPrompt,null);
 assert.equal((await f.service.create(f.room.id,base)).id,empty.id);
 const legacy={...base,requestKey:'legacy-policy'};
 f.launcher.createOperationId=()=>`1234567890123-${'b'.repeat(32)}`;
 await f.service.create(f.room.id,{...legacy,toolApproval:'decline'});
 assert.throws(()=>f.service.create(f.room.id,{...legacy,toolApproval:'inherit',initialPrompt:'decline'}),/conflict/);
 const policy={...base,requestKey:'policy-only'};
 f.launcher.createOperationId=()=>`1234567890123-${'c'.repeat(32)}`;
 await f.service.create(f.room.id,{...policy,toolApproval:'auto'});
 assert.throws(()=>f.service.create(f.room.id,{...policy,toolApproval:'inherit'}),/conflict/);
 assert.throws(()=>f.service.create(f.room.id,{...base,initialPrompt:'actual role'}),/conflict/);
 assert.throws(()=>f.service.create(f.room.id,{...base,requestKey:'too-long',initialPrompt:'x'.repeat(8001)}),/8000/);
 f.store.db.close();
});
test('a background room refresh preserves a terminal native first-turn failure without relaunching',async()=>{
 const f=fixture(()=>({status:'pending',handle:'native-thread'}));
 f.launcher.createOperationId=()=> 'codex-direct:aa361f81-d499-4f0a-877d-bbd614616de7';
 f.launcher.reconcile=async input=>{
   assert.equal(input.initialPrompt,'review');
   return {status:'failed',error:'initial turn interrupted'};
 };
 const creation=await f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'new',initialPrompt:'review'});
 assert.equal((await f.service.observePending(f.room.id,creation.id)).status,'failed');
 assert.equal(f.counts().launches,1);
 assert.equal(f.store.room(f.room.id).members.length,0);
 f.store.db.close();
});
test('lost reply replays only the stored operation and payload during reconciliation',async()=>{const f=fixture(()=>({status:'unknown',handle:'tab'})),made=await f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'lost',model:'m',effort:'e'});let seen;f.launcher.reconcile=async input=>{seen=input;return {status:'pending',handle:'tab'}};await f.service.reconcile(f.room.id,made.id);assert.equal(seen.operationId,made.operationId);assert.deepEqual([seen.provider,seen.cwd,seen.handle,seen.model,seen.effort],['codex',f.cwd,'tab','m','e']);assert.equal(f.counts().launches,1);});
test('rejects paused room before launch',async()=>{const f=fixture();f.store.pause(f.room.id,true);assert.throws(()=>f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'x'}),/unavailable or paused/);assert.equal(f.counts().launches,0);});
test('adapter uses same-op replay as a new Chat with no prompt or focus',async()=>{const calls=[],cwd='C:/work';const adapter=createOrcaSessionCreateAdapter({ensureWorkspace:async()=>{},observe:async input=>binding(input.provider,input.cwd,input.handle,'provider-id'),run:async(c,a)=>{calls.push([c,a]);return {stdout:JSON.stringify({result:{outcome:{kind:'structured',sessionId:'outer-session-id',handle:'tab'}}})}}});const outcome=await adapter.launch({provider:'codex',cwd,operationId:`1234567890123-${'b'.repeat(32)}`});assert.equal(outcome.nativeId,'provider-id');assert.ok(calls[0][1].includes('--retry-launch'));assert.deepEqual(calls[0][1].slice(4,6),['--surface','chat']);assert.ok(!calls[0][1].includes('--prompt'));assert.ok(!calls[0][1].includes('--focus'));});
test('a cached structured handle without a native provider ID remains actionable pending',async()=>{const adapter=createOrcaSessionCreateAdapter({ensureWorkspace:async()=>{},observe:async()=>null,run:async()=>({stdout:JSON.stringify({result:{outcome:{kind:'structured',sessionId:'outer-session-id',handle:'structured-agent-session-handle'}}})})});const result=await adapter.launch({provider:'claude',cwd:'C:/work',operationId:`1234567890123-${'c'.repeat(32)}`});assert.equal(result.status,'pending');assert.equal(result.handle,'structured-agent-session-handle');assert.match(result.error,/대화 ID를 아직 확인/);});
test('JSON selector absence alone permits folder registration and an expired replay fails without creating a replacement',async()=>{let show=0;const calls=[],operationId=`1234567890123-${'e'.repeat(32)}`,adapter=createOrcaSessionCreateAdapter({run:async(_,args)=>{calls.push(args);if(args[0]==='worktree'){if(++show===1)throw {stdout:JSON.stringify({error:{code:'selector_not_found'}})};return {stdout:'{}'};}if(args[0]==='repo')return {stdout:'{}'};throw {stdout:JSON.stringify({error:{code:'agent_session_operation_unknown',message:'unknown'}})};}});const result=await adapter.launch({provider:'codex',cwd:'C:/new',operationId});assert.equal(result.status,'failed');assert.match(result.error,/원래 생성 요청을 찾을 수 없어요/);const launch=calls.at(-1);assert.deepEqual(launch.slice(0,9),['agent','launch','--agent','codex','--surface','chat','--worktree','path:C:/new','--retry-launch']);assert.equal(launch[9],operationId);});
test('reconcile replays the original legacy operation ID and preserves an indeterminate result',async()=>{const calls=[],operationId=`1234567890123-${'f'.repeat(32)}`,adapter=createOrcaSessionCreateAdapter({ensureWorkspace:async()=>{},observe:async()=>null,run:async(_,args)=>{calls.push(args);throw {stdout:JSON.stringify({error:{code:'runtime_unavailable',message:'restarting'}})};}});const result=await adapter.reconcile({provider:'claude',cwd:'C:/work',handle:'structured-agent-session-old',operationId});assert.equal(result.status,'pending');assert.equal(calls.length,1);assert.deepEqual(calls[0].slice(7,10),['path:C:/work','--retry-launch',operationId]);});
test('adapter registers a requested new folder once and confirms it before launch',async()=>{const calls=[];let shown=0;const adapter=createOrcaSessionCreateAdapter({observe:async input=>binding(input.provider,input.cwd,input.handle),run:async(_,args)=>{calls.push(args);if(args[0]==='worktree'){shown++;if(shown===1)throw Error('selector_not_found');return {stdout:'{}'};}if(args[0]==='repo')return {stdout:'{}'};return {stdout:JSON.stringify({result:{outcome:{kind:'structured',sessionId:'h',handle:'tab'}}})};}});await adapter.launch({provider:'claude',cwd:'C:/new',operationId:`1234567890123-${'d'.repeat(32)}`});assert.deepEqual(calls.slice(0,3).map(x=>x[0]),['worktree','repo','worktree']);assert.deepEqual(calls[1],['repo','add','--path','C:/new','--kind','folder','--json']);});

test('a created Codex participant retains its selected policy through reconcile and replay',async()=>{
 const f=fixture(()=>({status:'pending',handle:'thread'}));
 f.launcher.createOperationId=()=> 'codex-direct:aa361f81-d499-4f0a-877d-bbd614616de7';
 const req={provider:'codex',cwd:f.cwd,requestKey:'policy',toolApproval:'decline'};
 const pending=await f.service.create(f.room.id,req);
 f.launcher.reconcile=async()=>({status:'ready',nativeId:'thread',handle:'thread',binding:{provider:'codex',cwd:f.cwd,nativeId:'thread',handle:'thread',incarnation:'v1',host:'codex/local',mode:'resume',ownership:'owned',verified:true,capabilities:{transport:'codex-direct',followup:true,automaticInput:true}}});
 assert.equal((await f.service.reconcile(f.room.id,pending.id)).status,'ready');
 assert.equal(f.store.room(f.room.id).members[0].tool_approval,'decline');
 assert.equal((await f.service.create(f.room.id,req)).id,pending.id);
 assert.throws(()=>f.service.create(f.room.id,{...req,toolApproval:'inherit'}),/conflict/);
 assert.throws(()=>f.service.create(f.room.id,{...req,provider:'claude'}),/conflict/);
 f.store.db.close();
});

test('new Codex creation durably latches and clears its reviewer restore callback',async()=>{
 const f=fixture(()=>({status:'pending',handle:'thread'}));f.launcher.createOperationId=()=> 'codex-direct:aa361f81-d499-4f0a-877d-bbd614616de7';
 f.launcher.launch=async input=>{await input.onCreated('thread');await input.onReviewerPrepared({threadId:'thread',reviewerRestore:'user'});assert.equal(f.service.get(f.room.id,f.service.forRoom(f.room.id)[0].id).reviewerRestore,'user');return {status:'pending',handle:'thread'}};
 const made=await f.service.create(f.room.id,{provider:'codex',cwd:f.cwd,requestKey:'reviewer',initialPrompt:'first',toolApproval:'auto'});
 f.launcher.reconcile=async input=>{assert.deepEqual(input.pendingReviewerRestore,{threadId:'thread',reviewerRestore:'user'});await input.onReviewerRestored({threadId:'thread'});return {status:'pending',handle:'thread'}};
 await f.service.reconcile(f.room.id,made.id);assert.equal(f.service.get(f.room.id,made.id).reviewerRestore,null);f.store.db.close();
});
