import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createCoordinator } from '../services/coordinator/server.js';

const root = new URL('..', import.meta.url);

function rpcClient(baseUrl, token) {
  const child = spawn(process.execPath, ['packages/mcp/consultation-server.js'], {
    cwd: new URL('.', root),
    windowsHide: true,
    env: { ...process.env, ROOMS_URL: baseUrl, ROOMS_CONSULT_TOKEN: token },
    stdio: ['pipe', 'pipe', 'pipe']
  });
  let sequence = 0,
    buffer = '',
    closed = false;
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      const message = JSON.parse(line),
        waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        waiter.resolve(message);
      }
    }
  });
  child.once('error', (error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  });
  child.once('exit', (code, signal) => {
    if (closed) return;
    const error = Error(`consultation MCP exited (${code ?? signal})`);
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  });
  return {
    child,
    call(method, params = {}) {
      const id = ++sequence;
      const value = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      return value;
    },
    async close() {
      closed = true;
      child.stdin.end();
      child.kill();
    }
  };
}
const content = (result) => JSON.parse(result.result.content[0].text);

async function operator(baseUrl, approvalToken) {
  const response = await fetch(baseUrl + 'api/bootstrap'),
    bootstrap = await response.json();
  return {
    headers: {
      cookie: response.headers.get('set-cookie').split(';')[0],
      'x-csrf-token': bootstrap.csrf,
      'x-rooms-approval-token': approvalToken,
      'content-type': 'application/json'
    }
  };
}

async function fixture(t, { stance = 'qualified' } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'consultation-mcp-')),
    approvalToken = 'operator-test-token',
    workspace = directory;
  let chairCalls = 0,
    activeRoomId = null,
    client = null,
    runtime = null;
  t.after(async () => {
    await client?.close();
    await runtime?.close().catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });
  const native = {
    async verify(input) {
      return {
        ...input,
        verified: true,
        handle: input.handle || 'synthetic',
        incarnation: 'test:1',
        mode: 'live_attach',
        ownership: 'borrowed',
        capabilities: { transport: 'orca-native-chat', followup: true, automaticInput: true }
      };
    },
    async preflight() {
      return { ok: true };
    },
    async send(binding, _session, _prompt, requestId, options) {
      const receipt = {
        sessionId: binding.handle || binding.native_id,
        nativeId: binding.native_id,
        runtimeId: 'test',
        fence: 1,
        requestId,
        clientOperationId: '1793860000000-' + requestId.replaceAll('-', ''),
        payloadFingerprint: 'fingerprint:' + requestId
      };
      await options.onPrepared(receipt);
      let review;
      try {
        review = JSON.parse(binding.body);
      } catch {}
      const answer = runtime.store.db
        .prepare(
          "SELECT id FROM messages WHERE sender_session_id=? AND reply_request_id IS NOT NULL AND body LIKE 'Evidence from %' ORDER BY rowid LIMIT 1"
        )
        .get(binding.session_id);
      const body =
        review?.type === 'agenda_review'
          ? JSON.stringify({
              agendaId: review.agendaId,
              roundId: review.roundId,
              conclusionRevision: review.conclusionRevision,
              stance,
              sourceIds: [answer.id],
              body:
                stance === 'agree'
                  ? 'I agree with the reviewed conclusion.'
                  : 'Qualified: exercise the remaining condition.'
            })
          : `Evidence from ${binding.native_id}`;
      return { ok: true, receipt, reply: { body, turnId: 'turn-' + requestId, itemIds: ['answer-' + requestId] } };
    }
  };
  runtime = createCoordinator({
    port: 0,
    dbPath: join(directory, 'rooms.sqlite'),
    knowledgeRoot: join(directory, 'knowledge'),
    workspaceRoot: workspace,
    scheduler: false,
    approvalToken,
    chairRunner: {
      initialize: async ({ nativeId }) => ({ nativeId, started: true, output: { speech: 'ready' } }),
      resume: async ({ nativeId, onStarted }) => {
        onStarted();
        chairCalls++;
        const room = runtime.store.room(activeRoomId),
          answers = room.messages.filter(
            (message) => message.reply_request_id && message.body.startsWith('Evidence from ')
          ),
          reviews = runtime.debates.list(activeRoomId).agendas[0]?.reviews || [];
        return {
          nativeId,
          started: true,
          output:
            chairCalls === 1
              ? {
                  speech: 'collect evidence',
                  questions: room.members
                    .filter((member) => member.role !== 'chair')
                    .map((member) => ({ targetMembershipIds: [member.id], body: 'Give evidence' })),
                  proposal: null
                }
              : chairCalls === 2
                ? {
                    speech: 'candidate',
                    questions: [],
                    proposal: {
                      body: stance === 'agree' ? 'Agreed conclusion' : 'Qualified conclusion',
                      sourceIds: answers.map((message) => message.id)
                    }
                  }
                : {
                    speech: 'final',
                    questions: [],
                    proposal: {
                      body: stance === 'agree' ? 'Agreed conclusion' : 'Qualified conclusion',
                      sourceIds: reviews.map((review) => review.reply_message_id)
                    }
                  }
        };
      }
    },
    nativeChatAdapter: native,
    codexDirectAdapter: {
      async verify() {
        return { verified: false };
      },
      async close() {}
    },
    log: {
      error(error) {
        throw error;
      }
    }
  });
  const { baseUrl } = await runtime.start(),
    auth = await operator(baseUrl, approvalToken);
  const register = async (nativeId) =>
    runtime.store.registerSession(
      await native.verify({
        provider: 'codex',
        host: 'test',
        nativeId,
        cwd: workspace,
        profile: 'default',
        handle: 'handle-' + nativeId
      })
    ).session;
  const one = await register('existing-one'),
    two = await register('existing-two');
  // Candidates must already be opted into automation through an ordinary room;
  // a consultation is not allowed to bootstrap its own eligibility.
  const source = runtime.store.createRoom('Existing session source', null, workspace);
  for (const session of [one, two]) {
    runtime.store.join(source.id, session.id, false);
    runtime.store.setAutomation(source.id, session.id, true);
  }
  const grant = await fetch(baseUrl + 'api/consultation-grants', {
    method: 'POST',
    headers: auth.headers,
    body: JSON.stringify({
      cwd: workspace,
      workspaceRef: 'work',
      sessionIds: [one.id, two.id],
      maxParticipants: 2,
      maxConcurrent: 2,
      roundBudget: 3,
      requestBudget: 8
    })
  });
  const grantPayload = await grant.json();
  assert.equal(grant.status, 201, JSON.stringify(grantPayload));
  const grantBody = grantPayload;
  client = rpcClient(baseUrl, grantBody.token);
  return {
    runtime,
    baseUrl,
    auth,
    client,
    one,
    two,
    grant: grantBody,
    setRoom: (id) => {
      activeRoomId = id;
    }
  };
}

async function progress(runtime, roomId) {
  await runtime.tick();
  await runtime.chairs.tick(roomId);
  const evidence = await runtime.tick();
  assert.equal(
    evidence.filter((item) => item.state === 'completed').length,
    2,
    JSON.stringify({ evidence, deliveries: runtime.store.room(roomId).deliveries })
  );
  await runtime.debates.tick(roomId);
  await runtime.chairs.tick(roomId);
  await runtime.tick();
  await runtime.debates.tick(roomId);
  await runtime.chairs.tick(roomId);
  await runtime.consultations.tick();
}

test('stdio consultation MCP grants only selected existing sessions and returns a qualified engine result', async (t) => {
  const f = await fixture(t);
  const initialized = await f.client.call('initialize', { protocolVersion: '2025-11-25' });
  assert.equal(initialized.result.serverInfo.name, 'session-rooms-consultation');
  const listed = content(
    await f.client.call('tools/call', { name: 'rooms_candidates', arguments: { workspaceRef: 'work' } })
  );
  assert.deepEqual(
    new Set(listed.candidates.map((candidate) => candidate.candidateRef)),
    new Set([f.one.id, f.two.id])
  );
  const request = {
    requestKey: 'qualified-result',
    workspaceRef: 'work',
    title: 'Restart review',
    question: 'Does this preserve the request?',
    participants: [
      { kind: 'existing', candidateRef: f.one.id, role: 'implementation' },
      { kind: 'existing', candidateRef: f.two.id, role: 'review' }
    ]
  };
  const [first, retry] = await Promise.all([
    f.client.call('tools/call', { name: 'rooms_consult', arguments: request }).then(content),
    f.client.call('tools/call', { name: 'rooms_consult', arguments: request }).then(content)
  ]);
  assert.ok(first.consultationId, JSON.stringify(first));
  assert.ok(first.roomId);
  assert.equal(first.agendaId, null);
  f.setRoom(first.roomId);
  const restrictedResponse = await fetch(f.baseUrl + 'api/consultation-grants', {
    method: 'POST',
    headers: f.auth.headers,
    body: JSON.stringify({
      cwd: f.runtime.store.room(first.roomId).cwd,
      workspaceRef: 'work',
      sessionIds: [f.one.id],
      maxParticipants: 1,
      maxConcurrent: 1,
      roundBudget: 3,
      requestBudget: 8
    })
  });
  assert.equal(restrictedResponse.status, 201);
  const restricted = await restrictedResponse.json(),
    restrictedClient = rpcClient(f.baseUrl, restricted.token);
  t.after(() => restrictedClient.close());
  const restrictedCandidates = content(
    await restrictedClient.call('tools/call', { name: 'rooms_candidates', arguments: { workspaceRef: 'work' } })
  );
  assert.deepEqual(
    restrictedCandidates.candidates.map((candidate) => candidate.candidateRef),
    [f.one.id]
  );
  const foreign = await restrictedClient.call('tools/call', {
    name: 'rooms_wait',
    arguments: { consultationId: first.consultationId, timeoutMs: 0 }
  });
  assert.equal(foreign.result.isError, true);
  assert.match(foreign.result.content[0].text, /not_found/i);
  assert.equal(retry.consultationId, first.consultationId);
  assert.equal(f.runtime.store.rooms().filter((room) => room.id === first.roomId).length, 1);
  const conflict = await f.client.call('tools/call', {
    name: 'rooms_consult',
    arguments: { ...request, question: 'Different question' }
  });
  assert.equal(conflict.result.isError, true);
  assert.match(conflict.result.content[0].text, /request_conflict/i);
  await progress(f.runtime, first.roomId);
  const finished = content(
    await f.client.call('tools/call', {
      name: 'rooms_wait',
      arguments: { consultationId: first.consultationId, timeoutMs: 0 }
    })
  );
  assert.equal(
    finished.state,
    'finished',
    JSON.stringify({ finished, agenda: f.runtime.debates.get(first.roomId, finished.agendaId) })
  );
  assert.equal(finished.outcome, 'qualified');
  assert.equal(finished.conclusion, 'Qualified conclusion');
  assert.equal(finished.reviews.length, 2);
  assert.equal(finished.userApprovedRevision, null);
  assert.ok(finished.sources.length >= 2);
  const gui = await (await fetch(f.baseUrl + `api/rooms/${first.roomId}`, { headers: f.auth.headers })).json();
  assert.equal(gui.agendas[0].id, finished.agendaId);
  assert.deepEqual(
    new Set(gui.members.filter((member) => member.role !== 'chair').map((member) => member.session_id)),
    new Set([f.one.id, f.two.id])
  );
});

test('consultation wait expires without a change and GUI pause/resume/cancel changes the same consultation', async (t) => {
  const f = await fixture(t),
    request = {
      requestKey: 'wait-cancel',
      workspaceRef: 'work',
      title: 'Lifecycle review',
      question: 'Verify lifecycle propagation.',
      participants: [{ kind: 'existing', candidateRef: f.one.id, role: 'implementation' }]
    };
  const created = content(await f.client.call('tools/call', { name: 'rooms_consult', arguments: request }));
  assert.ok(created.consultationId, JSON.stringify(created));
  const initial = content(
    await f.client.call('tools/call', {
      name: 'rooms_wait',
      arguments: { consultationId: created.consultationId, afterCursor: created.cursor, timeoutMs: 1 }
    })
  );
  assert.equal(initial.waitExpired, true, JSON.stringify(initial));
  assert.equal(initial.state, 'preparing');
  f.setRoom(created.roomId);
  await f.runtime.tick();
  const running = content(
    await f.client.call('tools/call', {
      name: 'rooms_wait',
      arguments: { consultationId: created.consultationId, timeoutMs: 0 }
    })
  );
  assert.ok(running.agendaId);
  for (const action of ['pause', 'resume']) {
    const response = await fetch(f.baseUrl + `api/rooms/${created.roomId}/agendas/${running.agendaId}/${action}`, {
      method: 'POST',
      headers: f.auth.headers,
      body: JSON.stringify({})
    });
    assert.equal(response.status, 200, action);
  }
  const resumed = content(
    await f.client.call('tools/call', {
      name: 'rooms_wait',
      arguments: { consultationId: created.consultationId, afterCursor: running.cursor, timeoutMs: 0 }
    })
  );
  assert.equal(resumed.state, 'running');
  assert.ok(resumed.cursor > running.cursor);
  assert.equal(resumed.waitExpired, false);
  const cancellation = await fetch(f.baseUrl + `api/rooms/${created.roomId}/consultation/cancel`, {
    method: 'POST',
    headers: f.auth.headers,
    body: JSON.stringify({})
  });
  assert.equal(cancellation.status, 200);
  const cancelled = content(
    await f.client.call('tools/call', {
      name: 'rooms_wait',
      arguments: { consultationId: created.consultationId, afterCursor: running.cursor, timeoutMs: 0 }
    })
  );
  assert.equal(cancelled.state, 'cancelled');
});

test('persisted request, restricted token types and an incomplete outcome survive coordinator restart', async (t) => {
  const f = await fixture(t);
  const request = {
    workspaceRef: 'work',
    requestKey: 'persist-1',
    title: 'Recovery check',
    question: 'Collect two independent reviews.',
    participants: [f.one, f.two].map((peer) => ({ kind: 'existing', candidateRef: peer.id }))
  };
  const call = (client, name, args) => client.call('tools/call', { name, arguments: args }).then(content);
  const original = await call(f.client, 'rooms_consult', request);
  assert.ok(original.consultationId);
  f.setRoom(original.roomId);
  const provision = await fetch(f.baseUrl + `api/rooms/${original.roomId}/provision`, {
    method: 'POST',
    headers: f.auth.headers,
    body: JSON.stringify({ sessionId: f.one.id })
  });
  assert.equal(provision.status, 201);
  const { token } = await provision.json();
  const post = async (url, bearer, body) =>
    fetch(url, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + bearer, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
  assert.equal(
    (await post(f.baseUrl + 'consultation-mcp/rooms_wait', token, { consultationId: original.consultationId }))
      .status,
    401
  );
  assert.equal((await post(f.baseUrl + 'mcp/room_context', f.grant.token, {})).status, 401);

  await f.runtime.close();
  const { baseUrl } = await f.runtime.start();
  const recovered = rpcClient(baseUrl, f.grant.token);
  t.after(() => recovered.close());
  const replay = await call(recovered, 'rooms_consult', request);
  assert.equal(replay.consultationId, original.consultationId);
  assert.equal(replay.roomId, original.roomId);
  await f.runtime.consultations.tick();
  const running = await call(recovered, 'rooms_wait', { consultationId: original.consultationId, timeoutMs: 0 });
  assert.ok(running.agendaId);
  const auth = await operator(baseUrl, 'operator-test-token');
  const amend = await fetch(baseUrl + `api/rooms/${original.roomId}/agendas/${running.agendaId}/supplement`, {
    method: 'POST',
    headers: auth.headers,
    body: JSON.stringify({ body: 'Also check an interrupted response.' })
  });
  assert.equal(amend.status, 200);
  const updated = await call(recovered, 'rooms_wait', {
    consultationId: original.consultationId,
    afterCursor: running.cursor,
    timeoutMs: 0
  });
  assert.equal(updated.revision, running.revision + 1);
  assert.ok(updated.cursor > running.cursor);

  // Advance the persisted deadline without sleeping or forging a final conclusion.
  f.runtime.store.db
    .prepare("UPDATE agendas SET updated_at='2000-01-01T00:00:00.000Z' WHERE id=?")
    .run(running.agendaId);
  await f.runtime.debates.tick(original.roomId);
  const final = await call(recovered, 'rooms_wait', {
    consultationId: original.consultationId,
    afterCursor: updated.cursor,
    timeoutMs: 0
  });
  assert.equal(final.state, 'finished');
  assert.equal(final.outcome, 'limit_reached');
  assert.equal(final.partial, true);
  assert.deepEqual(new Set(final.missingParticipants), new Set([f.one.id, f.two.id]));
  assert.equal(final.userApprovedRevision, null);

  const revoke = await fetch(baseUrl + `api/consultation-grants/${f.grant.grant.id}/revoke`, {
    method: 'POST',
    headers: auth.headers,
    body: '{}'
  });
  assert.equal(revoke.status, 200);
  const denied = await recovered.call('tools/call', {
    name: 'rooms_wait',
    arguments: { consultationId: original.consultationId, timeoutMs: 0 }
  });
  assert.equal(denied.result.isError, true);
  assert.equal(content(denied).code, 'invalid_grant');
});

test('two explicit agreements produce the same consensus and revision in the caller and GUI', async (t) => {
  const f = await fixture(t, { stance: 'agree' });
  const request = {
    workspaceRef: 'work',
    requestKey: 'consensus',
    title: 'Review re-entry',
    question: 'Can both reviewers verify the recorded operation?',
    participants: [f.one, f.two].map((peer) => ({ kind: 'existing', candidateRef: peer.id }))
  };
  const created = content(await f.client.call('tools/call', { name: 'rooms_consult', arguments: request }));
  f.setRoom(created.roomId);
  await progress(f.runtime, created.roomId);
  const result = content(
    await f.client.call('tools/call', {
      name: 'rooms_wait',
      arguments: { consultationId: created.consultationId, timeoutMs: 0 }
    })
  );
  const gui = await (
    await fetch(f.baseUrl + 'api/rooms/' + created.roomId + '/agendas/' + result.agendaId, {
      headers: f.auth.headers
    })
  ).json();
  assert.equal(result.outcome, 'consensus');
  assert.equal(result.outcome, gui.outcome);
  assert.equal(result.conclusion, gui.current_conclusion);
  assert.equal(result.revision, gui.revision);
  assert.equal(result.reviews.length, 2);
  assert.ok(result.reviews.every((r) => r.stance === 'agree'));
  assert.deepEqual(result.missingParticipants, []);
  assert.ok(result.sources.every((source) => source.id && source.excerpt));
});
