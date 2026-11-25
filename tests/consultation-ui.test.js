import test from 'node:test';
import assert from 'node:assert/strict';
import { tomlConfig } from '../apps/desktop/consultation-ui.js';
import { JSDOM } from 'jsdom';

test('consultation configuration is directly usable by Codex TOML clients', () => {
  const result = tomlConfig({
    command: 'C:\\Program Files\\node.exe',
    args: ['C:\\room server\\consultation-server.js'],
    env: { ROOMS_CONSULT_TOKEN: 'opaque-token', ROOMS_WORKSPACE_REF: 'project-a' }
  });
  assert.match(result, /\[mcp_servers\.session_rooms_consultation\]/);
  assert.match(result, /command = "C:\\\\Program Files\\\\node\.exe"/);
  assert.match(result, /ROOMS_CONSULT_TOKEN = "opaque-token"/);
});

test('grant dialog issues, revokes, copies selected formats, and cancels a room consultation', async () => {
  const dom = new JSDOM(
    '<aside><div class="sidebar-tools"></div></aside><div class="conversation-notices"></div>'
  );
  const old = { document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator };
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (value) => copies.push(value) } }
  });
  const copies = [],
    calls = [];
  dom.window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  dom.window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new dom.window.Event('close'));
  };
  const { createConsultationUI } = await import('../apps/desktop/consultation-ui.js?dom-test=1');
  let grants = [];
  const request = async (path, options = {}) => {
    calls.push([path, options]);
    if (path.endsWith('/options'))
      return { sessions: [{ id: 's-1', alias: '검토자', provider: 'codex', cwd: 'C:/repo' }] };
    if (path === '/api/consultation-grants' && !options.method) return { grants };
    if (path === '/api/consultation-grants' && options.method === 'POST') {
      const body = JSON.parse(options.body);
      const result = {
        grant: { id: 'g-1', workspaceRef: body.workspaceRef, sessionIds: body.sessionIds, revokedAt: null },
        token: 'once',
        config: {
          command: 'node',
          args: ['server.js'],
          env: { ROOMS_CONSULT_TOKEN: 'once', ROOMS_WORKSPACE_REF: body.workspaceRef }
        }
      };
      grants = [result.grant];
      return result;
    }
    if (path.endsWith('/revoke')) {
      grants[0].revokedAt = 'now';
      return { grant: grants[0] };
    }
    if (path.endsWith('/consultation/cancel')) return { ok: true };
    throw Error(path);
  };
  try {
    const ui = createConsultationUI({
      request,
      onError: (message) => {
        throw Error(message);
      }
    });
    const launch = [...document.querySelectorAll('button')].find((button) => button.textContent === '호출 권한');
    launch.click();
    await new Promise((resolve) => setTimeout(resolve));
    const dialog = document.querySelector('dialog');
    assert.equal(dialog.open, true);
    const check = dialog.querySelector('input[name=session]');
    check.checked = true;
    check.dispatchEvent(new dom.window.Event('change'));
    dialog.querySelector('input[placeholder="예: consultation-v1"]').value = 'repo';
    dialog.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve));
    const copyToml = [...dialog.querySelectorAll('button')].find((button) => button.textContent === 'TOML 복사');
    const copyJson = [...dialog.querySelectorAll('button')].find((button) => button.textContent === 'JSON 복사');
    copyToml.click();
    copyJson.click();
    await new Promise((resolve) => setTimeout(resolve));
    assert.match(copies[0], /mcp_servers/);
    assert.match(copies[1], /mcpServers/);
    assert.equal(copies.length, 2);
    [...dialog.querySelectorAll('.consultation-grant-row button')]
      .find((button) => button.textContent === '해제')
      .click();
    await new Promise((resolve) => setTimeout(resolve));
    assert.ok(calls.some(([path]) => path.endsWith('/revoke')));
    ui.renderRoom({ id: 'room-1', consultation: { state: 'preparing', reason: '좌장 준비 중' } });
    [...document.querySelectorAll('#consultationStatus button')][0].click();
    await new Promise((resolve) => setTimeout(resolve));
    assert.ok(calls.some(([path]) => path.endsWith('/consultation/cancel')));
    dialog.close();
    assert.equal(dialog.querySelector('[data-consult-config-toml]').textContent, '');
  } finally {
    Object.assign(globalThis, { document: old.document, window: old.window });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: old.navigator });
    dom.window.close();
  }
});
