const PASSIVE_STATES = new Set(['idle', 'completed']);
const BUSY_STATES = new Set(['queued', 'running', 'waiting']);
const DISCUSSION_ACTIVITIES = new Set(['delegating', 'responding', 'synthesis']);

const actorId = actor => typeof actor?.id === 'string' && actor.id ? actor.id : null;
const isChair = actor => actor?.role === 'chair';
const isParticipant = actor => actorId(actor) && actor?.kind !== 'subagent' && !isChair(actor);
const isPassive = actor => PASSIVE_STATES.has(actor?.state);
const isActiveChild = actor => actor?.kind === 'subagent' && !['completed', 'failed', 'left'].includes(actor.state);
const isDiscussionActor = actor => {
 if (!actorId(actor)) return false;
 const speaking = BUSY_STATES.has(actor.state) && DISCUSSION_ACTIVITIES.has(actor.activity);
 return (isChair(actor) && speaking) || (!isChair(actor) && actor.kind !== 'subagent' && actor.state === 'running' && actor.zone === 'table' && speaking);
};

/**
 * Tracks room-local, wall-clock lounge eligibility. Call update on every room
 * snapshot and schedule the returned deadline externally; this module owns no
 * timers and keeps no state outside this instance.
 */
export function createLoungeState({idleMs = 120000} = {}) {
 const delay = Math.max(0, Number(idleMs) || 0);
 let roomId = null;
 let quietSince = null;
 let lastNow = null;
 let discussionRevision = null;
 let discussionRevisionKnown = false;
 const passiveSince = new Map();
 const seats = new Map();

 const clear = () => {
  roomId = null;
  quietSince = null;
  lastNow = null;
  discussionRevision = null;
  discussionRevisionKnown = false;
  passiveSince.clear();
  seats.clear();
 };

 const update = (snapshot = {}, nowMs = Date.now(), blockedSlots = new Set()) => {
  const rawNow = Number(nowMs);
  const now = Number.isFinite(rawNow) ? rawNow : Date.now();
  const nextRoom = snapshot?.roomId ?? null;
  if (nextRoom !== roomId) {
   roomId = nextRoom;
   quietSince = null;
   lastNow = null;
   discussionRevision = null;
   discussionRevisionKnown = false;
   passiveSince.clear();
   seats.clear();
  }
  // A late poll must never make an eligibility deadline appear earlier.
  const effectiveNow = lastNow === null ? now : Math.max(lastNow, now);
  lastNow = effectiveNow;
  const actors = Array.isArray(snapshot?.agents) ? snapshot.agents.filter(actorId) : [];
  const present = new Set(actors.map(actorId));
  for (const id of passiveSince.keys()) if (!present.has(id)) passiveSince.delete(id);
  for (const id of seats.keys()) if (!present.has(id)) seats.delete(id);

  const revision = snapshot?.discussion?.revision ?? snapshot?.discussionRevision ?? null;
  const freshDiscussion = discussionRevisionKnown && revision !== discussionRevision;
  discussionRevision = revision;
  discussionRevisionKnown = true;
  const discussion = !!snapshot?.discussion?.active || !!snapshot?.discussionActive || freshDiscussion || actors.some(isDiscussionActor);
  if (discussion) {
   quietSince = null;
   seats.clear();
  } else if (quietSince === null) quietSince = effectiveNow;

  const candidates = [];
  for (const actor of actors) {
   const id = actorId(actor);
   const childBusy = actors.some(child => isActiveChild(child) && child.parentId === id);
   if (!isParticipant(actor) || !isPassive(actor) || childBusy || discussion) {
    passiveSince.delete(id);
    seats.delete(id);
    continue;
   }
   if (!passiveSince.has(id)) passiveSince.set(id, effectiveNow);
   candidates.push(id);
  }

  const ready = new Set(candidates.filter(id =>
   quietSince !== null && effectiveNow >= quietSince + delay && effectiveNow >= passiveSince.get(id) + delay
  ));
  for (const id of seats.keys()) if (!ready.has(id)) seats.delete(id);
  const blocked = new Set((blockedSlots && typeof blockedSlots[Symbol.iterator] === 'function' ? [...blockedSlots] : []).filter(slot => slot >= 0 && slot <= 2));
  const occupied = () => new Set(seats.values());
  const promote = () => {
   for (const sofa of [0, 1, 2]) {
    if (blocked.has(sofa) || occupied().has(sofa)) continue;
    const floor = [...seats.entries()].filter(([, slot]) => slot >= 3).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))[0];
    if (!floor) break;
    seats.set(floor[0], sofa);
   }
  };
  promote();
  for (const id of [...ready].sort()) {
   if (seats.has(id)) continue;
   const used = occupied();
   const sofa = [0, 1, 2].find(index => !blocked.has(index) && !used.has(index));
   const slot = sofa === undefined ? (() => { let index = 3; while (used.has(index)) index++; return index; })() : sofa;
   seats.set(id, slot);
  }

  const deadlines = [];
  if (!discussion && quietSince !== null) {
   for (const id of candidates) deadlines.push(Math.max(quietSince, passiveSince.get(id)) + delay);
  }
  const future = deadlines.filter(deadline => deadline > effectiveNow);
  return {seats: new Map(seats), nextDeadline: future.length ? Math.min(...future) : null};
 };

 return {update, clear};
}
