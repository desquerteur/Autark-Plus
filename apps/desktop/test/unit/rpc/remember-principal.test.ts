// Only an authenticated person may move the person's remembered chat destination.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agent } from '../chat/harness.ts';
import { TestClient, rpcFixture, s1Table, PHONE } from './s1-helpers.ts';

import { register as chatFiles } from '../../../src/runtime/rpc/handlers/chat-files.ts';

for (const method of ['ui.saveDraft', 'chats.markRead', 'chats.direct', 'messages.send', 'chats.create']) {
  test('remembered chat principal: ' + method, async (t) => {
    const table = s1Table(); chatFiles(table);
    const f = rpcFixture({ table }); t.after(f.cleanup);
    f.org.add(agent('ag_ava', 'Ava')); f.org.add(agent('ag_ben', 'Ben'));
    const mine = f.chats.create({ agentIds: ['ag_ava'], createdBy: 'human' });
    const other = f.chats.create({ agentIds: ['ag_ava'], createdBy: 'human' });
    const person = new TestClient(f.server, { kind: 'owner', person: true });
    const last = async () => (await person.call<{ lastConversationId?: string }>('ui.state')).lastConversationId;
    const params = method === 'ui.saveDraft' ? { conversationId: other.id, text: '' }
      : method === 'chats.markRead' ? { id: other.id, seq: 0 }
      : method === 'chats.direct' ? { memberId: 'ag_ben' }
      : method === 'messages.send' ? { conversationId: other.id, body: 'hello' }
      : { agentIds: ['ag_ava'] };
    for (const scope of [{ kind: 'owner' as const }, { kind: 'owner' as const, agentId: 'ag_ava' }, { kind: 'owner' as const, person: true as const, agentId: 'ag_ava' }]) {
      await person.call('ui.saveDraft', { conversationId: mine.id, text: '' });
      assert.equal(await last(), mine.id);
      await new TestClient(f.server, scope).call(method, params);
      assert.equal(await last(), mine.id, JSON.stringify(scope) + ' must not move the person');
    }
    await person.call(method, params);
    assert.notEqual(await last(), mine.id, 'person operation remembers its destination');
    await new TestClient(f.server, PHONE).call('ui.saveDraft', { conversationId: mine.id, text: '' });
    assert.equal(await last(), mine.id, 'paired phone can move it');
  });
}
