const labels={
 auto:'자동 검토',ask:'필요할 때 묻기',own:'원본 채팅에서 직접 결정',
 'full-access':'전체 접근','accept-edits':'편집 승인','read-only':'읽기 전용',plan:'계획 전용'
};

export const orcaPermissionLabel=mode=>labels[mode]||mode||'보고되지 않음';

export function showOrcaPermissionDialog({document,policy,save,onChange=()=>{}}){
 const el=(tag,value,cls)=>{const node=document.createElement(tag);if(value)node.textContent=value;if(cls)node.className=cls;return node};
 const dialog=el('dialog',null,'orca-permission-dialog'),form=el('form');form.method='dialog';dialog.append(form);document.body.append(dialog);
 const modes=(Array.isArray(policy.choices)?policy.choices:[]).filter(mode=>typeof mode==='string'),selected=policy.mode||null,active=policy.activeMode||null,settable=policy.settable===true,error=el('p',null,'form-error');error.setAttribute('role','alert');
 form.append(el('h2','원본 Orca 채팅 권한'),el('p',`현재 선택: ${orcaPermissionLabel(selected)}`,'setting-help'),el('p',active===null?'현재 적용: 보고되지 않음':active!==selected?`현재 적용: ${orcaPermissionLabel(active)} · 다음 Orca turn에서 선택한 모드가 적용될 수 있어요.`:`현재 적용: ${orcaPermissionLabel(active)}`,'setting-help'),el('p',settable?'변경 가능: 예 · 원본 Orca 채팅에 지속 저장돼요.':'변경 가능: 아니오 · 원본 Orca 채팅의 읽기 전용 설정이에요.','setting-help'));
 const menu=el('menu'),cancel=el('button','취소'),submit=el('button','원본 채팅 권한 저장','accent');cancel.type='button';submit.type='submit';
 if(settable&&modes.length){
  const select=el('select');select.name='orcaPermissionMode';for(const mode of modes){const option=el('option',orcaPermissionLabel(mode));option.value=mode;option.selected=mode===selected;select.append(option)}
  const label=el('label','원본 Orca 채팅 권한');label.append(select,el('small','원본 Orca 채팅이 제공한 모드만 선택할 수 있어요. 저장하면 그 원본 세션에 지속되고, 이 토론장의 각 전달에는 별도로 적용하지 않아요.'));form.append(label,error);form.onsubmit=async event=>{event.preventDefault();submit.disabled=true;try{await save({mode:select.value,revision:policy.revision});dialog.close();await onChange();}catch(cause){error.textContent=cause.message||'원본 Orca 채팅 권한을 저장하지 못했어요.';submit.disabled=false;}};menu.append(cancel,submit);
 }else{form.append(el('p',modes.length?'원본 Orca 채팅이 현재 변경을 허용하지 않아요.':'원본 Orca 채팅이 선택 가능한 권한 모드를 제공하지 않았어요.','setting-help'),error);submit.textContent='닫기';submit.type='button';submit.onclick=()=>dialog.close();menu.append(submit);}
 cancel.onclick=()=>dialog.close();form.append(menu);dialog.addEventListener('close',()=>dialog.remove());dialog.showModal();return dialog;
}
