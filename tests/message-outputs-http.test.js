import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoordinator } from '../services/coordinator/server.js';

test('message and decision output route requires an exact room-local markdown reference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'message-outputs-http-')),
    reports = join(root, 'claude', 'experiments', 'run one'),
    runtime = createCoordinator({
      port: 0,
      dbPath: join(root, 'rooms.sqlite'),
      knowledgeRoot: join(root, 'knowledge'),
      workspaceRoot: root,
      scheduler: false,
      updateScheduling: false,
      log: { error() {} }
    });
  try {
    await mkdir(reports, { recursive: true });
    const report = join(reports, 'index.html'),
      image = join(reports, 'gallery.png'),
      html = '<img src="gallery.png"><img src=\'missing.png\'><script>bad()</script>![그림](../peer.png)';
    await writeFile(report, html);
    await writeFile(join(reports,'..','peer.png'),Buffer.from([137,80,78,71,13,10,26,10]));
    await writeFile(image, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const { baseUrl } = await runtime.start(),
      room = runtime.store.createRoom('reports', null, root),
      other = runtime.store.createRoom('other', null, root),
      ref = './claude/experiments/run%20one/index.html',
      message = runtime.store.post({ roomId: room.id, body: `[결과](${ref})`, kind: 'post' }).message;
    runtime.store.db
      .prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?)')
      .run('decision', room.id, `[결정 결과](${ref})`, 'proposed', null, new Date().toISOString());
    const boot = await fetch(baseUrl + 'api/bootstrap'),
      cookie = boot.headers.get('set-cookie').split(';')[0],
      headers = { cookie },
      path = `api/rooms/${room.id}/outputs/messages/${message.id}?ref=${encodeURIComponent(ref)}`;
    assert.equal((await fetch(baseUrl + path)).status, 401);
    const meta = await fetch(baseUrl + path + '&meta=1', { headers });
    assert.equal(meta.status, 200);
    assert.deepEqual(await meta.json(), {
      filename: 'index.html',
      size: Buffer.byteLength(html),
      mime: 'text/html',
      localPath: report,
      workspaceRoot: root
    });
    const output = await fetch(baseUrl + path, { headers });
    assert.equal(await output.text(), html);
    assert.equal(output.headers.get('content-type'), 'application/octet-stream');
    assert.match(output.headers.get('content-disposition'), /^attachment;/);
    assert.equal(output.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    const asset = await fetch(baseUrl + path + `&asset=${encodeURIComponent('gallery.png')}`, { headers });
    assert.equal(asset.status, 200);
    assert.equal((await fetch(baseUrl+path+'&asset='+encodeURIComponent('../peer.png'),{headers})).status,200);
    assert.equal(asset.headers.get('content-type'), 'image/png');
    assert.match(asset.headers.get('content-disposition'), /^inline;/);
    const decision = await fetch(
      baseUrl + `api/rooms/${room.id}/outputs/decisions/decision?ref=${encodeURIComponent(ref)}&meta=1`,
      { headers }
    );
    assert.equal(decision.status, 200);
    for (const query of [
      `ref=${encodeURIComponent('../rooms.sqlite')}`,
      `ref=${encodeURIComponent('./claude/experiments/run%2520one/index.html')}`,
      `ref=${encodeURIComponent(ref)}&asset=${encodeURIComponent('missing.png')}`,
      `ref=${encodeURIComponent(ref)}&asset=${encodeURIComponent('../gallery.png')}`
    ])
      assert.equal(
        (await fetch(baseUrl + `api/rooms/${room.id}/outputs/messages/${message.id}?${query}`, { headers }))
          .status,
        400,
        query
      );
    assert.equal(
      (
        await fetch(
          baseUrl + `api/rooms/${other.id}/outputs/messages/${message.id}?ref=${encodeURIComponent(ref)}`,
          { headers }
        )
      ).status,
      400
    );
    assert.equal(
      (await fetch(baseUrl + path, { headers: { ...headers, Origin: 'https://outside.invalid' } })).status,
      403
    );
  } finally {
    await runtime.close();
  }
});
