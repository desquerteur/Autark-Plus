// #121: replay after the first wake has already finished, not just while it can coalesce.
// Owns: chat/dispatcher integration. Never: runs a live agent or contacts a device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatServiceImpl } from '../../../src/runtime/chat/service.ts';
import { agent } from './harness.ts';
import { flush, setup } from '../dispatcher/fakes.ts';

test('a late phone retry after service restart cannot start another agent turn', async () => {
  const h = setup();
  h.org.add(agent('ag_tom', 'Tom'));
  const chat = h.chats.create({ agentIds: ['ag_tom'], createdBy: 'human' });
  h.dispatcher.start();
  try {
    const input = { conversationId: chat.id, body: 'Review once', authorId: 'human', clientId: 'req_queued_once' };
    const first = h.chats.send(input);
    await flush();
    assert.equal(h.executor.calls.length, 1);
    h.executor.last().finish();
    await flush();
    h.chats.dispose();
    const restarted = new ChatServiceImpl(h.services, { liveGapMs: 0 });
    Object.assign(h.services, { chats: restarted });
    try {
      assert.equal(restarted.send(input).id, first.id);
      await flush();
      assert.equal(restarted.messages(chat.id, {}).filter(m => m.clientId === input.clientId).length, 1);
      assert.equal(h.executor.calls.length, 1);
    } finally { restarted.dispose(); }
  } finally { await h.dispatcher.stop(); }
});
