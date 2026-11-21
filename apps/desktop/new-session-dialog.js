import {attachDirectoryPicker} from './directory-picker.js';
export function showNewSessionDialog({document,room,request,onChange=()=>{},creation=null,autoPoll=true,makeRequestKey=()=>document.defaultView.crypto.randomUUID()}){
 const el=(tag,value,cls)=>{const node=document.createElement(tag);if(value)node.textContent=value;if(cls)node.className=cls;return node};
 const d=el('dialog',null,'session-create-dialog'),f=el('form');f.method='dialog';d.append(f);document.body.append(d);
 f.append(el('h2','새 Chat 세션 만들기'),el('p','선택한 작업 폴더에서 새 대화를 만들고 이 토론장에 추가해요. 생성된 세션은 토론장의 질문을 자동으로 전달받아요.','setting-help'));
 const provider=el('select'),cwd=el('input');provider.name='provider';provider.required=true;for(const [id,label] of [['claude','Claude'],['codex','Codex']]){const option=el('option',label);option.value=id;provider.append(option)}
 cwd.name='cwd';cwd.required=true;cwd.value=creation?.cwd||room.cwd||'';provider.value=creation?.provider||'claude';
 for(const [label,input] of [['Provider',provider],['작업 폴더',cwd]]){const field=el('label',label);field.append(input);f.append(field)}const approvalLabel=el('label','도구 승인 정책'),toolApproval=el('select');toolApproval.name='toolApproval';for(const [value,label] of [['inherit','기본 권한 적용 · 필요할 때 묻기'],['decline','기본 권한 적용 · 추가 요청 거부']]){const option=el('option',label);option.value=value;toolApproval.append(option)}approvalLabel.append(toolApproval,el('small','새 세션은 선택한 앱의 기본 권한을 적용해요. 추가 도구 승인을 전달할지 거부할지 선택해요.'));f.append(approvalLabel);const picker=attachDirectoryPicker(cwd),pickerAvailable=!picker.disabled;
 toolApproval.value=creation?.toolApproval||'inherit';
 const status=el('p',null,'session-create-status'),message=el('p',null,'form-error');status.setAttribute('role','status');message.setAttribute('role','alert');f.append(status,message);
 const menu=el('menu'),cancel=el('button','취소'),fresh=el('button','별도 새 세션 만들기'),submit=el('button','세션 만들기','accent');
 cancel.type=fresh.type='button';submit.type='submit';menu.append(cancel,fresh,submit);f.append(menu);
 let record=creation,requestKey=creation?.requestKey||makeRequestKey(),busy=false,disposed=false,composing=false,timer,checks=0;
 const legacyPending=()=>record?.status==='pending'&&/^\d{13}-[a-f0-9]{32}$/i.test(record.operationId||'');
 const schedule=()=>{clearTimeout(timer);if(autoPoll&&!disposed&&record?.status==='pending'&&checks<12)timer=setTimeout(()=>void run(true),1500)};
 const controls=()=>{
  provider.disabled=cwd.disabled=toolApproval.disabled=busy||!!record;
  picker.disabled=!pickerAvailable||busy||!!record;
  fresh.hidden=!legacyPending();fresh.disabled=submit.disabled=busy;
  submit.textContent=busy?'확인 중…':record?.status==='pending'?'연결 상태 확인':record?.status==='failed'?'새 요청 작성':'세션 만들기';
  f.setAttribute('aria-busy',String(busy));
 };
 const render=()=>{
  controls();cancel.textContent=record?'닫기':'취소';
  status.textContent=legacyPending()?'이전 Orca 초대의 대화 ID를 기다리고 있어요. 별도 세션을 만들면 이 초대 기록도 보관돼요.':
   record?.status==='pending'?'새 세션의 연결을 준비하고 있어요. 대화 ID가 확인되면 토론장에 자동으로 참여해요.':
   record?.status==='failed'?'세션을 만들지 못했어요. 아래 원인을 확인해 주세요.':
   record?.status==='ready'?'새 세션이 토론장에 참여했어요.':'';
  message.textContent=record?.error||'';
 };
 const resetForm=()=>{clearTimeout(timer);checks=0;record=null;requestKey=makeRequestKey();render();};
 fresh.onclick=()=>{if(!busy&&legacyPending())resetForm();};
 async function run(passive=false){
  if(busy||disposed)return;
  if(record?.status==='failed'){resetForm();return;}
  if(!record&&!f.reportValidity())return;
  busy=true;render();message.textContent='';
  try{
   if(passive&&record){
    const current=await request(`/api/rooms/${room.id}`);
    record=current.sessionCreations?.find(item=>item.id===record.id)||record;
   }else{
    const path=record?`/api/rooms/${room.id}/session-creations/${record.id}/reconcile`:`/api/rooms/${room.id}/sessions/create`;
    const payload=record?{}:{provider:provider.value,cwd:cwd.value.trim(),requestKey,toolApproval:toolApproval.value};
    record=await request(path,{method:'POST',body:JSON.stringify(payload)});
   }
   checks++;await onChange(record);
   if(disposed)return;if(record?.status==='ready'){d.close();return;}render();schedule();
  }catch(error){if(!disposed)message.textContent=error.message;}
  finally{busy=false;if(!disposed)controls();}
 }
 provider.onchange=()=>render();f.addEventListener('compositionstart',()=>{composing=true});f.addEventListener('compositionend',()=>{composing=false});
 f.onsubmit=event=>{event.preventDefault();if(composing)return;return run()};cancel.onclick=()=>d.close();d.addEventListener('close',()=>{disposed=true;clearTimeout(timer);d.remove()});d.showModal();render();if(record?.status==='pending')schedule();return d;
}
