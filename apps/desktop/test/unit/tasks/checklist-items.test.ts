// #53 wave B piece 2a (upstream 163e680d, Plus port): plan points keep stable ids next to the plain plan lines; a point
// handed over becomes the receiver's own task under the holder (parentId) and is ticked there when that task is done; a
// dropped one comes back as a plain open point; a plan rewrite keeps ids and links by their words; an older PC that
// only writes plan lines loses nothing. No schema change: everything lives in the ledger JSON.
// Owns: these assertions only. Never: real engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';
import { readChecklist, settleItems, checklistLedger } from '../../../src/shared/model/task-plan.ts';
import { agent, harness } from '../chat/harness.ts';

function setup() {
  const h = harness();
  h.org.add(agent('ag_ida', 'Ida', { role: 'QA' }));
  h.org.add(agent('ag_jonas', 'Jonas', { role: 'Dev' }));
  const chat = h.chats.create({ agentIds: ['ag_ida', 'ag_jonas'], createdBy: HUMAN_ID });
  const ctx = (agentId: string): ToolContext => ({
    agent: h.org.get(agentId)!, runId: 'run_1', conversationId: chat.id, mode: 'general',
    services: h.services as RuntimeServices, signal: new AbortController().signal, status: () => {},
  });
  const run = async (agentId: string, name: string, args: Record<string, unknown>) => {
    const out = await taskTools.find((tool) => tool.name === name)!.run(args as never, ctx(agentId));
    const text = String((out.content[0] as { text?: string }).text);
    try { return JSON.parse(text); } catch { return text; }
  };
  return { ...h, run };
}

test('model: ids p1… in order, kept by words across a rewrite; older lines win but keep what is known', () => {
  const first = settleItems([{ text: 'Review', done: false }, { text: 'Upload', done: false }]);
  assert.deepEqual(first.map((item) => item.id), ['p1', 'p2']);
  const linked = first.map((item) => (item.id === 'p2' ? { ...item, owner: 'ag_jonas', taskId: 'task_x' } : item));
  const again = settleItems([{ text: 'Announce', done: false }, { text: 'upload', done: true }], linked);
  assert.deepEqual(again, [{ id: 'p3', text: 'Announce', done: false }, { id: 'p2', text: 'upload', done: true, owner: 'ag_jonas', taskId: 'task_x' }]);
  const ledger = checklistLedger(linked);
  assert.deepEqual(ledger.plan, ['Review', 'Upload'], 'the lines an older PC reads');
  const older = { ...ledger, plan: ['✓ Upload', 'Review', 'New line'] }; // an older PC rewrote the lines only
  assert.deepEqual(readChecklist(older), [
    { id: 'p2', text: 'Upload', done: true, owner: 'ag_jonas', taskId: 'task_x' }, { id: 'p1', text: 'Review', done: false }, { id: 'p3', text: 'New line', done: false },
  ]);
  assert.deepEqual(readChecklist({ plan: ['A', '✓ B'] }).map((item) => item.id), ['p1', 'p2'], 'a plan without items reads with ids');
});

test('a handed-over point is a linked child task of the receiver; its end ticks the point, a drop brings it back', async () => {
  const h = setup();
  const holder = await h.run('ag_ida', 'tasks.create', { title: 'Ship release', to: 'me', plan: ['Write notes', 'Build installer', 'Publish'] });
  const out = await h.run('ag_ida', 'tasks.update', { taskId: holder.taskId, handOver: [{ item: 'p2', to: 'Jonas' }, { item: 'p9', to: 'Jonas' }] });
  assert.equal(out.notHandedOver?.length, 1, 'an unknown point is reported, not fatal');
  assert.match(out.notHandedOver[0], /^p9: /);
  const items = readChecklist(h.tasks.get(holder.taskId)!.ledger);
  const point = items.find((item) => item.id === 'p2')!;
  assert.equal(point.owner, 'ag_jonas');
  const child = h.tasks.get(point.taskId!)!;
  assert.equal(child.parentId, holder.taskId, 'linked through parent_id');
  assert.equal(child.assigneeId, 'ag_jonas');
  assert.deepEqual(child.ledger.item, { of: holder.taskId, id: 'p2' });
  const text = await h.run('ag_ida', 'tasks.get', { taskId: holder.taskId });
  assert.match(String(text), new RegExp(`p2 ☐ Build installer · Jonas's, ${child.id}`));

  // the agent rewrites its plan by lines: the link survives by the words
  await h.run('ag_ida', 'tasks.update', { taskId: holder.taskId, plan: ['✓ Write notes', 'Build installer', 'Publish', 'Announce'] });
  assert.equal(readChecklist(h.tasks.get(holder.taskId)!.ledger).find((item) => item.text === 'Build installer')?.taskId, child.id);

  h.tasks.finish(child.id, { status: 'done', summary: 'Installer built' }, 'ag_jonas');
  const ticked = readChecklist(h.tasks.get(holder.taskId)!.ledger).find((item) => item.id === 'p2')!;
  assert.equal(ticked.done, true, 'its end ticks the point');
  assert.deepEqual(h.tasks.get(holder.taskId)!.ledger.plan, ['✓ Write notes', '✓ Build installer', 'Publish', 'Announce'], 'older PCs read the tick too');

  await h.run('ag_ida', 'tasks.update', { taskId: holder.taskId, handOver: [{ item: 'p3', to: 'human' }] });
  const personal = readChecklist(h.tasks.get(holder.taskId)!.ledger).find((item) => item.id === 'p3')!;
  assert.equal(personal.owner, HUMAN_ID);
  h.tasks.finish(personal.taskId!, { status: 'dropped', summary: 'Not needed' }, HUMAN_ID);
  assert.deepEqual(readChecklist(h.tasks.get(holder.taskId)!.ledger).find((item) => item.id === 'p3'), { id: 'p3', text: 'Publish', done: false }, 'a drop brings it back as a plain point');
});

test('handing a linked point to someone else gives its task; a finished holder or a done point refuses', async () => {
  const h = setup();
  const holder = await h.run('ag_ida', 'tasks.create', { title: 'Prepare demo', to: 'me', plan: ['Slides', '✓ Room'] });
  await h.run('ag_ida', 'tasks.update', { taskId: holder.taskId, handOver: [{ item: 'p1', to: 'Jonas' }] });
  const taskId = readChecklist(h.tasks.get(holder.taskId)!.ledger)[0].taskId!;
  await h.tasks.handOverItem(holder.taskId, 'p1', HUMAN_ID, 'ag_ida');
  const after = readChecklist(h.tasks.get(holder.taskId)!.ledger)[0];
  assert.equal(after.taskId, taskId, 'the same task moves');
  assert.equal(after.owner, HUMAN_ID);
  await assert.rejects(h.tasks.handOverItem(holder.taskId, 'p2', 'ag_jonas', 'ag_ida'), /already done/);
  h.tasks.finish(holder.taskId, { status: 'done', summary: 'Done' }, 'ag_ida');
  await assert.rejects(h.tasks.handOverItem(holder.taskId, 'p1', 'ag_jonas', 'ag_ida'), /finished/);
});
