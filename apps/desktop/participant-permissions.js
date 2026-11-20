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
    const key = JSON.stringify([room?.id, prompts.map(p => [p.id, names.get(p.sessionId)])]);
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
      const buttons = [element('button','한 번 허용'),element('button','거부')];
      for (const [index,button] of buttons.entries()) {
        button.type = 'button';
        button.addEventListener('click',async () => {
          if (selectedRoom() !== room.id || !card.isConnected || button.disabled) return;
          buttons.forEach(b => { b.disabled = true; });
          if (Date.parse(prompt.expiresAt) <= Date.now()) { await refresh(room.id); return; }
          status.textContent = '처리 중…';
          try {
            await request('/api/rooms/' + room.id + '/permissions/' + prompt.id,
              {method:'POST',body:JSON.stringify({allow:index===0})});
            if (selectedRoom() === room.id) await refresh(room.id);
          } catch (error) {
            if (selectedRoom() !== room.id) return;
            status.textContent = error.message;
            buttons.forEach(b => { b.disabled = false; });
          }
        });
      }
      card.append(...buttons,status);
      area.append(card);
    }
  }
  return {render};
}
