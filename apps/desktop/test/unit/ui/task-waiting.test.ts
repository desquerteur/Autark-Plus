// The task bubble's wait line, the detail's one sentence of state, its next look and the Resume rule (ui/tasks/waiting.ts).
// Owns: these assertions only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskView } from '../../../src/shared/model/tasks.ts';
import { PAUSED_REASON } from '../../../src/shared/model/tasks.ts';
import { canResume, nextLookLine, stateLine, waitingLine } from '../../../src/ui/tasks/waiting.ts';
import { time } from '../../../src/ui/lib/format.ts';

const SINCE = new Date(2026, 10, 13, 10, 14).getTime();
const NOW = new Date(2026, 10, 13, 12, 0).getTime();
/** The clock in the host's locale ("10:14", on an en-US host "10:14 AM"): the line follows the device. */
const AT = time(SINCE);
const names = (id: string) => ({ ag_ida: 'Ida', per_mara: 'Mara' } as Record<string, string>)[id] ?? id;

function task(extra: Partial<TaskView> = {}): TaskView {
  return {
    id: 'task_1', title: 'T', notes: '', status: 'open', assigneeKind: 'agent', assigneeId: 'ag_ida', createdBy: 'human', priority: 0,
    ledger: {}, sort: 0, rev: 0, createdAt: SINCE, updatedAt: SINCE, steps: [], progress: { done: 0, total: 0 }, conversationTitle: '', running: false, ...extra,
  };
}

test('the wait line names who or what, since when and why; a pause is the person\'s', () => {
  assert.equal(waitingLine(task(), names), null);
  assert.equal(waitingLine(task({ status: 'waiting', waitingOn: { on: 'who', who: 'human', why: '7:30 oder nachmittags?', since: SINCE } }), names, NOW), `Waiting on you since ${AT} · 7:30 oder nachmittags?`);
  assert.equal(waitingLine(task({ status: 'waiting', waitingOn: { on: 'who', who: 'per_mara', why: 'Freigabe', since: SINCE } }), names, NOW), `Waiting on Mara since ${AT} · Freigabe`);
  assert.match(waitingLine(task({ status: 'waiting', waitingOn: { on: 'outside', why: 'Handy-Lauf', since: SINCE, until: NOW + 3600_000 } }), names, NOW)!, new RegExp(`^Until .* since ${AT} · Handy-Lauf$`));
  const paused = task({ status: 'waiting', waitingOn: { on: 'who', who: 'human', why: PAUSED_REASON, since: SINCE } });
  assert.equal(waitingLine(paused, names, NOW), `Paused by you since ${AT}`);
  assert.equal(canResume(paused), true);
  assert.equal(canResume(task({ status: 'waiting', waitingOn: { on: 'who', who: 'human', why: 'x', since: SINCE } })), false);
});

test('state and next look: working only while a run is live; finished work has no look', () => {
  assert.equal(stateLine(task(), names, NOW), 'Ida has it');
  assert.equal(stateLine(task({ running: true }), names, NOW), 'Ida is on it');
  assert.equal(stateLine(task({ status: 'dropped' }), names, NOW), 'Dropped');
  assert.equal(nextLookLine(task({ nextAt: NOW - 1 }), NOW), 'Next look: now');
  assert.match(nextLookLine(task({ nextAt: NOW + 3600_000 }), NOW) ?? '', /^Next look: /);
  assert.equal(nextLookLine(task({ status: 'done', nextAt: NOW + 1 }), NOW), undefined);
});

test('#53: a wait of an earlier day carries its date; today\'s stays the clock; the age and the stuck line', async () => {
  const { ageOf, sinceText } = await import('../../../src/ui/tasks/waiting.ts');
  const daysAgo = new Date(2026, 10, 10, 21, 20).getTime();
  assert.equal(sinceText(SINCE, NOW), AT, 'today: the clock alone');
  const dated = sinceText(daysAgo, NOW);
  assert.match(dated, /^\w{3} 10 Nov /, `an earlier day: weekday and date (${dated})`);
  assert.ok(dated.endsWith(time(daysAgo)));
  assert.equal(sinceText(SINCE, NOW, false).endsWith(AT), true);
  assert.notEqual(sinceText(SINCE, NOW, false), AT, 'the age always carries its day');
  const line = waitingLine(task({ status: 'waiting', waitingOn: { on: 'who', who: 'per_mara', why: 'Freigabe', since: daysAgo } }), names, NOW);
  assert.equal(line, `Waiting on Mara since ${dated} · Freigabe`);
  const fresh = ageOf(task({ ledger: { movedAt: NOW - 3600_000 } }), NOW);
  assert.match(fresh.created, /^Created on \w{3} 13 Nov /);
  assert.equal(fresh.stuck, undefined, 'it moved an hour ago');
  const stuck = ageOf(task({ createdAt: daysAgo, ledger: { movedAt: daysAgo } }), NOW);
  assert.equal(stuck.stuck, `Stuck since ${dated}`);
});
