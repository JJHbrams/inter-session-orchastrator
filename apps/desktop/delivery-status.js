const labels={queued:'요청 대기',claimed:'전달 예약',submitting:'요청 제공 중',accepted:'호스트 접수 · 실행 확인 중',running:'응답 생성 중',completed:'응답 회수 완료',unknown:'확인 필요',blocked:'차단',failed:'실패',cancelled:'취소'};
const stateReasons={accepted:'호스트가 요청을 접수했어요. 모델 실행이나 응답 회수는 아직 확인되지 않았어요.',running:'모델 실행을 확인했고 응답을 기다리고 있어요.',completed:'응답을 회수해 토론장에 기록했어요.'};

const reasons={
  draft_exists:'Orca가 입력란의 문구를 감지해 전달을 보류했어요. 현재 연동은 실제 초안과 추천 문구를 구분하지 못해요.',
  busy_idle_unverified:'세션이 대기 상태인지 확인되지 않아 전달하지 않았어요. 작업이 끝난 뒤 다시 확인해요.',
  identity_changed:'확인했던 세션 연결이 바뀌어 전달하지 않았어요. 원래 세션 연결을 다시 확인해요.',
  screen_unavailable:'세션 화면을 확인할 수 없어 전달하지 않았어요. 원래 세션 연결을 다시 확인해요.',
  composer_unverified:'입력창이 비어 있는지 확인할 수 없어 전달하지 않았어요. 원래 세션에서 입력창을 확인한 뒤 다시 시도해요.',
  native_receipt_incomplete:'기존 요청의 전송 식별 정보가 불완전해 결과를 확인할 수 없어요. 원래 세션 이력을 확인한 뒤 별도로 판단해줘.',
  native_owner_unverified:'Claude 세션의 실행 소유권을 확인하지 못해, 기존 작업을 보호하려고 전송 전에 보류했어요.',
  external_owner:'원래 Claude 세션을 다른 작업이 사용 중이야. 그 작업이 끝날 때까지 새 요청을 보내지 않고 기다려.',
  owner_unverified:'원래 Claude 세션의 실행 소유권을 확인하지 못해 요청을 보류했어.',
  lease_held:'같은 Claude 대화에 이미 요청이 진행 중이야. 중복 실행하지 않고 결과를 기다려.'
};

export function deliveryReason(value){
 if(!value)return null;
 if(reasons[value])return reasons[value];
 if(value==='입력창에 작성 중인 초안이 있어 전달하지 않았어요. 원래 세션에서 초안을 전송하거나 지운 뒤 다시 확인해요.')return reasons.draft_exists;
 if(Object.values(reasons).includes(value))return value;
 if(value==='composer is not exactly empty and idle')return reasons.composer_unverified;
 if(value==='terminal identity changed'||value==='unverified native terminal identity')return reasons.identity_changed;
 if(value==='busy terminal'||value==='idle-unverified')return reasons.busy_idle_unverified;
 return `전달 조건을 다시 확인해야 해요. ${value}`;
}

export function deliveryPresentation(delivery){
 const blocked=delivery?.state==='queued'&&!!delivery?.blocked_reason;
 const state=blocked?'blocked':delivery?.state;
 const terminalFailure=state==='failed'&&delivery.outcome==='failed';
 const reason=terminalFailure||blocked&&delivery.preflight_code ? delivery.blocked_reason : deliveryReason(delivery?.blocked_reason);
 return {state,label:blocked?'전송 전 대기':(labels[state]||state||'확인 필요'),reason:reason||stateReasons[state]||null,blocked,pending:!blocked&&['queued','claimed','submitting','accepted','running'].includes(state)};
}
