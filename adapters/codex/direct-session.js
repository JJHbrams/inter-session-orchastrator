import {createHash, randomUUID} from 'node:crypto';
import {codexCwdKey, defaultCodexHome, verifyCodexThread} from './thread-identity.js';
import {findCodexTurn} from './thread-history.js';
import {createCodexAppServerRpc} from './app-server-rpc.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const nativeId = row => row?.nativeId ?? row?.native_id;
const same = (binding,session) => binding?.provider==='codex' && session?.provider==='codex' &&
  !!nativeId(binding) && nativeId(binding)===nativeId(session) && !!codexCwdKey(binding.cwd) &&
  codexCwdKey(binding.cwd)===codexCwdKey(session.cwd);
const refusal = (reasonCode,reason,extra={}) => ({ok:false,reasonCode,reason,...extra});
const ownsElsewhere = error => error?.code===-32600 && /already has an active writer/i.test(error.message);
const methods = new Set(['item/commandExecution/requestApproval','item/fileChange/requestApproval']);
const reviewers = new Set(['user','auto_review','guardian_subagent']);
const pendingReason='원래 Codex 대화의 대기열에 접수됐어. 해당 대화가 요청을 처리하면 답변을 가져올게.';

export function createCodexSessionAdapter({codexHome=defaultCodexHome(),verifyThread=verifyCodexThread,
  findTurn=findCodexTurn,connect=createCodexAppServerRpc,requestPermission=null,clock=Date.now}={}) {
  const jobs=new Map();
  const verify=input=>verifyThread(input,{codexHome});
  async function preflight(binding,session) {
    if(!same(binding,session)||binding.handle!==nativeId(binding))return refusal('identity_changed','원래 Codex 대화 ID와 작업 폴더를 확인해 줘.');
    const found=await verify({...binding,nativeId:nativeId(binding)});
    return found?.verified&&found.incarnation===binding.incarnation&&found.handle===binding.handle?
      {ok:true,nativeAccess:found.capabilities?.nativeAccess,incarnation:found.incarnation}:refusal('identity_changed',found?.reason||'원래 Codex 대화를 다시 확인하지 못했어.');
  }
  function newJob(receipt,prompt,toolApproval='inherit') {
    const job={receipt,prompt,toolApproval,turnId:null,commands:new Map(),controller:new AbortController(),nextCheck:0,owner:false};
    const onNotification=(method,p)=>{
      if(p?.threadId!==receipt.nativeId)return;
      const item=p.item;
      if((method==='item/started'||method==='item/completed')&&item?.type==='userMessage'){
        if(item.clientId===receipt.operationId && item.content?.length===1 && item.content[0].text===prompt)job.turnId=p.turnId;
        else if(job.turnId===p.turnId){job.turnId=null;job.controller.abort();}
      }
      if(method==='item/started' && p.turnId===job.turnId && item?.id && ['commandExecution','fileChange'].includes(item.type)){
        job.commands.set(item.id,item);
      }
      if(method==='turn/completed' && p.turn?.id===job.turnId)job.controller.abort();
    };
    const onRequest=async(method,p,id)=>{
      if(!methods.has(method))throw Error('Unsupported Codex request.');
      const deny={decision:'decline'};
      if(!requestPermission||!job.turnId||p?.turnId!==job.turnId||p.threadId!==receipt.nativeId||job.controller.signal.aborted)return deny;
      const command=method==='item/commandExecution/requestApproval';
      const item=job.commands.get(p.itemId);
      if(command && (typeof p.command!=='string'||!p.command.trim()||p.additionalPermissions||p.networkApprovalContext))return deny;
      if(!command && (p.grantRoot||item?.type!=='fileChange'||!Array.isArray(item.changes)||!item.changes.length))return deny;
      if(Array.isArray(p.availableDecisions)&&!p.availableDecisions.includes('accept'))return deny;
      const input=command?{command:p.command,cwd:p.cwd??receipt.cwd,reason:p.reason??null}:{changes:item.changes};
      const nativeSessionOption=Array.isArray(p.availableDecisions)&&p.availableDecisions.includes('acceptForSession');
      const allowed=await requestPermission({sessionId:receipt.nativeId,operationId:receipt.operationId,
        requestId:receipt.requestId,controlId:String(id),toolName:command?'Codex 명령':'Codex 파일 변경',input,signal:job.controller.signal,
        ...(receipt.nativeAccess?{nativeAccess:receipt.nativeAccess}:{}),nativeSessionOption});
      if(job.controller.signal.aborted)return deny;
      if(nativeSessionOption && allowed?.approved===true && allowed.scope==='native-session')return {decision:'acceptForSession'};
      return {decision:allowed===true?'accept':'decline'};
    };
    job.rpc=connect({codexHome,cwd:receipt.cwd,onNotification,onRequest});
    return job;
  }
  async function dispose(job) {
    if(jobs.get(job.receipt.operationId)===job)jobs.delete(job.receipt.operationId);
    job.controller.abort();
    await job.rpc.close();
  }
  async function acquire(job) {
    const {nativeId:id,cwd,operationId}=job.receipt;
    const verified=await verify({provider:'codex',host:'codex/local',profile:'default',nativeId:id,cwd});
    if(!verified?.verified||verified.handle!==id||codexCwdKey(verified.cwd)!==codexCwdKey(cwd)||
      (job.receipt.incarnation&&verified.incarnation!==job.receipt.incarnation))throw Error('Codex 대화 ID 또는 작업 폴더를 다시 확인하지 못했어.');
    const {nativeAccess:ignoredNativeAccess,...receiptWithoutNativeAccess}=job.receipt;
    job.receipt=verified.capabilities?.nativeAccess ? {...receiptWithoutNativeAccess,nativeAccess:verified.capabilities.nativeAccess,incarnation:verified.incarnation} : {...receiptWithoutNativeAccess,incarnation:verified.incarnation};
    // Resuming may consume native queued input. Do not start another user's queued work.
    const queued=await job.rpc.request('thread/queue/list',{threadId:id,limit:1});
    if(queued.data?.[0] && queued.data[0].clientUserMessageId!==operationId)return;
    try{
      const access=verified.capabilities?.nativeAccess;
      const params={threadId:id,excludeTurns:true};
      if(['untrusted','on-request','on-failure','never'].includes(access?.approvalPolicy))params.approvalPolicy=access.approvalPolicy;
      // Do not set a reviewer on resume.  That setting is thread-scoped and can
      // outlive this Room delivery; auto is supplied only on owned turn/start.
      if(access?.sandboxMode==='read-only')params.sandbox='read-only';
      const resumed=await job.rpc.request('thread/resume',params);
      if(resumed.thread?.id!==id||codexCwdKey(resumed.cwd)!==codexCwdKey(cwd))throw Error('Codex 대화의 작업 폴더가 달라졌어.');
      job.originalReviewer=reviewers.has(resumed.approvalsReviewer)?resumed.approvalsReviewer:null;
      job.owner=true;
    }catch(error){if(!ownsElsewhere(error))throw error;}
  }
  async function restoreReviewer(job, reviewer,{force=false}={}) {
    if(!reviewers.has(reviewer))return true;
    if(!job.owner)await acquire(job);
    if(!job.owner)return false;
    // Do not overwrite a later explicit native choice. The only outstanding
    // setting this adapter itself can safely undo is `auto_review`.
    if(!force&&!job.reviewerOverridePending&&(job.originalReviewer!=='auto_review'||reviewer==='auto_review'))return true;
    await job.rpc.request('thread/settings/update',{threadId:job.receipt.nativeId,approvalsReviewer:reviewer});
    job.reviewerOverridePending=false;
    return true;
  }
  async function restoreReceipt(receipt,prompt,toolApproval,onReviewerRestored=null) {
    if(!reviewers.has(receipt?.reviewerRestore))return true;
    let job=jobs.get(receipt.operationId);
    if(!job){job=newJob(receipt,prompt,toolApproval);jobs.set(receipt.operationId,job);}
    const restored=await restoreReviewer(job,receipt.reviewerRestore);
    if(restored){delete receipt.reviewerRestore;await onReviewerRestored?.(receipt);}
    return restored;
  }
  async function observe(binding,session,prompt,requestId,receipt,toolApproval='inherit',onReviewerRestored=null) {
    if(!same(binding,session)||receipt?.transport!=='codex-direct'||receipt.requestId!==requestId||
      receipt.nativeId!==nativeId(binding)||receipt.cwd!==binding.cwd||receipt.payloadFingerprint!==hash(prompt)||
      !receipt.operationId||!receipt.leaseToken)return refusal('identity_changed','Codex 요청의 원래 전송 기록을 확인할 수 없어.');
    const found=await findTurn({threadId:receipt.nativeId,clientUserMessageId:receipt.operationId,prompt},{codexHome});
    let job=jobs.get(receipt.operationId);
    if(job)job.receipt=receipt;
    if(found?.status==='completed'){
      if(!await restoreReceipt(receipt,prompt,toolApproval,onReviewerRestored))return refusal('native_reviewer_restore_pending','Codex 원래 승인 검토 설정 복구를 기다리고 있어.',{receipt,stage:'unknown'});
      if(job)await dispose(job);
      return {ok:true,stage:'reply',receipt:{...receipt,nativeTurnId:found.turnId},reply:{body:found.body,turnId:receipt.operationId,itemIds:found.itemIds}};
    }
    if(found?.status==='failed'){
      if(!await restoreReceipt(receipt,prompt,toolApproval,onReviewerRestored))return refusal('native_reviewer_restore_pending','Codex 원래 승인 검토 설정 복구를 기다리고 있어.',{receipt,stage:'unknown'});
      if(job)await dispose(job);
      return refusal('codex_turn_failed','Codex 원래 대화에서 이 요청의 실행이 중단되었거나 실패했어.',{receipt,terminalTurnId:found.turnId});
    }
    if(found?.status==='started'){
      if(!await restoreReceipt(receipt,prompt,toolApproval,onReviewerRestored))return refusal('native_reviewer_restore_pending','Codex 원래 승인 검토 설정 복구를 기다리고 있어.',{receipt,stage:'unknown'});
      return {ok:true,stage:'turn_started',receipt};
    }
    // A different app may own the conversation until its window exits. Only resume the
    // existing queued item on release, never append it again (including after restart).
    if(!job){job=newJob(receipt,prompt,toolApproval);jobs.set(receipt.operationId,job);}
    if((!job.owner || !receipt.queuedSubmissionId) && clock()>=job.nextCheck){
      job.nextCheck=clock()+10_000;
      try{
        const list=await job.rpc.request('thread/queue/list',{threadId:receipt.nativeId,limit:1});
        const head=list.data?.[0];
        if(head?.id && head.clientUserMessageId===receipt.operationId && head.input?.length===1 &&
          head.input[0].type==='text' && head.input[0].text===prompt &&
          (!receipt.queuedSubmissionId || receipt.queuedSubmissionId===head.id)){
          // After a crash between admission and acknowledgement, recover the native ID from the exact input.
          receipt={...receipt,queuedSubmissionId:head.id};
          job.receipt=receipt;
          if(!job.owner){await acquire(job);receipt=job.receipt;}
        }
      }catch{await dispose(job);}
    }
    if(!receipt.queuedSubmissionId)return refusal('native_admission_unknown','Codex 접수 결과를 확인하는 중이야.',{receipt,stage:'unknown'});
    return {ok:true,stage:'input_accepted',receipt,reason:pendingReason};
  }
  async function send(binding,session,prompt,requestId,{receipt=null,onPrepared=null,onReviewerRestored=null,observeOnly=false,toolApproval='inherit'}={}) {
    if(observeOnly||receipt)return observe(binding,session,prompt,requestId,receipt,toolApproval,onReviewerRestored);
    const ready=await preflight(binding,session);
    if(!ready.ok)return ready;
    if(!requestId||typeof prompt!=='string'||!prompt.trim())return refusal('invalid_request','빈 Codex 요청이야.');
    const prepared={transport:'codex-direct',nativeId:nativeId(binding),cwd:binding.cwd,requestId,operationId:randomUUID(),payloadFingerprint:hash(prompt),leaseToken:randomUUID(),incarnation:ready.incarnation,
      ...(ready.nativeAccess?{nativeAccess:ready.nativeAccess}:{})};
    const job=newJob(prepared,prompt,toolApproval);
    let submitting=false;
    try{
      const read=await job.rpc.request('thread/read',{threadId:prepared.nativeId,includeTurns:false});
      if(read.thread?.id!==prepared.nativeId||codexCwdKey(read.thread.cwd)!==codexCwdKey(prepared.cwd))throw Error('Codex 대화 ID 또는 작업 폴더가 일치하지 않아.');
      await acquire(job);
      Object.assign(prepared,job.receipt);
      if(toolApproval==='auto'&&reviewers.has(job.originalReviewer)&&typeof onPrepared==='function')prepared.reviewerRestore=job.originalReviewer;
      await onPrepared?.(prepared);
      jobs.set(prepared.operationId,job);
      submitting=true;
      if(job.owner){
        const params={threadId:prepared.nativeId,clientUserMessageId:prepared.operationId,input:[{type:'text',text:prompt}]};
        if(prepared.reviewerRestore)params.approvalsReviewer='auto_review';
        if(prepared.reviewerRestore)job.reviewerOverridePending=true;
        const started=await job.rpc.request('turn/start',params);
        if(!started?.turn?.id)throw Error('Codex 원래 요청의 시작을 확인하지 못했어.');
        job.receipt={...prepared,nativeTurnId:started.turn.id};
        if(!await restoreReviewer(job,prepared.reviewerRestore,{force:true}))throw Error('Codex 원래 승인 검토 설정 복구를 시작하지 못했어.');
        if(job.receipt.reviewerRestore){delete job.receipt.reviewerRestore;await onReviewerRestored?.(job.receipt);}
      }else{
        const result=await job.rpc.request('thread/queue/add',{threadId:prepared.nativeId,clientUserMessageId:prepared.operationId,input:[{type:'text',text:prompt}]});
        const submission=result?.queuedSubmission;
        if(!submission?.id||submission.clientUserMessageId!==prepared.operationId)throw Error('Codex 대기열 접수 ID를 확인하지 못했어.');
        job.receipt={...prepared,queuedSubmissionId:submission.id};
      }
      return {ok:true,stage:'input_accepted',receipt:job.receipt};
    }catch(error){
      if(!submitting){await dispose(job);return {ok:false,notRecorded:true,reason:error.message};}
      // A lost acknowledgement is observational only. The provider may already have admitted the item.
      return refusal('native_admission_unknown',error.message,{receipt:prepared,stage:'unknown'});
    }
  }
  return {verify,preflight,send,close:()=>Promise.allSettled([...jobs.values()].map(dispose))};
}
