// #121 × AF-016: Queue never becomes Send now. A different PC's pending line is unrelated.
// Owns: composer intent through the real queueDraft action with fake RPC. Never: a real phone or runtime.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rpc } from '../../../src/ui/lib/rpc.ts';
import { session } from '../../../src/ui/lib/session.ts';
import { systemInfo } from '../../../src/ui/lib/store.ts';
import { toasts } from '../../../src/ui/lib/toasts.ts';
import { held } from '../../../src/ui/chat/outbox.ts';
import { draftFor, updateDraft } from '../../../src/ui/chat/composer/draft.ts';
import { dispatchDraft } from '../../../src/ui/chat/composer/queue.ts';

const requests: string[] = [];
const calls: Record<string, unknown>[] = [];
(rpc as unknown as { call: unknown }).call = async (method: string, params: Record<string, unknown>) => {
  requests.push(method);
  if (method === 'queue.add') calls.push(params);
  return { ok: true };
};
session.value = { kind: 'device', capabilities: ['chat'], secure: true, allowedMethods: ['queue.add'] } as NonNullable<typeof session.value>;
systemInfo.value = { deviceId: 'pc_a' } as NonNullable<typeof systemInfo.value>;
const dispatch = (id: string) => dispatchDraft('queue', id, 'keep this', 'important', () => [], async () => {
  requests.push('messages.send');
  return true;
});

for (const state of ['offline', 'held', 'other PC', 'other chat'] as const) {
  test('explicit Queue on phone: ' + state, async () => {
    requests.length = calls.length = 0;
    toasts.value = [];
    rpc.status.value = state === 'offline' ? 'closed' : 'open';
    const id = 'ch_' + state.replace(' ', '_');
    held.value = state === 'offline' ? [] : [{
      clientId: 'req_old', deviceId: state === 'other PC' ? 'pc_b' : 'pc_a', order: 1, createdAt: Date.now(),
      params: { clientId: 'req_old', conversationId: state === 'other chat' ? 'ch_elsewhere' : id, body: 'earlier' },
    }];
    updateDraft(id, { text: '/important keep this', replyTo: 'msg_1' });
    const before = draftFor(id).peek();
    const allowed = state === 'other PC' || state === 'other chat';
    assert.equal(await dispatch(id), allowed);
    assert.ok(!requests.includes('messages.send'));
    if (!allowed) {
      assert.deepEqual(requests, []);
      assert.equal(draftFor(id).peek(), before);
      assert.match(toasts.peek().at(-1)?.body ?? '', /draft/i);
    } else {
      assert.equal(calls.length, 1);
      assert.deepEqual([calls[0].body, calls[0].priority, calls[0].replyTo], ['keep this', 'important', 'msg_1']);
      assert.equal(draftFor(id).peek().text, '');
    }
    held.value = [];
  });
}
