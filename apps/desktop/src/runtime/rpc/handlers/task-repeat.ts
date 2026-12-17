// #53: a confirmed repeat is a new top-level task, not a reopen. Resolve the brief from
// the reviewed revision; normal creation checks the receiver and posts the new anchor.
// Owns: this tasks.create variant. Never: replays an answer, schedule, child link or result.

import { WorkforceError } from '../../../shared/errors.ts';
import { HUMAN_ID } from '../../../shared/ids.ts';
import { readChecklist, writePlan } from '../../../shared/model/task-plan.ts';
import { isFinished, type TaskView } from '../../../shared/model/tasks.ts';
import type { RuntimeServices } from '../../contracts.ts';
import { onlyMe } from '../../tasks/access.ts';
import { bad, num, onlyKeys, optBool, text, type Obj } from '../params.ts';

export function repeatTask(s: RuntimeServices, task: TaskView, by: string, params: Obj): TaskView {
  onlyKeys(params, ['repeatFrom', 'rev', 'confirmed', 'clientId']);
  if (optBool(params, 'confirmed') !== true) bad('confirmed', 'confirmation before running again');
  const rev = num(params, 'rev', { min: 0 });
  const request = text(params, 'clientId', { max: 100 });
  if (task.rev !== rev || !isFinished(task.status) || task.running) {
    throw new WorkforceError('conflict', 'This task changed or is still running. Check it before running again.');
  }
  if (task.widget || task.assigneeKind === 'team' || (task.assigneeKind === 'agent' && !task.assigneeId)) {
    throw new WorkforceError('bad_request', 'This task needs a fresh request, not a repeat.');
  }
  const owner = task.assigneeId ?? HUMAN_ID;
  const privateTask = onlyMe(s, task);
  if (privateTask && (owner !== by || task.conversationId || task.assigneeKind !== 'human')) {
    throw new WorkforceError('forbidden', 'Only a personal, chat-free to-do can be repeated privately.');
  }
  if (task.conversationId) {
    const chat = s.chats.get(task.conversationId);
    const members = s.chats.members(task.conversationId);
    if (!chat || chat.archivedAt !== undefined || chat.settings.system === 'todo' || chat.settings.system === 'inbox'
      || ![by, owner].every(id => members.some(member => member.memberId === id && member.leftAt === undefined))) {
      throw new WorkforceError('forbidden', 'The original chat and both participants must still be available.');
    }
  }
  const plan = writePlan(readChecklist(task.ledger).map(item => ({ text: item.text, done: false })));
  // A separate internal key space prevents a normal create request from claiming a repeat.
  const clientId = 'repeat:' + JSON.stringify([by, task.id, rev, request]);
  return s.tasks.create({
    title: task.title, notes: task.notes, doneWhen: task.doneWhen, plan, priority: task.priority,
    createdBy: by, assigneeKind: task.assigneeKind, assigneeId: task.assigneeId,
    conversationId: task.conversationId, spaceId: task.spaceId, private: privateTask, files: task.files,
  }, { clientId });
}
