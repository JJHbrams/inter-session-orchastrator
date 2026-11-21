import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { createRenderer } from '../apps/desktop/rich-text.js';
import { bindRoomOutputLinks, createRoomOutputOpener, roomOutputPath } from '../apps/desktop/room-outputs.js';

test('room report links retain the source message instead of opening an app-relative URL', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' }),
    doc = dom.window.document;
  const markdown = createRenderer({
    document: doc,
    parse: (s) => marked.parse(s),
    sanitize: DOMPurify(dom.window).sanitize
  });
  const fragment = markdown(
    '[보고서](./out/보고서.html) [웹](https://example.com/test.html) [이전](#page) [범위 밖](../other/report.html)'
  );
  const opened = [];
  bindRoomOutputLinks(fragment, {
    roomId: 'room',
    sourceId: 'message',
    sourceKind: 'messages',
    open: async (ref) => opened.push(ref),
    onError: assert.fail
  });
  doc.body.append(fragment);
  const control = doc.querySelector('.room-output-link');
  assert.equal(control.textContent, '보고서');
  control.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(doc.querySelectorAll('button').length, 1);
  assert.equal(doc.querySelectorAll('a').length, 3);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].sourceId, 'message');
  assert.equal(decodeURIComponent(opened[0].ref), './out/보고서.html');
  dom.window.close();
});

test('HTML opens in the desktop report window; other documents and browser previews use their room-scoped byte source', async () => {
  const src = { roomId: 'r', sourceId: 'm', sourceKind: 'messages', ref: './out/my file.html' };
  const calls = [],
    request = async (path) => {
      calls.push(['meta', path]);
      return { filename: 'my file.html' };
    };
  const desktop = { openRoomReport: async (source) => calls.push(['native', source]) },
    viewer = {
      open: async (room, file, options) =>
        calls.push(['preview', room, options.path, options.resolveImage('img/a.png')])
    };
  await createRoomOutputOpener({ request, viewer, desktop })(src);
  assert.deepEqual(calls, [['native', src]]);
  calls.length = 0;
  await createRoomOutputOpener({ request, viewer })(src);
  const path = roomOutputPath(src);
  assert.deepEqual(calls, [
    ['meta', path + '&meta=1'],
    ['preview', 'r', path, path + '&asset=img%2Fa.png']
  ]);
  calls.length = 0;
  await createRoomOutputOpener({ request, viewer, desktop })({ ...src, ref: './out/data.json' });
  assert.deepEqual(
    calls.map((x) => x[0]),
    ['meta', 'preview']
  );
});
