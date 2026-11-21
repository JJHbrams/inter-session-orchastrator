import {randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import {createCodexAppServerRpc} from './app-server-rpc.js';
import {defaultCodexHome, codexCwdKey, verifyCodexThread} from './thread-identity.js';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isCodexCreate = id => typeof id==='string' && id.startsWith('codex-direct:') && uuid.test(id.slice(13));

export function createCodexSessionLauncher({codexHome=defaultCodexHome(), connect=createCodexAppServerRpc, verify=verifyCodexThread}={}) {
  async function observe({provider,cwd,handle,operationId}) {
    if (provider!=='codex' || !isCodexCreate(operationId) || !uuid.test(handle||'')) return null;
    const binding=await verify({provider,cwd,nativeId:handle,host:'codex/local'},{codexHome});
    return binding?.verified ? {...binding,ownership:'owned'} : null;
  }
  async function reconcile(input) {
    const binding=await observe(input);
    return binding ? {status:'ready',nativeId:binding.nativeId,handle:binding.handle,binding} :
      {status:'pending',handle:input.handle,error:'새 Codex 대화의 저장 결과를 확인하고 있어.'};
  }
  async function launch(input) {
    if(input.provider!=='codex'||!isCodexCreate(input.operationId)) throw Error('invalid Codex creation request');
    const rpc=connect({codexHome,cwd:input.cwd});
    try {
      const params={cwd:input.cwd,ephemeral:false};
      if(input.model)params.model=input.model;
      if(input.effort)params.config={model_reasoning_effort:input.effort};
      const {thread}=await rpc.request('thread/start',params);
      if(!uuid.test(thread?.id||'')||codexCwdKey(thread.cwd)!==codexCwdKey(input.cwd))throw Error('새 Codex 대화 ID 또는 작업 폴더가 요청과 달라.');
      input.onCreated(thread.id);
      // Naming a durable, empty thread saves it in the native catalog before its first model turn.
      await rpc.request('thread/name/set',{threadId:thread.id,name:`Session Rooms · ${basename(input.cwd)||input.cwd}`});
      return await reconcile({...input,handle:thread.id});
    } finally { await rpc.close(); }
  }
  return {createOperationId:()=> 'codex-direct:'+randomUUID(),launch,observe,reconcile};
}
