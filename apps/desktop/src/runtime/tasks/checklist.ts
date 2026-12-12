// Linked plan points (#53 wave B piece 2a, upstream 163e680d, Plus port; the items: shared/model/task-plan.ts):
// - handOverItem: a point handed to someone becomes a task of its own, linked both ways – the new task is a child of the
//   holder (parentId, so it shows among its pieces and in its quest) and names its point (ledger.item); the point names its
//   task and owner. Handing a linked point to someone else gives its task to them.
// - itemEnded: when that task is done its point is ticked; when it is dropped the point is back on the holder's list as a
//   plain open one. A status line in the holder's chat says so.
// Plus keeps no task threads and no "Run again" here – both are wave C.
// Owns: those two. Never: ticks a point of a finished holder, or writes anything but the holder's plan.

import { HUMAN_ID, SYSTEM_ID } from '../../shared/ids.ts';
import { WorkforceError } from '../../shared/errors.ts';
import { excerpt } from '../../shared/text/chat-names.ts';
import { isFinished, type ChecklistItem, type Task, type TaskView } from '../../shared/model/tasks.ts';
import { readChecklist } from '../../shared/model/task-plan.ts';
import type { ExactRoute } from '../../shared/model/providers.ts';
import { coversExact, taskExact } from './exact.ts';
import type { TaskServiceImpl } from './service.ts';

const ownerOf = (task: Pick<Task, 'assigneeKind' | 'assigneeId'>): string => task.assigneeKind === 'agent' ? task.assigneeId ?? '' : task.assigneeId ?? HUMAN_ID;

/** Hands point `itemId` of task `holderId` to `to` (an agent id, 'human' or a colleague's id); returns the point's task. */
export async function handOverItem(t: TaskServiceImpl, holderId: string, itemId: string, to: string, by: string, options: { givenIn?: string; exactRoute?: ExactRoute } = {}): Promise<TaskView> {
  const holder = t.require(holderId);
  if (isFinished(holder.status)) throw new WorkforceError('conflict', 'This task is finished; its plan stays as it is.', { details: { taskId: holderId } });
  const items = readChecklist(holder.ledger);
  const item = items.find((entry) => entry.id === itemId);
  if (!item) throw new WorkforceError('not_found', `Plan point ${itemId} not found.`, { details: { taskId: holderId, itemId } });
  if (item.done) throw new WorkforceError('conflict', `Plan point ${itemId} is already done.`, { details: { taskId: holderId, itemId } });
  const exactRoute = taskExact(t.s.catalog, holder.ledger.exactRoute, options.exactRoute);
  const linked = item.taskId ? t.repo.get(item.taskId) : undefined;
  if (linked && !isFinished(linked.status)) {
    const moved = ownerOf(linked) === to && coversExact(linked.ledger.exactRoute, exactRoute)
      ? t.get(linked.id)! : await t.give(linked.id, to, by, { givenIn: options.givenIn, exactRoute });
    setItem(t, holder.id, item.id, { owner: ownerOf(moved), taskId: moved.id }, by);
    return moved;
  }
  const task = await t.createTo({
    title: item.text, createdBy: by, parentId: holder.id, exactRoute, item: { of: holder.id, id: item.id },
    notes: `Plan point of "${excerpt(holder.title, 120)}" (${holder.id}); when this is done, the point there is ticked.`,
    ...(holder.conversationId ? { conversationId: holder.conversationId } : {}),
    ...(options.givenIn ? { givenIn: options.givenIn } : {}),
  }, to);
  setItem(t, holder.id, item.id, { owner: ownerOf(task), taskId: task.id }, by);
  return t.get(task.id) ?? task;
}

/** Writes one point's fields on the holder (by id; the rest of the list as it is). */
function setItem(t: TaskServiceImpl, holderId: string, itemId: string, fields: Partial<ChecklistItem>, by: string): void {
  const holder = t.require(holderId);
  const items = readChecklist(holder.ledger).map((entry) => (entry.id === itemId ? { ...entry, ...fields } : entry));
  t.update(holder.id, { checklist: items }, by);
}

/** After finish(): the point this task is gets ticked (done) or comes back as an open point (dropped). */
export function itemEnded(t: TaskServiceImpl, task: Task): void {
  const link = task.ledger.item;
  if (!link) return;
  const holder = t.repo.get(link.of);
  if (!holder || isFinished(holder.status)) return;
  const items = readChecklist(holder.ledger);
  const item = items.find((entry) => entry.id === link.id && entry.taskId === task.id) ?? items.find((entry) => entry.taskId === task.id);
  if (!item) return;
  const done = task.status === 'done';
  if (done && item.done) return;
  const next = items.map((entry): ChecklistItem => {
    if (entry !== item) return entry;
    return done ? { ...entry, done: true } : { id: entry.id, text: entry.text, done: false, owner: undefined, taskId: undefined }; // undefined clears (settleItems)
  });
  try {
    t.update(holder.id, { checklist: next }, SYSTEM_ID);
    const text = done ? `Plan: ticked "${excerpt(item.text, 80)}" – its task is done` : `Plan: "${excerpt(item.text, 80)}" is back on the list – its task was dropped`;
    t.line(t.repo.get(holder.id) ?? holder, { type: 'note', text, details: { taskId: holder.id } }, SYSTEM_ID);
  } catch (error) {
    t.s.log?.warn('a handed-over plan point was not updated', { taskId: holder.id, itemTask: task.id, error: String(error) });
  }
}
