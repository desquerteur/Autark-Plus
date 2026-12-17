// #121: adapt upstream 884fed33's seven offline-send checks to the Plus phone queue.
// Owns: retries, ordering, storage, decisions and the three-hour boundary. Never: real accounts or a live PC.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Message } from '../../../src/shared/model/chat.ts';
import { rpc } from '../../../src/ui/lib/rpc.ts';
import { LOST_TEXT, NOT_SENT_PHONE, RpcError } from '../../../src/ui/lib/rpc-error.ts';
import type { KeyValue } from '../../../src/ui/lib/take-store.ts';

// The PC: one message per (chat, clientId), like ChatService.send's double-send guard.
const pc = new Map<string, Message>();
let seq = 0;
let connected = 'pc_home';
const sends: Array<Record<string, unknown>> = [];
/** How the next messages.send goes: 'store' answers, 'unsent' never left the phone, 'lost' arrived but its answer did not, 'refused' is a final no. */
let mode: 'store' | 'unsent' | 'lost' | 'refused' = 'store';
const openListeners: Array<() => void> = [];
(rpc as unknown as { onOpen: unknown }).onOpen = (fn: () => void) => { openListeners.push(fn); return () => undefined; };
(rpc as unknown as { call: unknown }).call = async (method: string, params: Record<string, unknown>) => {
  if (method === 'system.info') return { deviceId: connected };
  if (method !== 'messages.send') return { ok: true };
  if (mode === 'unsent') throw new RpcError({ code: 'unavailable', message: NOT_SENT_PHONE });
  if (mode === 'refused') throw new RpcError({ code: 'forbidden', message: 'Only members can post in this chat.' });
  sends.push(params);
  const key = `${params.conversationId}/${params.clientId}`;
  let message = pc.get(key);
  if (!message) {
    message = {
      id: `msg_${++seq}`, conversationId: String(params.conversationId), seq, authorId: 'human', authorKind: 'human', kind: 'text',
      body: String(params.body), attachments: [], mentions: [], priority: 'normal', state: 'final', silent: false, meta: {},
      createdAt: 1000 + seq, clientId: String(params.clientId),
    };
    pc.set(key, message);
  }
  if (mode === 'lost') throw new RpcError({ code: 'unavailable', message: LOST_TEXT });
  return message;
};

const memory = new Map<string, unknown>();
const kv: KeyValue = {
  get: async (key) => memory.get(key),
  set: async (key, value) => { memory.set(key, structuredClone(value)); },
  remove: async (key) => { memory.delete(key); },
  values: async (prefix) => [...memory.entries()].filter(([key]) => key.startsWith(prefix)).map(([, value]) => value),
};

const { draftFor, updateDraft } = await import('../../../src/ui/chat/composer/draft.ts');
const { sendDraft, resendPending } = await import('../../../src/ui/chat/composer/send.ts');
const { pendingSends, unsentLines } = await import('../../../src/ui/chat/pending-sends.ts');
const { flushHeld, restoreHeld, decideHeld, reviewLines, reviewOpen, held, REVIEW_AFTER_MS } = await import('../../../src/ui/chat/outbox.ts');
const { useOutboxStorage } = await import('../../../src/ui/chat/outbox-store.ts');
const { messagesFor, systemInfo, loaded, drafts } = await import('../../../src/ui/lib/store.ts');
const { session } = await import('../../../src/ui/lib/session.ts');
session.value = { kind: 'device', capabilities: [], secure: true, allowedMethods: [] } as unknown as NonNullable<typeof session.value>;
systemInfo.value = { deviceId: 'pc_home' } as NonNullable<typeof systemInfo.value>;
useOutboxStorage(kv);

/** What the chat shows: its stored messages, then its unsent lines (state and error in brackets). */
function shown(conversationId: string): string[] {
  const list = messagesFor(conversationId).peek();
  const lines = unsentLines(pendingSends.peek().filter((line) => line.conversationId === conversationId), list);
  return [...list.map((message) => message.body), ...lines.map((line) => `${line.body} [${line.state}${line.error ? `: ${line.error}` : ''}]`)];
}

/** The network is back: the socket opens and every rpc.open listener runs (the store would reload, the outbox flushes). */
async function reconnect(): Promise<void> {
  rpc.status.value = 'open';
  for (const fn of openListeners) fn();
  await flushHeld();
}

const storedFor = (conversationId: string): number => [...pc.keys()].filter((key) => key.startsWith(`${conversationId}/`)).length;

test('a line sent offline keeps its clock and goes by itself once the PC answers again – exactly once', async () => {
  rpc.status.value = 'closed';
  messagesFor('ch_air').value = [];
  mode = 'unsent'; // the queue gave up after 8 s: nothing went out
  updateDraft('ch_air', { text: 'sent in flight mode' });
  await sendDraft({ conversationId: 'ch_air', body: 'sent in flight mode', level: 'normal', mentions: () => [] });
  assert.deepEqual(shown('ch_air'), ['sent in flight mode [sending]'], 'waiting with its clock, no "Not confirmed" and no Send again');
  assert.equal(draftFor('ch_air').peek().text, '', 'the words stand in the chat, not back in the field');
  mode = 'store';
  await reconnect();
  assert.equal(storedFor('ch_air'), 1, 'it arrived without a tap');
  assert.deepEqual(shown('ch_air'), ['sent in flight mode'], 'once, as the stored message');
  assert.equal(pendingSends.peek().some((line) => line.conversationId === 'ch_air'), false);
});

test('the first try did arrive but its answer was lost: sent again with the same clientId, the PC shows it once', async () => {
  rpc.status.value = 'open';
  messagesFor('ch_lost').value = [];
  mode = 'lost';
  updateDraft('ch_lost', { text: 'answer went missing' });
  await sendDraft({ conversationId: 'ch_lost', body: 'answer went missing', level: 'normal', mentions: () => [] });
  rpc.status.value = 'closed';
  assert.deepEqual(shown('ch_lost'), ['answer went missing [sending]']);
  const first = sends.at(-1)!;
  mode = 'store';
  await reconnect();
  assert.equal(sends.at(-1)!.clientId, first.clientId, 'the same clientId again');
  assert.equal(storedFor('ch_lost'), 1, 'the PC holds it once');
  assert.deepEqual(shown('ch_lost'), ['answer went missing']);
});

test('lines that waited go in the order they were written; one that went no further waits for the next connection', async () => {
  rpc.status.value = 'closed';
  messagesFor('ch_order').value = [];
  mode = 'unsent';
  for (const body of ['one', 'two', 'three']) {
    updateDraft('ch_order', { text: body });
    await sendDraft({ conversationId: 'ch_order', body, level: 'normal', mentions: () => [] });
  }
  mode = 'store';
  const before = sends.length;
  await reconnect();
  assert.deepEqual(sends.slice(before).map((params) => params.body), ['one', 'two', 'three']);
  assert.deepEqual(shown('ch_order'), ['one', 'two', 'three']);
});

test('a send the PC refused is a real failure: Send again, and no automatic retry', async () => {
  rpc.status.value = 'open';
  messagesFor('ch_no').value = [];
  mode = 'refused';
  updateDraft('ch_no', { text: 'not allowed here' });
  assert.equal(await sendDraft({ conversationId: 'ch_no', body: 'not allowed here', level: 'normal', mentions: () => [] }), false);
  assert.deepEqual(shown('ch_no'), ['not allowed here [failed: Only members can post in this chat.]']);
  mode = 'store';
  const before = sends.length;
  await reconnect();
  assert.equal(sends.length, before, 'nothing goes by itself');
  assert.deepEqual(shown('ch_no'), ['not allowed here [failed: Only members can post in this chat.]']);
  const line = pendingSends.peek().find((item) => item.conversationId === 'ch_no')!;
  assert.equal(await resendPending(line.clientId), true, 'Send again still works');
  assert.deepEqual(shown('ch_no'), ['not allowed here']);
});

test('a Send again that meets no connection waits in the outbox instead of failing again', async () => {
  rpc.status.value = 'open';
  messagesFor('ch_again').value = [];
  mode = 'refused';
  await sendDraft({ conversationId: 'ch_again', body: 'second chance', level: 'normal', mentions: () => [] });
  const line = pendingSends.peek().find((item) => item.conversationId === 'ch_again')!;
  rpc.status.value = 'closed';
  await resendPending(line.clientId);
  assert.deepEqual(shown('ch_again'), ['second chance [sending]']);
  mode = 'store';
  await reconnect();
  assert.deepEqual(shown('ch_again'), ['second chance']);
  assert.equal(storedFor('ch_again'), 1);
});

test('a waiting line survives the app being closed: kept on the device, restored with its clock, sent once', async () => {
  rpc.status.value = 'closed';
  messagesFor('ch_kept').value = [];
  mode = 'unsent';
  await sendDraft({ conversationId: 'ch_kept', body: 'keep me', level: 'normal', mentions: () => [] });
  const line = pendingSends.peek().find((item) => item.conversationId === 'ch_kept')!;
  const kept = [...memory.values()].find((value) => (value as { clientId?: string }).clientId === line.clientId);
  assert.ok(kept, 'the waiting line is in the device storage');
  // A new start of the app: this page's memory is gone, the device storage is not.
  pendingSends.value = pendingSends.peek().filter((item) => item.clientId !== line.clientId);
  assert.deepEqual(shown('ch_kept'), []);
  await restoreHeld();
  assert.deepEqual(shown('ch_kept'), ['keep me [sending]'], 'back with its clock');
  mode = 'store';
  await reconnect();
  assert.equal(storedFor('ch_kept'), 1);
  assert.deepEqual(shown('ch_kept'), ['keep me']);
  assert.equal([...memory.values()].some((value) => (value as { clientId?: string }).clientId === line.clientId), false, 'sent: no longer kept');
});

test('a line with a pasted key waits in memory only, never in the device storage', async () => {
  rpc.status.value = 'closed';
  messagesFor('ch_key').value = [];
  mode = 'unsent';
  const body = 'my key ' + 'sk-ant-api03-' + 'a'.repeat(100);
  await sendDraft({ conversationId: 'ch_key', body, level: 'normal', mentions: () => [] });
  assert.equal(shown('ch_key').length, 1);
  assert.equal([...memory.values()].some((value) => JSON.stringify(value).includes('sk-ant-')), false);
  mode = 'store';
  await reconnect();
  assert.equal(storedFor('ch_key'), 1);
});

const write = (conversationId: string, body: string) => sendDraft({ conversationId, body, level: 'normal', mentions: () => [] });

test('over three hours asks once across chats; closing and reopening after eight days sends nothing', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  rpc.status.value = 'closed';
  await write('ch_a', 'one');
  await write('ch_a', 'two');
  await write('ch_b', 'three');
  now += REVIEW_AFTER_MS + 60000;
  const before = sends.length;
  await reconnect();
  assert.equal(reviewOpen.value, true);
  assert.deepEqual(reviewLines.value.map(line => line.params.body), ['one', 'two', 'three']);
  reviewOpen.value = false;
  await write('ch_a', 'four');
  await write('ch_c', 'independent');
  assert.equal(reviewOpen.value, false);
  assert.deepEqual(sends.slice(before).map(p => p.body), ['independent']);
  now += 8 * 86400000;
  held.value = [];
  pendingSends.value = [];
  await restoreHeld();
  await reconnect();
  assert.equal(sends.length, before + 1);
  assert.equal(reviewLines.value.length, 4);
  const ids = reviewLines.value.map(l => l.clientId);
  await decideHeld([ids[1]], 'send');
  assert.equal(sends.length, before + 1, 'cannot skip the first message');
  await decideHeld([ids[1]], 'delete');
  await Promise.all([decideHeld(ids, 'send'), decideHeld(ids, 'send')]);
  assert.deepEqual(sends.slice(before).filter(p => p.conversationId === 'ch_a').map(p => p.body), ['one', 'four']);
  assert.equal(storedFor('ch_b'), 1);
  assert.equal(memory.size, 0);
});

test('2h59 goes automatically only on the correct PC; at send time 3h01 requires approval', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  rpc.status.value = 'closed';
  await write('ch_age', 'young');
  now += REVIEW_AFTER_MS - 60000;
  connected = 'pc_other';
  await reconnect();
  assert.equal(storedFor('ch_age'), 0);
  connected = 'pc_home';
  await reconnect();
  assert.equal(storedFor('ch_age'), 1);
  assert.equal(sends.at(-1)?.waitedMs, REVIEW_AFTER_MS - 60000);
  rpc.status.value = 'closed';
  await write('ch_age', 'old');
  now += REVIEW_AFTER_MS + 60000;
  await write('ch_age', 'behind');
  await reconnect();
  assert.equal(reviewLines.value.length, 1);
  const old = reviewLines.value[0].clientId;
  now += REVIEW_AFTER_MS + 60000;
  await decideHeld([old], 'delete');
  assert.equal(storedFor('ch_age'), 1, 'the following message itself aged past three hours');
  assert.equal(reviewLines.value[0].params.body, 'behind');
  await decideHeld([reviewLines.value[0].clientId], 'send');
  assert.equal(storedFor('ch_age'), 2);
});

test('a password assignment waits in memory only, and deleting it never forwards it', async () => {
  rpc.status.value = 'closed';
  await write('ch_private', 'password: example-not-a-real-password');
  assert.equal(memory.size, 0);
  assert.equal(held.value[0].memoryOnly, true);
  await decideHeld([held.value[0].clientId], 'delete');
  await reconnect();
  assert.equal(storedFor('ch_private'), 0);
});

test('three stale lines in two chats: one question, Send all preserves order within a chat and never repeats', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  rpc.status.value = 'closed';
  await Promise.all([write('ch_first', 'A'), write('ch_second', 'B'), write('ch_first', 'C')]);
  now += REVIEW_AFTER_MS + 1;
  await reconnect();
  const ids = reviewLines.peek().map(l => l.clientId);
  assert.equal(ids.length, 3);
  assert.equal(reviewOpen.peek(), true);
  await decideHeld(ids, 'send');
  await reconnect();
  assert.deepEqual(sends.filter(p => p.conversationId === 'ch_first').map(p => p.body), ['A', 'C']);
  assert.deepEqual(sends.filter(p => p.conversationId === 'ch_second').map(p => p.body), ['B']);
  assert.equal(reviewOpen.peek(), false);
});

test('restart after a lost reply and exactly three hours: the same id goes out, with one stored message', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  mode = 'lost';
  await write('ch_restart', 'retry me');
  const id = held.peek()[0].clientId;
  held.value = [];
  pendingSends.value = [];
  now += REVIEW_AFTER_MS;
  mode = 'store';
  await restoreHeld();
  await reconnect();
  assert.equal(sends.at(-1)?.clientId, id);
  assert.equal(storedFor('ch_restart'), 1);
  assert.equal(reviewOpen.peek(), false);
  assert.equal(memory.size, 0);
});

test('a late storage commit never clears a newer draft, and a failed delete leaves the line actionable', async () => {
  rpc.status.value = 'closed';
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  useOutboxStorage({ ...kv, set: async (k, v) => { await delayed; await kv.set(k, v); }, remove: async () => { throw new Error('blocked'); } });
  updateDraft('ch_delay', { text: 'first' });
  const queued = write('ch_delay', 'first');
  updateDraft('ch_delay', { text: 'still typing' });
  release();
  await queued;
  assert.equal(draftFor('ch_delay').peek().text, 'still typing');
  const id = held.peek()[0].clientId;
  await decideHeld([id], 'delete');
  assert.equal(held.peek()[0].clientId, id);
  assert.equal(memory.size, 1);
  useOutboxStorage(kv);
  await decideHeld([id], 'delete');
  await reconnect();
  assert.equal(storedFor('ch_delay'), 0);
});

test('restoring the phone outbox does not put queued text back in the PC draft field', async () => {
  rpc.status.value = 'closed';
  await write('ch_snapshot', 'one copy');
  held.value = [];
  pendingSends.value = [];
  drafts.value = { ch_snapshot: 'one copy' };
  loaded.value = true;
  await restoreHeld();
  assert.equal(draftFor('ch_snapshot').peek().text, '');
  await reconnect();
  assert.equal(storedFor('ch_snapshot'), 1);
});
