// #53: recent history stays on the task and in its current chat, even across a move.
// Owns: these assertions. Never: reads a real chat.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message } from '../../../src/shared/model/chat.ts';
import type { TaskChange } from '../../../src/shared/model/tasks.ts';
import { historyChat, historyLines, linkedMessages, messageLines } from '../../../src/ui/tasks/task-history.ts';

const task = { id: 't', conversationId: 'chat', messageId: 'anchor', createdAt: 1, createdBy: 'ag_a', ledger: {} };
const line = (id: string, extra: Partial<Message> = {}): Message => ({
  id, conversationId: 'chat', seq: 1, authorId: 'ag_b', authorKind: 'agent', kind: 'text', body: 'Hello',
  attachments: [], mentions: [], priority: 'normal', state: 'final', silent: false, meta: {}, createdAt: 10, ...extra,
});

test('no history request without a visible, non-private source chat', () => {
  assert.equal(historyChat(task, true), 'chat');
  assert.equal(historyChat(task, false), undefined);
  assert.equal(historyChat({ ...task, private: true }, true), undefined);
  assert.equal(historyChat({ ...task, conversationId: undefined }, true), undefined);
});

test('only explicit links and their replies, never neighbours, another task or the previous chat', () => {
  const messages = [
    line('anchor', { kind: 'task', taskId: 't' }), line('other', { body: 't' }),
    line('answer', { kind: 'answer', meta: { answer: { blockKey: 'b', taskId: 't', summary: 'Yes' } } }),
    line('status', { kind: 'status', meta: { status: { type: 'note', text: 'Ready', details: { taskId: 't' } } } }),
    line('linked', { taskId: 't' }), line('reply', { replyTo: 'anchor' }), line('follow', { replyTo: 'reply' }),
    line('wrong', { taskId: 'other', replyTo: 'anchor' }), line('reply-wrong', { replyTo: 'wrong' }),
    line('old', { conversationId: 'old', taskId: 't' }), line('live', { taskId: 't', state: 'streaming' }),
  ];
  assert.deepEqual(linkedMessages(task, messages).map(m => m.id), ['answer', 'status', 'linked', 'reply', 'follow']);
  assert.deepEqual(linkedMessages({ ...task, private: true }, messages), []);
  assert.deepEqual(linkedMessages({ ...task, messageId: undefined }, [line('plain')]), []);
});

test('recent activity is newest first, distinguishes undo, never prints raw old field values', () => {
  const change: TaskChange = { id: 'c', by: 'ag_b', kind: 'update', at: 5, before: { title: 'old' }, after: { title: 'new' }, undone: 11, undoneBy: 'human' };
  const rows = historyLines({ ...task, ledger: { changes: [change] } }, messageLines(task, [line('reply', { replyTo: 'anchor' })]));
  assert.deepEqual(rows.map(row => [row.at, row.by, row.text]), [
    [11, 'human', 'Undid: Changed the title'], [10, 'ag_b', 'Hello'], [5, 'ag_b', 'Changed the title'], [1, 'ag_a', 'Created the task'],
  ]);
  assert.equal(rows[1].messageId, 'reply');
  assert.deepEqual(historyLines(task, []).map(row => row.text), ['Created the task']);
});

test('answer and status previews use the visible summary, not hidden metadata or markup', () => {
  const rows = historyLines(task, messageLines(task, [
    line('a', { taskId: 't', kind: 'answer', meta: { answer: { blockKey: 'b', summary: '**Yes**' } } }),
    line('s', { taskId: 't', kind: 'status', meta: { status: { type: 'note', text: 'Finished' } } }),
  ]));
  assert.deepEqual(rows.map(row => row.text).sort(), ['Created the task', 'Finished', 'Yes']);
});

test('a status stored under the parent belongs to the step named in its details', () => {
  const page = [line('done', { kind: 'status', taskId: 'parent', meta: { status: { type: 'task_done', text: 'Done', details: { taskId: 't' } } } })];
  assert.deepEqual(linkedMessages({ ...task, id: 'parent' }, page), []);
  assert.equal(messageLines(task, page)[0].text, 'Done');
});
