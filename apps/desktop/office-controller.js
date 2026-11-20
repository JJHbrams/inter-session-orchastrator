/** Polls once for both the room's animation and its session cards. */
export function createOfficeController({document, office, request, onSnapshot, intervalMs = 2000}) {
 let roomId = null, generation = 0, controller = null, timer = null, destroyed = false;
 const sessions = new Map();

 function schedule() {
  clearTimeout(timer);
  if (!destroyed && roomId) timer = setTimeout(refresh, intervalMs);
 }

 async function refresh() {
  if (destroyed || !roomId) return;
  if (document.hidden) { schedule(); return; }
  const expected = roomId, revision = generation;
  controller?.abort();
  const active = new AbortController();
  controller = active;
  try {
   const snapshot = await request(`/api/rooms/${encodeURIComponent(expected)}/office`, {signal: active.signal});
   if (destroyed || active.signal.aborted || revision !== generation || snapshot.roomId !== expected) return;
   // The scene rejects older observations for a stable session. Index the same accepted values.
   const accepted = office.setSnapshot(snapshot) ?? snapshot;
   sessions.clear();
   for (const agent of accepted.agents || []) {
    if (agent.kind === 'session' && agent.sessionId) sessions.set(agent.sessionId, agent);
   }
   office.setConnection(true);
   onSnapshot?.();
  } catch (error) {
   if (!destroyed && !active.signal.aborted && revision === generation && error.name !== 'AbortError') office.setConnection(false);
  } finally {
   if (controller === active) controller = null;
   if (!destroyed && revision === generation && !active.signal.aborted) schedule();
  }
 }

 const visible = () => { if (!document.hidden) { clearTimeout(timer); refresh(); } };
 document.addEventListener('visibilitychange', visible);
 return {
  agentFor(expectedRoom, member) {
   if (roomId !== expectedRoom || member.left_at) return undefined;
   const agent = sessions.get(member.session_id);
   return agent?.membershipId === member.id ? agent : undefined;
  },
  setRoom(id) {
   if (id === roomId) return;
   generation++;
   controller?.abort();
   controller = null;
   clearTimeout(timer);
   sessions.clear();
   roomId = id || null;
   office.setRoom(roomId);
   if (roomId) refresh();
  },
  refresh,
  destroy() {
   destroyed = true;
   generation++;
   controller?.abort();
   clearTimeout(timer);
   sessions.clear();
   document.removeEventListener('visibilitychange', visible);
  }
 };
}
