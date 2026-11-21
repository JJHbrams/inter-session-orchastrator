import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createClaudeSessionLauncher} from '../adapters/claude/session-create.js';

const id='11111111-1111-4111-8111-111111111111';
const binding={provider:'claude',nativeId:id,handle:id,cwd:'C:/work',host:'claude/local',mode:'resume',incarnation:'claude-direct:test',verified:true,capabilities:{transport:'claude-direct'}};
function child(code=0){const c=new EventEmitter();c.kill=()=>{};queueMicrotask(()=>c.emit('close',code,null));return c}

test('native Claude create uses one durable UUID, requested cwd, and no tools',async()=>{
 const calls=[];let observed=0;const launcher=createClaudeSessionLauncher({spawnProcess:(command,args,options)=>{calls.push({command,args,options});return child()},verify:async input=>{observed++;return observed>0?binding:null}});
 const result=await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,onCreated:n=>assert.equal(n,id)});
 assert.equal(result.status,'ready');assert.equal(calls.length,1);assert.equal(calls[0].options.cwd,'C:/work');assert.equal(calls[0].options.shell,false);assert.equal(calls[0].options.windowsHide,true);assert.deepEqual(calls[0].options.stdio,['ignore','ignore','ignore']);assert.deepEqual(calls[0].args.slice(0,2),['--print','Initialize this Session Rooms conversation. Do not use tools; reply with a brief readiness confirmation.']);assert.deepEqual(calls[0].args.slice(2),['--session-id',id,'--tools','']);
});

test('definite CLI failure is failed and is not retried',async()=>{
 let launches=0;const launcher=createClaudeSessionLauncher({spawnProcess:()=>{launches++;return child(2)},verify:async()=>null});
 const result=await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id});
 assert.equal(result.status,'failed');assert.equal(launches,1);
});

test('successful exit without native catalog evidence stays pending',async()=>{
 const launcher=createClaudeSessionLauncher({spawnProcess:()=>child(0),verify:async()=>null});
 const result=await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id});
 assert.equal(result.status,'pending');assert.equal(result.handle,id);
});
