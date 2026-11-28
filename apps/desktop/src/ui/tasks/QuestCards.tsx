// Work's quest cards (#53 wave A): open top-level work with steps (quest-model.ts), one quiet card each between For you
// and Your tasks – owner and title (a click opens the detail, a right click the task menu), the state chip, the checklist
// as "☑ 2/5" with a thin bar, the step that comes next with its owner and wait, the quest's own wait (an earlier day's
// with its date), its age ("Created on …", "Stuck since …" in the warning tone) and the next note on it, whoever set it.
// On a phone nothing runs past the right edge: the title ends in an ellipsis, the meta lines wrap.
// Owns: the cards' markup. Never: which tasks are quests or their order (quest-model.ts), any call.

import { isPaused, type Schedule, type TaskView } from '../../shared/model/tasks.ts';
import { agentName } from '../lib/store.ts';
import { plainPreview } from '../lib/format.ts';
import { useContextMenu } from '../lib/context-menu.tsx';
import { Icon } from '../lib/ui.tsx';
import { WORK_REGIONS } from '../lib/vocab.ts';
import { progressPercent } from './model.ts';
import { OwnerBadge } from './parts.tsx';
import { taskMenu } from './task-menu.ts';
import type { QuestCard as Card } from './quest-model.ts';
import { ageOf, sinceText, stateLine, waitingLine } from './waiting.ts';

const nameOf = (id: string): string => (id === 'human' ? 'you' : agentName(id));

/** "Ida · next note Mon 30 Nov 09:00: Ask about the offer". */
function noteLine(note: Schedule, now: number): string {
  const who = note.ownerId === 'human' ? 'You' : agentName(note.ownerId);
  return `${who} · next note ${sinceText(note.nextAt!, now)}: ${plainPreview(note.payload.note ?? note.title, 120)}`;
}

function QuestCard(props: { card: Card<TaskView>; selected: boolean; now: number; onSelect: (id: string) => void }) {
  const { quest, checklist, next, note } = props.card;
  const { now } = props;
  const menu = useContextMenu(() => taskMenu(quest));
  const age = ageOf(quest, now);
  const wait = waitingLine(quest, nameOf, now);
  const state = quest.running ? stateLine(quest, agentName, now) : isPaused(quest) ? 'Paused' : wait ? 'Waiting' : quest.assigneeKind === 'team' ? 'No owner yet' : 'Open';
  const nextOwner = next ? (next.assigneeKind === 'agent' && next.assigneeId ? agentName(next.assigneeId) : next.assigneeKind === 'human' ? (next.assigneeId && next.assigneeId !== 'human' ? agentName(next.assigneeId) : 'You') : 'Team') : '';
  const nextWait = next ? waitingLine(next, nameOf, now) : null;
  return (
    <li class={`quest-card${props.selected ? ' selected' : ''}${age.stuck ? ' stuck' : ''}`} data-task-id={quest.id} {...menu}>
      <button type="button" class="quest-card-head" aria-current={props.selected ? 'true' : undefined} onClick={() => props.onSelect(quest.id)}>
        <OwnerBadge task={quest} size={24} working={quest.running} interactive={false} />
        <span class="quest-card-title">{quest.title}</span>
        <span class={`quest-card-state${quest.running ? ' running' : ''}`}>{state}</span>
      </button>
      <div class="quest-card-body">
        <div class="quest-card-check" aria-label={`${checklist.done} of ${checklist.total} steps done`}>
          <span class="quest-card-count tabular">☑ {checklist.done}/{checklist.total}</span>
          <span class="quest-card-bar" aria-hidden="true"><span style={{ width: `${progressPercent(checklist)}%` }} /></span>
        </div>
        {next && (
          <button type="button" class="quest-card-next" onClick={() => props.onSelect(next.id)}>
            <span class="quest-card-label">Next</span>
            <span class="quest-card-next-text">{next.title}</span>
            <span class="quest-card-next-meta">{[nextOwner, nextWait].filter(Boolean).join(' · ')}</span>
          </button>
        )}
        {wait && <p class="quest-card-meta quest-card-wait">{wait}</p>}
        <p class="quest-card-meta quest-card-age">
          <span>{age.created}</span>
          {age.stuck && <span class="late">{age.stuck}</span>}
        </p>
        {note && <p class="quest-card-meta quest-card-note"><Icon name="bell" size={13} />{noteLine(note, now)}</p>}
      </div>
    </li>
  );
}

export function QuestCards(props: { list: Array<Card<TaskView>>; selected: string | null; now: number; onSelect: (id: string) => void }) {
  if (!props.list.length) return null;
  return (
    <section class="quests" aria-label={WORK_REGIONS.quests}>
      <h3 class="your-tasks-heading">{WORK_REGIONS.quests}</h3>
      <ul class="quest-cards">
        {props.list.map((card) => <QuestCard key={card.quest.id} card={card} selected={card.quest.id === props.selected} now={props.now} onSelect={props.onSelect} />)}
      </ul>
    </section>
  );
}
