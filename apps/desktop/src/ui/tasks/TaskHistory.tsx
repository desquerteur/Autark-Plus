// #53: read-only task history in Work and the side pane. One viewer-scoped page per
// expansion, never a subscription to a hidden conversation. Closing drops the snapshot.
// Owns: the disclosure and links to original messages. Never: posts, marks read or wakes.

import { useEffect, useState } from 'preact/hooks';
import type { TaskView } from '../../shared/model/tasks.ts';
import { fullDate } from '../lib/format.ts';
import { rpc } from '../lib/rpc.ts';
import { agentName } from '../lib/store.ts';
import { canOpenChat, jumpToMessage } from './jump.ts';
import { historyChat, historyLines, messageLines, type ActivityLine } from './task-history.ts';

const PAGE = 100;

function Activity({ task, chat }: { task: TaskView; chat?: string }) {
  const [page, setPage] = useState<ActivityLine[] | null>();
  useEffect(() => {
    if (!chat) return;
    let active = true;
    void rpc.call('messages.list', { conversationId: chat, limit: PAGE })
      .then(messages => { if (active) setPage(messageLines(task, messages)); })
      .catch(() => { if (active) setPage(null); });
    return () => { active = false; };
  }, [chat]);
  const rows = historyLines(task, page ?? []);
  return (
    <>
      {chat && <p class="muted" role="status">{page === undefined ? 'Loading linked messages…' : page === null
        ? 'Could not load messages. Close and reopen to retry.'
        : 'Showing linked messages from up to ' + PAGE + ' recent chat entries.'}</p>}
      <ol>
        {rows.map(row => (
          <li key={row.key}>
            <span class="muted">{fullDate(row.at)} · {agentName(row.by)}</span>
            {chat && row.messageId
              ? <button type="button" class="text-button" title="Open in chat" onClick={() => void jumpToMessage(chat, row.messageId!)}>{row.text}</button>
              : <span>{row.text}</span>}
          </li>
        ))}
      </ol>
    </>
  );
}

export function TaskHistory({ task }: { task: TaskView }) {
  const [open, setOpen] = useState(false);
  const chat = historyChat(task, canOpenChat(task.conversationId));
  return (
    <section class="task-history" aria-label="Recent activity">
      <button type="button" class="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide recent activity' : 'Show recent activity'}
      </button>
      {open && <Activity key={JSON.stringify([task.id, chat, task.messageId])} task={task} chat={chat} />}
    </section>
  );
}
