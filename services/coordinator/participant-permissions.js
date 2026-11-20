import {randomUUID} from 'node:crypto';

// A decision is valid only while the same Claude subprocess is waiting for it.
// Never persist tool arguments or revive a pending approval after a restart.
export class ParticipantPermissions {
  constructor(resolveDelivery, {timeoutMs = 10 * 60_000} = {}) {
    this.resolveDelivery = resolveDelivery;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.closed = false;
  }

  request(request) {
    const {signal, toolName, input} = request;
    if (this.closed || signal?.aborted || !toolName || !input || Array.isArray(input) ||
        typeof input !== 'object' || Buffer.byteLength(JSON.stringify(input)) > 65536) return false;
    const owner = this.resolveDelivery(request);
    if (!owner) return false;
    const id = randomUUID();
    const expiresAt = Date.now() + this.timeoutMs;
    const prompt = {id, sessionId:owner.sessionId, cwd:owner.cwd, toolName, input, expiresAt:new Date(expiresAt).toISOString()};
    return new Promise(resolve => {
      const finish = allow => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(allow);
      };
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, {roomId:owner.roomId, request, prompt, expiresAt, finish});
      signal?.addEventListener('abort', cancel, {once:true});
    });
  }

  forRoom(roomId) {
    return Array.from(this.pending.values()).filter(p => p.roomId === roomId).map(p => p.prompt);
  }

  decide(roomId, id, allow) {
    const pending = this.pending.get(id);
    if (!pending || pending.roomId !== roomId || typeof allow !== 'boolean') return false;
    if (allow && (Date.now() >= pending.expiresAt || this.resolveDelivery(pending.request)?.roomId !== roomId)) {
      pending.finish(false);
      return false;
    }
    pending.finish(allow);
    return true;
  }

  close() {
    this.closed = true;
    for (const p of this.pending.values()) p.finish(false);
  }
}

export function permissionOwner(store, {requestId, operationId, sessionId}) {
  const row = store.db.prepare(`
    SELECT d.id, mb.room_id AS roomId, s.id AS sessionId, s.cwd
    FROM participant_dispatches p JOIN deliveries d ON d.id=p.delivery_id
    JOIN memberships mb ON mb.id=d.membership_id JOIN sessions s ON s.id=mb.session_id
    JOIN bindings b ON b.id=d.binding_id JOIN writers w ON w.session_id=s.id
    JOIN attempts a ON a.id=p.attempt_id AND a.delivery_id=d.id AND a.fence=w.fence
    WHERE p.host_request_id=? AND s.native_id=? AND s.provider='claude'
      AND json_extract(p.receipt_json,'$.operationId')=?
      AND json_extract(b.capabilities,'$.transport')='claude-direct'
      AND json_extract(b.capabilities,'$.automaticInput')=1
      AND w.unresolved_delivery_id=d.id AND d.state IN ('submitting','accepted','running')
  `).get(requestId, sessionId, operationId);
  if (!row) return null;
  try { store.dispatchEligibility(row.id); } catch { return null; }
  return row;
}
