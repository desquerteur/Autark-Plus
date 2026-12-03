// The ONE timer of the runtime, armed for min(next due schedule, next future wake) and re-armed on every change,
// on power resume and after clock jumps – no polling loop. Due schedules are taken with a compare-and-swap on
// next_at (+ lease marker), so an occurrence fires once even with two processes; catch-up after the PC was off
// follows the spec's policy: 'once' (default, one late fire), 'all' (every missed occurrence, capped) or 'skip'
// (drop fires later than the grace period). Due wakes are announced to the dispatcher through onDueWakes(); wakes
// due "now" are announced immediately (microtask batch). B-044: each arm reports the earliest due time to
// `nextDue` (next-due.json, settled at stop); `pausedBy`: an agent never resumes the person's pause. B-054: only a
// scheduled message requires a chat; a routine may have none (its tasks are then chat-free, fire.ts). B-080: a stopped
// schedule without a recorded pause has ended (its runs are used up) – a new spec brings it back. F06 (16.11.2026):
// list/get show an active schedule another PC fires with its next time (`shown`, never stored).
// Owns: schedule CRUD, timing and firing. Never: runs agents (the dispatcher claims wakes).

import { HUMAN_ID, newId } from '../../shared/ids.ts';
import { WorkforceError } from '../../shared/errors.ts';
import type { RuntimeServices, Scheduler } from '../contracts.ts';
import { SCHEDULE_HISTORY_MAX, type Schedule, type ScheduleRun, type ScheduleSpec } from '../../shared/model/tasks.ts';
import type { NextDueSink } from './next-due.ts';
import { watchPersonReminders } from './person-reminders.ts';
import { ScheduleRepo } from './repo.ts';
import { firesBetween, isOneOff, nextFire, validateSpec } from './spec.ts';
import { ScheduleGone, announceCreated, fireSchedule } from './fire.ts';
import { scheduleSource } from '../../shared/model/origin.ts';

export const MAX_TIMER_MS = 2 ** 31 - 1; // setTimeout overflows above this (~24.8 days)

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => { const handle = setTimeout(fn, ms); (handle as { unref?: () => void }).unref?.(); return handle; },
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type SchedulerDeps = Pick<RuntimeServices, 'db' | 'bus' | 'clock' | 'wakes' | 'chats' | 'tasks'>
  & Partial<Pick<RuntimeServices, 'host' | 'notifications' | 'log'>>;

export interface SchedulerOptions {
  timers?: Timers;
  graceMs?: number; // 'skip' policy: fires later than this are dropped (default 2 min)
  maxCatchUp?: number; // 'all' policy cap (default 50)
  maxAgentSchedules?: number; // active schedules per agent (default 200)
  nextDue?: NextDueSink; // told the earliest due time on every arm (undefined: nothing due), settled at stop
}

type CreateInput = Parameters<Scheduler['create']>[0];

export class SchedulerImpl implements Scheduler {
  private readonly s: SchedulerDeps;
  private readonly repo: ScheduleRepo;
  private readonly timers: Timers;
  private readonly o: Required<Omit<SchedulerOptions, 'timers' | 'nextDue'>> & Pick<SchedulerOptions, 'nextDue'>;
  private readonly lease = newId('sch').slice(4); // per-process marker for audit/debugging
  private readonly dueListeners = new Set<(agentIds: string[]) => void>();
  private readonly unsubscribe: Array<() => void> = [];
  private timer: unknown;
  private expectedAt?: number;
  private wakeScanAt = 0;
  private immediate = new Set<string>();
  private flushQueued = false;
  private running = false;

  constructor(deps: SchedulerDeps, options: SchedulerOptions = {}) {
    this.s = deps;
    this.repo = new ScheduleRepo(deps.db);
    this.timers = options.timers ?? realTimers;
    this.o = { graceMs: options.graceMs ?? 120_000, maxCatchUp: options.maxCatchUp ?? 50, maxAgentSchedules: options.maxAgentSchedules ?? 200, nextDue: options.nextDue };
  }

  // ------------------------------------------------------------- lifecycle

  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe.push(...watchPersonReminders(this.s, this.repo));
    this.wakeScanAt = this.s.clock.now();
    this.unsubscribe.push(this.s.wakes.onChange(({ agentId, dueAt }) => {
      if (dueAt !== undefined && dueAt <= this.s.clock.now()) this.announce([agentId]);
      this.arm();
    }));
    if (this.s.host) {
      this.unsubscribe.push(this.s.host.onPower(event => {
        if (event === 'resume' || event === 'unlock') this.tick('power');
      }));
    }
    // Wakes already due (e.g. left from before a restart) and missed schedules.
    this.announce(this.s.wakes.dueAgents(this.wakeScanAt));
    this.tick('start');
  }

  async stop(): Promise<void> { // no timer or report after this; resolves once the last report is on disk
    this.running = false;
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    for (const off of this.unsubscribe.splice(0)) off();
    await this.o.nextDue?.settle?.();
  }

  onDueWakes(listener: (agentIds: string[]) => void): () => void {
    this.dueListeners.add(listener);
    return () => this.dueListeners.delete(listener);
  }

  arm(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    if (!this.running) return;
    const now = this.s.clock.now();
    if (this.wakeScanAt > now) this.wakeScanAt = now; // clock went backwards
    const candidates = [this.repo.nextAt(), this.s.wakes.nextDueAfter(this.wakeScanAt)].filter((t): t is number => t !== undefined);
    const due = candidates.length ? Math.min(...candidates) : undefined;
    try { this.o.nextDue?.report(due); } catch (error) { this.s.log?.warn('next-due report failed', { error: String(error) }); }
    if (due === undefined) { this.expectedAt = undefined; return; }
    const delay = Math.min(Math.max(due - now, 0), MAX_TIMER_MS);
    this.expectedAt = now + delay;
    this.timer = this.timers.set(() => { this.timer = undefined; this.tick('timer'); }, delay);
  }

  /** Processes everything due now, then re-arms. Safe to call any time. */
  tick(source: 'timer' | 'power' | 'start' | 'manual' = 'manual'): void {
    const now = this.s.clock.now();
    if (source === 'timer' && this.expectedAt !== undefined && Math.abs(now - this.expectedAt) > 60_000) {
      this.s.log?.info('scheduler: clock jump detected', { driftMs: now - this.expectedAt });
    }
    for (let batch = 0; batch < 20; batch++) {
      const due = this.repo.due(now, 100);
      for (const schedule of due) this.fire(schedule, now);
      if (due.length < 100) break;
    }
    if (this.wakeScanAt > now) this.wakeScanAt = now;
    const agents = this.s.wakes.dueBetween(this.wakeScanAt, now);
    this.wakeScanAt = now;
    this.announce(agents);
    this.arm();
  }

  // ------------------------------------------------------------- CRUD

  create(input: CreateInput): Schedule {
    const now = this.s.clock.now();
    const error = validateSpec(input.spec, { minEveryMs: input.kind === 'timer' ? 1000 : 60_000 });
    if (error) throw new WorkforceError('bad_request', error);
    // B-054: only a scheduled message posts into a chat; routines, reminders and timers need none.
    if (input.kind === 'message' && !input.conversationId) throw new WorkforceError('bad_request', 'A scheduled message is posted in a chat: pass chatId.');
    if (input.kind === 'reminder' && input.ownerId === HUMAN_ID) throw new WorkforceError('bad_request', 'Reminders belong to agents; use a timer.');
    if (input.ownerId !== HUMAN_ID && this.repo.activeCount(input.ownerId) >= this.o.maxAgentSchedules) throw new WorkforceError('conflict', 'Too many active schedules for this agent.');
    const schedule: Schedule = {
      id: newId('sch', now), ownerId: input.ownerId, kind: input.kind, title: input.title.trim() || input.kind, spec: input.spec,
      payload: input.payload ?? {}, runs: 0, active: input.active ?? true, createdAt: now,
    };
    if (input.conversationId) schedule.conversationId = input.conversationId;
    if (input.taskId) schedule.taskId = input.taskId;
    const first = this.firstFire(input.spec, now);
    if (first === undefined) schedule.active = false; else schedule.nextAt = first;
    this.repo.insert(schedule);
    this.s.bus.emit('schedule.upserted', schedule);
    try { announceCreated(schedule, this.s); } catch (err) { this.s.log?.warn('schedule status line failed', { error: String(err) }); }
    this.arm();
    return schedule;
  }

  update(id: string, patch: Partial<Pick<Schedule, 'title' | 'spec' | 'payload' | 'active'>>, by?: string): Schedule {
    const schedule = this.require(id);
    const agent = by !== undefined && by !== HUMAN_ID;
    if (patch.active && !schedule.active && agent && this.pausedByPerson(schedule)) throw new WorkforceError('forbidden', 'The person paused this schedule; only they can resume it.');
    if (patch.spec) {
      const error = validateSpec(patch.spec, { minEveryMs: schedule.kind === 'timer' ? 1000 : 60_000 });
      if (error) throw new WorkforceError('bad_request', error);
      schedule.spec = patch.spec;
    }
    if (patch.title !== undefined) schedule.title = patch.title.trim() || schedule.title;
    if (patch.payload) schedule.payload = { ...schedule.payload, ...patch.payload };
    if (patch.active === false && by !== undefined && (schedule.active || !agent)) schedule.pausedBy = by; // the person's pause always counts
    else if (patch.active) delete schedule.pausedBy;
    if (patch.active !== undefined) schedule.active = patch.active;
    // B-080 (live: Nora's used-up reminder got a new time and stayed off): a new spec brings an ended schedule back; one
    // with a recorded pause (the person's or an agent's) keeps it.
    if (patch.spec && !schedule.active && schedule.pausedBy === undefined && patch.active !== false) schedule.active = true;
    if (patch.spec || patch.active === true) {
      const next = this.firstFire(schedule.spec, this.s.clock.now());
      const exhausted = schedule.spec.maxRuns !== undefined && schedule.runs >= schedule.spec.maxRuns;
      if (next === undefined || exhausted) { schedule.active = false; delete schedule.nextAt; } else schedule.nextAt = next;
    }
    this.repo.save(schedule);
    this.s.bus.emit('schedule.upserted', schedule);
    this.arm();
    return schedule;
  }

  remove(id: string): void {
    if (!this.repo.delete(id)) return;
    this.s.bus.emit('schedule.removed', { id });
    this.arm();
  }

  list(filter?: { conversationId?: string; ownerId?: string; taskId?: string }): Schedule[] { return this.repo.list(filter).map((schedule) => this.shown(schedule)); }

  get(id: string): Schedule | undefined {
    const schedule = this.repo.get(id);
    return schedule && this.shown(schedule);
  }

  runNow(id: string): void {
    const schedule = this.require(id);
    const now = this.s.clock.now();
    const result = this.execute(schedule, now);
    schedule.runs += 1;
    schedule.lastAt = now;
    if (!result.more) { schedule.active = false; delete schedule.nextAt; } // execute() switched it off in the table
    this.repo.save(this.withHistory(schedule, [{ ...result.run, manual: true }]));
    this.s.bus.emit('schedule.upserted', this.shown(schedule));
  }

  /**
   * Feedback F06 (16.11.2026): a schedule as it is read. One PC fires each (devices/sync/tables.ts placeSchedules), so on
   * every other PC an active schedule keeps no due time; read there, it carries the next time its spec gives – its
   * display, never written to the row (firing stays with repo.nextAt/take on the PC that fires it).
   */
  private shown(schedule: Schedule): Schedule {
    if (!schedule.active || schedule.nextAt !== undefined) return schedule;
    if (schedule.spec.maxRuns !== undefined && schedule.runs >= schedule.spec.maxRuns) return schedule;
    let next: number | undefined;
    try { next = this.firstFire(schedule.spec, this.s.clock.now()); } catch { return schedule; } // a spec that no longer computes shows none
    return next === undefined ? schedule : { ...schedule, nextAt: next };
  }

  next(spec: ScheduleSpec, after: number): number | undefined { return nextFire(spec, after); }

  /**
   * The person's pause: pausedBy 'human'. B-080 (live: 45 inactive rows, all used-up one-offs, read as the person's pause
   * by the pre-B-044 fallback, so an agent's paused:false was refused): the stored pausedBy is the only rule.
   */
  private pausedByPerson(schedule: Schedule): boolean {
    return schedule.pausedBy === HUMAN_ID;
  }

  // ------------------------------------------------------------- firing

  /** First fire: a past one-off `at` still fires (late, once); everything else strictly after now. */
  private firstFire(spec: ScheduleSpec, now: number): number | undefined {
    if (isOneOff(spec) && spec.at! <= now) {
      return spec.until !== undefined && spec.at! > spec.until ? undefined : spec.at;
    }
    return nextFire(spec, now);
  }

  private fire(schedule: Schedule, now: number): void {
    const occurrence = schedule.nextAt!;
    const spec = schedule.spec;
    // Interval schedules are anchored at their previous occurrence (no drift, no catch-up storm).
    const anchored: ScheduleSpec = spec.everyMs !== undefined && spec.at === undefined ? { ...spec, at: occurrence } : spec;
    const policy = spec.catchUp ?? 'once';
    let next: number | undefined;
    let occurrences = [occurrence];
    try {
      next = nextFire(anchored, now);
      if (policy === 'skip' && now - occurrence > this.o.graceMs) occurrences = [];
      if (policy === 'all') occurrences = [occurrence, ...firesBetween(anchored, occurrence, now, this.o.maxCatchUp - 1)];
    } catch (error) {
      // A stored spec that no longer computes (e.g. restored from another version) must not
      // stop the single timer or the runtime start: switch it off, visibly.
      this.s.log?.error('schedule fire failed', { scheduleId: schedule.id, error: String(error) });
      this.deactivate(schedule.id);
      return;
    }
    if (spec.maxRuns !== undefined) occurrences = occurrences.slice(0, Math.max(0, spec.maxRuns - schedule.runs));
    const runs = schedule.runs + occurrences.length;
    const active = next !== undefined && (spec.maxRuns === undefined || runs < spec.maxRuns);
    const taken = this.repo.take(schedule.id, occurrence, {
      nextAt: active ? next : undefined, lastAt: occurrences.length ? now : schedule.lastAt ?? now,
      addRuns: occurrences.length, active, lease: `${this.lease}:${now}`,
    });
    if (!taken) return; // another process (or a re-entrant tick) fired this occurrence
    const history: ScheduleRun[] = occurrences.length ? [] : [{ at: occurrence, firedAt: now, outcome: 'skipped', note: 'Missed while the app was not running' }]; // catch-up "skip"
    for (const at of occurrences) {
      if (this.posted(schedule, at)) { history.push({ at, firedAt: now, outcome: 'skipped', note: 'Already posted by another PC' }); continue; } // 24.11.2026 (upstream 0.3.20)
      const result = this.execute(schedule, at);
      history.push(result.run);
      if (!result.more) break;
    }
    const updated = this.repo.get(schedule.id);
    if (updated) {
      this.repo.save(this.withHistory(updated, history));
      this.s.bus.emit('schedule.upserted', updated);
    }
  }

  /**
   * 24.11.2026 (upstream 0.3.20, no main PC): whether the post of this occurrence – or of a later one – is already in the
   * chat: the PC that fired while this one was away sent it, and the row came here with sync (meta.scheduleId + plannedAt,
   * fire.ts). A PC that comes back and finds its old due time then only moves on.
   */
  private posted(schedule: Schedule, occurrence: number): boolean {
    try {
      if (schedule.kind === 'message' && schedule.conversationId) {
        return this.s.db.get(
          `SELECT 1 AS hit FROM messages WHERE conversation_id = ? AND json_extract(meta, '$.scheduleId') = ? AND json_extract(meta, '$.plannedAt') >= ? LIMIT 1`,
          [schedule.conversationId, schedule.id, occurrence]) !== undefined;
      }
      // Autark-Plus #34/#61: a person reminder's stamp is its My day item (origin + due time) – one per occurrence.
      if (schedule.kind === 'timer' && !schedule.taskId) {
        return this.s.db.get('SELECT 1 AS hit FROM tasks WHERE source = ? AND due_at >= ? LIMIT 1', [scheduleSource(schedule.id), occurrence]) !== undefined;
      }
    } catch { /* an unreadable row never stops a fire */ }
    return false;
  }

  /** Runs the schedule's effect; `more` is false when the schedule was deactivated. `run` is its history line (#20). */
  private execute(schedule: Schedule, occurrence: number): { more: boolean; run: ScheduleRun } {
    const base = { at: occurrence, firedAt: this.s.clock.now() };
    try {
      const fired = fireSchedule(schedule, occurrence, this.s);
      const task = fired?.taskId ? { taskId: fired.taskId } : {};
      if (fired?.skipped) return { more: true, run: { ...base, outcome: 'skipped', note: 'The previous task is still open', ...task } };
      const personActions: ScheduleRun['personActions'] = schedule.kind === 'timer' && !schedule.taskId && schedule.ownerId === HUMAN_ID && fired?.taskId
        ? [{ state: 'pending', at: base.firedAt }] : undefined;
      return { more: true, run: { ...base, outcome: 'ok', ...task, ...(personActions ? { personActions } : {}) } };
    } catch (error) {
      if (error instanceof ScheduleGone) {
        this.deactivate(schedule.id, false);
        this.s.log?.info('schedule deactivated', { scheduleId: schedule.id, reason: error.message });
        return { more: false, run: { ...base, outcome: 'ended', note: error.message } };
      }
      this.s.log?.error('schedule fire failed', { scheduleId: schedule.id, error: String(error) });
      return { more: true, run: { ...base, outcome: 'failed', note: String(error instanceof Error ? error.message : error).slice(0, 160) } };
    }
  }

  /** #20: the schedule with `runs` appended to its history (the last SCHEDULE_HISTORY_MAX stay). */
  private withHistory(schedule: Schedule, runs: ScheduleRun[]): Schedule {
    if (runs.length) schedule.history = [...(schedule.history ?? []), ...runs].slice(-SCHEDULE_HISTORY_MAX);
    return schedule;
  }

  /** Switches a schedule off (`emit`: tell the UI now; fire() emits after its own run). */
  private deactivate(id: string, emit = true): void {
    const current = this.repo.get(id);
    if (!current) return;
    current.active = false;
    delete current.nextAt;
    this.repo.save(current);
    if (emit) this.s.bus.emit('schedule.upserted', current);
  }

  private announce(agentIds: string[]): void {
    for (const id of agentIds) this.immediate.add(id);
    if (!this.immediate.size || this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      const batch = [...this.immediate];
      this.immediate.clear();
      if (!batch.length) return;
      for (const listener of this.dueListeners) {
        try { listener(batch); } catch (error) { this.s.log?.error('onDueWakes listener failed', { error: String(error) }); }
      }
    });
  }

  private require(id: string): Schedule {
    const schedule = this.repo.get(id);
    if (!schedule) throw new WorkforceError('not_found', 'Schedule not found.', { details: { scheduleId: id } });
    return schedule;
  }
}
