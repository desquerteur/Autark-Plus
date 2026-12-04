// #53 wave B piece 1 (upstream 42ff5394, Plus port): a task's plan reads as a checklist – "☑ done/total · Next: …" in
// every task line (tasks.list, "## My tasks") and in the whole task (tasks.get), from the same string plan the tools
// write. Old rows ("✓ " / "✓" prefixes, plain lines) read unchanged; a point that itself starts with ✓ survives a write.
// Owns: these assertions only. Never: real engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';
import { buildVolatile } from '../../../src/runtime/context/prompt-volatile.ts';
import { planProgress, readPlan, writePlan } from '../../../src/shared/model/task-plan.ts';
import { agent, harness } from '../chat/harness.ts';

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

test('plan model: done marks, old rows and a point that starts with ✓ itself', () => {
  assert.deepEqual(readPlan(['✓ Done', '✓Tight', 'Plain old next step', '☐ ✓ literal']), [
    { text: 'Done', done: true }, { text: 'Tight', done: true }, { text: 'Plain old next step', done: false }, { text: '✓ literal', done: false },
  ]);
  const written = writePlan([{ text: ' Review ', done: true }, { text: '✓ literal', done: false }, { text: '  ', done: false }, { text: 'Ship', done: false }]);
  assert.deepEqual(written, ['✓ Review', '☐ ✓ literal', 'Ship']);
  assert.deepEqual(readPlan(written).map((item) => item.done), [true, false, false], 'a literal ✓ point stays open after a round trip');
  assert.deepEqual(planProgress(written), { done: 1, total: 3, next: '✓ literal' });
  assert.deepEqual(planProgress(undefined), { done: 0, total: 0, next: undefined });
});

test('create and update carry the plan; list, get and "## My tasks" show the checklist progress', async () => {
  const h = setup();
  const out = await h.run('tasks.create', { title: 'Publish update', to: 'me', plan: ['✓ Review copy', 'Upload', 'Announce'] });
  const id = String(out.taskId);
  assert.match(await h.text('tasks.list', {}), new RegExp(`${id} · .*Publish update · ☑ 1/3 · Next: Upload`));
  assert.match(await h.text('tasks.get', { taskId: id }), /Plan: ☑ 1\/3 · Next: Upload\np1 ✓ Review copy\np2 ☐ Upload\np3 ☐ Announce/); // piece 2: each point with its id
  const live = buildVolatile(h.services as RuntimeServices, { agent: h.org.get('ag_ida')!, route: {} as never });
  assert.match(live, /Publish update · ☑ 1\/3 · Next: Upload/);

  await h.run('tasks.update', { taskId: id, plan: ['✓ Review copy', '✓ Upload', '✓ Announce'] });
  assert.match(await h.text('tasks.list', {}), /Publish update · ☑ 3\/3(?! · Next)/);
});

test('a task without a plan gets no checklist words', async () => {
  const h = setup();
  const out = await h.run('tasks.create', { title: 'No plan here', to: 'me' });
  assert.doesNotMatch(await h.text('tasks.list', {}), /☑/);
  assert.doesNotMatch(await h.text('tasks.get', { taskId: String(out.taskId) }), /Plan:/);
});
