export function createPermissionPanel({area, request, selectedRoom, refresh}) {
  const doc = area.ownerDocument;
  let signature;
  const element = (tag, content) => {
    const node = doc.createElement(tag);
    node.textContent = content;
    return node;
  };

  function render(room) {
    const prompts = (room?.pendingPermissions || []).filter(p => Date.parse(p.expiresAt) > Date.now());
    const names = new Map((room?.members || []).map(m => [m.session_id, m.alias || m.display_name || m.provider]));
    const key = JSON.stringify([room?.id, prompts.map(p => [p.id, names.get(p.sessionId), p.repeatLabel, p.nativeSessionOption, p.nativeRuleOption])]);
    if (key === signature) return;
    signature = key;
    area.hidden = !prompts.length;
    area.replaceChildren();
    if (!prompts.length) return;
    area.append(element('h2','도구 실행 승인'));
    for (const prompt of prompts) {
      const card = element('article','');
      const status = element('span','');
      status.setAttribute('role','status');
      card.append(element('strong',(names.get(prompt.sessionId) || prompt.sessionId) + ' · ' + prompt.toolName),
        element('div',prompt.cwd), element('pre',JSON.stringify(prompt.input,null,2)));
      const choices = [{label:'한 번 허용',body:{allow:true}},{label:'거부',body:{allow:false}}];
      if (typeof prompt.repeatLabel === 'string' && prompt.repeatLabel.trim()) choices.splice(1,0,{label:prompt.repeatLabel,body:{allow:true,scope:'same-command'},repeat:true});
      if (prompt.nativeSessionOption === true) choices.splice(1,0,{label:'Codex 세션 동안 허용',body:{allow:true,scope:'native-session'}});
      if (prompt.nativeRuleOption) choices.splice(1,0,{label:'제안된 Claude 규칙 허용',body:{allow:true,scope:'native-rule'},nativeRule:true});
      const buttons = choices.map(choice => element('button',choice.label));
      for (const [index,button] of buttons.entries()) {
        button.type = 'button';
        button.addEventListener('click',async () => {
          if (selectedRoom() !== room.id || !card.isConnected || button.disabled) return;
          buttons.forEach(b => { b.disabled = true; });
          if (Date.parse(prompt.expiresAt) <= Date.now()) { await refresh(room.id); return; }
          status.textContent = '처리 중…';
          try {
            await request('/api/rooms/' + room.id + '/permissions/' + prompt.id,
              {method:'POST',body:JSON.stringify(choices[index].body)});
            if (selectedRoom() === room.id) await refresh(room.id);
          } catch (error) {
            if (selectedRoom() !== room.id) return;
            status.textContent = error.message;
            buttons.forEach(b => { b.disabled = false; });
          }
        });
      }
      if (choices.some(choice=>choice.repeat)) card.append(element('p','반복 허용은 이 요청의 동일한 작업에만 적용돼요. 다른 명령·파일 변경·다음 요청에는 적용되지 않아요.'));
      if (prompt.nativeRuleOption) card.append(element('p',`Claude가 제안한 정확한 규칙만 원래 제안 그대로 적용해요: ${prompt.nativeRuleOption.label}. 이번 실행만인지 설정 파일에 남는지는 위 대상에 표시돼요.`));
      card.append(...buttons,status);
      area.append(card);
    }
  }
  return {render};
}
