function activeOrcaBinding(store,roomId,sessionId) {
  const target=store.db.prepare(`SELECT s.provider,s.native_id AS nativeId,s.host,s.profile,s.cwd,b.handle,b.incarnation,b.capabilities
    FROM memberships m JOIN rooms r ON r.id=m.room_id JOIN sessions s ON s.id=m.session_id
    JOIN bindings b ON b.session_id=s.id AND b.active=1
    WHERE r.id=? AND s.id=? AND r.archived_at IS NULL AND r.paused_at IS NULL
      AND m.left_at IS NULL AND m.read_only=0 AND b.mode='live_attach' AND b.verified_at IS NOT NULL
      AND json_extract(b.capabilities,'$.transport')='orca-native-chat'`).get(roomId,sessionId);
  if(!target)throw Error('토론장에 참여 중인 쓰기 가능한 Orca Chat을 선택해 주세요.');
  return {...target,capabilities:JSON.parse(target.capabilities)};
}

export async function orcaPermissionApi(req,res,url,{store,adapter,approvalHost,mutation,body,json,updates}) {
  const match=/^\/api\/rooms\/([^/]+)\/sessions\/([^/]+)\/orca-permission$/.exec(url.pathname);
  if(!match)return false;
  if(!['GET','POST'].includes(req.method)){json(res,405,{error:'지원하지 않는 요청이에요.'});return true;}
  if(!approvalHost(req)||(req.method==='POST'&&!mutation(req))){json(res,403,{error:'원본 Orca 권한은 데스크톱 설정 창에서 확인해 주세요.'});return true;}
  const [,roomId,sessionId]=match;
  const target=activeOrcaBinding(store,roomId,sessionId);
  if(!adapter?.permissionSettings)throw Error('이 연결에서 Orca 권한 설정을 지원하지 않아요.');
  if(req.method==='GET'){json(res,200,await adapter.permissionSettings.read(target));return true;}
  const assertCurrent=()=>{
    const current=activeOrcaBinding(store,roomId,sessionId);
    if(current.handle!==target.handle||current.incarnation!==target.incarnation||current.nativeId!==target.nativeId||updates?.fence)
      throw Error('세션 연결이 바뀌었어요. 현재 상태를 다시 확인해 주세요.');
    if(store.db.prepare('SELECT unresolved_delivery_id FROM writers WHERE session_id=?').get(sessionId)?.unresolved_delivery_id||
       store.db.prepare('SELECT 1 FROM session_controls WHERE session_id=?').get(sessionId))
      throw Error('진행 중인 요청이 끝나면 원본 Orca 권한을 변경할 수 있어요.');
  };
  assertCurrent();
  const result=await adapter.permissionSettings.set(target,await body(req),assertCurrent);
  json(res,200,result);
  return true;
}
