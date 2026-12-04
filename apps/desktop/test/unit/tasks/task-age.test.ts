// #53 wave B piece 5 (upstream 7e188000, Plus port): a task shows when it was created apart from when it last really
// moved – tasks.list lines and the whole task (tasks.get) say "Created … · Idle since …"; a wait, a reopen and a reworded
// title/notes/doneWhen move it, the creation instant never changes, and finished work shows only its creation.
// Owns: these assertions only. Never: real engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';
import { dueText, profileZone } from '../../../src/runtime/context/time.ts';
import { taskAge } from '../../../src/runtime/context/task-text.ts';
import { agent, harness } from '../chat/harness.ts';

const DAY = 24 * 3600_000;

function setup() {
  const h = harness();
  h.org.add(agent('ag_ida', 'Ida', { role: 'QA' }));
  const chat = h.chats.create({ agentIds: ['ag_ida'], createdBy: HUMAN_ID });
  const ctx: ToolContext = {
    agent: h.org.get('ag_ida')!, runId: 'run_1', conversationId: chat.id, mode: 'general',
    services: h.services as RuntimeServices, signal: new AbortController().signal, status: () => {},
  };
  const run = async (name: string, args: Record<string, unknown>) => {
    const out = await taskTools.find((tool) => tool.name === name)!.run(args as never, ctx);
    const text = String((out.content[0] as { text?: string }).text);
    try { return JSON.parse(text); } catch { return text; }
  };
  const text = async (name: string, args: Record<string, unknown>) => {
    const out = await run(name, args);
    return typeof out === 'string' ? out : JSON.stringify(out);
  };
  return { ...h, chat, run, text };
}

test('list and get separate creation from the last movement after a wait and a reopen', async () => {
  const h = setup();
  const out = await h.run('tasks.create', { title: 'Old rollout', to: 'me' });
  const id = String(out.taskId);
  const created = h.tasks.get(id)!.createdAt;
  h.clock.advance(DAY);
  await h.run('tasks.update', { taskId: id, status: 'waiting', on: 'outside', why: 'Supplier response' });
  h.clock.advance(DAY);
  await h.run('tasks.update', { taskId: id, status: 'open' });
  const now = h.clock.now();
  const zone = profileZone(h.services as RuntimeServices);
  const want = [`Created ${dueText(created, zone, now)}`, `Idle since ${dueText(now, zone, now)}`];
  for (const [name, args] of [['tasks.list', {}], ['tasks.list', { whose: 'all' }], ['tasks.get', { taskId: id }]] as const) {
    const text = await h.text(name, args);
    for (const part of want) assert.ok(text.includes(part), `${name}: ${part}\n${text}`);
  }
  assert.equal(h.tasks.get(id)!.createdAt, created, 'creation never moves');
});

test('rewording title, notes or doneWhen is movement; a due-date-only change is not', async () => {
  const h = setup();
  const id = String((await h.run('tasks.create', { title: 'Draft', to: 'me' })).taskId);
  for (const patch of [{ title: 'Draft v2' }, { notes: 'New context' }, { doneWhen: 'Reviewed by QA' }]) {
    h.clock.advance(DAY);
    await h.run('tasks.update', { taskId: id, ...patch });
    assert.equal(h.tasks.get(id)!.ledger.movedAt, h.clock.now(), JSON.stringify(patch));
  }
  const before = h.tasks.get(id)!.ledger.movedAt;
  h.clock.advance(DAY);
  await h.run('tasks.update', { taskId: id, priority: 1 });
  assert.equal(h.tasks.get(id)!.ledger.movedAt, before, 'priority alone is not movement');
  h.clock.advance(DAY);
  await h.run('tasks.update', { taskId: id, title: 'Draft v2' });
  assert.equal(h.tasks.get(id)!.ledger.movedAt, before, 'the same title again is not movement');
});

test('finished work shows only its creation; old rows without movedAt fall back to start or creation', () => {
  const zone = 'Europe/Berlin';
  const now = Date.UTC(2026, 11, 4, 12);
  const created = Date.UTC(2026, 10, 30, 9);
  const started = Date.UTC(2026, 11, 1, 9);
  assert.equal(taskAge({ status: 'done', ledger: { movedAt: started }, createdAt: created }, zone, now), `Created ${dueText(created, zone, now)}`);
  assert.equal(taskAge({ status: 'open', ledger: {}, startedAt: started, createdAt: created }, zone, now), `Created ${dueText(created, zone, now)} · Idle since ${dueText(started, zone, now)}`);
  assert.equal(taskAge({ status: 'open', ledger: {}, createdAt: created }, zone, now), `Created ${dueText(created, zone, now)} · Idle since ${dueText(created, zone, now)}`);
});
