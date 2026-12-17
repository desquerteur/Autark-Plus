// #113 × #121 × #123: a late phone message belongs to the turn that receives it, not to an older turn.
// Owns: the phone RPC, pause and turn-finish interaction. Never: a real engine, phone or clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishTurn, takeRepairNotes } from '../../../src/runtime/agents/turn-finish.ts';
import { planTurn } from '../../../src/runtime/agents/turn-prepare.ts';
import type { HandlerContext } from '../../../src/runtime/rpc/table.ts';
import { fakeExtras, PHONE, s1Table } from '../rpc/s1-helpers.ts';
import { setup } from './fixture.ts';

for (const text of ['', 'Internal schedule result']) {
  test('a phone line queued during pause cannot claim an earlier ' + (text ? 'internal result' : 'silent finish'), async () => {
    const h = setup();
    const earlier = h.request({ reason: 'schedule' });
    const plan = (await planTurn(h.services, earlier))!;
    h.tom.status = 'paused';
    const params = { conversationId: h.chat.id, clientId: 'req_delayed', targetPc: 'dev_self', body: 'Is it ready?', waitedMs: 14400000 };
    const ctx = { scope: PHONE, services: h.services, extras: fakeExtras(), topics: new Set(), signal: new AbortController().signal } as unknown as HandlerContext;
    const send = () => s1Table().get('messages.send')!.handler(params as never, ctx);
    await send();
    await send(); // lost acknowledgement
    const lines = () => h.chats.messages(h.chat.id, {});
    assert.equal(lines().filter(m => m.clientId === params.clientId).length, 1);
    const question = lines().find(m => m.clientId === params.clientId)!;
    assert.equal(question.meta.waitedMs, params.waitedMs);
    assert.equal(lines().filter(m => m.meta.status?.details?.pausedAgentIds).length, 1);
    assert.equal(await planTurn(h.services, h.request()), undefined);
    finishTurn(h.services, plan, h.routed(), earlier, h.attempt({ text, stop: 'done' }));
    assert.deepEqual(takeRepairNotes(h.services, h.tom.id, plan.thread), []);
    const replies = () => lines().filter(m => m.authorId === h.tom.id && m.kind === 'text').map(m => m.body);
    assert.deepEqual(replies(), []);
    assert.equal(h.wakes.list(h.tom.id).filter(w => w.reason === 'message').length, 1);
    h.tom.status = 'idle';
    const resumed = h.request({ runId: 'run_resume' });
    const next = (await planTurn(h.services, resumed))!;
    assert.ok(next.memberCursor < question.seq);
    finishTurn(h.services, next, { ...h.routed(), lastSeq: question.seq }, resumed, h.attempt({ text: 'Ready.', stop: 'done' }));
    assert.deepEqual(replies(), ['Ready.']);
    assert.deepEqual(takeRepairNotes(h.services, h.tom.id, next.thread), []);
  });
}

for (const paused of [false, true]) {
  for (const text of ['', 'Internal schedule result']) {
    test('normal message during an unsteered scheduled turn: paused=' + paused + ', silent=' + !text, async () => {
      const h = setup();
      const scheduled = h.request({ reason: 'schedule' });
      const plan = (await planTurn(h.services, scheduled))!;
      if (paused) h.tom.status = 'paused';
      const question = h.chats.send({ conversationId: h.chat.id, authorId: 'human', body: 'Is it ready?' });
      finishTurn(h.services, plan, h.routed(), scheduled, h.attempt({ text, stop: 'done' }));
      assert.deepEqual(takeRepairNotes(h.services, h.tom.id, plan.thread), []);
      const replies = () => h.chats.messages(h.chat.id, {}).filter(m => m.authorId === h.tom.id && m.kind === 'text').map(m => m.body);
      assert.deepEqual(replies(), []);
      if (paused) h.tom.status = 'idle';
      const next = h.request({ runId: 'run_next' });
      const received = (await planTurn(h.services, next))!;
      assert.ok(received.memberCursor < question.seq);
      finishTurn(h.services, received, { ...h.routed(), lastSeq: question.seq }, next, h.attempt({ text: 'Ready.', stop: 'done' }));
      assert.deepEqual(replies(), ['Ready.']);
      assert.deepEqual(takeRepairNotes(h.services, h.tom.id, plan.thread), []);
    });
  }
}
