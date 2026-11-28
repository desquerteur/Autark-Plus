// The static "waiting on … since" line of a task bubble: who or what the work waits on, since when and why – "Paused
// by you since …" for work the person stopped (shared isPaused), "Until Mon 14:45" for a wait with an end – the
// detail's one sentence of state (stateLine), its planned next look (nextLookLine: people see what the agent sees) and
// whether the detail offers Resume, and the work's age ("Created on …", "Stuck since …") for the quest cards (#53).
// A wait of an earlier day carries its date ("since Thu 26 Nov 21:20"); today's stays "21:20".
// Owns: those texts and the Resume rule (unit-tested in test/unit/ui/task-waiting.test.ts).
// Never: imports the store, rpc or the DOM – names come in from the caller.

import { stuckOf } from '../../shared/model/task-stuck.ts';
import { isPaused, type Task, type TaskView } from '../../shared/model/tasks.ts';
import { dayMonth, listTime, locale, plainPreview, time } from '../lib/format.ts';

type Waiting = Pick<TaskView, 'status' | 'waitingOn'>;

const weekdayFmt = new Intl.DateTimeFormat(locale, { weekday: 'short' });

function sameDay(a: number, b: number): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate();
}

/** A moment with its day: "Thu 26 Nov 21:20" (the agents' tasks.list form); "21:20" alone only today, when `today` allows it. */
export function sinceText(ms: number, now: number, today = true): string {
  return today && sameDay(ms, now) ? time(ms) : `${weekdayFmt.format(ms)} ${dayMonth(ms)} ${time(ms)}`;
}

/**
 * The work's age (#53, upstream 2a09bdce): "Created on Thu 26 Nov 21:20" always; "Stuck since …" only while the one
 * stuck rule (shared/model/task-stuck.ts) calls it stuck.
 */
export function ageOf(task: Pick<Task, 'assigneeKind' | 'status' | 'waitingOn' | 'ledger' | 'dueAt' | 'createdAt' | 'startedAt'>, now: number): { created: string; stuck?: string } {
  const stuck = stuckOf(task, now);
  return { created: `Created on ${sinceText(task.createdAt, now, false)}`, stuck: stuck ? `Stuck since ${sinceText(stuck.since, now, false)}` : undefined };
}

/** "10:14" today, else the list's day with the time ("Mon 10:14", "12.10 10:14"), so an older time never reads as today's. */
function at(ms: number, now: number): string {
  const day = listTime(ms, now);
  const clock = time(ms);
  return day === clock ? clock : `${day} ${clock}`;
}

/** Who a wait names, in the person's words (their own id is "you"). */
function whoOf(task: Waiting, nameOf: (id: string) => string): string {
  const wait = task.waitingOn!;
  if (wait.on === 'who') return !wait.who || wait.who === 'human' ? 'you' : nameOf(wait.who);
  if (wait.on === 'task') return (wait.ids?.length ?? 0) > 1 ? `${wait.ids!.length} tasks` : 'a task';
  return '';
}

/** "Waiting on Mara since 10:14 · why"; a wait of an earlier day with its date ("since Thu 26 Nov 21:20"). */
export function waitingLine(task: Waiting, nameOf: (id: string) => string, now = Date.now()): string | null {
  if (task.status !== 'waiting' || !task.waitingOn) return null;
  const wait = task.waitingOn;
  const since = sinceText(wait.since, now);
  if (isPaused(task)) return `Paused by ${whoOf(task, nameOf)} since ${since}`;
  const who = whoOf(task, nameOf);
  const head = who ? `Waiting on ${who}` : wait.until !== undefined ? `Until ${at(wait.until, now)}` : 'Waiting';
  return `${head} since ${since} · ${plainPreview(wait.why, 90)}`;
}

type Stated = Waiting & Pick<TaskView, 'assigneeKind' | 'assigneeId' | 'running' | 'completedAt' | 'updatedAt'>;

/**
 * The task detail's one sentence of state – "Mara is on it" only while a turn really runs, "Waiting on you since 10:14",
 * "Done 10:14" (an earlier day: "Done Mon 10:14"), "Dropped"; an owner's open work between turns is "Mara has it".
 */
export function stateLine(task: Stated, nameOf: (id: string) => string, now = Date.now()): string {
  if (task.status === 'done') return `Done ${at(task.completedAt ?? task.updatedAt, now)}`;
  if (task.status === 'dropped') return 'Dropped';
  const waiting = waitingLine(task, nameOf, now);
  if (waiting) return waiting;
  if (task.assigneeKind === 'team') return 'Autark picks its owner';
  if (task.assigneeKind === 'human') return task.assigneeId && task.assigneeId !== 'human' ? `${nameOf(task.assigneeId)} has it` : 'Yours';
  const owner = task.assigneeId ? nameOf(task.assigneeId) : '';
  if (task.running) return `${owner || 'An agent'} is on it`;
  return owner ? `${owner} has it` : 'Open';
}

/** "Next look: Mon 16 Nov 07:00" – when the watcher looks at it next (undefined: finished, paused or nothing planned). */
export function nextLookLine(task: Waiting & Pick<TaskView, 'nextAt'>, now = Date.now()): string | undefined {
  if (task.nextAt === undefined || task.status === 'done' || task.status === 'dropped' || isPaused(task)) return undefined;
  return task.nextAt <= now ? 'Next look: now' : `Next look: ${at(task.nextAt, now)}`;
}

/** Resume in the task detail: only for work the person paused – tasks.update status 'open' ends the pause and its owner goes on. */
export function canResume(task: Waiting): boolean {
  return isPaused(task);
}
