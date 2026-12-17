// Pause / Resume of an agent (0.3.24): agents.update takes patch.status – 'paused' and 'idle' only, the runtime's own
// 'working', 'waiting' and 'error' stay refused –; a paused agent's wakes wait and Resume starts them without a restart; a
// Resume while a turn still runs keeps the agent 'working'.
// Owns: these assertions only. Never: the UI's DOM or a real engine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HandlerTable, type HandlerContext } from '../../../src/runtime/rpc/table.ts';
import { register as registerOrg, updateAgent } from '../../../src/runtime/rpc/handlers/org.ts';
import type { RuntimeServices } from '../../../src/runtime/contracts.ts';
import type { ClientScope } from '../../../src/shared/api/protocol.ts';
import { WorkforceError } from '../../../src/shared/errors.ts';
import type { Agent } from '../../../src/shared/model/org.ts';
import { agent } from '../chat/harness.ts';
import { flush, openWakes, setup } from '../dispatcher/fakes.ts';
import { coreFixture, fakeWatch } from '../agent-core/fixture.ts';

const OWNER: ClientScope = { kind: 'owner' };
const refused = (error: unknown) => error instanceof WorkforceError && error.code === 'bad_request';

test('agents.update: the status can be set to paused and back to idle – nothing else from outside', async () => {
  const f = coreFixture({ watch: fakeWatch().watch });
  try {
    const tom = f.org.create({ name: 'Tom', instructions: 'A.', createdBy: 'human' });
    const services = { org: f.org, db: f.db, clock: f.time } as unknown as RuntimeServices;
    const table = new HandlerTable();
    registerOrg(table);
    const call = async (patch: Record<string, unknown>) => table.get('agents.update')!.handler({ id: tom.id, patch } as never,
      { scope: OWNER, services, extras: {}, topics: new Set(), signal: new AbortController().signal } as unknown as HandlerContext) as Agent;

    assert.equal((await call({ status: 'paused' })).status, 'paused');
    assert.equal(f.org.require(tom.id).status, 'paused');
    assert.equal((await call({ status: 'idle' })).status, 'idle');
    for (const status of ['working', 'waiting', 'error', 'sleeping', 7, null]) {
      await assert.rejects(call({ status }), refused, `${String(status)} is refused`);
      assert.equal(f.org.require(tom.id).status, 'idle', `${String(status)} changed nothing`);
    }
  } finally { f.cleanup(); }
});

test('Resume: the wakes a paused agent kept start by themselves; a Resume during a turn keeps the agent working', async () => {
  const h = setup();
  h.org.add(agent('ag_tom', 'Tom'));
  // The fake org's update: what the real service does for a status patch (saves it, announces the agent).
  Object.assign(h.org, {
    update(id: string, patch: Partial<Agent>) { const saved = Object.assign(h.org.require(id), patch); h.bus.emit('agent.upserted', saved); return saved; },
  });
  const ctx = { services: h.services } as unknown as HandlerContext;
  const chat = h.chats.create({ agentIds: ['ag_tom'], createdBy: 'human' });
  h.dispatcher.start();

  assert.equal(updateAgent({ id: 'ag_tom', patch: { status: 'paused' } }, ctx, 'human').status, 'paused');
  h.chats.send({ conversationId: chat.id, body: 'while you are paused', authorId: 'human' });
  await flush();
  assert.equal(h.executor.calls.length, 0, 'no turn while paused');
  assert.equal(openWakes(h.db).length, 1, 'the wake waits');
  h.chats.send({ conversationId: chat.id, body: 'second message during pause', authorId: 'human' });
  await flush();
  assert.equal(h.executor.calls.length, 0, 'another message cannot unpause the agent');

  assert.equal(updateAgent({ id: 'ag_tom', patch: { status: 'idle' } }, ctx, 'human').status, 'idle');
  await flush();
  assert.equal(h.executor.calls.length, 1, 'Resume started the waiting work');
  assert.equal(h.executor.last().request.agentId, 'ag_tom');

  // Resume while the turn runs (paused and resumed again within it): the status stays 'working', the turn is not touched.
  assert.equal(updateAgent({ id: 'ag_tom', patch: { status: 'paused' } }, ctx, 'human').status, 'paused');
  assert.equal(updateAgent({ id: 'ag_tom', patch: { status: 'idle' } }, ctx, 'human').status, 'working');
  assert.equal(h.executor.last().request.signal.aborted, false);
  h.executor.last().finish();
  await flush();
  assert.equal(h.executor.calls.length, 1);
  assert.equal(openWakes(h.db).length, 0, 'the queued work was settled once');
  await h.dispatcher.stop();
});

test('Pause mid-turn holds normal and important messages even on a steerable engine', async () => {
  const h = setup();
  h.org.add(agent('ag_tom', 'Tom'));
  const chat = h.chats.create({ agentIds: ['ag_tom'], createdBy: 'human' });
  h.dispatcher.start();
  try {
    const first = h.chats.send({ conversationId: chat.id, body: 'first', authorId: 'human' });
    await flush();
    const turn = h.executor.last();
    let steered = 0;
    const control = turn.request.control;
    control.lastSeq = first.seq;
    control.engine = { steer: async () => { steered++; return true; } } as unknown as typeof control.engine;
    h.org.setStatus('ag_tom', 'paused');
    h.chats.send({ conversationId: chat.id, body: 'next', authorId: 'human' });
    await flush();
    h.chats.send({ conversationId: chat.id, body: 'important too', authorId: 'human', priority: 'important' });
    await flush();
    assert.equal(steered, 0, 'neither line went into the running turn');
    assert.equal(turn.request.signal.aborted, false, 'no urgent cut');
    turn.finish();
    await flush();
    assert.equal(h.org.require('ag_tom').status, 'paused');
    assert.equal(h.executor.calls.length, 1);
    assert.ok(openWakes(h.db).length);
    h.org.setStatus('ag_tom', 'idle');
    await flush();
    assert.equal(h.executor.calls.length, 2);
    assert.equal(h.executor.last().request.conversationId, chat.id);
    h.executor.last().finish();
    await flush();
    assert.equal(openWakes(h.db).length, 0);
  } finally { await h.dispatcher.stop(); }
});

for (const kind of ['reminder', 'routine'] as const) {
  test(`Pause holds three ${kind} occurrences for exactly one turn on Resume`, async () => {
    const h = setup();
    const ownerId = 'ag_tom';
    h.org.add(agent(ownerId, 'Tom', { status: 'paused' }));
    h.dispatcher.start();
    try {
      const everyMs = 30 * 60_000;
      const schedule = h.scheduler.create({
        ownerId, kind, title: 'Review', spec: { everyMs, tz: 'UTC' },
        payload: kind === 'routine' ? { taskTemplate: { title: 'Review' } } : { note: 'Review' },
      });
      for (let i = 0; i < 3; i++) {
        h.clock.set(schedule.nextAt! + i * everyMs);
        h.scheduler.tick('timer');
        h.ownership.pass();
        await flush();
        assert.equal(h.executor.calls.length, 0);
      }
      assert.ok(openWakes(h.db).length);
      const tasks = h.tasks.list({ assigneeId: ownerId });
      assert.equal(tasks.length, kind === 'routine' ? 1 : 0);
      h.org.setStatus(ownerId, 'idle');
      await flush();
      assert.equal(h.executor.calls.length, 1);
      assert.equal(h.executor.last().request.taskId, tasks[0]?.id);
      h.executor.last().finish();
      await flush();
      h.scheduler.tick('power');
      await flush();
      assert.equal(h.executor.calls.length, 1);
      assert.equal(openWakes(h.db).length, 0);
    } finally { await h.dispatcher.stop(); }
  });
}

test('the sender sees a quiet queue receipt only for the paused addressee, not every paused group member', async () => {
  const h = setup();
  h.org.add(agent('ag_tom', 'Tom', { status: 'paused' }));
  h.org.add(agent('ag_ada', 'Ada'));
  const chat = h.chats.create({ agentIds: ['ag_tom', 'ag_ada'], createdBy: 'human' });
  const receipts = () => h.chats.messages(chat.id, {}).filter(m => m.meta.status?.details?.pausedAgentIds);
  h.chats.send({ conversationId: chat.id, body: 'for Ada', authorId: 'human', mentions: ['ag_ada'] });
  await flush();
  assert.equal(receipts().length, 0);
  const line = h.chats.send({ conversationId: chat.id, body: 'for Tom', authorId: 'human', mentions: ['ag_tom'] });
  await flush();
  assert.equal(receipts().length, 1);
  const [receipt] = receipts();
  assert.equal(receipt.kind, 'status');
  assert.equal(receipt.silent, true);
  assert.match(receipt.body, /Tom.*paused.*queued/i);
  assert.equal(receipt.meta.status?.details?.messageId, line.id);
  assert.doesNotMatch(receipt.body, /for Tom/);
  h.org.setStatus('ag_tom', 'idle');
  h.chats.send({ conversationId: chat.id, body: 'again', authorId: 'human', mentions: ['ag_tom'] });
  await flush();
  assert.equal(receipts().length, 1);
});

test('a direct message to a paused agent gets one receipt and no extra wake', async () => {
  const h = setup();
  h.org.add(agent('ag_tom', 'Tom', { status: 'paused' }));
  const chat = h.chats.create({ agentIds: ['ag_tom'], createdBy: 'human' });
  h.chats.send({ conversationId: chat.id, body: 'hello', authorId: 'human', priority: 'important' });
  await flush();
  const receipts = h.chats.messages(chat.id, {}).filter(m => m.meta.status?.details?.pausedAgentIds);
  assert.equal(receipts.length, 1);
  assert.deepEqual(receipts[0].meta.status?.details?.pausedAgentIds, ['ag_tom']);
  assert.equal(openWakes(h.db).length, 1);
});
