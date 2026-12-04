// #53 wave B piece 3 (upstream 930bb5a7, Plus port) – the stuck escalation: a day still → the owner's manager once; three
// days → the head above once; a move starts it over; the person never hears of it; a wait whose date is still ahead or
// a wait on unfinished work does not escalate; a paused manager is skipped (src/runtime/tasks/stuck-escalation.ts).
// Owns: these assertions only. Never: real engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agent, center, company } from '../task-center/fixture.ts';
import { TaskWatcher } from '../../../src/runtime/tasks/watch.ts';
import { HUMAN_ID } from '../../../src/shared/ids.ts';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** Mara (reports to the person) ← Tom ← Kai: Kai's manager is Tom, the head above is Mara. */
function setup() {
  const h = center();
  company(h);
  h.org.add(agent('ag_kai', 'Kai', { role: 'Editor', managerId: 'ag_tom', createdAt: 4 }));
  const start = h.clock.now();
  const watcher = new TaskWatcher(h.s);
  const stuckWakes = () => h.wakeRows().filter((row) => String(row.note ?? '').startsWith('Stuck for'));
  const at = (ms: number) => { h.clock.set?.(start + ms) ?? h.clock.advance(start + ms - h.clock.now()); return watcher.escalate(); };
  return { ...h, watcher, stuckWakes, at, start };
}

test('a day still: the manager hears once; three days: the head above hears once; the person never', () => {
  const h = setup();
  const task = h.tasks.create({ title: 'Cut the trailer', notes: 'Rough cut first', createdBy: 'ag_kai', assigneeId: 'ag_kai' });
  h.db.run('DELETE FROM wakes');
  assert.equal(h.at(DAY - HOUR), 0, 'not yet a day');
  assert.equal(h.at(DAY), 1);
  assert.deepEqual(h.stuckWakes().map((row) => [row.agent_id, row.task_id]), [['ag_tom', task.id]]);
  assert.match(String(h.stuckWakes()[0]!.note), /Stuck for 1 day: "Cut the trailer" \(task_\w+\), owner Kai/);
  assert.match(String(h.stuckWakes()[0]!.note), /Next step: Rough cut first/);
  assert.equal(h.at(DAY + 5 * HOUR), 0, 'the manager hears it once');
  assert.equal(h.at(3 * DAY), 1);
  const head = h.stuckWakes().filter((row) => row.agent_id === 'ag_mara');
  assert.equal(head.length, 1);
  assert.match(String(head[0]!.note), /Stuck for 3 days/);
  assert.equal(h.at(5 * DAY), 0, 'each step once per standstill');
  assert.equal(h.stuckWakes().length, 2);
  assert.equal(h.notified.length, 0, 'no notification reaches the person');
});

test('a real move starts the standstill over; the next point of the plan is named', () => {
  const h = setup();
  const task = h.tasks.create({ title: 'Color grade', createdBy: 'ag_kai', assigneeId: 'ag_kai' });
  assert.equal(h.at(DAY), 1);
  h.at(2 * DAY);
  h.tasks.update(task.id, { plan: ['✓ Grade scene 1', 'Grade scene 2'] }, 'ag_kai');
  assert.equal(h.at(2 * DAY + 20 * HOUR), 0, 'moved under a day ago');
  assert.equal(h.at(3 * DAY + HOUR), 1, 'a day after the move: the manager again, not the head');
  const last = h.stuckWakes().at(-1)!;
  assert.equal(last.agent_id, 'ag_tom');
  assert.match(String(last.note), /Next step: Grade scene 2/);
});

test('work of the person, or of an agent who reports to the person, escalates nowhere', () => {
  const h = setup();
  h.tasks.create({ title: 'Sign the contract', createdBy: 'ag_mara', assigneeKind: 'human' });
  h.tasks.create({ title: 'Plan the quarter', createdBy: 'ag_mara', assigneeId: 'ag_mara' });
  const before = h.notified.length; // creating the person's to-do told them once
  assert.equal(h.at(4 * DAY), 0);
  assert.equal(h.notified.length, before, 'the escalation tells the person nothing');
});

test('an agent whose manager reports to the person: only the manager step exists; a paused manager is skipped', () => {
  const h = setup();
  const task = h.tasks.create({ title: 'Edit the vlog', createdBy: 'ag_tom', assigneeId: 'ag_tom' });
  assert.equal(h.at(4 * DAY), 1);
  assert.deepEqual(h.stuckWakes().map((row) => [row.agent_id, row.task_id]), [['ag_mara', task.id]]);
  assert.equal(h.at(6 * DAY), 0);
  h.org.add(agent('ag_kai', 'Kai', { role: 'Editor', managerId: 'ag_tom', createdAt: 4 }));
  h.org.add(agent('ag_tom', 'Tom', { role: 'Video editor', managerId: 'ag_mara', status: 'paused', createdAt: 2 }));
  h.tasks.create({ title: 'Export stills', createdBy: 'ag_kai', assigneeId: 'ag_kai' });
  assert.equal(h.at(10 * DAY), 1, 'Tom is paused: only Mara, the head, hears');
  assert.equal(h.stuckWakes().filter((row) => row.agent_id === 'ag_tom').length, 0);
});

test('a wait whose date is ahead, or on unfinished work, does not escalate; once the date passed it does', () => {
  const h = setup();
  const task = h.tasks.create({ title: 'Wait for the music license', createdBy: 'ag_kai', assigneeId: 'ag_kai' });
  h.tasks.update(task.id, { status: 'waiting', waitingOn: { on: 'outside', why: 'Label answers', until: h.start + 5 * DAY } as never }, 'ag_kai');
  const first = h.tasks.create({ title: 'Render', createdBy: 'ag_lea', assigneeId: 'ag_lea' });
  const upload = h.tasks.create({ title: 'Upload', createdBy: 'ag_kai', assigneeId: 'ag_kai' });
  h.tasks.update(upload.id, { status: 'waiting', waitingOn: { on: 'task', ids: [first.id], why: 'Render first' } as never }, 'ag_kai');
  h.at(4 * DAY);
  assert.equal(h.stuckWakes().filter((row) => row.task_id === task.id || row.task_id === upload.id).length, 0);
  h.at(5 * DAY + HOUR);
  assert.equal(h.stuckWakes().filter((row) => row.task_id === task.id).length, 2, 'past its date and four days still: manager and head');
  assert.equal(h.stuckWakes().filter((row) => row.task_id === upload.id).length, 0, 'Render still runs: Upload waits on it');
});
