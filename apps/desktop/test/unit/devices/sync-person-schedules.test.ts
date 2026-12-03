// Upstream 0.3.20, no main PC (24.11.2026; Plus port 27.11.2026): the person's schedules fire on the CEO PC with the
// smallest id among those that are not gone (home.ts firesHere – out of reach for TAKEOVER_MS) instead of on the smallest
// PC whatever it does, so nothing is lost while that one is off. And nothing fires twice when it comes back: a posted
// message of the schedule (meta.scheduleId/plannedAt) is the stamp in the synced rows. Plus has no person rings in the task
// watch, so upstream's ring cases have no counterpart; Plus has no takeover watch either – person-fallback.ts starts the
// clock and places the schedules again once a PC passes TAKEOVER_MS.
// Owns: these assertions only. Never: real timers, network or engines.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HUMAN_ID } from '../../../src/shared/ids.ts';
import { scheduleSource } from '../../../src/shared/model/origin.ts';
import { TAKEOVER_MS, watchAwayFrom } from '../../../src/runtime/devices/sync/home.ts';
import { placeSchedules } from '../../../src/runtime/devices/sync/tables.ts';
import { watchPersonFallback } from '../../../src/runtime/devices/sync/person-fallback.ts';
import { link, makePc, Net, settle, type Pc } from './sync-net.ts';

const HOUR = 3_600_000;
const due = (pc: Pc, id: string) => pc.h.db.get<{ next_at: number | null }>('SELECT next_at FROM schedules WHERE id = ?', [id])?.next_at ?? null;

/** dev_a (the smaller id) and dev_b, linked; `watch`: both watch their links. `leave` takes dev_a out of reach, `back` brings it again. */
function twoPcs(watch = true) {
  const net = new Net();
  const a = makePc(net, 'dev_a');
  const b = makePc(net, 'dev_b');
  link(a, b);
  if (watch) for (const pc of [a, b]) watchAwayFrom(pc.h.db, pc.h.clock.now());
  const leave = () => { net.pcs.delete('dev_a'); b.repo.patch('dev_a', { status: 'offline', lastSeenAt: b.h.clock.now() }); };
  const back = () => { net.pcs.set('dev_a', a); b.repo.patch('dev_a', { status: 'online', lastSeenAt: b.h.clock.now() }); };
  return { net, a, b, leave, back };
}

test('the person\'s schedule moves to the next PC once the smallest is gone for 2 minutes, and back when it returns', async () => {
  const { a, b, leave, back } = twoPcs();
  const tea = a.h.scheduler.create({ ownerId: HUMAN_ID, kind: 'message', conversationId: 'ch_tea', title: 'Tea', spec: { everyMs: HOUR }, payload: { body: 'Tea' } });
  await settle();
  assert.deepEqual([due(a, tea.id) !== null, due(b, tea.id) !== null], [true, false], 'dev_a is there: it fires on dev_a');

  leave();
  b.h.clock.advance(TAKEOVER_MS - 1_000);
  placeSchedules(b.h.services);
  assert.equal(due(b, tea.id), null, 'under 2 minutes: dev_b waits for it');
  b.h.clock.advance(1_000);
  placeSchedules(b.h.services);
  assert.notEqual(due(b, tea.id), null, 'dev_a is gone: dev_b fires the person\'s schedule');

  back();
  placeSchedules(b.h.services); // a link that comes up places them again (service.ts)
  assert.equal(due(b, tea.id), null, 'dev_a is back: it fires there again, no main PC stays on dev_b');
});

test('the smaller PC comes back after the other fired: the post is not sent twice and its old due time only moves on', async () => {
  const { a, b, leave, back } = twoPcs();
  const chat = a.h.chats.create({ agentIds: [], createdBy: HUMAN_ID });
  const tea = a.h.scheduler.create({ ownerId: HUMAN_ID, kind: 'message', conversationId: chat.id, title: 'Tea', spec: { everyMs: HOUR }, payload: { body: 'Tea' } });
  await settle();
  const posts = (pc: Pc) => pc.h.chats.messages(chat.id).filter((message) => message.meta?.via === 'schedule');
  assert.equal(due(b, tea.id), null);

  leave(); // dev_a is off from now on – its due time (in 1 h) stays in its row
  b.h.clock.advance(TAKEOVER_MS);
  placeSchedules(b.h.services);
  b.h.clock.advance(HOUR);
  b.h.scheduler.tick();
  assert.equal(posts(b).length, 1, 'dev_b fired it while dev_a was away');

  back();
  a.h.clock.advance(HOUR + TAKEOVER_MS + HOUR); // dev_a starts again: its own due time is long over
  assert.ok(await a.sync.catchUp('dev_b', undefined), 'the rows of dev_b reach dev_a');
  await settle();
  assert.equal(posts(a).length, 1, 'the post came along');
  a.h.scheduler.tick();
  assert.equal(posts(a).length, 1, 'dev_a sees the stamp (plannedAt) and does not fire the missed hour again');
  assert.ok((due(a, tea.id) ?? 0) > a.h.clock.now(), 'its due time moved on to the next hour');
  placeSchedules(b.h.services);
  assert.equal(due(b, tea.id), null, 'and dev_b stops firing it');
});

test('Autark-Plus #34: a person reminder makes one My day item per occurrence, even when the PC that missed it comes back', async () => {
  const { a, b, leave, back } = twoPcs();
  const water = a.h.scheduler.create({ ownerId: HUMAN_ID, kind: 'timer', title: 'Drink water', spec: { everyMs: HOUR }, payload: {} });
  await settle();
  const items = (pc: Pc) => pc.h.db.all<{ id: string; due_at: number }>('SELECT id, due_at FROM tasks WHERE source = ?', [scheduleSource(water.id)]);

  leave();
  b.h.clock.advance(TAKEOVER_MS);
  placeSchedules(b.h.services);
  b.h.clock.advance(HOUR);
  b.h.scheduler.tick();
  assert.equal(items(b).length, 1, 'dev_b put the reminder on My day while dev_a was away');

  back();
  a.h.clock.advance(HOUR + TAKEOVER_MS + 1_000);
  assert.ok(await a.sync.catchUp('dev_b', undefined));
  await settle();
  assert.equal(items(a).length, 1, 'the My day item came along');
  a.h.scheduler.tick();
  assert.deepEqual(items(a).map((row) => row.due_at), items(b).map((row) => row.due_at), 'no second item for the same occurrence');
});

test('without the watch the old rule stands: the smallest PC fires, however long it is away', async () => {
  const { a, b, leave } = twoPcs(false);
  const tea = a.h.scheduler.create({ ownerId: HUMAN_ID, kind: 'message', conversationId: 'ch_tea', title: 'Tea', spec: { everyMs: HOUR }, payload: { body: 'Tea' } });
  await settle();
  leave();
  b.h.clock.advance(TAKEOVER_MS * 10);
  placeSchedules(b.h.services);
  assert.equal(due(b, tea.id), null);
});

test('the fallback watch places the schedules again once my PC has been out of reach for TAKEOVER_MS, and stops when it is back', async () => {
  const net = new Net();
  const a = makePc(net, 'dev_a');
  const b = makePc(net, 'dev_b');
  link(a, b);
  const armed: Array<{ fn: () => void; ms: number; live: boolean }> = [];
  const timers = { set: (fn: () => void, ms: number) => { const one = { fn, ms, live: true }; armed.push(one); return one; }, clear: (h: unknown) => { (h as { live: boolean }).live = false; } };
  let placed = 0;
  const stop = watchPersonFallback(b.h.services, () => { placed++; placeSchedules(b.h.services); }, timers);
  const tea = a.h.scheduler.create({ ownerId: HUMAN_ID, kind: 'message', conversationId: 'ch_tea', title: 'Tea', spec: { everyMs: HOUR }, payload: { body: 'Tea' } });
  await settle();
  assert.equal(armed.filter((t) => t.live).length, 0, 'dev_a is online: nothing armed');

  net.pcs.delete('dev_a');
  b.repo.patch('dev_a', { status: 'offline', lastSeenAt: b.h.clock.now() });
  b.h.bus.emit('device.upserted', { ...b.repo.get('dev_a')!, status: 'offline' } as never);
  const timer = armed.find((t) => t.live)!;
  assert.ok(timer && timer.ms > TAKEOVER_MS && timer.ms <= TAKEOVER_MS + 5_000, 'one timer, a little past the mark');
  b.h.clock.advance(timer.ms);
  timer.live = false; timer.fn();
  assert.equal(placed, 1);
  assert.notEqual(due(b, tea.id), null, 'dev_b fires the person\'s schedule now');

  b.repo.patch('dev_a', { status: 'offline', lastSeenAt: b.h.clock.now() });
  b.h.bus.emit('device.upserted', { ...b.repo.get('dev_a')!, status: 'offline' } as never);
  const second = armed.find((t) => t.live)!;
  b.h.bus.emit('device.upserted', { ...b.repo.get('dev_a')!, status: 'online' } as never);
  assert.equal(second.live, false, 'back online: the timer is cleared (service.ts places them at once)');
  stop();
});
