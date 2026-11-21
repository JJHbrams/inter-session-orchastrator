import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MARKED_CDN,
  ROOM_REPORT_SCHEME,
  createRoomReportClient,
  createRoomReportWindow,
  roomReportRequest,
  validateRoomReportMetadata
} from '../desktop/shells/electron/report-window.mjs';

const ids = {
  roomId: '123e4567-e89b-42d3-a456-426614174000',
  sourceId: '123e4567-e89b-42d3-a456-426614174001'
};
test('report request and runtime-owned metadata reject renderer paths and non-HTML', () => {
  assert.deepEqual(roomReportRequest({ ...ids, sourceKind: 'messages', ref: 'reports/view.html' }), {
    ...ids,
    sourceKind: 'messages',
    ref: 'reports/view.html'
  });
  assert.throws(
    () => roomReportRequest({ ...ids, sourceKind: 'files', ref: 'x' }),
    /ROOM_REPORT_INVALID_REQUEST/
  );
  assert.throws(
    () =>
      validateRoomReportMetadata({
        filename: 'x.html',
        size: 4,
        mime: 'text/html',
        localPath: 'C:\\outside.html',
        workspaceRoot: 'C:\\work'
      }),
    /ROOM_REPORT_METADATA_INVALID/
  );
  assert.throws(
    () =>
      validateRoomReportMetadata({
        filename: 'x.md',
        size: 4,
        mime: 'text/markdown',
        localPath: '/work/x.md',
        workspaceRoot: '/work'
      }),
    /ROOM_REPORT_METADATA_INVALID/
  );
});

test('report client bootstraps a local cookie then requests only the room output metadata endpoint', async () => {
  const calls = [];
  const client = await createRoomReportClient('http://127.0.0.1:4312', async (url, options) => {
    calls.push([url.toString(), options]);
    return calls.length === 1
      ? new Response(JSON.stringify({ csrf: 'token' }), {
          headers: { 'set-cookie': 'rooms=local; HttpOnly' }
        })
      : new Response(
          JSON.stringify({
            filename: 'r.html',
            size: 4,
            mime: 'text/html',
            localPath: '/work/r.html',
            workspaceRoot: '/work'
          })
        );
  });
  await client.metadata({ ...ids, sourceKind: 'decisions', ref: 'a b.html' });
  assert.equal(calls[0][0], 'http://127.0.0.1:4312/api/bootstrap');
  assert.match(
    calls[1][0],
    /\/api\/rooms\/123e4567-e89b-42d3-a456-426614174000\/outputs\/decisions\/123e4567-e89b-42d3-a456-426614174001\?ref=a%20b.html&meta=1$/
  );
  assert.equal(calls[1][1].headers.Cookie, 'rooms=local');
});

test('isolated report protocol serves sibling and descendant assets plus only the mapped local marked build', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rooms-report-')),
    dir = join(root, 'report'),
    marked = join(root, 'marked.umd.js'),
    entry = join(dir, 'small_dense_source.html');
  await mkdir(join(dir, 'img'), { recursive: true });
  await mkdir(join(dir, 'crops', 'fig'), { recursive: true });
  await writeFile(
    entry,
    '<script src="https://cdn.jsdelivr.net/npm/marked/marked.min.js"></script><img src="img/a.jpg"><img src="crops/fig/b.png">![reference](../shared.png)'
  );
  await writeFile(join(dir, 'img', 'a.jpg'), 'jpg');
  await writeFile(join(dir, 'crops', 'fig', 'b.png'), 'png');
  await writeFile(join(root,'shared.png'),'png');
  await writeFile(marked, 'window.marked={parse:x=>x}');
  let handler, requestHook;
  const reportSession = {
    protocol: {
      handle: async (scheme, next) => {
        assert.equal(scheme, ROOM_REPORT_SCHEME);
        handler = next;
      },
      unhandle() {}
    },
    webRequest: {
      onBeforeRequest: (filter, next) => {
        assert.deepEqual(filter, { urls: ['<all_urls>'] });
        requestHook = next;
      }
    },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {}
  };
  const fakeSession = { fromPartition: () => reportSession };
  const calls = [];
  const contents = { setWindowOpenHandler() {}, on() {} };
  const fakeWindow = {
    webContents: contents,
    on() {},
    loadURL: async (url) => {
      calls.push(url);
    }
  };
  const net = {
    fetch: async (url) => {
      calls.push(url);
      return new Response('asset');
    }
  };
  await createRoomReportWindow({
    BrowserWindow: class {},
    session: fakeSession,
    net,
    markedPath: marked,
    metadata: { filename: 'report.html', size: 10, mime: 'text/html', localPath: entry, workspaceRoot: root },
    createWindow: () => fakeWindow
  });
  const start = calls[0],
    token = new URL(start).pathname.split('/')[1];
  assert.match(start, /small_dense_source\.html$/);
  assert.equal(new URL(start).protocol, `${ROOM_REPORT_SCHEME}:`);
  const html = await handler({ url: start });
  const markup = await html.text();
  const mapped = markup.match(/__images__\/[a-f0-9-]+/)?.[0];
  assert.ok(mapped);
  const sibling = await handler({url:`${ROOM_REPORT_SCHEME}://report/${token}/${mapped}`});
  assert.equal(sibling.status,200);
  assert.equal(sibling.headers.get('content-type'),'image/png');
  assert.ok(calls.some(value=>String(value).endsWith('/shared.png')));
  assert.match(
    markup,
    new RegExp(`${ROOM_REPORT_SCHEME}://report/${token}/__bundled__/marked.min.js`)
  );
  await handler({ url: `${ROOM_REPORT_SCHEME}://report/${token}/img/a.jpg` });
  await handler({ url: `${ROOM_REPORT_SCHEME}://report/${token}/crops/fig/b.png` });
  const denied = await handler({ url: `${ROOM_REPORT_SCHEME}://report/${token}/../marked.umd.js` });
  assert.equal(denied.status, 404);
  assert.ok(calls.some((value) => String(value).endsWith('/img/a.jpg')));
  assert.ok(calls.some((value) => String(value).endsWith('/crops/fig/b.png')));
  requestHook({ url: 'https://evil.test/x' }, (value) => assert.equal(value.cancel, true));
});

test('a failed report load destroys its hidden window and unregisters the private protocol', async () => {
  const root = await mkdtemp(join(tmpdir(), 'rooms-report-')),
    entry = join(root, 'report.html');
  await writeFile(entry, '<h1>report</h1>');
  let unhandled = 0,
    destroyed = 0;
  const reportSession = {
    protocol: {
      handle: async () => {},
      unhandle: () => {
        unhandled++;
      }
    },
    webRequest: { onBeforeRequest() {} },
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {}
  };
  const window = {
    webContents: { setWindowOpenHandler() {}, on() {} },
    on() {},
    destroy() {
      destroyed++;
    },
    loadURL: async () => {
      throw Error('load failed');
    }
  };
  await assert.rejects(
    createRoomReportWindow({
      BrowserWindow: class {},
      session: { fromPartition: () => reportSession },
      net: { fetch: async () => new Response('') },
      metadata: {
        filename: 'report.html',
        size: 10,
        mime: 'text/html',
        localPath: entry,
        workspaceRoot: root
      },
      createWindow: () => window
    }),
    /load failed/
  );
  assert.equal(destroyed, 1);
  assert.equal(unhandled, 1);
});
