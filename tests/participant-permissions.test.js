import test from 'node:test';
import assert from 'node:assert/strict';
import {ParticipantPermissions} from '../services/coordinator/participant-permissions.js';

const owner = {roomId:'room',sessionId:'member',cwd:'project'};
const request = {toolName:'Bash',input:{command:'git status'}};

test('one decision is bound to one live request and one room', async () => {
  const permissions = new ParticipantPermissions(() => owner);
  const first = permissions.request(request);
  const second = permissions.request(request);
  const [a,b] = permissions.forRoom(owner.roomId);
  assert.deepEqual(a.input, request.input);
  assert.deepEqual(permissions.forRoom('other'), []);
  assert.equal(permissions.decide('other', a.id, true), false);
  assert.equal(permissions.decide('room', a.id, 'yes'), false);
  assert.equal(permissions.decide('room', b.id, false), true);
  assert.equal(permissions.decide('room', a.id, true), true);
  assert.deepEqual(await Promise.all([first,second]), [true,false]);
  assert.equal(permissions.decide('room', a.id, true), false);
});

test('approval cannot outlive its delivery, owner or runtime', async () => {
  let current = owner;
  const permissions = new ParticipantPermissions(() => current);
  const controller = new AbortController();
  const aborted = permissions.request({...request,signal:controller.signal});
  controller.abort();
  assert.equal(await aborted, false);
  const stale = permissions.request(request);
  const [pending] = permissions.forRoom('room');
  current = null;
  assert.equal(permissions.decide('room',pending.id,true), false);
  assert.equal(await stale, false);
  current = owner;
  const shuttingDown = permissions.request(request);
  permissions.close();
  assert.equal(await shuttingDown, false);
  assert.equal(permissions.request(request), false);
  assert.deepEqual(permissions.forRoom('room'), []);
});
