// #53 wave A: Work's quest cards (ui/tasks/quest-model.ts) – what counts as a quest (derived from parent_id, never
// stored), its checklist, the step that comes next, the next note on it (a running reminder on the quest or a step,
// whoever set it) and which cards Work shows (owner, search, For you skipped, the viewer's own to-dos left out).
// Owns: these assertions only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Schedule, Task, TaskView } from '../../../src/shared/model/tasks.ts';
import { checklistOf, isQuest, nextNoteOf, nextStepOf, noteIdsOf, questCards } from '../../../src/ui/tasks/quest-model.ts';

const T0 = new Date(2026, 10, 26, 21, 20).getTime();

function step(id: string, extra: Partial<Task> = {}): Task {
  return { id, title: id, notes: '', status: 'open', assigneeKind: 'agent', assigneeId: 'ag_ida', createdBy: 'ag_ida', priority: 0, ledger: {}, sort: 0, rev: 0, createdAt: T0, updatedAt: T0, parentId: 'q', ...extra };
}

function view(id: string, steps: Task[], extra: Partial<TaskView> = {}): TaskView {
  return {
    id, title: id, notes: '', status: 'open', assigneeKind: 'agent', assigneeId: 'ag_ida', createdBy: 'human', priority: 0, ledger: {}, sort: 0, rev: 0,
    createdAt: T0, updatedAt: T0, steps, progress: { done: steps.filter((s) => s.status === 'done').length, total: steps.length }, conversationTitle: '', running: false, ...extra,
  };
}

function reminder(id: string, taskId: string, nextAt: number, extra: Partial<Schedule> = {}): Schedule {
  return { id, ownerId: 'ag_ida', taskId, kind: 'reminder', title: id, spec: { at: nextAt }, payload: { note: id }, nextAt, runs: 0, active: true, createdAt: T0, ...extra };
}

test('a quest is open top-level work with a step that is not dropped', () => {
  assert.equal(isQuest(view('q', [step('a')])), true);
  assert.equal(isQuest(view('q', [])), false, 'no steps');
  assert.equal(isQuest(view('q', [step('a', { status: 'dropped' })])), false, 'only dropped steps');
  assert.equal(isQuest(view('q', [step('a')], { status: 'done' })), false, 'finished');
  assert.equal(isQuest(view('q', [step('a')], { parentId: 'p' })), false, 'a step itself');
});

test('checklist counts done of the steps not dropped; next is the first unfinished in order', () => {
  const steps = [step('c', { sort: 3 }), step('a', { sort: 1, status: 'done' }), step('b', { sort: 2 }), step('x', { sort: 0, status: 'dropped' })];
  assert.deepEqual(checklistOf(steps), { done: 1, total: 3 });
  assert.equal(nextStepOf(steps)?.id, 'b');
  assert.equal(nextStepOf([step('a', { status: 'done' })]), undefined);
});

test('next note: the soonest active reminder on the quest or a step, whoever set it', () => {
  const quest = view('q', [step('a'), step('b')]);
  const ids = noteIdsOf(quest);
  assert.deepEqual(ids, ['q', 'a', 'b']);
  const list = [
    reminder('late', 'q', T0 + 5_000),
    reminder('soon', 'b', T0 + 1_000, { ownerId: 'ag_jonas' }),
    reminder('paused', 'a', T0 + 500, { active: false }),
    reminder('other', 'z', T0 + 100),
    { ...reminder('message', 'a', T0 + 200), kind: 'message' as const },
  ];
  assert.equal(nextNoteOf(list, ids)?.id, 'soon');
  assert.equal(nextNoteOf([], ids), undefined);
});

test('the cards: quests only, For you skipped, narrowed to owner and search, the person\'s own to-do left out, running first', () => {
  const open = [
    view('lone', []),
    view('q1', [step('a')], { title: 'Release' }),
    view('q2', [step('b')], { title: 'Website', running: true }),
    view('q3', [step('c')], { title: 'Offer', assigneeId: 'ag_jonas' }),
    view('asks', [step('d')], { title: 'Needs you' }),
    view('mine', [step('e')], { title: 'My own', assigneeKind: 'human', assigneeId: 'human' }),
  ];
  const ids = (cards: ReturnType<typeof questCards>) => cards.map((card) => card.quest.id);
  assert.deepEqual(ids(questCards(open, [], { skip: new Set(['asks']) })), ['q2', 'q1', 'q3']);
  assert.deepEqual(ids(questCards(open, [], { owner: 'ag_jonas' })), ['q3']);
  assert.deepEqual(ids(questCards(open, [], { query: 'web' })), ['q2']);
  assert.ok(ids(questCards(open, [], { scope: { keepOwn: true } })).includes('mine'), 'a person\'s device keeps its own');
  const [card] = questCards([open[1]], [reminder('n', 'a', T0 + 60_000)]);
  assert.deepEqual(card.checklist, { done: 0, total: 1 });
  assert.equal(card.next?.id, 'a');
  assert.equal(card.note?.id, 'n');
});
