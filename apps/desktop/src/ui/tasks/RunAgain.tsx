// #53: review every brief, not just ones that match a list of words for external effects.
// Owns: the repeat button and its confirmation. Never: reopens or edits the old task.

import { useMemo, useState } from 'preact/hooks';
import { isFinished, type TaskView } from '../../shared/model/tasks.ts';
import { readChecklist } from '../../shared/model/task-plan.ts';
import { confirm } from '../lib/dialog.tsx';
import { rpc } from '../lib/rpc.ts';
import { can } from '../lib/session.ts';
import { agentName, conversationMap } from '../lib/store.ts';
import { toastError } from '../lib/toasts.ts';
import { canOpenChat } from './jump.ts';
import { putTask } from './task-cache.ts';
import { repeatIntent } from './repeat-intent.ts';

export function RunAgain({ task, onOpen }: { task: TaskView; onOpen: (id: string) => void }) {
  const repeat = useMemo(repeatIntent, [task.id, task.rev]);
  const [busy, setBusy] = useState(false);
  if (!isFinished(task.status) || task.running || task.widget || task.assigneeKind === 'team' || !can('tasks.create')) return null;
  if (task.conversationId && (!canOpenChat(task.conversationId) || conversationMap.value.get(task.conversationId)?.archivedAt !== undefined)) return null;
  const ask = () => {
    const owner = agentName(task.assigneeId ?? 'human');
    const steps = readChecklist(task.ledger).map(item => item.text);
    return confirm({
      title: 'Run again?', multiline: true,
      body: [
        'A new task starts immediately. Any messages, publications or payments in the brief could happen again.',
        'Owner: ' + owner, task.conversationId && 'Chat: ' + task.conversationTitle,
        'Task: ' + task.title, task.notes, task.doneWhen && 'Done when: ' + task.doneWhen,
        steps.length ? 'Checklist: ' + steps.join(' · ') : '',
        task.files?.length ? 'Files: ' + task.files.map(file => file.name).join(', ') : '',
        'The original result stays unchanged. Dates, linked tasks and previous progress are not copied.',
      ].filter(Boolean).join('\n\n'),
      confirmLabel: 'Start new task', danger: true,
    });
  };
  const submit = async (clientId: string) => {
    const copy = await rpc.call('tasks.create', { repeatFrom: task.id, rev: task.rev, confirmed: true, clientId });
    putTask(copy);
    onOpen(copy.id);
  };
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try { await repeat(ask, submit); }
    catch (error) { toastError(error, 'Could not run this task again'); }
    finally { setBusy(false); }
  };
  return <button type="button" class="button secondary task-repeat" disabled={busy} onClick={() => void start()}>Run again</button>;
}
