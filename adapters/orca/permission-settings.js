// Orca permissions belong to the native chat. A send-options payload cannot change them.
export function orcaPermissionState(verified, page, options, capabilities) {
  const mode=options.current?.permissionMode ?? page.permissionMode ?? null;
  const activeMode=page.runtimePermission?.fence===page.fence ? page.runtimePermission.mode : page.launchPermissionMode;
  const restricted=[mode,activeMode,options.current?.interactionMode].some(value=>['plan','read-only'].includes(value));
  const supported=capabilities.includes('agent-session.permission-modes.v1');
  const choices=supported&&!restricted ? ['ask','auto'] : [];
  if(choices.length&&capabilities.includes('agent-session.permission-own.v1'))choices.push('own');
  const revision=JSON.stringify([verified.handle,verified.incarnation,mode,activeMode??null,options.current?.interactionMode??null]);
  return {mode,activeMode:activeMode??null,choices,settable:choices.length>0,revision};
}

export function createOrcaPermissionSettings({verify,preflight,rpc,history,loadMutation,metadataCallOptions}) {
  const changing=new Set();
  async function read(binding) {
    const checked=await verify({...binding,incarnation:null},null,null,{rpcOptions:metadataCallOptions});
    if(!checked.verified||checked.handle!==binding.handle||checked.capabilities.nativeChat.runtimeId!==binding.capabilities.nativeChat.runtimeId)
      throw Error('원래 Orca 채팅 연결이 바뀌었어요. 참여자 정보를 다시 열어 주세요.');
    const [options,detail,status]=await Promise.all([
      rpc('agentSession.options',{sessionId:checked.handle},metadataCallOptions),
      history(checked.handle,null,1,metadataCallOptions),rpc('status.get',undefined,metadataCallOptions)
    ]);
    const page=detail?.page;
    if(detail?.providerSession?.id!==checked.nativeId||page?.sessionId!==checked.handle||page.fence!==checked.capabilities.nativeChat.fence||
       !Array.isArray(status.capabilities)||status.runtimeId!==checked.capabilities.nativeChat.runtimeId)
      throw Error('Orca가 다른 채팅 또는 실행 상태를 보고했어요. 다시 확인해 주세요.');
    return {state:orcaPermissionState(checked,page,options,status.capabilities),checked};
  }
  return {
    read:async binding=>(await read(binding)).state,
    async set(binding,{mode,revision},assertCurrent) {
      if(!['ask','auto','own'].includes(mode)||typeof revision!=='string'||revision.length>2048)throw Error('지원하는 Orca 권한 모드를 다시 선택해 주세요.');
      if(changing.has(binding.handle))throw Error('이 Orca 채팅의 권한을 변경하는 중이에요.');
      changing.add(binding.handle);
      try{
        const {state,checked}=await read(binding);
        if(!state.settable||!state.choices.includes(mode))throw Error('원본 Orca 채팅에서 이 권한 변경을 지원하지 않아요.');
        if(state.mode===mode)return state;
        if(state.revision!==revision)throw Error('원본 Orca 설정이 바뀌었어요. 현재 값을 다시 확인해 주세요.');
        const ready=await preflight(checked,checked);
        if(!ready.ok||ready.page.fence!==checked.capabilities.nativeChat.fence)throw Error('원본 Orca 채팅이 대기 중일 때 권한을 바꿀 수 있어요.');
        const build=await loadMutation();
        const payload=build(checked.handle,ready.page.fence,mode);
        assertCurrent();
        const result=await rpc('agentSession.setOption',payload);
        if(result?.ok!==true||result.value?.options?.permissionMode!==mode)
          throw Error(result?.refusal?.message||'Orca가 권한 변경을 확인하지 않았어요. 원본 값을 다시 확인해 주세요.');
        const observed=(await read(binding)).state;
        if(observed.mode!==mode)throw Error('요청은 접수됐지만 변경된 Orca 설정을 다시 확인해야 해요.');
        return observed;
      } finally {changing.delete(binding.handle);}
    }
  };
}
