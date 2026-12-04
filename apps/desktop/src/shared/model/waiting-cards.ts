// "Waiting on you" bundling (#53 wave B piece 2b, upstream 163e680d + 0b6adfc4, Plus port): agent work that waits on the
// person with a plain question (a wait on 'who' = the person, no ask step of its own) is bundled by its question – the
// same question in other words only by case, punctuation or a leading "<name>:" is one card, answered once for every task
// on it. Work whose piece asks the person through a widget keeps its own card (the ask is answered right there).
// A card the person put off ("Later") rests until its follow-up (waitingOn.until), then its owners follow up.
// One rule for the Work view (ui/tasks/work-model.ts) and the runtime (runtime/tasks/cards.ts checks an answer against it).
// Owns: the bundling, the question's words and the card key. Never: reads a clock or the store – callers pass both in.

import { HUMAN_ID } from '../ids.ts';
import { isFinished, isPaused, type Task } from './tasks.ts';

/** A wait line without "<name>:" in front, its first sentence, cut at 160 characters. */
export function questionOf(why: string): string {
  const bare = why.replace(/^\s*[^:–\n?]{1,40}\s*[:–]\s*/, '').trim() || why.trim();
  const first = /^(.+?[.?!])(\s|$)/.exec(bare)?.[1] ?? bare;
  const cut = first.length > 160 ? `${first.slice(0, 159).trimEnd()}…` : first;
  return cut ? `${cut[0].toUpperCase()}${cut.slice(1)}` : cut;
}

/** The words that make two questions the same one. */
export function questionKey(why: string): string {
  return questionOf(why).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

type Waiting = Pick<Task, 'id' | 'status' | 'waitingOn' | 'assigneeKind' | 'assigneeId' | 'createdAt'>;

/** A plain wait on the person (not paused, not the person's own work): what a bundled card answers. */
export function plainWaitOnPerson(task: Waiting, person: string = HUMAN_ID): boolean {
  if (isFinished(task.status) || task.status !== 'waiting' || isPaused(task) || task.assigneeKind !== 'agent') return false;
  const wait = task.waitingOn;
  return !!wait && wait.on === 'who' && (wait.who ?? HUMAN_ID) === person && !!questionKey(wait.why);
}

/** Resting after "Later": the follow-up is still ahead. */
export const resting = (task: Pick<Task, 'waitingOn'>, now: number): boolean => !!task.waitingOn?.later && (task.waitingOn.until ?? 0) > now;

export interface WaitingCard<T extends Waiting = Waiting> {
  key: string; // 'q:<the question, normalised>'
  question: string; // one sentence
  tasks: T[]; // the work that waits on the answer, the oldest wait first
  since: number; // the earliest wait
  later: boolean; // every wait on it rests after "Later"
  until?: number; // the earliest follow-up
}

/** The bundled cards of `tasks` (plain waits on `person`), the ones to show first: not resting, the most tasks, the oldest. */
export function waitingCards<T extends Waiting>(tasks: Iterable<T>, now: number, person: string = HUMAN_ID): WaitingCard<T>[] {
  const groups = new Map<string, T[]>();
  for (const task of tasks) {
    if (!plainWaitOnPerson(task, person)) continue;
    const key = `q:${questionKey(task.waitingOn!.why)}`;
    groups.set(key, [...(groups.get(key) ?? []), task]);
  }
  const sinceOf = (task: T) => task.waitingOn?.since ?? task.createdAt;
  const cards = [...groups].map(([key, list]): WaitingCard<T> => {
    list.sort((a, b) => sinceOf(a) - sinceOf(b));
    const untils = list.map((task) => task.waitingOn?.until).filter((at): at is number => at !== undefined);
    return {
      key, question: questionOf(list[0].waitingOn!.why), tasks: list, since: sinceOf(list[0]),
      later: list.every((task) => resting(task, now)), ...(untils.length ? { until: Math.min(...untils) } : {}),
    };
  });
  return cards.sort((a, b) => Number(a.later) - Number(b.later) || b.tasks.length - a.tasks.length || a.since - b.since);
}
