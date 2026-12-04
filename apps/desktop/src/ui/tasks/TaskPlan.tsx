// #53 wave B (upstream 42ff5394): a task's plan as a checklist in the task detail – "☑ 1/3 · next point" and one
// checkbox per point. It reads and writes the same string plan the agents' tools write ("✓ " before a done point,
// shared/model/task-plan.ts), so older PCs read it unchanged. A tick is one tasks.update with the task's rev
// (TaskFields.tsx updateTask), so an agent's newer plan is never silently overwritten.
// Piece 2 (upstream 163e680d): a point handed over links to its own task (a piece of this one) – the row shows whose it
// is and that task's live state, and opens it; its box follows that task (ticked when it is done), so the person does
// not tick it by hand while it runs.
// Owns: the checklist view and the person's tick. Never: adds, removes or reorders points (the agents do), or ticks
// on a finished task.

import { useState } from 'preact/hooks';
import type { Task, TaskView } from '../../shared/model/tasks.ts';
import { planProgress, readChecklist, writePlan } from '../../shared/model/task-plan.ts';
import { agentName } from '../lib/store.ts';
import { updateTask } from './TaskFields.tsx';
import { selectTask } from './jump.ts';

export function PlanSummary(props: { task: Pick<Task, 'ledger'> }) {
  const { done, total, next } = planProgress(props.task.ledger.plan);
  if (!total) return null;
  return <span class="task-plan-summary tabular" title={next ? `Next: ${next}` : undefined}>☑ {done}/{total}{next ? ` · ${next}` : ''}</span>;
}

const STATE: Record<string, string> = { open: 'open', working: 'working', waiting: 'waiting', done: 'done', dropped: 'dropped' };

export function TaskPlan(props: { task: TaskView }) {
  const { task } = props;
  const [busy, setBusy] = useState(false);
  const plan = readChecklist(task.ledger);
  if (!plan.length) return null;
  const closed = task.status === 'done' || task.status === 'dropped';
  const linkedOf = (taskId?: string) => (taskId ? task.steps.find((step) => step.id === taskId) : undefined);
  const toggle = async (index: number) => {
    if (busy || closed) return;
    setBusy(true);
    try {
      await updateTask(task, { plan: writePlan(plan.map((item, i) => (i === index ? { ...item, done: !item.done } : item))) }, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="task-plan-section" aria-label="Plan">
      <PlanSummary task={task} />
      <ul class="task-plan">
        {plan.map((item, index) => {
          const linked = linkedOf(item.taskId);
          const running = !!linked && linked.status !== 'done' && linked.status !== 'dropped';
          return (
            <li key={item.id} class={item.done ? 'done' : undefined} data-item={item.id}>
              <label>
                <input type="checkbox" checked={item.done} disabled={closed || busy || running}
                  title={running ? 'Ticked when its task is done' : undefined} onClick={(event) => {
                    event.preventDefault();
                    void toggle(index);
                  }} />
                <span>{item.text}</span>
              </label>
              {item.taskId ? (
                <button type="button" class="task-plan-link" title="Open its task" disabled={!linked}
                  onClick={() => { if (linked) selectTask(linked.id); }}>
                  {item.owner ? agentName(item.owner) : linked ? agentName(linked.assigneeId ?? 'human') : 'Handed over'}
                  {linked ? ` · ${STATE[linked.status] ?? linked.status}` : ''}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
