// Task.dependsOn (tasks/depends.ts): a task that comes after others waits; each one that ends shortens the wait without a
// wake; after the last one it opens again and its owner hears how it ended. Nothing holds it: it can be moved on by hand.
// Owns: these assertions only. Never: real timers, engines or network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agent, harness } from '../chat/harness.ts';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import { TaskWatcher } from '../../../src/runtime/tasks/watch.ts';

function setup() {
  const h = harness();
  h.org.add(agent('ag_tom', 'Tom', { createdAt: 1 }));
  h.org.add(agent('ag_ivy', 'Ivy', { createdAt: 2 }));
  const wakesOf = (taskId: string) => h.wakeRows().filter((row) => row.task_id === taskId);
  const done = (id: string, by = 'ag_ivy') => h.tasks.finish(id, { status: 'done' as const, ...{ summary: 'Copy is ready', evidence: [], verification: 'claimed_by_agent' } }, by);
  return { h, wakesOf, done };
}


test('a finished dependency holds nothing; cancelled and removed ones end the wait too', () => {
  const { h, wakesOf, done } = setup();
  const first = h.tasks.create({ title: 'First', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  done(first.id);
  const free = h.tasks.create({ title: 'Free', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id] });
  assert.equal(free.status, 'open');
  assert.ok(wakesOf(free.id).length, 'its owner starts at once');

  const cancelled = h.tasks.create({ title: 'Cancelled', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const a = h.tasks.create({ title: 'After cancelled', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [cancelled.id] });
  h.tasks.finish(cancelled.id, { status: 'dropped' as const, summary: 'Dropped' }, HUMAN_ID);
  assert.equal(h.tasks.get(a.id)?.status, 'open');
  assert.match(String(wakesOf(a.id)[0]?.note ?? ''), /is dropped/);

  const removed = h.tasks.create({ title: 'Removed', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const b = h.tasks.create({ title: 'After removed', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [removed.id] });
  h.tasks.remove(removed.id, HUMAN_ID);
  assert.equal(h.tasks.get(b.id)?.status, 'open');
});




test('a task after two others waits; the first end shortens the wait, the last opens it and its owner hears', () => {
  const { h, wakesOf, done } = setup();
  const copy = h.tasks.create({ title: 'Copy', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const art = h.tasks.create({ title: 'Art', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const launch = h.tasks.create({ title: 'Launch', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [copy.id, art.id] });
  assert.deepEqual([launch.status, launch.waitingOn?.on], ['waiting', 'task']);
  const told = wakesOf(launch.id).length; // its owner heard of the new work once
  done(copy.id);
  assert.deepEqual(h.tasks.get(launch.id)!.waitingOn?.ids, [art.id]);
  assert.equal(wakesOf(launch.id).length, told, 'a shorter wait wakes nobody');
  done(art.id);
  assert.equal(h.tasks.get(launch.id)!.status, 'open');
  assert.match(String(wakesOf(launch.id)[0]?.note ?? ''), /"Art".* is done/s);
});

test('a wait on a task (tasks.update on: task) ends with that task like a dependency', () => {
  const { h, done } = setup();
  const ask = h.tasks.create({ title: 'Which colour?', assigneeKind: 'human', createdBy: 'ag_tom' });
  const work = h.tasks.create({ title: 'Paint', assigneeId: 'ag_tom', createdBy: HUMAN_ID });
  h.tasks.update(work.id, { status: 'waiting', waitingOn: { on: 'task', ids: [ask.id], why: 'The colour' } }, 'ag_tom');
  done(ask.id, HUMAN_ID);
  assert.equal(h.tasks.get(work.id)!.status, 'open');
});

test('a synced completion releases a waiting dependency at recovery, once', () => {
  const { h, wakesOf } = setup();
  const first = h.tasks.create({ title: 'Sign package', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const next = h.tasks.create({ title: 'Publish package', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id] });
  h.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [first.id]); // peer sync bypasses finish()
  h.db.run('DELETE FROM wakes');
  h.ownership.recover();
  assert.equal(h.tasks.get(next.id)?.status, 'open');
  assert.equal(wakesOf(next.id).length, 1);
  h.db.run('DELETE FROM wakes');
  h.ownership.recover();
  assert.equal(wakesOf(next.id).length, 0, 'recovery does not enqueue an already released wait again');
});

test('dependency repair preserves incomplete, unknown and manually paused waits', () => {
  const { h, wakesOf } = setup();
  const first = h.tasks.create({ title: 'First', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const last = h.tasks.create({ title: 'Last', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const pending = h.tasks.create({ title: 'Pending', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id, last.id] });
  const paused = h.tasks.create({ title: 'Paused', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id] });
  h.tasks.pause(paused.id, HUMAN_ID);
  const missing = h.tasks.create({ title: 'Unknown predecessor', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id] });
  h.db.run('DELETE FROM tasks WHERE id = ?', [first.id]);
  h.db.run('DELETE FROM wakes');
  h.ownership.recover();
  assert.equal(h.tasks.get(pending.id)?.status, 'waiting');
  assert.equal(h.tasks.get(missing.id)?.status, 'waiting', 'an absent peer row is not proof of completion');
  assert.equal(wakesOf(paused.id).length, 0);
  h.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [last.id]);
  h.ownership.pass();
  assert.equal(h.tasks.get(pending.id)?.status, 'waiting');
});

test('live synced completion schedules repair and leaves pauses and unrelated waits alone', () => {
  const { h, wakesOf } = setup();
  const first = h.tasks.create({ title: 'First', assigneeId: 'ag_ivy', createdBy: HUMAN_ID });
  const explicit = h.tasks.create({ title: 'Explicit wait', assigneeId: 'ag_tom', createdBy: HUMAN_ID });
  h.tasks.update(explicit.id, { status: 'waiting', waitingOn: { on: 'task', ids: [first.id], why: 'First' } }, 'ag_tom');
  const paused = h.tasks.create({ title: 'Paused', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id] });
  h.tasks.pause(paused.id, HUMAN_ID);
  const outside = h.tasks.create({ title: 'Outside', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [first.id] });
  h.tasks.update(outside.id, { status: 'waiting', waitingOn: { on: 'outside', why: 'Supplier' } }, 'ag_tom');
  const watcher = new TaskWatcher(h.services, h.timers);
  const stop = watcher.start();
  try {
    h.db.run('DELETE FROM wakes');
    h.db.run("UPDATE tasks SET status = 'dropped' WHERE id = ?", [first.id]);
    h.bus.emit('task.upserted', h.tasks.get(first.id)!);
    assert.ok(h.timers.only(), 'a peer completion arms the watcher without waiting an hour');
    h.timers.fire();
    assert.equal(h.tasks.get(explicit.id)?.status, 'open');
    assert.match(String(wakesOf(explicit.id)[0]?.note), /is dropped/);
    assert.equal(h.tasks.get(paused.id)?.waitingOn?.why, 'Paused by you');
    assert.equal(h.tasks.get(outside.id)?.waitingOn?.on, 'outside');
    assert.equal(wakesOf(paused.id).length, 0);
  } finally { stop(); }
});

test('an answered ask wakes other dependency owners, not the asker a second time', () => {
  const { h, wakesOf } = setup();
  const ask = h.tasks.create({ title: 'Approve package', assigneeKind: 'human', createdBy: 'ag_ivy', widget: { type: 'confirm', instructions: 'Approve package' } });
  const own = h.tasks.create({ title: 'Asker work', assigneeId: 'ag_ivy', createdBy: 'ag_ivy', dependsOn: [ask.id] });
  const other = h.tasks.create({ title: 'Other owner work', assigneeId: 'ag_tom', createdBy: HUMAN_ID, dependsOn: [ask.id] });
  h.db.run('DELETE FROM wakes');
  h.tasks.answer({ taskId: ask.id, answer: { confirmed: true }, by: HUMAN_ID });
  assert.equal(h.tasks.get(own.id)?.status, 'open');
  assert.equal(h.tasks.get(other.id)?.status, 'open');
  assert.equal(wakesOf(other.id).length, 1, 'the receipt only reaches the asker, not this dependent owner');
  assert.equal(h.wakeRows().filter((row) => row.agent_id === 'ag_ivy').length, 1, 'the asker only receives the answer receipt');
});
