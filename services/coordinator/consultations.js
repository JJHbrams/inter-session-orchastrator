import { createHash, randomUUID } from 'node:crypto';
import { codexCwdKey } from '../../adapters/codex/thread-identity.js';
import { eligibleConsultationSessions } from './consultation-grants.js';
import { consultationTools, validateConsultationInput } from '../../packages/contracts/consultation-tools.js';

const timestamp = () => new Date().toISOString();
const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const terminal = new Set(['finished', 'failed', 'cancelled']);
const issue = (code, message) => Object.assign(new Error(message), { code });
const consultSchema = consultationTools.find((tool) => tool.name === 'rooms_consult').inputSchema;

export class Consultations {
  constructor({ store, chairs, debates, baseUrl, canStart = () => true }) {
    Object.assign(this, { store, chairs, debates, baseUrl, canStart });
    this.db = store.db;
    this.startingChairs = new Set();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS consultations(
        id TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES consultation_grants(id),
        request_key TEXT NOT NULL, input_hash TEXT NOT NULL, request_json TEXT NOT NULL,
        room_id TEXT NOT NULL UNIQUE REFERENCES rooms(id), agenda_id TEXT UNIQUE REFERENCES agendas(id),
        state TEXT NOT NULL, reason TEXT, snapshot_hash TEXT, cursor INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, UNIQUE(grant_id,request_key)
      );
      CREATE TABLE IF NOT EXISTS consultation_slots(
        consultation_id TEXT NOT NULL REFERENCES consultations(id), ordinal INTEGER NOT NULL,
        session_id TEXT NOT NULL REFERENCES sessions(id), membership_id TEXT NOT NULL REFERENCES memberships(id),
        role TEXT NOT NULL, PRIMARY KEY(consultation_id,ordinal), UNIQUE(consultation_id,session_id)
      );
      CREATE INDEX IF NOT EXISTS consultation_active ON consultations(state,grant_id);
      CREATE INDEX IF NOT EXISTS consultation_member ON consultation_slots(membership_id);
      CREATE TRIGGER IF NOT EXISTS consultation_room_change AFTER UPDATE OF paused_at,archived_at ON rooms
        WHEN OLD.paused_at IS NOT NEW.paused_at OR OLD.archived_at IS NOT NEW.archived_at
        BEGIN UPDATE consultations SET cursor=cursor+1 WHERE room_id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS consultation_agenda_change AFTER UPDATE OF phase,revision,outcome,current_conclusion ON agendas
        WHEN OLD.phase<>NEW.phase OR OLD.revision<>NEW.revision OR OLD.outcome IS NOT NEW.outcome
          OR OLD.current_conclusion IS NOT NEW.current_conclusion
        BEGIN UPDATE consultations SET cursor=cursor+1 WHERE agenda_id=NEW.id; END;
    `);
  }

  allowedSessions(grant) {
    const ids = new Set(grant.sessionIds);
    const workspace = codexCwdKey(grant.cwd);
    return new Map(
      eligibleConsultationSessions(this.store, grant.sessionIds)
        .filter((session) => ids.has(session.id) && codexCwdKey(session.cwd) === workspace)
        .map((session) => [session.id, session])
    );
  }

  busy(sessionId) {
    return (
      !!this.db
        .prepare(
          `SELECT unresolved_delivery_id FROM writers WHERE session_id=?
      AND unresolved_delivery_id IS NOT NULL`
        )
        .get(sessionId) || !!this.db.prepare('SELECT 1 FROM session_controls WHERE session_id=?').get(sessionId)
    );
  }

  candidates(grant, { workspaceRef, provider, query = '', offset = 0, limit = 50 }) {
    if (workspaceRef !== grant.workspaceRef) throw issue('forbidden', 'Workspace is outside this grant');
    const matches = [];
    for (const session of this.allowedSessions(grant).values()) {
      if (provider && session.provider !== provider) continue;
      const alias = session.alias || session.displayName || session.nativeId;
      if (!`${alias} ${session.displayName ?? ''} ${session.provider}`.toLowerCase().includes(query.toLowerCase()))
        continue;
      const busy = this.busy(session.id);
      matches.push({
        candidateRef: session.id,
        alias,
        provider: session.provider,
        ready: !busy,
        reason: busy ? 'session_busy' : null
      });
    }
    return {
      workspaceRef,
      candidates: matches.slice(offset, offset + limit),
      offset,
      limit,
      total: matches.length
    };
  }

  normalize(grant, input) {
    validateConsultationInput(consultSchema, input);
    if (input.workspaceRef !== grant.workspaceRef) throw issue('forbidden', 'Workspace is outside this grant');
    const participants = input.participants.map((p) => ({
      candidateRef: p.candidateRef,
      role: (p.role || '').trim()
    }));
    if (new Set(participants.map((p) => p.candidateRef)).size !== participants.length)
      throw issue('invalid_input', 'Duplicate candidate');
    const roundBudget = input.roundBudget ?? grant.roundBudget,
      requestBudget = input.requestBudget ?? grant.requestBudget;
    if (
      participants.length > grant.maxParticipants ||
      roundBudget > grant.roundBudget ||
      requestBudget > grant.requestBudget
    ) {
      throw issue('quota_exceeded', 'Consultation exceeds the granted limits');
    }
    return {
      title: input.title.trim(),
      question: input.question.trim(),
      participants,
      completionCriteria: (input.completionCriteria || []).map((value) => value.trim()),
      materials: (input.materials || []).map((m) => ({ title: m.title.trim(), body: m.body.trim() })),
      roundBudget,
      requestBudget
    };
  }

  consult(grant, input) {
    const request = this.normalize(grant, input),
      key = input.requestKey.trim(),
      hash = fingerprint(request);
    const id = this.store.tx(() => {
      const old = this.db
        .prepare('SELECT id,input_hash FROM consultations WHERE grant_id=? AND request_key=?')
        .get(grant.id, key);
      if (old) {
        if (old.input_hash !== hash)
          throw issue('request_conflict', 'This request key already identifies different inputs');
        return old.id;
      }
      if (!this.canStart()) throw issue('UPDATE_BUSY', 'Coordinator is pausing new work');
      const count = this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM consultations WHERE grant_id=? AND state NOT IN ('finished','failed','cancelled')"
        )
        .get(grant.id).n;
      if (count >= grant.maxConcurrent) throw issue('quota_exceeded', 'Concurrent consultation limit reached');
      const allowed = this.allowedSessions(grant);
      if (request.participants.some((p) => !allowed.has(p.candidateRef)))
        throw issue('forbidden', 'One or more selected candidates are unavailable');
      const id = randomUUID(),
        room = this.store.createRoom(request.title.slice(0, 120), null, grant.cwd);
      this.db
        .prepare(
          `INSERT INTO consultations(id,grant_id,request_key,input_hash,request_json,room_id,state,created_at)
        VALUES(?,?,?,?,?,?,'preparing',?)`
        )
        .run(id, grant.id, key, hash, JSON.stringify(request), room.id, timestamp());
      const add = this.db.prepare(
        'INSERT INTO consultation_slots(consultation_id,ordinal,session_id,membership_id,role) VALUES(?,?,?,?,?)'
      );
      for (const [ordinal, peer] of request.participants.entries()) {
        const member = this.store.join(room.id, peer.candidateRef, false, { toolApproval: 'room' });
        this.db.prepare('UPDATE memberships SET automatic_input=1 WHERE id=?').run(member.id);
        add.run(id, ordinal, peer.candidateRef, member.id, peer.role);
      }
      this.store.event(room.id, 'consultation.created', { consultationId: id });
      return id;
    });
    return this.snapshot(grant, id);
  }

  slots(id) {
    return this.db
      .prepare(
        `SELECT p.session_id,p.membership_id,p.role,m.left_at,m.read_only,m.automatic_input,
      coalesce(s.alias,s.display_name,s.native_id) AS alias FROM consultation_slots p
      JOIN memberships m ON m.id=p.membership_id JOIN sessions s ON s.id=p.session_id
      WHERE p.consultation_id=? ORDER BY p.ordinal`
      )
      .all(id);
  }

  project(row) {
    const room = this.db.prepare('SELECT paused_at,archived_at FROM rooms WHERE id=?').get(row.room_id);
    const agenda = row.agenda_id ? this.debates.get(row.room_id, row.agenda_id) : null;
    const slots = this.slots(row.id);
    const reviews = (agenda?.reviews || [])
      .filter((r) => r.conclusion_revision === agenda.revision)
      .map((r) => ({
        membershipId: r.membership_id,
        messageId: r.reply_message_id,
        candidateRef: slots.find((s) => s.membership_id === r.membership_id)?.session_id,
        stance: r.stance,
        body: r.body,
        sourceIds: r.sourceIds,
        attachmentIds: r.attachmentIds,
        actionableCorrection: r.actionableCorrection ?? null
      }));
    let state = row.state,
      reason = row.reason;
    if (agenda?.phase === 'completed') {
      state = 'finished';
      reason = null;
    } else if (agenda?.phase === 'cancelled') {
      state = 'cancelled';
      reason = 'agenda_cancelled';
    } else if (!terminal.has(state) && (room.paused_at || room.archived_at)) {
      state = agenda ? 'paused' : 'blocked';
      reason = room.paused_at ? 'room_paused' : 'room_archived';
    } else if (agenda) {
      state = agenda.phase === 'paused' ? 'paused' : 'running';
      reason = state === 'paused' ? 'agenda_paused' : null;
    } else if (reason === 'room_paused' || reason === 'room_archived') {
      state = 'preparing';
      reason = null;
    }
    const reviewed = new Set(reviews.map((r) => r.membershipId));
    const sourceIds = new Set(reviews.flatMap((r) => r.sourceIds));
    for (const review of reviews) if (review.messageId) sourceIds.add(review.messageId);
    for (const argument of agenda?.arguments || []) sourceIds.add(argument.id);
    const message = this.db.prepare('SELECT id,body,sender_session_id FROM messages WHERE room_id=? AND id=?');
    const sources = [];
    for (const id of sourceIds) {
      const m = message.get(row.room_id, id);
      if (m)
        sources.push({
          id: m.id,
          candidateRef: m.sender_session_id,
          excerpt: m.body.slice(0, 480),
          attachmentIds: this.store.messageAttachments(m.id).map((a) => a.id)
        });
    }
    return {
      state,
      reason,
      phase: agenda?.phase ?? null,
      revision: agenda?.revision ?? null,
      outcome: agenda?.outcome ?? null,
      conclusion: agenda?.current_conclusion ?? null,
      partial: !!agenda && (agenda.phase !== 'completed' || !['consensus', 'qualified'].includes(agenda.outcome)),
      reviews,
      sources,
      missingParticipants: slots.filter((s) => !reviewed.has(s.membership_id)).map((s) => s.session_id),
      userApprovedRevision: agenda?.notices.some((n) => n.revision === agenda.revision) ? agenda.revision : null,
      slots: slots.map((s) => ({
        candidateRef: s.session_id,
        membershipId: s.membership_id,
        alias: s.alias,
        role: s.role
      }))
    };
  }

  refresh(row) {
    const projection = this.project(row),
      marker = fingerprint([row.agenda_id, projection]);
    let cursor = row.cursor;
    if (row.snapshot_hash !== marker) {
      cursor = this.db
        .prepare('UPDATE consultations SET state=?,reason=?,snapshot_hash=?,cursor=cursor+1 WHERE id=? RETURNING cursor')
        .get(projection.state, projection.reason, marker, row.id).cursor;
    }
    return { ...projection, cursor };
  }

  snapshot(grant, id) {
    return this.store.tx(() => {
      const row = this.db.prepare('SELECT * FROM consultations WHERE id=? AND grant_id=?').get(id, grant.id);
      if (!row) throw issue('not_found', 'Consultation not found');
      const roomUrl = this.baseUrl().replace(/\/$/, '') + '/#room=' + encodeURIComponent(row.room_id);
      return {
        consultationId: id,
        roomId: row.room_id,
        agendaId: row.agenda_id,
        roomUrl,
        agendaUrl: row.agenda_id ? roomUrl + '&agenda=' + encodeURIComponent(row.agenda_id) : null,
        ...this.refresh(row)
      };
    });
  }

  roomInfo(roomId) {
    const row = this.db.prepare('SELECT * FROM consultations WHERE room_id=?').get(roomId);
    if (!row) return null;
    const { state, reason } = this.refresh(row);
    return {
      consultationId: row.id,
      workspaceRef: this.db.prepare('SELECT workspace_ref FROM consultation_grants WHERE id=?').get(row.grant_id)
        ?.workspace_ref,
      state,
      reason,
      agendaId: row.agenda_id
    };
  }

  cancel(roomId) {
    return this.store.tx(() => {
      const row = this.db.prepare('SELECT * FROM consultations WHERE room_id=?').get(roomId);
      if (!row) throw issue('not_found', 'Consultation not found');
      if (!terminal.has(this.refresh(row).state)) {
        if (row.agenda_id) this.debates.action(roomId, row.agenda_id, 'cancel');
        this.setState(row.id, 'cancelled', 'operator_cancelled');
        this.store.event(roomId, 'consultation.cancelled', { consultationId: row.id });
      }
      return this.roomInfo(roomId);
    });
  }

  setState(id, state, reason) {
    this.db
      .prepare(`UPDATE consultations SET state=?,reason=? WHERE id=?
        AND state NOT IN ('finished','failed','cancelled') AND (state<>? OR reason IS NOT ?)`)
      .run(state, reason, id, state, reason);
  }

  dispatchPermission(delivery) {
    const owned = this.db
      .prepare(
        `SELECT c.id FROM consultation_slots s JOIN consultations c ON c.id=s.consultation_id
      JOIN agenda_messages a ON a.agenda_id=c.agenda_id WHERE s.membership_id=? AND a.message_id=?`
      )
      .get(delivery.membership_id, delivery.message_id);
    if (!owned) return true;
    return eligibleConsultationSessions(this.store, [delivery.session_id]).length === 1;
  }

  startAgenda(row, slots) {
    const request = JSON.parse(row.request_json);
    this.store.tx(() => {
      const materialIds = request.materials.map(
        (material, index) =>
          this.debates.knowledge.add(row.room_id, {
            kind: 'source',
            ...material,
            requestKey: `consult:${row.id}:material:${index}`
          }).id
      );
      const goal = slots
        .filter((s) => s.role)
        .map((s) => `${s.alias} [${s.membership_id}]: ${s.role}`)
        .join('\n');
      const agenda = this.debates.create(row.room_id, {
        title: request.title,
        body: request.question,
        goal,
        materialIds,
        completionCriteria: request.completionCriteria,
        targetMembershipIds: slots.map((s) => s.membership_id),
        roundBudget: request.roundBudget,
        requestBudget: request.requestBudget,
        requestKey: 'consultation:' + row.id
      });
      this.db
        .prepare("UPDATE consultations SET agenda_id=?,state='running',reason=NULL WHERE id=?")
        .run(agenda.id, row.id);
    });
  }

  async prepare(row) {
    if (!this.canStart()) return;
    const room = this.db.prepare('SELECT cwd,paused_at,archived_at FROM rooms WHERE id=?').get(row.room_id);
    if (room.paused_at || room.archived_at) return;
    const peers = this.slots(row.id);
    const allowed = this.allowedSessions({ cwd: room.cwd, sessionIds: peers.map((s) => s.session_id) });
    const blocked = peers.find(
      (s) =>
        s.left_at || s.read_only || !s.automatic_input || !allowed.has(s.session_id) || this.busy(s.session_id)
    );
    if (blocked) {
      this.setState(row.id, 'blocked', 'waiting_for_participant:' + blocked.session_id);
      return;
    }
    let chair = this.store.chair(row.room_id);
    if (!chair) {
      // ChairCoordinator durably records native identity before launching the provider.
      if (this.startingChairs.has(row.id)) return;
      this.startingChairs.add(row.id);
      this.setState(row.id, 'preparing', 'initializing_chair');
      try {
        chair = await this.chairs.create(row.room_id);
      } finally {
        this.startingChairs.delete(row.id);
      }
      // State may have changed in the GUI or provider while the chair was starting.
      const fresh = this.db.prepare('SELECT * FROM consultations WHERE id=?').get(row.id);
      if (fresh.agenda_id || terminal.has(fresh.state)) return;
      if (chair?.status === 'ready') return this.prepare(fresh);
    }
    if (chair?.status === 'failed') {
      this.setState(row.id, 'failed', chair.error || 'chair_failed');
      return;
    }
    if (chair?.status !== 'ready') {
      this.setState(
        row.id,
        this.startingChairs.has(row.id) ? 'preparing' : 'blocked',
        'chair_initialization_pending'
      );
      return;
    }
    this.startAgenda(row, peers);
  }

  async tick() {
    const rows = this.db
      .prepare("SELECT * FROM consultations WHERE state NOT IN ('finished','failed','cancelled')")
      .all();
    await Promise.all(
      rows.map(async (row) => {
        try {
          if (!row.agenda_id) await this.prepare(row);
          else this.refresh(row);
        } catch (error) {
          this.setState(row.id, 'failed', error.message || 'consultation_failed');
        }
      })
    );
  }
}
