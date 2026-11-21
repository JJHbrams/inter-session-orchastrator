import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCoordinator } from '../services/coordinator/server.js';
import { workspaceInfo } from '../services/coordinator/workspace.js';

test('workspace file route streams only listed room artifacts with conservative content headers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workspace-files-http-')),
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
    const { baseUrl } = await runtime.start(),
      room = runtime.store.createRoom('files', null, root),
      other = runtime.store.createRoom('other', null, root),
      workspace = workspaceInfo(runtime.store, room.id),
      html = '<!doctype html><script>window.bad=true</script><h1>안전</h1>',
      htmlName = '결과 파일.html',
      imageName = 'plot.png';
    await writeFile(join(workspace.artifactDir, htmlName), html);
    await writeFile(join(workspace.artifactDir, imageName), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const listed = workspaceInfo(runtime.store, room.id).files;
    assert.deepEqual(
      listed.find((file) => file.name === htmlName),
      { name: htmlName, size: Buffer.byteLength(html), kind: 'material', mime: 'application/octet-stream' }
    );
    assert.equal(listed.find((file) => file.name === imageName).mime, 'image/png');
    const boot = await fetch(baseUrl + 'api/bootstrap'),
      cookie = boot.headers.get('set-cookie').split(';')[0],
      path = `api/rooms/${room.id}/workspace/files/${encodeURIComponent(htmlName)}`;
    assert.equal((await fetch(baseUrl + path)).status, 401);
    const opened = await fetch(baseUrl + path, { headers: { cookie } });
    assert.equal(opened.status, 200);
    assert.equal(await opened.text(), html);
    assert.equal(opened.headers.get('content-type'), 'application/octet-stream');
    assert.match(opened.headers.get('content-disposition'), /^attachment;/);
    assert.match(opened.headers.get('content-disposition'), /%20.*\.html/);
    assert.equal(opened.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(opened.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    const imagePath = `api/rooms/${room.id}/workspace/files/${encodeURIComponent(imageName)}`,
      image = await fetch(baseUrl + imagePath, { headers: { cookie } });
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.match(image.headers.get('content-disposition'), /^inline;/);
    const download = await fetch(baseUrl + imagePath + '?download=1', { headers: { cookie } });
    assert.equal(download.headers.get('content-type'), 'application/octet-stream');
    assert.match(download.headers.get('content-disposition'), /^attachment;/);
    for (const name of ['.room-owner.json', '..%2Frooms.sqlite', 'nested%2Ffile.txt', 'file.txt%3Asecret'])
      assert.equal(
        (await fetch(baseUrl + `api/rooms/${room.id}/workspace/files/${name}`, { headers: { cookie } }))
          .status,
        400,
        name
      );
    assert.equal(
      (
        await fetch(baseUrl + `api/rooms/${other.id}/workspace/files/${encodeURIComponent(htmlName)}`, {
          headers: { cookie }
        })
      ).status,
      400
    );
    const outside = join(root, 'outside.txt'),
      link = join(workspace.artifactDir, 'linked.txt');
    await writeFile(outside, 'outside');
    try {
      await symlink(outside, link);
      assert.equal(
        (await fetch(baseUrl + `api/rooms/${room.id}/workspace/files/linked.txt`, { headers: { cookie } }))
          .status,
        400
      );
      assert.ok(!workspaceInfo(runtime.store, room.id).files.some((file) => file.name === 'linked.txt'));
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
    }
  } finally {
    await runtime.close();
  }
});
