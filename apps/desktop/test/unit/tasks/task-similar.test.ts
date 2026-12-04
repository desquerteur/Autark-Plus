// #53 wave B piece 6 (upstream 7c0de77d, Plus port): tasks.create answers with a hint when open work of the same owner
// or the same quest has a close title – the new task is still created. Unrelated, finished, private and other owners'
// work outside the quest give no hint.
// Owns: these assertions only. Never: real engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';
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
  const create = async (agentId: string, args: Record<string, unknown>) => {
    const out = await taskTools.find((tool) => tool.name === 'tasks.create')!.run(args as never, ctx(agentId));
    return JSON.parse(String((out.content[0] as { text?: string }).text));
  };
  return { ...h, create };
}

test('a close title for the same owner is a hint, not a block; unrelated, other owners and finished work give none', async () => {
  const h = setup();
  const a = await h.create('ag_ida', { title: 'Haken: Nachricht angekommen und gelesen', to: 'me' });
  const b = await h.create('ag_ida', { title: 'Nachricht angekommen/gelesen anzeigen', to: 'me' });
  assert.equal(b.ok, true);
  assert.notEqual(b.taskId, a.taskId, 'the new task is created anyway');
  assert.ok(String(b.similar).startsWith(`Similar open: ${a.taskId} ‘Haken: Nachricht angekommen und gelesen’ (Ida).`), String(b.similar));
  assert.equal((await h.create('ag_ida', { title: 'Fahrstuhl in der Werkstatt prüfen', to: 'me' })).similar, undefined, 'unrelated');
  assert.equal((await h.create('ag_jonas', { title: 'Nachricht angekommen/gelesen anzeigen', to: 'me', parentId: 'none' })).similar, undefined, 'another owner, no shared quest');
  for (const id of [a.taskId, b.taskId]) h.tasks.finish(id, { status: 'dropped', summary: 'Replaced' }, 'ag_ida');
  assert.equal((await h.create('ag_ida', { title: 'Haken: Nachricht angekommen und gelesen', to: 'me' })).similar, undefined, 'finished work is no match');
});

test('a shared quest is enough even when the owners differ; private work never shows', async () => {
  const h = setup();
  const quest = await h.create('ag_ida', { title: 'Statusanzeige', to: 'me' });
  const first = await h.create('ag_ida', { title: 'Haken: Nachricht angekommen und gelesen', to: 'me', parentId: quest.taskId });
  const second = await h.create('ag_ida', { title: 'Nachricht angekommen/gelesen anzeigen', to: 'Jonas', parentId: quest.taskId });
  assert.equal(second.ok, true);
  assert.match(String(second.similar), new RegExp(`Similar open: ${first.taskId}`));
  h.db.run('UPDATE tasks SET private = 1 WHERE id = ?', [first.taskId]);
  const third = await h.create('ag_ida', { title: 'Haken angekommen gelesen Nachricht', to: 'me', parentId: quest.taskId });
  assert.match(String(third.similar ?? ''), new RegExp(`Similar open: ${second.taskId}|^$`));
  assert.doesNotMatch(String(third.similar ?? ''), new RegExp(String(first.taskId)), 'a private task is never named');
});
