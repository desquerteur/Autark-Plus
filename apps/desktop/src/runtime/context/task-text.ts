// Tasks as the agent reads them – one line format for "## My tasks", "## Given by me" and tasks.list, and the whole
// task for "## Current task" and tasks.get: state (open, waiting on whom since when and why, paused, done, dropped), due
// time, its chat, the planned next look ("I look again …", "when Felix answers" – not on the current task, whose turn
// plans it), who gave it, what it is part of (the parent's id first), done-when, notes (whole – they are bounded where
// they are written), files with their place, the plan with ✓, facts, its pieces with owner and state, and the result.
// Times in the live part's one absolute form (time.ts dueText).
// #53: a quest's line adds its checklist and next note (questWords); any task's line and body its plan progress
// ("☑ 1/3 · Next: …", planSummary – a "✓ " line is done, shared/model/task-plan.ts).
// Owns: that rendering and its caps; the walk up the parents (bounded, cycle-safe).
// Never: claims verification the task row does not record, or counts turns.

import type { RuntimeServices } from '../contracts.ts';
import { HUMAN_ID } from '../../shared/ids.ts';
import { isFinished, isPaused, type Schedule, type Task, type TaskView } from '../../shared/model/tasks.ts';
import { excerpt } from '../../shared/text/chat-names.ts';
import { planProgress, readChecklist, type ChecklistItem } from '../../shared/model/task-plan.ts';
import { dueText } from './time.ts';
import { movedAt } from '../../shared/model/task-stuck.ts';
import { attachmentLines } from './render.ts';
import { namesFor, waitWords, type NoteNames } from '../tasks/next.ts';
import { canReadTask } from '../tasks/access.ts';

const MAX_PIECES = 12;
const MAX_FACTS = 8;

/** Titles of the parent chain, nearest first (max 4). */
export function goalChain(services: RuntimeServices, task: Task): string[] {
  const out: string[] = [];
  const seen = new Set([task.id]);
  let parentId = task.parentId;
  while (parentId && !seen.has(parentId) && out.length < 4) {
    seen.add(parentId);
    const parent = services.tasks.get(parentId);
    if (!parent) break;
    out.push(parent.title);
    parentId = parent.parentId;
  }
  return out;
}

/** The files the task was posted with, each with its place (no file reads here; media.view/media.transcribe open them). */
function fileLines(services: RuntimeServices, task: TaskView, zone: string, now: number): string[] {
  if (!task.files?.length) return [];
  try {
    return attachmentLines({ services, agentId: task.assigneeId ?? '', humanName: '', zone, now }, task.files, undefined, false).lines;
  } catch {
    return task.files.map((file) => `[Attached file: ${file.name}] (${file.mime}, ${file.fileId})`);
  }
}

/** Its state in words: "open", "waiting on Felix since Thu 12 Nov 19:41: why", "paused by Felix", "done", "dropped". */
export function stateWords(task: Pick<Task, 'status' | 'waitingOn'>, names: NoteNames, now: number, why = true): string {
  const wait = task.waitingOn;
  if (task.status !== 'waiting' || !wait) return task.status;
  if (isPaused(task)) return `paused by ${names.nameOf(wait.who ?? HUMAN_ID)}`;
  const until = wait.until !== undefined ? ` until ${dueText(wait.until, names.zone, now)}` : '';
  return `waiting on ${waitWords(task, names)}${until} since ${dueText(wait.since, names.zone, now)}${why ? `: ${excerpt(wait.why, 120)}` : ''}`;
}

/** The planned next look in words: "I go on now", "I look again Fri 13 Nov 19:38", "when Felix answers (I look again …)". */
export function nextWords(task: Pick<Task, 'status' | 'waitingOn' | 'nextAt' | 'assigneeKind'>, names: NoteNames, now: number): string {
  if (isFinished(task.status)) return '';
  if (isPaused(task)) return 'nothing runs until it is resumed';
  const again = task.nextAt === undefined ? '' : task.nextAt <= now + 5_000 ? 'I go on now' : `I look again ${dueText(task.nextAt, names.zone, now)}`;
  if (task.assigneeKind === 'human') return task.nextAt === undefined ? 'on their list' : `on their list; ${again.replace('I look again', 'next look')}`;
  const wait = task.status === 'waiting' ? task.waitingOn : undefined;
  const event = wait?.on === 'who' ? `when ${waitWords(task, names)} answers` : wait?.on === 'task' ? 'when what it waits on ends' : '';
  if (event) return again ? `${event} (${again})` : event;
  return again || 'nothing planned';
}

/** #53 wave B (upstream 42ff5394): the plan as a checklist in a few words – "☑ 1/3 · Next: Upload"; nothing without
 * one. Named plan, not checklist: in Plus a quest's "checklist" counts its steps (questWords). */
export function planSummary(task: Pick<Task, 'ledger'>, nextLimit = 100): string | undefined {
  const { done, total, next } = planProgress(task.ledger.plan);
  return total ? `☑ ${done}/${total}${next ? ` · Next: ${excerpt(next, nextLimit)}` : ''}` : undefined;
}

/** #53 wave B (upstream 7e188000): creation never changes; the last real movement (task-stuck's movedAt) is shown
 * apart from it – "Created Mon 30 Nov 10:00 · Idle since Wed 2 Dec 09:00"; finished work shows only its creation. */
export function taskAge(task: Pick<Task, 'status' | 'ledger' | 'startedAt' | 'createdAt'>, zone: string, now: number): string {
  const created = `Created ${dueText(task.createdAt, zone, now)}`;
  return isFinished(task.status) ? created : `${created} · Idle since ${dueText(movedAt(task), zone, now)}`;
}

/** One plan point as the agent reads it: "p2 ☐ Upload · Ben's, task_…" – its id is what tasks.update handOver names. */
export function checklistLine(item: ChecklistItem, nameOf: (id: string) => string): string {
  const handed = item.owner || item.taskId ? ` · ${item.owner ? `${nameOf(item.owner)}'s` : 'handed over'}${item.taskId ? `, ${item.taskId}` : ''}` : '';
  return `${item.id} ${item.done ? '✓' : '☐'} ${excerpt(item.text, 300)}${handed}`;
}

/** One task as a line:"- task_… · open · due 14 Nov 09:00 · Title · I look again …"; `owner`: whose it is, when not mine. */
export function taskLine(task: TaskView, names: NoteNames, now: number, options: { owner?: boolean; mine?: string; age?: boolean } = {}): string {
  const parts = [task.id];
  if (options.owner && task.assigneeId !== options.mine) parts.push(names.nameOf(task.assigneeId ?? HUMAN_ID));
  parts.push(stateWords(task, names, now));
  if (task.dueAt) parts.push(`due ${dueText(task.dueAt, names.zone, now)}`);
  if (task.priority > 0) parts.push(task.priority === 2 ? 'urgent' : 'high priority');
  parts.push(excerpt(task.title, 120));
  if (task.parentId) parts.push(`piece of ${task.parentId}`);
  const plan = planSummary(task);
  if (plan) parts.push(plan);
  const next = nextWords(task, names, now);
  if (next) parts.push(next);
  if (options.age) parts.push(taskAge(task, names.zone, now));
  return `- ${parts.join(' · ')}`;
}

/** The whole task: "## Current task" (no next look – this turn plans it), else tasks.get's "## Task". */
export function renderTask(services: RuntimeServices, task: TaskView, zone: string, heading = '## Current task'): string {
  const now = services.clock.now();
  const names = namesFor(services, zone);
  const head = [task.id, stateWords(task, names, now, false)];
  if (task.priority > 0) head.push(task.priority === 2 ? 'urgent' : 'high priority');
  if (task.dueAt) head.push(`due ${dueText(task.dueAt, zone, now)}`);
  if (task.conversationId) head.push(`chat ${task.conversationId}`);
  const next = heading === '## Current task' ? '' : nextWords(task, names, now);
  if (next) head.push(`next look: ${next}`);
  const lines = [heading, head.join(' · '), `Title: ${task.title}`, taskAge(task, zone, now)];
  const giver = task.assignedBy ?? task.createdBy;
  if (giver !== task.assigneeId && giver !== (task.assigneeId ?? HUMAN_ID)) lines.push(`Given by: ${names.nameOf(giver)}`);
  const chain = goalChain(services, task);
  if (chain.length) lines.push(`Part of: ${task.parentId} ${chain.map((title) => excerpt(title, 100)).join(' ← ')}`);
  if (task.doneWhen || !isFinished(task.status)) lines.push(`Done when: ${task.doneWhen || 'not set yet.'}`);
  if (task.status === 'waiting' && task.waitingOn) lines.push(`${stateWords(task, names, now)[0].toUpperCase()}${stateWords(task, names, now).slice(1)}`);
  if (task.notes.trim()) lines.push(`Notes:\n${task.notes.trim()}`);
  const files = fileLines(services, task, zone, now);
  if (files.length) lines.push(`Files:\n${files.join('\n')}`);
  const items = readChecklist(task.ledger);
  if (items.length) lines.push(`Plan: ${planSummary(task, 300)}\n${items.slice(0, 20).map((item) => checklistLine(item, (who) => names.nameOf(who))).join('\n')}`);
  const facts = (task.ledger.facts ?? []).slice(-MAX_FACTS);
  if (facts.length) lines.push(`Facts:\n${facts.map((fact) => `- ${excerpt(fact, 300)}`).join('\n')}`);
  const pieces = task.steps;
  if (pieces.length) {
    lines.push(`Pieces:\n${pieces.slice(0, MAX_PIECES).map((piece) => `- ${names.nameOf(piece.assigneeId ?? HUMAN_ID)} · ${stateWords(piece, names, now, false)} · ${excerpt(piece.title, 120)} · ${piece.id}`).join('\n')}`);
    if (pieces.length > MAX_PIECES) lines.push(`(+${pieces.length - MAX_PIECES} more – tasks.list)`);
  }
  if (task.result) {
    const evidence = task.result.evidence.map((item) => item.label).slice(0, 6).join('; ');
    const note = task.result.verificationNote?.trim();
    lines.push(`Result: ${excerpt(task.result.summary, 300)} (${task.result.verification.replace(/_/g, ' ')})${evidence ? ` · evidence: ${evidence}` : ''}${note ? ` – ${note}` : ''}`);
  }
  return lines.join('\n');
}

export function currentTaskSection(services: RuntimeServices, taskId: string, zone: string): string {
  const task = services.tasks.get(taskId);
  return task ? renderTask(services, task, zone) : '';
}

// ---------------------------------------------------------------- quests (#53 wave A, upstream 32b0f9c4)
// A quest is open top-level work with steps (derived from parent_id, never stored). Its line in tasks.list carries the
// checklist and the next note on it – the soonest running reminder about the quest or any of its steps, whoever set it
// (Schedules stay the only source of reminders); another's note is marked with its name.

/** Open top-level work with at least one step that is not dropped. */
export function isQuest(task: Pick<TaskView, 'parentId' | 'status' | 'steps'>): boolean {
  return !task.parentId && !isFinished(task.status) && (task.steps ?? []).some((step) => step.status !== 'dropped');
}

/** The ids a quest's next note may be about: the quest and every step in it. */
export const noteIdsOf = (quest: Pick<TaskView, 'id' | 'steps'>): string[] => [quest.id, ...(quest.steps ?? []).map((step) => step.id)];

/** A quest's next note: when it fires and whose it is. */
export interface NextNote { at: number; ownerId: string }

/** The soonest running reminder about any of `ids`, whoever set it; undefined when none runs. */
export function nextNoteOn(services: Partial<Pick<RuntimeServices, 'scheduler' | 'tasks'>>, ids: readonly string[], reader?: string): NextNote | undefined {
  let next: NextNote | undefined;
  for (const id of new Set(ids)) {
    if (reader) {
      const task = services.tasks?.get(id);
      if (!task || !canReadTask(services, reader, task)) continue;
    }
    let found: Schedule[] = [];
    try { found = services.scheduler?.list({ taskId: id }) ?? []; } catch { found = []; }
    for (const schedule of found) {
      if (schedule.kind !== 'reminder' || schedule.taskId !== id || !schedule.active || schedule.nextAt === undefined) continue;
      if (!next || schedule.nextAt < next.at) next = { at: schedule.nextAt, ownerId: schedule.ownerId };
    }
  }
  return next;
}

/** "next note Fri 27 Nov 15:14", "(Ida's)" after it when the note is another's; "no next note". */
export function nextNoteWords(note: NextNote | undefined, me: string, names: NoteNames, now: number): string {
  if (!note) return 'no next note';
  return `next note ${dueText(note.at, names.zone, now)}${note.ownerId === me ? '' : ` (${names.nameOf(note.ownerId)}'s)`}`;
}

/** A quest's addition to its list line: "checklist 2/5 · next note …"; '' for anything that is no quest. */
export function questWords(services: Partial<Pick<RuntimeServices, 'scheduler' | 'tasks'>>, task: TaskView, me: string, names: NoteNames, now: number): string {
  if (!isQuest(task)) return '';
  const kept = task.steps.filter((step) => step.status !== 'dropped');
  return `checklist ${kept.filter((step) => step.status === 'done').length}/${kept.length} · ${nextNoteWords(nextNoteOn(services, noteIdsOf(task), me), me, names, now)}`;
}
