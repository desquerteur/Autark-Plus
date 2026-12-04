// #53 wave B piece 2b (upstream 163e680d + 0b6adfc4, Plus port): agent work that waits on the person with the same plain
// question is one "Waiting on you" card; one answer opens every task on it, writes the person's words into each task's
// chat without a second wake, and tells each owner once; "Later" rests the card until its follow-up; a card whose tasks
// changed is refused (the guard); paused work, the person's own work and waits on others never make a card.
// Owns: these assertions only. Never: real engines or timers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import { questionKey, questionOf, waitingCards } from '../../../src/shared/model/waiting-cards.ts';
import { agent, harness } from '../chat/harness.ts';

const HOUR = 3600_000;

function setup() {
  const h = harness();
  h.org.add(agent('ag_ida', 'Ida', { role: 'QA' }));
  h.org.add(agent('ag_jonas', 'Jonas', { role: 'Dev' }));
  const chat = h.chats.create({ agentIds: ['ag_ida', 'ag_jonas'], createdBy: HUMAN_ID });
  const waiting = (owner: string, title: string, why: string) => {
    const task = h.tasks.create({ conversationId: chat.id, title, assigneeKind: 'agent', assigneeId: owner, createdBy: owner });
    return h.tasks.update(task.id, { status: 'waiting', waitingOn: { on: 'who', who: HUMAN_ID, why } }, owner);
  };
  return { ...h, chat, waiting };
}

test('the question: a leading "<name>:" and the second sentence go; case and punctuation do not split a card', () => {
  assert.equal(questionOf('Noriel: Is the logo final? I need it for the print.'), 'Is the logo final?');
  assert.equal(questionKey('Noriel – is the LOGO final?!'), questionKey('Is the logo final'));
});

test('same question from two owners is one card; one answer opens both, tells each owner once, no second wake', async () => {
  const h = setup();
  const a = h.waiting('ag_ida', 'Print flyer', 'Noriel: Is the logo final?');
  h.clock.advance(HOUR);
  const b = h.waiting('ag_jonas', 'Build site header', 'is the logo final');
  const c = h.waiting('ag_jonas', 'Book the room', 'Which day suits you?');
  const other = h.tasks.create({ title: 'Ask Jonas', assigneeKind: 'agent', assigneeId: 'ag_ida', createdBy: 'ag_ida' });
  h.tasks.update(other.id, { status: 'waiting', waitingOn: { on: 'who', who: 'ag_jonas', why: 'Is the logo final?' } }, 'ag_ida');
  const cards = waitingCards(h.tasks.list({}), h.clock.now());
  assert.deepEqual(cards.map((card) => card.tasks.map((task) => task.id)), [[a.id, b.id], [c.id]], 'bundled, the biggest first; a wait on a colleague is no card');
  assert.equal(cards[0].question, 'Is the logo final?');

  h.db.run('DELETE FROM wakes');
  const sent = h.chats.messages(h.chat.id).length;
  const out = h.tasks.answerCard({ ids: [a.id, b.id], reply: 'Yes, use v3.' }, HUMAN_ID);
  assert.deepEqual(out.map((task) => task.status), ['open', 'open']);
  const wakes = h.wakeRows().filter((row) => /answered/.test(String(row.note)));
  assert.deepEqual(wakes.map((row) => row.agent_id).sort(), ['ag_ida', 'ag_jonas'], 'each owner hears it once');
  assert.match(String(wakes[0].note), /answered "Noriel: Is the logo final\?|answered "is the logo final/);
  assert.match(String(wakes[0].note), /Yes, use v3\./);
  const lines = h.chats.messages(h.chat.id).slice(sent).filter((m) => m.authorKind === 'human');
  assert.equal(lines.length, 2, "the person's words in each task's chat");
  assert.equal(h.wakeRows().length, 2, 'no extra wake from those lines');
});

test('the guard: ids that are no longer one card are refused and nothing changes', () => {
  const h = setup();
  const a = h.waiting('ag_ida', 'Print flyer', 'Is the logo final?');
  const c = h.waiting('ag_jonas', 'Book the room', 'Which day suits you?');
  assert.throws(() => h.tasks.answerCard({ ids: [a.id, c.id] }, HUMAN_ID), /card changed/);
  h.tasks.update(a.id, { status: 'open' }, 'ag_ida');
  assert.throws(() => h.tasks.answerCard({ ids: [a.id] }, HUMAN_ID), /card changed/, 'it no longer waits');
  assert.equal(h.tasks.get(c.id)!.status, 'waiting');
});

test('Later rests the card until its follow-up; paused and the person\'s own work never make one', () => {
  const h = setup();
  const a = h.waiting('ag_ida', 'Print flyer', 'Is the logo final?');
  const until = h.clock.now() + 20 * HOUR;
  h.tasks.laterCard([a.id], until, HUMAN_ID);
  const view = h.tasks.get(a.id)!;
  assert.equal(view.status, 'waiting');
  assert.equal(view.waitingOn?.why, 'Is the logo final?', 'the reason stays');
  assert.equal(view.waitingOn?.until, until);
  assert.equal(waitingCards([view], h.clock.now())[0].later, true);
  assert.equal(waitingCards([view], until + 1)[0].later, false, 'after the follow-up it is back');
  assert.throws(() => h.tasks.laterCard([a.id], h.clock.now() - 1, HUMAN_ID), /time ahead/);
  const paused = h.waiting('ag_jonas', 'Paused work', 'Is the logo final?');
  h.tasks.pause(paused.id, HUMAN_ID);
  const own = h.tasks.create({ title: 'My own', assigneeKind: 'human', createdBy: HUMAN_ID });
  assert.deepEqual(waitingCards([h.tasks.get(paused.id)!, h.tasks.get(own.id)!], h.clock.now()), []);
});
