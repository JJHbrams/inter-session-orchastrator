import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../services/coordinator/store.js';
import { ChairCoordinator } from '../services/coordinator/chair.js';
import { DebateCoordinator } from '../services/coordinator/debate.js';
import { KnowledgeStore } from '../services/coordinator/knowledge.js';
import { Consultations } from '../services/coordinator/consultations.js';
import { ConsultationGrants } from '../services/coordinator/consultation-grants.js';

async function fixture(t, { chairFails = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'consultation-engine-'));
  const store = new Store(join(root, 'rooms.sqlite')),
    knowledge = new KnowledgeStore(store, { defaultRoot: join(root, 'knowledge') });
  let starts = 0;
  const chairs = new ChairCoordinator(store, {
    runner: {
      initialize: async ({ nativeId }) => {
        starts++;
        if (chairFails) throw Error('chair unavailable');
        return { nativeId, started: true, output: { speech: 'ready' } };
      },
      resume: async () => {
        throw Error('not needed by lifecycle tests');
      }
    },
    cwdForRoom: () => root
  });
  const debates = new DebateCoordinator(store, { chairs, knowledge }),
    grants = new ConsultationGrants(store);
  const add = (nativeId) =>
    store.registerSession({
      provider: 'codex',
      host: 'test',
      nativeId,
      cwd: root,
      profile: 'default',
      mode: 'live_attach',
      ownership: 'borrowed',
      handle: nativeId,
      incarnation: 'test:1',
      verified: true,
      capabilities: { followup: true, automaticInput: true, transport: 'codex-direct' }
    }).session;
  const one = add('one'),
    two = add('two'),
    source = store.createRoom('ordinary source', null, root);
  for (const session of [one, two]) {
    store.join(source.id, session.id, false);
    store.setAutomation(source.id, session.id, true);
  }
  assert.equal(grants.options().sessions.length, 2, 'ordinary opt-in sessions must remain grant eligible');
  const grant = grants.create({
    workspaceRef: 'fixture',
    cwd: root,
    sessionIds: [one.id, two.id],
    maxParticipants: 2,
    maxConcurrent: 2,
    roundBudget: 3,
    requestBudget: 8
  }).grant;
  const engine = new Consultations({ store, chairs, debates, baseUrl: () => 'http://127.0.0.1:9' });
  t.after(async () => {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, store, knowledge, chairs, debates, engine, grant, one, two, starts: () => starts };
}

const request = (f, overrides = {}) => ({
  requestKey: 'engine-' + Math.random(),
  workspaceRef: 'fixture',
  title: 'Review',
  question: 'Does this preserve the request?',
  participants: [{ kind: 'existing', candidateRef: f.one.id, role: 'implementation' }],
  ...overrides
});

test('grant restriction and paused preparation recover into a materialized agenda', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(
    f.engine
      .candidates(f.grant, { workspaceRef: 'fixture' })
      .candidates.map((x) => x.candidateRef)
      .sort(),
    [f.one.id, f.two.id].sort()
  );
  assert.throws(
    () => f.engine.consult(f.grant, request(f, { participants: [{ kind: 'existing', candidateRef: 'outside' }] })),
    /unavailable/
  );
  const created = f.engine.consult(
    f.grant,
    request(f, { materials: [{ title: 'Evidence', body: 'A bounded excerpt' }] })
  );
  f.store.pause(created.roomId, true);
  await f.engine.tick();
  assert.equal(f.engine.snapshot(f.grant, created.consultationId).state, 'blocked');
  f.store.pause(created.roomId, false);
  await f.engine.tick();
  const running = f.engine.snapshot(f.grant, created.consultationId);
  assert.ok(running.agendaId);
  assert.equal(f.starts(), 1);
  const agenda = f.debates.get(created.roomId, running.agendaId);
  assert.match(agenda.goal, /implementation/);
  assert.equal(agenda.materialRefs.length, 1);
  assert.equal(f.knowledge.read(created.roomId, agenda.materialRefs[0].id).body, 'A bounded excerpt');
});

test('active agenda pause is paused, failed chair is terminal, and recovered initialization is observed', async (t) => {
  const failed = await fixture(t, { chairFails: true }),
    first = failed.engine.consult(failed.grant, request(failed));
  await failed.engine.tick();
  await failed.engine.tick();
  assert.equal(failed.starts(), 1);
  assert.equal(failed.engine.snapshot(failed.grant, first.consultationId).state, 'failed');

  const f = await fixture(t),
    created = f.engine.consult(f.grant, request(f));
  await f.engine.tick();
  const running = f.engine.snapshot(f.grant, created.consultationId);
  f.debates.action(created.roomId, running.agendaId, 'pause');
  await f.engine.tick();
  assert.equal(f.engine.snapshot(f.grant, created.consultationId).state, 'paused');

  const recovering = await fixture(t),
    pending = recovering.engine.consult(recovering.grant, request(recovering));
  recovering.store.beginChair(pending.roomId, 'restarted-chair');
  await recovering.engine.tick();
  const blocked = recovering.engine.snapshot(recovering.grant, pending.consultationId);
  assert.equal(blocked.state, 'blocked');
  assert.equal(blocked.reason, 'chair_initialization_pending');
  assert.equal(recovering.starts(), 0, 'existing initializing chair must be reconciled, not recreated');
});

test('approval is visible before acknowledgements and advances cursor', async (t) => {
  const f = await fixture(t),
    created = f.engine.consult(f.grant, request(f));
  await f.engine.tick();
  const running = f.engine.snapshot(f.grant, created.consultationId),
    before = running.cursor;
  f.store.db
    .prepare(
      "UPDATE agendas SET phase='completed',outcome='consensus',current_conclusion='Approved conclusion' WHERE id=?"
    )
    .run(running.agendaId);
  f.debates.approve(created.roomId, running.agendaId, { revision: 1 });
  const approved = f.engine.snapshot(f.grant, created.consultationId);
  assert.equal(approved.state, 'finished');
  assert.equal(approved.userApprovedRevision, 1);
  assert.ok(approved.cursor > before);
});
