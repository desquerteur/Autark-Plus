// #53: Run again goes through the actual owner/phone create handler and durable queue.
// Owns: these assertions. Never: dispatches a real turn.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TaskView } from '../../../src/shared/model/tasks.ts';
import { agent } from '../chat/harness.ts';
import { OWNER, PHONE, TestClient, rpcFixture } from './s1-helpers.ts';

function setup() {
  const f = rpcFixture();
  f.org.add(agent('ag_ava', 'Ava'));
  const chat = f.chats.create({ agentIds: ['ag_ava'], createdBy: 'human' });
  const task = f.tasks.create({
    conversationId: chat.id, title: 'Send the report', notes: 'Send the signed version', doneWhen: 'Delivered',
    priority: 1, createdBy: 'human', assigneeId: 'ag_ava', dueAt: f.clock.now() + 1000,
    checklist: [{ id: 'p7', text: 'Write', done: true, taskId: 'old', owner: 'ag_ava' }, { id: 'p9', text: '✓ label', done: true }],
  });
  const owner = new TestClient(f.server, OWNER);
  const phone = new TestClient(f.server, PHONE);
  const finish = async (id: string) => owner.call<TaskView>('tasks.finish', { id, note: 'Already delivered' });
  const repeat = (source: TaskView) => ({ repeatFrom: source.id, rev: source.rev, confirmed: true, clientId: 'req_again' });
  return { ...f, chat, task, owner, phone, finish, repeat };
}

test('one confirmed intent creates one new task and one anchor, with the original result intact', async t => {
  const f = setup();
  t.after(f.cleanup);
  const old = await f.finish(f.task.id);
  const before = f.tasks.get(old.id);
  const request = f.repeat(old);
  const [a, b] = await Promise.all([f.owner.call<TaskView>('tasks.create', request), f.phone.call<TaskView>('tasks.create', request)]);
  assert.notEqual(a.id, old.id);
  assert.equal(a.id, b.id);
  assert.equal(a.status, 'open');
  for (const field of ['title', 'notes', 'doneWhen', 'assigneeId', 'priority', 'conversationId'] as const) assert.equal(a[field], old[field]);
  assert.deepEqual(a.ledger.plan, ['Write', '☐ ✓ label']);
  assert.equal(a.ledger.checklist, undefined);
  assert.equal(a.dueAt, undefined);
  assert.equal(a.result, undefined);
  assert.equal(a.parentId, undefined);
  assert.notEqual(a.messageId, old.messageId);
  assert.equal(f.chats.messages(f.chat.id).filter(m => m.taskId === a.id && m.kind === 'task').length, 1);
  assert.deepEqual(f.tasks.get(old.id), before);
  const again = await f.owner.call<TaskView>('tasks.create', { ...request, clientId: 'req_another' });
  assert.notEqual(again.id, a.id, 'a separate confirmed request is new work');
});

test('refuse unfinished or stale work, missing confirmation and attempts to redirect the brief', async t => {
  const f = setup();
  t.after(f.cleanup);
  assert.ok((await f.owner.request('tasks.create', f.repeat(f.task))).error);
  const old = await f.finish(f.task.id);
  for (const patch of [{ confirmed: false }, { confirmed: undefined }, { rev: old.rev + 1 }, { clientId: '' }, { to: 'team' }, { title: 'Different' }]) {
    assert.ok((await f.phone.request('tasks.create', { ...f.repeat(old), ...patch })).error);
  }
  assert.equal(f.tasks.list({ status: ['open'] }).length, 0);
});

test('chat-free work keeps its project, Only me stays private and prior answers cannot be replayed', async t => {
  const f = setup();
  t.after(f.cleanup);
  const todo = f.tasks.create({ title: 'Journal', createdBy: 'human', private: true, spaceId: 'sp_home' });
  const copy = await f.phone.call<TaskView>('tasks.create', f.repeat(await f.finish(todo.id)));
  assert.equal(copy.private, true);
  assert.equal(copy.spaceId, 'sp_home');
  assert.equal(copy.conversationId, undefined);
  const ask = f.tasks.create({ title: 'Approve', createdBy: 'human', widget: { type: 'confirm', instructions: 'Approve' } });
  const stopped = await f.owner.call<TaskView>('tasks.finish', { id: ask.id, status: 'dropped' });
  assert.ok((await f.owner.request('tasks.create', f.repeat(stopped))).error);
});
