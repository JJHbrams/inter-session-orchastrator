import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { validateWorkspace } from './workspace.js';
import { codexCwdKey } from '../../adapters/codex/thread-identity.js';

const now = () => new Date().toISOString();
const tokenHash = (token) => createHash('sha256').update(token).digest('hex');
const opaqueToken = () => randomBytes(32).toString('base64url');
const text = (value, name, max = 300) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw Error(`invalid ${name}`);
  return value.trim();
};
const bounded = (value, name, min, max) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max)
    throw Error(`${name} must be an integer from ${min} to ${max}`);
  return number;
};

// A copied consultation membership can never establish its own eligibility.
export function eligibleConsultationSessions(store, sessionIds = null) {
  const consultationsExist = store.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='consultations'")
    .get();
  const excludeCopiedMemberships = consultationsExist
    ? 'AND NOT EXISTS(SELECT 1 FROM consultations c WHERE c.room_id=m.room_id)'
    : '';
  const rows = store.db
    .prepare(
      `SELECT DISTINCT s.id,s.provider,s.host,s.native_id,s.cwd,s.profile,s.display_name,s.alias,
      b.id AS binding_id,b.verified_at
    FROM sessions s JOIN bindings b ON b.session_id=s.id AND b.active=1
    JOIN memberships m ON m.session_id=s.id
    WHERE s.provider IN ('codex','claude') AND b.verified_at IS NOT NULL AND b.mode<>'read_only'
      AND b.handle IS NOT NULL AND b.incarnation IS NOT NULL
      AND m.left_at IS NULL AND m.read_only=0 AND m.role<>'chair' ${excludeCopiedMemberships}
      AND NOT EXISTS(SELECT 1 FROM memberships chair WHERE chair.session_id=s.id AND chair.role='chair' AND chair.left_at IS NULL)
      AND json_extract(b.capabilities,'$.followup')=1
      AND (CASE WHEN json_extract(b.capabilities,'$.transport')='codex-direct'
           THEN coalesce(m.automatic_input,json_extract(b.capabilities,'$.automaticInput'))
           ELSE json_extract(b.capabilities,'$.automaticInput') END)=1
      ${sessionIds ? 'AND s.id IN (SELECT value FROM json_each(?))' : ''}
    ORDER BY coalesce(s.alias,s.display_name,s.native_id),s.id`
    )
    .all(...(sessionIds ? [JSON.stringify(sessionIds)] : []));
  const sessions = [];
  for (const row of rows) {
    let cwd;
    try {
      cwd = validateWorkspace(row.cwd);
    } catch {
      continue;
    } // Historical workspace may have moved.
    sessions.push({
      id: row.id,
      provider: row.provider,
      host: row.host,
      nativeId: row.native_id,
      cwd,
      profile: row.profile,
      displayName: row.display_name,
      alias: row.alias,
      bindingId: row.binding_id,
      verifiedAt: row.verified_at
    });
  }
  return sessions;
}

export class ConsultationGrants {
  constructor(store) {
    this.store = store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS consultation_grants(
      id TEXT PRIMARY KEY,token_hash TEXT UNIQUE NOT NULL,workspace_ref TEXT NOT NULL,cwd TEXT NOT NULL,
      max_participants INTEGER NOT NULL,max_concurrent INTEGER NOT NULL,round_budget INTEGER NOT NULL,
      request_budget INTEGER NOT NULL,created_at TEXT NOT NULL,revoked_at TEXT
    );
    CREATE TABLE IF NOT EXISTS consultation_grant_sessions(
      grant_id TEXT NOT NULL REFERENCES consultation_grants(id),session_id TEXT NOT NULL REFERENCES sessions(id),
      PRIMARY KEY(grant_id,session_id));`);
  }
  options() {
    return { sessions: eligibleConsultationSessions(this.store) };
  }
  list() {
    return {
      grants: this.store.db
        .prepare(
          `SELECT g.*,group_concat(gs.session_id) AS session_ids
      FROM consultation_grants g LEFT JOIN consultation_grant_sessions gs ON gs.grant_id=g.id
      GROUP BY g.id ORDER BY g.created_at DESC`
        )
        .all()
        .map((row) => this.publicGrant(row))
    };
  }
  publicGrant(row) {
    return {
      id: row.id,
      workspaceRef: row.workspace_ref,
      cwd: row.cwd,
      sessionIds: typeof row.session_ids === 'string' && row.session_ids ? row.session_ids.split(',') : [],
      maxParticipants: row.max_participants,
      maxConcurrent: row.max_concurrent,
      roundBudget: row.round_budget,
      requestBudget: row.request_budget,
      createdAt: row.created_at,
      revokedAt: row.revoked_at || null
    };
  }
  create(input = {}) {
    const workspaceRef = text(input.workspaceRef, 'workspaceRef', 160);
    const cwd = validateWorkspace(text(input.cwd, 'cwd', 1024));
    const sessionIds = [...new Set(Array.isArray(input.sessionIds) ? input.sessionIds : [])];
    if (!sessionIds.length || sessionIds.length > 8) throw Error('select 1 to 8 eligible sessions');
    const maxParticipants = bounded(input.maxParticipants ?? sessionIds.length, 'maxParticipants', 1, 8);
    if (maxParticipants > sessionIds.length) throw Error('maxParticipants cannot exceed selected sessions');
    const maxConcurrent = bounded(input.maxConcurrent ?? 1, 'maxConcurrent', 1, 20);
    const roundBudget = bounded(input.roundBudget ?? 3, 'roundBudget', 2, 20);
    const requestBudget = bounded(input.requestBudget ?? 20, 'requestBudget', 1, 200);
    const eligible = new Map(eligibleConsultationSessions(this.store).map((session) => [session.id, session]));
    const selected = sessionIds.map((id) => eligible.get(id));
    if (selected.some((session) => !session))
      throw Object.assign(Error('selected session is no longer verified and opted in'), { code: 'forbidden' });
    if (selected.some((session) => codexCwdKey(session.cwd) !== codexCwdKey(cwd)))
      throw Object.assign(Error('every selected session must belong to the canonical workspace cwd'), {
        code: 'forbidden'
      });
    const token = opaqueToken(),
      grant = {
        id: randomUUID(),
        token_hash: tokenHash(token),
        workspace_ref: workspaceRef,
        cwd,
        max_participants: maxParticipants,
        max_concurrent: maxConcurrent,
        round_budget: roundBudget,
        request_budget: requestBudget,
        created_at: now(),
        revoked_at: null
      };
    this.store.tx(() => {
      this.store.db
        .prepare('INSERT INTO consultation_grants VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(...Object.values(grant));
      const insert = this.store.db.prepare(
        'INSERT INTO consultation_grant_sessions(grant_id,session_id) VALUES(?,?)'
      );
      for (const sessionId of sessionIds) insert.run(grant.id, sessionId);
    });
    return { grant: this.publicGrant({ ...grant, session_ids: sessionIds.join(',') }), token };
  }
  revoke(id) {
    const result = this.store.db
      .prepare('UPDATE consultation_grants SET revoked_at=COALESCE(revoked_at,?) WHERE id=?')
      .run(now(), id);
    if (!result.changes) throw Object.assign(Error('grant not found'), { code: 'not_found' });
    const row = this.store.db
      .prepare(
        `SELECT g.*,group_concat(gs.session_id) AS session_ids FROM consultation_grants g
      LEFT JOIN consultation_grant_sessions gs ON gs.grant_id=g.id WHERE g.id=? GROUP BY g.id`
      )
      .get(id);
    return { grant: this.publicGrant(row) };
  }
  authenticate(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return null;
    const row = this.store.db
      .prepare(
        `SELECT g.*,group_concat(gs.session_id) AS session_ids FROM consultation_grants g
      LEFT JOIN consultation_grant_sessions gs ON gs.grant_id=g.id
      WHERE g.token_hash=? AND g.revoked_at IS NULL GROUP BY g.id`
      )
      .get(tokenHash(rawToken));
    if (!row) return null;
    return this.publicGrant(row);
  }
}
