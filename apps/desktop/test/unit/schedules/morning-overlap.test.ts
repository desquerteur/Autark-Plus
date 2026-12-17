// #53: Plus already plans a next look for each task. Count turns at the dispatcher boundary,
// not queue rows: a linked reminder and a task look may have different coalescing keys.
// Owns: these assertions. Never: real timers, models or changes to a user's schedules.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupWakes } from '../../../src/runtime/agents/dispatch-groups.ts';
import { agent, harness } from '../chat/harness.ts';

const ownerId = 'ag_ida';
const note = 'Review the overnight results';

for (const [season, at, late] of [
  ['spring', Date.UTC(2026, 2, 29, 5), false],
  ['autumn', Date.UTC(2026, 9, 25, 6), true],
] as const) {
  for (const first of ['scheduler', 'watcher']) {
    test(`07:00 Berlin in ${season}, ${first} first: one turn with the linked note`, () => {
      const h = harness();
      h.org.add(agent(ownerId, 'Ida'));
      h.clock.set(at - 12 * 3600_000);
      const chat = h.chats.create({ agentIds: [ownerId], createdBy: 'human' });
      const task = h.tasks.create({ conversationId: chat.id, title: 'Review results', assigneeId: ownerId, createdBy: ownerId });
      h.wakes.done(h.wakes.claim(ownerId).map(wake => wake.id));
      h.tasks.repo.setNext(task.id, at);
      const reminder = h.scheduler.create({
        ownerId, taskId: task.id, conversationId: chat.id, kind: 'reminder', title: 'Morning review',
        spec: { cron: '0 7 * * *', tz: 'Europe/Berlin' }, payload: { note },
      });
      assert.equal(reminder.nextAt, at);
      h.clock.set(at + (late ? 90 * 60_000 : 0));
      if (first === 'watcher') h.ownership.pass();
      h.scheduler.tick(late ? 'power' : 'timer');
      h.ownership.pass();
      const wakes = h.wakes.claim(ownerId);
      const groups = groupWakes(wakes);
      assert.equal(groups.length, 1);
      assert.equal(groups[0].taskId, task.id);
      assert.equal(groups[0].conversationId, chat.id);
      assert.equal(wakes.filter(wake => wake.note === note).length, 1);
      h.wakes.done(wakes.map(wake => wake.id));
      h.scheduler.tick('power');
      h.ownership.pass();
      assert.deepEqual(h.wakes.claim(ownerId), []);
    });
  }
}

// Older work with a later look needs no extra wake alongside the morning routine.
test('the morning routine runs once and leaves the older task for its planned look', () => {
  const h = harness();
  h.org.add(agent(ownerId, 'Ida'));
  const at = Date.UTC(2026, 9, 25, 6);
  h.clock.set(at - 12 * 3600_000);
  const old = h.tasks.create({ title: 'Older review', assigneeId: ownerId, createdBy: ownerId });
  h.wakes.done(h.wakes.claim(ownerId).map(wake => wake.id));
  h.tasks.repo.setNext(old.id, at + 3600_000);
  h.scheduler.create({ ownerId, kind: 'routine', title: 'Morning inbox', spec: { cron: '0 7 * * *', tz: 'Europe/Berlin' }, payload: { taskTemplate: { title: 'Check the inbox' } } });
  h.clock.set(at);
  h.scheduler.tick('timer');
  h.ownership.pass();
  const wakes = h.wakes.claim(ownerId);
  const groups = groupWakes(wakes);
  assert.equal(groups.length, 1);
  const routineTask = groups[0].taskId;
  assert.ok(routineTask);
  assert.equal(h.tasks.get(routineTask)?.title, 'Check the inbox');
  h.wakes.done(wakes.map(wake => wake.id));
  h.clock.advance(3600_000);
  h.ownership.pass();
  assert.ok(h.wakes.claim(ownerId).some(wake => wake.taskId === old.id));
});
