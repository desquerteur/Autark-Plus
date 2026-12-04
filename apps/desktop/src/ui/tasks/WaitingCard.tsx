// A bundled "Waiting on you" card (#53 wave B piece 2b; the bundling: shared/model/waiting-cards.ts): one question that
// several agents' tasks wait on – the question, how many tasks hang on it and since when, each task (a click opens it),
// and one answer for all of them: the person's words ("Reply"), "Yes, ready", or "Later" (tomorrow 09:00 local; the
// card rests until then and its owners follow up). The runtime checks the card is unchanged (tasks.answerCard).
// Owns: this card's markup and its three answers. Never: decides what is bundled.

import { useState } from 'preact/hooks';
import type { TaskView } from '../../shared/model/tasks.ts';
import type { WaitingCard } from '../../shared/model/waiting-cards.ts';
import { rpc } from '../lib/rpc.ts';
import { toastError } from '../lib/toasts.ts';
import { agentName } from '../lib/store.ts';
import { putTask } from './task-cache.ts';
import { sinceText } from './waiting.ts';

/** Tomorrow 09:00 on this PC's clock – "Later"'s follow-up. */
export function tomorrowMorning(now: number): number {
  const at = new Date(now);
  at.setDate(at.getDate() + 1);
  at.setHours(9, 0, 0, 0);
  return at.getTime();
}

export function WaitingCardView(props: { card: WaitingCard<TaskView>; now: number; selected: string | null; onSelect: (id: string) => void }) {
  const { card } = props;
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  const ids = card.tasks.map((task) => task.id);
  const owners = [...new Set(card.tasks.map((task) => agentName(task.assigneeId ?? 'human')))];
  const send = async (method: 'tasks.answerCard' | 'tasks.laterCard', params: Record<string, unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      const views = await rpc.call(method as 'tasks.answerCard', params as never) as TaskView[];
      for (const view of views) putTask(view);
      setReply('');
    } catch (error) {
      toastError(error, 'Could not answer this card');
    } finally {
      setBusy(false);
    }
  };
  return (
    <li class="foryou-card waiting-card" data-card={card.key}>
      <p class="waiting-card-question">{card.question}</p>
      <p class="foryou-card-meta">
        {[owners.join(', '), card.tasks.length > 1 ? `${card.tasks.length} tasks wait on this` : '', `since ${sinceText(card.since, props.now)}`].filter(Boolean).join(' · ')}
      </p>
      <ul class="waiting-card-tasks">
        {card.tasks.map((task) => (
          <li key={task.id}>
            <button type="button" class={`waiting-card-task${task.id === props.selected ? ' selected' : ''}`} onClick={() => props.onSelect(task.id)}>{task.title}</button>
          </li>
        ))}
      </ul>
      <textarea class="waiting-card-reply" rows={2} value={reply} placeholder="Your answer" aria-label={`Answer: ${card.question}`} disabled={busy}
        onInput={(event) => setReply((event.target as HTMLTextAreaElement).value)} />
      <div class="waiting-card-actions">
        <button type="button" class="button primary" disabled={busy || !reply.trim()} onClick={() => void send('tasks.answerCard', { ids, reply: reply.trim() })}>Reply</button>
        <button type="button" class="button secondary" disabled={busy} onClick={() => void send('tasks.answerCard', { ids })}>Yes, ready</button>
        <button type="button" class="button ghost small" disabled={busy} title="Back tomorrow at 09:00" onClick={() => void send('tasks.laterCard', { ids, until: tomorrowMorning(props.now) })}>Later</button>
      </div>
    </li>
  );
}
