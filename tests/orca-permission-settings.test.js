import assert from 'node:assert/strict';
import test from 'node:test';
import {createOrcaNativeChatAdapter} from '../adapters/orca/native-chat.js';
import {orcaPermissionApi} from '../services/coordinator/orca-permissions.js';
const cwd='C:/workspace/project',nativeId='provider-chat',handle='orca-chat';
function fixture(extra={}) {
  let mode='ask';
  const writes=[];
  const capabilities=['agent-session.structured.v1','agent-session.accepted-send.v1','agent-session.pending-send-result.v1','agent-session.queued-messages.v2','agent-session.permission-modes.v1','agent-session.permission-own.v1'];
  const page={sessionId:handle,fence:17,working:false,queuedMessages:[],actionablePromptIds:[],submissions:[],...extra.page};
  const call=async(method,params)=>{
    if(method==='status.get')return {runtimeId:'runtime',capabilities:extra.capabilities||capabilities};
    if(method==='session.tabs.listAll')return {snapshots:[{worktree:'ws::'+cwd,tabs:[{agent:'claude',type:'agent-session',sessionId:handle}]}]};
    if(method==='agentSession.history')return {ok:true,providerSession:{id:nativeId},page};
    if(method==='agentSession.options')return {current:{permissionMode:mode,interactionMode:extra.interactionMode||'default'}};
    if(method==='agentSession.setOption'){
      writes.push(params);
      if(extra.refuse)return {ok:false,refusal:{message:'host refused'}};
      mode=params.value;
      return {ok:true,value:{options:{permissionMode:mode}}};
    }
    throw Error('Unexpected method '+method);
  };
  const adapter=createOrcaNativeChatAdapter({call,optionMutation:(sessionId,fence,value)=>({envelope:{sessionId,expectedRuntimeFence:fence},key:'permissionMode',value})});
  return {adapter,writes,open:()=>adapter.verify('claude',nativeId,cwd)};
}
test('Orca changes one original chat using the observed fence and confirms the saved native mode',async()=>{
  const f=fixture(),binding=await f.open(),settings=f.adapter.permissionSettings;
  const current=await settings.read(binding);
  assert.deepEqual(current.choices,['ask','auto','own']);
  let checks=0;
  const result=await settings.set(binding,{mode:'auto',revision:current.revision},()=>{checks++;});
  assert.equal(checks,1);assert.equal(result.mode,'auto');assert.notEqual(result.revision,current.revision);
  assert.deepEqual(f.writes,[{envelope:{sessionId:handle,expectedRuntimeFence:17},key:'permissionMode',value:'auto'}]);
  await settings.set(binding,{mode:'auto',revision:current.revision},()=>{});
  await assert.rejects(settings.set(binding,{mode:'ask',revision:current.revision},()=>{}));
  assert.equal(f.writes.length,1);
});
test('busy, plan, older Orca hosts, revoked room membership and unsafe modes cannot change native options',async()=>{
  for(const extra of [{page:{working:true}},{interactionMode:'plan'},{capabilities:['agent-session.structured.v1','agent-session.accepted-send.v1','agent-session.pending-send-result.v1','agent-session.queued-messages.v2']},{}]){
    const f=fixture(extra),b=await f.open(),s=f.adapter.permissionSettings,current=await s.read(b);
    await assert.rejects(s.set(b,{mode:'auto',revision:current.revision},()=>{throw Error('membership revoked');}));
    await assert.rejects(s.set(b,{mode:'full-access',revision:current.revision},()=>{}));
    assert.equal(f.writes.length,0);
  }
});
test('an Orca native refusal is shown and is not retried',async()=>{
  const f=fixture({refuse:true}),b=await f.open(),s=f.adapter.permissionSettings,current=await s.read(b);
  await assert.rejects(s.set(b,{mode:'auto',revision:current.revision},()=>{}));assert.equal(f.writes.length,1);
});
test('only the desktop operator can access the original Orca permission control',async()=>{
  const url={pathname:'/api/rooms/room/sessions/chat/orca-permission'};
  for(const method of ['GET','POST']){
    let code;assert.equal(await orcaPermissionApi({method},{},url,{approvalHost:()=>false,json:(_r,n)=>{code=n;}}),true);
    assert.equal(code,403);
  }
});
