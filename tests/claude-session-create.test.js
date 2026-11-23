import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createClaudeSessionLauncher, verifyClaudeInitialPrompt} from '../adapters/claude/session-create.js';

const id='11111111-1111-4111-8111-111111111111';
const binding={provider:'claude',nativeId:id,handle:id,cwd:'C:/work',host:'claude/local',mode:'resume',incarnation:'claude-direct:test',verified:true,capabilities:{transport:'claude-direct',automaticInput:true,followup:true}};
function child(code=0){const c=new EventEmitter();c.kill=()=>{};queueMicrotask(()=>c.emit('close',code,null));return c}

test('blank native Claude create preserves the legacy tool-free readiness turn',async()=>{
 const calls=[];let observed=0;const launcher=createClaudeSessionLauncher({spawnProcess:(command,args,options)=>{calls.push({command,args,options});return child()},verify:async input=>{observed++;return observed>0?binding:null}});
 const result=await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,onCreated:n=>assert.equal(n,id)});
 assert.equal(result.status,'ready');assert.equal(calls.length,1);assert.equal(calls[0].options.cwd,'C:/work');assert.equal(calls[0].options.shell,false);assert.equal(calls[0].options.windowsHide,true);assert.deepEqual(calls[0].options.stdio,['ignore','ignore','ignore']);assert.deepEqual(calls[0].args,['--print','--session-id',id,'--tools','','--','Initialize this Session Rooms conversation. Do not use tools; reply with a brief readiness confirmation.']);
});

test('a supplied initial prompt is one exact CLI argument under the native approval policy',async()=>{
 const calls=[],prompt='- review this\nthen use the available host tools';
 const launcher=createClaudeSessionLauncher({spawnProcess:(_command,args)=>{calls.push(args);return child()},verify:async()=>binding,verifyInitialPrompt:async input=>input.prompt===prompt});
 const result=await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,initialPrompt:prompt,toolApproval:'inherit'});
 assert.equal(result.status,'ready');assert.deepEqual(calls[0],['--print','--session-id',id,'--',prompt]);
});

test('an explicit decline keeps native allowed tools and rejects further approval prompts',async()=>{
 const calls=[],prompt='Use no host tools.';
 const launcher=createClaudeSessionLauncher({spawnProcess:(_command,args)=>{calls.push(args);return child()},verify:async()=>binding,verifyInitialPrompt:async()=>true,permissionPolicy:async()=>({allowAuto:true})});
 await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,initialPrompt:prompt,toolApproval:'decline'});
 assert.deepEqual(calls[0],['--print','--session-id',id,'--permission-prompts','none','--',prompt]);
 assert.equal(calls[0].includes('--tools'),false);
});

test('new Claude session does not override a restrictive project permission mode',async()=>{
 const calls=[],prompt='Keep plan mode.';
 const launcher=createClaudeSessionLauncher({spawnProcess:(_command,args)=>{calls.push(args);return child()},verify:async()=>binding,verifyInitialPrompt:async()=>true,permissionPolicy:async()=>({allowAuto:false,reason:'restrictive_native_mode'})});
 await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,initialPrompt:prompt,toolApproval:'auto'});
 assert.deepEqual(calls[0],['--print','--session-id',id,'--',prompt]);
});

test('an explicit auto choice uses Claude native automatic permission mode',async()=>{
 const calls=[],prompt='Run the room-owned task.';
 const launcher=createClaudeSessionLauncher({spawnProcess:(_command,args)=>{calls.push(args);return child()},verify:async()=>binding,verifyInitialPrompt:async()=>true,permissionPolicy:async()=>({allowAuto:true})});
 await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,initialPrompt:prompt,toolApproval:'auto'});
 assert.deepEqual(calls[0],['--print','--session-id',id,'--permission-mode','auto','--',prompt]);
});

test('option-like first user text is protected by the end-of-options delimiter',async()=>{
 const calls=[],prompt='--help';
 const launcher=createClaudeSessionLauncher({spawnProcess:(_command,args)=>{calls.push(args);return child()},verify:async()=>binding,verifyInitialPrompt:async()=>true});
 await launcher.launch({provider:'claude',cwd:'C:/work',operationId:id,initialPrompt:prompt});
 assert.deepEqual(calls[0],['--print','--session-id',id,'--',prompt]);
});

test('passive observation needs exact transcript evidence and a usable direct binding for supplied prompts',async()=>{
 const prompt='Keep this exact first request.';let evidence=false;
 const launcher=createClaudeSessionLauncher({verify:async()=>binding,verifyInitialPrompt:async input=>evidence&&input.prompt===prompt});
 assert.equal(await launcher.observe({provider:'claude',cwd:'C:/work',operationId:id,handle:id,initialPrompt:prompt}),null);
 evidence=true;assert.equal((await launcher.observe({provider:'claude',cwd:'C:/work',operationId:id,handle:id,initialPrompt:prompt})).nativeId,id);
 const unusable={...binding,capabilities:{...binding.capabilities,automaticInput:false}};
 const blocked=createClaudeSessionLauncher({verify:async()=>unusable,verifyInitialPrompt:async()=>true});
 assert.equal(await blocked.observe({provider:'claude',cwd:'C:/work',operationId:id,handle:id,initialPrompt:prompt}),null);
});

test('production transcript verifier accepts only one verified native transcript with the exact user text',async()=>{
 const config=await mkdtemp(join(tmpdir(),'claude-create-transcript-')),project=join(config,'projects','project');await mkdir(project,{recursive:true});
 const prompt='- exact\nmultiline prompt';
 await writeFile(join(project,id+'.jsonl'),JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',message:{content:prompt}})+'\n'+'x'.repeat(2_100_000));
 assert.equal(await verifyClaudeInitialPrompt({nativeId:id,cwd:'C:/work',prompt,configDirectory:config}),true);
 assert.equal(await verifyClaudeInitialPrompt({nativeId:id,cwd:'C:/work',prompt:prompt+' changed',configDirectory:config}),false);
 await writeFile(join(project,id+'.jsonl'),[
  JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',message:{content:'an earlier actual user turn'}}),
  JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',message:{content:prompt}})
 ].join('\n')+'\n');
 assert.equal(await verifyClaudeInitialPrompt({nativeId:id,cwd:'C:/work',prompt,configDirectory:config}),false);
 await writeFile(join(project,id+'.jsonl'),[
  JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',isMeta:true,message:{content:'Engram startup metadata'}}),
  JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',isSidechain:true,message:{content:'sidechain'}}),
  JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',message:{content:[{type:'tool_result',tool_use_id:'bootstrap'}]}}),
  JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',message:{content:prompt}})
 ].join('\n')+'\n');
 assert.equal(await verifyClaudeInitialPrompt({nativeId:id,cwd:'C:/work',prompt,configDirectory:config}),true);
 const duplicate=join(config,'projects','duplicate');await mkdir(duplicate);await writeFile(join(duplicate,id+'.jsonl'),JSON.stringify({sessionId:id,cwd:'C:/work',type:'user',message:{content:prompt}})+'\n');
 assert.equal(await verifyClaudeInitialPrompt({nativeId:id,cwd:'C:/work',prompt,configDirectory:config}),false);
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
