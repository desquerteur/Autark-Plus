// Backup parity: team routines reuse the current owner pick and task wake, not a second delegation path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agent, harness } from '../chat/harness.ts';
import { fireSchedule } from '../../../src/runtime/schedules/fire.ts';
import type { TaskView } from '../../../src/shared/model/tasks.ts';

test('a person-owned routine goes through createTo(team), falls back to the lead and wakes it exactly once', async () => {
  const h = harness();
  const lead = h.org.add(agent('ag_lead', 'Development', { template: 'manager' }));
  h.org.add(agent('ag_report', 'Features', { managerId: lead.id }));
  const chat = h.chats.create({ agentIds: [lead.id], createdBy: 'human' });
  const schedule = h.scheduler.create({ ownerId: 'human', conversationId: chat.id, kind: 'routine', title: 'Inbox', spec: { everyMs: 60_000 }, payload: { taskTemplate: { title: 'Inbox', notes: 'Check the inbox' }, priority: 'important' } });
  const calls: string[] = [];
  const pending: Promise<TaskView>[] = [];
  const createTo = h.tasks.createTo.bind(h.tasks);
  h.tasks.createTo = (input, to, options) => { calls.push(to); const promise = createTo(input, to, options); pending.push(promise); return promise; };
  fireSchedule(schedule, h.clock.now(), h.services);
  assert.deepEqual(calls, ['team']);
  const [task] = await Promise.all(pending);
  assert.equal(task.assigneeId, lead.id, 'no model decision: the responsible manager picks up the work');
  assert.equal(task.conversationId, chat.id);
  assert.equal(task.priority, 1);
  assert.equal(task.origin?.source, 'schedule:' + schedule.id);
  assert.equal(task.notes, 'Check the inbox');
  assert.equal(h.wakes.list(lead.id).filter(w => w.taskId === task.id).length, 1);
  h.scheduler.stop(); h.db.close();
});
