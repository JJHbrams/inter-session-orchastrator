import {randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import {createCodexAppServerRpc} from './app-server-rpc.js';
import {defaultCodexHome, codexCwdKey, verifyCodexThread} from './thread-identity.js';
import {findCodexTurn} from './thread-history.js';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isCodexCreate = id => typeof id==='string' && id.startsWith('codex-direct:') && uuid.test(id.slice(13));
const initialClientMessageId = operationId => operationId.slice('codex-direct:'.length);
const hasInitialPrompt = value => typeof value==='string' && value.trim().length>0;
const reviewers = new Set(['user','auto_review','guardian_subagent']);
const ownsElsewhere = error => error?.code===-32600 && /already has an active writer/i.test(error.message);

export function createCodexSessionLauncher({codexHome=defaultCodexHome(), connect=createCodexAppServerRpc, verify=verifyCodexThread,
  findTurn=findCodexTurn, startupTimeoutMs=120000, clock=Date.now, sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}) {
  const running=new Map();
  async function restorePendingReviewer(input,binding) {
    const pending=input.pendingReviewerRestore;
    if(!pending)return true;
    if(pending.threadId!==binding.nativeId||!reviewers.has(pending.reviewerRestore))throw Error('Codex 승인 검토 복구 대상이 원래 대화와 달라.');
    const rpc=connect({codexHome,cwd:binding.cwd});
    try {
      const read=await rpc.request('thread/read',{threadId:binding.nativeId,includeTurns:false});
      if(read.thread?.id!==binding.nativeId||codexCwdKey(read.thread.cwd)!==codexCwdKey(binding.cwd))throw Error('Codex 복구 대화 ID 또는 작업 폴더가 달라.');
      let resumed;try{resumed=await rpc.request('thread/resume',{threadId:binding.nativeId,excludeTurns:true});}catch(error){if(ownsElsewhere(error))return false;throw error;}
      if(resumed.thread?.id!==binding.nativeId||codexCwdKey(resumed.cwd)!==codexCwdKey(binding.cwd))throw Error('Codex 복구 대화 ID 또는 작업 폴더가 달라.');
      // Restore only our outstanding auto override. A different current native
      // reviewer may be a real user change and must not be overwritten.
      if(resumed.approvalsReviewer==='auto_review'&&pending.reviewerRestore!=='auto_review')await rpc.request('thread/settings/update',{threadId:binding.nativeId,approvalsReviewer:pending.reviewerRestore});
      else if(resumed.approvalsReviewer!==pending.reviewerRestore)return false;
      await input.onReviewerRestored?.({threadId:binding.nativeId});
      return true;
    } finally { await rpc.close(); }
  }
  async function readBinding({provider,cwd,handle,operationId}) {
    if (provider!=='codex' || !isCodexCreate(operationId) || !uuid.test(handle||'')) return null;
    const binding=await verify({provider,cwd,nativeId:handle,host:'codex/local'},{codexHome});
    return binding?.verified ? {...binding,ownership:'owned'} : null;
  }
  async function reconcile(input) {
    const binding=await readBinding(input);
    if(!binding)return {status:'pending',handle:input.handle,error:'새 Codex 대화의 저장 결과를 확인하고 있어.'};
    if(input.pendingReviewerRestore){
      try { if(!await restorePendingReviewer(input,binding))return {status:'pending',nativeId:binding.nativeId,handle:binding.handle,error:'Codex 원래 승인 검토 설정 복구를 기다리고 있어.'}; }
      catch(error){return {status:'pending',nativeId:binding.nativeId,handle:binding.handle,error:error.message};}
    }
    if(hasInitialPrompt(input.initialPrompt)){
      const initial=await findTurn({threadId:binding.nativeId,clientUserMessageId:initialClientMessageId(input.operationId),
        prompt:input.initialPrompt,firstOnly:true},{codexHome});
      if(initial?.status==='failed')return {status:'failed',nativeId:binding.nativeId,handle:binding.handle,
        error:'Codex 첫 사용자 요청이 중단되었거나 실패했어.'};
      if(initial?.status!=='completed')return {status:'pending',nativeId:binding.nativeId,handle:binding.handle,
        error:'Codex 첫 사용자 요청의 응답을 확인하고 있어.'};
    }
    return {status:'ready',nativeId:binding.nativeId,handle:binding.handle,binding};
  }
  async function observe(input) {
    const result=await reconcile(input);
    return result.status==='ready' ? result.binding : null;
  }
  async function launch(input) {
    if(input.provider!=='codex'||!isCodexCreate(input.operationId)) throw Error('invalid Codex creation request');
    if(running.has(input.operationId))return running.get(input.operationId);
    const task=(async()=>{
      // The initial turn has no room approval UI yet. Never manufacture an approval: explicit
      // native approval requests are denied, and all other server requests fail closed.
      const rpc=connect({codexHome,cwd:input.cwd,onRequest:async method=>{
        if(method==='item/commandExecution/requestApproval'||method==='item/fileChange/requestApproval')return {decision:'decline'};
        throw Error('Unsupported Codex request.');
      }});
      try {
        const params={cwd:input.cwd,ephemeral:false};
        if(input.model)params.model=input.model;
        if(input.effort)params.config={model_reasoning_effort:input.effort};
        const startedThread=await rpc.request('thread/start',params),thread=startedThread.thread;
        if(!uuid.test(thread?.id||'')||codexCwdKey(thread.cwd)!==codexCwdKey(input.cwd))throw Error('새 Codex 대화 ID 또는 작업 폴더가 요청과 달라.');
        input.onCreated?.(thread.id);
        // Naming makes an intentionally blank thread discoverable without inventing a model turn.
        await rpc.request('thread/name/set',{threadId:thread.id,name:`Session Rooms · ${basename(input.cwd)||input.cwd}`});
        if(hasInitialPrompt(input.initialPrompt)){
          const firstTurn={threadId:thread.id,clientUserMessageId:initialClientMessageId(input.operationId),input:[{type:'text',text:input.initialPrompt}]};
          const reviewer=input.toolApproval==='auto'&&reviewers.has(startedThread.approvalsReviewer)?startedThread.approvalsReviewer:null;
          if(reviewer&&typeof input.onReviewerPrepared==='function'){
            // SessionCreationService durably records this callback before the
            // temporary thread setting is changed.  A later reconcile can then
            // restore the original reviewer after a crash.
            await input.onReviewerPrepared?.({threadId:thread.id,reviewerRestore:reviewer});
            await rpc.request('thread/settings/update',{threadId:thread.id,approvalsReviewer:'auto_review'});
          }
          const autoPrepared=Boolean(reviewer&&typeof input.onReviewerPrepared==='function');
          let started;
          try { started=await rpc.request('turn/start',firstTurn); }
          finally {
            if(autoPrepared){
              await rpc.request('thread/settings/update',{threadId:thread.id,approvalsReviewer:reviewer});
              await input.onReviewerRestored?.({threadId:thread.id});
            }
          }
          if(!started?.turn?.id)throw Error('Codex 첫 사용자 요청의 시작을 확인하지 못했어.');
          // A start receipt alone is not readiness. The local native history must contain this
          // exact user input and a completed reply before the Room exposes the participant.
          const deadline=clock()+startupTimeoutMs;
          for(;;){
            const observed=await findTurn({threadId:thread.id,clientUserMessageId:firstTurn.clientUserMessageId,prompt:input.initialPrompt,firstOnly:true},{codexHome});
            if(observed?.status==='completed')break;
            if(observed?.status==='failed')return {status:'failed',handle:thread.id,error:'Codex 첫 사용자 요청이 중단되었거나 실패했어.'};
            if(clock()>=deadline)throw Error('Codex 첫 사용자 요청의 응답을 아직 확인하지 못했어.');
            await sleep(Math.min(500,Math.max(0,deadline-clock())));
          }
        }
        return await reconcile({...input,handle:thread.id});
      } finally { await rpc.close(); }
    })();
    running.set(input.operationId,task);
    try{return await task}finally{running.delete(input.operationId);}
  }
  return {createOperationId:()=> 'codex-direct:'+randomUUID(),launch,observe,reconcile};
}
