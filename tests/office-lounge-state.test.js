import test from 'node:test';
import assert from 'node:assert/strict';
import {createLoungeState} from '../apps/desktop/office-lounge-state.js';

const member = (id, state = 'idle', extra = {}) => ({id, kind: 'session', role: 'participant', state, activity: 'none', ...extra});
const chair = (state = 'idle', extra = {}) => member('chair', state, {role: 'chair', ...extra});
const snapshot = (agents, roomId = 'room-a') => ({roomId, agents});

test('three stable sofa seats appear only after 120 seconds of uninterrupted quiet passive participation', () => {
 const lounge = createLoungeState(), people = [member('bravo'), member('alpha'), member('charlie')];
 assert.deepEqual([...lounge.update(snapshot(people), 0).seats], []);
 assert.equal(lounge.update(snapshot([...people].reverse()), 119999).nextDeadline, 120000);
 const ready = lounge.update(snapshot([...people].reverse()), 120000);
 assert.deepEqual([...ready.seats], [['alpha', 0], ['bravo', 1], ['charlie', 2]]);
 assert.equal(ready.nextDeadline, null);
 assert.deepEqual([...lounge.update(snapshot(people), 121000).seats], [['alpha', 0], ['bravo', 1], ['charlie', 2]]);
});

test('chair never gets a sofa slot', () => {
 const lounge = createLoungeState(), actors = [chair(), member('a'), member('b'), member('c')];
 lounge.update(snapshot(actors), 0);
 const result = lounge.update(snapshot(actors), 120000);
 assert.deepEqual([...result.seats], [['a', 0], ['b', 1], ['c', 2]]);
});

test('unrelated work only wakes its actor while the other passive participant remains on the sofa', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 lounge.update(snapshot(people), 0);
 assert.equal(lounge.update(snapshot(people), 120000).seats.size, 2);
 const working = [member('a', 'running', {activity: 'coding', zone: 'development'}), member('b')];
 assert.deepEqual([...lounge.update(snapshot(working), 120001).seats], [['b', 1]]);
 assert.deepEqual([...lounge.update(snapshot(working), 180000).seats], [['b', 1]]);
 assert.deepEqual([...lounge.update(snapshot(people), 240000).seats], [['b', 1]]);
 assert.equal(lounge.update(snapshot(people), 360000).seats.size, 2);
});

test('an active chair resumes discussion even when members remain idle', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 lounge.update(snapshot([...people, chair()]), 0);
 assert.equal(lounge.update(snapshot([...people, chair()]), 120000).seats.size, 2);
 assert.equal(lounge.update(snapshot([...people, chair('running', {activity: 'responding'})]), 120001).seats.size, 0);
 assert.equal(lounge.update(snapshot([...people, chair()]), 240000).seats.size, 0);
 assert.equal(lounge.update(snapshot([...people, chair()]), 360000).seats.size, 2);
});

test('a table speaker or new room discussion marker wakes everyone, while an initial historical marker does not', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 lounge.update({...snapshot(people), discussionRevision: 'historic'}, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'historic'}, 120000).seats.size, 2);
 assert.equal(lounge.update({...snapshot([...people, member('speaker', 'running', {activity: 'responding', zone: 'table'})]), discussionRevision: 'historic'}, 120001).seats.size, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'historic'}, 240001).seats.size, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'historic'}, 360001).seats.size, 2);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'new-message'}, 360002).seats.size, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'new-message'}, 480002).seats.size, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'new-message'}, 600002).seats.size, 2);
});

test('the first discussion marker after an observed empty room recalls resting participants', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 lounge.update(snapshot(people), 0);
 assert.equal(lounge.update(snapshot(people), 120000).seats.size, 2);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'first-message'}, 120001).seats.size, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'first-message'}, 240001).seats.size, 0);
 assert.equal(lounge.update({...snapshot(people), discussionRevision: 'first-message'}, 360001).seats.size, 2);
});

test('an active child only wakes its parent and completed children do not block resting', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 lounge.update(snapshot(people), 0);
 assert.equal(lounge.update(snapshot(people), 120000).seats.size, 2);
 const activeChild = {id: 'child', kind: 'subagent', parentId: 'a', state: 'running', activity: 'reading'};
 assert.deepEqual([...lounge.update(snapshot([...people, activeChild]), 120001).seats], [['b', 1]]);
 assert.deepEqual([...lounge.update(snapshot([...people, {...activeChild, state: 'completed'}]), 240001).seats], [['b', 1]]);
 assert.equal(lounge.update(snapshot([...people, {...activeChild, state: 'completed'}]), 360001).seats.size, 2);
});

test('own work wins, deadlines ignore duplicate and late polls, and room changes clear state', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 assert.equal(lounge.update(snapshot(people), 0).nextDeadline, 120000);
 assert.equal(lounge.update(snapshot(people), 5000).nextDeadline, 120000);
 assert.equal(lounge.update(snapshot(people), 1000).nextDeadline, 120000);
 assert.deepEqual([...lounge.update(snapshot([member('a', 'running', {activity: 'coding'}), member('b')]), 120000).seats], [['b', 0]]);
 assert.equal(lounge.update(snapshot([member('a'), member('b')]), 120001).nextDeadline, 240001);
 assert.equal(lounge.update(snapshot(people, 'room-b'), 240001).seats.size, 0);
 assert.equal(lounge.update(snapshot(people, 'room-b'), 360001).seats.size, 2);
 lounge.clear();
 assert.equal(lounge.update(snapshot(people, 'room-b'), 360002).seats.size, 0);
});

test('unknown states and departures remove only their own seat without a ghost', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b')];
 lounge.update(snapshot(people), 0);
 assert.equal(lounge.update(snapshot(people), 120000).seats.size, 2);
 assert.deepEqual([...lounge.update(snapshot([member('a', 'unknown'), member('b')]), 120001).seats], [['b', 1]]);
 assert.deepEqual([...lounge.update(snapshot([member('a'), member('b')]), 240001).seats], [['b', 1]]);
 assert.equal(lounge.update(snapshot([member('a'), member('b')]), 360001).seats.size, 2);
 assert.equal(lounge.update(snapshot([member('a')]), 360002).seats.size, 1);
});

test('a frozen unknown occupant reserves its sofa cushion from a floor participant', () => {
 const lounge = createLoungeState(), people = [member('a'), member('b'), member('c'), member('d')];
 lounge.update(snapshot(people), 0);
 assert.deepEqual([...lounge.update(snapshot(people), 120000).seats], [['a', 0], ['b', 1], ['c', 2], ['d', 3]]);
 const unknown = [member('a', 'unknown'), member('b'), member('c'), member('d')];
 assert.deepEqual([...lounge.update(snapshot(unknown), 120001, new Set([0])).seats], [['b', 1], ['c', 2], ['d', 3]]);
 assert.deepEqual([...lounge.update(snapshot(unknown), 180000, new Set([0])).seats], [['b', 1], ['c', 2], ['d', 3]]);
 assert.deepEqual([...lounge.update(snapshot([member('b'), member('c'), member('d')]), 180001).seats], [['b', 1], ['c', 2], ['d', 0]]);
});

test('five resting participants keep stable floor indices and promote one when a sofa occupant leaves', () => {
 const lounge = createLoungeState(), people = ['a', 'b', 'c', 'd', 'e'].map(id => member(id));
 lounge.update(snapshot(people), 0);
 assert.deepEqual([...lounge.update(snapshot(people), 120000).seats], [['a', 0], ['b', 1], ['c', 2], ['d', 3], ['e', 4]]);
 assert.deepEqual([...lounge.update(snapshot([people[0], people[2], people[3], people[4]]), 120001).seats], [['a', 0], ['c', 2], ['d', 1], ['e', 4]]);
 const joined = [people[0], people[2], people[3], people[4], member('f')];
 assert.deepEqual([...lounge.update(snapshot(joined), 120002).seats], [['a', 0], ['c', 2], ['d', 1], ['e', 4]]);
 assert.deepEqual([...lounge.update(snapshot(joined), 240002).seats], [['a', 0], ['c', 2], ['d', 1], ['e', 4], ['f', 3]]);
});
