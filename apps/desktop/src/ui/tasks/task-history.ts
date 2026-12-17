// #53: recent changes and explicitly linked messages of a single task. The chat page is
// already viewer-filtered and oldest first. Never infer a link from title, author or timing.
// Owns: selection and preview text. Never: reads a chat, creates a thread or replays markup.

import type { Message } from '../../shared/model/chat.ts';
import type { Task, TaskChange } from '../../shared/model/tasks.ts';
import { plainPreview } from '../lib/format.ts';

type Source = Pick<Task, 'id' | 'private' | 'conversationId' | 'messageId'>;
type HistoryTask = Source & Pick<Task, 'createdBy' | 'createdAt' | 'ledger'>;
export type ActivityLine = { key: string; at: number; by: string; text: string; messageId?: string };

export function historyChat(task: Source, visible: boolean): string | undefined {
  return visible && !task.private ? task.conversationId : undefined;
}

export function linkedMessages(task: Source, page: readonly Message[]): Message[] {
  if (!task.conversationId || task.private) return [];
  const linked = new Set(task.messageId ? [task.messageId] : []);
  return page.filter(message => {
    if (message.conversationId !== task.conversationId || message.state !== 'final' || linked.has(message.id)) return false;
    // A child's status can travel under the parent's taskId. Its details name the actual step.
    const target = message.meta.status?.details?.taskId ?? message.meta.answer?.taskId ?? message.taskId;
    if (target !== undefined ? target !== task.id : !message.replyTo || !linked.has(message.replyTo)) return false;
    linked.add(message.id);
    return message.kind !== 'task';
  });
}

function describe({ after, kind }: TaskChange): string {
  if (after.status === 'done') return 'Completed the task';
  if (after.status === 'dropped') return 'Dropped the task';
  if (kind === 'give') return 'Reassigned the task';
  if (after.status === 'waiting') return 'Set the task to waiting';
  if (after.status === 'open') return 'Reopened the task';
  if ('waitingOn' in after) return 'Changed the wait';
  if ('dueAt' in after) return after.dueAt === null ? 'Cleared the due date' : 'Changed the due date';
  if ('window' in after) return 'Changed the time slot';
  if ('title' in after) return 'Changed the title';
  if ('priority' in after) return 'Changed the priority';
  return 'Updated the task';
}

export function historyLines(task: HistoryTask, messages: readonly ActivityLine[]): ActivityLine[] {
  const rows: ActivityLine[] = [{ key: 'created', at: task.createdAt, by: task.createdBy, text: 'Created the task' }];
  for (const change of task.ledger.changes ?? []) {
    const text = describe(change);
    rows.push({ key: 'change:' + change.id, at: change.at, by: change.by, text });
    if (change.undone !== undefined) rows.push({
      key: 'undo:' + change.id, at: change.undone, by: change.undoneBy ?? 'system', text: 'Undid: ' + text,
    });
  }
  if (task.conversationId && !task.private) rows.push(...messages);
  return rows.sort((a, b) => b.at - a.at);
}

/** Keep only short previews in the open detail, never the rest of the chat page. */
export function messageLines(task: Source, page: readonly Message[]): ActivityLine[] {
  return linkedMessages(task, page).map(message => {
    const preview = plainPreview(message.meta.status?.text ?? message.meta.answer?.summary ?? message.body, 160);
    return { key: 'message:' + message.id, at: message.createdAt, by: message.authorId, messageId: message.id, text: preview || 'Open message' };
  });
}
