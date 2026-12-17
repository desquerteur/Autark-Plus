// #121: a refused message must not become eligible again when storage fails or the page closes.
// Owns: durable send permission across restarts. Never: real devices, credentials or network calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rpc } from '../../../src/ui/lib/rpc.ts';
import { RpcError } from '../../../src/ui/lib/rpc-error.ts';
import { session } from '../../../src/ui/lib/session.ts';
import { systemInfo } from '../../../src/ui/lib/store.ts';
import { pendingSends } from '../../../src/ui/chat/pending-sends.ts';
import { useOutboxStorage } from '../../../src/ui/chat/outbox-store.ts';
import { flushHeld, held, queueText, restoreHeld, retryHeld } from '../../../src/ui/chat/outbox.ts';

test('a refusal followed by failed storage writes requires a tap even after restart', async () => {
  const rows = new Map<string, unknown>();
  let writable = true;
  let calls = 0;
  useOutboxStorage({
    get: async key => rows.get(key),
    set: async (key, value) => {
      if (!writable) throw new Error('device storage unavailable');
      rows.set(key, structuredClone(value));
    },
    remove: async key => { rows.delete(key); },
    values: async () => structuredClone([...rows.values()]),
  });
  const deviceId = 'pc_home';
  const clientId = 'req_refused';
  session.value = { kind: 'device' } as NonNullable<typeof session.value>;
  systemInfo.value = { deviceId } as NonNullable<typeof systemInfo.value>;
  rpc.status.value = 'open';
  (rpc as unknown as { call: unknown }).call = async (method: string) => {
    if (method === 'system.info') return { deviceId };
    assert.equal(method, 'messages.send');
    calls++;
    writable = false;
    throw new RpcError({ code: 'forbidden', message: 'Not a member.' });
  };
  await queueText({ clientId, conversationId: 'ch_room', body: 'a line' }, deviceId, () => {});
  assert.equal(calls, 1);
  held.value = [];
  pendingSends.value = [];
  writable = true;
  await restoreHeld();
  await flushHeld();
  assert.equal(calls, 1, 'reopening must not submit a refused message');
  assert.equal(pendingSends.peek()[0]?.state, 'failed');
  writable = false;
  await retryHeld(clientId);
  assert.equal(calls, 1, 'no send without a committed retry guard');
  writable = true;
  await retryHeld(clientId);
  assert.equal(calls, 2, 'explicit retry still works');
});
