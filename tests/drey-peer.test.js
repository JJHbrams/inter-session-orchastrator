import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createDreyPeerTransport} from '../adapters/claude/drey-peer.js';

const root=()=>mkdtemp(join(tmpdir(),'drey-peer-'));
const cwd=resolve('test-project'),configDirectory=resolve('test-claude');
const live=(id,cwd,path)=>({ok:true,sessionId:id,cwd,pid:4312,procStartFt:'134081280000000000',pidDomain:'Win32_Process',pipe:'\\\\.\\pipe\\claude-peer-test',transcriptPath:path});
function setup(worker){
 const id=randomUUID(); const calls=[];
 const transport=createDreyPeerTransport({configDirectory,platform:'win32',worker:async request=>{calls.push(request);return worker(request,id);}});
 return {id,transport,calls};
}
async function planFor(worker=async(request,id)=>live(id,cwd,request.transcriptPath||'')){
 const path=join(await root(),'session.jsonl'),{id,transport,calls}=setup((request,sessionId)=>request.action==='prepare'?live(sessionId,cwd,path):worker(request,sessionId));
 await writeFile(path,''); const result=await transport.prepare({provider:'claude',nativeId:id,cwd},{}); return {path,id,transport,calls,plan:result.plan};
}
const row=(id,extra={})=>JSON.stringify({sessionId:id,...extra})+'\n';

test('prepare snapshots exact transcript offset and worker identity without preserving a token',async()=>{
 const {path,id,plan}=await planFor(); assert.equal(plan.sessionId,id);assert.equal(plan.transcript.offset,0);assert.equal(plan.pipe,'\\\\.\\pipe\\claude-peer-test');assert.equal(JSON.stringify(plan).includes('peerToken'),false);assert.equal(plan.procStartFt,'134081280000000000');
 await appendFile(path,'older');assert.equal(plan.transcript.offset,0);
});
test('send uses an authenticated native worker message and marks only explicit pre-payload refusal not_written',async()=>{
 let request;const {plan,transport}=await planFor(async input=>{request=input;return {state:'written'};});const operationId=randomUUID();
 assert.deepEqual(await transport.send(plan,'hello',operationId),{state:'written'});assert.equal(request.action,'send');assert.match(request.messageId,/^cc-msg-[0-9a-f]{32}$/);assert.equal(request.message,transport.wirePrompt('hello',operationId));assert.equal(JSON.stringify(request).includes('peerToken'),false);
 const refused=createDreyPeerTransport({configDirectory,platform:'win32',worker:async()=>({state:'not_written',reason:'idle changed'})});assert.deepEqual(await refused.send(plan,'hello',operationId),{state:'not_written',reason:'idle changed'});
 const uncertain=createDreyPeerTransport({configDirectory,platform:'win32',worker:async()=>({reason:'connection lost'})});assert.equal((await uncertain.send(plan,'hello',operationId)).state,'unknown');
});
test('observe ignores stale rows and partial JSON, correlates tool continuations, and returns terminal end_turn only',async()=>{
 const {path,id,plan,transport}=await planFor(); const operationId=randomUUID(),prompt='review this',framed=transport.framePrompt(prompt,operationId),user='user-'+operationId,tool='tool-'+operationId,assistant='assistant-'+operationId;
 await appendFile(path,row(id,{type:'user',uuid:'old',origin:{kind:'peer',name:'Session Rooms',fromMode:'prompting',body:'[session-rooms operation:old]\nold'},message:{content:'rewritten'}}));
 assert.deepEqual(await transport.observe(plan,prompt,operationId),{stage:'waiting'});
 await appendFile(path,row(id,{type:'user',uuid:user,origin:{kind:'peer',name:'Session Rooms',fromMode:'prompting',body:framed},message:{content:'rewritten'}}));
 await appendFile(path,row(id,{type:'assistant',uuid:tool,parentUuid:user,message:{stop_reason:'tool_use',content:[{type:'text',text:'checking'}]}}));
 await appendFile(path,row(id,{type:'user',uuid:'result',parentUuid:tool,message:{content:[{type:'tool_result',tool_use_id:'tool-call',content:'data'}]}}));
 assert.deepEqual(await transport.observe(plan,prompt,operationId),{stage:'turn_started'});
 await appendFile(path,row(id,{type:'assistant',uuid:assistant,parentUuid:'result',message:{stop_reason:'end_turn',content:[{type:'text',text:'final answer'}]}}));
 await appendFile(path,row(id,{type:'user',uuid:'human-after',parentUuid:assistant,message:{content:'another prompt'}}));
 await appendFile(path,'{"partial"');
 assert.deepEqual(await transport.observe(plan,prompt,operationId),{stage:'reply',reply:{body:'final answer',turnId:operationId,itemIds:[assistant]}});
});
test('observe treats independent later user input and truncation as conflicts',async()=>{
 const {path,id,plan,transport}=await planFor();const operationId=randomUUID(),prompt='one',framed=transport.framePrompt(prompt,operationId);
 await appendFile(path,row(id,{type:'user',uuid:'u1',origin:{kind:'peer',name:'Session Rooms',fromMode:'prompting',body:framed},message:{content:'rewritten'}}));
 await appendFile(path,row(id,{type:'user',uuid:'other',parentUuid:'u1',message:{content:'human later'}}));
 assert.equal((await transport.observe(plan,prompt,operationId)).stage,'conflict');
 const other=join(await root(),'other.jsonl');await writeFile(other,'x');const bad={...plan,transcript:{...plan.transcript,path:other,offset:2}};assert.equal((await transport.observe(bad,prompt,operationId)).stage,'conflict');
});
test('a new native prompt ends only its own branch of an in-flight room request',async()=>{
 const {path,id,plan,transport}=await planFor(),operationId=randomUUID(),prompt='review';
 const append=value=>appendFile(path,row(id,value));
 const observe=()=>transport.observe(plan,prompt,operationId);
 const root={type:'user',uuid:'peer',promptId:'original',origin:{kind:'peer',name:'Session Rooms',fromMode:'prompting',body:transport.framePrompt(prompt,operationId)}};
 const next={type:'user',uuid:'independent',parentUuid:'peer',promptId:'next',message:{role:'user',content:[{type:'text',text:'next question'}]}};
 const answer=(uuid,parentUuid,body)=>({type:'assistant',uuid,parentUuid,message:{stop_reason:'end_turn',content:body}});
 await append(root);
 await append({...answer('work','peer','working'),message:{stop_reason:'tool_use',content:[{type:'tool_use',id:'job'}]}});
 await append(next);
 await append(answer('different-answer','independent','answer to the other question'));
 assert.deepEqual(await observe(),{stage:'turn_started'});
 await append({...answer('synthetic','work','No response requested.'),isApiErrorMessage:false,model:'<synthetic>'});
 await append(answer('original-final','work','original answer'));
 assert.deepEqual(await observe(),{stage:'reply',reply:{body:'original answer',turnId:operationId,itemIds:['original-final']}});
 await writeFile(path,[root,next,answer('different-answer','independent','unrelated')].map(value=>row(id,value)).join(''));
 assert.deepEqual(await observe(),{stage:'superseded',inputId:'peer',nextInputId:'independent'});
 await append({...root,uuid:'duplicate'});
 assert.equal((await observe()).stage,'conflict');
});
test('observe permits only the exact linked native image turn companion before its reply',async()=>{
 const image='[Image: original 1280x2200, displayed at 1164x2000. Multiply coordinates by 1.10 to map to original image.]';
 const run=async companion=>{
  const {path,id,plan,transport}=await planFor(),operationId=randomUUID(),prompt='inspect image',input='peer-input',imageTool='image-tool',hookOne='hook-one',hookTwo='hook-two',meta='image-meta',thinking='thinking',reply='reply';
  await appendFile(path,row(id,{type:'user',uuid:input,promptId:'prompt-1',origin:{kind:'peer',name:'Session Rooms',fromMode:'prompting',body:transport.framePrompt(prompt,operationId)}}));
  await appendFile(path,row(id,{type:'user',uuid:imageTool,parentUuid:input,message:{content:[{type:'tool_result',content:[{type:'image'}]}]}}));
  await appendFile(path,row(id,{type:'attachment',uuid:hookOne,parentUuid:imageTool,attachment:{type:'hook_success'}}));
  await appendFile(path,row(id,{type:'attachment',uuid:hookTwo,parentUuid:hookOne,attachment:{type:'hook_success'}}));
  await appendFile(path,row(id,{type:'user',uuid:meta,parentUuid:hookTwo,message:{role:'user',content:image},...companion}));
  await appendFile(path,row(id,{type:'assistant',uuid:thinking,parentUuid:meta,message:{stop_reason:'end_turn',content:[{type:'thinking',text:'considering'}]}}));
  await appendFile(path,row(id,{type:'assistant',uuid:reply,parentUuid:thinking,message:{stop_reason:'end_turn',content:[{type:'text',text:'confirmed'}]}}));
  return transport.observe(plan,prompt,operationId);
 };
 assert.equal((await run({isMeta:true,turnCompanion:true,promptId:'prompt-1'})).stage,'reply');
 for(const companion of [
  {isMeta:true,turnCompanion:false,promptId:'prompt-1'},
  {isMeta:true,turnCompanion:true,promptId:'other'},
  {isMeta:true,turnCompanion:true},
  {isMeta:true,turnCompanion:true,promptId:'prompt-1',origin:{kind:'peer'}},
  {isMeta:true,turnCompanion:true,promptId:'prompt-1',parentUuid:'unlinked'},
  {turnCompanion:true,promptId:'prompt-1'},
  {isMeta:true,turnCompanion:true,promptId:'prompt-1',uuid:null},
  {isMeta:true,turnCompanion:true,promptId:'prompt-1',message:{role:'user',content:'ordinary substantive input'}},
  {isMeta:true,turnCompanion:true,promptId:'prompt-1',message:{role:'user',content:[{type:'text',text:image}]}}
 ]) assert.equal((await run(companion)).stage,'conflict');
});
test('prepare rejects incomplete live worker identity',async()=>{
 const path=join(await root(),'s.jsonl');await writeFile(path,'');const id=randomUUID();const transport=createDreyPeerTransport({configDirectory,platform:'win32',worker:async()=>({ok:true,sessionId:id,cwd,pid:1,pipe:'\\\\.\\pipe\\x',transcriptPath:path})});
 assert.equal((await transport.prepare({provider:'claude',nativeId:id,cwd})).ok,false);
});


test('reply remains observable after a turn appends more than a fixed read window',async()=>{
 const {path,id,plan,transport}=await planFor(),operationId=randomUUID(),prompt='긴 작업';
 await appendFile(path,row(id,{type:'user',uuid:'start',origin:{
  kind:'peer',name:'Session Rooms',fromMode:'prompting',body:transport.framePrompt(prompt,operationId)
 }}));
 for(let i=0;i<4;i++){
  await appendFile(path,row(id,{type:'api-request',sample:'x'.repeat(580000)}));
 }
 await appendFile(path,row(id,{type:'assistant',uuid:'end',parentUuid:'start',
  message:{stop_reason:'end_turn',content:[{type:'text',text:'답변'}]}
 }));
 assert.equal((await transport.observe(plan,prompt,operationId)).reply?.body,'답변');
});
