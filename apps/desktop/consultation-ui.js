const element = (tag, text = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
};
const button = (text) => {
  const node = element('button', text);
  node.type = 'button';
  return node;
};
const label = (text, input) => {
  const node = element('label', text);
  node.append(input);
  return node;
};
export const tomlConfig = (config) => {
  const quote = (value) => JSON.stringify(String(value));
  return `[mcp_servers.session_rooms_consultation]\ncommand = ${quote(config.command)}\nargs = [${config.args.map(quote).join(', ')}]\n\n[mcp_servers.session_rooms_consultation.env]\n${Object.entries(
    config.env
  )
    .map(([key, value]) => `${key} = ${quote(value)}`)
    .join('\n')}`;
};

export function createConsultationUI({ request, onError }) {
  const dialog = element('dialog', '', 'consultation-dialog');
  const launch = button('호출 권한');
  launch.title = '작업 세션이 소집할 수 있는 참여자를 지정합니다.';
  document.querySelector('.sidebar-tools')?.prepend(launch);
  document.body.append(dialog);

  function configOutput(title, format) {
    const section = element('section');
    const output = element('pre', '', 'consultation-config');
    output.setAttribute('data-consult-config-' + format, '');
    const copy = button(format.toUpperCase() + ' 복사');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(output.textContent);
        copy.textContent = '복사됨';
      } catch {
        copy.textContent = '아래 설정을 선택해 복사';
      }
    };
    section.append(element('h3', title), copy, output);
    return { section, output };
  }

  async function renderGrants(container) {
    const { grants } = await request('/api/consultation-grants');
    container.replaceChildren(element('h3', '발급된 권한'));
    for (const grant of grants) {
      const row = element('div', '', 'consultation-grant-row');
      row.append(
        element('strong', grant.workspaceRef),
        element('span', `${grant.sessionIds.length}개 세션 · ${grant.revokedAt ? '해제됨' : '활성'}`)
      );
      if (!grant.revokedAt) {
        const revoke = button('해제');
        revoke.onclick = async () => {
          try {
            revoke.disabled = true;
            await request(`/api/consultation-grants/${encodeURIComponent(grant.id)}/revoke`, {
              method: 'POST',
              body: '{}'
            });
            await renderGrants(container);
          } catch (error) {
            revoke.disabled = false;
            onError(error.message);
          }
        };
        row.append(revoke);
      }
      container.append(row);
    }
    if (!grants.length) container.append(element('p', '발급된 권한이 없습니다.', 'muted'));
  }

  async function open() {
    const { sessions } = await request('/api/consultation-grants/options');
    const form = element('form', '', 'consultation-grant-form');
    const ref = element('input'),
      cwd = element('input');
    ref.required = cwd.required = true;
    ref.maxLength = 160;
    ref.placeholder = '예: consultation-v1';
    cwd.readOnly = true;
    form.append(
      element('h2', '작업 의뢰 호출 권한'),
      element('p', '같은 작업 폴더에서 리뷰를 맡길 기존 세션을 선택하세요.', 'muted'),
      label('작업공간 참조', ref),
      label('작업 폴더', cwd)
    );

    const choices = element('fieldset', '', 'consultation-session-list');
    choices.append(element('legend', '허용할 기존 세션'));
    const limits = element('div', '', 'consultation-limits');
    function number(title, name, value, min, max) {
      const input = element('input');
      input.type = 'number';
      input.name = name;
      input.required = true;
      input.value = value;
      input.min = min;
      input.max = max;
      limits.append(label(title, input));
      return input;
    }
    const maxPeers = number('최대 참여자', 'maxParticipants', 1, 1, 8);
    const maxConcurrent = number('동시 의뢰', 'maxConcurrent', 1, 1, 20);
    const rounds = number('라운드', 'roundBudget', 3, 2, 20);
    const requests = number('요청 한도', 'requestBudget', 20, 1, 200);
    const selected = () => Array.from(choices.querySelectorAll('input:checked'));
    const syncSelection = () => {
      const checked = selected();
      cwd.value = checked[0]?.dataset.cwd || '';
      maxPeers.max = String(Math.max(1, checked.length));
      maxPeers.value = maxPeers.max;
      for (const box of choices.querySelectorAll('input')) {
        box.disabled = !box.checked && (checked.length >= 8 || (!!cwd.value && box.dataset.cwd !== cwd.value));
      }
    };
    for (const session of sessions) {
      const box = element('input');
      box.type = 'checkbox';
      box.name = 'session';
      box.value = session.id;
      box.dataset.cwd = session.cwd;
      const row = element('label');
      row.append(
        box,
        element('span', `${session.alias || session.displayName || session.nativeId} · ${session.provider}`),
        element('small', session.cwd)
      );
      box.onchange = syncSelection;
      choices.append(row);
    }
    if (!sessions.length)
      choices.append(element('p', '자동 입력이 허용된 기존 참여자를 먼저 토론장에 연결하세요.', 'muted'));

    const feedback = element('p', '', 'form-error'),
      submit = button('권한 발급'),
      close = button('닫기');
    feedback.setAttribute('role', 'status');
    submit.type = 'submit';
    submit.disabled = !sessions.length;
    close.onclick = () => dialog.close();
    const actions = element('menu');
    actions.append(close, submit);
    const issued = element('div');
    issued.hidden = true;
    const toml = configOutput('Codex · config.toml', 'toml'),
      json = configOutput('JSON · mcpServers', 'json');
    issued.append(
      element('p', '이 설정은 지금만 표시됩니다. 사용할 클라이언트에 복사하세요.'),
      toml.section,
      json.section
    );
    const grants = element('section', '', 'consultation-grant-list');
    form.append(choices, limits, feedback, actions, issued, grants);
    form.onsubmit = async (event) => {
      event.preventDefault();
      const sessionIds = selected().map((box) => box.value);
      if (!sessionIds.length) {
        feedback.textContent = '참여자를 선택하세요.';
        return;
      }
      submit.disabled = true;
      try {
        const payload = {
          workspaceRef: ref.value,
          cwd: cwd.value,
          sessionIds,
          maxParticipants: Number(maxPeers.value),
          maxConcurrent: Number(maxConcurrent.value),
          roundBudget: Number(rounds.value),
          requestBudget: Number(requests.value)
        };
        const result = await request('/api/consultation-grants', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        if (dialog.open) {
          toml.output.textContent = tomlConfig(result.config);
          json.output.textContent = JSON.stringify(
            { mcpServers: { sessionRoomsConsultation: result.config } },
            null,
            2
          );
          issued.hidden = false;
          feedback.textContent = '';
        }
        await renderGrants(grants);
      } catch (error) {
        feedback.textContent = error.message;
        submit.disabled = false;
      }
    };
    await renderGrants(grants);
    dialog.replaceChildren(form);
    dialog.showModal();
  }
  launch.onclick = async () => {
    launch.disabled = true;
    try {
      await open();
    } catch (error) {
      onError(error.message);
    } finally {
      launch.disabled = false;
    }
  };
  dialog.addEventListener('close', () => {
    for (const node of dialog.querySelectorAll('.consultation-config')) node.textContent = '';
  });

  const states = {
    preparing: '준비 중',
    running: '토론 중',
    blocked: '대기 중',
    paused: '일시정지',
    cancelled: '취소됨',
    failed: '준비 실패',
    finished: '종료'
  };
  let last = '';
  function renderRoom(room) {
    const info = room?.consultation;
    const signature = info ? JSON.stringify([room.id, info]) : '';
    if (signature === last) return;
    last = signature;
    document.querySelector('#consultationStatus')?.remove();
    if (!info) return;
    const card = element('section', '', 'consultation-status');
    card.id = 'consultationStatus';
    card.append(
      element('strong', '외부 의뢰'),
      element(
        'span',
        [info.workspaceRef, states[info.state] || info.state, info.reason].filter(Boolean).join(' · ')
      )
    );
    if (!['finished', 'failed', 'cancelled'].includes(info.state)) {
      const cancel = button('의뢰 취소');
      cancel.onclick = async () => {
        try {
          cancel.disabled = true;
          const result = await request(`/api/rooms/${encodeURIComponent(room.id)}/consultation/cancel`, {
            method: 'POST',
            body: '{}'
          });
          if (result?.consultationId && last === signature) renderRoom({ ...room, consultation: result });
        } catch (error) {
          cancel.disabled = false;
          onError(error.message);
        }
      };
      card.append(cancel);
    }
    document.querySelector('.conversation-notices')?.append(card);
  }
  return { renderRoom };
}
