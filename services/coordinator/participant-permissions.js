import {randomUUID} from 'node:crypto';
import {nativePermissionSuggestion,repeatedApproval} from './repeated-approval.js';

const messages = {
  permission_request_invalid:'도구 승인 요청을 확인하지 못해 실행하지 않았어.',
  permission_owner_unavailable:'원래 작업과의 연결을 확인할 수 없어 승인 카드를 표시하지 못했어.',
  permission_policy_declined:'이 토론장의 도구 승인이 거부되어 실행하지 않았어.',
  permission_operator_denied:'운영자가 이 도구 실행을 거부했어.',
  permission_owner_changed:'승인 대기 중 작업 상태가 바뀌어 실행하지 않았어.',
  permission_timeout:'도구 승인 시간이 만료되어 실행하지 않았어.',
  permission_shutdown:'Session Rooms 종료로 도구 실행을 거부했어.',
  permission_cancelled:'도구 승인 요청이 취소되어 실행하지 않았어.'
};
const deny = reasonCode => ({approved:false, reasonCode, message:messages[reasonCode]});

// A decision is valid only while the requesting provider process is waiting for it.
// Never persist tool arguments or revive a pending approval after a restart.
export class ParticipantPermissions {
  constructor(resolveDelivery, {timeoutMs = 10 * 60_000} = {}) {
    this.resolveDelivery = resolveDelivery;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.remembered = new Set();
    this.closed = false;
  }

  request(request) {
    const {signal, toolName, input} = request;
    if (this.closed) return deny('permission_shutdown');
    if (signal?.aborted) return deny('permission_cancelled');
    if (!toolName || !input || Array.isArray(input) || typeof input !== 'object' ||
        Buffer.byteLength(JSON.stringify(input)) > 65536) return deny('permission_request_invalid');
    const owner = this.resolveDelivery(request);
    if (!owner) return deny('permission_owner_unavailable');
    const approval = owner.effective_tool_approval ?? owner.tool_approval ?? 'inherit';
    if (approval === 'decline') return deny('permission_policy_declined');
    // Native auto is configured before dispatch.  If the provider still asks this
    // bridge, it deliberately delegated this exact escalation to the operator.
    // Never turn a room preference into a blanket host-side approval.
    const nativeSession = request.provider === 'codex' && request.nativeSessionOption === true;
    const nativeRule = nativePermissionSuggestion(request);
    const repeat = nativeSession ? null : repeatedApproval(request, owner);
    if (repeat && this.remembered.has(repeat.key)) return true;
    const id = randomUUID();
    const expiresAt = Date.now() + this.timeoutMs;
    const prompt = {id, sessionId:owner.sessionId, cwd:owner.cwd, toolName, input, expiresAt:new Date(expiresAt).toISOString(), ...(nativeSession && {nativeSessionOption:true}), ...(nativeRule && {nativeRuleOption:{toolName:nativeRule.toolName,ruleContent:nativeRule.ruleContent,destination:nativeRule.destination,label:nativeRule.label}}), ...(repeat && {repeatLabel:repeat.label})};
    return new Promise(resolve => {
      const finish = allow => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(allow);
      };
      const cancel = () => finish(deny('permission_cancelled'));
      const timer = setTimeout(() => finish(deny('permission_timeout')), this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, {roomId:owner.roomId, request, prompt, expiresAt, repeat, finish});
      signal?.addEventListener('abort', cancel, {once:true});
    });
  }

  forRoom(roomId) {
    return Array.from(this.pending.values()).filter(p => p.roomId === roomId).map(p => p.prompt);
  }

  decide(roomId, id, allow, scope='once') {
    const pending = this.pending.get(id);
    if (!pending || pending.roomId !== roomId || typeof allow !== 'boolean') return false;
    if (!['once','same-command','native-session','native-rule'].includes(scope)) return false;
    if (scope==='same-command' && (!allow || !pending.repeat)) return false;
    if (scope==='native-session' && (!allow || !pending.prompt.nativeSessionOption)) return false;
    if (scope==='native-rule' && (!allow || !pending.prompt.nativeRuleOption)) return false;
    if (Date.now() >= pending.expiresAt) {
      pending.finish(deny('permission_timeout'));
      return false;
    }
    const owner = allow && this.resolveDelivery(pending.request);
    if (allow && (owner?.roomId !== roomId || owner.sessionId !== pending.prompt.sessionId || owner.cwd !== pending.prompt.cwd)) {
      pending.finish(deny('permission_owner_changed'));
      return false;
    }
    if (allow && (owner.effective_tool_approval ?? owner.tool_approval ?? 'inherit') === 'decline') {
      pending.finish(deny('permission_policy_declined'));
      return false;
    }
    if (scope === 'same-command') {
      if (this.remembered.size >= 256) this.remembered.delete(this.remembered.values().next().value);
      this.remembered.add(pending.repeat.key);
    }
    if (scope==='native-session') pending.finish({approved:true,scope});
    else if (scope==='native-rule') {
      const suggestion=nativePermissionSuggestion(pending.request);
      if (!suggestion) { pending.finish(deny('permission_request_invalid')); return false; }
      pending.finish({approved:true,scope,updatedPermissions:[suggestion.update]});
    } else pending.finish(allow ? true : deny('permission_operator_denied'));
    return true;
  }

  close() {
    this.closed = true;
    this.remembered.clear();
    for (const p of this.pending.values()) p.finish(deny('permission_shutdown'));
  }
}

export function permissionOwner(store, {requestId, operationId, sessionId, provider='claude'}) {
  if (provider!=='claude' && provider!=='codex') return null;
  const row = store.db.prepare(`
    SELECT d.id, mb.room_id AS roomId, mb.tool_approval,
      COALESCE(d.tool_approval,CASE WHEN mb.tool_approval IS NULL OR mb.tool_approval='room' THEN r.tool_approval ELSE mb.tool_approval END) AS effective_tool_approval,
      s.id AS sessionId, s.cwd
    FROM participant_dispatches p JOIN deliveries d ON d.id=p.delivery_id
    JOIN memberships mb ON mb.id=d.membership_id JOIN rooms r ON r.id=mb.room_id JOIN sessions s ON s.id=mb.session_id
    JOIN bindings b ON b.id=d.binding_id JOIN writers w ON w.session_id=s.id
    JOIN attempts a ON a.id=p.attempt_id AND a.delivery_id=d.id AND a.fence=w.fence
    WHERE p.host_request_id=? AND s.native_id=? AND s.provider=?
      AND json_extract(p.receipt_json,'$.operationId')=?
      AND json_extract(b.capabilities,'$.transport')=?
      AND json_extract(p.receipt_json,'$.transport')=json_extract(b.capabilities,'$.transport')
      AND CASE WHEN s.provider='codex'
        THEN COALESCE(mb.automatic_input,json_extract(b.capabilities,'$.automaticInput'))
        ELSE json_extract(b.capabilities,'$.automaticInput') END=1
      AND w.unresolved_delivery_id=d.id AND d.state IN ('submitting','accepted','running')
  `).get(requestId, sessionId, provider, operationId, provider+'-direct');
  if (!row) return null;
  try { store.dispatchEligibility(row.id); } catch { return null; }
  return row;
}
