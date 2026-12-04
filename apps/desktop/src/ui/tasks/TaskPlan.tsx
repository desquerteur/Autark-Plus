// #53 wave B (upstream 42ff5394): a task's plan as a checklist in the task detail – "☑ 1/3 · next point" and one
// checkbox per point. It reads and writes the same string plan the agents' tools write ("✓ " before a done point,
// shared/model/task-plan.ts), so older PCs read it unchanged. A tick is one tasks.update with the task's rev
// (TaskFields.tsx updateTask), so an agent's newer plan is never silently overwritten.
// Owns: the checklist view and the person's tick. Never: adds, removes or reorders points (the agents do), or ticks
// on a finished task.

import { useState } from 'preact/hooks';
import type { Task, TaskView } from '../../shared/model/tasks.ts';
import { planProgress, readPlan, writePlan } from '../../shared/model/task-plan.ts';
import { updateTask } from './TaskFields.tsx';

export function PlanSummary(props: { task: Pick<Task, 'ledger'> }) {
  const { done, total, next } = planProgress(props.task.ledger.plan);
  if (!total) return null;
  return <span class="task-plan-summary tabular" title={next ? `Next: ${next}` : undefined}>☑ {done}/{total}{next ? ` · ${next}` : ''}</span>;
}

export function TaskPlan(props: { task: TaskView }) {
  const { task } = props;
  const [busy, setBusy] = useState(false);
  const plan = readPlan(task.ledger.plan);
  if (!plan.length) return null;
  const closed = task.status === 'done' || task.status === 'dropped';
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
        {plan.map((item, index) => (
          <li key={index} class={item.done ? 'done' : undefined}>
            <label>
              <input type="checkbox" checked={item.done} disabled={closed || busy} onClick={(event) => {
                event.preventDefault();
                void toggle(index);
              }} />
              <span>{item.text}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}
