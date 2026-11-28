// Quests on Work (#53 wave A, upstream 2a09bdce on the Plus schema): a quest is open top-level work with steps – derived
// from parent_id, never stored. Each card shows the checklist (the steps done of those not dropped), the step that comes
// next, the quest's own wait and the next note on it: the soonest running reminder about the quest or any of its steps,
// whoever set it (Schedules stay the only source of reminders; upstream 32b0f9c4).
// Owns: what counts as a quest here, the cards' order and data (unit-tested in test/unit/ui/quest-model.test.ts).
// Never: imports the store, rpc or the DOM; stores anything; decides what needs the person (work-model.ts forYou does).

import { isFinished, type Schedule, type Task, type TaskView } from '../../shared/model/tasks.ts';
import { compareWork, isOpenWork, ownedBy, searchTasks, type WorkScope } from './work-model.ts';

/** Open top-level work with at least one step that is not dropped. */
export function isQuest(task: Pick<TaskView, 'parentId' | 'status' | 'steps'>): boolean {
  return !task.parentId && !isFinished(task.status) && (task.steps ?? []).some((step) => step.status !== 'dropped');
}

/** The checklist: done steps of those not dropped. */
export function checklistOf(steps: readonly Pick<Task, 'status'>[]): { done: number; total: number } {
  const kept = steps.filter((step) => step.status !== 'dropped');
  return { done: kept.filter((step) => step.status === 'done').length, total: kept.length };
}

/** The step that comes next: the first unfinished one in checklist order. */
export function nextStepOf<T extends Pick<Task, 'status' | 'sort' | 'createdAt'>>(steps: readonly T[]): T | undefined {
  return steps.filter((step) => !isFinished(step.status)).sort((a, b) => a.sort - b.sort || a.createdAt - b.createdAt)[0];
}

/** The ids a quest's next note may be about: the quest and every step in it. */
export const noteIdsOf = (quest: Pick<TaskView, 'id' | 'steps'>): string[] => [quest.id, ...(quest.steps ?? []).map((step) => step.id)];

/** The soonest running reminder about any of `ids`, whoever set it; undefined when none runs. */
export function nextNoteOf(schedules: readonly Schedule[], ids: readonly string[]): Schedule | undefined {
  const about = new Set(ids);
  let next: Schedule | undefined;
  for (const schedule of schedules) {
    if (schedule.kind !== 'reminder' || !schedule.active || schedule.nextAt === undefined || !schedule.taskId || !about.has(schedule.taskId)) continue;
    if (!next || schedule.nextAt < next.nextAt!) next = schedule;
  }
  return next;
}

export interface QuestCard<T extends TaskView> {
  quest: T;
  checklist: { done: number; total: number };
  next?: Task;
  note?: Schedule;
}

/**
 * The quest cards: open quests on Work (narrowed to an owner and the search), minus what is shown already (`skip`:
 * the For-you cards), running first, then as Work orders open work.
 */
export function questCards<T extends TaskView>(open: readonly T[], schedules: readonly Schedule[], options: { query?: string; owner?: string; scope?: WorkScope; skip?: ReadonlySet<string> } = {}): Array<QuestCard<T>> {
  const quests = open.filter((task) => isQuest(task) && isOpenWork(task, options.scope) && !options.skip?.has(task.id) && (!options.owner || ownedBy(task, options.owner)));
  return searchTasks(quests, options.query ?? '').sort(compareWork).map((quest) => ({
    quest, checklist: checklistOf(quest.steps), next: nextStepOf(quest.steps), note: nextNoteOf(schedules, noteIdsOf(quest)),
  }));
}
