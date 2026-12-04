// The person's answers to a bundled "Waiting on you" card (#53 wave B piece 2b, upstream 163e680d + 0b6adfc4, Plus port;
// the cards: shared/model/waiting-cards.ts):
// - answerCard: one answer for every task on the card. Each task gets the person's words as their own line in its chat
//   (stored, delivered to nobody – no second wake) and a status line, and is open again; its agent owner hears it once for
//   all of its tasks on the card ("<name> answered …").
// - laterCard: "Later" puts it off – every wait keeps its reason and gets a follow-up at `until` and rests as `later`;
//   when that time comes the watcher opens it and its owner follows up as for any dated wait. Nothing disappears.
// Guard (0b6adfc4): the ids must still be exactly one card – live, waiting on the person with the same question –
// else the card changed and nothing is written.
// Owns: those two. Never: answers for anyone but the person who tapped, or ends work that no longer waits.

import { HUMAN_ID } from '../../shared/ids.ts';
import { WorkforceError } from '../../shared/errors.ts';
import { excerpt } from '../../shared/text/chat-names.ts';
import type { Task, TaskView } from '../../shared/model/tasks.ts';
import { waitingCards } from '../../shared/model/waiting-cards.ts';
import type { TaskServiceImpl } from './service.ts';
import { recordChange } from './changes.ts';
import { nameOf, tell } from './give.ts';

export const MAX_CARD_TASKS = 50;

export interface CardAnswer {
  ids: readonly string[]; // every task on the card
  reply?: string; // the person's words; without them "Yes, ready"
}

/** The card's tasks as they are now; a conflict when the ids are no longer exactly one card. */
function cardTasks(t: TaskServiceImpl, ids: readonly string[], by: string): Task[] {
  if (!ids.length || ids.length > MAX_CARD_TASKS) throw new WorkforceError('bad_request', `A card holds 1 to ${MAX_CARD_TASKS} tasks.`);
  const unique = [...new Set(ids)];
  const tasks = unique.map((id) => t.repo.get(id));
  const live = tasks.filter((task): task is Task => !!task);
  const cards = waitingCards(live, t.s.clock.now(), by);
  if (cards.length !== 1 || cards[0].tasks.length !== unique.length) {
    throw new WorkforceError('conflict', 'This card changed. Check the current question and try again.');
  }
  return cards[0].tasks;
}

/** One answer for the whole card (see the header); returns the tasks as they are now. */
export function answerCard(t: TaskServiceImpl, input: CardAnswer, by: string = HUMAN_ID): TaskView[] {
  const tasks = cardTasks(t, input.ids, by);
  const words = input.reply?.trim() || 'Yes, ready';
  const question = excerpt(tasks[0].waitingOn!.why, 160);
  const now = t.s.clock.now();
  const owners = new Map<string, Task[]>();
  for (const task of tasks) {
    const opened = t.mutate(task.id, (draft) => {
      draft.status = 'open';
      delete draft.waitingOn;
      draft.ledger = { ...draft.ledger, movedAt: now };
      recordChange(draft, task, by, 'update', now);
    });
    if (opened.conversationId) {
      try { t.s.chats.send({ conversationId: opened.conversationId, body: words, authorId: by, authorKind: 'human', taskId: opened.id, deliver: false }); } catch (error) {
        t.s.log?.warn('the card answer line was not written', { taskId: opened.id, error: String(error) });
      }
    }
    t.line(opened, { type: 'note', text: `Answered: ${excerpt(question, 80)} – no longer waiting`, details: { taskId: opened.id, status: opened.status } }, by);
    t.emit(opened);
    if (opened.assigneeId) owners.set(opened.assigneeId, [...(owners.get(opened.assigneeId) ?? []), opened]);
  }
  const who = nameOf(t.s, by);
  for (const [owner, list] of owners) {
    const [first] = list;
    const names = list.map((task) => `"${excerpt(task.title, 80)}" (${task.id})`).join(', ');
    const affected = list.length === 1 ? `My task ${names}` : `My ${list.length} tasks: ${names}`;
    tell(t.s, owner, { reason: 'task', taskId: first.id, conversationId: first.conversationId, key: `card:${first.id}`, note: `${who} answered "${question}": ${excerpt(words, 600)}. ${affected}. No longer waiting on this answer.` });
  }
  return tasks.flatMap((task) => { const view = t.get(task.id); return view ? [view] : []; });
}

/** "Later" (see the header): every wait gets its follow-up at `until` and rests. */
export function laterCard(t: TaskServiceImpl, ids: readonly string[], until: number, by: string = HUMAN_ID): TaskView[] {
  if (until <= t.s.clock.now()) throw new WorkforceError('bad_request', 'Later is a time ahead.');
  const tasks = cardTasks(t, ids, by);
  for (const task of tasks) {
    const { since: _since, ...wait } = task.waitingOn!;
    t.update(task.id, { status: 'waiting', waitingOn: { ...wait, until, later: true } }, by);
  }
  return tasks.flatMap((task) => { const view = t.get(task.id); return view ? [view] : []; });
}
