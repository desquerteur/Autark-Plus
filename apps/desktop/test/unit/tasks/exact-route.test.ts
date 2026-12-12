// Exact work stays constrained through the real task tools and the persisted ledger.
// Owns: inheritance, refusal and reassignment regressions. Never: real accounts, engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExactRoute, ModelInfo } from '../../../src/shared/model/providers.ts';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { agent, harness } from '../chat/harness.ts';

const exact: ExactRoute = { model: 'codex:gpt-6.3-astra', effort: 'high' };
const locked = { ...exact, accountId: 'acc_plan' };

function setup() {
  let picks = 0;
  const h = harness({ decisions: { available: () => true, decide: async () => { picks++; return {}; } } as never });
  h.org.add(agent('ag_ida', 'Ida'));
  h.org.add(agent('ag_tom', 'Tom'));
  h.org.add(agent('ag_lea', 'Lea'));
  const info: ModelInfo = {
    id: exact.model, provider: 'codex', engine: 'codex', model: 'gpt-6.3-astra', name: 'Astra',
    efforts: ['medium', 'high'], tier: 'frontier', caps: { tools: true }, strengths: {}, available: true, accounts: ['acc_plan'],
  };
  h.services.catalog = { list: () => [info], get: id => id === info.id ? info : undefined, refresh: async () => {}, recent: () => [] };
  const run = async (name: string, args: Record<string, unknown>, exactRoute?: ExactRoute) => {
    const ctx: ToolContext = {
      agent: h.org.get('ag_ida')!, runId: 'run_1', mode: 'general', exactRoute,
      services: h.services, signal: new AbortController().signal, status: () => {},
    };
    const out = await taskTools.find(tool => tool.name === name)!.run(args as never, ctx);
    return JSON.parse(String((out.content[0] as { text: string }).text)) as { taskId: string };
  };
  return { ...h, run, picks: () => picks };
}

test('tasks.create opts in; a restricted turn cannot detach the constraint with parentId none', async () => {
  const h = setup();
  const first = await h.run('tasks.create', { title: 'Review', exactRoute: exact });
  assert.deepEqual(h.tasks.get(first.taskId)?.exactRoute, exact);
  const own = await h.run('tasks.create', { title: 'Independent', parentId: 'none' }, locked);
  assert.deepEqual(h.tasks.get(own.taskId)?.exactRoute, locked);
  const team = await h.run('tasks.create', { title: 'Check', to: 'team', exactRoute: exact }, locked);
  assert.deepEqual(h.tasks.get(team.taskId)?.exactRoute, locked);
  assert.equal(h.picks(), 0, 'no independent decision model for exact work');
  const normal = await h.run('tasks.create', { title: 'Ordinary', to: 'team' });
  assert.equal(h.tasks.get(normal.taskId)?.exactRoute, undefined);
  assert.equal(h.picks(), 1);
});

test('direct children, checklist points, and new owners retain the parent lock across reloads', async () => {
  const h = setup();
  const parent = h.tasks.create({ title: 'Plan', createdBy: 'ag_ida', assigneeId: 'ag_ida', plan: ['Check it'], exactRoute: locked });
  const piece = h.tasks.create({ title: 'Piece', createdBy: 'ag_ida', assigneeId: 'ag_tom', parentId: parent.id, exactRoute: exact });
  assert.deepEqual(h.tasks.get(piece.id)?.exactRoute, locked);
  const linked = await h.tasks.handOverItem(parent.id, 'p1', 'ag_tom', 'ag_ida');
  assert.deepEqual(h.tasks.get(linked.id)?.exactRoute, locked);
  const moved = await h.tasks.handOverItem(parent.id, 'p1', 'ag_lea', 'ag_ida');
  assert.equal(moved.id, linked.id);
  assert.equal(moved.assigneeId, 'ag_lea');
  assert.deepEqual(h.tasks.get(moved.id)?.exactRoute, locked);
  await assert.rejects(h.tasks.give(moved.id, 'ag_tom', 'ag_lea', { effort: 'medium' }));
  assert.equal(h.tasks.get(moved.id)?.assigneeId, 'ag_lea');
});

test('restricted give and checklist delegation constrain otherwise ordinary work', async () => {
  const h = setup();
  const task = h.tasks.create({ title: 'Plan', createdBy: 'ag_ida', assigneeId: 'ag_ida', plan: ['Check it'] });
  await h.run('tasks.update', { taskId: task.id, handOver: [{ item: 'p1', to: 'Tom' }] }, locked);
  assert.deepEqual(h.tasks.get(task.id)?.steps[0]?.ledger.exactRoute, locked);
  await h.run('tasks.give', { taskId: task.id, to: 'Tom' }, locked);
  assert.deepEqual(h.tasks.get(task.id)?.exactRoute, locked);
});

test('invalid, conflicting or weakened requests leave no task, wake or team decision', async () => {
  const h = setup();
  for (const exactRoute of [{ ...exact, model: 'astra' }, { ...exact, effort: 'max' }, { ...locked, accountId: 'acc_other' }]) {
    await assert.rejects(h.run('tasks.create', { title: 'Invalid', to: 'team', exactRoute }, locked));
  }
  await assert.rejects(h.run('tasks.create', { title: 'Self', effort: 'medium' }, exact));
  await assert.rejects(h.tasks.createTo({ title: 'Invalid', createdBy: 'ag_ida', exactRoute: locked }, 'team', { route: { effort: 'medium' } }));
  assert.equal(h.picks(), 0);
  assert.equal(h.tasks.list({}).length, 0);
  assert.equal(h.wakeRows().length, 0);
});

test('stale ledger replacements and idempotent retries cannot erase or contradict an earlier constraint', async () => {
  const h = setup();
  const input = { title: 'Review', createdBy: 'ag_ida', clientId: 'request-1' };
  const task = await h.tasks.createTo({ ...input, exactRoute: locked }, 'ag_tom');
  await assert.rejects(h.tasks.createTo(input, 'ag_tom', { route: { effort: 'medium' } }));
  h.tasks.mutate(task.id, draft => { draft.ledger = { facts: ['A late note'] }; });
  assert.deepEqual(h.tasks.get(task.id)?.exactRoute, locked);
  assert.throws(() => h.tasks.mutate(task.id, draft => { draft.ledger.exactRoute = { ...locked, effort: 'medium' }; }));
  assert.deepEqual(h.tasks.get(task.id)?.exactRoute, locked);
  assert.throws(() => h.tasks.create({ ...input, exactRoute: { ...exact, effort: 'max' } }));
  const plain = { ...input, clientId: 'request-2' };
  h.tasks.create(plain);
  assert.throws(() => h.tasks.create({ ...plain, exactRoute: exact }));
});
