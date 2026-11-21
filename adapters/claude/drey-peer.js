import {randomBytes} from 'node:crypto';
import {open, readdir, stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {dirname, isAbsolute, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const normalize=value=>String(value||'').replaceAll('\\','/').replace(/\/+$/,'').toLowerCase();
const nativeId=value=>value?.nativeId||value?.native_id;
const fail=(reasonCode,reason=reasonCode)=>({ok:false,reasonCode,reason});
const senderName='Session Rooms';
const previousSenderName='Session Rooms connectivity check';

function frame(prompt,operationId){ return `[session-rooms operation:${operationId}]\n${prompt}`; }
function wire(prompt,operationId,name=senderName){
 return '<cross-session-message from-name="'+name+'" from-mode="prompting">\n'+
  frame(prompt,operationId)+'\n</cross-session-message>';
}
function text(content){
 if(typeof content==='string') return content;
 if(Array.isArray(content)) return content.filter(x=>x?.type==='text').map(x=>x.text||'').join('\n');
 return '';
}
function rowId(row){ return row?.uuid||row?.id; }
function parentId(row){ return row?.parentUuid||row?.parent_uuid||row?.parentId||row?.parent_id; }
function sourceIdentity(info){ return {size:Number(info.size),mtimeMs:Number(info.mtimeMs),ino:info.ino==null?null:Number(info.ino),dev:info.dev==null?null:Number(info.dev)}; }
function sameFile(source,info){
 if(Number(info.size)<source.offset) return false;
 if(source.dev!=null&&source.ino!=null&&Number(info.dev)!==source.dev) return false;
 if(source.dev!=null&&source.ino!=null&&Number(info.ino)!==source.ino) return false;
 return true;
}

// Read only complete appended records, with a bounded buffer for each line.
async function* completeLines(file,start,end,maxLineBytes){
 let chunks=[],length=0;
 for(let offset=start;offset<end;){
  const buffer=Buffer.allocUnsafe(Math.min(65536,end-offset));
  const {bytesRead}=await file.read(buffer,0,buffer.length,offset);
  if(!bytesRead)break;
  offset+=bytesRead;
  for(let cursor=0;cursor<bytesRead;){
   const newline=buffer.indexOf(10,cursor);
   const complete=newline>=0&&newline<bytesRead;
   const next=complete?newline:bytesRead;
   length+=next-cursor;
   if(length<=maxLineBytes)chunks.push(buffer.subarray(cursor,next));
   else chunks=[];
   if(complete){
    yield length<=maxLineBytes?Buffer.concat(chunks,length).toString('utf8'):null;
    chunks=[];length=0;
   }
   cursor=next+Number(complete);
  }
 }
}
function toolContinuation(row){
 const blocks=row.message?.content;
 return Array.isArray(blocks)&&blocks.length>0&&blocks.every(block=>block?.type==='tool_result');
}
function nonemptyString(value){ return typeof value==='string'&&value.trim()!==''; }
function isNewUserPrompt(row,inputPromptId,chain){
 const content=row.message?.content;
 const hasText=nonemptyString(content)||(Array.isArray(content)&&
  content.every(block=>['text','image'].includes(block?.type))&&
  content.some(block=>block.type==='text'&&nonemptyString(block.text)));
 return row.type==='user'&&row.message?.role==='user'&&hasText&&
  !row.isMeta&&!row.turnCompanion&&!row.isCompactSummary&&!Object.hasOwn(row,'origin')&&
  nonemptyString(rowId(row))&&chain.has(parentId(row))&&
  nonemptyString(inputPromptId)&&nonemptyString(row.promptId)&&row.promptId!==inputPromptId;
}
function imageTurnCompanion(row,inputPromptId,chain){
 const parent=parentId(row),body=row?.message?.content;
 return row?.type==='user'&&row.isMeta===true&&row.turnCompanion===true&&
  !Object.hasOwn(row,'origin')&&nonemptyString(inputPromptId)&&row.promptId===inputPromptId&&
  nonemptyString(rowId(row))&&chain.has(parent)&&row.message?.role==='user'&&typeof body==='string'&&
  /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/.test(body);
}

async function defaultWorker(request,{scriptPath,spawnProcess=spawn,timeoutMs=5000}={}){
 return await new Promise(resolve=>{
  const child=spawnProcess('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',scriptPath],{windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
  let output='',settled=false;
  const done=value=>{if(!settled){settled=true;resolve(value);}};
  const timer=setTimeout(()=>{try{child.kill();}catch{} done({ok:false,reasonCode:'peer_worker_timeout',reason:'Drey peer 확인 시간이 초과됐어.'});},timeoutMs);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
   if(settled)return;
   output+=chunk;
   if(Buffer.byteLength(output)>131072){
    done(fail('peer_worker_protocol','Drey peer 응답이 너무 커.'));
    child.kill();
   }
  });
  child.stdin.on('error',()=>done(fail('peer_worker_write','Drey peer 도우미의 입력이 닫혔어.')));
  child.once('error',()=>done({ok:false,reasonCode:'peer_worker_unavailable',reason:'Drey peer 확인 도구를 시작하지 못했어.'}));
  child.once('close',()=>{clearTimeout(timer);try{done(JSON.parse(output.trim()));}catch{done({ok:false,reasonCode:'peer_worker_protocol',reason:'Drey peer 확인 결과를 읽지 못했어.'});}});
  child.stdin.end(JSON.stringify(request));
 });
}

export function createDreyPeerTransport({
 configDirectory, platform=process.platform, worker, fileStat=stat,
 spawnProcess=spawn, workerTimeoutMs=5000, maxLineBytes=8_000_000
}={}){
 const resolved=resolve(configDirectory||'.');
 const scriptPath=join(dirname(fileURLToPath(import.meta.url)),'drey-peer.ps1');
 const runWorker=worker||((request)=>defaultWorker(request,{scriptPath,spawnProcess,timeoutMs:workerTimeoutMs}));
 const invoke=async request=>{try{return await runWorker(request);}catch{return fail('peer_worker_unavailable','Drey peer 확인 도구를 실행하지 못했어.');}};
 async function transcriptFor(sessionId,discovered){
  if(discovered.transcriptPath) return discovered.transcriptPath; // test-only worker injection; registry never supplies this.
  let entries;try{entries=await readdir(join(resolved,'projects'),{withFileTypes:true});}catch{return null;}
  const hits=[];for(const entry of entries){if(!entry.isDirectory())continue;const path=join(resolved,'projects',entry.name,sessionId+'.jsonl');try{if((await fileStat(path)).isFile())hits.push(path);}catch{}}
  return hits.length===1?hits[0]:null;
 }
 async function prepare(binding,owner){
  const sessionId=nativeId(binding);
  if(platform!=='win32') return fail('peer_windows_required','Drey 열린 세션 전달은 Windows에서만 가능해.');
  if(binding?.provider!=='claude'||!uuid.test(sessionId||'')||typeof binding.cwd!=='string'||!isAbsolute(binding.cwd)) return fail('identity_changed','원래 Claude 세션 ID와 작업 폴더를 확인하지 못했어.');
  const discovered=await invoke({action:'prepare',configDirectory:resolved,sessionId,cwd:binding.cwd,owner});
  if(!discovered?.ok) return fail(discovered?.reasonCode||'peer_unverified',discovered?.reason||'Drey 열린 세션을 확인하지 못했어.');
  if(discovered.sessionId!==sessionId||normalize(discovered.cwd)!==normalize(binding.cwd)||!Number.isInteger(discovered.pid)||!/^\d{17,20}$/.test(String(discovered.procStartFt||''))||typeof discovered.pipe!=='string'||!discovered.pipe.startsWith('\\\\.\\pipe\\')||typeof discovered.pidDomain!=='string') return fail('peer_unverified','Drey peer 신원 정보가 완전하지 않아.');
  const transcriptPath=await transcriptFor(sessionId,discovered); if(!transcriptPath) return fail('peer_transcript_missing','원래 Claude 대화 기록을 고유하게 찾지 못했어.');
  let info;
  try { info=await fileStat(transcriptPath); } catch { return fail('peer_transcript_missing','원래 Claude 대화 기록을 열 수 없어.'); }
  if(!info.isFile?.()) return fail('peer_transcript_missing','원래 Claude 대화 기록을 열 수 없어.');
  const offset=Number(info.size);
  return {ok:true,plan:{version:1,transport:'drey-peer',configDirectory:resolved,sessionId,senderName,pid:discovered.pid,procStartFt:String(discovered.procStartFt),pidDomain:discovered.pidDomain,pipe:discovered.pipe,cwd:binding.cwd,transcript:{path:transcriptPath,offset,...sourceIdentity(info)}}};
 }
 async function send(plan,prompt,operationId){
  if(!validPlan(plan)||!uuid.test(operationId||'')||typeof prompt!=='string') return {state:'not_written',reason:'Drey peer 전송 계획이 유효하지 않아.'};
  const result=await invoke({action:'send',configDirectory:resolved,sessionId:plan.sessionId,cwd:plan.cwd,pid:plan.pid,procStartFt:plan.procStartFt,pidDomain:plan.pidDomain,pipe:plan.pipe,operationId,messageId:'cc-msg-'+randomBytes(16).toString('hex'),message:wire(prompt,operationId,plan.senderName===senderName?senderName:previousSenderName)});
  if(result?.state==='written') return {state:'written'};
  if(result?.state==='not_written') return {state:'not_written',reason:result.reason||'Drey peer 입력 전송 전에 거절됐어.'};
  return {state:'unknown',reason:result?.reason||'Drey peer 입력 전송 여부를 확인하지 못했어.'};
 }
 async function observe(plan,prompt,operationId){
  if(!validPlan(plan)||!uuid.test(operationId||'')||typeof prompt!=='string'){
   return {stage:'conflict',reason:'Drey peer 관찰 계획이 유효하지 않아.'};
  }
  let file;
  try{
   file=await open(plan.transcript.path,'r');
   const info=await file.stat();
   if(!info.isFile()||!sameFile(plan.transcript,info)){
    return {stage:'conflict',reason:'원래 대화 기록이 교체되었거나 잘렸어.'};
   }
   const wanted=frame(prompt,operationId);
   const expectedSender=plan.senderName===senderName?senderName:previousSenderName;
   // A later user prompt can fork while an earlier tool is still returning on its own branch.
   const chain=new Set(),otherTurn=new Set(),openTips=new Set();
   let input=null,inputPromptId=null,reply=null,superseded=null;
   for await(const line of completeLines(file,plan.transcript.offset,info.size,maxLineBytes)){
    if(line===null){
     if(input&&!reply)return {stage:'conflict',reason:'요청 이후 기록이 한 줄 크기 한도를 초과했어.'};
     continue;
    }
    let row;
    try{row=JSON.parse(line);}catch{continue;}
    if((row.sessionId||row.session_id)!==plan.sessionId||row.isSidechain)continue;
    const id=rowId(row);
    if(row.type==='user'&&row.origin?.kind==='peer'&&row.origin.name===expectedSender&&
        row.origin.fromMode==='prompting'&&row.origin.body===wanted){
     if(input)return {stage:'conflict',reason:'같은 작업 표식의 peer 입력이 둘 이상이야.'};
     if(!id)return {stage:'conflict',reason:'peer 입력 식별자가 없어.'};
     input=id;
     inputPromptId=nonemptyString(row.promptId)?row.promptId:null;
     chain.add(id);
     openTips.add(id);
     continue;
    }
    if(!input||reply)continue;
    const parent=parentId(row);
    if(otherTurn.has(parent)){
     if(id)otherTurn.add(id);
     continue;
    }
    if(row.type==='user'&&(!toolContinuation(row)||!chain.has(parentId(row)))&&
        !imageTurnCompanion(row,inputPromptId,chain)){
     if(isNewUserPrompt(row,inputPromptId,chain)){
      superseded={stage:'superseded',inputId:input,nextInputId:id};
      otherTurn.add(id);
      openTips.delete(parent);
      continue;
     }
     return {stage:'conflict',reason:'후속 입력이 어느 턴에 속하는지 대화 기록에서 확인할 수 없어.'};
    }
    if(!id||!chain.has(parent))continue;
    chain.add(id);
    openTips.delete(parent);
    openTips.add(id);
    if(row.type==='assistant'&&row.message?.stop_reason==='end_turn'&&
        row.isApiErrorMessage!==true&&(row.model||row.message?.model)!=='<synthetic>'){
     const body=text(row.message.content).trim();
     if(body)reply={body,turnId:operationId,itemIds:[id]};
    }
   }
   if(reply)return {stage:'reply',reply};
   if(superseded&&!openTips.size)return superseded;
   return {stage:input?'turn_started':'waiting'};
  }catch{
   return {stage:'conflict',reason:'원래 대화 기록을 다시 읽지 못했어.'};
  }finally{await file?.close();}
 }
 function validPlan(plan){
  return plan?.version===1&&plan.transport==='drey-peer'&&uuid.test(plan.sessionId||'')&&
   typeof plan.transcript?.path==='string'&&isAbsolute(plan.transcript.path)&&
   Number.isSafeInteger(plan.transcript.offset)&&plan.transcript.offset>=0;
 }
 return {prepare,send,observe,framePrompt:frame,wirePrompt:wire};
}
