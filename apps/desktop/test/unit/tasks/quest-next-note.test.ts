// #53 wave A (upstream 32b0f9c4 on the Plus schema): tasks.list marks a quest – open top-level work with steps, derived,
// never stored – with its checklist and the next note on it, whoever set it (a reminder on the quest or any of its
// steps; another agent's is marked with its name); tasks.get says the same for a quest and for a step of one.
// Owns: these assertions only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { ToolContext } from '../../../src/runtime/tools/types.ts';
import { taskTools } from '../../../src/runtime/tools/builtin/tasks.ts';
import { isQuest } from '../../../src/runtime/context/task-text.ts';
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
  const run = async (name: string, args: Record<string, unknown>, context: ToolContext): Promise<string> => {
    const out = await taskTools.find((tool) => tool.name === name)!.run(args as never, context);
    return String((out.content[0] as { text?: string }).text);
  };
  const quest = h.tasks.create({ conversationId: chat.id, title: 'Release 1.2', assigneeId: 'ag_ida', createdBy: HUMAN_ID });
  const step1 = h.tasks.create({ conversationId: chat.id, title: 'Changelog', assigneeId: 'ag_ida', createdBy: 'ag_ida', parentId: quest.id });
  const step2 = h.tasks.create({ conversationId: chat.id, title: 'Build', assigneeId: 'ag_jonas', createdBy: 'ag_ida', parentId: quest.id });
  const lone = h.tasks.create({ conversationId: chat.id, title: 'Lone task', assigneeId: 'ag_ida', createdBy: HUMAN_ID });
  const remind = (ownerId: string, taskId: string, inMs: number, note: string) => h.scheduler.create({
    ownerId, conversationId: chat.id, taskId, kind: 'reminder', title: note, spec: { at: h.clock.now() + inMs }, payload: { note },
  });
  return { ...h, chat, ctx, run, quest, step1, step2, lone, remind };
}

const lineOf = (out: string, id: string): string => out.split('\n').find((line) => line.includes(id)) ?? assert.fail(`${id} listed:\n${out}`);

test('a quest is derived: open top-level work with a step that is not dropped', () => {
  const h = setup();
  assert.equal(isQuest(h.tasks.get(h.quest.id)!), true);
  assert.equal(isQuest(h.tasks.get(h.lone.id)!), false, 'no steps: no quest');
  assert.equal(isQuest(h.tasks.get(h.step1.id)!), false, 'a step is no quest');
});

test('tasks.list: checklist and "no next note" on a quest; a lone task stays as it was', async () => {
  const h = setup();
  h.tasks.finish(h.step1.id, { status: 'done', summary: 'Written', evidence: [{ kind: 'note', label: 'ok' }] }, 'ag_ida');
  const out = await h.run('tasks.list', {}, h.ctx('ag_ida'));
  assert.match(lineOf(out, h.quest.id), / · checklist 1\/2 · no next note$/);
  assert.doesNotMatch(lineOf(out, h.lone.id), /checklist|next note/);
});

test('tasks.list: the soonest running reminder on the quest or a step, whoever set it, marked when another\'s', async () => {
  const h = setup();
  h.remind('ag_ida', h.quest.id, 3 * 3600_000, 'Ask about the release date');
  const jonas = h.remind('ag_jonas', h.step2.id, 3600_000, 'Check the build');
  const mine = await h.run('tasks.list', {}, h.ctx('ag_ida'));
  assert.match(lineOf(mine, h.quest.id), /next note .+ \(Jonas's\)$/, 'Jonas\'s note on a step comes first and carries his name');
  const all = await h.run('tasks.list', { whose: 'all' }, h.ctx('ag_jonas'));
  assert.match(lineOf(all, h.quest.id), /next note [^(]+$/, 'for Jonas it is his own note: no name');
  const search = await h.run('tasks.list', { search: 'Release' }, h.ctx('ag_ida'));
  assert.match(lineOf(search, h.quest.id), /next note .+ \(Jonas's\)$/, 'search reads the same reminder');
  h.scheduler.update(jonas.id, { active: false }, 'ag_jonas');
  const after = await h.run('tasks.list', {}, h.ctx('ag_ida'));
  assert.match(lineOf(after, h.quest.id), /next note [^(]+$/, 'a paused note no longer counts: Ida\'s own is next');
});

test('tasks.get: a quest and a step of one name the quest\'s next note', async () => {
  const h = setup();
  h.remind('ag_jonas', h.quest.id, 3600_000, 'Look at the release');
  const quest = await h.run('tasks.get', { taskId: h.quest.id }, h.ctx('ag_ida'));
  assert.match(quest, /\nNext note .+ \(Jonas's\)\.$/);
  const step = await h.run('tasks.get', { taskId: h.step1.id }, h.ctx('ag_ida'));
  assert.match(step, /\nNext note .+ \(Jonas's\) \(on task_\w+\)\.$/);
  assert.ok(step.endsWith(`(on ${h.quest.id}).`), 'it names the quest it is a step of');
  const lone = await h.run('tasks.get', { taskId: h.lone.id }, h.ctx('ag_ida'));
  assert.doesNotMatch(lone, /next note/i);
});

test('tasks.get: an assigned step does not reveal a private parent\'s next note', async () => {
  const h = setup();
  const parent = h.tasks.create({ title: 'Private parent', private: true, assigneeId: 'ag_ida', createdBy: HUMAN_ID });
  const step = h.tasks.create({ title: 'Assigned piece', parentId: parent.id, assigneeId: 'ag_jonas', createdBy: 'ag_ida' });
  h.remind('ag_ida', parent.id, 3600_000, 'Private note');
  const out = await h.run('tasks.get', { taskId: step.id }, h.ctx('ag_jonas'));
  assert.doesNotMatch(out, /next note/i);
});

test('tasks.list: a private step does not reveal its reminder on a public quest', async () => {
  const h = setup();
  const privateStep = h.tasks.create({ title: 'Private piece', private: true, parentId: h.quest.id, assigneeId: 'ag_jonas', createdBy: HUMAN_ID });
  h.remind('ag_jonas', privateStep.id, 3600_000, 'Private reminder');
  const out = await h.run('tasks.list', { whose: 'all' }, h.ctx('ag_ida'));
  assert.match(lineOf(out, h.quest.id), /no next note$/);
});
